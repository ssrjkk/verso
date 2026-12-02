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

beforeEach(() => {
  vi.clearAllMocks();
  limiter.checkRateLimit.mockReturnValue({ ok: true });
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
    limiter.checkRateLimit.mockReturnValue({ ok: false, retryAfterMs: 30_000 });
    const res = await POST(postReq(GOOD), params);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
    expect(db.form.findFirst).not.toHaveBeenCalled();
    // Ключ — адрес, без строки из URL (AUDIT.md, D20).
    expect(limiter.checkRateLimit.mock.calls[0][0]).toBe("form:unknown");
  });

  it("ведро зависит от адреса, а не от написания пути", async () => {
    const keys: string[] = [];
    limiter.checkRateLimit.mockImplementation((key: string) => {
      keys.push(key);
      return { ok: true };
    });
    await POST(postReq(GOOD), params);
    await POST(postReq(GOOD), { params: Promise.resolve({ id: "frm_1" }) });
    await POST(postReq(GOOD, { "x-forwarded-for": "203.0.113.9" }), params);
    expect(keys).toEqual(["form:unknown", "form:unknown", "form:203.0.113.9"]);
  });

  it("тело больше 64 КБ → 413", async () => {
    const big = JSON.stringify({ fields: { name: "x".repeat(70 * 1024), email: "a@b.dev" } });
    const res = await POST(postReq(big), params);
    expect(res.status).toBe(413);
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
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await POST(postReq(GOOD), params);
    expect(res.status).toBe(500);
    expect(outbox.kickWebhookDrain).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
