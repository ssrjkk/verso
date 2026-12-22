"use client";

import { errorReason } from "@/lib/trpc-error";
import { useMemo, useState } from "react";
import Link from "next/link";
import { trpc } from "@/trpc/client";
import { useSession } from "@/lib/auth-client";
import { ConfirmDialog } from "@/components/modal";
import { can, roleOf } from "@/lib/client-roles";

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
type Priority = (typeof PRIORITIES)[number];

function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toKey(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : dayKey(d);
}

/**
 * Имя ячейки: месяц+год (без него соседние месяцы звучат одинаково) и то, что
 * в дне нарисовано. aria-label только с датой перекрывал бы содержимое кнопки,
 * и для скринридера записи внутри дня исчезали.
 *
 * Формат задаётся проверкой, а не вкусом. `label-content-name-mismatch` в axe
 * требует, чтобы видимый текст шёл внутри имени одним рядом слов
 * (`isContiguousSubsequence`), и при этом собирает видимый текст из текстовых
 * узлов кнопки без разделителя (`visibleVirtual` = `join('')`). Отсюда три
 * условия: месяц стоит впереди (иначе ряд рвётся после номера дня), маркер «+N»
 * есть и в имени, и в разметке, и между узлами рисуются пробелы — без них
 * «8» + «Заметка…» дают токен «8заметка», которого нет ни в одном читаемом
 * имени. Разделяющие узлы держит `cellView` ниже.
 */
const CELL_VISIBLE = { entries: 2, tasks: 2 } as const;

type CellItems = {
  entries: Array<{ id: string; title: string }>;
  tasks: Array<{ id: string; title: string; status: string }>;
};

/** Что реально попадает в ячейку. Разметка и `aria-label` читают один объект,
 *  иначе имя и нарисованный текст разъезжаются при любом изменении среза. */
function cellView(items?: CellItems) {
  const entries = items?.entries.slice(0, CELL_VISIBLE.entries) ?? [];
  const tasks = items?.tasks.slice(0, CELL_VISIBLE.tasks) ?? [];
  const total = (items?.entries.length ?? 0) + (items?.tasks.length ?? 0);
  return {
    entries,
    tasks,
    hidden: total - entries.length - tasks.length,
    empty: total === 0,
  };
}

function cellLabel(d: Date, view: ReturnType<typeof cellView>): string {
  const month = d.toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
  const parts = [...view.entries, ...view.tasks].map((x) => x.title);
  if (view.hidden > 0) parts.push(`+${view.hidden}`);
  return parts.length ? `${month}: ${d.getDate()} ${parts.join(", ")}` : `${month}: ${d.getDate()}`;
}

export default function CalendarPage() {
  const utils = trpc.useUtils();
  const { data: session } = useSession();
  const role = roleOf(session?.user as { role?: string } | undefined);
  const userId = session?.user?.id ?? "";
  const isEditor = can.edit(role);
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [selected, setSelected] = useState<string>(dayKey(now));

  const entriesQuery = trpc.entry.list.useQuery({ limit: 1000 });
  const tasksQuery = trpc.task.list.useQuery();
  const entries = entriesQuery.data;
  const tasks = tasksQuery.data;
  const isLoading = entriesQuery.isPending || tasksQuery.isPending;
  const createTask = trpc.task.create.useMutation({
    onSuccess: () => {
      utils.task.list.invalidate();
      setTaskTitle("");
    },
  });
  const toggleTask = trpc.task.toggle.useMutation({
    onSuccess: () => utils.task.list.invalidate(),
  });
  const removeTask = trpc.task.remove.useMutation({
    onSuccess: () => {
      utils.task.list.invalidate();
      setPendingTask(null);
    },
  });

  const [taskTitle, setTaskTitle] = useState("");
  const [taskDue, setTaskDue] = useState(dayKey(now));
  const [taskEntryId, setTaskEntryId] = useState("");
  const [taskPriority, setTaskPriority] = useState<Priority>("MEDIUM");
  const [pendingTask, setPendingTask] = useState<{ id: string; title: string } | null>(null);

  // task.remove на сервере разрешён автору задачи либо ADMIN/MANAGER
  // (src/server/routers/_app.ts:39-52). Кнопка у чужой задачи для VIEWER —
  // это гарантированный FORBIDDEN, поэтому её просто нет.
  const canRemoveTask = (assigneeId: string | null | undefined) => isEditor || assigneeId === userId;

  const allEntries = useMemo(() => entries ?? [], [entries]);
  const allTasks = useMemo(() => tasks ?? [], [tasks]);

  const cells = useMemo(() => {
    const first = new Date(year, month, 1);
    const offset = (first.getDay() + 6) % 7; // неделя с понедельника
    const days = new Date(year, month + 1, 0).getDate();
    const count = Math.ceil((offset + days) / 7) * 7; // 35 или 42 ячейки
    return Array.from({ length: count }, (_, i) => new Date(year, month, i - offset + 1));
  }, [year, month]);

  const byDay = useMemo(() => {
    const map = new Map<string, { entries: typeof allEntries; tasks: typeof allTasks }>();
    const get = (k: string) => {
      let v = map.get(k);
      if (!v) {
        v = { entries: [], tasks: [] };
        map.set(k, v);
      }
      return v;
    };
    for (const e of allEntries) {
      const k = toKey(e.scheduledFor) ?? toKey(e.publishedAt);
      if (k) get(k).entries.push(e);
    }
    for (const t of allTasks) {
      const k = toKey(t.dueDate);
      if (k) get(k).tasks.push(t);
    }
    return map;
  }, [allEntries, allTasks]);

  const monthName = new Date(year, month, 1).toLocaleString("ru-RU", { month: "long", year: "numeric" });
  const selectedItems = byDay.get(selected);

  const shiftMonth = (delta: number) => {
    const d = new Date(year, month + delta, 1);
    setYear(d.getFullYear());
    setMonth(d.getMonth());
  };

  const pickDay = (d: Date) => {
    const k = dayKey(d);
    setSelected(k);
    setTaskDue(k);
  };

  const handleCreateTask = () => {
    if (!taskTitle.trim()) return;
    createTask.mutate({
      title: taskTitle.trim(),
      dueDate: taskDue || undefined,
      entryId: taskEntryId || undefined,
      priority: taskPriority,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <h1 className="font-display text-2xl font-extrabold capitalize">{monthName}</h1>
        <div className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={() => shiftMonth(-1)}
            aria-label="Предыдущий месяц"
            className="rounded-sm border px-3 py-1.5 text-sm hover:border-accent"
          >
            ←
          </button>
          <button
            type="button"
            onClick={() => {
              setYear(now.getFullYear());
              setMonth(now.getMonth());
              pickDay(now);
            }}
            className="rounded-sm border px-3 py-1.5 text-sm hover:border-accent"
          >
            Сегодня
          </button>
          <button
            type="button"
            onClick={() => shiftMonth(1)}
            aria-label="Следующий месяц"
            className="rounded-sm border px-3 py-1.5 text-sm hover:border-accent"
          >
            →
          </button>
        </div>
      </div>

      {allEntries.length >= 1000 ? (
        <p className="rounded-sm border border-yellow-500/40 p-3 text-sm">
          В календарь загружены первые 1000 записей — часть может быть скрыта.
          Уточните период или уменьшите объём данных.
        </p>
      ) : null}

      {(entriesQuery.isError || tasksQuery.isError) && (
        <div
          role="alert"
          className="rounded-sm border border-red-300 p-3 text-sm text-red-700 dark:text-red-400"
        >
          {entriesQuery.isError
            ? `Не удалось загрузить записи: ${errorReason(entriesQuery.error)}`
            : `Не удалось загрузить задачи: ${errorReason(tasksQuery.error)}`}
          <button
            type="button"
            onClick={() => {
              void entriesQuery.refetch();
              void tasksQuery.refetch();
            }}
            className="ml-3 rounded-sm border px-3 py-1 text-xs font-semibold text-current"
          >
            Повторить
          </button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        {isLoading ? (
          <div className="rounded-sm border p-3" aria-label="Загрузка календаря">
            <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold uppercase opacity-60">
              {WEEKDAYS.map((w) => (
                <div key={w} className="py-1">
                  {w}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: 14 }).map((_, i) => (
                <div key={i} className="skeleton min-h-[84px] animate-pulse rounded-sm bg-ink-950/5 p-1.5 dark:bg-white/10" />
              ))}
            </div>
          </div>
        ) : (
        <div className="rounded-sm border p-3">
          <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold uppercase opacity-60">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((d, i) => {
              const k = dayKey(d);
              const items = byDay.get(k);
              const view = cellView(items);
              const inMonth = d.getMonth() === month;
              const isToday = k === dayKey(now);
              const isSelected = k === selected;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => pickDay(d)}
                  aria-label={cellLabel(d, view)}
                  aria-current={isToday ? "date" : undefined}
                  aria-pressed={isSelected}
                  className={`min-h-[84px] min-w-0 rounded-sm border p-1.5 text-left text-xs hover:border-accent ${
                    inMonth ? "" : "text-stone-600 dark:text-stone-400"
                  } ${isSelected ? "border-accent" : ""} ${isToday ? "bg-accent/10" : ""}`}
                >
                  {/* `" "` после каждого узла — не косметика: flex-контейнер
                      подавляет пусто-текстовых детей (вид не меняется), а axe
                      перестаёт склеивать «8Заметка» в одно слово. */}
                  <div className={`font-bold ${isToday ? "text-accent-ink dark:text-accent-soft" : ""}`}>
                    {d.getDate()}{" "}
                  </div>
                  <div className="mt-1 flex flex-col gap-0.5">
                    {view.entries.flatMap((e) => [
                      <span
                        key={e.id}
                        className="truncate rounded bg-emerald-500/15 px-1 py-0.5"
                        title={e.title}
                      >
                        {e.title}
                      </span>,
                      " ",
                    ])}
                    {view.tasks.flatMap((t) => [
                      <span
                        key={t.id}
                        className={`truncate rounded px-1 py-0.5 ${t.status === "DONE" ? "bg-ink-950/10 line-through dark:bg-white/10" : "bg-amber-500/15"}`}
                        title={t.title}
                      >
                        {t.title}
                      </span>,
                      " ",
                    ])}
                    {/* Без opacity: на светлой ячейке счётчик давал 4.45:1
                        вместо 4.5 (axe color-contrast, serious). */}
                    {view.hidden > 0 && [
                      <span
                        key="hidden"
                        className="text-stone-600 dark:text-stone-400"
                      >{`+${view.hidden}`}</span>,
                      " ",
                    ]}
                    {view.empty && <span className="opacity-40">—</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
        )}
        <aside
          aria-label="Панель дня"
          className="flex min-w-0 flex-col gap-3 rounded-sm border p-4"
          aria-live="polite"
        >
          <h2 className="font-bold">
            {new Date(selected + "T00:00:00").toLocaleDateString("ru-RU", {
              weekday: "long",
              day: "numeric",
              month: "long",
            })}
          </h2>

          <div className="flex flex-col gap-1.5">
            <h3 className="text-xs font-semibold uppercase opacity-60">Записи</h3>
            {(selectedItems?.entries ?? []).map((e) => (
              <Link
                key={e.id}
                href={`/entries/${e.id}`}
                className="rounded-sm border px-2 py-1.5 text-sm hover:border-accent"
              >
                {e.title} <span className="opacity-60">· {e.status}</span>
              </Link>
            ))}
            {!selectedItems?.entries.length && <p className="text-xs opacity-60">Нет запланированного.</p>}
          </div>

          <div className="flex flex-col gap-1.5">
            <h3 className="text-xs font-semibold uppercase opacity-60">Задачи</h3>
            {(selectedItems?.tasks ?? []).map((t) => (
              <div key={t.id} className="flex items-center gap-2 rounded-sm border px-2 py-1.5 text-sm">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={t.status === "DONE"}
                    disabled={!isEditor || toggleTask.isPending}
                    title={isEditor ? undefined : "Отмечать задачи может редактор"}
                    onChange={() => toggleTask.mutate({ id: t.id, status: t.status === "DONE" ? "TODO" : "DONE" })}
                  />
                  <span className={`truncate ${t.status === "DONE" ? "line-through opacity-60" : ""}`}>{t.title}</span>
                  <span className="ml-auto shrink-0 text-xs opacity-60">{t.priority}</span>
                </label>
                {canRemoveTask(t.assigneeId) && (
                  <button
                    type="button"
                    onClick={() => setPendingTask({ id: t.id, title: t.title })}
                    disabled={removeTask.isPending}
                    aria-label={`Удалить задачу ${t.title}`}
                    title="Удалить задачу"
                    className="shrink-0 rounded px-1.5 py-0.5 text-xs text-red-700 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
                  >
                    Удалить
                  </button>
                )}
              </div>
            ))}
            {!selectedItems?.tasks.length && <p className="text-xs opacity-60">Нет задач на этот день.</p>}
          </div>

          <div className="flex flex-col gap-2 border-t pt-3">
            <h3 className="text-xs font-semibold uppercase opacity-60">Новая задача</h3>
            {!isEditor ? (
              <p className="text-xs opacity-60">
                Задачи создаёт редактор — у вас роль наблюдателя, список только для чтения.
              </p>
            ) : (
              <>
                <div className="flex flex-col gap-1">
                  <label htmlFor="task-title" className="text-xs font-semibold uppercase opacity-60">
                    Название задачи
                  </label>
                  <input
                    id="task-title"
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    placeholder="Название задачи"
                    className="rounded-sm border bg-transparent px-3 py-2 text-sm outline-none focus:border-accent"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="task-due" className="text-xs font-semibold uppercase opacity-60">
                    Дата задачи
                  </label>
                  <input
                    id="task-due"
                    type="date"
                    value={taskDue}
                    onChange={(e) => setTaskDue(e.target.value)}
                    className="rounded-sm border bg-transparent px-3 py-2 text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex min-w-0 flex-col gap-1">
                    <label htmlFor="task-entry" className="text-xs font-semibold uppercase opacity-60">
                      Запись
                    </label>
                    <select
                      id="task-entry"
                      value={taskEntryId}
                      onChange={(e) => setTaskEntryId(e.target.value)}
                      className="w-full min-w-0 rounded-sm border bg-transparent px-2 py-2 text-sm"
                    >
                      <option value="">Без записи</option>
                      {allEntries.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <label htmlFor="task-priority" className="text-xs font-semibold uppercase opacity-60">
                      Приоритет
                    </label>
                    <select
                      id="task-priority"
                      value={taskPriority}
                      onChange={(e) => setTaskPriority(e.target.value as Priority)}
                      className="w-full min-w-0 rounded-sm border bg-transparent px-2 py-2 text-sm"
                    >
                      {PRIORITIES.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {createTask.isError && (
                  <p role="alert" className="text-xs text-red-700 dark:text-red-400">
                    {errorReason(createTask.error)}
                  </p>
                )}
                <button
                  type="button"
                  onClick={handleCreateTask}
                  disabled={createTask.isPending || !taskTitle.trim()}
                  className="rounded-sm bg-accent-strong px-4 py-2 text-sm font-semibold text-white hover:bg-accent-deep disabled:opacity-50"
                >
                  {createTask.isPending ? "Создание…" : "Создать задачу"}
                </button>
              </>
            )}
          </div>
        </aside>
      </div>

      {pendingTask ? (
        <ConfirmDialog
          title="Удалить задачу?"
          destructive
          pending={removeTask.isPending}
          confirmLabel="Удалить задачу"
          body={
            <>
              <p>
                Задача «{pendingTask.title}» будет удалена безвозвратно — история её
                выполнения не сохраняется.
              </p>
              {removeTask.isError ? (
                <p role="alert" className="mt-2 font-semibold text-red-700 dark:text-red-400">
                  {errorReason(removeTask.error)}
                </p>
              ) : null}
            </>
          }
          onConfirm={() => removeTask.mutate({ id: pendingTask.id })}
          onClose={() => {
            if (!removeTask.isPending) setPendingTask(null);
          }}
        />
      ) : null}
    </div>
  );
}
