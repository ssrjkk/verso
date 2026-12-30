import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { createHmac } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-client";
import * as webhook from "@/lib/webhook";
import {
  drainWebhookDeliveries,
  enqueueWebhooks,
  pruneWebhookDeliveries,
} from "@/lib/webhook-outbox";

type Hit = { path: string; event: string; sign: string; body: string };

let dir = "";
let prisma: PrismaClient;
let servers: Server[] = [];
let hits: Hit[] = [];
let savedAllowPrivate: string | undefined;
let seq = 0;

async function echoServer(statuses: number[] = [200]): Promise<number> {
  let call = 0;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on("end", () => {
      hits.push({
        path: req.url ?? "",
        event: String(req.headers["x-verso-event"] ?? ""),
        sign: String(req.headers["x-verso-sign"] ?? ""),
        body: raw,
      });
      const status = statuses[Math.min(call, statuses.length - 1)] ?? 200;
      call += 1;
      res.statusCode = status;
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

async function createEndpoint(data: {
  events?: string;
  isActive?: boolean;
  secret?: string;
  port: number;
  path?: string;
}) {
  return prisma.webhookEndpoint.create({
    data: {
      id: uid("w"),
      name: uid("hook"),
      url: `http://127.0.0.1:${data.port}${data.path ?? "/hook"}`,
      secret: data.secret ?? "s3",
      events: data.events ?? "entry.published",
      isActive: data.isActive ?? true,
    },
  });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "verso-webhook-outbox-"));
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
  for (const server of servers) {
    server.closeAllConnections?.();
    server.close();
  }
  servers = [];
});

beforeEach(async () => {
  hits = [];
  await prisma.webhookDelivery.deleteMany();
  await prisma.webhookEndpoint.deleteMany();
});

describe("webhook outbox", () => {
  it("enqueue: только активные endpoint'ы, подписанные на событие", async () => {
    const active = await createEndpoint({
      port: await echoServer(),
      events: "entry.published,entry.updated",
    });
    await createEndpoint({
      port: await echoServer(),
      events: "entry.published",
      isActive: false,
    });
    await createEndpoint({
      port: await echoServer(),
      events: "entry.updated",
    });

    expect(await enqueueWebhooks(prisma, "entry.published", { id: "e1" })).toBe(1);

    const rows = await prisma.webhookDelivery.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      endpointId: active.id,
      event: "entry.published",
      status: "PENDING",
      attempts: 0,
    });
    expect(JSON.parse(rows[0].payloadJson)).toEqual({ id: "e1" });
  });

  it("drain: успешная доставка, HMAC, lastStatus и без повторов", async () => {
    const port = await echoServer([200]);
    const endpoint = await createEndpoint({ port, secret: "s3" });
    await enqueueWebhooks(prisma, "entry.published", { id: "e1", status: "PUBLISHED" });

    const now = new Date(Date.now() + 60_000);
    const result = await drainWebhookDeliveries(prisma, { now });
    expect(result).toEqual({ claimed: 1, delivered: 1, retried: 0, failed: 0 });

    expect(hits).toHaveLength(1);
    expect(hits[0].path).toBe("/hook");
    expect(hits[0].event).toBe("entry.published");
    expect(hits[0].sign).toBe(
      `sha256=${createHmac("sha256", "s3").update(hits[0].body).digest("hex")}`,
    );
    expect(JSON.parse(hits[0].body)).toEqual({
      event: "entry.published",
      data: { id: "e1", status: "PUBLISHED" },
    });

    const row = await prisma.webhookDelivery.findFirst();
    expect(row).toMatchObject({
      status: "DELIVERED",
      attempts: 1,
      responseStatus: 200,
      error: null,
      deliveredAt: now,
      lastAttemptAt: now,
    });
    expect(
      (await prisma.webhookEndpoint.findUnique({ where: { id: endpoint.id } }))?.lastStatus,
    ).toBe("200");

    const second = await drainWebhookDeliveries(prisma, { now });
    expect(second.claimed).toBe(0);
    expect(hits).toHaveLength(1);
  });

  it("retry: 5xx оставляет PENDING с exponential backoff до успеха", async () => {
    const port = await echoServer([500, 200]);
    await createEndpoint({ port });
    await enqueueWebhooks(prisma, "entry.published", { id: "e1" });

    const now = new Date(Date.now() + 60_000);
    const first = await drainWebhookDeliveries(prisma, {
      now,
      baseBackoffMs: 1000,
    });
    expect(first).toEqual({ claimed: 1, delivered: 0, retried: 1, failed: 0 });

    let row = await prisma.webhookDelivery.findFirst();
    expect(row).toMatchObject({
      status: "PENDING",
      attempts: 1,
      responseStatus: 500,
      error: "HTTP 500",
    });
    expect(row?.nextAttemptAt).toEqual(new Date(now.getTime() + 1000));

    // До созревания backoff строка не забирается.
    expect((await drainWebhookDeliveries(prisma, { now, baseBackoffMs: 1000 })).claimed).toBe(0);

    const second = await drainWebhookDeliveries(prisma, {
      now: new Date(now.getTime() + 1000),
      baseBackoffMs: 1000,
    });
    expect(second).toEqual({ claimed: 1, delivered: 1, retried: 0, failed: 0 });

    row = await prisma.webhookDelivery.findFirst();
    expect(row).toMatchObject({
      status: "DELIVERED",
      attempts: 2,
      responseStatus: 200,
      error: null,
    });
    expect(hits).toHaveLength(2);
  });

  it("permanent failure: после max attempts доставка становится FAILED", async () => {
    const port = await echoServer([500]);
    await createEndpoint({ port });
    await enqueueWebhooks(prisma, "entry.published", { id: "e1" });

    const now = new Date(Date.now() + 60_000);
    const first = await drainWebhookDeliveries(prisma, {
      now,
      maxAttempts: 2,
      baseBackoffMs: 10,
    });
    expect(first.retried).toBe(1);

    const second = await drainWebhookDeliveries(prisma, {
      now: new Date(now.getTime() + 10),
      maxAttempts: 2,
      baseBackoffMs: 10,
    });
    expect(second).toEqual({ claimed: 1, delivered: 0, retried: 0, failed: 1 });

    const row = await prisma.webhookDelivery.findFirst();
    expect(row).toMatchObject({
      status: "FAILED",
      attempts: 2,
      responseStatus: 500,
      error: "HTTP 500",
    });
    expect(
      (await drainWebhookDeliveries(prisma, { now: new Date(now.getTime() + 10_000) }))
        .claimed,
    ).toBe(0);
    expect(hits).toHaveLength(2);
  });

  it("inactive endpoint: событие не отправляется и помечается FAILED", async () => {
    const port = await echoServer([200]);
    const endpoint = await createEndpoint({ port });
    await enqueueWebhooks(prisma, "entry.published", { id: "e1" });
    await prisma.webhookEndpoint.update({
      where: { id: endpoint.id },
      data: { isActive: false },
    });

    const result = await drainWebhookDeliveries(prisma);
    expect(result).toEqual({ claimed: 1, delivered: 0, retried: 0, failed: 1 });
    expect(hits).toHaveLength(0);

    const row = await prisma.webhookDelivery.findFirst();
    expect(row).toMatchObject({
      status: "FAILED",
      attempts: 0,
      error: "Endpoint disabled",
    });
  });

  it("битый payloadJson не роняет drain: ошибка разбора уходит в retry", async () => {
    const port = await echoServer([200]);
    const endpoint = await createEndpoint({ port });
    await prisma.webhookDelivery.create({
      data: {
        endpointId: endpoint.id,
        event: "entry.published",
        payloadJson: "{not-json",
        status: "PENDING",
        nextAttemptAt: new Date(0),
      },
    });

    const result = await drainWebhookDeliveries(prisma, {
      now: new Date(Date.now() + 60_000),
      baseBackoffMs: 1000,
    });

    expect(result).toEqual({ claimed: 1, delivered: 0, retried: 1, failed: 0 });
    const row = await prisma.webhookDelivery.findFirst();
    expect(row?.status).toBe("PENDING");
    expect(row?.error).toContain("JSON");
    expect(hits).toHaveLength(0);
  });

  it("ошибка записи lastStatus не отменяет уже доставленное", async () => {
    const port = await echoServer([200]);
    await createEndpoint({ port });
    await enqueueWebhooks(prisma, "entry.published", { id: "e1" });
    const spy = vi
      .spyOn(prisma.webhookEndpoint, "update")
      .mockRejectedValueOnce(new Error("db down"));

    const result = await drainWebhookDeliveries(prisma, { now: new Date(Date.now() + 60_000) });
    spy.mockRestore();

    expect(result).toEqual({ claimed: 1, delivered: 1, retried: 0, failed: 0 });
    expect((await prisma.webhookDelivery.findFirst())?.status).toBe("DELIVERED");
    expect(hits).toHaveLength(1);
  });

  it("параллельные drain'ы отправляют доставку ровно один раз", async () => {
    const port = await echoServer([200]);
    await createEndpoint({ port });
    await enqueueWebhooks(prisma, "entry.published", { id: "e1" });

    const now = new Date(Date.now() + 60_000);
    const [a, b] = await Promise.all([
      drainWebhookDeliveries(prisma, { now }),
      drainWebhookDeliveries(prisma, { now }),
    ]);

    expect(a.claimed + b.claimed).toBe(1);
    expect(a.delivered + b.delivered).toBe(1);
    expect(hits).toHaveLength(1);
    expect((await prisma.webhookDelivery.findFirst())?.status).toBe("DELIVERED");
  });

  it("an expired worker cannot overwrite a subsequently delivered row", async () => {
    const endpoint = await createEndpoint({ port: 12345 });
    await enqueueWebhooks(prisma, "entry.published", { id: "lease-race" });
    const now = new Date(Date.now() + 60_000);
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    let finish!: (result: webhook.DeliveryResult) => void;
    const firstResult = new Promise<webhook.DeliveryResult>((resolve) => { finish = resolve; });
    const spy = vi.spyOn(webhook, "deliverWebhook")
      .mockImplementationOnce(async () => { started(); return firstResult; })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    const first = drainWebhookDeliveries(prisma, { now, leaseMs: 10 });
    try {
      await firstStarted;
      const second = await drainWebhookDeliveries(prisma, {
        now: new Date(now.getTime() + 11), leaseMs: 10,
      });
      expect(second.delivered).toBe(1);
      finish({ ok: false, status: 500 });
      expect((await first).retried).toBe(0);
      expect(await prisma.webhookDelivery.findFirst()).toMatchObject({
        status: "DELIVERED", responseStatus: 200, error: null,
      });
      expect(await prisma.webhookEndpoint.findUnique({ where: { id: endpoint.id } })).toMatchObject({
        lastStatus: "200",
      });
    } finally {
      finish({ ok: false, status: 500 });
      await first.catch(() => undefined);
      spy.mockRestore();
    }
  });

  it.each([
    { ok: true, status: 200 },
    { ok: false, status: 500 },
  ])("an endpoint removed mid-delivery is not resurrected (HTTP $status)", async (outcome) => {
    const endpoint = await createEndpoint({ port: 12345 });
    await enqueueWebhooks(prisma, "entry.published", { id: "deleted-endpoint" });
    const spy = vi.spyOn(webhook, "deliverWebhook").mockImplementationOnce(async () => {
      await prisma.webhookEndpoint.delete({ where: { id: endpoint.id } });
      return outcome;
    });
    try {
      const result = await drainWebhookDeliveries(prisma, {
        now: new Date(Date.now() + 60_000), maxAttempts: 1,
      });
      // Deletion cascades to the delivery. A late completion must be ignored,
      // not throw, recreate a row, or report a successful/failed delivery.
      expect(result).toEqual({ claimed: 1, delivered: 0, retried: 0, failed: 0 });
      expect(await prisma.webhookEndpoint.count()).toBe(0);
      expect(await prisma.webhookDelivery.count()).toBe(0);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("просроченный lease DELIVERING подхватывается после падения процесса", async () => {
    const port = await echoServer([200]);
    const endpoint = await createEndpoint({ port });
    const now = new Date(Date.now() + 60_000);
    await prisma.webhookDelivery.create({
      data: {
        endpointId: endpoint.id,
        event: "entry.published",
        payloadJson: JSON.stringify({ id: "e1" }),
        status: "DELIVERING",
        attempts: 1,
        // Процесс взял lease и умер: срок уже истёк.
        nextAttemptAt: new Date(now.getTime() - 60_000),
      },
    });

    const result = await drainWebhookDeliveries(prisma, { now });
    expect(result).toEqual({ claimed: 1, delivered: 1, retried: 0, failed: 0 });
    expect(hits).toHaveLength(1);
    expect(await prisma.webhookDelivery.findFirst()).toMatchObject({
      status: "DELIVERED",
      attempts: 2,
    });
  });

  it("удаление endpoint каскадно удаляет его доставки", async () => {
    const endpoint = await createEndpoint({ port: await echoServer() });
    await enqueueWebhooks(prisma, "entry.published", { id: "e1" });
    await prisma.webhookEndpoint.delete({ where: { id: endpoint.id } });
    expect(await prisma.webhookDelivery.count()).toBe(0);
  });

  it("prune: удаляет только терминальные доставки старше retention", async () => {
    const endpoint = await createEndpoint({ port: await echoServer() });
    const now = new Date("2026-06-01T12:00:00.000Z");
    const old = new Date(now.getTime() - 31 * 86_400_000);
    const recent = new Date(now.getTime() - 86_400_000);
    const base = {
      endpointId: endpoint.id,
      event: "entry.published",
      payloadJson: "{}",
    };
    await prisma.webhookDelivery.createMany({
      data: [
        { ...base, status: "DELIVERED", nextAttemptAt: old },
        { ...base, status: "FAILED", nextAttemptAt: old },
        { ...base, status: "PENDING", nextAttemptAt: old },
        { ...base, status: "DELIVERING", nextAttemptAt: old },
        { ...base, status: "DELIVERED", nextAttemptAt: recent },
      ],
    });

    // 0 — бессрочное хранение, ничего не удаляем.
    expect(await pruneWebhookDeliveries(prisma, { now, retentionDays: 0 })).toBe(0);
    expect(await pruneWebhookDeliveries(prisma, { now, retentionDays: 30 })).toBe(2);

    const left = await prisma.webhookDelivery.findMany({ select: { status: true } });
    expect(left.map((row) => row.status).sort()).toEqual([
      "DELIVERED",
      "DELIVERING",
      "PENDING",
    ]);
  });

  /**
   * §6.3 «CRM лежит 10 минут / очередь 100».
   *
   * Смысл атаки — не «упало и поднялось», а «за долгое падение не потерялась ни
   * одна заявка», поэтому бэкофф БОЕВОЙ (база 60 с, удвоение, 8 попыток), а не
   * укороченный, как в тестах выше. При тике cron раз в минуту расход попыток за
   * 10 минут: 0 → 60 → 180 → 420 с, следующая только на 900 с. Значит строки
   * обязаны дожить до восстановления в статусе PENDING, а не сгореть в FAILED.
   */
  it("CRM лежит 10 минут: очередь из 100 заявок выживает и доезжает целиком", async () => {
    let up = false;
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        if (!up) {
          res.statusCode = 503;
          res.end("crm down");
          return;
        }
        hits.push({
          path: req.url ?? "",
          event: String(req.headers["x-verso-event"] ?? ""),
          sign: String(req.headers["x-verso-sign"] ?? ""),
          body: raw,
        });
        res.statusCode = 200;
        res.end("ok");
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("no port");

    const endpoint = await createEndpoint({ port: addr.port });
    for (let i = 0; i < 100; i += 1) {
      expect(await enqueueWebhooks(prisma, "entry.published", { id: `lead-${i}` })).toBe(1);
    }
    expect(await prisma.webhookDelivery.count()).toBe(100);

    const t0 = new Date(Date.now() + 60_000);
    for (let minute = 0; minute <= 10; minute += 1) {
      const now = new Date(t0.getTime() + minute * 60_000);
      // Батч дрейна — 50 строк (WEBHOOK_DRAIN_BATCH_DEFAULT, webhook-outbox.ts:48),
      // поэтому вычерпываем до нуля.
      for (;;) {
        const result = await drainWebhookDeliveries(prisma, { now });
        if (result.claimed === 0) break;
      }
    }

    expect(hits).toHaveLength(0);
    const during = await prisma.webhookDelivery.findMany();
    expect(during).toHaveLength(100);
    expect(during.filter((row) => row.status === "FAILED")).toHaveLength(0);
    expect(during.every((row) => row.status === "PENDING")).toBe(true);
    expect(during.every((row) => row.attempts === 4)).toBe(true);
    expect(during[0]).toMatchObject({ error: "HTTP 503", responseStatus: 503 });
    expect(
      (await prisma.webhookEndpoint.findUnique({ where: { id: endpoint.id } }))?.lastStatus,
    ).toBe("503");

    // CRM поднялась, но доставка придёт на следующем созревшим шаге бэкоффа
    // (t0 + 900 с), а не мгновенно: это и есть измеренная цена простоя (журнал D8).
    up = true;
    for (;;) {
      const result = await drainWebhookDeliveries(prisma, { now: new Date(t0.getTime() + 900_000) });
      if (result.claimed === 0) break;
    }

    const after = await prisma.webhookDelivery.findMany();
    expect(after.filter((row) => row.status === "DELIVERED")).toHaveLength(100);
    expect(await prisma.webhookDelivery.count()).toBe(100);
    expect(hits).toHaveLength(100);
    // Ровно один раз на заявку: множество id = 100 значит «нет ни потери, ни дубля».
    const ids = hits.map((hit) => String(JSON.parse(hit.body).data.id));
    expect(new Set(ids).size).toBe(100);
    // Бюджет времени здесь задан явно, потому что 400 доставок (100 заявок × 4
    // попытки, а drain идёт последовательно по строкам — for..of в
    // drainWebhookDeliveries, webhook-outbox.ts:198)
    // измерены так: 1.3 с в одиночном прогоне, 3.9 с в полном `npm test` и 6.7 с
    // в том же прогоне внутри Г1 (`.gate1.log`) — то есть дефолтные 5000 мс
    // пересекаются из-за нагрузки остальных файлов, а не из-за регрессии в коде:
    // все ассерты ниже проходят и в красном прогоне (`.evidence/v15-vitest-full.log`).
    // 30 с — потолок для «донгде-зависло», а не для «медленно, но верно».
  }, 30000);
});
