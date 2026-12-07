import { beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ enqueueWebhooks: vi.fn(), kickWebhookDrain: vi.fn() }));

vi.mock("@/lib/webhook-outbox", () => ({
  enqueueWebhooks: hooks.enqueueWebhooks,
  kickWebhookDrain: hooks.kickWebhookDrain,
}));

import { publishDue } from "@/lib/publish-due";

type PublishCall = [unknown, string, { publishedAt?: Date }];

beforeEach(() => {
  hooks.enqueueWebhooks.mockReset();
});

describe("publishDue: конкурентный пропуск", () => {
  it("условный updateMany не переключил запись -> без ревизии и вебхука", async () => {
    const due = {
      id: "e1",
      authorId: "u1",
      status: "SCHEDULED",
      scheduledFor: new Date("2026-05-01T00:00:00.000Z"),
      blocks: [],
    };
    const tx = {
      entry: {
        findMany: vi.fn(async () => [due]),
        // Очередь считается после тика: запись ушла в PUBLISHED у соперника,
        // значит после нашего прогона просроченных не осталось.
        count: vi.fn(async () => 0),
        // Другой прогон уже опубликовал запись между findMany и updateMany.
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      revision: { count: vi.fn(), create: vi.fn() },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      entry: { findMany: vi.fn() },
    };

    const out = await publishDue(prisma as never, new Date("2026-06-01T12:00:00.000Z"));

    expect(out).toEqual({ ids: [], remaining: 0 });
    expect(tx.revision.count).not.toHaveBeenCalled();
    expect(tx.revision.create).not.toHaveBeenCalled();
    expect(prisma.entry.findMany).not.toHaveBeenCalled();
  });
});

// Инвариант зафиксирован в entry.ts:275 и :331 — «повторное сохранение дату не
// сдвигает», везде `publishedAt ?? new Date()`. Тик публикатора был единственным
// местом, где дата перезаписывалась: запись, снятую в SCHEDULED и вернувшуюся по
// расписанию, фронт показывал новой датой, а вебхук уносил перезаписанную.
describe("publishDue: дата публикации", () => {
  it("сохраняет существующий publishedAt и в строке, и в payload", async () => {
    const FIRST = new Date("2026-03-05T09:00:00.000Z");
    const due = {
      id: "e1",
      authorId: "u1",
      status: "SCHEDULED",
      publishedAt: FIRST,
      scheduledFor: new Date("2026-05-01T00:00:00.000Z"),
      blocks: [],
      tags: [],
    };
    const tx = {
      entry: {
        findMany: vi.fn(async () => [due]),
        count: vi.fn(async () => 0),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      revision: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) },
      activityLog: { create: vi.fn(async () => ({})) },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      entry: { findMany: vi.fn() },
    };

    const out = await publishDue(prisma as never, new Date("2026-06-01T12:00:00.000Z"));

    expect(out.ids).toEqual(["e1"]);
    expect(tx.entry.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ publishedAt: FIRST }) }),
    );
    const payload = (hooks.enqueueWebhooks.mock.calls as unknown as PublishCall[]).at(-1)?.[2];
    expect(payload?.publishedAt).toEqual(FIRST);
  });

  it("публикации без даты ставят now, а не null", async () => {
    const NOW = new Date("2026-06-01T12:00:00.000Z");
    const due = {
      id: "e2",
      authorId: "u1",
      status: "SCHEDULED",
      publishedAt: null,
      scheduledFor: new Date("2026-05-01T00:00:00.000Z"),
      blocks: [],
      tags: [],
    };
    const tx = {
      entry: {
        findMany: vi.fn(async () => [due]),
        count: vi.fn(async () => 0),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      revision: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) },
      activityLog: { create: vi.fn(async () => ({})) },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      entry: { findMany: vi.fn() },
    };

    await publishDue(prisma as never, NOW);

    expect(tx.entry.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ publishedAt: NOW }) }),
    );
  });
});
