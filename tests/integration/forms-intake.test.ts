import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { createHmac } from "node:crypto";
import BetterSqlite3 from "better-sqlite3";
import { NextRequest } from "next/server";
import { vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-client";
import { drainWebhookDeliveries } from "@/lib/webhook-outbox";

/**
 * Немедленный дрейн подменяем на счётчик: сам механизм (claim, lease, backoff)
 * покрыт tests/integration/webhook-outbox.test.ts, здесь же важно, что kick
 * вызван после коммита, а доставку мы исполняем явно и детерминированно.
 */
const kickSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/webhook-outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webhook-outbox")>();
  return { ...actual, kickWebhookDrain: kickSpy };
});

/**
 * Гейт формы intake на настоящей SQLite: миграция разворачивается на чистой
 * БД и на копии существующей, каскад работает на уровне движка, а заявка
 * проходит весь путь до подписанного вебхука.
 */

const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const PRE_FORMS_MIGRATIONS = [
  "20261114000000_baseline",
  "20261114000100_indexes",
  "20261114000200_webhook_outbox",
];

let dir = "";
let prisma: PrismaClient;
const servers: Server[] = [];
let hits: { body: string; event: string; sign: string }[] = [];
let savedAllowPrivate: string | undefined;
let seq = 0;

function uid(prefix: string) {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}`;
}

async function sink(): Promise<number> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on("end", () => {
      hits.push({
        body: raw,
        event: String(req.headers["x-verso-event"] ?? ""),
        sign: String(req.headers["x-verso-sign"] ?? ""),
      });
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

const FIELDS = JSON.stringify([
  { key: "name", label: "Имя", type: "text", required: true },
  { key: "email", label: "Email", type: "email", required: true },
]);

async function createForm(overrides: Record<string, unknown> = {}) {
  return prisma.form.create({
    data: {
      id: uid("frm"),
      slug: uid("slug"),
      name: "Заявка",
      fieldsJson: FIELDS,
      ...overrides,
    },
  });
}

// Адрес по умолчанию уникален на каждый вызов: ведро лимитера живёт в модуле,
// и без этого разные тесты отъедали бы бюджет друг у друга.
let ipSeq = 0;
function nextIp() {
  ipSeq += 1;
  return `203.0.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
}

function postTo(formId: string, body: unknown, ip = nextIp()) {
  const { POST } = routeModule;
  return POST(
    new NextRequest(`http://localhost/api/public/forms/${formId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: formId }) },
  );
}

let routeModule: typeof import("@/app/api/public/forms/[id]/route");

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "verso-forms-"));
  const dbFile = path.join(dir, "test.db").replace(/\\/g, "/");
  // Prisma on Windows needs an existing SQLite file in the fresh test directory.
  fs.closeSync(fs.openSync(path.join(dir, "test.db"), "a"));
  execSync("npx prisma migrate deploy", {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: `file:${dbFile}` },
    stdio: "pipe",
  });
  process.env.DATABASE_URL = `file:${dbFile}`;
  savedAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE;
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
  // Модуль роута импортируется после установки DATABASE_URL: его синглтон
  // `prisma` должен смотреть в эту же временную БД.
  routeModule = await import("@/app/api/public/forms/[id]/route");
  ({ prisma } = await import("@/lib/prisma"));
  await prisma.$connect();
}, 180000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  for (const server of servers) {
    server.closeAllConnections?.();
    server.close();
  }
  if (savedAllowPrivate === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
  else process.env.WEBHOOK_ALLOW_PRIVATE = savedAllowPrivate;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("миграция forms_intake", () => {
  it("чистая БД: таблицы и индексы созданы миграцией", async () => {
    const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" IN ('Form','Submission')`,
    );
    expect(new Set(tables.map((t) => t.name))).toEqual(new Set(["Form", "Submission"]));

    const indexes = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT "name" FROM "sqlite_master" WHERE "type" = 'index' AND "name" IN ('Form_slug_key','Form_isActive_idx','Submission_formId_createdAt_idx')`,
    );
    expect(new Set(indexes.map((i) => i.name))).toEqual(
      new Set(["Form_slug_key", "Form_isActive_idx", "Submission_formId_createdAt_idx"]),
    );
  });

  it(
    "копия существующей БД: данные живы, новые таблицы добавлены",
    async () => {
      const legacyFile = path.join(dir, "legacy.db").replace(/\\/g, "/");
      const legacy = new BetterSqlite3(legacyFile);
      // Снимок схемы таким, каким он был до forms_intake: три старые миграции
      // подряд, ровно как их применил бы продакшн.
      for (const name of PRE_FORMS_MIGRATIONS) {
        legacy.exec(
          fs.readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"),
        );
      }
      legacy.close();

      const env = { ...process.env, DATABASE_URL: `file:${legacyFile}` };
      for (const name of PRE_FORMS_MIGRATIONS) {
        execSync(`npx prisma migrate resolve --applied ${name}`, {
          cwd: process.cwd(),
          env,
          stdio: "pipe",
        });
      }

      const legacyPrisma = createPrismaClient(`file:${legacyFile}`);
      await legacyPrisma.$connect();
      await legacyPrisma.user.create({
        data: { id: "legacy-user", name: "Старый", email: "legacy@t.dev" },
      });
      await legacyPrisma.collection.create({
        data: { id: "legacy-col", name: "Записи", slug: "legacy" },
      });
      await legacyPrisma.entry.create({
        data: {
          id: "legacy-entry",
          collectionId: "legacy-col",
          title: "Старая запись",
          slug: "old",
          authorId: "legacy-user",
        },
      });

      // Схема-engine открывает своё соединение: активный клиент держал бы
      // WRITE-замок SQLite, и deploy упал бы с «database is locked».
      await legacyPrisma.$disconnect();

      const out = execSync("npx prisma migrate deploy", {
        cwd: process.cwd(),
        env,
        stdio: "pipe",
      }).toString();
      expect(out).toContain("20261130000000_forms_intake");

      const upgraded = createPrismaClient(`file:${legacyFile}`);
      try {
        expect(
          await upgraded.entry.findUnique({ where: { id: "legacy-entry" } }),
        ).not.toBeNull();
        const tables = await upgraded.$queryRawUnsafe<Array<{ name: string }>>(
          `SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" IN ('Form','Submission')`,
        );
        expect(tables.length).toBe(2);
        expect(await upgraded.form.count()).toBe(0);
        expect(await upgraded.submission.count()).toBe(0);
      } finally {
        await upgraded.$disconnect().catch(() => undefined);
        fs.rmSync(legacyFile, { force: true });
      }
    },
    // Пять вызовов prisma CLI (три resolve + deploy) на реальной SQLite.
    180000,
  );

  it("каскад Form → Submission работает на уровне SQLite", async () => {
    const form = await createForm();
    await prisma.submission.create({
      data: { formId: form.id, dataJson: "{}" },
    });
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(1);
    await prisma.form.delete({ where: { id: form.id } });
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(0);
  });

  it("slug уникален", async () => {
    const form = await createForm();
    await expect(createForm({ slug: form.slug })).rejects.toMatchObject({ code: "P2002" });
  });
});

describe("intake → outbox на реальной БД", () => {
  it("заявка создаёт строку, событие и доставку с подписью", async () => {
    hits = [];
    const port = await sink();
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        id: uid("ep"),
        name: uid("crm"),
        url: `http://127.0.0.1:${port}/hook`,
        secret: "s3cr3t",
        events: "form.submitted",
      },
    });
    // Подписчик только на entry.* не должен получить ничего нового.
    const entryOnlyPort = await sink();
    await prisma.webhookEndpoint.create({
      data: {
        id: uid("ep"),
        name: uid("legacy"),
        url: `http://127.0.0.1:${entryOnlyPort}/hook`,
        secret: "other",
        events: "entry.published,entry.updated",
      },
    });

    const form = await createForm();
    const res = await postTo(form.slug, {
      fields: { name: "Аня", email: "anya@t.dev", noise: "удалить" },
    });
    expect(res.status).toBe(200);

    const submission = await prisma.submission.findFirst({ where: { formId: form.id } });
    expect(submission).not.toBeNull();
    expect(JSON.parse(submission!.dataJson)).toEqual({ name: "Аня", email: "anya@t.dev" });

    const queued = await prisma.webhookDelivery.findMany({
      where: { event: "form.submitted" },
    });
    expect(queued).toHaveLength(1);
    expect(queued[0].endpointId).toBe(endpoint.id);
    expect(queued[0].status).toBe("PENDING");

    const drained = await drainWebhookDeliveries(prisma, { now: new Date() });
    expect(drained.delivered).toBe(1);
    expect(hits).toHaveLength(1);

    const payload = JSON.parse(hits[0].body) as {
      event: string;
      data: Record<string, unknown>;
      sentAt: number;
    };
    // В подписанном конверте sentAt относится к попытке доставки;
    // исходные ts и submissionId остаются внутри неизменного data.
    expect(Object.keys(payload).sort()).toEqual(["data", "event", "sentAt"]);
    expect(typeof payload.sentAt).toBe("number");
    expect(payload.event).toBe("form.submitted");
    expect(payload.data.submissionId).toBe(submission!.id);
    expect(payload.data.formSlug).toBe(form.slug);
    expect(typeof payload.data.ts).toBe("number");
    expect(payload.data.fields).toEqual({ name: "Аня", email: "anya@t.dev" });
    expect(hits[0].event).toBe("form.submitted");
    expect(hits[0].sign).toBe(
      `sha256=${createHmac("sha256", "s3cr3t").update(hits[0].body).digest("hex")}`,
    );
    expect(kickSpy).toHaveBeenCalledTimes(1);
  });

  it("honeypot не оставляет ни заявки, ни события", async () => {
    await prisma.webhookDelivery.deleteMany();
    const form = await createForm();
    const res = await postTo(form.slug, {
      fields: { name: "бот", email: "b@t.dev", website: "http://spam.example" },
    });
    expect(res.status).toBe(200);
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(0);
    expect(await prisma.webhookDelivery.count()).toBe(0);
  });

  it("обязательные поля проверяются на сервере", async () => {
    const form = await createForm();
    const res = await postTo(form.slug, { fields: { name: "" } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { details: Record<string, string> };
    expect(Object.keys(body.details).sort()).toEqual(["email", "name"]);
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(0);
  });

  it("неактивная форма отбивает запрос, не трогая таблицы", async () => {
    const form = await createForm({ isActive: false });
    const res = await postTo(form.id, { fields: { name: "Аня", email: "a@b.dev" } });
    expect(res.status).toBe(404);
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(0);
  });

  /**
   * §6.3 «SQL-injection proof» на живой SQLite. Парный тест на стороне приёма —
   * corvid/tests/server/verso-webhook.test.ts («SQL-инъекция в полях не трогает
   * схему»). Здесь инъекция приходит тем путём, которым реально могла бы попасть
   * в запрос: значение поля заявки, то есть строка из публичного тела.
   *
   * Проверка двусторонняя, иначе она была бы бутафорской: «значение сохранилось
   * как есть» само по себе не доказывает, что запрос был параметризован, а
   * «таблицы целы» само по себе не доказывает, что данные не исказились.
   */
  it("SQL-инъекция в полях остаётся данными: строка цела, схема цела, запись дальше идёт", async () => {
    await prisma.webhookDelivery.deleteMany();
    // Инъекция проверяется в свободных текстовых полях: `email` её не пропускает
    // (см. первый запрос ниже), и подстановка утонула бы в 400 ещё до БД —
    // тест перестал бы доказывать то, что заявляет.
    const form = await createForm({
      fieldsJson: JSON.stringify([
        { key: "name", label: "Имя", type: "text", required: true },
        { key: "email", label: "Email", type: "email", required: true },
        { key: "comment", label: "Комментарий", type: "textarea" },
      ]),
    });
    const hostile = {
      name: "'; DROP TABLE Submission; --",
      comment: "x'); DELETE FROM Form WHERE ('1'='1",
    };

    const viaEmail = await postTo(form.slug, {
      fields: { name: "ok", email: "a@b.dev'); DROP TABLE Submission; --" },
    });
    expect(viaEmail.status).toBe(400);
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(0);

    const res = await postTo(form.slug, { fields: { ...hostile, email: "a@b.dev" } });
    expect(res.status).toBe(200);

    const row = await prisma.submission.findFirst({ where: { formId: form.id } });
    expect(row).not.toBeNull();
    expect(JSON.parse(row!.dataJson)).toEqual({ ...hostile, email: "a@b.dev" });

    const raw = new BetterSqlite3(path.join(dir, "test.db"), { readonly: true });
    const rows = raw
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('Form','Submission')")
      .all() as Array<{ name: string }>;
    raw.close();
    expect(rows.map((item) => item.name).sort()).toEqual(["Form", "Submission"]);

    // Таблица не только существует — в неё можно писать и после «атаки».
    const second = await postTo(form.slug, { fields: { name: "Норма", email: "c@d.dev" } });
    expect(second.status).toBe(200);
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(2);
  });
});

/**
 * §3.2 требует лимит «по IP», и оба существующих неаутентифицированных роута
 * verso ключуют ведро именно адресом (`upload:ip:…`, `v1:…`). Пока в ключ
 * попадает строка из URL, адрес получает несколько независимых бюджетов для
 * одной формы: замер на живом сервере дал 40 принятых заявок вместо 20 при
 * чередовании slug/id, а перебор выдуманных адресов форм не тратил бюджет
 * вообще (30 × 404).
 */
describe("лимит по адресу не зависит от написания пути (§3.2)", () => {
  it("slug и id одной формы тратят один бюджет адреса", async () => {
    const form = await createForm();
    const ip = "203.0.120.10";
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await postTo(i % 2 ? form.slug : form.id, {
        fields: { name: "Аня", email: "anya@t.dev" },
      }, ip);
      codes.push(res.status);
    }
    expect(codes.filter((c) => c === 200)).toHaveLength(20);
    expect(codes[20]).toBe(429);
    expect(await prisma.submission.count({ where: { formId: form.id } })).toBe(20);
  });

  it("пробивание несуществующих форм исчерпывает бюджет адреса", async () => {
    const ip = "203.0.120.11";
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await postTo(`нет-такой-формы-${i}`, {
        fields: { name: "Аня", email: "anya@t.dev" },
      }, ip);
      codes.push(res.status);
    }
    expect(codes.slice(0, 20)).toEqual(new Array(20).fill(404));
    expect(codes[20]).toBe(429);
  });
});
