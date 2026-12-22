// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => {
  const state: { data: { user?: { id?: string; role?: string } } | null } = { data: null };
  return { state };
});

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: mocks.state.data, isPending: false }),
}));

import {
  mutation,
  queryRefetch,
  resetTrpcMock,
  setMutation,
  setQuery,
  utilsMock,
} from "../helpers/trpc-mock";
import CalendarPage from "@/app/(dashboard)/calendar/page";
import { labelInName } from "../helpers/label-in-name";

const ADMIN = { user: { id: "u-admin", role: "ADMIN" } };
const MANAGER = { user: { id: "u-mgr", role: "MANAGER" } };
const VIEWER = { user: { id: "u-vwr", role: "VIEWER" } };

function asUser(user: typeof MANAGER | null) {
  mocks.state.data = user;
}

// Полдень локального часового пояса: дата не должна переползти на сутки
// при малейшем смещении — ровно тот дефект, который чинил V1.
function localDay(offsetDays = 0): Date {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return d;
}

function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Зеркало формата из `cellLabel` в странице: месяц впереди, потому что axe
// требует видимый текст ячейки одним рядом слов имени.
const cellLabel = (d: Date) =>
  `${d.toLocaleDateString("ru-RU", { month: "long", year: "numeric" })}: ${d.getDate()}`;

const ENTRY = {
  id: "e1",
  title: "Заметка о релизе",
  status: "PUBLISHED",
  scheduledFor: localDay(0),
  publishedAt: localDay(0),
};
const TASK_MINE = {
  id: "t1",
  title: "Прогнать гейт",
  status: "TODO",
  priority: "HIGH",
  dueDate: localDay(0),
  assigneeId: "u-mgr",
};
const TASK_DONE = {
  id: "t2",
  title: "Чужая задача",
  status: "DONE",
  priority: "LOW",
  dueDate: localDay(0),
  assigneeId: "u-other",
};

function ready(tasks: unknown[] = [TASK_MINE, TASK_DONE]) {
  setQuery("entry.list", { data: [ENTRY] });
  setQuery("task.list", { data: tasks });
}

beforeEach(() => {
  resetTrpcMock();
  asUser(MANAGER);
  ready();
});

afterEach(() => {
  cleanup();
});

describe("календарь: роли", () => {
  it("выборка на потолке 1000 предупреждает о возможном усечении", () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ ...ENTRY, id: `e${i}` }));
    setQuery("entry.list", { data: many });
    setQuery("task.list", { data: [] });
    render(<CalendarPage />);
    expect(screen.getByText(/первые 1000 записей/i)).toBeTruthy();
  });

  it("наблюдателю не дают форму задачи, но объясняют почему", () => {
    asUser(VIEWER);
    render(<CalendarPage />);
    expect(screen.getByText(/Задачи создаёт редактор/).textContent).toContain("только для чтения") ;
    expect(screen.queryByLabelText("Название задачи")).toBeNull();
    expect(screen.queryByLabelText("Приоритет")).toBeNull();
    expect(screen.queryByRole("button", { name: "Создать задачу" })).toBeNull();
  });

  it("редактору дают форму", () => {
    asUser(MANAGER);
    render(<CalendarPage />);
    expect(screen.getByLabelText("Название задачи")).toBeTruthy();
    expect(screen.getByLabelText("Приоритет")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Создать задачу" })).toBeTruthy();
  });

  it("наблюдатель не может отметить чужую задачу", () => {
    asUser(VIEWER);
    render(<CalendarPage />);
    const box = screen.getByRole("checkbox", { name: /Прогнать гейт/ });
    expect(box.hasAttribute("disabled")).toBe(true);
    expect(box.getAttribute("title")).toBe("Отмечать задачи может редактор");
  });

  it("кнопка удаления есть у автора задачи и у привилегированной роли", () => {
    // task.remove на сервере — автор либо ADMIN/MANAGER (_app.ts:39-52).
    asUser({ user: { id: "u-vwr", role: "VIEWER" } });
    setQuery("task.list", {
      data: [
        { ...TASK_MINE, assigneeId: "u-vwr" },
        { ...TASK_DONE, assigneeId: "u-other" },
      ],
    });
    render(<CalendarPage />);
    expect(screen.getByRole("button", { name: "Удалить задачу Прогнать гейт" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Удалить задачу Чужая задача" })).toBeNull();

    cleanup();
    asUser(VIEWER);
    ready();
    render(<CalendarPage />);
    expect(screen.queryByRole("button", { name: /^Удалить задачу/ })).toBeNull();

    cleanup();
    asUser(ADMIN);
    ready();
    render(<CalendarPage />);
    expect(screen.getAllByRole("button", { name: /^Удалить задачу/ })).toHaveLength(2);
  });
});

describe("календарь: состояния", () => {
  it("пока данные грузятся — скелетон, а не пустая сетка", () => {
    setQuery("entry.list", { isPending: true, data: undefined });
    setQuery("task.list", { isPending: true, data: undefined });
    render(<CalendarPage />);
    expect(screen.getByLabelText("Загрузка календаря")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("ошибка записей — честный баннер с повтором обоих запросов", () => {
    setQuery("entry.list", { isError: true, error: new Error("500") });
    render(<CalendarPage />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Не удалось загрузить записи: 500");
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(queryRefetch("entry.list")).toHaveBeenCalled();
    expect(queryRefetch("task.list")).toHaveBeenCalled();
  });

  it("ошибка задач — тот же баннер, но про задачи", () => {
    setQuery("entry.list", { data: [] });
    setQuery("task.list", { isError: true, error: new Error("сеть") });
    render(<CalendarPage />);
    expect(screen.getByRole("alert").textContent).toContain("Не удалось загрузить задачи: сеть");
  });

  it("пустой день говорит «Нет задач на этот день», а не молчит", () => {
    setQuery("task.list", { data: [] });
    render(<CalendarPage />);
    expect(screen.getByText("Нет задач на этот день.")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("запланированная запись показана в панели дня ссылкой", () => {
    render(<CalendarPage />);
    const link = screen.getByRole("link", { name: /Заметка о релизе/ });
    expect(link.getAttribute("href")).toBe("/entries/e1");
  });
});

describe("календарь: выбор дня", () => {
  it("сегодня помечен aria-current, ячейки подписаны датой с месяцем и содержимым", () => {
    const { container } = render(<CalendarPage />);
    // Имя ячейки = дата + названия внутри неё: aria-label только с датой
    // перекрывал содержимое кнопки, и для скринридера записи в дне исчезали.
    const today = screen.getByRole("button", {
      name: `${cellLabel(localDay(0))} Заметка о релизе, Прогнать гейт, Чужая задача`,
    });
    expect(today.getAttribute("aria-current")).toBe("date");
    expect(today.getAttribute("aria-pressed")).toBe("true");
    // сосед месяца подписан тем же форматом — «15» без месяца не читается
    const dated = [...container.querySelectorAll("button[aria-label]")].filter((b) =>
      /\d{4}.*: \d+$/.test(b.getAttribute("aria-label") ?? ""),
    );
    expect(dated.length).toBeGreaterThan(28);
  });

  it("клик по другому дню переключает панель и дедлайн новой задачи", () => {
    const next = localDay(1);
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole("button", { name: cellLabel(next) }));
    const due = screen.getByLabelText("Дата задачи") as HTMLInputElement;
    expect(due.value).toBe(dayKey(next));
    expect(screen.getByText("Нет задач на этот день.")).toBeTruthy();
    expect(screen.getByRole("button", { name: cellLabel(next) }).getAttribute("aria-pressed")).toBe("true");
  });

  it("стрелки листают месяцы", () => {
    render(<CalendarPage />);
    const title = () => (screen.getByRole("heading", { level: 1 }).textContent ?? "").trim();
    const before = title();
    fireEvent.click(screen.getByRole("button", { name: "Предыдущий месяц" }));
    const prev = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)
      .toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
    expect(title()).toBe(prev);
    expect(title()).not.toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Сегодня" }));
    expect(title()).toBe(before);
  });
});

describe("календарь: задачи", () => {
  it("отметка выполнения отправляет противоположный статус", () => {
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Прогнать гейт/ }));
    expect(mutation("task.toggle").mutate).toHaveBeenCalledWith({ id: "t1", status: "DONE" });
  });

  it("готовая задача снимается обратно в TODO", () => {
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Чужая задача/ }));
    expect(mutation("task.toggle").mutate).toHaveBeenCalledWith({ id: "t2", status: "TODO" });
  });

  it("пустое название не создаёт задачу", () => {
    render(<CalendarPage />);
    expect(screen.getByRole("button", { name: "Создать задачу" }).hasAttribute("disabled")).toBe(true);
    expect(mutation("task.create").mutate).not.toHaveBeenCalled();
  });

  it("создание отдаёт обрезанное название, дедлайн, приоритет и связь с записью", async () => {
    render(<CalendarPage />);
    fireEvent.change(screen.getByLabelText("Название задачи"), { target: { value: "  Написать отчёт  " } });
    fireEvent.change(screen.getByLabelText("Запись"), { target: { value: "e1" } });
    fireEvent.change(screen.getByLabelText("Приоритет"), { target: { value: "URGENT" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать задачу" }));
    expect(mutation("task.create").mutate).toHaveBeenCalledTimes(1);
    expect(mutation("task.create").mutate.mock.calls[0][0]).toMatchObject({
      title: "Написать отчёт",
      dueDate: dayKey(localDay(0)),
      entryId: "e1",
      priority: "URGENT",
    });
    await waitFor(() => expect(utilsMock("task.list.invalidate")).toHaveBeenCalled());
    await waitFor(() => expect((screen.getByLabelText("Название задачи") as HTMLInputElement).value).toBe(""));
  });

  it("кнопка блокируется на время отправки", () => {
    const { rerender } = render(<CalendarPage />);
    fireEvent.change(screen.getByLabelText("Название задачи"), { target: { value: "Нужна задача" } });
    setMutation("task.create", { isPending: true });
    rerender(<CalendarPage />);
    const btn = screen.getByRole("button", { name: "Создание…" });
    expect(btn.hasAttribute("disabled")).toBe(true);
  });

  it("ошибка создания видна редактору", () => {
    setMutation("task.create", { error: new Error("название занято"), isError: true });
    const { rerender } = render(<CalendarPage />);
    fireEvent.change(screen.getByLabelText("Название задачи"), { target: { value: "дубль" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать задачу" }));
    rerender(<CalendarPage />);
    expect(screen.getByRole("alert").textContent).toContain("название занято");
  });

  it("удаление требует подтверждения и только затем уходит на сервер", () => {
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить задачу Прогнать гейт" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Прогнать гейт");
    expect(dialog.textContent).toContain("будет удалена безвозвратно");
    expect(mutation("task.remove").mutate).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить задачу" }));
    expect(mutation("task.remove").mutate).toHaveBeenCalledWith({ id: "t1" });
  });

  it("отмена удаления не трогает сервер", () => {
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить задачу Чужая задача" }));
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(mutation("task.remove").mutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ошибка удаления остаётся в диалоге, диалог не закрывается", () => {
    setMutation("task.remove", { error: new Error("нет прав"), isError: true });
    const { rerender } = render(<CalendarPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить задачу Прогнать гейт" }));
    fireEvent.click(screen.getByRole("button", { name: "Удалить задачу" }));
    rerender(<CalendarPage />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toContain("нет прав");
  });

  it("готовая задача зачёркнута, приоритет подписан", () => {
    render(<CalendarPage />);
    const label = screen.getByRole("checkbox", { name: /Чужая задача/ }).closest("label") as HTMLElement;
    expect(within(label).getByText("Чужая задача").className).toContain("line-through");
    expect(within(label).getByText("LOW")).toBeTruthy();
    const mine = screen.getByRole("checkbox", { name: /Прогнать гейт/ }).closest("label") as HTMLElement;
    expect(within(mine).getByText("HIGH")).toBeTruthy();
    expect(within(mine).getByText("Прогнать гейт").className).not.toContain("line-through");
  });
});

describe("календарь: доступное имя содержит видимую метку (WCAG 2.5.3)", () => {
  it("ни одна подпись на кнопке не противоречит её aria-label", () => {
    render(<CalendarPage />);
    const { checked, offenders } = labelInName(screen.getAllByRole("button"));
    expect(checked).toBeGreaterThan(3);
    expect(offenders).toEqual([]);
  });

  it.each([
    { entryCount: 3, taskCount: 0, hidden: 1 },
    { entryCount: 0, taskCount: 4, hidden: 2 },
    { entryCount: 4, taskCount: 1, hidden: 2 },
  ])("считает всё скрытое: $entryCount записей, $taskCount задач", ({ entryCount, taskCount, hidden }) => {
    setQuery("entry.list", {
      data: Array.from({ length: entryCount }, (_, i) => ({
        ...ENTRY,
        id: `entry-${i}`,
        title: `Запись ${i + 1}`,
      })),
    });
    setQuery("task.list", {
      data: Array.from({ length: taskCount }, (_, i) => ({
        ...TASK_MINE,
        id: `task-${i}`,
        title: `Задача ${i + 1}`,
      })),
    });
    const { container } = render(<CalendarPage />);
    const today = container.querySelector('button[aria-current="date"]') as HTMLButtonElement;
    expect(today.querySelectorAll("span[title]")).toHaveLength(
      Math.min(2, entryCount) + Math.min(2, taskCount),
    );
    expect(within(today).getByText(`+${hidden}`)).toBeTruthy();
    expect(today.getAttribute("aria-label")?.endsWith(`+${hidden}`)).toBe(true);

    const panel = screen.getByRole("complementary", { name: "Панель дня" });
    expect(within(panel).queryAllByRole("link")).toHaveLength(entryCount);
    expect(within(panel).queryAllByRole("checkbox")).toHaveLength(taskCount);
  });

  it("счётчик переполнения дня попадает и в видимый текст, и в имя", () => {
    // `labelInName` пропускает «+1»: его регулярка берёт только буквы, а axe
    // считает цифровой маркер видимым текстом кнопки. Из-за этого теста на
    // календаре хватило, чтобы jsdom остался зелёным, когда /calendar light
    // дал два label-content-name-mismatch.
    setQuery("entry.list", {
      data: [
        ENTRY,
        { id: "e2", title: "Вторая заметка", status: "PUBLISHED", scheduledFor: localDay(0), publishedAt: localDay(0) },
        { id: "e3", title: "Третья заметка", status: "PUBLISHED", scheduledFor: localDay(0), publishedAt: localDay(0) },
      ],
    });
    const { container } = render(<CalendarPage />);
    const today = container.querySelector('button[aria-current="date"]') as HTMLButtonElement;
    // Пять дел на день, из них рисуются четыре: третья запись остаётся за
    // кадром, и ровно об этом говорит маркер.
    expect(today.textContent).toContain("+1");
    expect(today.textContent).not.toContain("Третья заметка");
    expect(today.getAttribute("aria-label")).toBe(
      `${cellLabel(localDay(0))} Заметка о релизе, Вторая заметка, Прогнать гейт, Чужая задача, +1`,
    );
  });
});
