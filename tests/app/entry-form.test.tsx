// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
import { mutation, resetTrpcMock, setMutation, setQuery } from "../helpers/trpc-mock";
import { EntryForm } from "@/components/entries/EntryForm";

const FIRST_VERSION = "2026-03-02T10:00:00.000Z";
const SECOND_VERSION = "2026-03-02T10:01:00.000Z";
const THIRD_VERSION = "2026-03-02T10:02:00.000Z";

beforeEach(() => {
  resetTrpcMock();
  setQuery("collection.list", { data: [] });
  setMutation("entry.update", { result: { id: "e1", updatedAt: new Date(SECOND_VERSION) } });
  setMutation("entry.setTags", { result: { id: "e1", updatedAt: new Date(THIRD_VERSION) } });
});

afterEach(cleanup);

describe("EntryForm: редактирование", () => {
  it("шлёт updatedAt для оптимистичной блокировки и очищает пустые анонс/SEO", async () => {
    render(
      <EntryForm
        schema={[]}
        initial={{
          id: "e1",
          title: "Заголовок",
          slug: "zag",
          collectionId: "c1",
          excerpt: "",
          fieldsJson: "{}",
          tags: [],
          scheduledFor: null,
          seoTitle: "",
          seoDescription: "",
          updatedAt: "2026-03-02T10:00:00.000Z",
        }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(mutation("entry.update").mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "e1",
        title: "Заголовок",
        // Пустая строка — явная очистка: undefined оставил бы старое значение.
        excerpt: "",
        seoTitle: "",
        seoDescription: "",
        scheduledFor: null,
        expectedUpdatedAt: "2026-03-02T10:00:00.000Z",
      }),
    );
  });

  it("CONFLICT от сервера показывается, а не теряется", async () => {
    setMutation("entry.update", {
      error: new Error("CONFLICT: Запись изменена другим пользователем"),
    });
    render(
      <EntryForm
        schema={[]}
        initial={{
          id: "e1",
          title: "Заголовок",
          slug: "zag",
          collectionId: "c1",
          fieldsJson: "{}",
          updatedAt: "2026-03-02T10:00:00.000Z",
        }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(screen.getByRole("alert").textContent).toContain("Запись изменена другим пользователем");
    expect(mutation("entry.setTags").mutateAsync).not.toHaveBeenCalled();
  });

  it("после сбоя setTags повторное сохранение обновляет созданную запись, а не дублирует", async () => {
    setQuery("collection.list", {
      data: [{ id: "c1", name: "Статьи", slug: "posts", schemaJson: "[]" }],
    });
    setMutation("entry.create", { result: { id: "e2", updatedAt: new Date(SECOND_VERSION) } });
    setMutation("entry.update", { result: { id: "e2", updatedAt: new Date(SECOND_VERSION) } });
    setMutation("entry.setTags", { error: new Error("db down") });

    render(<EntryForm />);
    await userEvent.selectOptions(screen.getByLabelText("Коллекция *"), "c1");
    await userEvent.type(screen.getByLabelText("Заголовок *"), "Новая запись");
    await userEvent.click(screen.getByRole("button", { name: "Создать" }));

    expect(mutation("entry.create").mutateAsync).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toContain("db down");

    // Вторая попытка: запись уже существует, значит update, а не create.
    setMutation("entry.setTags", { result: { id: "e2", updatedAt: new Date(THIRD_VERSION) } });
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(mutation("entry.create").mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutation("entry.update").mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "e2", expectedUpdatedAt: SECOND_VERSION }),
    );
    expect(mutation("entry.setTags").mutateAsync).toHaveBeenLastCalledWith({
      entryId: "e2",
      tags: [],
    });
  });
});

it.each([false, true])("retries tags after a saved edit (external edit: %s)", async (externalEdit) => {
  // Model the server's real optimistic version check: only the acknowledged
  // update can advance this form's expected version, never a later editor's work.
  let currentVersion = FIRST_VERSION;
  const update = mutation("entry.update").mutateAsync.mockImplementation(async (input: { expectedUpdatedAt?: string }) => {
    if (input.expectedUpdatedAt !== currentVersion) throw new Error("CONFLICT: entry changed");
    currentVersion = SECOND_VERSION;
    return { id: "e1", updatedAt: new Date(currentVersion) };
  });
  setMutation("entry.setTags", { error: new Error("Tag save failed") });
  const onSaved = vi.fn();
  const { container } = render(
    <EntryForm
      schema={[]}
      initial={{ id: "e1", title: "Article", slug: "article", collectionId: "c1", tags: ["original"], updatedAt: FIRST_VERSION }}
      onSaved={onSaved}
    />,
  );
  const tags = container.querySelector<HTMLInputElement>("#entry-tags")!;
  await userEvent.clear(tags);
  await userEvent.type(tags, "new-tag");
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("alert").textContent).toContain("Tag save failed");
  expect(onSaved).not.toHaveBeenCalled();
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: FIRST_VERSION }));
  expect(mutation("entry.setTags").mutateAsync).toHaveBeenCalledTimes(1);
  expect(tags.value).toBe("new-tag");

  if (externalEdit) currentVersion = THIRD_VERSION;
  setMutation("entry.setTags", { result: { id: "e1", updatedAt: new Date(THIRD_VERSION) } });
  await userEvent.click(screen.getByRole("button"));
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: SECOND_VERSION }));
  if (externalEdit) {
    expect(screen.getByRole("alert").textContent).toContain("CONFLICT: entry changed");
    expect(mutation("entry.setTags").mutateAsync).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith("e1"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mutation("entry.setTags").mutateAsync).toHaveBeenLastCalledWith({ entryId: "e1", tags: ["new-tag"] });
    expect(mutation("entry.setTags").mutateAsync).toHaveBeenCalledTimes(2);
  }
});

it("uses the acknowledged SEO version when retrying a partially saved new entry", async () => {
  setQuery("collection.list", { data: [{ id: "c1", name: "Articles", slug: "articles", schemaJson: "[]" }] });
  setMutation("entry.create", { result: { id: "e2", updatedAt: new Date(FIRST_VERSION) } });
  setMutation("entry.update", { result: { id: "e2", updatedAt: new Date(SECOND_VERSION) } });
  setMutation("entry.setTags", { error: new Error("Tag save failed") });
  const onSaved = vi.fn();
  const { container } = render(<EntryForm collectionId="c1" onSaved={onSaved} />);
  await userEvent.type(container.querySelector<HTMLInputElement>("#entry-title")!, "Article");
  await userEvent.type(container.querySelector<HTMLInputElement>("#entry-seo-title")!, "SEO title");
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("alert").textContent).toContain("Tag save failed");
  expect(mutation("entry.update").mutateAsync).toHaveBeenLastCalledWith({ id: "e2", seoTitle: "SEO title", expectedUpdatedAt: FIRST_VERSION });
  expect(onSaved).not.toHaveBeenCalled();

  setMutation("entry.setTags", { result: { id: "e2", updatedAt: new Date(THIRD_VERSION) } });
  await userEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith("e2"));
  expect(mutation("entry.create").mutateAsync).toHaveBeenCalledTimes(1);
  expect(mutation("entry.update").mutateAsync).toHaveBeenLastCalledWith(expect.objectContaining({ id: "e2", expectedUpdatedAt: SECOND_VERSION }));
});
