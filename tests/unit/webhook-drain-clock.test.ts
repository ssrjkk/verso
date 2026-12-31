import type { PrismaClient } from "@prisma/client";
import { afterEach, expect, it, vi } from "vitest";
import { deliverWebhook } from "@/lib/webhook";
import { drainWebhookDeliveries } from "@/lib/webhook-outbox";

vi.mock("@/lib/webhook", () => ({ deliverWebhook: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("leases each row from its claim and backs off from the actual failed attempt", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = new Date("2026-06-01T00:00:00Z");
  vi.setSystemTime(start);
  const afterFirst = new Date(start.getTime() + 75_000);
  const leases = new Map<string, Date>();
  const updateMany = vi.fn(async ({
    where, data,
  }: {
    where: { id: string };
    data: { status: string; nextAttemptAt: Date };
  }) => {
    if (data.status === "DELIVERING") leases.set(where.id, data.nextAttemptAt);
    return { count: 1 };
  });
  const db = {
    webhookDelivery: {
      findMany: vi.fn(async () => [{ id: "first" }, { id: "second" }]),
      updateMany,
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        status: "DELIVERING",
        nextAttemptAt: leases.get(where.id),
        attempts: 0,
        event: "entry.published",
        payloadJson: "{}",
        endpoint: { id: where.id, isActive: true, url: "https://fixture.invalid", secret: "fixture" },
      })),
    },
    webhookEndpoint: { update: vi.fn(async () => ({})) },
  } as unknown as PrismaClient;
  vi.mocked(deliverWebhook)
    .mockImplementationOnce(async () => {
      vi.setSystemTime(afterFirst);
      return { ok: false, status: 503, error: "fixture failure" };
    })
    .mockResolvedValueOnce({ ok: true, status: 200 });

  expect(await drainWebhookDeliveries(db, { leaseMs: 120_000, baseBackoffMs: 60_000 }))
    .toEqual({ claimed: 2, delivered: 1, retried: 1, failed: 0 });
  expect(updateMany.mock.calls[1]?.[0].data).toMatchObject({
    status: "PENDING",
    lastAttemptAt: afterFirst,
    nextAttemptAt: new Date(afterFirst.getTime() + 60_000),
  });
  expect(leases.get("second")).toEqual(new Date(afterFirst.getTime() + 120_000));
});
