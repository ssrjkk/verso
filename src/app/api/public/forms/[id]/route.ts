import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/client-ip";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import {
  checkCollectionSchema,
  formatFieldErrors,
  validateEntryFieldValues,
  type CollectionField,
} from "@/lib/collection-schema";
import { enqueueWebhooks, kickWebhookDrain } from "@/lib/webhook-outbox";
import { logError, serializeError } from "@/lib/log";

/**
 * Публичный intake заявок.
 *
 * Единственный маршрут в verso, принимающий запросы без аутентификации,
 * поэтому вся защита локальна: лимит по IP, потолок тела, honeypot, серверная
 * валидация по схеме формы. `proxy` к `/api` не применяется (matcher в
 * `src/proxy.ts` исключает `api`), так что «не авторизовано» здесь означает
 * «никто не проверяет до этого файла».
 */

// 64 КБ — потолок тела: типичная заявка занимает 1–2 КБ, больше — либо мусор,
// либо попытка забить БД.
const MAX_BODY_BYTES = 64 * 1024;
// Жёсткий потолок числа полей в присланном объекте: схема разрешает 50,
// остальное отсекается до валидации, чтобы не платить за разбор мегаобъекта.
const MAX_SUBMITTED_KEYS = 80;
// 20 обращений в минуту с адреса. Ключ — только адрес, как в `upload:ip:…` и
// `v1:…`: строка из URL в ключе даёт одному адресу отдельный бюджет на каждое
// написание пути (slug против id) и бесконечный бюджет на перебор несуществующих
// форм, а форма в адресе всё равно не ограничивает того, кто её знает.
const ADDRESS_CAPACITY = 20;
const ADDRESS_WINDOW_MS = 60_000;
// Второе ведро — общий потолок на весь intake. Оно не зависит от заголовков,
// поэтому подмена `X-Forwarded-For` (при TRUSTED_PROXY_HOPS=1 перед приложением
// нет прокси, и последний элемент цепочки пишет сам клиент) не покупает
// бесконечный бюджет: флуд упирается сюда раньше, чем в БД.
const GLOBAL_KEY = "form:global";
const GLOBAL_CAPACITY_DEFAULT = 120;

export function intakeGlobalCapacity(
  raw: string | undefined = process.env.FORM_INTAKE_GLOBAL_PER_MIN,
): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : GLOBAL_CAPACITY_DEFAULT;
}

const IntakeBody = z.object({
  fields: z.record(z.string(), z.unknown()).default({}),
});

function fail(status: number, body: Record<string, unknown>, retryAfterMs?: number) {
  return NextResponse.json(body, {
    status,
    headers: retryAfterMs ? rateLimitHeaders(retryAfterMs) : undefined,
  });
}

function ok() {
  // Ответ одинаков для принятой заявки и для honeypot: бот не должен по коду
  // или телу понимать, что его распознали.
  return NextResponse.json({ ok: true }, { status: 200, headers: { "cache-control": "no-store" } });
}

/** Размер тела проверяется дважды: по заявленному заголовку и по факту. */
function declaredTooLarge(req: NextRequest): boolean {
  const raw = req.headers.get("content-length");
  if (!raw) return false;
  const declared = Number(raw);
  return Number.isFinite(declared) && declared > MAX_BODY_BYTES;
}

async function readBody(req: NextRequest): Promise<string | null> {
  if (declaredTooLarge(req)) return null;
  const stream = req.body;
  if (!stream) {
    const text = await req.text().catch(() => null);
    if (text === null) return null;
    return Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES ? null : text;
  }

  // Чтение по чанкам, а не `req.text()`: при chunked-передаче без content-length
  // весь поток оказался бы в памяти до проверки размера. Считаем байты, а не
  // символы, и обрываем поток на первом же чанке, превысившем потолок.
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  } finally {
    reader.releaseLock();
  }
  return Buffer.from(Buffer.concat(chunks, size)).toString("utf8");
}

/**
 * Оставляет в значениях только ключи из схемы формы.
 *
 * `validateEntryFieldValues` намеренно сохраняет неизвестные ключи (для CMS
 * это фича: схема может отстать от данных). Публичному intake неизвестные
 * ключи не нужны: они попадают в payload вебхука и в Telegram, а их набор
 * контролирует клиент. Побочный эффект — в `data` не может оказаться
 * вложенного JSON произвольной глубины: типы схемы скалярные.
 */
function projectToSchema(
  schema: CollectionField[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = new Set(schema.map((field) => field.key));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (allowed.has(key)) out[key] = value;
  }
  return out;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const ip = getClientIp(req.headers);

  // Общий потолок раньше адресного: он не зависит от заголовков, поэтому
  // проверяется первым и держит флуд с подставных адресов.
  const global = checkRateLimit(GLOBAL_KEY, {
    capacity: intakeGlobalCapacity(),
    windowMs: ADDRESS_WINDOW_MS,
  });
  if (!global.ok) {
    return fail(429, { error: "Too many requests" }, global.retryAfterMs);
  }

  const verdict = checkRateLimit(`form:${ip}`, {
    capacity: ADDRESS_CAPACITY,
    windowMs: ADDRESS_WINDOW_MS,
  });
  if (!verdict.ok) {
    return fail(429, { error: "Too many requests" }, verdict.retryAfterMs);
  }

  const raw = await readBody(req);
  if (raw === null) return fail(413, { error: "Request body too large" });

  // Форма ищется и по cuid, и по slug: в публичном адресе человек читает slug,
  // а интеграции уже умеют передавать id.
  const form = await prisma.form.findFirst({
    where: { OR: [{ id }, { slug: id }] },
    select: {
      id: true,
      slug: true,
      name: true,
      fieldsJson: true,
      honeypotField: true,
      isActive: true,
    },
  });
  if (!form || !form.isActive) return fail(404, { error: "Form not found" });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return fail(400, { error: "Invalid JSON" });
  }
  if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
    return fail(400, { error: "Body must be a JSON object" });
  }
  const bodyObject = parsedJson as Record<string, unknown>;
  if (Object.keys(bodyObject).length > MAX_SUBMITTED_KEYS) {
    return fail(400, { error: "Too many keys in body" });
  }

  // Ловушка проверяется до записи и до валидации: бот с пустыми обязательными
  // полями должен уйти тем же 200, что и живая заявка, а не 400.
  const trap = bodyObject[form.honeypotField];
  const trapInFields =
    bodyObject.fields && typeof bodyObject.fields === "object"
      ? (bodyObject.fields as Record<string, unknown>)[form.honeypotField]
      : undefined;
  const trapFilled = [trap, trapInFields].some(
    (value) => typeof value === "string" && value.trim() !== "",
  );
  if (trapFilled) return ok();

  const parsed = IntakeBody.safeParse(bodyObject);
  if (!parsed.success) {
    return fail(400, { error: parsed.error.issues[0]?.message ?? "Invalid body" });
  }

  // Схема проверяется строго: tolerant-парсер вернул бы [], и валидация
  // молча проглотила бы заявку без полей. Битая схема — ошибка настройки,
  // о ней надо сказать, а не сделать вид, что форма приняла данные.
  const checkedSchema = checkCollectionSchema(form.fieldsJson);
  if (!checkedSchema.ok) {
    logError("[api/public/forms] битая схема формы", {
      formSlug: form.slug,
      err: checkedSchema.message,
    });
    return fail(500, { error: "Form is misconfigured" });
  }
  const schema = checkedSchema.fields;
  const checked = validateEntryFieldValues(schema, JSON.stringify(parsed.data.fields));
  if (!checked.ok) {
    return fail(400, {
      error: "Invalid fields",
      message: formatFieldErrors(checked.errors),
      details: checked.errors,
    });
  }

  let fields: Record<string, unknown>;
  try {
    fields = projectToSchema(schema, JSON.parse(checked.json) as Record<string, unknown>);
  } catch {
    // Checked.json только что сериализован из объекта, но глубина клиента
    // может упереться в стек V8 раньше — это входные данные, а не наш баг.
    return fail(400, { error: "Invalid fields" });
  }

  const dataJson = JSON.stringify(fields);
  const userAgent = req.headers.get("user-agent")?.slice(0, 254) ?? null;

  try {
    // Инвариант как у записей CMS: заявка и событие вебхука фиксируются
    // одной транзакцией, сеть — вне неё.
    await prisma.$transaction(async (tx) => {
      const created = await tx.submission.create({
        data: { formId: form.id, dataJson, submitterIp: ip, userAgent },
      });
      await enqueueWebhooks(tx, "form.submitted", {
        ts: Date.now(),
        submissionId: created.id,
        formId: form.id,
        formSlug: form.slug,
        formName: form.name,
        fields: JSON.parse(dataJson) as Record<string, unknown>,
      });
      return created;
    });

    // 60-секундный тик (`src/instrumentation.ts:65`) не даёт гарантии «меньше
    // пяти секунд» — только этот вызов после коммита.
    kickWebhookDrain(prisma);

    // Тот же ответ, что и для honeypot: публичный эндпоинт не подтверждает
    // клиенту ни факт создания, ни идентификатор. Дальше у заявки один путь:
    // строка в `Submission` + вебхук. Экрана списка заявок в verso нет (в объём
    // ТЗ он не входил, §9), поэтому «увидеть» её можно только в БД или в CRM.
    return ok();
  } catch (e) {
    logError("[api/public/forms] submission failed", { err: serializeError(e) });
    return fail(500, { error: "Failed to accept submission" });
  }
}
