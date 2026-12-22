// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
import {
  mutation,
  queryArgs,
  queryRefetch,
  resetTrpcMock,
  setMutation,
  setQuery,
  utilsMock,
} from "../helpers/trpc-mock";

// Форму и экспорт здесь проверяет не страница, а их собственные тесты;
// заглушки оставляют в изоляции только поведение самой страницы.
vi.mock("@/components/entries/EntryForm", () => ({
  EntryForm: ({ onSaved, collectionId, initial }: { onSaved?: () => void; collectionId?: string; initial?: { title?: string; collectionId?: string } }) => (
    <div data-testid="entry-form">
      <span>форма для {collectionId ?? initial?.collectionId} · {initial?.title ?? "новая"}</span>
      <button type="button" onClick={onSaved}>
        SavedStub
      </button>
    </div>
  ),
}));
vi.mock("@/components/collections/CsvButtons", () => ({
  ExportButton: () => <button type="button">Экспорт CSV (фильтр)</button>,
}));

import CollectionDetail from "@/app/(dashboard)/collections/[slug]/page";

/**
 * React читает `use(thenable)` синхронно, если у themable проставлен статус
 * fulfilled: обычный Promise.resolve заставил бы компонент подвиснуть на первом
 * рендере, а Suspense в этом тесте нет.
 */
function resolved<T>(value: T): Promise<T> {
  return {
    then: (onFul?: (v: T) => unknown) => Promise.resolve(value).then(onFul),
    catch: () => undefined,
    finally: () => undefined,
    status: "fulfilled",
    value,
  } as unknown as Promise<T>;
}

const page = (slug = "cases") => <CollectionDetail params={resolved({ slug })} />;

/** Свежий JSX-элемент на каждый вызов — иначе rerender не пересобирает рендер. */
function renderPage() {
  const utils = render(page());
  return { ...utils, refresh: () => utils.rerender(page()) };
}

// Ключи по живому контракту схемы: нижний регистр с _ и без зарезервированных
// имён (author, title, status …) — иначе parseCollectionSchema отдаёт [] и
// таблица молча теряет все колонки.
const schemaJson = JSON.stringify([
  { key: "lead", label: "Автор", type: "text" },
  { key: "event_date", label: "Дата", type: "date" },
  { key: "featured", label: "В топе", type: "checkbox" },
]);

function collection(overrides: Record<string, unknown> = {}) {
  return { id: "c1", name: "Кейсы", slug: "cases", description: "Описание", schemaJson, ...overrides };
}

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: "e1",
    title: "Первый кейс",
    slug: "pervy",
    excerpt: "Кратко",
    status: "DRAFT",
    fieldsJson: JSON.stringify({ lead: "Аня", event_date: "2026-03-01", featured: true }),
    tags: [{ tag: { name: "новости" } }],
    scheduledFor: null,
    seoTitle: null,
    seoDescription: null,
    updatedAt: "2026-03-02T10:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  resetTrpcMock();
  setQuery("collection.get", { data: collection() });
  setQuery("entry.list", { data: [entry()] });
});

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

describe("/collections/[slug] — состояния данных", () => {
  it("ошибка коллекции — это alert, а не «Ничего не найдено»", () => {
    setQuery("collection.get", {
      isError: true,
      error: new Error("FORBIDDEN: нужна роль ADMIN"),
    });
    renderPage();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Не удалось загрузить коллекцию");
    expect(alert.textContent).toContain("FORBIDDEN: нужна роль ADMIN");
    // Пустой список был бы правдоподобной ложью: пользователь решил бы, что
    // записей нет, а не что у него нет прав.
    expect(screen.queryByText("Ничего не найдено")).toBeNull();
    // И запрос записей не должен уходить без id коллекции.
    expect(queryArgs("entry.list")?.[1]).toMatchObject({ enabled: false });
  });

  it("кнопка Повторить в алерте коллекции дёргает refetch", async () => {
    setQuery("collection.get", { isError: true, error: new Error("500") });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(queryRefetch("collection.get")).toHaveBeenCalledTimes(1);
  });

  it("пока коллекция не получена — aria-busy и текст загрузки", () => {
    setQuery("collection.get", { data: undefined, isPending: true });
    renderPage();
    expect(screen.getByText("Загрузка…").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ошибка записей — алерт со своим refetch, пустое состояние скрыто", async () => {
    setQuery("entry.list", { isError: true, error: new Error("NETWORK_ERROR") });
    renderPage();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Не удалось загрузить записи");
    expect(alert.textContent).toContain("NETWORK_ERROR");
    expect(screen.queryByText("Ничего не найдено")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(queryRefetch("entry.list")).toHaveBeenCalledTimes(1);
  });

  it("пустой ответ без ошибки — пустое состояние и рабочий сброс фильтров", async () => {
    setQuery("entry.list", { data: [] });
    renderPage();
    expect(screen.getByText("Ничего не найдено")).toBeTruthy();

    await userEvent.type(screen.getByRole("textbox", { name: "Тег" }), "мусор");
    await userEvent.click(screen.getByRole("button", { name: "Сбросить фильтры" }));
    expect((screen.getByRole("textbox", { name: "Тег" }) as HTMLInputElement).value).toBe("");
    // Сброс — только про фильтры: мутаций страница не делает.
    expect(mutation("entry.remove").mutate).not.toHaveBeenCalled();
  });
});

describe("/collections/[slug] — фильтры и таблица", () => {
  it("статус и поиск уходят в запрос, «Все статусы» — нет", async () => {
    renderPage();
    expect(queryArgs("entry.list")?.[0]).toEqual({ collectionId: "c1", limit: 200 });

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Статус" }), "PUBLISHED");
    await waitFor(() =>
      expect(queryArgs("entry.list")?.[0]).toMatchObject({ collectionId: "c1", status: "PUBLISHED" }),
    );

    await userEvent.type(screen.getByRole("textbox", { name: "Поиск" }), "  кейс  ");
    await waitFor(() => expect(queryArgs("entry.list")?.[0]).toMatchObject({ search: "кейс" }));

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Статус" }), "ALL");
    await waitFor(() => {
      const arg = queryArgs("entry.list")?.[0] as Record<string, unknown>;
      expect("status" in arg).toBe(false);
    });
  });

  it("полная страница списка предлагает показать ещё и поднимает limit", async () => {
    const many = Array.from({ length: 200 }, (_, i) => entry({ id: `e${i}`, title: `T${i}` }));
    setQuery("entry.list", { data: many });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    expect(queryArgs("entry.list")?.[0]).toMatchObject({ limit: 400 });
  });

  it("фильтр по тегу режет список на клиенте без нового запроса", async () => {
    setQuery("entry.list", {
      data: [entry(), entry({ id: "e2", title: "Другое", tags: [{ tag: { name: "интервью" } }] })],
    });
    renderPage();
    const before = queryArgs("entry.list");

    await userEvent.type(screen.getByRole("textbox", { name: "Тег" }), "ИНТЕРВЬЮ");
    await waitFor(() => expect(screen.queryByRole("link", { name: "Первый кейс" })).toBeNull());
    expect(screen.getByRole("link", { name: "Другое" })).toBeTruthy();
    // Регистр не важен, и фильтр клиентский: аргументы запроса те же, тега
    // на сервере не существует.
    expect(queryArgs("entry.list")).toEqual(before);
    expect((queryArgs("entry.list")?.[0] as Record<string, unknown>).tag).toBeUndefined();
  });

  it("колонки схемы рендерят значения полей по типу", () => {
    renderPage();
    for (const label of ["Автор", "Дата", "В топе"]) {
      expect(screen.getByRole("columnheader", { name: label })).toBeTruthy();
    }
    const cells = rowCells("Первый кейс");
    expect(cells).toContain("Аня");
    expect(cells).toContain("Да");
    // V1: date-only читается как полночная UTC-дата и форматируется в UTC,
    // иначе в западных часовых поясах «1 марта» превращалось в «28 фев.».
    expect(cells).toContain("1 мар. 2026 г.");
  });

  it("пустое значение поля — прочерк, а не undefined", () => {
    setQuery("entry.list", { data: [entry({ fieldsJson: JSON.stringify({ lead: "" }) })] });
    renderPage();
    const cells = rowCells("Первый кейс");
    // lead пустой, event_date и featured отсутствуют — три прочерка.
    expect(cells.filter((c) => c === "—").length).toBe(3);
    expect(cells.join("|")).not.toContain("undefined");
  });

  it("битая schemaJson не ломает таблицу", () => {
    setQuery("collection.get", { data: collection({ schemaJson: "{не json" }) });
    renderPage();
    expect(screen.queryByRole("columnheader", { name: "Автор" })).toBeNull();
    expect(screen.getByRole("link", { name: "Первый кейс" })).toBeTruthy();
  });
});

describe("/collections/[slug] — разрушающие действия", () => {
  it("удаление требует подтверждения в диалоге и только затем шлёт мутацию", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Удалить Первый кейс" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain("вместе с блоками, тегами и историей ревизий");
    expect(mutation("entry.remove").mutate).not.toHaveBeenCalled();

    await userEvent.click(withinDialog("Удалить"));
    expect(mutation("entry.remove").mutate).toHaveBeenCalledWith({ id: "e1" });
    expect(utilsMock("entry.list.invalidate")).toHaveBeenCalledTimes(1);
    expect(utilsMock("collection.get.invalidate")).toHaveBeenCalledWith({ slug: "cases" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("пока удаление в полёте — подтверждение заблокировано и Escape не закрывает", async () => {
    const { refresh } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Удалить Первый кейс" }));

    setMutation("entry.remove", { isPending: true });
    refresh();
    const busy = withinDialog("Выполняется…");
    expect(busy.hasAttribute("disabled")).toBe(true);

    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();

    // Ответ пришёл — диалог закрылся сам, onSuccess не «забылся».
    setMutation("entry.remove", { isPending: false, result: { id: "e1" } });
    refresh();
    expect(withinDialog("Удалить").hasAttribute("disabled")).toBe(false);
    await userEvent.click(withinDialog("Удалить"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ошибка удаления остаётся в диалоге, а не глотается", async () => {
    setMutation("entry.remove", { error: new Error("CONFLICT: запись опубликована") });
    const { refresh } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Удалить Первый кейс" }));
    await userEvent.click(withinDialog("Удалить"));
    refresh(); // мок не самовозбуждается, реальный клиент перерисовал бы сам

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("CONFLICT: запись опубликована");
    expect(screen.getByRole("dialog").textContent).toContain("Первый кейс");
    expect(screen.getByRole("dialog").textContent).toContain("Отменить это нельзя");
  });

  it("отмена ничего не удаляет и закрывает диалог", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Удалить Первый кейс" }));
    await userEvent.click(withinDialog("Отмена"));
    expect(mutation("entry.remove").mutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("для опубликованной — архив, для черновика — публикация", async () => {
    setQuery("entry.list", {
      data: [entry({ status: "PUBLISHED" }), entry({ id: "e2", title: "Черновик", status: "DRAFT" })],
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Архивировать Первый кейс" }));
    expect(mutation("entry.update").mutate).toHaveBeenCalledWith({ id: "e1", status: "ARCHIVED" });
    await userEvent.click(screen.getByRole("button", { name: "Опубликовать Черновик" }));
    expect(mutation("entry.publish").mutate).toHaveBeenCalledWith({ id: "e2" });
    // Публикация не должна дёргать entry.update, и наоборот.
    expect(mutation("entry.update").mutate).toHaveBeenCalledTimes(1);
    expect(mutation("entry.publish").mutate).toHaveBeenCalledTimes(1);
  });
});

describe("/collections/[slug] — создание и редактирование", () => {
  it("«Создать запись» открывает модальный слой с формой", async () => {
    renderPage();
    expect(screen.queryByTestId("entry-form")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Создать запись" }));
    expect(screen.getByRole("dialog", { name: "Новая запись" })).toBeTruthy();
    expect(screen.getByTestId("entry-form").textContent).toContain("форма для c1 · новая");
  });

  it("сохранение формы закрывает слой и инвалидирует список", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Создать запись" }));
    await userEvent.click(screen.getByRole("button", { name: "SavedStub" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(utilsMock("entry.list.invalidate")).toHaveBeenCalledTimes(1);
  });

  it("«Ред.» открывает слой с данными записи", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Ред." }));
    expect(screen.getByRole("dialog", { name: "Редактировать запись" })).toBeTruthy();
    expect(screen.getByTestId("entry-form").textContent).toContain("форма для c1 · Первый кейс");
  });

  it("Escape закрывает слой создания и возвращает фокус на кнопку", async () => {
    renderPage();
    const open = screen.getByRole("button", { name: "Создать запись" }) as HTMLElement;
    open.focus();
    await userEvent.click(open);
    expect(screen.getByRole("dialog", { name: "Новая запись" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(open);
    expect(document.body.style.overflow).toBe("");
  });
});

function rowCells(title: string): string[] {
  const row = screen.getByRole("link", { name: title }).closest("tr");
  return Array.from(row?.querySelectorAll("td") ?? []).map((td) => td.textContent ?? "");
}

function withinDialog(name: string): HTMLElement {
  const dialog = screen.getByRole("dialog");
  const btn = Array.from(dialog.querySelectorAll("button")).find(
    (b) => (b.textContent ?? "").trim() === name,
  );
  if (!btn) throw new Error(`В диалоге нет кнопки «${name}»`);
  return btn as HTMLElement;
}
