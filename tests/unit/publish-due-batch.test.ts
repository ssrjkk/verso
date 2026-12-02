import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/webhook-outbox", () => ({
  enqueueWebhooks: vi.fn(async () => undefined),
  kickWebhookDrain: vi.fn(),
}));

import { publishDue, PUBLISH_DUE_BATCH } from "@/lib/publish-due";
import { kickWebhookDrain } from "@/lib/webhook-outbox";

type Args = Record<string, unknown>;

/**
 * Фейк пишет аргументы findMany, чтобы видеть, каким запросом тик лезет в БД:
 * именно `take` отличает ограниченную пачку от «вылей весь бэклог».
 */
function fakePrisma(opts: { due?: Args[]; backlog: number }) {
  const findManyArgs: Args[] = [];
  const due = opts.due ?? [];
  const tx: Record<string, unknown> = {
    entry: {
      findMany: vi.fn(async (args: Args) => {
        findManyArgs.push(args);
        return due;
      }),
      // Очередь измеряется после тика.
      count: vi.fn(async () => opts.backlog),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    revision: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) },
    activityLog: { create: vi.fn(async () => ({})) },
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
    entry: { findMany: vi.fn(async () => []) },
  };
  return { prisma, tx, findManyArgs };
}

function scheduledEntry(id: string): Args {
  return {
    id,
    authorId: "u1",
    status: "SCHEDULED",
    scheduledFor: new Date("2026-05-01T00:00:00.000Z"),
    blocks: [],
    tags: [],
  };
}

const NOW = new Date("2026-06-01T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("publishDue: размер пачки", () => {
  it("потолок тика зафиксирован числом", () => {
    // Порог живёт в коде и в тестах одновременно: молча поднять его нельзя.
    expect(PUBLISH_DUE_BATCH).toBe(200);
  });

  it("просьба опубликовать всё упирается в потолок", async () => {
    const { prisma, findManyArgs } = fakePrisma({ backlog: 0 });
    await publishDue(prisma as never, NOW, 100_000);
    expect(findManyArgs[0].take).toBe(PUBLISH_DUE_BATCH);
  });

  it("лимит меньше потолка применяется как есть", async () => {
    const { prisma, findManyArgs } = fakePrisma({ backlog: 0 });
    await publishDue(prisma as never, NOW, 5);
    expect(findManyArgs[0].take).toBe(5);
  });

  it("0, отрицательное и мусор не означают «весь бэклог»", async () => {
    for (const bad of [0, -10, Number.NaN]) {
      const { prisma, findManyArgs } = fakePrisma({ backlog: 0 });
      await publishDue(prisma as never, NOW, bad);
      const take = findManyArgs[0].take as number;
      expect(take, `limit=${bad}`).toBeGreaterThanOrEqual(1);
      expect(take, `limit=${bad}`).toBeLessThanOrEqual(PUBLISH_DUE_BATCH);
    }
  });

  it("remaining — это очередь после тика, а не весь бэклог", async () => {
    const { prisma } = fakePrisma({ due: [scheduledEntry("e1")], backlog: 39 });
    const out = await publishDue(prisma as never, NOW, 200);
    expect(out).toEqual({ ids: ["e1"], remaining: 39 });
    expect(kickWebhookDrain).toHaveBeenCalledTimes(1);
  });

  it("пустой тик не дёргает count и не поднимает drain", async () => {
    const { prisma, tx } = fakePrisma({ backlog: 0 });
    const out = await publishDue(prisma as never, NOW);
    expect(out).toEqual({ ids: [], remaining: 0 });
    expect((tx.entry as { count: ReturnType<typeof vi.fn> }).count).not.toHaveBeenCalled();
    expect(kickWebhookDrain).not.toHaveBeenCalled();
  });
});
