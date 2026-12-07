// @vitest-environment jsdom
/**
 * Регресс V8: страница конструктора записи.
 *
 * 1. «Откатить к vN» отправлял мутацию по одному клику, хотя сервер (
 *    src/server/routers/entry.ts:427-428) перезаписывает запись и Удаляет все
 *    текущие блоки; несохранённая правка редактора при этом исчезала молча.
 *    Правки блока живут только в локальном state до «Сохранить блоки», и ни
 *    индикатора, ни предупреждения об уходе со страницы не было.
 * 2. Диалог — существующий `ConfirmDialog` из src/components/modal.tsx (тот же
 *    круг, что удаление коллекции в V5), а не window.confirm: последний
 *    блокирует UI и не попадает в тесты и в тему.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
import {
  mutation,
  resetTrpcMock,
  setMutation,
  setQuery,
} from "../helpers/trpc-mock";

// Редактор и превью блока — свои компоненты и свои тесты; здесь важна только
// логика страницы (локальный state блоков и подтверждения).
vi.mock("@/components/blocks/BlockEditor", () => ({ default: () => <div data-testid="block-editor" /> }));
vi.mock("@/components/blocks/BlockRender", () => ({ default: () => <div data-testid="block-render" /> }));

import EntryBuilderPage from "@/app/(dashboard)/entries/[id]/page";
import { defaultPropsJson } from "@/components/blocks/block-defaults";

/** React читает `use(thenable)` синхронно только у fulfilled-thenable. */
function resolved<T>(value: T): Promise<T> {
  return {
    then: (onFul?: (v: T) => unknown) => Promise.resolve(value).then(onFul),
    catch: () => undefined,
    finally: () => undefined,
    status: "fulfilled",
    value,
  } as unknown as Promise<T>;
}

const STAMP = "2026-11-30T09:00:00.000Z";

const serverBlocks = [
  { id: "b1", type: "HERO", order: 0, isVisible: true, propsJson: "{}" },
  { id: "b2", type: "RICH_TEXT", order: 1, isVisible: true, propsJson: "{}" },
];

const entry = {
  id: "e1",
  title: "Тестовая запись",
  slug: "test",
  status: "DRAFT",
  excerpt: "",
  seoTitle: null,
  seoDescription: null,
  ogImageUrl: null,
  canonicalUrl: null,
  noIndex: false,
  scheduledFor: null,
  publishedAt: null,
  updatedAt: STAMP,
  revisions: [
    { id: "r2", version: 2, changeNote: "вторая", createdAt: STAMP },
    { id: "r1", version: 1, changeNote: "первая", createdAt: STAMP },
  ],
};

function seedQueries(blocks = serverBlocks) {
  setQuery("entry.get", { data: entry });
  setQuery("block.list", { data: blocks });
}

const renderPage = () => render(<EntryBuilderPage params={resolved({ id: "e1" })} />);

/** Блока два, поэтому кнопок «Скрыть блок» тоже две: берём первую по счёту. */
const hideButton = () => screen.getAllByRole("button", { name: "Скрыть блок" })[0];

/** Флаг несохранённого — по тексте: именно он читается пользователю. */
const dirtyFlag = () => screen.queryByText(/несохранённ/i);

beforeEach(() => {
  resetTrpcMock();
  seedQueries();
  setMutation("entry.restoreRevision", { result: { id: "e1" } });
  setMutation("block.upsertMany", { result: { ok: true } });
});

afterEach(() => {
  cleanup();
});

describe("откат к ревизии", () => {
  it("один клик по «Откатить» не отправляет мутацию", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Откатить к версии 1" }));
    expect(mutation("entry.restoreRevision").mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("диалог называет, что будет перезаписано, и подтверждается отдельной кнопкой", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Откатить к версии 1" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("v1");
    expect(dialog.textContent).toMatch(/блок/i);
    await userEvent.click(screen.getByRole("button", { name: "Откатить" }));
    expect(mutation("entry.restoreRevision").mutate).toHaveBeenCalledTimes(1);
    expect(mutation("entry.restoreRevision").mutate).toHaveBeenCalledWith({
      entryId: "e1",
      revisionId: "r1",
    });
  });

  it("отмена закрывает диалог и не трогает запись", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Откатить к версии 1" }));
    await userEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mutation("entry.restoreRevision").mutate).not.toHaveBeenCalled();
  });

  it("текущую версию откатывать нельзя", () => {
    renderPage();
    const current = screen.getByRole("button", {
      name: "Текущая версия v2",
    }) as HTMLButtonElement;
    expect(current.disabled).toBe(true);
  });
});

describe("несохранённые правки блоков", () => {
  it("сразу после загрузки флага нет: локальные блоки равны серверным", () => {
    renderPage();
    expect(dirtyFlag()).toBeNull();
  });

  it("правка блока показывает флаг", async () => {
    renderPage();
    await userEvent.click(hideButton());
    expect(dirtyFlag()).not.toBeNull();
    expect(dirtyFlag()?.textContent).toMatch(/блок/i);
  });

  it("добавление блока показывает флаг", async () => {
    renderPage();
    await userEvent.click(screen.getAllByRole("button", { name: /^\+ / })[0]);
    expect(dirtyFlag()).not.toBeNull();
  });

  it("добавленный блок после сохранения перестаёт считаться несохранённым", async () => {
    // block.upsertMany удаляет и пересоздаёт все блоки (content.ts:80-86),
    // поэтому у нового блока серверный id появляется только в ответе мутации.
    // Без сверки id флаг «несохранённые правки» горел бы до перезагрузки.
    const saved = [
      { id: "b1", type: "HERO", order: 0, isVisible: true, propsJson: "{}" },
      { id: "b2", type: "RICH_TEXT", order: 1, isVisible: true, propsJson: "{}" },
      { id: "b9", type: "HERO", order: 2, isVisible: true, propsJson: defaultPropsJson("HERO") },
    ];
    setMutation("block.upsertMany", { result: saved });
    const { rerender } = renderPage();
    await userEvent.click(screen.getAllByRole("button", { name: /^\+ / })[0]);
    expect(dirtyFlag()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Сохранить блоки" }));
    expect(mutation("block.upsertMany").mutate).toHaveBeenCalledTimes(1);
    expect(mutation("block.upsertMany").mutate.mock.calls[0][0]).toMatchObject({
      blocks: [
        { id: "b1", order: 0 },
        { id: "b2", order: 1 },
        { order: 2 },
      ],
    });
    seedQueries(saved);
    rerender(<EntryBuilderPage params={resolved({ id: "e1" })} />);
    expect(dirtyFlag()).toBeNull();
  });

  it("уход со страницы при несохранённых правках подтверждается браузером", async () => {
    renderPage();
    const before = () => {
      const ev = new Event("beforeunload", { cancelable: true, bubbles: false });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(before()).toBe(false);
    await userEvent.click(hideButton());
    expect(before()).toBe(true);
  });

  it("сохранение и свежий снимок сервера снимают флаг", async () => {
    const { rerender } = renderPage();
    await userEvent.click(hideButton());
    expect(dirtyFlag()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Сохранить блоки" }));
    expect(mutation("block.upsertMany").mutate).toHaveBeenCalledTimes(1);
    // Сервер отвечает тем же, что прислали: следующий снимок block.list чист.
    seedQueries(
      serverBlocks.map((b, i) => ({ ...b, isVisible: i !== 0, propsJson: b.propsJson })),
    );
    rerender(<EntryBuilderPage params={resolved({ id: "e1" })} />);
    expect(dirtyFlag()).toBeNull();
  });
});
