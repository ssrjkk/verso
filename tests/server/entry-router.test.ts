import { beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  enqueueWebhooks: vi.fn(),
  kickWebhookDrain: vi.fn(),
}));

vi.mock("@/lib/webhook-outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webhook-outbox")>();
  return {
    ...actual,
    enqueueWebhooks: hooks.enqueueWebhooks,
    kickWebhookDrain: hooks.kickWebhookDrain,
  };
});

import { caller } from "../helpers/trpc";

type MockFn = ReturnType<typeof vi.fn>;

function makeDb() {
  const db = {
    entry: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "e1",
        ...data,
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "e1",
        status: "DRAFT",
        ...data,
      })),
      delete: vi.fn(async () => ({ id: "e1" })),
    },
    collection: { findUnique: vi.fn(async () => ({ id: "c1" })) },
    workflowStage: { findUnique: vi.fn(async () => null) },
    revision: {
      findUnique: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      create: vi.fn(async () => ({})),
    },
    activityLog: {
      create: vi.fn(async () => ({})),
      findMany: vi.fn(async () => []),
    },
    pageBlock: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    tag: {
      upsert: vi.fn(async () => ({})),
      findMany: vi.fn(async () => []),
    },
    entryTag: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
  };
  return { ...db, $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)) };
}

let db: ReturnType<typeof makeDb>;

beforeEach(() => {
  db = makeDb();
  hooks.enqueueWebhooks.mockReset();
  hooks.kickWebhookDrain.mockReset();
});

describe("entry list/get", () => {
  it("list: все фильтры, поиск, лимит и include", async () => {
    await caller("MANAGER", db).entry.list({
      collectionId: "c1",
      status: "DRAFT",
      tagId: "t1",
      search: "hello",
      limit: 10,
    });

    expect(db.entry.findMany).toHaveBeenCalledWith({
      where: {
        collectionId: "c1",
        status: "DRAFT",
        tags: { some: { tagId: "t1" } },
        OR: [{ title: { contains: "hello" } }, { slug: { contains: "hello" } }],
      },
      // Срез, а не `collection: true`: строка коллекции содержит schemaJson
      // (потолок 200 КБ на коллекцию), а календарь просит limit=1000 записей —
      // полный include умножал схему на число строк в каждом ответе.
      include: {
        collection: { select: { id: true, name: true, slug: true } },
        stage: { select: { id: true, name: true } },
        tags: { include: { tag: true } },
        author: { select: { id: true, name: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 10,
    });
  });

  it("list: VIEWER получает только PUBLISHED, дефолтный лимит 200", async () => {
    await caller("VIEWER", db).entry.list({});
    expect(db.entry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "PUBLISHED" }, take: 200 }),
    );
  });

  it("get: блоки, теги, 20 ревизий и автор", async () => {
    await caller("VIEWER", db).entry.get({ id: "e1" });
    expect(db.entry.findFirst).toHaveBeenCalledWith({
      where: { id: "e1", status: "PUBLISHED" },
      include: {
        collection: { select: { id: true, name: true, slug: true } },
        stage: { select: { id: true, name: true } },
        blocks: { orderBy: { order: "asc" } },
        tags: { include: { tag: true } },
        revisions: { orderBy: { version: "desc" }, take: 20 },
        author: { select: { id: true, name: true } },
      },
    });
  });
});

describe("entry.create", () => {
  it("несуществующая коллекция -> NOT_FOUND без транзакции", async () => {
    (db.collection.findUnique as MockFn).mockResolvedValue(null);
    await expect(
      caller("MANAGER", db).entry.create({ collectionId: "nope", title: "T" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("несуществующий этап -> NOT_FOUND", async () => {
    (db.workflowStage.findUnique as MockFn).mockResolvedValue(null);
    await expect(
      caller("MANAGER", db).entry.create({ collectionId: "c1", title: "T", stageId: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("создаёт запись, ревизию v1 и activity в одной транзакции", async () => {
    const out = await caller("MANAGER", db).entry.create({
      collectionId: "c1",
      title: "Привет мир",
      excerpt: "E",
      fieldsJson: '{"a":1}',
    });

    expect(out).toMatchObject({ slug: "privet-mir", authorId: "u-MANAGER" });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: {
        collectionId: "c1",
        title: "Привет мир",
        slug: "privet-mir",
        excerpt: "E",
        fieldsJson: '{"a":1}',
        stageId: undefined,
        authorId: "u-MANAGER",
      },
    });
    expect(db.revision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entryId: "e1",
        version: 1,
        changeNote: "Первоначальное создание",
        authorId: "u-MANAGER",
      }),
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ entryId: "e1", userId: "u-MANAGER", action: "CREATED" }),
    });
  });

  it("create: схема коллекции проверяет обязательные поля", async () => {
    (db.collection.findUnique as MockFn).mockResolvedValue({
      id: "c1",
      schemaJson: JSON.stringify([
        { key: "price", label: "Цена", type: "number", required: true },
      ]),
    });

    await expect(
      caller("MANAGER", db).entry.create({ collectionId: "c1", title: "T", fieldsJson: "{}" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("Цена") });
    expect(db.entry.create).not.toHaveBeenCalled();
  });

  it("create: поля нормализуются по схеме (число из строки)", async () => {
    (db.collection.findUnique as MockFn).mockResolvedValue({
      id: "c1",
      schemaJson: JSON.stringify([
        { key: "price", label: "Цена", type: "number", required: true },
      ]),
    });

    await caller("MANAGER", db).entry.create({
      collectionId: "c1",
      title: "T",
      fieldsJson: '{"price":"1250.50"}',
    });
    expect(db.entry.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fieldsJson: '{"price":1250.5}' }) }),
    );
  });

  it("занятый slug получает суффикс -2 в пределах коллекции", async () => {
    (db.entry.findUnique as MockFn)
      .mockResolvedValueOnce({ id: "existing" })
      .mockResolvedValueOnce(null);

    const out = await caller("MANAGER", db).entry.create({
      collectionId: "c1",
      title: "T",
      slug: "same",
    });

    expect(out).toMatchObject({ slug: "same-2" });
    expect(db.entry.findUnique).toHaveBeenNthCalledWith(1, {
      where: { collectionId_slug: { collectionId: "c1", slug: "same" } },
      select: { id: true },
    });
    expect(db.entry.findUnique).toHaveBeenNthCalledWith(2, {
      where: { collectionId_slug: { collectionId: "c1", slug: "same-2" } },
      select: { id: true },
    });
  });

  it("P2002 на гонке повторяет всю транзакцию и завершается успехом", async () => {
    (db.entry.create as MockFn).mockRejectedValueOnce(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );

    const out = await caller("MANAGER", db).entry.create({ collectionId: "c1", title: "T" });

    expect(out).toMatchObject({ id: "e1" });
    expect(db.entry.create).toHaveBeenCalledTimes(2);
    expect(db.revision.create).toHaveBeenCalledTimes(1);
    expect(db.activityLog.create).toHaveBeenCalledTimes(1);
  });

  it("100 занятых вариантов slug -> CONFLICT без записи", async () => {
    (db.entry.findUnique as MockFn).mockResolvedValue({ id: "taken" });

    await expect(
      caller("MANAGER", db).entry.create({ collectionId: "c1", title: "T" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    expect(db.entry.findUnique).toHaveBeenCalledTimes(100);
    expect(db.entry.create).not.toHaveBeenCalled();
  });

  it("не-P2002 ошибка транзакции не повторяется", async () => {
    (db.entry.create as MockFn).mockRejectedValue(new Error("disk full"));

    await expect(
      caller("MANAGER", db).entry.create({ collectionId: "c1", title: "T" }),
    ).rejects.toThrow("disk full");

    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it("VIEWER не создаёт запись", async () => {
    await expect(
      caller("VIEWER", db).entry.create({ collectionId: "c1", title: "T" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("entry.update", () => {
  const current = {
    id: "e1",
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    collectionId: "c1",
    slug: "old",
  };

  beforeEach(() => {
    (db.entry.findUnique as MockFn).mockResolvedValue(current);
  });

  it("несуществующая запись -> NOT_FOUND", async () => {
    (db.entry.findUnique as MockFn).mockResolvedValue(null);
    await expect(
      caller("MANAGER", db).entry.update({ id: "nope", title: "T" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("stale expectedUpdatedAt -> CONFLICT и никаких записей", async () => {
    await expect(
      caller("MANAGER", db).entry.update({
        id: "e1",
        title: "T",
        expectedUpdatedAt: "2026-01-01T00:00:01.000Z",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.entry.update).not.toHaveBeenCalled();
    expect(db.revision.create).not.toHaveBeenCalled();
  });

  it("совпавший expectedUpdatedAt пропускает обновление", async () => {
    await caller("MANAGER", db).entry.update({
      id: "e1",
      title: "T",
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(db.entry.update).toHaveBeenCalled();
  });

  it("scheduledFor: null явно снимает расписание", async () => {
    await caller("MANAGER", db).entry.update({ id: "e1", scheduledFor: null });
    expect(db.entry.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { scheduledFor: null } }),
    );
  });

  it("пустой slug отклоняется: иначе запись остаётся без адреса", async () => {
    await expect(
      caller("MANAGER", db).entry.update({ id: "e1", slug: "" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.entry.update).not.toHaveBeenCalled();
  });

  it("scheduledFor парсится, changeNote и version count+1", async () => {
    (db.revision.count as MockFn).mockResolvedValue(4);
    // Теги в снимке ревизии: имена берутся из relation'а, а не из сырого поля.
    (db.entry.update as MockFn).mockResolvedValueOnce({
      id: "e1",
      status: "DRAFT",
      tags: [{ tag: { name: "release" } }, { tag: null }],
    });
    const scheduledFor = "2027-02-03T04:05:06.000Z";
    await caller("MANAGER", db).entry.update({
      id: "e1",
      title: "T",
      scheduledFor,
      changeNote: "План",
    });

    expect(db.entry.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { title: "T", scheduledFor: new Date(scheduledFor) },
      include: { blocks: true, tags: { include: { tag: true } } },
    });
    expect(db.revision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        version: 5,
        changeNote: "План",
        snapshotJson: expect.stringContaining('"tags":["release"]'),
      }),
    });
  });

  it("update: поля проверяются схемой коллекции и нормализуются", async () => {
    (db.collection.findUnique as MockFn).mockResolvedValue({
      id: "c1",
      schemaJson: JSON.stringify([
        { key: "seats", label: "Мест", type: "number", required: true },
      ]),
    });

    await expect(
      caller("MANAGER", db).entry.update({ id: "e1", fieldsJson: '{"seats":""}' }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("Мест") });
    expect(db.entry.update).not.toHaveBeenCalled();

    await caller("MANAGER", db).entry.update({ id: "e1", fieldsJson: '{"seats":"12"}' });
    expect(db.entry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { fieldsJson: '{"seats":12}' },
      }),
    );
  });

  it("DRAFT -> entry.updated после коммита", async () => {
    await caller("MANAGER", db).entry.update({ id: "e1", title: "T" });
    expect(hooks.enqueueWebhooks).toHaveBeenCalledWith(
      // Внутри транзакции Prisma передаёт tx без $transaction — проверяем
      // событие и payload, а не идентичность клиента.
      expect.anything(),
      "entry.updated",
      expect.objectContaining({ id: "e1", status: "DRAFT" }),
    );
    expect(hooks.kickWebhookDrain).toHaveBeenCalledWith(db);
  });

  it("PUBLISHED -> entry.published и publishedAt", async () => {
    (db.entry.update as MockFn).mockResolvedValue({ id: "e1", status: "PUBLISHED" });
    await caller("MANAGER", db).entry.update({ id: "e1", status: "PUBLISHED" });
    expect(db.entry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "PUBLISHED", publishedAt: expect.any(Date) },
      }),
    );
    expect(hooks.enqueueWebhooks).toHaveBeenCalledWith(
      // Внутри транзакции Prisma передаёт tx без $transaction — проверяем
      // событие и payload, а не идентичность клиента.
      expect.anything(),
      "entry.published",
      expect.objectContaining({ status: "PUBLISHED" }),
    );
    expect(hooks.kickWebhookDrain).toHaveBeenCalledWith(db);
  });

  it("уже опубликованная запись при правке не двигает publishedAt и шлёт entry.updated", async () => {
    (db.entry.findUnique as MockFn).mockResolvedValue({
      ...current,
      status: "PUBLISHED",
      publishedAt: new Date("2026-01-02T00:00:00.000Z"),
    });
    (db.entry.update as MockFn).mockResolvedValue({ id: "e1", status: "PUBLISHED" });

    await caller("MANAGER", db).entry.update({ id: "e1", title: "T", status: "PUBLISHED" });

    expect(db.entry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          title: "T",
          status: "PUBLISHED",
          publishedAt: new Date("2026-01-02T00:00:00.000Z"),
        },
      }),
    );
    expect(hooks.enqueueWebhooks).toHaveBeenCalledWith(
      // Внутри транзакции Prisma передаёт tx без $transaction — проверяем
      // событие и payload, а не идентичность клиента.
      expect.anything(),
      "entry.updated",
      expect.objectContaining({ status: "PUBLISHED" }),
    );
    expect(hooks.kickWebhookDrain).toHaveBeenCalledWith(db);
  });
});

describe("entry.moveStage", () => {
  it("несуществующий этап/запись -> NOT_FOUND", async () => {
    await expect(
      caller("MANAGER", db).entry.moveStage({ entryId: "e1", stageId: "s1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    (db.workflowStage.findUnique as MockFn).mockResolvedValue({
      id: "s1",
      name: "Публикация",
      targetState: "PUBLISHED",
    });
    await expect(
      caller("MANAGER", db).entry.moveStage({ entryId: "nope", stageId: "s1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("публикующий этап ставит PUBLISHED, пишет activity и стреляет вебхуком", async () => {
    (db.workflowStage.findUnique as MockFn).mockResolvedValue({
      id: "s1",
      name: "Публикация",
      targetState: "PUBLISHED",
    });
    (db.entry.findUnique as MockFn).mockResolvedValue({ id: "e1" });

    await caller("MANAGER", db).entry.moveStage({ entryId: "e1", stageId: "s1" });

    expect(db.entry.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { stageId: "s1", status: "PUBLISHED", publishedAt: expect.any(Date) },
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "STAGE_CHANGED", comment: "Этап → Публикация" }),
    });
    expect(hooks.enqueueWebhooks).toHaveBeenCalledWith(expect.anything(), "entry.published", expect.anything());
    expect(hooks.kickWebhookDrain).toHaveBeenCalledWith(db);
  });

  it("непубликующий этап не ставит publishedAt и не шлёт вебхук", async () => {
    (db.workflowStage.findUnique as MockFn).mockResolvedValue({
      id: "s2",
      name: "Ревью",
      targetState: "IN_REVIEW",
    });
    (db.entry.findUnique as MockFn).mockResolvedValue({ id: "e1" });

    await caller("MANAGER", db).entry.moveStage({ entryId: "e1", stageId: "s2" });

    expect(db.entry.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { stageId: "s2", status: "IN_REVIEW", publishedAt: undefined },
    });
    expect(hooks.enqueueWebhooks).not.toHaveBeenCalled();
    expect(hooks.kickWebhookDrain).not.toHaveBeenCalled();
  });

  it("этап с неизвестным targetState -> BAD_REQUEST до записи", async () => {
    (db.workflowStage.findUnique as MockFn).mockResolvedValue({
      id: "s1",
      name: "Мусор",
      targetState: "DELETED",
    });

    await expect(
      caller("MANAGER", db).entry.moveStage({ entryId: "e1", stageId: "s1" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.entry.update).not.toHaveBeenCalled();
  });

  it("повторный переход в PUBLISHED не двигает дату и не дублирует вебхук", async () => {
    const publishedAt = new Date("2026-01-01T00:00:00.000Z");
    (db.workflowStage.findUnique as MockFn).mockResolvedValue({
      id: "s1",
      name: "Публикация",
      targetState: "PUBLISHED",
    });
    (db.entry.findUnique as MockFn).mockResolvedValue({
      id: "e1",
      status: "PUBLISHED",
      publishedAt,
    });

    await caller("MANAGER", db).entry.moveStage({ entryId: "e1", stageId: "s1" });

    expect(db.entry.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { stageId: "s1", status: "PUBLISHED", publishedAt: undefined },
    });
    expect(hooks.enqueueWebhooks).not.toHaveBeenCalled();
    expect(hooks.kickWebhookDrain).not.toHaveBeenCalled();
  });
});

describe("entry.restoreRevision", () => {
  it.each([
    ["DRAFT", "PUBLISHED", "entry.published"],
    ["PUBLISHED", "PUBLISHED", "entry.updated"],
    ["PUBLISHED", "DRAFT", "entry.updated"],
  ])("enqueues the restored state for %s → %s in the transaction", async (before, after, event) => {
    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r1", entryId: "e1", version: 1,
      snapshotJson: JSON.stringify({ entry: { title: "Restored", status: after }, blocks: [] }),
    });
    (db.entry.findUnique as MockFn).mockResolvedValue({ collectionId: "c1", slug: "old", status: before });
    await caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r1" });

    expect(hooks.enqueueWebhooks).toHaveBeenCalledTimes(1);
    expect(hooks.enqueueWebhooks).toHaveBeenCalledWith(
      expect.objectContaining({ entry: db.entry }),
      event,
      expect.objectContaining({ id: "e1", title: "Restored", status: after }),
    );
    expect(hooks.kickWebhookDrain).toHaveBeenCalledTimes(1);
  });

  it("does not kick delivery if restore outbox persistence fails", async () => {
    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r1", entryId: "e1", version: 1,
      snapshotJson: JSON.stringify({ entry: { title: "Restored" }, blocks: [] }),
    });
    (db.entry.findUnique as MockFn).mockResolvedValue({ collectionId: "c1", slug: "old", status: "DRAFT" });
    hooks.enqueueWebhooks.mockRejectedValueOnce(new Error("outbox write failed"));
    await expect(caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r1" }))
      .rejects.toThrow("outbox write failed");
    expect(hooks.kickWebhookDrain).not.toHaveBeenCalled();
  });

  it("ревизия не найдена или принадлежит другой записи -> NOT_FOUND", async () => {
    await expect(
      caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r1",
      entryId: "other",
      snapshotJson: "{}",
      version: 1,
    });
    await expect(
      caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("восстанавливает поля и блоки, пишет новую ревизию и activity", async () => {
    const snapshot = {
      entry: { title: "Old", fieldsJson: '{"x":1}', slug: "old" },
      blocks: [{ type: "HERO", order: 0, propsJson: "{}" }],
    };
    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r1",
      entryId: "e1",
      snapshotJson: JSON.stringify(snapshot),
      version: 3,
    });
    (db.revision.count as MockFn).mockResolvedValue(5);
    (db.entry.findUnique as MockFn).mockImplementation(
      async (args: { where: { id?: string } }) =>
        args.where.id ? { collectionId: "c1", slug: "old" } : null,
    );

    await caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r1" });

    expect(db.entry.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { title: "Old", fieldsJson: '{"x":1}', slug: "old" },
      include: { blocks: { orderBy: { order: "asc" } }, tags: { include: { tag: true } } },
    });
    expect(db.pageBlock.deleteMany).toHaveBeenCalledWith({ where: { entryId: "e1" } });
    expect(db.pageBlock.createMany).toHaveBeenCalledWith({
      data: [{ entryId: "e1", type: "HERO", order: 0, isVisible: true, propsJson: "{}" }],
    });
    expect(db.revision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ version: 6, changeNote: "Откат к v3" }),
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "RESTORED_REVISION", comment: "Откат к версии 3" }),
    });
  });
  // Ревизия — четвёртая поверхность, печатающая SEO-поля: снимок пишется в тот же
  // момент, когда вход ещё мог быть слабее. Откат не имеет права возвращать в живую
  // запись адрес, который вывод всё равно отбрасывает, но и легальное значение
  // сносить нельзя — иначе «починка» превращается в потерю данных.
  it("откат не возвращает отклонённый og-адрес и сохраняет легальный каноник", async () => {
    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r1",
      entryId: "e1",
      snapshotJson: JSON.stringify({
        entry: {
          title: "Old",
          ogImageUrl: "https://cdn.test/a b.png",
          canonicalUrl: "https://site.test/a?v=1",
        },
        blocks: [],
      }),
      version: 2,
    });
    (db.revision.count as MockFn).mockResolvedValue(3);
    (db.entry.findUnique as MockFn).mockResolvedValue({ collectionId: "c1", slug: "cur" });

    await caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r1" });

    const data = (db.entry.update as MockFn).mock.calls.at(-1)?.[0]?.data as Record<string, unknown>;
    expect(data.title).toBe("Old");
    expect(data.ogImageUrl).toBeNull();
    expect(data.canonicalUrl).toBe("https://site.test/a?v=1");
    const revision = (db.revision.create as MockFn).mock.calls.at(-1)?.[0]?.data;
    const recorded = JSON.parse(revision.snapshotJson);
    expect(recorded.entry.ogImageUrl).toBeNull();
    expect(recorded.entry.canonicalUrl).toBe("https://site.test/a?v=1");
  });

  it("восстанавливает скаляры, даты, этап и теги снимка", async () => {
    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r1",
      entryId: "e1",
      version: 4,
      snapshotJson: JSON.stringify({
        entry: {
          title: "Full",
          excerpt: null,
          seoTitle: "SEO",
          seoDescription: null,
          noIndex: true,
          status: "PUBLISHED",
          stageId: "s9",
          scheduledFor: "2026-02-01T10:00:00.000Z",
          publishedAt: "2026-01-01T00:00:00.000Z",
        },
        blocks: [],
        tags: ["alpha", " alpha ", "", "beta"],
      }),
    });
    (db.revision.count as MockFn).mockResolvedValue(1);
    (db.entry.findUnique as MockFn).mockResolvedValue({ collectionId: "c1", slug: "cur" });
    (db.workflowStage.findUnique as MockFn).mockResolvedValue({ id: "s9" });
    (db.tag.findMany as MockFn).mockResolvedValue([
      { id: "t1", name: "alpha" },
      { id: "t2", name: "beta" },
    ]);

    await caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r1" });

    const data = (db.entry.update as MockFn).mock.calls.at(-1)?.[0]?.data as Record<string, unknown>;
    expect(data).toMatchObject({
      title: "Full",
      excerpt: null,
      seoTitle: "SEO",
      seoDescription: null,
      noIndex: true,
      status: "PUBLISHED",
      stageId: "s9",
      scheduledFor: new Date("2026-02-01T10:00:00.000Z"),
      publishedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    // Дубли и пустые имена схлопываются до upsert'а.
    expect(db.tag.upsert).toHaveBeenCalledTimes(2);
    expect(db.entryTag.createMany).toHaveBeenCalledWith({
      data: [
        { entryId: "e1", tagId: "t1" },
        { entryId: "e1", tagId: "t2" },
      ],
    });
  });

  it("откат переживает удалённый этап, очищает даты и не трогает теги без снимка", async () => {
    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r2",
      entryId: "e1",
      version: 1,
      snapshotJson: JSON.stringify({
        entry: { stageId: "gone", scheduledFor: null, publishedAt: null },
        blocks: [],
        tags: [],
      }),
    });
    (db.entry.findUnique as MockFn).mockResolvedValue({ collectionId: "c1", slug: "cur" });
    (db.workflowStage.findUnique as MockFn).mockResolvedValue(null);

    await caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r2" });

    const data = (db.entry.update as MockFn).mock.calls.at(-1)?.[0]?.data as Record<string, unknown>;
    expect(data.stageId).toBeUndefined();
    expect(data.scheduledFor).toBeNull();
    expect(data.publishedAt).toBeNull();
    expect(db.tag.upsert).not.toHaveBeenCalled();
    expect(db.tag.findMany).not.toHaveBeenCalled();
  });

  it("снимок без этапа очищает stageId", async () => {
    (db.revision.findUnique as MockFn).mockResolvedValue({
      id: "r3",
      entryId: "e1",
      version: 1,
      snapshotJson: JSON.stringify({ entry: { stageId: null }, blocks: [] }),
    });
    (db.entry.findUnique as MockFn).mockResolvedValue({ collectionId: "c1", slug: "cur" });

    await caller("MANAGER", db).entry.restoreRevision({ entryId: "e1", revisionId: "r3" });

    const data = (db.entry.update as MockFn).mock.calls.at(-1)?.[0]?.data as Record<string, unknown>;
    expect(data.stageId).toBeNull();
  });
});

describe("entry.publish/remove", () => {
  it("publish: несуществующая -> NOT_FOUND", async () => {
    await expect(caller("MANAGER", db).entry.publish({ id: "nope" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("publish: статус, publishedAt, ревизия, activity и вебхук", async () => {
    (db.entry.findUnique as MockFn).mockResolvedValue({ id: "e1", status: "DRAFT" });
    (db.revision.count as MockFn).mockResolvedValue(2);
    (db.entry.update as MockFn).mockResolvedValueOnce({
      id: "e1",
      status: "PUBLISHED",
      blocks: [],
      tags: [{ tag: { name: "news" } }],
    });
    await caller("MANAGER", db).entry.publish({ id: "e1" });
    expect(db.entry.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { status: "PUBLISHED", publishedAt: expect.any(Date) },
      include: { blocks: true, tags: { include: { tag: true } } },
    });
    expect(db.revision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entryId: "e1",
        version: 3,
        changeNote: "Публикация",
        authorId: "u-MANAGER",
        snapshotJson: expect.stringContaining('"tags":["news"]'),
      }),
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "PUBLISHED" }),
    });
    expect(hooks.enqueueWebhooks).toHaveBeenCalledWith(expect.anything(), "entry.published", expect.anything());
    expect(hooks.kickWebhookDrain).toHaveBeenCalledWith(db);
  });

  it("publish идемпотентен: PUBLISHED не даёт второй ревизии/вебхука", async () => {
    const publishedAt = new Date("2025-12-31T00:00:00.000Z");
    (db.entry.findUnique as MockFn).mockResolvedValue({
      id: "e1",
      status: "PUBLISHED",
      publishedAt,
      blocks: [],
      tags: [],
    });

    const out = await caller("MANAGER", db).entry.publish({ id: "e1" });

    expect(out).toMatchObject({ id: "e1", status: "PUBLISHED", publishedAt });
    expect(db.entry.update).not.toHaveBeenCalled();
    expect(db.revision.create).not.toHaveBeenCalled();
    expect(db.activityLog.create).not.toHaveBeenCalled();
    expect(hooks.enqueueWebhooks).not.toHaveBeenCalled();
    expect(hooks.kickWebhookDrain).not.toHaveBeenCalled();
  });

  it("remove: удаляет запись", async () => {
    await caller("MANAGER", db).entry.remove({ id: "e1" });
    expect(db.entry.delete).toHaveBeenCalledWith({ where: { id: "e1" } });
  });
});

describe("entry.setTags", () => {
  it("trim, dedupe, лимит 20 и пересоздание связей", async () => {
    const names = Array.from({ length: 25 }, (_, i) => `tag-${i}`);
    (db.tag.findMany as MockFn).mockResolvedValue(names.slice(0, 20).map((name, i) => ({ id: `t${i}`, name })));
    (db.entry.findUnique as MockFn).mockResolvedValue({
      id: "e1",
      tags: [{ tag: { name: "old" } }],
    });
    (db.entry.update as MockFn).mockResolvedValueOnce({
      id: "e1",
      tags: [{ tag: { name: "a" } }],
    });

    await caller("MANAGER", db).entry.setTags({
      entryId: "e1",
      tags: ["  a  ", "a", "", "b", ...names],
    });

    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.tag.upsert).toHaveBeenCalledTimes(20);
    expect(db.entryTag.deleteMany).toHaveBeenCalledWith({ where: { entryId: "e1" } });
    expect(db.entryTag.createMany).toHaveBeenCalledWith({
      data: Array.from({ length: 20 }, (_, i) => ({ entryId: "e1", tagId: `t${i}` })),
    });
    // Изменение набора тегов попадает в историю и вебхуки.
    expect(db.revision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entryId: "e1",
        changeNote: "Изменение тегов",
        authorId: "u-MANAGER",
      }),
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ entryId: "e1", action: "TAGS_CHANGED" }),
    });
    expect(hooks.enqueueWebhooks).toHaveBeenCalledWith(expect.anything(), "entry.updated", expect.anything());
    expect(hooks.kickWebhookDrain).toHaveBeenCalledWith(db);
  });

  it("пустой неизменённый список не пишет в БД", async () => {
    (db.entry.findUnique as MockFn).mockResolvedValue({ id: "e1", tags: [] });
    await caller("MANAGER", db).entry.setTags({ entryId: "e1", tags: [" ", ""] });
    expect(db.tag.upsert).not.toHaveBeenCalled();
    expect(db.entryTag.deleteMany).not.toHaveBeenCalled();
    expect(db.entry.update).not.toHaveBeenCalled();
    expect(db.entryTag.createMany).not.toHaveBeenCalled();
    // Набор не изменился — не плодим ревизию и не дублируем entry.updated.
    expect(db.revision.create).not.toHaveBeenCalled();
    expect(hooks.enqueueWebhooks).not.toHaveBeenCalled();
    expect(hooks.kickWebhookDrain).not.toHaveBeenCalled();
  });

  it("неизменённые теги не перестраивают связи и возвращают запись с блоками", async () => {
    const current = { id: "e1", tags: [{ tag: { name: "a" } }, { tag: { name: "b" } }], blocks: [] };
    (db.entry.findUnique as MockFn).mockResolvedValue(current);
    const result = await caller("MANAGER", db).entry.setTags({
      entryId: "e1", tags: [" b ", "a", "a"],
    });
    expect(result).toEqual(current);
    expect(db.tag.upsert).not.toHaveBeenCalled();
    expect(db.entryTag.deleteMany).not.toHaveBeenCalled();
    expect(db.entry.update).not.toHaveBeenCalled();
    expect(db.revision.create).not.toHaveBeenCalled();
  });

  it("setTags: имя тега длиннее 100 символов отклоняется до транзакции", async () => {
    await expect(
      caller("MANAGER", db).entry.setTags({ entryId: "e1", tags: ["x".repeat(101)] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("несуществующая запись -> NOT_FOUND до записи тегов", async () => {
    await expect(
      caller("MANAGER", db).entry.setTags({ entryId: "nope", tags: ["a"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.tag.upsert).not.toHaveBeenCalled();
    expect(db.entryTag.deleteMany).not.toHaveBeenCalled();
  });
});

describe("entry activity", () => {
  it("listActivity: последние 50 с автором, у VIEWER только опубликованные", async () => {
    await caller("VIEWER", db).entry.listActivity({ entryId: "e1" });
    expect(db.activityLog.findMany).toHaveBeenCalledWith({
      where: { entryId: "e1", entry: { status: "PUBLISHED" } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { user: { select: { id: true, name: true } } },
    });
  });

  it("addActivity: пишет действие от текущего пользователя", async () => {
    await caller("MANAGER", db).entry.addActivity({
      entryId: "e1",
      action: "COMMENT",
      comment: "Готово",
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: { entryId: "e1", userId: "u-MANAGER", action: "COMMENT", comment: "Готово" },
    });
  });

  it("addActivity: потолки на действие и комментарий", async () => {
    await expect(
      caller("MANAGER", db).entry.addActivity({
        entryId: "e1",
        action: "X".repeat(51),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller("MANAGER", db).entry.addActivity({
        entryId: "e1",
        action: "COMMENT",
        comment: "x".repeat(1001),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.activityLog.create).not.toHaveBeenCalled();
  });
});
