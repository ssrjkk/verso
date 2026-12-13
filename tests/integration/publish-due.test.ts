import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-client";
import { publishDue } from "@/lib/publish-due";
import { drainWebhookDeliveries } from "@/lib/webhook-outbox";

let dir = "";
let prisma: PrismaClient;
let servers: Server[] = [];
let hits: Array<{ event: string; body: string }> = [];
let savedAllowPrivate: string | undefined;
let seq = 0;

async function echoServer(): Promise<number> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => {
      raw += c.toString();
    });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(raw) as { event?: string };
        hits.push({ event: String(req.headers["x-verso-event"] ?? parsed.event ?? ""), body: raw });
      } catch {
        /* ignore malformed */
      }
      res.statusCode = 200;
      res.end("ok");
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  return addr.port;
}

function uid(prefix: string) {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}`;
}

async function seedEntry(opts: {
  status: string;
  scheduledFor?: Date | null;
  authorId: string;
  collectionId: string;
}): Promise<string> {
  const id = uid("e");
  await prisma.entry.create({
    data: {
      id,
      collectionId: opts.collectionId,
      title: id,
      slug: id,
      status: opts.status,
      scheduledFor: opts.scheduledFor ?? null,
      authorId: opts.authorId,
    },
  });
  return id;
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "verso-publish-due-"));
  const dbFile = path.join(dir, "test.db").replace(/\\/g, "/");
  // Prisma on Windows needs an existing SQLite file in the fresh test directory.
  fs.closeSync(fs.openSync(path.join(dir, "test.db"), "a"));
  execSync("npx prisma migrate deploy", {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: `file:${dbFile}` },
    stdio: "pipe",
  });
  prisma = createPrismaClient(`file:${dbFile}`);
  await prisma.$connect();
  savedAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE;
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
}, 180000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  fs.rmSync(dir, { recursive: true, force: true });
  if (savedAllowPrivate === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
  else process.env.WEBHOOK_ALLOW_PRIVATE = savedAllowPrivate;
});

afterEach(() => {
  for (const s of servers) {
    s.closeAllConnections?.();
    s.close();
  }
  servers = [];
});

let authorId = "";
let collectionId = "";
let hookPort = 0;

beforeEach(async () => {
  hits = [];
  await prisma.revision.deleteMany();
  await prisma.entry.deleteMany();
  await prisma.webhookEndpoint.deleteMany();
  await prisma.collection.deleteMany();
  await prisma.user.deleteMany();
  const u = uid("u");
  await prisma.user.create({ data: { id: u, name: u, email: `${u}@t.dev`, role: "ADMIN" } });
  authorId = u;
  const c = uid("c");
  await prisma.collection.create({ data: { id: c, name: c, slug: c } });
  collectionId = c;
  hookPort = await echoServer();
  await prisma.webhookEndpoint.create({
    data: {
      id: uid("w"),
      name: "due-hook",
      url: `http://127.0.0.1:${hookPort}/hook`,
      secret: "s",
      events: "entry.published",
      isActive: true,
    },
  });
});

describe("publishDue (real SQLite + real echo webhook)", () => {
  it("просроченная SCHEDULED → PUBLISHED + publishedAt + 1 ревизия + 1 вебхук", async () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const id = await seedEntry({
      status: "SCHEDULED",
      scheduledFor: new Date("2026-06-01T11:59:00.000Z"),
      authorId,
      collectionId,
    });
    await prisma.pageBlock.create({
      data: { entryId: id, type: "HERO", order: 0, propsJson: '{"title":"Hi"}' },
    });
    const tag = await prisma.tag.create({ data: { name: `tag-${id}` } });
    await prisma.entryTag.create({ data: { entryId: id, tagId: tag.id } });

    const published = await publishDue(prisma, now);
    expect(published.ids).toEqual([id]);
    expect(published.remaining).toBe(0);

    const row = await prisma.entry.findUnique({ where: { id } });
    expect(row?.status).toBe("PUBLISHED");
    expect(row?.publishedAt).toEqual(now);

    expect(await prisma.revision.count({ where: { entryId: id } })).toBe(1);
    expect(
      await prisma.activityLog.count({ where: { entryId: id, action: "PUBLISHED" } }),
    ).toBe(1);

    // Снапшот — общий формат buildEntrySnapshot: скаляры без relations,
    // блоки и теги рядом. Иначе откат теряет теги, а блоки дублируются.
    const revision = await prisma.revision.findFirst({ where: { entryId: id } });
    const snapshot = JSON.parse(revision!.snapshotJson) as {
      entry: Record<string, unknown>;
      blocks: unknown[];
      tags?: string[];
    };
    expect(snapshot.entry.blocks).toBeUndefined();
    expect(snapshot.entry.tags).toBeUndefined();
    expect(snapshot.blocks).toHaveLength(1);
    expect(snapshot.tags).toEqual([tag.name]);

    // Фоновый kick мог уже забрать доставку; явный drain делает тест
    // детерминированным (claim не даст отправить её дважды).
    await drainWebhookDeliveries(prisma);
    await expect.poll(() => hits.length, { timeout: 5000 }).toBe(1);
    expect(hits[0].event).toBe("entry.published");
    // Payload вебхука должен совпадать по форме с entry.publish — с тегами.
    const payload = JSON.parse(hits[0].body) as {
      data: { tags?: Array<{ tag: { name: string } }> };
    };
    expect(payload.data.tags?.[0]?.tag.name).toBe(tag.name);
    // lastStatus пишется после HTTP-ответа; ждём запись в БД, а не читаем
    // однократно — иначе гонка между echo-хитом и update.
    await expect
      .poll(async () => (await prisma.webhookEndpoint.findFirst())?.lastStatus, { timeout: 5000 })
      .toBe("200");
  });

  it("будущая SCHEDULED не трогается", async () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const id = await seedEntry({
      status: "SCHEDULED",
      scheduledFor: new Date("2026-06-01T12:00:01.000Z"),
      authorId,
      collectionId,
    });

    expect(await publishDue(prisma, now)).toEqual({ ids: [], remaining: 0 });
    expect((await prisma.entry.findUnique({ where: { id } }))?.status).toBe("SCHEDULED");
    expect(await prisma.revision.count({ where: { entryId: id } })).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(hits).toHaveLength(0);
  });

  it("SCHEDULED без даты не трогается; PUBLISHED не дублирует ревизию", async () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const noDate = await seedEntry({ status: "SCHEDULED", authorId, collectionId });
    const live = await seedEntry({
      status: "PUBLISHED",
      scheduledFor: new Date("2020-01-01T00:00:00.000Z"),
      authorId,
      collectionId,
    });

    expect(await publishDue(prisma, now)).toEqual({ ids: [], remaining: 0 });
    expect((await prisma.entry.findUnique({ where: { id: noDate } }))?.status).toBe("SCHEDULED");
    expect(await prisma.revision.count({ where: { entryId: live } })).toBe(0);
  });

  it("повторный прогон идемпотентен: 0 ревизий, 0 вебхуков", async () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const id = await seedEntry({
      status: "SCHEDULED",
      scheduledFor: new Date("2026-05-01T00:00:00.000Z"),
      authorId,
      collectionId,
    });

    expect((await publishDue(prisma, now)).ids).toEqual([id]);
    await drainWebhookDeliveries(prisma);
    await expect.poll(() => hits.length, { timeout: 5000 }).toBe(1);

    expect((await publishDue(prisma, now)).ids).toEqual([]);
    expect(await prisma.revision.count({ where: { entryId: id } })).toBe(1);
    await drainWebhookDeliveries(prisma);
    expect(hits).toHaveLength(1);
  });

  it("параллельный двойной прогон: ровно 1 ревизия и 1 вебхук", async () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const id = await seedEntry({
      status: "SCHEDULED",
      scheduledFor: new Date("2026-05-01T00:00:00.000Z"),
      authorId,
      collectionId,
    });

    const [a, b] = await Promise.all([publishDue(prisma, now), publishDue(prisma, now)]);
    expect(a.ids.length + b.ids.length, "запись опубликована ровно одним прогоном").toBe(1);

    expect(await prisma.revision.count({ where: { entryId: id } })).toBe(1);
    await drainWebhookDeliveries(prisma);
    await expect.poll(() => hits.length, { timeout: 5000 }).toBe(1);
    await drainWebhookDeliveries(prisma);
    expect(hits, "второй прогон не досылает").toHaveLength(1);
  }, 30000);

  it("пачка: тик публикует лимит, remaining честно считает очередь", async () => {
    // Реальная SQLite проверяет семантику: лимит применяется в SQL, а
    // remaining — это остаток после тика, а не размер бэклога до него.
    // Потолок как число зафиксирован в tests/unit/publish-due-batch.test.ts.
    await prisma.webhookEndpoint.deleteMany();
    const now = new Date("2026-06-01T12:00:00.000Z");
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push(
        await seedEntry({
          status: "SCHEDULED",
          // i=0 — самая старая: порядок выдачи должен быть по scheduledFor.
          scheduledFor: new Date(now.getTime() - (5 - i) * 60_000),
          authorId,
          collectionId,
        }),
      );
    }

    const first = await publishDue(prisma, now, 2);
    expect(first.ids).toEqual([ids[0], ids[1]]);
    expect(first.remaining).toBe(3);

    const second = await publishDue(prisma, now, 2);
    expect(second.ids).toEqual([ids[2], ids[3]]);
    expect(second.remaining).toBe(1);

    const third = await publishDue(prisma, now, 2);
    expect(third).toEqual({ ids: [ids[4]], remaining: 0 });

    // Все пять опубликованы ровно по одной ревизии — batching не теряет
    // инвариант «публикация = ревизия».
    for (const id of ids) {
      expect((await prisma.entry.findUnique({ where: { id } }))?.status).toBe("PUBLISHED");
      expect(await prisma.revision.count({ where: { entryId: id } })).toBe(1);
    }
    expect(await publishDue(prisma, now, 2)).toEqual({ ids: [], remaining: 0 });
  }, 30000);
});
