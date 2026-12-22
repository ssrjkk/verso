import type { PrismaClient } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deleteMany = vi.fn();
const db = { submission: { deleteMany } } as unknown as PrismaClient;
const savedRetention = process.env.FORM_SUBMISSION_RETENTION_DAYS;

beforeEach(() => {
  vi.resetModules();
  deleteMany.mockReset();
  if (savedRetention === undefined) delete process.env.FORM_SUBMISSION_RETENTION_DAYS;
  else process.env.FORM_SUBMISSION_RETENTION_DAYS = savedRetention;
});

import { afterEach } from "vitest";
afterEach(() => {
  if (savedRetention === undefined) delete process.env.FORM_SUBMISSION_RETENTION_DAYS;
  else process.env.FORM_SUBMISSION_RETENTION_DAYS = savedRetention;
});

describe("submissionRetentionDays", () => {
  it("пусто/0 → выключено, число дней принимается, мусор → выключено", async () => {
    const { submissionRetentionDays } = await import("@/lib/submission-retention");
    expect(submissionRetentionDays(undefined)).toBe(0);
    expect(submissionRetentionDays("")).toBe(0);
    expect(submissionRetentionDays("0")).toBe(0);
    expect(submissionRetentionDays("30")).toBe(30);
    expect(submissionRetentionDays("abc")).toBe(0);
    expect(submissionRetentionDays("-5")).toBe(0);
  });
});

describe("pruneSubmissions", () => {
  it("по умолчанию не трогает заявки", async () => {
    const { pruneSubmissions } = await import("@/lib/submission-retention");
    await expect(pruneSubmissions(db, { now: new Date() })).resolves.toBe(0);
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it("удаляет заявки старше срока по createdAt", async () => {
    const { pruneSubmissions } = await import("@/lib/submission-retention");
    deleteMany.mockResolvedValue({ count: 3 });
    const now = new Date("2026-06-01T00:00:00.000Z");
    await expect(pruneSubmissions(db, { now, retentionDays: 7 })).resolves.toBe(3);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date("2026-05-25T00:00:00.000Z") } },
    });
  });
});

describe("maybePruneSubmissions", () => {
  it("троттлинг 6 часов, неудачная очистка не откладывает следующую", async () => {
    process.env.FORM_SUBMISSION_RETENTION_DAYS = "10";
    const { maybePruneSubmissions } = await import("@/lib/submission-retention");
    const sixHours = 6 * 60 * 60_000;

    deleteMany.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
    await expect(maybePruneSubmissions(db, new Date(0))).rejects.toThrow("SQLITE_BUSY");

    deleteMany.mockResolvedValue({ count: 1 });
    await expect(maybePruneSubmissions(db, new Date(1000))).resolves.toBe(1);
    await expect(maybePruneSubmissions(db, new Date(1000 + sixHours - 1))).resolves.toBe(0);
    expect(deleteMany).toHaveBeenCalledTimes(2);

    await maybePruneSubmissions(db, new Date(1000 + sixHours + 1));
    expect(deleteMany).toHaveBeenCalledTimes(3);
  });
});
