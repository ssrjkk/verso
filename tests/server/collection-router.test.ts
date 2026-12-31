import { beforeEach, describe, expect, it, vi } from "vitest";
import { caller } from "../helpers/trpc";

type MockFn = ReturnType<typeof vi.fn>;

function makeDb() {
  const db = {
    collection: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "c1", ...data })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "c1", ...data })),
      delete: vi.fn(async () => ({ id: "c1" })),
    },
    entry: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "e1", ...data })),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })),
    },
    revision: { create: vi.fn(async () => ({})) },
    activityLog: { create: vi.fn(async () => ({})) },
  };
  return { ...db, $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)) };
}

let db: ReturnType<typeof makeDb>;

beforeEach(() => {
  db = makeDb();
});

describe("collection list/get", () => {
  it("list: count записей, createdAt asc, дефолтный лимит 500", async () => {
    await caller("MANAGER", db).collection.list();
    expect(db.collection.findMany).toHaveBeenCalledWith({
      include: { _count: { select: { entries: true } } },
      orderBy: { createdAt: "asc" },
      take: 500,
    });
  });

  it("list: VIEWER считает только опубликованные записи", async () => {
    await caller("VIEWER", db).collection.list();
    expect(db.collection.findMany).toHaveBeenCalledWith({
      include: { _count: { select: { entries: { where: { status: "PUBLISHED" } } } } },
      orderBy: { createdAt: "asc" },
      take: 500,
    });
  });

  it("list: явный limit", async () => {
    await caller("VIEWER", db).collection.list({ limit: 10 });
    expect(db.collection.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 10 }));
  });

  it("get: slug + последние 50 записей, у VIEWER только опубликованные", async () => {
    await caller("VIEWER", db).collection.get({ slug: "posts" });
    expect(db.collection.findUnique).toHaveBeenCalledWith({
      where: { slug: "posts" },
      include: {
        entries: {
          take: 50,
          orderBy: { updatedAt: "desc" },
          where: { status: "PUBLISHED" },
        },
      },
    });
  });
});

describe("collection mutations", () => {
  it("create: slug из name и дефолты icon/schemaJson", async () => {
    const out = await caller("ADMIN", db).collection.create({
      name: "Новые статьи",
      description: "D",
    });
    expect(out).toMatchObject({
      slug: "novye-stati",
      description: "D",
      icon: "FileText",
      schemaJson: "[]",
    });
  });

  it("create: явный slug нормализуется", async () => {
    const out = await caller("ADMIN", db).collection.create({ name: "X", slug: "My Collection!" });
    expect(out).toMatchObject({ slug: "my-collection" });
  });

  it("create: занятый slug получает суффикс -2", async () => {
    (db.collection.findUnique as MockFn)
      .mockResolvedValueOnce({ id: "existing" })
      .mockResolvedValueOnce(null);

    const out = await caller("ADMIN", db).collection.create({ name: "X", slug: "same" });

    expect(out).toMatchObject({ slug: "same-2" });
    expect(db.collection.findUnique).toHaveBeenNthCalledWith(1, { where: { slug: "same" } });
    expect(db.collection.findUnique).toHaveBeenNthCalledWith(2, { where: { slug: "same-2" } });
  });

  it("create: P2002 на гонке повторяет попытку и не теряет коллекцию", async () => {
    (db.collection.create as MockFn)
      .mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }))
      .mockResolvedValueOnce({ id: "c1", slug: "x" });

    const out = await caller("ADMIN", db).collection.create({ name: "X" });

    expect(out).toMatchObject({ id: "c1", slug: "x" });
    expect(db.collection.create).toHaveBeenCalledTimes(2);
  });

  it("create: не-P2002 ошибка не повторяется", async () => {
    (db.collection.create as MockFn).mockRejectedValue(new Error("disk full"));

    await expect(caller("ADMIN", db).collection.create({ name: "X" })).rejects.toThrow("disk full");
    expect(db.collection.create).toHaveBeenCalledTimes(1);
  });

  it("update: только переданные поля", async () => {
    await caller("ADMIN", db).collection.update({ id: "c1", name: "New" });
    expect(db.collection.update).toHaveBeenCalledWith({
      where: { id: "c1" },
      data: { name: "New", description: undefined, schemaJson: undefined },
    });
  });

  it("create: структурированные fields нормализуются в schemaJson", async () => {
    const out = await caller("ADMIN", db).collection.create({
      name: "Услуги",
      fields: [{ key: "price", label: "Цена", type: "number", required: true }],
    });
    expect(out).toMatchObject({
      schemaJson: JSON.stringify([
        { key: "price", label: "Цена", type: "number", required: true },
      ]),
    });
  });

  it("create/update: невалидный schemaJson -> BAD_REQUEST без записи", async () => {
    await expect(
      caller("ADMIN", db).collection.create({ name: "X", schemaJson: '[{"key":"Bad Key"}]' }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller("ADMIN", db).collection.update({ id: "c1", schemaJson: "not json" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.collection.create).not.toHaveBeenCalled();
    expect(db.collection.update).not.toHaveBeenCalled();
  });

  it("create/update: fields и schemaJson одновременно -> BAD_REQUEST", async () => {
    const input = {
      key: "price",
      label: "Цена",
      type: "number" as const,
      required: false,
    };
    await expect(
      caller("ADMIN", db).collection.create({
        name: "X",
        fields: [input],
        schemaJson: JSON.stringify([input]),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("update: fields сохраняются структурированно", async () => {
    await caller("ADMIN", db).collection.update({
      id: "c1",
      fields: [{ key: "starts_at", label: "Старт", type: "date" }],
    });
    expect(db.collection.update).toHaveBeenCalledWith({
      where: { id: "c1" },
      data: {
        name: undefined,
        description: undefined,
        schemaJson: JSON.stringify([
          { key: "starts_at", label: "Старт", type: "date", required: false },
        ]),
      },
    });
  });

  it("remove: удаляет коллекцию", async () => {
    await caller("ADMIN", db).collection.remove({ id: "c1" });
    expect(db.collection.delete).toHaveBeenCalledWith({ where: { id: "c1" } });
  });

  it("create/update/remove запрещены MANAGER", async () => {
    for (const run of [
      () => caller("MANAGER", db).collection.create({ name: "X" }),
      () => caller("MANAGER", db).collection.update({ id: "c1", name: "X" }),
      () => caller("MANAGER", db).collection.remove({ id: "c1" }),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
});

describe("collection exportCsv", () => {
  it("фильтры, лимит 10k и нейтрализация формул", async () => {
    (db.entry.findMany as MockFn).mockResolvedValue([
      {
        title: "=SUM(A1)",
        slug: "sum",
        status: "PUBLISHED",
        updatedAt: new Date("2026-01-02T03:04:05.000Z"),
      },
    ]);

    const csv = await caller("VIEWER", db).collection.exportCsv({
      collectionId: "c1",
      status: "PUBLISHED",
      search: "sum",
    });

    expect(db.entry.findMany).toHaveBeenCalledWith({
      where: {
        collectionId: "c1",
        status: "PUBLISHED",
        OR: [{ title: { contains: "sum" } }, { slug: { contains: "sum" } }],
      },
      orderBy: { updatedAt: "desc" },
      take: 10_000,
    });
    expect(csv).toBe(
      "title,slug,status,updatedAt\r\n'=SUM(A1),sum,PUBLISHED,2026-01-02T03:04:05.000Z",
    );
  });

  it("без поиска не добавляет OR, VIEWER получает только PUBLISHED", async () => {
    await caller("VIEWER", db).collection.exportCsv({ collectionId: "c1" });
    expect(db.entry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { collectionId: "c1", status: "PUBLISHED" } }),
    );
  });

  it("добавляет колонки схемы и нейтрализует формулы", async () => {
    (db.collection.findUnique as MockFn).mockResolvedValue({
      schemaJson: JSON.stringify([
        { key: "price", label: "Цена", type: "number", required: false },
        { key: "paid", label: "Оплачено", type: "checkbox", required: false },
        { key: "note", label: "Заметка", type: "text", required: false },
      ]),
    });
    (db.entry.findMany as MockFn).mockResolvedValue([
      {
        title: "Товар",
        slug: "tovar",
        status: "DRAFT",
        updatedAt: new Date("2026-01-02T03:04:05.000Z"),
        fieldsJson: '{"price":1200,"paid":true,"note":"=x"}',
      },
      {
        title: "Negative",
        slug: "negative",
        status: "PUBLISHED",
        updatedAt: new Date("2026-01-02T03:04:05.000Z"),
        fieldsJson: '{"price":-12.5,"paid":false,"note":"-12.5"}',
      },
      {
        title: "Zero",
        slug: "zero",
        status: "PUBLISHED",
        updatedAt: new Date("2026-01-02T03:04:05.000Z"),
        fieldsJson: '{"price":0}',
      },
      {
        title: "Legacy",
        slug: "legacy",
        status: "PUBLISHED",
        updatedAt: new Date("2026-01-02T03:04:05.000Z"),
        fieldsJson: '{"price":"-12.5"}',
      },
    ]);

    const csv = await caller("VIEWER", db).collection.exportCsv({ collectionId: "c1" });

    expect(csv).toBe(
      "title,slug,status,updatedAt,price,paid,note\r\n" +
        "Товар,tovar,DRAFT,2026-01-02T03:04:05.000Z,1200,true,'=x\r\n" +
        "Negative,negative,PUBLISHED,2026-01-02T03:04:05.000Z,-12.5,false,'-12.5\r\n" +
        "Zero,zero,PUBLISHED,2026-01-02T03:04:05.000Z,0,,\r\n" +
        "Legacy,legacy,PUBLISHED,2026-01-02T03:04:05.000Z,'-12.5,,",
    );

    // Reimport into an empty collection with the same schema: preserve the
    // actual typed negative and zero values, never reinterpret protected text.
    (db.entry.findMany as MockFn).mockResolvedValue([]);
    const imported = await caller("MANAGER", db).collection.importCsv({ collectionId: "c2", csv });
    expect(imported).toEqual({ imported: 3, skipped: 0, conflicts: 0, invalid: 1 });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        collectionId: "c2",
        slug: "negative",
        fieldsJson: JSON.stringify({ price: -12.5, paid: false, note: "'-12.5" }),
      }),
    });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ collectionId: "c2", slug: "zero", fieldsJson: '{"price":0}' }),
    });
    expect(db.revision.create).toHaveBeenCalledTimes(3);
    expect(db.activityLog.create).toHaveBeenCalledTimes(3);
  });
});

describe("collection importCsv", () => {

  it("round-trips meaningful whitespace in custom text and textarea values", async () => {
    const values = {
      caption: "  Fixed width  ",
      example: '  first "quoted" line\r\n    second line\n',
      ordinary: "First line\nSecond line",
      price: -12.5,
      paid: false,
      choice: "Draft",
    };
    (db.collection.findUnique as MockFn).mockResolvedValue({
      schemaJson: JSON.stringify([
        { key: "caption", label: "Caption", type: "text", required: true },
        { key: "example", label: "Example", type: "textarea", required: true },
        { key: "ordinary", label: "Ordinary", type: "textarea" },
        { key: "price", label: "Price", type: "number" },
        { key: "paid", label: "Paid", type: "checkbox" },
        { key: "choice", label: "Choice", type: "select", options: ["Draft", "Final"] },
      ]),
    });
    (db.entry.findMany as MockFn).mockResolvedValueOnce([{
      title: "Item", slug: "item", status: "DRAFT", updatedAt: new Date("2026-01-02T03:04:05Z"),
      fieldsJson: JSON.stringify(values),
    }]);
    const api = caller("MANAGER", db).collection;
    const csv = await api.exportCsv({ collectionId: "source" });
    expect(await api.importCsv({ collectionId: "dest", csv })).toEqual({ imported: 1, skipped: 0, conflicts: 0 });
    expect(db.entry.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ fieldsJson: JSON.stringify(values) }) });
    expect(db.revision.create).toHaveBeenCalledTimes(1);
    expect(db.activityLog.create).toHaveBeenCalledTimes(1);
  });

  it("treats whitespace-only text as absent and retains typed CSV normalization", async () => {
    (db.collection.findUnique as MockFn).mockResolvedValue({
      schemaJson: JSON.stringify([
        { key: "caption", label: "Caption", type: "text", required: true },
        { key: "example", label: "Example", type: "textarea", required: true },
        { key: "optional", label: "Optional", type: "textarea" },
        { key: "price", label: "Price", type: "number", required: true },
        { key: "paid", label: "Paid", type: "checkbox", required: true },
        { key: "choice", label: "Choice", type: "select", options: ["Draft", "Final"] },
      ]),
    });
    const api = caller("MANAGER", db).collection;
    const csv = [
      "title,caption,example,optional,price,paid,choice",
      'Valid, Caption ,"Example\nline"," \n ", -12.5 , yes , Draft ',
      "No caption,   ,Example,, -12.5 ,yes,Draft",
      'No example,Caption," \n ",, -12.5 ,yes,Draft',
    ].join("\r\n");
    expect(await api.importCsv({ collectionId: "dest", csv })).toEqual({ imported: 1, skipped: 0, conflicts: 0, invalid: 2 });
    expect(db.entry.create).toHaveBeenCalledTimes(1);
    expect(db.entry.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({
      fieldsJson: JSON.stringify({ caption: " Caption ", example: "Example\nline", price: -12.5, paid: true, choice: "Draft" }),
    }) });
    expect(db.revision.create).toHaveBeenCalledTimes(1);
    expect(db.activityLog.create).toHaveBeenCalledTimes(1);
  });

  it("round-trips schema keys that differ from system metadata only by case", async () => {
    const stamp = new Date("2025-09-17T12:00:00.000Z");
    (db.collection.findUnique as MockFn).mockResolvedValue({
      schemaJson: JSON.stringify([{ key: "updatedat", label: "Editorial value", type: "number", required: true }]),
    });
    (db.entry.findMany as MockFn).mockResolvedValueOnce([{
      title: "Item", slug: "item", status: "DRAFT", updatedAt: stamp, fieldsJson: '{"updatedat":4}',
    }]);
    const api = caller("MANAGER", db).collection;
    const csv = await api.exportCsv({ collectionId: "source" });
    expect(csv).toContain("updatedAt,updatedat\r\n");
    for (const input of [
      csv,
      "title,updatedat,updatedAt\nItem,4," + stamp.toISOString(),
      "title,updatedAt,Editorial value\nItem," + stamp.toISOString() + ",4",
    ]) {
      expect(await api.importCsv({ collectionId: "dest", csv: input })).toEqual({ imported: 1, skipped: 0, conflicts: 0 });
      expect(db.entry.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ fieldsJson: '{"updatedat":4}' }) });
    }
    for (const input of ["title,updatedAt\nItem,5", "title,UPDATEDAT\nItem,5"]) {
      expect(await api.importCsv({ collectionId: "dest", csv: input })).toEqual({ imported: 0, skipped: 0, conflicts: 0, invalid: 1 });
    }
    expect(db.entry.create).toHaveBeenCalledTimes(3);
  });

  it("does not borrow system columns or other schema keys for missing fields", async () => {
    const api = caller("MANAGER", db).collection;
    for (const label of ["Title", "Slug", "Status", "UpdatedAt", "price"]) {
      (db.collection.findUnique as MockFn).mockResolvedValue({
        schemaJson: JSON.stringify([
          { key: "caption", label, type: "text", required: true },
          { key: "price", label: "Amount", type: "number" },
        ]),
      });
      const columns = "TITLE,slug,status,updatedAt,PRICE";
      const data = "Item,item,DRAFT,2026-01-01,12";
      expect(await api.importCsv({ collectionId: "dest", csv: columns + "\n" + data }))
        .toEqual({ imported: 0, skipped: 0, conflicts: 0, invalid: 1 });
      expect(await api.importCsv({ collectionId: "dest", csv: columns + ",caption\n" + data + ",Editorial" }))
        .toEqual({ imported: 1, skipped: 0, conflicts: 0 });
      expect(db.entry.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ fieldsJson: '{"caption":"Editorial","price":12}' }) });
    }
    expect(db.entry.create).toHaveBeenCalledTimes(5);
  });

  it("rejects ambiguous supplied columns before writes while exact keys disambiguate shared labels", async () => {
    const api = caller("MANAGER", db).collection;
    (db.collection.findUnique as MockFn).mockResolvedValue({
      schemaJson: JSON.stringify([
        { key: "left", label: "Description", type: "text" },
        { key: "right", label: "Description", type: "text" },
      ]),
    });
    for (const csv of [
      "title,Description\nItem,Which field?",
      "title,left,LEFT\nItem,one,two",
      "title,Title\nFirst,Second",
      "title,slug,SLUG\nItem,first,second",
      "title,left,Description,description\nItem,one,two,three",
    ]) {
      await expect(api.importCsv({ collectionId: "dest", csv })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(db.entry.create).not.toHaveBeenCalled();
    expect(db.revision.create).not.toHaveBeenCalled();
    expect(db.activityLog.create).not.toHaveBeenCalled();
    for (const csv of [
      "title,left,Description\nItem,one,two",
      "title,Description,right\nItem,one,two",
      "title,left,right\nItem,one,two",
    ]) {
      expect(await api.importCsv({ collectionId: "dest", csv })).toEqual({ imported: 1, skipped: 0, conflicts: 0 });
      const calls = db.entry.create.mock.calls;
      expect(JSON.parse(String(calls[calls.length - 1][0].data.fieldsJson))).toEqual({ left: "one", right: "two" });
    }
  });

  it.each([
    "\n", "\r\n", "\uFEFF  \r\n", ",,\n", '"", ""\n',
  ])("recognizes the first nonblank header after %j without importing column names", async (prefix) => {
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: prefix + "title,slug\nFresh title,fresh",
    });
    expect(out).toEqual({ imported: 1, skipped: 1, conflicts: 0 });
    expect(db.entry.create).toHaveBeenCalledTimes(1);
    expect(db.entry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ title: "Fresh title", slug: "fresh" }),
    });
  });

  it("preserves skipped rows including headerless input and blanks within a body", async () => {
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: "\nFresh title,fresh\n,\nSecond title,second",
    });
    expect(out).toEqual({ imported: 2, skipped: 2, conflicts: 0 });
    expect(db.entry.create).toHaveBeenCalledTimes(2);
  });

  it("rejects a truncated quoted field before importing even earlier complete rows", async () => {
    await expect(caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: 'title,slug\nFirst,one\n"Second,two\nThird,three',
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.entry.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.entry.create).not.toHaveBeenCalled();
    expect(db.revision.create).not.toHaveBeenCalled();
    expect(db.activityLog.create).not.toHaveBeenCalled();
  });

  it("imports a complete multiline quoted title and doubled quote", async () => {
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: 'title,slug\r\nFirst,one\r\n"Second ""part""\nnext",two',
    });
    expect(out).toMatchObject({ imported: 2, skipped: 0 });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ title: 'Second "part"\nnext', slug: "two" }),
    });
    // Spreadsheets can supply CR-only records; do not silently join them to
    // the preceding row. Preserve CRs inside quoted field values.
    const api = caller("MANAGER", db).collection;
    for (const separators of [
      ["\r", "\r"],
      ["\n", "\r"],
      ["\r\n", "\n"],
      ["\r\n", "\r\n"],
      ["\n", "\n"],
    ]) {
      const [afterHeader, betweenRows] = separators;
      const data = 'title,slug' + afterHeader + 'First,one' + betweenRows + '"Second\rline\r\nend",two';
      const before = db.entry.create.mock.calls.length;
      expect(await api.importCsv({ collectionId: "c1", csv: data })).toEqual({ imported: 2, skipped: 0, conflicts: 0 });
      const writes = db.entry.create.mock.calls.slice(before).map(([call]) => call.data);
      expect(writes).toEqual([
        expect.objectContaining({ title: "First", slug: "one" }),
        expect.objectContaining({ title: "Second\rline\r\nend", slug: "two" }),
      ]);
    }

  });

  it("пустой CSV ничего не пишет", async () => {
    await expect(
      caller("MANAGER", db).collection.importCsv({ collectionId: "c1", csv: "" }),
    ).resolves.toEqual({ imported: 0, skipped: 0 });
    expect(db.entry.findMany).not.toHaveBeenCalled();
  });

  it("header, пустые title и дубли slug пропускаются", async () => {
    (db.entry.findMany as MockFn).mockResolvedValue([{ slug: "existing" }]);
    const csv = [
      "title,slug",
      "Первая,first",
      ",no-title",
      "Дубль,first",
      "Уже есть,existing",
      "Новая,new-one",
    ].join("\n");

    const out = await caller("MANAGER", db).collection.importCsv({ collectionId: "c1", csv });

    expect(out).toEqual({ imported: 2, skipped: 3, conflicts: 0 });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: { collectionId: "c1", title: "Первая", slug: "first", authorId: "u-MANAGER" },
    });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: { collectionId: "c1", title: "Новая", slug: "new-one", authorId: "u-MANAGER" },
    });
    // Импорт — не сырая вставка: у каждой записи есть ревизия v1 и activity.
    expect(db.revision.create).toHaveBeenCalledTimes(2);
    expect(db.activityLog.create).toHaveBeenCalledTimes(2);
  });

  it("без header: первая колонка title, вторая slug", async () => {
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: "Заголовок,my-slug\nВторой,",
    });
    expect(out).toEqual({ imported: 2, skipped: 0, conflicts: 0 });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: { collectionId: "c1", title: "Заголовок", slug: "my-slug", authorId: "u-MANAGER" },
    });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: { collectionId: "c1", title: "Второй", slug: "vtoroy", authorId: "u-MANAGER" },
    });
  });

  it("authorId проверяется и переопределяет автора (ADMIN)", async () => {
    await caller("ADMIN", db).collection.importCsv({
      collectionId: "c1",
      csv: "title\nT",
      authorId: "author-x",
    });
    expect(db.user.findUnique).toHaveBeenCalledWith({
      where: { id: "author-x" },
      select: { id: true },
    });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: { collectionId: "c1", title: "T", slug: "t", authorId: "author-x" },
    });
  });

  it("MANAGER не может записать импорт на чужое авторство, но свой id разрешён", async () => {
    await expect(
      caller("MANAGER", db).collection.importCsv({
        collectionId: "c1",
        csv: "title\nT",
        authorId: "author-x",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.entry.create).not.toHaveBeenCalled();

    await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: "title\nT",
      authorId: "u-MANAGER",
    });
    expect(db.entry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ authorId: "u-MANAGER" }),
    });
  });

  it("несуществующий authorId -> NOT_FOUND без записи", async () => {
    (db.user.findUnique as MockFn).mockResolvedValue(null);
    await expect(
      caller("ADMIN", db).collection.importCsv({
        collectionId: "c1",
        csv: "title\nT",
        authorId: "ghost",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.entry.create).not.toHaveBeenCalled();
  });

  it("импорт проверяет поля схемы и пропускает невалидные строки", async () => {
    (db.collection.findUnique as MockFn).mockResolvedValue({
      schemaJson: JSON.stringify([
        { key: "price", label: "Цена", type: "number", required: true },
        { key: "paid", label: "Оплачено", type: "checkbox", required: false },
      ]),
    });
    const csv = [
      "title,Цена,Оплачено",
      "Товар,1200,да",
      "Без цены,,true",
      "Кривая,дорого,true",
    ].join("\n");

    const out = await caller("MANAGER", db).collection.importCsv({ collectionId: "c1", csv });

    expect(out).toEqual({ imported: 1, skipped: 0, conflicts: 0, invalid: 2 });
    // Missing required columns must behave like present, empty ones.
    for (const missingPrice of [
      "title,slug\nWidget,widget",
      "Widget,widget",
      "title,slug,unknown\nWidget,widget,12",
      "title,slug,price\nWidget,widget,",
    ]) {
      await expect(
        caller("MANAGER", db).collection.importCsv({ collectionId: "c1", csv: missingPrice }),
      ).resolves.toEqual({ imported: 0, skipped: 0, conflicts: 0, invalid: 1 });
    }
    expect(db.entry.create).toHaveBeenCalledTimes(1);
    expect(db.revision.create).toHaveBeenCalledTimes(1);
    expect(db.activityLog.create).toHaveBeenCalledTimes(1);
    expect(db.entry.create).toHaveBeenCalledWith({
      data: {
        collectionId: "c1",
        title: "Товар",
        slug: "tovar",
        authorId: "u-MANAGER",
        fieldsJson: '{"price":1200,"paid":true}',
      },
    });
  });

  it("P2002 в батче: построчный добор, прочие ошибки не глотаются", async () => {
    const unique = Object.assign(new Error("unique"), { code: "P2002" });
    (db.entry.create as MockFn)
      .mockRejectedValueOnce(unique) // батч целиком
      .mockResolvedValueOnce({ id: "e1" }) // A
      .mockRejectedValueOnce(unique) // B
      .mockResolvedValueOnce({ id: "e3" }); // C

    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: "title,slug\nA,a\nB,b\nC,c",
    });

    expect(out).toEqual({ imported: 2, skipped: 0, conflicts: 1 });
    expect(db.entry.create).toHaveBeenCalledTimes(4);
  });

  it("все строки без title: imported 0, skipped считает каждую", async () => {
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: "title,slug\n,no-title\n   ,also-no-title",
    });

    expect(out).toEqual({ imported: 0, skipped: 2, conflicts: 0 });
    expect(db.entry.create).not.toHaveBeenCalled();
  });

  it("не-P2002 ошибка не проглатывается", async () => {
    (db.entry.create as MockFn).mockRejectedValue(new Error("disk full"));
    await expect(
      caller("MANAGER", db).collection.importCsv({ collectionId: "c1", csv: "title\nT" }),
    ).rejects.toThrow("disk full");
  });

  it("VIEWER не может импортировать", async () => {
    await expect(
      caller("VIEWER", db).collection.importCsv({ collectionId: "c1", csv: "title\nT" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  // entry.create принимает title ≤300 и slug ≤150, импорт же писал через prisma
  // напрямую: файл из Excel мог положить запись с заголовком в мегабайт, чего не
  // позволяет больше ни один путь.
  it("title длиннее потолка entry.create -> invalid без записи", async () => {
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: `title\n${"д".repeat(301)}`,
    });
    expect(out).toEqual({ imported: 0, skipped: 0, conflicts: 0, invalid: 1 });
    expect(db.entry.create).not.toHaveBeenCalled();
  });

  it("slug из длинного заголовка остаётся в потолке entry", async () => {
    // Проверять длину slug в импорте нечем и не нужно: slugify режет значение
    // до 120 символов (src/lib/slug.ts:17), а это ниже потолка из
    // src/lib/entry-limits.ts:7. Тест держит саму границу среза: если `slice`
    // уйдёт, импорт начнёт плодить slug длиннее позволенного.
    const title = "word ".repeat(40).trim();
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: `title\n${title}`,
    });
    expect(out).toEqual({ imported: 1, skipped: 0, conflicts: 0 });
    const slug = (db.entry.create.mock.calls[0][0] as { data: { slug: string } }).data.slug;
    expect(slug.length).toBeLessThanOrEqual(120);
  });

  it("строк больше потолка -> BAD_REQUEST до единого обращения к БД", async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => `T${i},t-${i}`);
    await expect(
      caller("MANAGER", db).collection.importCsv({
        collectionId: "c1",
        csv: ["title,slug", ...rows].join("\n"),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.entry.create).not.toHaveBeenCalled();
    expect(db.entry.findMany).not.toHaveBeenCalled();
  });

  // Один `$transaction` на весь файл блокирует единственного писателя SQLite на
  // всё время разбора: 2000 строк = 8000 запросов в одной транзакции. Пачка
  // ограничивает длину лока, а построчный добор после P2002 обязан идти только
  // по неудавшейся пачке, иначе уже записанные строки считаются конфликтами.
  it("запись идёт пачками по 200, а не одной транзакцией на файл", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => `T${i},t-${i}`);
    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: ["title,slug", ...rows].join("\n"),
    });
    expect(out).toEqual({ imported: 250, skipped: 0, conflicts: 0 });
    expect(db.$transaction).toHaveBeenCalledTimes(2);
  });

  it("P2002 во второй пачке: добор только её строк, первая не задваивается", async () => {
    const unique = Object.assign(new Error("unique"), { code: "P2002" });
    const rows = Array.from({ length: 201 }, (_, i) => `T${i},t-${i}`);
    (db.entry.create as MockFn).mockImplementation(async ({ data }: { data: { slug: string } }) => {
      if (data.slug === "t-200") throw unique;
      return { id: `e-${data.slug}` };
    });

    const out = await caller("MANAGER", db).collection.importCsv({
      collectionId: "c1",
      csv: ["title,slug", ...rows].join("\n"),
    });

    expect(out).toEqual({ imported: 200, skipped: 0, conflicts: 1 });
    // 200 строк первой пачки + 1 попытка пачкой + 1 построчная.
    expect(db.entry.create).toHaveBeenCalledTimes(202);
  });
});
