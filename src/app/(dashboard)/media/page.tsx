"use client";
import { errorReason } from "@/lib/trpc-error";
import { trpc } from "@/trpc/client";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useSession } from "@/lib/auth-client";
import { ConfirmDialog } from "@/components/modal";
import { can, roleOf } from "@/lib/client-roles";

const FOLDERS = ["all", "root", "blog", "products", "og"];
const TYPES = ["all", "image", "pdf", "video"] as const;

function kindOf(mime: string): "image" | "pdf" | "video" | "other" {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("video/")) return "video";
  return "other";
}

function fmtBytes(b: number): string {
  if (b < 1024) return `${b} Б`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} КБ`;
  return `${(b / 1024 / 1024).toFixed(2)} МБ`;
}

export default function MediaPage() {
  const utils = trpc.useUtils();
  const { data: session } = useSession();
  // /api/upload отбивает VIEWER (src/app/api/upload/route.ts:32-35),
  // media.updateAlt — editorProcedure, media.remove — adminProcedure
  // (src/server/routers/content.ts:183-256).
  const role = roleOf(session?.user as { role?: string } | undefined);
  const isEditor = can.edit(role);
  const isAdmin = can.admin(role);
  const [q, setQ] = useState("");
  const deferredQ = useDeferredValue(q);
  const [folder, setFolder] = useState("all");
  const [type, setType] = useState<(typeof TYPES)[number]>("all");
  const [limit, setLimit] = useState(200);
  const [uploadFolder, setUploadFolder] = useState("root");
  const [altText, setAltText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; filename: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const uploadInFlight = useRef(false);

  const listQuery = trpc.media.list.useQuery(
    {
      folder: folder === "all" ? undefined : folder,
      search: deferredQ || undefined,
      limit,
    },
    { enabled: isEditor },
  );
  const { data: stats } = trpc.media.stats.useQuery(undefined, { enabled: isEditor });
  const items = useMemo(() => listQuery.data ?? [], [listQuery.data]);
  const updateAlt = trpc.media.updateAlt.useMutation({ onSuccess: () => utils.media.list.invalidate() });
  const remove = trpc.media.remove.useMutation({
    onSuccess: () => {
      setPendingDelete(null);
      utils.media.list.invalidate();
      utils.media.stats.invalidate();
    },
  });

  const filtered = useMemo(() => {
    if (type === "all") return items;
    return items.filter((m) => kindOf(m.mimeType) === type);
  }, [items, type]);

  // Медиатека — внутренний склад редакции: VIEWER читает только опубликованные
  // материалы через публичные страницы, а список файлов и статистика ему
  // недоступны (media.list/stats — editorProcedure).
  if (!isEditor) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-2xl font-extrabold">Медиатека</h1>
        <p className="rounded-sm border p-4 text-sm opacity-70">
          Медиатека доступна редакторам (MANAGER/ADMIN). Роль VIEWER видит только
          опубликованные материалы на публичных страницах.
        </p>
      </div>
    );
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length || uploadInFlight.current) return;
    const batch = Array.from(files);
    uploadInFlight.current = true;
    setError(null);
    setUploading(true);
    let uploaded = 0;
    const rejected: string[] = [];
    const uncertain: string[] = [];
    try {
      for (const f of batch) {
        try {
          const form = new FormData();
          form.append("file", f);
          form.append("folder", uploadFolder);
          form.append("altText", altText);
          const res = await fetch("/api/upload", { method: "POST", body: form });
          if (!res.ok) {
            const json = await res.json().catch(() => null);
            const reason = typeof json?.error === "string" ? json.error : `HTTP ${res.status}`;
            // A gateway/server error may come after a write. Do not promise
            // that a retry is safe or silently send the file again.
            (res.status >= 500 ? uncertain : rejected).push(`${f.name}: ${reason}`);
            continue;
          }
          const json = await res.json();
          if (res.status !== 201 || typeof json?.asset?.id !== "string" || !json.asset.id.trim()) {
            uncertain.push(`${f.name}: Ответ сервера не подтвердил сохранение`);
            continue;
          }
          uploaded++;
        } catch (e) {
          // A lost response means we cannot know whether the asset was stored.
          uncertain.push(`${f.name}: ${errorReason(e, "Ошибка загрузки")}`);
        }
      }

      const details: string[] = [];
      if (rejected.length) details.push(`Отклонено: ${rejected.join("; ")}.`);
      if (uncertain.length) {
        details.push(`Не подтверждено: ${uncertain.join("; ")}. Проверьте медиатеку перед повторной загрузкой этих файлов.`);
      }
      if (uploaded || uncertain.length) {
        const refresh = await Promise.allSettled([
          utils.media.list.invalidate(undefined, undefined, { throwOnError: true }),
          utils.media.stats.invalidate(undefined, undefined, { throwOnError: true }),
        ]);
        if (refresh.some((result) => result.status === "rejected")) {
          details.push("Не удалось обновить медиатеку. Обновите страницу перед повторной загрузкой.");
        }
      }
      if (details.length) setError(`Загружено: ${uploaded} из ${batch.length}. ${details.join(" ")}`);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
      uploadInFlight.current = false;
      setUploading(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-display text-2xl font-extrabold">Медиатека</h1>

      <div className="flex flex-wrap items-center gap-2 text-sm">
          <div className="flex flex-col gap-1">
            <label htmlFor="media-upload" className="text-xs font-semibold uppercase opacity-60">
              Загрузить файлы
            </label>
            <input
              ref={fileRef}
              id="media-upload"
              type="file"
              multiple
              disabled={uploading}
              aria-busy={uploading}
              accept="image/*,application/pdf,video/*"
              onChange={(e) => handleFiles(e.target.files)}
              className="text-sm"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="media-upload-folder" className="text-xs font-semibold uppercase opacity-60">
              Папка загрузки
            </label>
            <select
              id="media-upload-folder"
              value={uploadFolder}
              onChange={(e) => setUploadFolder(e.target.value)}
              className="rounded-sm border bg-transparent px-2 py-1 text-sm"
            >
              {FOLDERS.filter((f) => f !== "all").map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="media-upload-alt" className="text-xs font-semibold uppercase opacity-60">
              Alt-текст для загрузки
            </label>
            <input
              id="media-upload-alt"
              value={altText}
              onChange={(e) => setAltText(e.target.value)}
              placeholder="alt-текст…"
              className="rounded-sm border bg-transparent px-3 py-1 text-sm"
            />
          </div>
          <span className="self-end pb-1.5 opacity-60">
            {uploading ? "Загрузка…" : "max 10MB · image/pdf/video"}
          </span>
        </div>
      {error && (
        <div
          role="alert"
          className="rounded-sm border border-red-500 p-2 text-sm text-red-700 dark:text-red-400"
        >
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2 text-sm">
        <div className="flex flex-col gap-1">
          <label htmlFor="media-search" className="text-xs font-semibold uppercase opacity-60">
            Поиск
          </label>
          <input
            id="media-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Поиск…"
            className="max-w-xs rounded-sm border bg-transparent px-3 py-1 text-sm"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="media-folder" className="text-xs font-semibold uppercase opacity-60">
            Папка
          </label>
          <select
            id="media-folder"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            className="rounded-sm border bg-transparent px-2 py-1"
          >
            {FOLDERS.map((f) => (
              <option key={f} value={f}>
                {f === "all" ? "Все папки" : f}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="media-type" className="text-xs font-semibold uppercase opacity-60">
            Тип файла
          </label>
          <select
            id="media-type"
            value={type}
            onChange={(e) => setType(e.target.value as typeof type)}
            className="rounded-sm border bg-transparent px-2 py-1"
          >
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t === "all" ? "Все типы" : t}
              </option>
            ))}
          </select>
        </div>
      </div>

      {stats && (
        <div className="text-sm opacity-70">
          Всего файлов: <b>{stats.total}</b> · Вес: <b>{fmtBytes(stats.totalBytes)}</b> · image {stats.image} · pdf {stats.pdf} · video {stats.video}
        </div>
      )}

      {listQuery.isError && (
        <div
          role="alert"
          className="rounded-sm border border-red-300 p-3 text-sm text-red-700 dark:text-red-400"
        >
          Не удалось загрузить медиатеку: {errorReason(listQuery.error)}
          <button
            type="button"
            onClick={() => void listQuery.refetch()}
            className="ml-3 rounded-sm border px-3 py-1 text-xs font-semibold text-current"
          >
            Повторить
          </button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {listQuery.isPending
          ? Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="skeleton animate-pulse rounded-sm border p-3">
                <div className="mb-2 h-32 w-full rounded-sm bg-ink-950/10 dark:bg-white/10" />
                <div className="h-4 w-3/4 rounded bg-ink-950/10 dark:bg-white/10" />
                <div className="mt-2 h-3 w-1/2 rounded bg-ink-950/10 dark:bg-white/10" />
              </div>
            ))
          : filtered.map((m) => (
          <div key={m.id} className="rounded-sm border p-3 text-sm">
            {m.mimeType.startsWith("image/") ? (
              // eslint-disable-next-line @next/next/no-img-element -- медиатека хранит произвольные URL загрузок; next/image требует заранее известных доменов.
              <img src={m.url} alt={m.altText || m.filename} className="mb-2 h-32 w-full rounded-sm object-cover" loading="lazy" />
            ) : (
              <div className="mb-2 flex h-32 items-center justify-center rounded-sm bg-ink-950/5 text-xs opacity-60">
                {m.mimeType.startsWith("video/") ? "Видео" : m.mimeType === "application/pdf" ? "PDF" : m.mimeType}
              </div>
            )}
            <div className="truncate font-semibold" title={m.filename}>{m.filename}</div>
            <div className="text-xs opacity-60">{m.folder} · {fmtBytes(m.sizeBytes)}</div>
            <label className="mt-2 block">
              <span className="sr-only">Alt-текст для {m.filename}</span>
              <input
                defaultValue={m.altText}
                key={m.id + m.altText}
                placeholder="alt-текст…"
                aria-label={`Alt-текст для ${m.filename}`}
                onBlur={(e) => e.target.value !== m.altText && updateAlt.mutate({ id: m.id, altText: e.target.value })}
                className="w-full rounded border bg-transparent px-2 py-1 text-xs disabled:opacity-60"
              />
            </label>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setPendingDelete({ id: m.id, filename: m.filename })}
                disabled={remove.isPending}
                aria-label={`Удалить ${m.filename}`}
                className="mt-2 text-xs text-red-700 hover:underline disabled:opacity-50 dark:text-red-400"
              >
                Удалить
              </button>
            )}
          </div>
        ))}
      </div>
      {stats && items.length < stats.total ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="opacity-60">
            Показано {items.length} из {stats.total}
          </span>
          {limit < 1000 ? (
            <button
              type="button"
              onClick={() => setLimit((value) => Math.min(value + 200, 1000))}
              className="rounded-sm border px-3 py-1 text-xs font-semibold hover:border-accent"
            >
              Показать ещё
            </button>
          ) : (
            <span className="text-xs opacity-60">
              Уточните папку или поиск: больше 1000 файлов за раз не отдаётся
            </span>
          )}
        </div>
      ) : null}
      {!listQuery.isPending && !listQuery.isError && !filtered.length && (
        <p className="text-sm opacity-60">
          {items.length ? "Нет файлов выбранного типа" : "Ничего не найдено"}
        </p>
      )}

      {pendingDelete ? (
        <ConfirmDialog
          title="Удалить файл?"
          destructive
          pending={remove.isPending}
          confirmLabel="Удалить файл"
          body={
            <>
              <p>
                Файл «{pendingDelete.filename}» будет удалён с диска и из библиотеки. Записи,
                которые на него ссылаются, потеряют изображение — восстановить файл нельзя.
              </p>
              {remove.isError ? (
                <p role="alert" className="mt-2 font-semibold text-red-700 dark:text-red-400">
                  {errorReason(remove.error)}
                </p>
              ) : null}
            </>
          }
          onConfirm={() => remove.mutate({ id: pendingDelete.id })}
          onClose={() => {
            if (!remove.isPending) setPendingDelete(null);
          }}
        />
      ) : null}
    </div>
  );
}
