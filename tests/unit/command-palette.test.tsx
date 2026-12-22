// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "u1", role: "ADMIN" } }, isPending: false }),
}));

import { resetTrpcMock, setQuery } from "../helpers/trpc-mock";
import { CommandPalette } from "@/components/command-palette";

/** Settled-ответ по трём запросам: одна коллекция, одна запись, один файл. */
function withResults(): void {
  setQuery("collection.list", { data: [{ name: "Посты", slug: "posts" }] });
  setQuery("entry.list", { data: [{ id: "e1", title: "Первая запись", status: "PUBLISHED" }] });
  setQuery("media.list", { data: [{ filename: "cover.png", folder: "/" }] });
}

/** Ровно та ситуация, в которой активная опция уезжает за край контейнера. */
function withEntries(count: number): void {
  setQuery("collection.list", { data: [] });
  setQuery("media.list", { data: [] });
  setQuery(
    "entry.list",
    {
      data: Array.from({ length: count }, (_, i) => ({
        id: `e${i}`,
        title: `Запись ${i}`,
        status: "DRAFT",
      })),
    },
  );
}

async function openPalette(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getByRole("button", { name: /поиск/i });
  await user.click(trigger);
  await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
  return { trigger, box: screen.getByRole("combobox") };
}

beforeEach(() => {
  resetTrpcMock();
  mocks.push.mockClear();
  // jsdom не раскладывает блоки: Geometry нет, а факт вызова проверить можно.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
});

describe("CommandPalette", () => {
  it("открывается с фокусом в поле поиска", async () => {
    const user = userEvent.setup();
    withResults();
    render(<CommandPalette />);
    const { box } = await openPalette(user);
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole("dialog", { name: "Глобальный поиск по контенту" })).toBeTruthy();
  });

  it("Escape закрывает палитру и возвращает фокус на кнопку-триггер", async () => {
    const user = userEvent.setup();
    withResults();
    render(<CommandPalette />);
    const { trigger, box } = await openPalette(user);
    expect(document.activeElement).toBe(box);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // До FIX: фокус после закрытия падал на body, и следующий Tab начинал обход
    // с начала документа, а не с кнопки, из которой палитру открыли.
    expect(document.activeElement).toBe(trigger);
  });

  it("опции не участвуют в Tab-обходе, фокус остаётся в диалоге", async () => {
    const user = userEvent.setup();
    withResults();
    render(<CommandPalette />);
    const { box } = await openPalette(user);

    const options = screen.getAllByRole("option");
    expect(options.length).toBe(3);
    for (const opt of options) expect(opt.getAttribute("tabindex")).toBe("-1");

    // Страница под подложкой остаётся focusable, поэтому Tab обязан остаться в
    // диалоге: combobox-паттерн держит фокус на поле ввода.
    await user.tab();
    expect(document.activeElement).toBe(box);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(box);
  });

  it("пока запросы в полёте — статус «Поиск…», а не «Ничего не найдено»", async () => {
    const user = userEvent.setup();
    setQuery("collection.list", { isPending: true });
    setQuery("entry.list", { isPending: true });
    setQuery("media.list", { isPending: true });
    render(<CommandPalette />);
    await openPalette(user);

    expect(screen.getByRole("status").textContent).toBe("Поиск…");
    expect(screen.queryByText("Ничего не найдено")).toBeNull();
  });

  it("ошибка запроса — это alert, а не пустой результат", async () => {
    const user = userEvent.setup();
    setQuery("collection.list", { data: [] });
    setQuery("entry.list", { isError: true, error: new Error("500") });
    setQuery("media.list", { data: [] });
    render(<CommandPalette />);
    await openPalette(user);

    expect(screen.getByRole("alert").textContent).toContain("Поиск недоступен: 500");
    expect(screen.queryByText("Ничего не найдено")).toBeNull();
  });

  it("пустой ответ после загрузки — честное «Ничего не найдено»", async () => {
    const user = userEvent.setup();
    setQuery("collection.list", { data: [] });
    setQuery("entry.list", { data: [] });
    setQuery("media.list", { data: [] });
    render(<CommandPalette />);
    await openPalette(user);

    expect(screen.getByText("Ничего не найдено")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("стрелки двигают активную опцию, прокручивают её и не дают убежать за границы", async () => {
    const user = userEvent.setup();
    withEntries(8);
    render(<CommandPalette />);
    const { box } = await openPalette(user);

    expect(box.getAttribute("aria-activedescendant")).toBe("palette-option-0");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowDown}");
    expect(box.getAttribute("aria-activedescendant")).toBe("palette-option-2");
    expect(screen.getAllByRole("option")[2].getAttribute("aria-selected")).toBe("true");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    await user.keyboard("{ArrowUp}");
    expect(box.getAttribute("aria-activedescendant")).toBe("palette-option-1");

    // Ниже края списка ходить некуда: активная остаётся на последней.
    for (let i = 0; i < 12; i++) await user.keyboard("{ArrowDown}");
    expect(box.getAttribute("aria-activedescendant")).toBe("palette-option-7");
    for (let i = 0; i < 12; i++) await user.keyboard("{ArrowUp}");
    expect(box.getAttribute("aria-activedescendant")).toBe("palette-option-0");

    await user.keyboard("{Enter}");
    expect(mocks.push).toHaveBeenCalledWith("/entries/e0");
  });

  it("клик по опции ведёт по её ссылке и возвращает фокус", async () => {
    const user = userEvent.setup();
    withResults();
    render(<CommandPalette />);
    await openPalette(user);

    await user.click(screen.getAllByRole("option")[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.push).toHaveBeenCalledWith("/collections/posts");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /поиск/i }));
  });

  it("клик по подложке закрывает, клик внутри панели — нет", async () => {
    const user = userEvent.setup();
    withResults();
    render(<CommandPalette />);
    const { box } = await openPalette(user);

    await user.click(box);
    expect(screen.getByRole("dialog")).toBeTruthy();

    const overlay = screen.getByRole("dialog").parentElement as HTMLElement;
    await user.click(overlay);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
