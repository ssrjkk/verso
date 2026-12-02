"use client";
import { errorReason } from "@/lib/trpc-error";
import { trpc } from "@/trpc/client";
import { useState } from "react";
import { useSession } from "@/lib/auth-client";
import { ConfirmDialog } from "@/components/modal";
import OgPreview from "@/components/seo/OgPreview";
import { isValidSlug } from "@/lib/slug";
import { can, roleOf } from "@/lib/client-roles";

const inputCls = "rounded-sm border bg-transparent px-3 py-2 text-sm";
const labelCls = "text-xs font-semibold uppercase tracking-wide opacity-60";

export default function SeoPage() {
  const utils = trpc.useUtils();
  const { data: session } = useSession();
  // seo.redirects — protectedProcedure, upsertRedirect/toggleRedirect —
  // editorProcedure, removeRedirect — adminProcedure
  // (src/server/routers/content.ts:242-280).
  const role = roleOf(session?.user as { role?: string } | undefined);
  const isEditor = can.edit(role);
  const isAdmin = can.admin(role);

  const redirectsQuery = trpc.seo.redirects.useQuery();
  const upsert = trpc.seo.upsertRedirect.useMutation({ onSuccess: () => utils.seo.redirects.invalidate() });
  const remove = trpc.seo.removeRedirect.useMutation({
    onSuccess: () => {
      setPendingRemove(null);
      utils.seo.redirects.invalidate();
    },
  });
  const toggle = trpc.seo.toggleRedirect.useMutation({ onSuccess: () => utils.seo.redirects.invalidate() });

  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [code, setCode] = useState<301 | 302>(301);
  const [og, setOg] = useState({ title: "", description: "", image: "", url: "" });
  const [sitemap, setSitemap] = useState<string | null>(null);
  const [sitemapError, setSitemapError] = useState<string | null>(null);
  const [sitemapLoading, setSitemapLoading] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<{ id: string; fromPath: string } | null>(null);

  // Проверять надо ровно то, что уйдёт на сервер: кнопка обрезает пробелы,
  // и без trim случайный пробел в конце ругался «slug невалиден» на
  // совершенно валидный путь.
  const slugHint = from.trim().replace(/^\//, "").split("/").pop() ?? "";
  const slugOk = !slugHint || isValidSlug(slugHint);
  const canSubmit = from.trim() !== "" && to.trim() !== "" && slugOk;

  async function loadSitemap() {
    setSitemapError(null);
    setSitemapLoading(true);
    try {
      const res = await fetch("/api/sitemap.xml");
      const text = await res.text();
      if (!res.ok) throw new Error(`sitemap.xml ответил ${res.status}`);
      setSitemap(text.slice(0, 2000));
    } catch (e) {
      setSitemap(null);
      setSitemapError(errorReason(e, "Не удалось получить sitemap"));
    } finally {
      setSitemapLoading(false);
    }
  }

  async function downloadSitemap() {
    setSitemapError(null);
    const res = await fetch("/api/sitemap.xml");
    if (!res.ok) {
      setSitemapError(`Скачать не удалось: sitemap.xml ответил ${res.status}`);
      return;
    }
    const text = await res.text();
    const blob = new Blob([text], { type: "application/xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sitemap.xml";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const titleLen = og.title.length;
  const descLen = og.description.length;
  const titleColor = titleLen === 0 ? "opacity-60" : titleLen <= 50 ? "text-emerald-700 dark:text-emerald-400" : titleLen <= 60 ? "text-amber-700 dark:text-amber-400" : "text-red-700 dark:text-red-400";
  const descColor = descLen === 0 ? "opacity-60" : descLen <= 140 ? "text-emerald-700 dark:text-emerald-400" : descLen <= 160 ? "text-amber-700 dark:text-amber-400" : "text-red-700 dark:text-red-400";

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-display text-2xl font-extrabold">SEO · редиректы</h1>

      <section className="flex flex-col gap-2">
        {isEditor ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="redirect-from" className={labelCls}>
                Старый путь
              </label>
              <input
                id="redirect-from"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                placeholder="/old-path"
                spellCheck={false}
                className={`${inputCls} font-mono`}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="redirect-to" className={labelCls}>
                Новый путь
              </label>
              <input
                id="redirect-to"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="/new-path"
                spellCheck={false}
                className={`${inputCls} font-mono`}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="redirect-code" className={labelCls}>
                Код статуса
              </label>
              <select
                id="redirect-code"
                value={code}
                onChange={(e) => setCode(Number(e.target.value) as 301 | 302)}
                className={inputCls}
              >
                <option value={301}>301</option>
                <option value={302}>302</option>
              </select>
            </div>
            <button
              type="button"
              onClick={() => upsert.mutate({ fromPath: from.trim(), toPath: to.trim(), statusCode: code })}
              disabled={!canSubmit || upsert.isPending}
              className="rounded-sm bg-accent-strong px-4 py-2 text-sm text-white hover:bg-accent-deep disabled:opacity-50"
            >
              {upsert.isPending ? "Добавление…" : "Добавить"}
            </button>
          </div>
        ) : (
          <p className="text-sm opacity-60">
            Редиректы создаёт редактор — вы видите список только для чтения.
          </p>
        )}
        <p className="text-xs opacity-60">
          Slug: только a-z, 0-9 и дефисы, без кириллицы и пробелов. Транслит: «Новости компании» → «novosti-kompanii».
          {!slugOk && (
            <span role="alert" className="text-red-700 dark:text-red-400">
              {" "}
              Текущий slug «{slugHint}» невалиден.
            </span>
          )}
        </p>
        {upsert.isError && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            {errorReason(upsert.error)}
          </p>
        )}
        {redirectsQuery.isError && (
          <div
            role="alert"
            className="rounded-sm border border-red-300 p-3 text-sm text-red-700 dark:text-red-400"
          >
            Не удалось загрузить редиректы: {errorReason(redirectsQuery.error)}
            <button
              type="button"
              onClick={() => void redirectsQuery.refetch()}
              className="ml-3 rounded-sm border px-3 py-1 text-xs font-semibold text-current"
            >
              Повторить
            </button>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        {redirectsQuery.isPending && (
          <div className="flex flex-col gap-2" aria-label="Загрузка редиректов" role="status">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-14 animate-pulse rounded-sm border" />
            ))}
          </div>
        )}
        {(redirectsQuery.data ?? []).map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border p-3 text-sm">
            <span className="break-all font-mono">{r.fromPath} → {r.toPath}</span>
            <span className="flex items-center gap-2 opacity-80">
              <span>{r.statusCode} · {r.isActive ? "активен" : "выкл"}</span>
              <span className="rounded-full bg-accent/12 px-2 py-0.5 text-[11px] font-bold text-accent-ink dark:text-accent-soft">
                hits {r.hits}
              </span>
              {isEditor && (
                <button
                  type="button"
                  onClick={() => toggle.mutate({ id: r.id, isActive: !r.isActive })}
                  disabled={toggle.isPending}
                  aria-label={`${r.isActive ? "Выключить" : "Включить"} ${r.fromPath}`}
                  className="rounded border px-2 py-0.5 text-xs hover:border-accent disabled:opacity-50"
                >
                  {r.isActive ? "Выкл" : "Вкл"}
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setPendingRemove({ id: r.id, fromPath: r.fromPath })}
                  disabled={remove.isPending}
                  aria-label={`Удалить редирект ${r.fromPath}`}
                  className="text-xs text-red-700 hover:underline disabled:opacity-50 dark:text-red-400"
                >
                  Удалить
                </button>
              )}
            </span>
          </div>
        ))}
        {!redirectsQuery.isPending && !redirectsQuery.isError && !redirectsQuery.data?.length && (
          <p className="text-sm opacity-60">Редиректов пока нет.</p>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-bold">OG-превью</h2>
        <div className="flex flex-wrap gap-2">
          {(["title", "description", "image", "url"] as const).map((k) => (
            <div key={k} className="flex flex-col gap-1">
              <label htmlFor={`og-${k}`} className={labelCls}>
                {k}
              </label>
              <input
                id={`og-${k}`}
                value={og[k]}
                onChange={(e) => setOg({ ...og, [k]: e.target.value })}
                placeholder={k}
                maxLength={k === "title" ? 120 : k === "description" ? 300 : undefined}
                className={inputCls}
              />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-3 text-xs">
          <span className={titleColor}>title: {titleLen}/60</span>
          <span className={descColor}>description: {descLen}/160</span>
        </div>
        <OgPreview {...og} />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-bold">Sitemap</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void loadSitemap()}
            disabled={sitemapLoading}
            className="rounded-sm border px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
          >
            {sitemapLoading ? "Загрузка…" : "Предпросмотр"}
          </button>
          <button
            type="button"
            onClick={() => void downloadSitemap()}
            className="rounded-sm bg-accent-strong px-4 py-2 text-sm text-white hover:bg-accent-deep"
          >
            Скачать
          </button>
        </div>
        {sitemapError && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            {sitemapError}
          </p>
        )}
        {sitemap && <pre className="max-h-64 overflow-auto rounded-sm border p-3 text-xs">{sitemap}</pre>}
      </section>

      {pendingRemove ? (
        <ConfirmDialog
          title="Удалить редирект?"
          destructive
          pending={remove.isPending}
          confirmLabel="Удалить редирект"
          body={
            <>
              <p>
                Правило «{pendingRemove.fromPath}» будет удалено, и старые ссылки на этот путь
                начнут отдавать 404. Счётчик hits ({redirectsQuery.data?.find((r) => r.id === pendingRemove.id)?.hits ?? 0})
                пропадёт вместе с ним.
              </p>
              {remove.isError ? (
                <p role="alert" className="mt-2 font-semibold text-red-700 dark:text-red-400">
                  {errorReason(remove.error)}
                </p>
              ) : null}
            </>
          }
          onConfirm={() => remove.mutate({ id: pendingRemove.id })}
          onClose={() => {
            if (!remove.isPending) setPendingRemove(null);
          }}
        />
      ) : null}
    </div>
  );
}
