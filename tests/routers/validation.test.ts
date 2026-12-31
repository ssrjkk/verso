import { describe, it, expect, vi } from "vitest";

// Валидация входов не должна зависеть от записи outbox.
vi.mock("@/lib/webhook-outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webhook-outbox")>();
  return { ...actual, enqueueWebhooks: vi.fn(async () => 0), kickWebhookDrain: vi.fn() };
});

import { appRouter } from "@/server/routers/_app";

function caller(role: "ADMIN" | "MANAGER" = "ADMIN", prisma?: unknown) {
  const mock =
    prisma ??
    ({
      entry: { findMany: vi.fn(async () => []), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
      collection: { findMany: vi.fn(async () => []), create: vi.fn() },
      pageBlock: { deleteMany: vi.fn(), createMany: vi.fn() },
      mediaAsset: { findMany: vi.fn(), delete: vi.fn() },
      redirect: { findMany: vi.fn() },
      webhookEndpoint: { findMany: vi.fn(async () => []), create: vi.fn() },
      apiKey: { create: vi.fn() },
      $transaction: vi.fn(),
    } as never);
  return appRouter.createCaller({
    prisma: mock,
    session: null,
    user: { id: "u", email: "u@t.dev", name: "U", role } as never,
  } as never);
}

// Контракт валидации входов: мусор отклоняется до касания БД.
describe("input validation contracts", () => {
  it("entry.create: пустой title -> ошибка", async () => {
    await expect(caller("MANAGER").entry.create({ collectionId: "c1", title: "" })).rejects.toThrow();
  });

  it("entry.create: title >300 и fieldsJson >200k -> ошибка", async () => {
    await expect(
      caller("MANAGER").entry.create({ collectionId: "c1", title: "x".repeat(301) }),
    ).rejects.toThrow();
    await expect(
      caller("MANAGER").entry.create({ collectionId: "c1", title: "T", fieldsJson: "x".repeat(200_001) }),
    ).rejects.toThrow();
  });

  it("entry.update: seoTitle >200, changeNote >1000 -> ошибка", async () => {
    await expect(caller("MANAGER").entry.update({ id: "e1", seoTitle: "x".repeat(201) })).rejects.toThrow();
    await expect(caller("MANAGER").entry.update({ id: "e1", changeNote: "x".repeat(1001) })).rejects.toThrow();
  });

  it("entry.update: кривой scheduledFor -> 400, валидный ISO -> дальше (не валидация)", async () => {
    await expect(
      caller("MANAGER").entry.update({ id: "e1", scheduledFor: "не дата" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const findUnique = vi.fn(async () => ({ updatedAt: new Date("2026-01-01T00:00:00.000Z") }));
    const tx = {
      entry: { findUnique, update: vi.fn(async (a: { data: Record<string, unknown> }) => ({ id: "e1", status: "DRAFT", ...a.data })) },
      revision: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) },
    };
    const c = caller("MANAGER", { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) });
    const out = await c.entry.update({ id: "e1", scheduledFor: new Date("2026-05-01T10:00:00.000Z").toISOString() }) as unknown as Record<string, unknown>;
    expect(out).toMatchObject({ id: "e1" });
    // findUnique вызывается ровно 1 раз: чтение базовой строки для скоупа slug.
    // Без expectedUpdatedAt отдельного запроса версии нет.
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  // Вход SEO-полей обязан отвечать барьеру вывода. Значение, которое `safeImageUrl`
  // или `safeExternalHref` отбрасывают, не должно сохраняться: на опубликованной
  // странице каноника или og:image просто не будет, и правщик узнает об этом только
  // из превью — через сохранение после сохранения.
  it("entry.update: og и canonical — только формы, доживающие до вывода", async () => {
    const reject = (input: Record<string, unknown>) =>
      expect(caller("MANAGER").entry.update({ id: "e1", ...input })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });

    await reject({ canonicalUrl: "//evil.example/x" });
    await reject({ canonicalUrl: "/\\evil.example/x" });
    await reject({ canonicalUrl: "https://site.test/a b" });
    await reject({ canonicalUrl: "mailto:a@b.test" });
    await reject({ ogImageUrl: "https://cdn.test/a b.png" });
    await reject({ ogImageUrl: "https://cdn.test/a\\b.png" });
    await reject({ ogImageUrl: "/uploads/og.png" });

    const update = vi.fn(async (a: { data: Record<string, unknown> }) => ({
      id: "e1",
      status: "DRAFT",
      ...a.data,
    }));
    const tx = {
      entry: {
        findUnique: vi.fn(async () => ({ updatedAt: new Date("2026-01-01T00:00:00.000Z") })),
        update,
      },
      revision: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) },
    };
    const c = caller("MANAGER", {
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    });
    await expect(
      c.entry.update({ id: "e1", canonicalUrl: "/docs", ogImageUrl: "https://cdn.test/og.png?v=2" }),
    ).resolves.toMatchObject({ id: "e1" });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          canonicalUrl: "/docs",
          ogImageUrl: "https://cdn.test/og.png?v=2",
        }),
      }),
    );
  });

  it("collection.create: пустое name -> ошибка", async () => {
    await expect(caller().collection.create({ name: "" })).rejects.toThrow();
  });

  it("apiKey.create: неверный scope -> ошибка", async () => {
    await expect(caller().apiKey.create({ name: "k", scope: "GODMODE" as never })).rejects.toThrow();
  });

  it("block.upsertMany: неизвестный тип -> ошибка", async () => {
    await expect(
      caller("MANAGER").block.upsertMany({ entryId: "e1", blocks: [{ type: "NOPE" as never, order: 0 }] }),
    ).rejects.toThrow();
  });

  // Каждое сохранение блоков создаёт Revision со всеми propsJson, поэтому
  // неограниченный payload = бесконечный рост БД от нажатий «сохранить».
  // Проверяем и отклонение, и то, что до транзакции дело не доходит.
  it("block.upsertMany: потолки по размеру, порядку и числу блоков", async () => {
    const tx = vi.fn(async () => ({ blocks: [] }));
    const prisma = { $transaction: tx };
    const c = caller("MANAGER", prisma);
    const at = (blocks: unknown[]) =>
      expect(c.block.upsertMany({ entryId: "e1", blocks: blocks as never })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });

    await at([{ type: "HERO", order: 0, propsJson: "x".repeat(50_001) }]);
    await at(Array.from({ length: 61 }, (_, i) => ({ type: "HERO", order: i })));
    // Каждый блок в своём потолке, но снимок превышают суммарный бюджет.
    await at(Array.from({ length: 5 }, (_, i) => ({ type: "HERO", order: i, propsJson: "x".repeat(50_000) })));
    await at([{ type: "HERO", order: 10_000 }]);
    await at([{ type: "HERO", order: -1 }]);
    await at([{ type: "HERO", order: 1.5 }]);
    expect(tx).not.toHaveBeenCalled();

    // 200 000 символов тела — ровно бюджет entry.fieldsJson: длинная
    // публикация должна сохраняться, иначе потолок ломает продукт.
    await expect(
      c.block.upsertMany({
        entryId: "e1",
        blocks: Array.from({ length: 4 }, (_, i) => ({
          type: "RICH_TEXT", order: i, propsJson: "x".repeat(50_000),
        })),
      }),
    ).resolves.toEqual([]);
    expect(tx).toHaveBeenCalledTimes(1);
  });

  it("webhook.create: кривой url и пустое имя -> ошибка", async () => {
    await expect(caller().webhook.create({ name: "", url: "not-a-url", secret: "s" })).rejects.toThrow();
  });

  it("seo.upsertRedirect: строки путей дергают upsert в транзакции", async () => {
    const upsert = vi.fn(async () => ({ id: "r1" }));
    const tx = { redirect: { findMany: vi.fn(async () => []), upsert } };
    const prisma = {
      redirect: { findMany: vi.fn() },
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    };
    await caller("MANAGER", prisma).seo.upsertRedirect({ fromPath: "/old", toPath: "/new" });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("seo.upsertRedirect: open redirect отклоняется до записи", async () => {
    const upsert = vi.fn(async () => ({ id: "r1" }));
    const tx = { redirect: { findMany: vi.fn(async () => []), upsert } };
    const prisma = {
      redirect: { findMany: vi.fn() },
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    };
    await expect(
      caller("MANAGER", prisma).seo.upsertRedirect({
        fromPath: "/old",
        toPath: "https://evil.example/x",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("entry.create: чужой collectionId/stageId -> NOT_FOUND, а не 500", async () => {
    const prisma = {
      collection: { findUnique: vi.fn(async () => null) },
      workflowStage: { findUnique: vi.fn(async () => null) },
      $transaction: vi.fn(),
    };
    const c = caller("MANAGER", prisma);
    await expect(c.entry.create({ collectionId: "nope", title: "T" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("entry.publish/moveStage несуществующей записи -> NOT_FOUND", async () => {
    const entry = { findUnique: vi.fn(async () => null), update: vi.fn() };
    const workflowStage = { findUnique: vi.fn(async () => ({ id: "s1", targetState: "DRAFT" })) };
    const prisma = {
      entry,
      workflowStage,
      webhookEndpoint: { findMany: vi.fn(async () => []) },
      $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn({ entry, workflowStage })),
    };
    const c = caller("MANAGER", prisma);
    await expect(c.entry.publish({ id: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(c.entry.moveStage({ entryId: "nope", stageId: "s1" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(entry.update).not.toHaveBeenCalled();
  });

  it("entry.list: дефолт 200, >1000 отклоняется валидацией", async () => {
    const findMany = vi.fn(async () => []);
    const c = caller("MANAGER", { entry: { findMany } });
    await c.entry.list({});
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }));
    await c.entry.list({ limit: 50 });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 50 }));
    await expect(c.entry.list({ limit: 5000 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("media.list: дефолт 200, >1000 отклоняется", async () => {
    const findMany = vi.fn(async () => []);
    const c = caller("MANAGER", { mediaAsset: { findMany } });
    await c.media.list({});
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }));
    await expect(c.media.list({ limit: 9999 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("importCsv: csv >5MB -> ошибка", async () => {
    await expect(
      caller("MANAGER").collection.importCsv({ collectionId: "c1", csv: "x".repeat(5_000_001) }),
    ).rejects.toThrow();
  });

  it("task.create: пустой title -> ошибка", async () => {
    await expect(caller("MANAGER").task.create({ title: "" })).rejects.toThrow();
  });

  it("media.create: слишком длинные поля -> ошибка", async () => {
    await expect(
      caller("MANAGER").media.create({ filename: "f", url: "u".repeat(2001), mimeType: "image/png", sizeBytes: 1 }),
    ).rejects.toThrow();
  });

  it("webhook.create: имя >200 и secret >500 -> ошибка", async () => {
    await expect(
      caller().webhook.create({ name: "x".repeat(201), url: "https://a.b/h", secret: "s" }),
    ).rejects.toThrow();
    await expect(
      caller().webhook.create({ name: "n", url: "https://a.b/h", secret: "s".repeat(501) }),
    ).rejects.toThrow();
  });

  it("collection.create: name >200 и schemaJson >200k -> ошибка", async () => {
    await expect(caller().collection.create({ name: "x".repeat(201) })).rejects.toThrow();
    await expect(caller().collection.create({ name: "N", schemaJson: "x".repeat(200_001) })).rejects.toThrow();
  });

  it("importCsv: дубли slug внутри файла -> imported 1, skipped 1", async () => {
    const entry = {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "e1", ...data })),
    };
    const tx = {
      entry,
      revision: { create: vi.fn(async () => ({})) },
      activityLog: { create: vi.fn(async () => ({})) },
    };
    const prisma = {
      collection: { findUnique: vi.fn(async () => ({ schemaJson: "[]" })) },
      entry,
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    };
    const out = (await caller("MANAGER", prisma).collection.importCsv({
      collectionId: "c1",
      csv: "title,slug\nSame,same-slug\nSame,same-slug",
    })) as unknown as { imported: number; skipped: number };
    expect(out.imported).toBe(1);
    expect(out.skipped).toBe(1);
    expect(entry.create).toHaveBeenCalledTimes(1);
    expect(tx.revision.create).toHaveBeenCalledTimes(1);
    expect(tx.activityLog.create).toHaveBeenCalledTimes(1);
  });
});
