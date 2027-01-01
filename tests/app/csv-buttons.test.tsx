// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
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

it("reports a local file read failure and retries the same selected CSV", async () => {
  const csv = "title,slug\nExample,example";
  const file = new File([csv], "example.csv", { type: "text/csv" });
  let finishRead!: (value: string) => void;
  const read = vi.fn<() => Promise<string>>()
    .mockRejectedValueOnce(new DOMException("File not readable", "NotReadableError"))
    .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
  Object.defineProperty(file, "text", { value: read });
  const user = userEvent.setup();
  const onDone = vi.fn();
  const result = { imported: 1, skipped: 0 };
  setMutation("collection.importCsv", { result });
  const { container } = render(<ImportButton collectionId="c1" onDone={onDone} />);
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  await user.upload(input, file);
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("File not readable"));
  expect(mutation("collection.importCsv").mutate).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
  expect(input.value).toBe("");
  await user.upload(input, file);
  // While the retry is reading, selecting the same file must not start a second import.
  await user.upload(input, file);
  expect(read).toHaveBeenCalledTimes(2);
  expect(mutation("collection.importCsv").mutate).not.toHaveBeenCalled();
  finishRead(csv);
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(result));
  expect(mutation("collection.importCsv").mutate).toHaveBeenCalledExactlyOnceWith({ collectionId: "c1", csv });
  expect(read).toHaveBeenCalledTimes(2);
});
