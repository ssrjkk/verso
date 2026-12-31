// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then(m => ({ trpc: m.trpc })));
import { mutation, resetTrpcMock, setMutation } from "../helpers/trpc-mock";
import { ImportButton } from "@/components/collections/CsvButtons";

beforeEach(resetTrpcMock);
afterEach(cleanup);

describe("ImportButton totals", () => {
  it.each([
    [{ imported: 2, skipped: 0, conflicts: 1 }, "Импортировано: 2, пропущено: 0, конфликтов: 1"],
    [{ imported: 1, skipped: 2, conflicts: 0 }, "Импортировано: 1, пропущено: 2"],
    [{ imported: 1, skipped: 0, conflicts: 2, invalid: 3 }, "Импортировано: 1, пропущено: 0, конфликтов: 2, не прошло проверку полей: 3"],
    [{ imported: 0, skipped: 0 }, "Импортировано: 0, пропущено: 0"],
  ])("reports actual result %j", async (result, expected) => {
    setMutation("collection.importCsv", { result });
    const onDone = vi.fn();
    const { container } = render(<ImportButton collectionId="c1" onDone={onDone} />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const csv = "title,slug\nExample,example";
    const file = new File([csv], "test.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => csv });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(expected));
    expect(mutation("collection.importCsv").mutate).toHaveBeenCalledWith({ collectionId: "c1", csv });
    expect(onDone).toHaveBeenCalledWith(result);
  });
});
