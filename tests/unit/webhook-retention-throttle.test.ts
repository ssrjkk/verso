import type { PrismaClient } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deleteMany = vi.fn();
const db = {
  webhookDelivery: { deleteMany },
} as unknown as PrismaClient;

const env = process.env as Record<string, string | undefined>;
const savedEnv = {
  retention: env.WEBHOOK_RETENTION_DAYS,
  batch: env.WEBHOOK_DRAIN_BATCH,
};

function restoreEnv() {
  if (savedEnv.retention === undefined) delete env.WEBHOOK_RETENTION_DAYS;
  else env.WEBHOOK_RETENTION_DAYS = savedEnv.retention;
  if (savedEnv.batch === undefined) delete env.WEBHOOK_DRAIN_BATCH;
  else env.WEBHOOK_DRAIN_BATCH = savedEnv.batch;
}

beforeEach(() => {
  vi.resetModules();
  deleteMany.mockReset();
});

afterEach(() => {
  restoreEnv();
  vi.restoreAllMocks();
});

describe("maybePruneWebhookDeliveries: троттлинг", () => {
  it("неудачная очистка не откладывает следующую попытку на 6 часов", async () => {
    const { maybePruneWebhookDeliveries } = await import("@/lib/webhook-outbox");

    deleteMany.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
    await expect(maybePruneWebhookDeliveries(db, new Date(0))).rejects.toThrow("SQLITE_BUSY");

    deleteMany.mockResolvedValueOnce({ count: 2 });
    await expect(maybePruneWebhookDeliveries(db, new Date(1000))).resolves.toBe(2);
    expect(deleteMany).toHaveBeenCalledTimes(2);
  });

  it("успешная очистка соблюдает шестичасовой интервал", async () => {
    const { maybePruneWebhookDeliveries } = await import("@/lib/webhook-outbox");
    const sixHours = 6 * 60 * 60_000;

    deleteMany.mockResolvedValue({ count: 0 });
    await maybePruneWebhookDeliveries(db, new Date(0));
    await maybePruneWebhookDeliveries(db, new Date(sixHours - 1));
    expect(deleteMany).toHaveBeenCalledTimes(1);

    await maybePruneWebhookDeliveries(db, new Date(sixHours + 1));
    expect(deleteMany).toHaveBeenCalledTimes(2);
  });

  it("WEBHOOK_RETENTION_DAYS: число дней, мусор → дефолт с предупреждением", async () => {
    const { pruneWebhookDeliveries } = await import("@/lib/webhook-outbox");
    const now = new Date("2026-06-01T00:00:00.000Z");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    deleteMany.mockResolvedValue({ count: 0 });

    env.WEBHOOK_RETENTION_DAYS = "5";
    await pruneWebhookDeliveries(db, { now });
    expect(deleteMany).toHaveBeenLastCalledWith({
      where: {
        status: { in: ["DELIVERED", "FAILED"] },
        nextAttemptAt: { lt: new Date(now.getTime() - 5 * 86_400_000) },
      },
    });

    env.WEBHOOK_RETENTION_DAYS = "abc";
    await pruneWebhookDeliveries(db, { now });
    expect(deleteMany).toHaveBeenLastCalledWith({
      where: {
        status: { in: ["DELIVERED", "FAILED"] },
        nextAttemptAt: { lt: new Date(now.getTime() - 30 * 86_400_000) },
      },
    });
    const line = String(stderr.mock.calls[0]?.[0] ?? "");
    expect(JSON.parse(line)).toMatchObject({
      level: "warn",
      env: "WEBHOOK_RETENTION_DAYS",
      raw: "abc",
      fallbackDays: 30,
    });
  });

  it("WEBHOOK_DRAIN_BATCH из env ограничивает выборку, мусор → 50", async () => {
    const { drainWebhookDeliveries } = await import("@/lib/webhook-outbox");
    const findMany = vi.fn(async () => []);
    const drainDb = { webhookDelivery: { findMany } } as unknown as PrismaClient;

    env.WEBHOOK_DRAIN_BATCH = "7";
    await drainWebhookDeliveries(drainDb);
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 7 }));

    env.WEBHOOK_DRAIN_BATCH = "abc";
    await drainWebhookDeliveries(drainDb);
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 50 }));
  });

  it("kickWebhookDrain глотает ошибку drain и не запускает второй параллельно", async () => {
    const { kickWebhookDrain } = await import("@/lib/webhook-outbox");
    const findMany = vi.fn(async () => {
      throw new Error("db down");
    });
    const kickDb = { webhookDelivery: { findMany } } as unknown as PrismaClient;

    kickWebhookDrain(kickDb);
    kickWebhookDrain(kickDb);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
