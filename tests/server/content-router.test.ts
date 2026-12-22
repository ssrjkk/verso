import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ testWebhook: vi.fn() }));

vi.mock("@/lib/webhook", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webhook")>();
  return { ...actual, testWebhook: hooks.testWebhook };
});

import { caller } from "../helpers/trpc";
import {
  clearRedirectCache,
  getCachedRedirect,
  setCachedRedirect,
} from "@/lib/redirect-cache";

type MockFn = ReturnType<typeof vi.fn>;

// Контракт ответа webhook.*: secret никогда не покидает сервер.
const WEBHOOK_SAFE_SELECT = {
  id: true,
  name: true,
  url: true,
  events: true,
  isActive: true,
  lastStatus: true,
  lastDeliveryAt: true,
  createdAt: true,
};

// Ответ webhook.deliveries: только диагностика, без payload и секретов.
const WEBHOOK_DELIVERY_SAFE_SELECT = {
  id: true,
  endpointId: true,
  event: true,
  status: true,
  attempts: true,
  nextAttemptAt: true,
  lastAttemptAt: true,
  responseStatus: true,
  error: true,
  deliveredAt: true,
  createdAt: true,
  endpoint: { select: { name: true } },
};

function makeDb() {
  const db = {
    entry: {
      findUnique: vi.fn(async () => ({ id: "e1" })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "e1",
        title: "Запись",
        status: "DRAFT",
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        ...data,
        blocks: [
          { id: "b1", type: "HERO", order: 0, isVisible: true, propsJson: "{}" },
        ],
        tags: [],
      })),
    },
    revision: {
      count: vi.fn(async () => 2),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "r1", ...data })),
    },
    activityLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "a1", ...data })),
    },
    pageBlock: {
      findMany: vi.fn(async () => [
        { id: "b1", type: "HERO", order: 0, isVisible: true, propsJson: "{}" },
      ]),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 0 })),
      delete: vi.fn(async () => ({ id: "b1" })),
    },
    workflowStage: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "s1", ...data })),
    },
    mediaAsset: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "m1", ...data })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "m1", ...data })),
      deleteMany: vi.fn(async () => ({ count: 2 })),
      delete: vi.fn(async () => ({ id: "m1" })),
      count: vi.fn(async () => 0),
      groupBy: vi.fn(async () => []),
      aggregate: vi.fn(async () => ({ _sum: { sizeBytes: null } })),
    },
    redirect: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({ id: "r1", ...create })),
      delete: vi.fn(async () => ({ id: "r1" })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "r1", ...data })),
    },
    apiKey: {
      findMany: vi.fn(async () => []),
      // Моделируем select без keyHash: именно это возвращает Prisma.
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "k1",
        name: data.name,
        prefix: data.prefix,
        scope: data.scope,
        lastUsedAt: null,
        expiresAt: data.expiresAt ?? null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      })),
      delete: vi.fn(async () => ({ id: "k1" })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "k1", ...data })),
    },
    webhookEndpoint: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      // Моделируем select: Prisma не вернёт secret, даже если он есть в строке.
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "w1",
        name: data.name,
        url: data.url,
        events: data.events,
        isActive: data.isActive,
        lastStatus: null,
        lastDeliveryAt: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "w1",
        name: "Hook",
        url: "https://example.com/hook",
        events: "entry.published,entry.updated",
        isActive: true,
        lastStatus: null,
        lastDeliveryAt: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        ...data,
      })),
      delete: vi.fn(async () => ({
        id: "w1",
        name: "Hook",
        url: "https://example.com/hook",
        events: "entry.published,entry.updated",
        isActive: true,
        lastStatus: null,
        lastDeliveryAt: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      })),
    },
    webhookDelivery: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
  };
  return { ...db, $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)) };
}

let db: ReturnType<typeof makeDb>;

beforeEach(() => {
  db = makeDb();
  hooks.testWebhook.mockReset();
});

describe("block router", () => {
  it("list: по entryId и order asc, у VIEWER только опубликованная запись", async () => {
    await caller("VIEWER", db).block.list({ entryId: "e1" });
    expect(db.pageBlock.findMany).toHaveBeenCalledWith({
      where: { entryId: "e1", entry: { status: "PUBLISHED" } },
      orderBy: { order: "asc" },
    });
  });

  it("upsertMany: блоки, ревизия, activity и вебхук — одна транзакция", async () => {
    (db.webhookEndpoint.findMany as MockFn).mockResolvedValue([
      { id: "w1", events: "entry.updated" },
    ]);
    const out = await caller("MANAGER", db).block.upsertMany({
      entryId: "e1",
      blocks: [{ type: "HERO", order: 0 }],
    });

    expect(out).toEqual([
      { id: "b1", type: "HERO", order: 0, isVisible: true, propsJson: "{}" },
    ]);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.entry.findUnique).toHaveBeenCalledWith({
      where: { id: "e1" },
      select: { id: true },
    });
    expect(db.pageBlock.deleteMany).toHaveBeenCalledWith({ where: { entryId: "e1" } });
    expect(db.pageBlock.createMany).toHaveBeenCalledWith({
      data: [{ entryId: "e1", type: "HERO", order: 0, isVisible: true, propsJson: "{}" }],
    });
    expect(db.entry.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { updatedAt: expect.any(Date) },
      include: {
        blocks: { orderBy: { order: "asc" } },
        tags: { include: { tag: true } },
      },
    });
    const revision = (db.revision.create as MockFn).mock.calls[0][0] as {
      data: { version: number; changeNote: string; snapshotJson: string; authorId: string };
    };
    expect(revision.data).toMatchObject({
      version: 3,
      changeNote: "Обновление блоков",
      authorId: expect.any(String),
    });
    expect(JSON.parse(revision.data.snapshotJson)).toMatchObject({
      blocks: [{ type: "HERO", order: 0 }],
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ entryId: "e1", action: "BLOCKS_UPDATED" }),
    });
    expect(db.webhookDelivery.createMany).toHaveBeenCalledWith({
      data: [{ endpointId: "w1", event: "entry.updated", payloadJson: expect.any(String) }],
    });
  });

  it("remove: удаляет по id", async () => {
    await caller("MANAGER", db).block.remove({ id: "b1" });
    expect(db.pageBlock.delete).toHaveBeenCalledWith({ where: { id: "b1" } });
  });
});

describe("workflow router", () => {
  it("stages: проекция карточки доски, без fieldsJson и schemaJson", async () => {
    await caller("MANAGER", db).workflow.stages();
    expect(db.workflowStage.findMany).toHaveBeenCalledWith({
      orderBy: { order: "asc" },
      include: {
        entries: {
          orderBy: { updatedAt: "desc" },
          take: 501,
          select: {
            id: true,
            title: true,
            status: true,
            updatedAt: true,
            publishedAt: true,
            collection: { select: { name: true } },
          },
        },
        _count: { select: { entries: true } },
      },
    });
  });

  it("stages: VIEWER видит только опубликованные карточки и их счётчик", async () => {
    await caller("VIEWER", db).workflow.stages();
    expect(db.workflowStage.findMany).toHaveBeenCalledWith({
      orderBy: { order: "asc" },
      include: {
        entries: expect.objectContaining({ where: { status: "PUBLISHED" } }),
        _count: { select: { entries: { where: { status: "PUBLISHED" } } } },
      },
    });
  });

  // total — честное число записей этапа, а entries — только то, что рисуется.
  it("stages: срез 500 карточек, total и truncated по _count", async () => {
    const card = (i: number) => ({
      id: `e${i}`, title: `T${i}`, status: "DRAFT",
      updatedAt: new Date("2026-01-01T00:00:00.000Z"), publishedAt: null,
      collection: { name: "Posts" },
    });
    (db.workflowStage.findMany as MockFn).mockResolvedValueOnce([
      { id: "s1", name: "Черновик", color: "#f97316", order: 0, targetState: "DRAFT",
        entries: Array.from({ length: 501 }, (_, i) => card(i)), _count: { entries: 1234 } },
      { id: "s2", name: "Готово", color: "#f97316", order: 1, targetState: "PUBLISHED",
        entries: [card(0)], _count: { entries: 1 } },
    ]);
    const out = (await caller("VIEWER", db).workflow.stages()) as Array<
      Record<string, unknown> & { entries: unknown[]; total: number; truncated: boolean }
    >;
    expect(out[0].entries).toHaveLength(500);
    expect(out[0].total).toBe(1234);
    expect(out[0].truncated).toBe(true);
    expect(out[1].entries).toHaveLength(1);
    expect(out[1].total).toBe(1);
    expect(out[1].truncated).toBe(false);
    // Лишняя 501-я карточка (маркер «есть ещё») клиенту не отдаётся.
    expect(JSON.stringify(out)).not.toContain("e500");
    expect(out[0]).not.toHaveProperty("_count");
  });

  it("createStage: order = count, дефолтный цвет и targetState", async () => {
    (db.workflowStage.count as MockFn).mockResolvedValue(3);
    const out = await caller("ADMIN", db).workflow.createStage({ name: "Новый" });
    expect(out).toMatchObject({ name: "Новый", order: 3, color: "#b23a2b", targetState: "DRAFT" });
  });

  it("createStage: неизвестный targetState отклоняется до записи", async () => {
    await expect(
      caller("ADMIN", db).workflow.createStage({ name: "Мусор", targetState: "DELETED" as never }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.workflowStage.create).not.toHaveBeenCalled();
  });
});

describe("media router", () => {
  it("VIEWER не читает медиатеку: list и stats — editorProcedure", async () => {
    await expect(caller("VIEWER", db).media.list({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller("VIEWER", db).media.stats()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("list: дефолт take 200 без фильтров", async () => {
    await caller("MANAGER", db).media.list({});
    expect(db.mediaAsset.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  });

  it("list: folder=all игнорируется, search и limit применяются", async () => {
    await caller("MANAGER", db).media.list({ folder: "all", search: "logo", limit: 5 });
    expect(db.mediaAsset.findMany).toHaveBeenCalledWith({
      where: { filename: { contains: "logo" } },
      orderBy: { createdAt: "desc" },
      take: 5,
    });
  });

  it("list: конкретная папка фильтрует", async () => {
    await caller("MANAGER", db).media.list({ folder: "blog" });
    expect(db.mediaAsset.findMany).toHaveBeenCalledWith({
      where: { folder: "blog" },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  });

  it("create: валидный managed URL проходит, кривой отклоняется", async () => {
    const input = {
      filename: "a.png",
      url: "/uploads/blog/123e4567-e89b-12d3-a456-426614174000.png",
      mimeType: "image/png",
      sizeBytes: 100,
    };
    await caller("MANAGER", db).media.create(input);
    expect(db.mediaAsset.create).toHaveBeenCalledWith({ data: expect.objectContaining(input) });

    await expect(
      caller("MANAGER", db).media.create({ ...input, url: "https://evil.test/a.png" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("updateAlt и deleteMany", async () => {
    await caller("MANAGER", db).media.updateAlt({ id: "m1", altText: "Alt" });
    expect(db.mediaAsset.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { altText: "Alt" },
    });
    await caller("ADMIN", db).media.deleteMany({ ids: ["m1", "m2"] });
    expect(db.mediaAsset.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["m1", "m2"] } } });

    await expect(
      caller("ADMIN", db).media.deleteMany({
        ids: Array.from({ length: 501 }, (_, i) => `m${i}`),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("stats: считает total, байты и типы агрегатами SQLite", async () => {
    (db.mediaAsset.count as MockFn).mockResolvedValue(5);
    (db.mediaAsset.groupBy as MockFn).mockResolvedValue([
      { mimeType: "image/png", _count: { _all: 1 } },
      { mimeType: "image/jpeg", _count: { _all: 1 } },
      { mimeType: "application/pdf", _count: { _all: 1 } },
      { mimeType: "video/mp4", _count: { _all: 1 } },
      { mimeType: "text/plain", _count: { _all: 1 } },
    ]);
    (db.mediaAsset.aggregate as MockFn).mockResolvedValue({ _sum: { sizeBytes: 150 } });
    await expect(caller("MANAGER", db).media.stats()).resolves.toEqual({
      total: 5,
      totalBytes: 150,
      image: 2,
      pdf: 1,
      video: 1,
      other: 1,
    });
    // Строки целиком не читаются: только count/groupBy/aggregate.
    expect(db.mediaAsset.findMany).not.toHaveBeenCalled();
  });
});

describe("seo router", () => {
  it("redirects: новые сверху", async () => {
    await caller("VIEWER", db).seo.redirects();
    expect(db.redirect.findMany).toHaveBeenCalledWith({ orderBy: { createdAt: "desc" } });
  });

  it("upsertRedirect: валидное ребро пишется в транзакции", async () => {
    const out = await caller("MANAGER", db).seo.upsertRedirect({
      fromPath: "/old",
      toPath: "/new",
    });
    expect(out).toMatchObject({ fromPath: "/old", toPath: "/new", statusCode: 301 });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.redirect.upsert).toHaveBeenCalledWith({
      where: { fromPath: "/old" },
      create: { fromPath: "/old", toPath: "/new", statusCode: 301 },
      update: { toPath: "/new", statusCode: 301, isActive: true },
    });
  });

  it.each([
    ["внешний URL", "/old", "https://evil.test/new"],
    ["protocol-relative", "/old", "//evil.test/new"],
    ["сам на себя", "/same", "/same"],
  ])("upsertRedirect отклоняет %s", async (_name, fromPath, toPath) => {
    await expect(
      caller("MANAGER", db).seo.upsertRedirect({ fromPath, toPath }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.redirect.upsert).not.toHaveBeenCalled();
  });

  it("upsertRedirect отклоняет цикл по существующим рёбрам", async () => {
    (db.redirect.findMany as MockFn).mockResolvedValue([{ fromPath: "/b", toPath: "/a" }]);
    await expect(
      caller("MANAGER", db).seo.upsertRedirect({ fromPath: "/a", toPath: "/b" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("removeRedirect/toggleRedirect", async () => {
    await caller("ADMIN", db).seo.removeRedirect({ id: "r1" });
    expect(db.redirect.delete).toHaveBeenCalledWith({ where: { id: "r1" } });
    await caller("MANAGER", db).seo.toggleRedirect({ id: "r1", isActive: false });
    expect(db.redirect.update).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: { isActive: false },
    });
  });

  it("upsert/toggle/remove сбрасывают кэш proxy после записи", async () => {
    const cached = { toPath: "/new", statusCode: 301, isActive: true };
    try {
      setCachedRedirect("/old", cached);
      await caller("MANAGER", db).seo.upsertRedirect({ fromPath: "/old", toPath: "/new" });
      expect(getCachedRedirect("/old")).toBeUndefined();

      setCachedRedirect("/old", cached);
      await caller("MANAGER", db).seo.toggleRedirect({ id: "r1", isActive: false });
      expect(getCachedRedirect("/old")).toBeUndefined();

      setCachedRedirect("/old", cached);
      await caller("ADMIN", db).seo.removeRedirect({ id: "r1" });
      expect(getCachedRedirect("/old")).toBeUndefined();
    } finally {
      clearRedirectCache();
    }
  });
});

describe("apiKey router", () => {
  it("list: новые сверху, без keyHash в выборке", async () => {
    await caller("ADMIN", db).apiKey.list();
    expect(db.apiKey.findMany).toHaveBeenCalledWith({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        prefix: true,
        scope: true,
        lastUsedAt: true,
        expiresAt: true,
        createdAt: true,
      },
    });
  });

  it("create: vrs_live_, sha256-хэш, scope и expiry", async () => {
    const expiresAt = "2027-01-02T03:04:05.000Z";
    const out = (await caller("ADMIN", db).apiKey.create({
      name: "CI",
      scope: "READ_WRITE",
      expiresAt,
    })) as { raw: string };

    expect(out.raw).toMatch(/^vrs_live_[0-9a-f]{48}$/);
    expect(out).not.toHaveProperty("keyHash");
    expect(db.apiKey.create).toHaveBeenCalledWith({
      data: {
        name: "CI",
        prefix: "vrs_live_",
        keyHash: createHash("sha256").update(out.raw).digest("hex"),
        scope: "READ_WRITE",
        expiresAt: new Date(expiresAt),
      },
      select: expect.objectContaining({ id: true, name: true, scope: true }),
    });
  });

  it("create: по умолчанию READ и без срока", async () => {
    await caller("ADMIN", db).apiKey.create({ name: "Read" });
    expect(db.apiKey.create).toHaveBeenCalledWith({
      data: {
        name: "Read",
        prefix: "vrs_live_",
        keyHash: expect.any(String),
        scope: "READ",
        expiresAt: undefined,
      },
      select: expect.objectContaining({ id: true, name: true, scope: true }),
    });
  });

  it("create: кривой expiresAt -> BAD_REQUEST без записи", async () => {
    await expect(
      caller("ADMIN", db).apiKey.create({ name: "Bad", expiresAt: "not-a-date" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.apiKey.create).not.toHaveBeenCalled();
  });

  it("revoke/updateExpiry", async () => {
    await caller("ADMIN", db).apiKey.revoke({ id: "k1" });
    expect(db.apiKey.delete).toHaveBeenCalledWith({ where: { id: "k1" } });

    await caller("ADMIN", db).apiKey.updateExpiry({ id: "k1", expiresAt: null });
    expect(db.apiKey.update).toHaveBeenLastCalledWith({
      where: { id: "k1" },
      data: { expiresAt: null },
    });

    await caller("ADMIN", db).apiKey.updateExpiry({
      id: "k1",
      expiresAt: "2027-02-03T00:00:00.000Z",
    });
    expect(db.apiKey.update).toHaveBeenLastCalledWith({
      where: { id: "k1" },
      data: { expiresAt: new Date("2027-02-03T00:00:00.000Z") },
    });
  });
});

describe("webhook router", () => {
  it("list: новые сверху и без secret в выборке", async () => {
    await caller("ADMIN", db).webhook.list();
    expect(db.webhookEndpoint.findMany).toHaveBeenCalledWith({
      orderBy: { createdAt: "desc" },
      select: WEBHOOK_SAFE_SELECT,
    });
  });

  it("create: передаёт данные и не возвращает secret", async () => {
    const input = {
      name: "Hook",
      url: "https://example.com/hook",
      secret: "s3cret",
      events: "entry.published",
      isActive: true,
    };
    const out = await caller("ADMIN", db).webhook.create(input);
    expect(out).toMatchObject({
      name: input.name,
      url: input.url,
      events: input.events,
      isActive: input.isActive,
    });
    expect(out).not.toHaveProperty("secret");
    expect(db.webhookEndpoint.create).toHaveBeenCalledWith({
      data: input,
      select: WEBHOOK_SAFE_SELECT,
    });
  });

  it("create: не-http(s) URL отклоняется до записи", async () => {
    await expect(
      caller("ADMIN", db).webhook.create({
        name: "Hook",
        url: "ftp://example.com/hook",
        secret: "s",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.webhookEndpoint.create).not.toHaveBeenCalled();
  });

  it("update: вынимает id и обновляет остальные поля", async () => {
    await caller("ADMIN", db).webhook.update({
      id: "w1",
      name: "New",
      events: "entry.updated",
    });
    expect(db.webhookEndpoint.update).toHaveBeenCalledWith({
      where: { id: "w1" },
      data: { name: "New", events: "entry.updated" },
      select: WEBHOOK_SAFE_SELECT,
    });
  });

  // Единственная запись в webhookRouter, которая была editorProcedure:
  // выключение эндпоинта затирает очередь доставок (webhook-outbox.ts:224-238
  // отдаёт status:"FAILED"/"Endpoint disabled"), поэтому право — только ADMIN.
  it("toggle: MANAGER отклоняется до записи; remove: без secret", async () => {
    await expect(
      caller("MANAGER", db).webhook.toggle({ id: "w1", isActive: false }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.webhookEndpoint.update).not.toHaveBeenCalled();

    const toggled = await caller("ADMIN", db).webhook.toggle({ id: "w1", isActive: false });
    expect(toggled).not.toHaveProperty("secret");
    expect(db.webhookEndpoint.update).toHaveBeenCalledWith({
      where: { id: "w1" },
      data: { isActive: false },
      select: WEBHOOK_SAFE_SELECT,
    });
    const removed = await caller("ADMIN", db).webhook.remove({ id: "w1" });
    expect(removed).not.toHaveProperty("secret");
    expect(db.webhookEndpoint.delete).toHaveBeenCalledWith({
      where: { id: "w1" },
      select: WEBHOOK_SAFE_SELECT,
    });
  });

  it("test: несуществующий -> NOT_FOUND", async () => {
    await expect(caller("ADMIN", db).webhook.test({ id: "nope" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(hooks.testWebhook).not.toHaveBeenCalled();
  });

  it("test: делегирует доставку и возвращает результат", async () => {
    const endpoint = { id: "w1", url: "https://example.com/h", secret: "s", events: "entry.published" };
    (db.webhookEndpoint.findUnique as MockFn).mockResolvedValue(endpoint);
    hooks.testWebhook.mockResolvedValue({ ok: true, status: 200 });

    await expect(caller("ADMIN", db).webhook.test({ id: "w1" })).resolves.toEqual({
      ok: true,
      status: 200,
    });
    expect(hooks.testWebhook).toHaveBeenCalledWith(db, endpoint);
  });

  it("deliveries: фильтры, лимит и только безопасные поля", async () => {
    await caller("ADMIN", db).webhook.deliveries({
      endpointId: "w1",
      status: "FAILED",
      limit: 5,
    });
    expect(db.webhookDelivery.findMany).toHaveBeenCalledWith({
      where: { endpointId: "w1", status: "FAILED" },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: WEBHOOK_DELIVERY_SAFE_SELECT,
    });
    expect(WEBHOOK_DELIVERY_SAFE_SELECT).not.toHaveProperty("payloadJson");
    expect(WEBHOOK_DELIVERY_SAFE_SELECT).not.toHaveProperty("secret");
  });

  it("deliveries: по умолчанию 20 последних; MANAGER -> FORBIDDEN", async () => {
    await caller("ADMIN", db).webhook.deliveries();
    expect(db.webhookDelivery.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { createdAt: "desc" },
      take: 20,
      select: WEBHOOK_DELIVERY_SAFE_SELECT,
    });

    await expect(
      caller("MANAGER", db).webhook.deliveries({ status: "PENDING" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.webhookDelivery.findMany).toHaveBeenCalledTimes(1);
  });
});
