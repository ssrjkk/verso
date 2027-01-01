// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
import { mutation, resetTrpcMock, setQuery, setMutation } from "../helpers/trpc-mock";
import { EntryForm } from "@/components/entries/EntryForm";
import EntryBuilderPage from "@/app/(dashboard)/entries/[id]/page";

// The second occurrence of 01:30 in New York. It also has sub-minute precision
// which neither editor's datetime-local input displays, regardless of time zone.
const original = "2026-11-01T06:30:45.678Z";
const entry = { id: "e1", title: "Article", slug: "article", collectionId: "c1", scheduledFor: new Date(original), revisions: [], status: "SCHEDULED", updatedAt: new Date(original) };

beforeEach(() => {
  resetTrpcMock();
  setQuery("collection.list", { data: [] });
  setQuery("entry.get", { data: entry });
  setQuery("block.list", { data: [] });
  setMutation("entry.update", { result: entry });
  setMutation("entry.setTags", { result: entry });
});
afterEach(cleanup);

function renderEditor(builder: boolean): HTMLInputElement {
  if (builder) {
    const params = Object.assign(Promise.resolve({ id: "e1" }), { status: "fulfilled", value: { id: "e1" } });
    render(<EntryBuilderPage params={params} />);
  } else {
    render(<EntryForm initial={entry} schema={[]} />);
  }
  return screen.getByLabelText(builder ? "Запланировать на" : "Публикация по расписанию") as HTMLInputElement;
}

describe.each(["form", "builder"] as const)("%s scheduled publication", (editor) => {
  it.each(["untouched", "rescheduled", "cleared"] as const)("saves the correct instant when %s", async (action) => {
    const builder = editor === "builder";
    const input = renderEditor(builder);
    expect(input.value).not.toBe("");
    await userEvent.type(screen.getByLabelText(builder ? "SEO-заголовок" : "SEO title"), "New SEO title");
    const replacement = "2026-11-02T09:15";
    if (action !== "untouched") fireEvent.change(input, { target: { value: action === "cleared" ? "" : replacement } });
    await userEvent.click(screen.getByRole("button", { name: builder ? "Сохранить SEO" : "Сохранить" }));
    const expected = action === "untouched" ? original : action === "cleared" ? null : new Date(replacement).toISOString();
    const update = mutation("entry.update");
    expect(builder ? update.mutate : update.mutateAsync).toHaveBeenLastCalledWith(expect.objectContaining({ seoTitle: "New SEO title", scheduledFor: expected }));
  });

  it.each(["cleared", "rescheduled"] as const)("re-entering the initial minute after saving a %s schedule is a fresh choice", async (action) => {
    const builder = editor === "builder";
    const input = renderEditor(builder);
    const originalMinute = input.value;
    const save = screen.getByRole("button", { name: builder ? "Сохранить SEO" : "Сохранить" });
    const firstValue = action === "cleared" ? "" : "2026-11-02T09:15";
    const firstIso = firstValue ? new Date(firstValue).toISOString() : null;
    setMutation("entry.update", { result: { ...entry, scheduledFor: firstIso, updatedAt: new Date("2026-11-01T08:00:00Z") } });
    // Model a partially saved form as well: the entry write succeeds before tags fail.
    if (!builder && action === "cleared") setMutation("entry.setTags", { error: new Error("Tag save failed") });
    fireEvent.change(input, { target: { value: firstValue } });
    await userEvent.click(save);
    const update = mutation("entry.update");
    const writer = builder ? update.mutate : update.mutateAsync;
    expect(writer).toHaveBeenLastCalledWith(expect.objectContaining({ scheduledFor: firstIso }));
    if (!builder && action === "cleared") {
      expect(screen.getByRole("alert").textContent).toContain("Tag save failed");
      setMutation("entry.setTags", { result: entry });
    }
    fireEvent.change(input, { target: { value: originalMinute } });
    await userEvent.click(save);
    expect(writer).toHaveBeenCalledTimes(2);
    expect(writer).toHaveBeenLastCalledWith(expect.objectContaining({ scheduledFor: new Date(originalMinute).toISOString() }));
  });
});
