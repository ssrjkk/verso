import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => ({
  form: { findFirst: vi.fn() },
  submission: { create: vi.fn() },
  $transaction: vi.fn(),
}));

const limiter = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  rateLimitHeaders: vi.fn(() => ({ "retry-after": "30" })),
}));

const outbox = vi.hoisted(() => ({
  enqueueWebhooks: vi.fn(),
  kickWebhookDrain: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/rate-limit", () => limiter);
vi.mock("@/lib/webhook-outbox", () => outbox);

import { POST } from "@/app/api/public/forms/[id]/route";

const FIELDS = JSON.stringify([
  { key: "name", label: "Имя", type: "text", required: true },
  { key: "email", label: "Email", type: "email", required: true },
  { key: "budget", label: "Бюджет", type: "number" },
]);

function formRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "frm_1",
    slug: "zayavka",
    name: "Заявка",
    fieldsJson: FIELDS,
    honeypotField: "website",
    isActive: true,
    ...overrides,
  };
}

function postReq(body: string, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/public/forms/zayavka", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

const params = { params: Promise.resolve({ id: "zayavka" }) };

const GOOD = JSON.stringify({ fields: { name: "Аня", email: "anya@t.dev" } });

// Контракт строки ключа, а не импорт из route: иначе тест молча подстрахуется
// под любое новое имя ведра.
const GLOBAL_KEY = "form:global";
let keys: string[] = [];
const addressKeys = () => keys.filter((k) => k !== GLOBAL_KEY);

beforeEach(() => {
  vi.clearAllMocks();
  keys = [];
  limiter.checkRateLimit.mockImplementation((key: string) => {
    keys.push(key);
    return { ok: true };
  });
  db.form.findFirst.mockResolvedValue(formRow());
  db.submission.create.mockResolvedValue({ id: "sub_1" });
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({ submission: db.submission }),
  );
  outbox.enqueueWebhooks.mockResolvedValue(1);
});

describe("POST /api/public/forms/[id]", () => {
  it("нет формы → 404 и ничего не записано", async () => {
    db.form.findFirst.mockResolvedValue(null);
    const res = await POST(postReq(GOOD), params);
    expect(res.status).toBe(404);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("выключенная форма → 404", async () => {
    db.form.findFirst.mockResolvedValue(formRow({ isActive: false }));
    const res = await POST(postReq(GOOD), params);
    expect(res.status).toBe(404);
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it("форма ищется и по slug, и по id", async () => {
    await POST(postReq(GOOD), { params: Promise.resolve({ id: "frm_1" }) });
    const where = db.form.findFirst.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ id: "frm_1" }, { slug: "frm_1" }]);
  });

  it("превышение лимита → 429 до обращения к БД", async () => {
    limiter.checkRateLimit.mockImplementation((key: string) => {
      keys.push(key);
      return key === GLOBAL_KEY ? { ok: true } : { ok: false, retryAfterMs: 30_000 };
    });
    const res = await POST(postReq(GOOD), params);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
    expect(db.form.findFirst).not.toHaveBeenCalled();
    // Ключ адресного ведра — только адрес, без строки из URL (AUDIT.md, D20).
    expect(addressKeys()).toEqual(["form:unknown"]);
  });

  it("ведро зависит от адреса, а не от написания пути", async () => {
    limiter.checkRateLimit.mockImplementation((key: string) => {
      keys.push(key);
      return { ok: true };
    });
    await POST(postReq(GOOD), params);
    await POST(postReq(GOOD), { params: Promise.resolve({ id: "frm_1" }) });
    await POST(postReq(GOOD, { "x-forwarded-for": "203.0.113.9" }), params);
    expect(addressKeys()).toEqual(["form:unknown", "form:unknown", "form:203.0.113.9"]);
  });

  // TRUSTED_PROXY_HOPS=1 — контракт рекомендуемой топологии (Caddy/Nginx → app).
  // Без прокси перед приложением последний элемент XFF присылает сам клиент,
  // то есть ведро `form:<ip>` становится бесконечным. Второй потолок не зависит
  // от заголовков вообще, поэтому флуд с подставных адресов всё равно упирается
  // в общий budget и в 429.
  it("общее ведро не зависит от адреса", async () => {
    limiter.checkRateLimit.mockImplementation((key: string) => {
      keys.push(key);
      return { ok: true };
    });
    await POST(postReq(GOOD, { "x-forwarded-for": "1.1.1.1" }), params);
    await POST(postReq(GOOD, { "x-forwarded-for": "2.2.2.2" }), params);
    expect(keys.filter((k) => k === GLOBAL_KEY)).toHaveLength(2);
    expect(keys).toEqual([GLOBAL_KEY, "form:1.1.1.1", GLOBAL_KEY, "form:2.2.2.2"]);
  });

  it("общий потолок → 429 до чтения тела и до поиска формы", async () => {
    limiter.checkRateLimit.mockImplementation((key: string) =>
      key === GLOBAL_KEY ? { ok: false, retryAfterMs: 5_000 } : { ok: true },
    );
    const res = await POST(postReq(GOOD), params);
    expect(res.status).toBe(429);
    expect(db.form.findFirst).not.toHaveBeenCalled();
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  // `content-length` клиент не обязан присылать: при chunked-передаче старый
  // код вызывал req.text() и собирал всё тело в память до проверки размера.
  it("кап держит поток без content-length: лишние байты не читаются", async () => {
    let read = 0;
    const CHUNK = 8 * 1024;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (read >= 512 * 1024) {
          controller.close();
          return;
        }
        read += CHUNK;
        controller.enqueue(new Uint8Array(CHUNK).fill(0x78));
      },
    });
    const text = vi.fn(async () => {
      throw new Error("тело буферизуется целиком через text()");
    });
    const req = {
      headers: new Headers({ "content-type": "application/json" }),
      body: stream,
      text,
    } as unknown as NextRequest;
    const res = await POST(req, params);
    expect(res.status).toBe(413);
    expect(read, "поток остановлен на потолке, а не прочитан целиком").toBeLessThan(128 * 1024);
    expect(text).not.toHaveBeenCalled();
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it("тело больше 64 КБ → 413", async () => {
    const big = JSON.stringify({ fields: { name: "x".repeat(70 * 1024), email: "a@b.dev" } });
    const res = await POST(postReq(big), params);
    expect(res.status).toBe(413);
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it("без потока тела читает text() и держит тот же кап", async () => {
    const text = vi.fn(async () => GOOD);
    const noStream = {
      headers: new Headers({ "content-type": "application/json" }),
      body: null,
      text,
    } as unknown as NextRequest;

    expect((await POST(noStream, params)).status).toBe(200);
    expect(text).toHaveBeenCalledTimes(1);

    const oversized = vi.fn(async () => "x".repeat(70 * 1024));
    const big = {
      headers: new Headers({ "content-type": "application/json" }),
      body: null,
      text: oversized,
    } as unknown as NextRequest;
    expect((await POST(big, params)).status).toBe(413);
  });

  it("обрыв потока чтения → 413, а не необработанная ошибка", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(4));
        throw new Error("socket reset");
      },
    });
    const req = {
      headers: new Headers({ "content-type": "application/json" }),
      body: stream,
    } as unknown as NextRequest;

    expect((await POST(req, params)).status).toBe(413);
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it("fields не объект → 400 от zod до записи", async () => {
    const res = await POST(postReq(JSON.stringify({ fields: "nope" })), params);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBeTruthy();
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it("413 по заявленному content-length, не читая тело", async () => {
    const res = await POST(
      postReq(GOOD, { "content-length": String(200 * 1024) }),
      params,
    );
    expect(res.status).toBe(413);
  });

  it("honeypot в корне → 200 без записи и без события", async () => {
    const res = await POST(
      postReq(JSON.stringify({ fields: { name: "бот", email: "b@t.dev" }, website: "http://spam" })),
      params,
    );
    expect(res.status).toBe(200);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(outbox.enqueueWebhooks).not.toHaveBeenCalled();
  });

  it("honeypot внутри fields → тот же ответ, записи нет", async () => {
    const honeypoted = await POST(
      postReq(JSON.stringify({ fields: { name: "бот", email: "b@t.dev", website: "spam" } })),
      params,
    );
    const clean = await POST(postReq(GOOD), params);
    expect(await honeypoted.text()).toBe(await clean.text());
    expect(db.submission.create).toHaveBeenCalledTimes(1);
  });

  it("битый JSON → 400", async () => {
    const res = await POST(postReq("{not json"), params);
    expect(res.status).toBe(400);
  });

  it("массив вместо объекта → 400", async () => {
    const res = await POST(postReq("[]"), params);
    expect(res.status).toBe(400);
  });

  it("слишком много ключей в теле → 400", async () => {
    const body: Record<string, unknown> = { fields: {} };
    for (let i = 0; i < 90; i += 1) body[`k${i}`] = i;
    const res = await POST(postReq(JSON.stringify(body)), params);
    expect(res.status).toBe(400);
    expect(db.form.findFirst).toHaveBeenCalled();
  });

  it("обязательное поле пусто → 400 с деталями по ключам", async () => {
    const res = await POST(postReq(JSON.stringify({ fields: { name: "   " } })), params);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Invalid fields");
    expect(Object.keys(body.details)).toEqual(["name", "email"]);
  });

  it("битая схема формы → 500, а не тихая потеря полей", async () => {
    db.form.findFirst.mockResolvedValue(formRow({ fieldsJson: '[{"key":"9bad","label":"x","type":"text"}]' }));
    const res = await POST(postReq(GOOD), params);
    expect(res.status).toBe(500);
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it("успех: заявка и событие в одной транзакции, дрейн поднят после коммита", async () => {
    const res = await POST(
      postReq(JSON.stringify({ fields: { name: "Аня", email: "anya@t.dev", budget: "120" } }), {
        "user-agent": "Mozilla/5.0",
      }),
      params,
    );
    expect(res.status).toBe(200);
    expect(db.$transaction).toHaveBeenCalledTimes(1);

    const [txArg, event, payload] = outbox.enqueueWebhooks.mock.calls[0];
    expect(txArg).toHaveProperty("submission");
    expect(event).toBe("form.submitted");
    expect(payload.submissionId).toBe("sub_1");
    expect(payload.formId).toBe("frm_1");
    expect(payload.formSlug).toBe("zayavka");
    expect(payload.formName).toBe("Заявка");
    expect(typeof payload.ts).toBe("number");
    expect(payload.fields).toEqual({ name: "Аня", email: "anya@t.dev", budget: 120 });

    expect(db.submission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        formId: "frm_1",
        dataJson: JSON.stringify({ name: "Аня", email: "anya@t.dev", budget: 120 }),
        userAgent: "Mozilla/5.0",
      }),
    });
    expect(outbox.kickWebhookDrain).toHaveBeenCalledTimes(1);
  });

  it("неизвестные ключи не попадают ни в БД, ни в payload", async () => {
    await POST(
      postReq(
        JSON.stringify({ fields: { name: "Аня", email: "a@b.dev", isAdmin: true, nested: { a: 1 } } }),
      ),
      params,
    );
    const stored = db.submission.create.mock.calls[0][0].data.dataJson;
    expect(JSON.parse(stored)).toEqual({ name: "Аня", email: "a@b.dev" });
    const [, , payload] = outbox.enqueueWebhooks.mock.calls[0];
    expect(payload.fields).not.toHaveProperty("isAdmin");
    expect(payload.fields).not.toHaveProperty("nested");
  });

  it("Ошибка транзакции → 500 и дрейн не поднят", async () => {
    db.$transaction.mockRejectedValue(new Error("disk full"));
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const res = await POST(postReq(GOOD), params);
      expect(res.status).toBe(500);
      expect(outbox.kickWebhookDrain).not.toHaveBeenCalled();
      const line = String(spy.mock.calls[0]?.[0] ?? "");
      expect(JSON.parse(line)).toMatchObject({
        level: "error",
        msg: "[api/public/forms] submission failed",
        err: { name: "Error", message: "disk full" },
      });
    } finally {
      spy.mockRestore();
    }
  });
});
