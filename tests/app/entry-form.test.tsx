// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
import { mutation, resetTrpcMock, setMutation, setQuery } from "../helpers/trpc-mock";
import { EntryForm } from "@/components/entries/EntryForm";

beforeEach(() => {
  resetTrpcMock();
  setQuery("collection.list", { data: [] });
  setMutation("entry.update", { result: { id: "e1" } });
  setMutation("entry.setTags", { result: { ok: true } });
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
});
