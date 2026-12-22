"use client";

import { errorReason } from "@/lib/trpc-error";
import { use, useMemo, useState } from "react";
import Link from "next/link";
import { trpc } from "@/trpc/client";
import { EntryForm, type EntryFormInitial } from "@/components/entries/EntryForm";
import { ExportButton } from "@/components/collections/CsvButtons";
import { ConfirmDialog, Modal } from "@/components/modal";
import {
  parseCollectionSchema,
  parseFieldValues,
  type CollectionField,
} from "@/lib/collection-schema";
import { formatDateOnly } from "@/lib/datetime";

const STATUSES = ["ALL", "DRAFT", "IN_REVIEW", "SCHEDULED", "PUBLISHED", "ARCHIVED"] as const;
type StatusFilter = (typeof STATUSES)[number];

function formatFieldValue(field: CollectionField, value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (field.type === "checkbox") return value === true ? "Да" : "Нет";
  if (field.type === "date" && typeof value === "string") {
    return formatDateOnly(value) ?? value;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export default function CollectionDetail({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const utils = trpc.useUtils();
  const {
    data: collection,
    isError: collectionError,
    error: collectionErrorInfo,
    refetch: refetchCollection,
  } = trpc.collection.get.useQuery({ slug });

  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const [limit, setLimit] = useState(200);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<EntryFormInitial | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);

  const {
    data: entries,
    isLoading,
    isError: entriesError,
    error: entriesErrorInfo,
    refetch: refetchEntries,
  } = trpc.entry.list.useQuery(
    {
      collectionId: collection?.id ?? "",
      ...(status === "ALL" ? {} : { status }),
      ...(search.trim() !== "" ? { search: search.trim() } : {}),
      limit,
    },
    { enabled: Boolean(collection?.id) },
  );

  const publish = trpc.entry.publish.useMutation({ onSuccess: refresh });
  const update = trpc.entry.update.useMutation({ onSuccess: refresh });
  const removeEntry = trpc.entry.remove.useMutation({
    onSuccess: () => {
      setPendingDelete(null);
      refresh();
    },
  });

  function refresh() {
    utils.entry.list.invalidate();
    utils.collection.get.invalidate({ slug });
  }

  const filtered = useMemo(() => {
    const needle = tag.trim().toLowerCase();
    if (!needle) return entries ?? [];
    return (entries ?? []).filter((e) =>
      e.tags.some((t) => t.tag.name.toLowerCase().includes(needle)),
    );
  }, [entries, tag]);

  const schema = useMemo(
    () => parseCollectionSchema(collection?.schemaJson),
    [collection?.schemaJson],
  );

  // Ошибка — это состояние, а не пустой список: без этих веток FORBIDDEN или
  // упавший сервер выглядели как «коллекции нет» и «Ничего не найдено».
  if (collectionError) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="font-display text-2xl font-extrabold">Коллекция</h1>
        <div
          role="alert"
          className="rounded-sm border border-red-300 p-4 text-sm text-red-700 dark:text-red-400"
        >
          Не удалось загрузить коллекцию: {errorReason(collectionErrorInfo)}
          <button
            type="button"
            onClick={() => refetchCollection()}
            className="ml-3 rounded-sm border px-3 py-1 text-xs font-semibold text-current"
          >
            Повторить
          </button>
        </div>
      </div>
    );
  }

  if (!collection) return <p aria-busy="true">Загрузка…</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-extrabold">{collection.name}</h1>
        <span className="text-xs opacity-60">/{collection.slug}</span>
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="ml-auto rounded-sm bg-accent-strong px-4 py-2 text-sm font-semibold text-white hover:bg-accent-deep"
        >
          Создать запись
        </button>
      </div>

      <div className="sticky top-0 z-10 -mx-1 bg-white/80 px-1 py-2 backdrop-blur dark:bg-stone-950/80">
        <div className="flex flex-wrap items-end gap-3 rounded-sm border p-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="filter-status" className="text-xs font-semibold uppercase tracking-wide opacity-60">
              Статус
            </label>
            <select
              id="filter-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as StatusFilter)}
              className="rounded-sm border bg-transparent px-3 py-2 text-sm"
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s === "ALL" ? "Все статусы" : s}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="filter-search" className="text-xs font-semibold uppercase tracking-wide opacity-60">
              Поиск
            </label>
            <input
              id="filter-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по title/slug…"
              className="rounded-sm border bg-transparent px-3 py-2 text-sm outline-none focus:border-accent"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="filter-tag" className="text-xs font-semibold uppercase tracking-wide opacity-60">
              Тег
            </label>
            <input
              id="filter-tag"
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              placeholder="Фильтр по тегу…"
              className="rounded-sm border bg-transparent px-3 py-2 text-sm outline-none focus:border-accent"
            />
          </div>
          <div className="pb-0.5">
            <ExportButton
              collectionId={collection.id}
              status={status === "ALL" ? undefined : status}
              search={search}
              label="Экспорт CSV (фильтр)"
            />
          </div>
        </div>
      </div>

      {isLoading && <p className="text-sm opacity-60">Загрузка записей…</p>}

      {entriesError ? (
        <div
          role="alert"
          className="rounded-sm border border-red-300 p-3 text-sm text-red-700 dark:text-red-400"
        >
          Не удалось загрузить записи: {errorReason(entriesErrorInfo)}
          <button
            type="button"
            onClick={() => refetchEntries()}
            className="ml-3 rounded-sm border px-3 py-1 text-xs font-semibold text-current"
          >
            Повторить
          </button>
        </div>
      ) : null}

      <div className="min-w-0 overflow-x-auto rounded-sm border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs uppercase opacity-60">
              <th className="px-4 py-2">Title</th>
              <th className="px-4 py-2">Slug</th>
              <th className="px-4 py-2">Status</th>
              {schema.map((field) => (
                <th key={field.key} className="px-4 py-2">
                  {field.label}
                </th>
              ))}
              <th className="px-4 py-2">Updated</th>
              <th className="px-4 py-2">Действия</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((e) => {
              const entryValues = parseFieldValues(e.fieldsJson);
              return (
              <tr key={e.id} className="border-b last:border-0 hover:bg-ink-950/5 dark:hover:bg-white/5">
                <td className="px-4 py-2 font-medium">
                  <Link href={`/entries/${e.id}`} className="hover:text-accent hover:underline">
                    {e.title}
                  </Link>
                </td>
                <td className="px-4 py-2 font-mono text-xs opacity-70">{e.slug}</td>
                <td className="px-4 py-2">
                  <span className="rounded bg-accent/15 px-2 py-0.5 text-xs">{e.status}</span>
                </td>
                {schema.map((field) => (
                  <td key={field.key} className="px-4 py-2 text-xs">
                    {formatFieldValue(field, entryValues[field.key])}
                  </td>
                ))}
                <td className="px-4 py-2 text-xs opacity-70">
                  {new Date(e.updatedAt).toLocaleString("ru-RU")}
                </td>
                <td className="px-4 py-2">
                  <div className="flex flex-wrap gap-1.5">
                    <Link
                      href={`/entries/${e.id}`}
                      className="rounded-sm border px-2 py-1 text-xs hover:border-accent"
                    >
                      Builder
                    </Link>
                    <button
                      type="button"
                      onClick={() =>
                        setEditing({
                          id: e.id,
                          title: e.title,
                          slug: e.slug,
                          collectionId: collection.id,
                          excerpt: e.excerpt,
                          fieldsJson: e.fieldsJson,
                          tags: e.tags.map((t) => t.tag.name),
                          scheduledFor: e.scheduledFor,
                          seoTitle: e.seoTitle,
                          seoDescription: e.seoDescription,
                          updatedAt: e.updatedAt,
                        })
                      }
                      className="rounded-sm border px-2 py-1 text-xs hover:border-accent"
                    >
                      Ред.
                    </button>
                    {e.status !== "PUBLISHED" ? (
                      // Видимая подпись = начало имени: axe ловит
                      // label-content-name-mismatch, когда кнопка в таблице
                      // читается «Публиковать», а скринридер слышит «Опубликовать …».
                      <button
                        type="button"
                        onClick={() => publish.mutate({ id: e.id })}
                        aria-label={`Опубликовать ${e.title}`}
                        className="rounded-sm border px-2 py-1 text-xs hover:border-green-500"
                      >
                        Опубликовать
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => update.mutate({ id: e.id, status: "ARCHIVED" })}
                        aria-label={`Архивировать ${e.title}`}
                        className="rounded-sm border px-2 py-1 text-xs hover:border-yellow-500"
                      >
                        Архивировать
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setPendingDelete({ id: e.id, title: e.title })}
                      aria-label={`Удалить ${e.title}`}
                      className="rounded-sm border border-red-500/50 px-2 py-1 text-xs text-red-700 dark:text-red-400 hover:bg-red-500/10"
                    >
                      Удалить
                    </button>
                  </div>
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
        {(entries?.length ?? 0) >= limit ? (
          <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3 text-sm">
            <span className="opacity-60">Показано {entries?.length ?? 0}</span>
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
                Первые 1000 записей; уточните поиск, статус или тег
              </span>
            )}
          </div>
        ) : null}
        {!isLoading && !entriesError && !filtered.length && (
          <div className="p-6 text-center">
            <p className="font-bold">Ничего не найдено</p>
            <p className="mt-1 text-sm opacity-60">Попробуйте изменить фильтры или сбросьте их.</p>
            <button
              type="button"
              onClick={() => {
                setStatus("ALL");
                setSearch("");
                setTag("");
              }}
              className="mt-3 rounded-sm border border-accent px-4 py-1.5 text-sm font-semibold text-accent-ink dark:text-accent-soft"
            >
              Сбросить фильтры
            </button>
          </div>
        )}
      </div>

      {showCreate ? (
        <Modal title="Новая запись" onClose={() => setShowCreate(false)}>
          <EntryForm
            collectionId={collection.id}
            schema={schema}
            onSaved={() => {
              setShowCreate(false);
              refresh();
            }}
            onCancel={() => setShowCreate(false)}
          />
        </Modal>
      ) : null}

      {editing ? (
        <Modal title="Редактировать запись" onClose={() => setEditing(null)}>
          <EntryForm
            initial={editing}
            schema={schema}
            onSaved={() => {
              setEditing(null);
              refresh();
            }}
            onCancel={() => setEditing(null)}
          />
        </Modal>
      ) : null}

      {pendingDelete ? (
        <ConfirmDialog
          title="Удалить запись?"
          destructive
          pending={removeEntry.isPending}
          confirmLabel="Удалить"
          body={
            <>
              <p>
                Запись «{pendingDelete.title}» будет удалена вместе с блоками, тегами и
                историей ревизий. Отменить это нельзя.
              </p>
              {removeEntry.isError ? (
                <p role="alert" className="mt-2 font-semibold text-red-700 dark:text-red-400">
                  {errorReason(removeEntry.error)}
                </p>
              ) : null}
            </>
          }
          onConfirm={() => removeEntry.mutate({ id: pendingDelete.id })}
          onClose={() => {
            if (!removeEntry.isPending) setPendingDelete(null);
          }}
        />
      ) : null}
    </div>
  );
}
