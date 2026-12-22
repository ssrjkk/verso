"use client";

import { errorReason } from "@/lib/trpc-error";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { trpc } from "@/trpc/client";
import { useDialogA11y } from "@/lib/dialog-a11y";
import { useSession } from "@/lib/auth-client";
import { can, roleOf } from "@/lib/client-roles";

type PaletteItem = {
  kind: "Запись" | "Коллекция" | "Медиа";
  label: string;
  sub: string;
  href: string;
};

export function CommandPalette() {
  const [open, setOpen] = useState(false);

  // ⌘K / Ctrl+K — открыть/закрыть
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      {/*
        Кнопка живёт в DOM при открытом слое: если её размонтировать, «возврат
        фокуса на opener» в useDialogA11y упирается в detached-узел (фокус
        падает на body), а сайдбар на ширину диалога проседает.
      */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Открыть глобальный поиск (Ctrl+K): ⌘K — поиск…"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="w-full rounded-sm border bg-transparent px-3 py-2 text-left text-sm opacity-60 hover:opacity-100 focus-visible:opacity-100"
      >
        ⌘K — поиск…
      </button>
      {/*
        Диалог — отдельное монтирование: обвязка Escape/фокуса висит на эффекте
        с пустым deps, а у слоя, который появляется вместе с open, иначе просто
        не было бы момента монтирования после первого рендера.
      */}
      {open ? <PaletteDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function PaletteDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const router = useRouter();
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Фокус в поле ввода, а не на панель: стрелки и Enter обрабатывает инпут,
  // возврат фокуса открывшей кнопке делает сам хук при размонтировании.
  useDialogA11y(panelRef, onClose, () => inputRef.current?.focus());

  // Три параллельных запроса, результаты объединяются
  const needle = q.trim();
  const { data: session } = useSession();
  const isEditor = can.edit(roleOf(session?.user as { role?: string } | undefined));
  const entriesQuery = trpc.entry.list.useQuery({ search: needle || undefined });
  const collectionsQuery = trpc.collection.list.useQuery();
  // media.list — editorProcedure: у VIEWER запрос отключён, иначе палитра
  // показывала бы ошибку доступа вместо результатов.
  const mediaQuery = trpc.media.list.useQuery(
    { search: needle || undefined },
    { enabled: isEditor },
  );

  const items: PaletteItem[] = useMemo(() => {
    const n = needle.toLowerCase();
    const cols = (collectionsQuery.data ?? [])
      .filter((c) => !n || c.name.toLowerCase().includes(n) || c.slug.includes(n))
      .slice(0, 5)
      .map<PaletteItem>((c) => ({ kind: "Коллекция", label: c.name, sub: `/${c.slug}`, href: `/collections/${c.slug}` }));
    const ents = (entriesQuery.data ?? [])
      .slice(0, 8)
      .map<PaletteItem>((e) => ({ kind: "Запись", label: e.title, sub: e.status, href: `/entries/${e.id}` }));
    const med = (mediaQuery.data ?? [])
      .slice(0, 5)
      .map<PaletteItem>((m) => ({ kind: "Медиа", label: m.filename, sub: m.folder, href: "/media" }));
    return [...cols, ...ents, ...med];
  }, [needle, collectionsQuery.data, entriesQuery.data, mediaQuery.data]);

  const isPending = entriesQuery.isPending || collectionsQuery.isPending || mediaQuery.isPending;
  const failedQuery = entriesQuery.isError
    ? entriesQuery
    : collectionsQuery.isError
      ? collectionsQuery
      : mediaQuery.isError
        ? mediaQuery
        : null;
  const loading = !failedQuery && isPending;

  const clamped = items.length === 0 ? 0 : Math.min(active, items.length - 1);

  // Клавиатурная навигация уводит активную опцию за нижний край контейнера:
  // aria-activedescendant переезжает, а подсветка остаётся невидимой.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`#palette-option-${clamped}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [clamped, items.length]);

  const go = (href: string) => {
    onClose();
    router.push(href);
  };

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, Math.max(items.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      const item = items[clamped];
      if (item) go(item.href);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink-950/40 p-4"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Глобальный поиск по контенту"
        className="mt-20 w-full max-w-lg overflow-hidden rounded-sm border border-ink-950/20 bg-paper-raised shadow-xl dark:border-white/15 dark:bg-ink-900"
        onClick={(e) => e.stopPropagation()}
      >
        <label htmlFor="command-palette-input" className="sr-only">
          Поиск записей, коллекций, медиа
        </label>
        <input
          id="command-palette-input"
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={onInputKeyDown}
          placeholder="Поиск записей, коллекций, медиа…"
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls="command-palette-listbox"
          aria-activedescendant={items.length > 0 ? `palette-option-${clamped}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          className="w-full border-b bg-transparent px-4 py-3 text-sm outline-none"
        />
        <div ref={listRef} className="max-h-80 overflow-y-auto p-2">
          <div id="command-palette-listbox" role="listbox" aria-label="Результаты поиска">
          {items.map((item, i) => (
            <button
              key={`${item.kind}-${item.href}-${i}`}
              id={`palette-option-${i}`}
              role="option"
              // Опции listbox-а не участвуют в Tab-обходе: фокус держится на
              // поле ввода, перемещается стрелками, ловушке не по чему гулять.
              tabIndex={-1}
              aria-selected={i === clamped}
              onClick={() => go(item.href)}
              onMouseEnter={() => setActive(i)}
              className={`flex w-full items-center gap-2 rounded-sm px-3 py-2 text-left text-sm ${
                i === clamped ? "bg-accent/15" : "hover:bg-ink-950/5 dark:hover:bg-white/10"
              }`}
            >
              <span className="rounded bg-ink-950/10 px-1.5 py-0.5 text-[11px] uppercase opacity-70 dark:bg-white/10">
                {item.kind}
              </span>
              <span className="truncate">{item.label}</span>
              <span className="ml-auto shrink-0 text-xs opacity-60">{item.sub}</span>
            </button>
          ))}
          </div>
          {loading && <p role="status" className="p-4 text-sm opacity-60">Поиск…</p>}
          {failedQuery && (
            <p role="alert" className="p-4 text-sm text-red-700 dark:text-red-400">
              Поиск недоступен: {errorReason(failedQuery.error)}
            </p>
          )}
          {!loading && !failedQuery && items.length === 0 && (
            <p className="p-4 text-sm opacity-60">Ничего не найдено</p>
          )}
        </div>
      </div>
    </div>
  );
}
