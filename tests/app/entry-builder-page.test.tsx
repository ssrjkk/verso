// @vitest-environment jsdom
/**
 * Регресс V8: страница конструктора записи.
 *
 * 1. «Откатить к vN» отправлял мутацию по одному клику, хотя сервер (
 *    src/server/routers/entry.ts:431-432) перезаписывает запись и удаляет все
 *    текущие блоки; несохранённая правка редактора при этом исчезала молча.
 *    Правки блока живут только в локальном state до «Сохранить блоки», и ни
 *    индикатора, ни предупреждения об уходе со страницы не было.
 * 2. Диалог — существующий `ConfirmDialog` из src/components/modal.tsx (тот же
 *    круг, что удаление коллекции в V5), а не window.confirm: последний
 *    блокирует UI и не попадает в тесты и в тему.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
import {
  mutation,
  resetTrpcMock,
  setMutation,
  setQuery,
  utilsMock,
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
  setMutation("block.upsertMany", { result: serverBlocks });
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
    // block.upsertMany удаляет и пересоздаёт все блоки (content.ts:81-88),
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

describe("metadata version follows the actual hydrated snapshot", () => {
  const V2 = "2026-11-30T09:01:00.000Z";
  const V3 = "2026-11-30T09:02:00.000Z";
  const initial = {
    ...entry,
    collectionId: "c1",
    stageId: null,
    fieldsJson: '{"label":"original"}',
    scheduledFor: "2026-11-30T09:30:01.000Z",
  };
  const page = () => <EntryBuilderPage params={resolved({ id: "e1" })} />;
  const save = () => screen.getByRole("button", { name: "Сохранить SEO" });
  const edit = (value: string) => fireEvent.change(screen.getByLabelText("SEO-заголовок"), { target: { value } });
  const expectedVersion = (stamp: string) => expect(mutation("entry.update").mutate).toHaveBeenLastCalledWith(
    expect.objectContaining({ expectedUpdatedAt: stamp }),
  );

  beforeEach(() => {
    setQuery("entry.get", { data: initial });
    setMutation("entry.update", { result: initial });
  });

  it.each([
    { title: "Another editor's title" },
    { slug: "another-editor-slug" },
    { seoTitle: "Another editor's SEO" },
    { status: "ARCHIVED" },
    { canonicalUrl: "/changed" },
    // The local datetime input looks unchanged: the exact stored instant differs.
    { scheduledFor: "2026-11-30T09:30:01.999Z" },
    { fieldsJson: '{"label":"changed"}' },
  ])("external metadata %j cannot lend its newer version to a stale local form", async (patch) => {
    const { rerender } = render(page());
    edit("My SEO");
    setQuery("entry.get", { data: { ...initial, ...patch, updatedAt: V2 } });
    rerender(page());
    setMutation("entry.update", { error: new Error("CONFLICT: entry changed") });
    await userEvent.click(save());
    expectedVersion(STAMP);
    expect(screen.getByText(/CONFLICT: entry changed/)).toBeTruthy();
    expect((screen.getByLabelText("SEO-заголовок") as HTMLInputElement).value).toBe("My SEO");
  });

  it("allows a newer block/tag-only version when the entire persisted metadata snapshot is identical", async () => {
    const { rerender } = render(page());
    edit("My SEO");
    await userEvent.click(screen.getByRole("button", { name: "Сохранить блоки" }));
    expect(mutation("block.upsertMany").mutate).toHaveBeenCalledTimes(1);
    setQuery("entry.get", { data: { ...initial, tags: [{ tag: { name: "new-tag" } }], updatedAt: V2 } });
    rerender(page());
    setMutation("entry.update", { result: { ...initial, seoTitle: "My SEO", updatedAt: V3 } });
    await userEvent.click(save());
    expectedVersion(V2);
  });

  it("an own block write after a concurrent metadata edit must not acknowledge that external change", async () => {
    const { rerender } = render(page());
    edit("My SEO");
    setQuery("entry.get", { data: { ...initial, slug: "external-slug", updatedAt: V2 } });
    rerender(page());
    await userEvent.click(screen.getByRole("button", { name: "Сохранить блоки" }));
    setQuery("entry.get", { data: { ...initial, slug: "external-slug", updatedAt: V3 } });
    rerender(page());
    setMutation("entry.update", { error: new Error("CONFLICT: entry changed") });
    await userEvent.click(save());
    expectedVersion(STAMP);
  });

  it("advances only to the acknowledged SEO write even while the query lags or then refetches an external change", async () => {
    const { rerender } = render(page());
    edit("First edit");
    const saved = { ...initial, seoTitle: "First edit", updatedAt: V2 };
    setMutation("entry.update", { result: saved });
    await userEvent.click(save());
    expectedVersion(STAMP);
    // entry.get is intentionally still V1.
    edit("Second edit");
    setMutation("entry.update", { error: new Error("Temporary request failure") });
    await userEvent.click(save());
    expectedVersion(V2);
    setQuery("entry.get", { data: { ...saved, slug: "remote-slug", updatedAt: V3 } });
    rerender(page());
    setMutation("entry.update", { error: new Error("CONFLICT: entry changed") });
    await userEvent.click(save());
    expectedVersion(V2);
    expect((screen.getByLabelText("SEO-заголовок") as HTMLInputElement).value).toBe("Second edit");
  });

  it("an edit made before the first write is acknowledged is not discarded", async () => {
    render(page());
    const writer = mutation("entry.update").mutate;
    const completeWrite = writer.getMockImplementation()!;
    let acknowledge: (() => unknown) | undefined;
    writer.mockImplementationOnce((input, options) => {
      acknowledge = () => completeWrite(input, options);
    });
    edit("Sent edit");
    await userEvent.click(save());
    edit("Still editing");
    setMutation("entry.update", { result: { ...initial, seoTitle: "Sent edit", updatedAt: V2 } });
    await act(async () => { acknowledge!(); });
    expect((screen.getByLabelText("SEO-заголовок") as HTMLInputElement).value).toBe("Still editing");
    await userEvent.click(save());
    expect(writer).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: V2, seoTitle: "Still editing" }));
  });

  it("a revision restore rehydrates metadata and its current version together", async () => {
    render(page());
    edit("Unsaved");
    const restored = { ...initial, seoTitle: "Restored SEO", slug: "restored", updatedAt: V2 };
    setMutation("entry.restoreRevision", { result: restored });
    utilsMock("entry.get.invalidate").mockImplementationOnce(async () => {
      setQuery("entry.get", { data: restored });
    });
    await userEvent.click(screen.getByRole("button", { name: "Откатить к версии 1" }));
    await userEvent.click(screen.getByRole("button", { name: "Откатить" }));
    await waitFor(() => expect((screen.getByLabelText("SEO-заголовок") as HTMLInputElement).value).toBe("Restored SEO"));
    setMutation("entry.update", { result: restored });
    await userEvent.click(save());
    expect(mutation("entry.update").mutate).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: V2, seoTitle: "Restored SEO", slug: "restored" }));
  });

  it("an acknowledged status change does not cause the next metadata save to revert it", async () => {
    render(page());
    const published = { ...initial, status: "PUBLISHED", publishedAt: V2, updatedAt: V2 };
    setMutation("entry.publish", { result: published });
    // The publish response is entirely synthetic; no application or webhook runs.
    await userEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
    edit("Updated SEO");
    setMutation("entry.update", { result: { ...published, seoTitle: "Updated SEO", updatedAt: V3 } });
    await userEvent.click(save());
    expect(mutation("entry.update").mutate).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: V2, status: "PUBLISHED" }));
  });

  it("a status-change receipt containing unrelated external metadata cannot acknowledge it on behalf of the local SEO form", async () => {
    const { rerender } = render(page());
    const published = { ...initial, slug: "external-slug", status: "PUBLISHED", publishedAt: V2, updatedAt: V3 };
    setMutation("entry.publish", { result: published });
    await userEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
    setQuery("entry.get", { data: published });
    rerender(page());
    setMutation("entry.update", { error: new Error("CONFLICT: entry changed") });
    await userEvent.click(save());
    expectedVersion(STAMP);
  });
  it.each(["block.upsertMany", "entry.update", "entry.publish", "entry.restoreRevision"])(
    "does not allow overlapping builder writes while %s is pending",
    (pending) => {
      setMutation(pending, { isPending: true });
      render(page());
      expect((screen.getByRole("button", { name: pending === "block.upsertMany" ? /^Сохранение…$/ : "Сохранить блоки" }) as HTMLButtonElement).disabled).toBe(true);
      const buttons = screen.getAllByRole("button", { name: /Сохранить SEO|Сохранение…|Опубликовать|Публикация…|Откатить к версии 1/ });
      expect(buttons.length).toBeGreaterThanOrEqual(3);
      for (const button of buttons) expect((button as HTMLButtonElement).disabled).toBe(true);
    },
  );

  it("preserves edits while a block write is pending, then permits retry after failure", async () => {
    const { rerender } = render(page());
    setMutation("block.upsertMany", { isPending: true });
    rerender(page());
    edit("Keep typing during block save");
    await userEvent.click(hideButton());
    expect(dirtyFlag()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Сохранение…" }));
    expect(mutation("block.upsertMany").mutate).not.toHaveBeenCalled();
    setMutation("block.upsertMany", { error: new Error("Block save failed") });
    rerender(page());
    await userEvent.click(screen.getByRole("button", { name: "Сохранить блоки" }));
    expect(screen.getByText(/Block save failed/)).toBeTruthy();
    expect(dirtyFlag()).not.toBeNull();
    expect((screen.getByLabelText("SEO-заголовок") as HTMLInputElement).value).toBe("Keep typing during block save");
    setMutation("block.upsertMany", { result: serverBlocks });
    await userEvent.click(screen.getByRole("button", { name: "Сохранить блоки" }));
    expect(mutation("block.upsertMany").mutate).toHaveBeenCalledTimes(2);
  });

  it("an already opened restore dialog cannot confirm while another write is pending", async () => {
    const { rerender } = render(page());
    await userEvent.click(screen.getByRole("button", { name: "Откатить к версии 1" }));
    setMutation("block.upsertMany", { isPending: true });
    rerender(page());
    const confirm = screen.getByRole("button", { name: "Выполняется…" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(mutation("entry.restoreRevision").mutate).not.toHaveBeenCalled();
    setMutation("block.upsertMany", { result: serverBlocks });
    rerender(page());
    await userEvent.click(screen.getByRole("button", { name: "Откатить" }));
    expect(mutation("entry.restoreRevision").mutate).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("same-timestamp refetch never licenses different persisted metadata (changed: %s)", async (changed) => {
    const { rerender } = render(page());
    edit("Keep my SEO");
    setQuery("entry.get", { data: changed ? { ...initial, slug: "different-same-version" } : { ...initial } });
    rerender(page());
    await userEvent.click(save());
    if (changed) {
      expect(mutation("entry.update").mutate).not.toHaveBeenCalled();
      expect(screen.getByText(/Запись изменена другим пользователем/)).toBeTruthy();
      expect((screen.getByLabelText("SEO-заголовок") as HTMLInputElement).value).toBe("Keep my SEO");
    } else {
      expectedVersion(STAMP);
    }
  });

});
