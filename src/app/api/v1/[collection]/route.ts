import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createHash } from "node:crypto";
import { slugify } from "@/lib/slug";
import { buildEntrySnapshot } from "@/lib/entry-snapshot";
import { ENTRY_SLUG_MAX, ENTRY_TITLE_MAX } from "@/lib/entry-limits";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/client-ip";
import { logError, serializeError } from "@/lib/log";
import {
  formatFieldErrors,
  parseCollectionSchema,
  validateEntryFieldValues,
} from "@/lib/collection-schema";

const CreateBody = z.object({
  title: z.string().trim().min(1).max(ENTRY_TITLE_MAX),
  slug: z.string().max(ENTRY_SLUG_MAX).optional(),
  excerpt: z.string().max(5000).optional(),
  fieldsJson: z.string().max(200_000).optional(),
});

// Лимиты Headless API: 240 запросов/минуту на IP. Щедро для интеграций и
// e2e, но режет флуд и перебор ключей (fail-closed 429, не тихий дроп).
const V1_CAPACITY = 240;
const V1_WINDOW_MS = 60_000;

// lastUsedAt — телеметрия, а не часы: перезапись не чаще раза в минуту,
// чтобы каждый GET не дёргал строку ключа.
const TOUCH_THROTTLE_MS = 60_000;

// Окно списка. Без него GET отдаёт всю коллекцию одним ответом, а запись тут
// тяжёлая: до 60 блоков с propsJson ≤50k (суммарно ≤200k, content.ts) плюс
// fieldsJson ≤200k — до ~400 KB на строку. Дефолт и потолок зафиксированы
// числом и в юнит-тестах (tests/api/v1-route.test.ts): менять только вместе.
const V1_DEFAULT_LIMIT = 50;
const V1_MAX_LIMIT = 100;

/**
 * Ноль, дробное, отрицательное и мусор дают дефолт, а не «всё»: у части API
 * limit=0 означает именно неограниченный дамп, и молча принять его значило бы
 * оставить дыру за красивым параметром.
 */
function readWindowParam(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return fallback;
  return n;
}

function extractRawKey(req: NextRequest): string | null {
  // Только заголовки. ?key= удалён осознанно: ключ в query оседает
  // в логах прокси/CDN и истории браузера.
  const header = req.headers.get("x-api-key")?.trim();
  if (header) return header;
  const auth = req.headers.get("authorization")?.trim() ?? "";
  const match = /^Bearer (.+)$/i.exec(auth);
  return match ? match[1].trim() : null;
}

async function checkKey(req: NextRequest) {
  const raw = extractRawKey(req);
  if (!raw) return null;
  const hash = createHash("sha256").update(raw).digest("hex");
  const key = await prisma.apiKey.findUnique({ where: { keyHash: hash } });
  if (!key) return null;
  if (key.expiresAt && key.expiresAt.getTime() < Date.now()) return "expired" as const;
  const now = Date.now();
  if (!key.lastUsedAt || now - key.lastUsedAt.getTime() > TOUCH_THROTTLE_MS) {
    await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date(now) } });
  }
  return key;
}

function limited(req: NextRequest) {
  const verdict = checkRateLimit(`v1:${getClientIp(req.headers)}`, {
    capacity: V1_CAPACITY,
    windowMs: V1_WINDOW_MS,
  });
  if (!verdict.ok) {
    return NextResponse.json({ error: "Too many requests" }, {
      status: 429,
      headers: rateLimitHeaders(verdict.retryAfterMs),
    });
  }
  return null;
}

function canWrite(scope: string) {
  return scope === "READ_WRITE";
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ collection: string }> }) {
  const hit = limited(req);
  if (hit) return hit;
  const { collection } = await params;
  const key = await checkKey(req);
  if (key === "expired") return NextResponse.json({ error: "API key expired" }, { status: 403 });
  if (!key) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const where = { collection: { slug: collection }, status: "PUBLISHED" };
  const qs = req.nextUrl.searchParams;
  const limit = Math.min(readWindowParam(qs.get("limit"), V1_DEFAULT_LIMIT), V1_MAX_LIMIT);
  const offset = readWindowParam(qs.get("offset"), 0);
  const [total, entries] = await Promise.all([
    prisma.entry.count({ where }),
    prisma.entry.findMany({
      where,
      include: { blocks: { orderBy: { order: "asc" } }, tags: { include: { tag: true } } },
      orderBy: { publishedAt: "desc" },
      take: limit,
      skip: offset,
    }),
  ]);
  // limit в meta — применённый, а не запрошенный: клиент, попросивший 100000,
  // должен видеть, что получил окно в 100, а не «всю коллекцию».
  return NextResponse.json({
    data: entries,
    meta: {
      total,
      limit,
      offset,
      returned: entries.length,
      hasMore: offset + entries.length < total,
    },
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ collection: string }> }) {
  const hit = limited(req);
  if (hit) return hit;
  const { collection: slug } = await params;
  const key = await checkKey(req);
  if (key === "expired") return NextResponse.json({ error: "API key expired" }, { status: 403 });
  if (!key) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canWrite(key.scope)) return NextResponse.json({ error: "Forbidden: READ_WRITE scope required" }, { status: 403 });

  const col = await prisma.collection.findUnique({ where: { slug } });
  if (!col) return NextResponse.json({ error: "Collection not found" }, { status: 404 });

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (
    !raw ||
    typeof raw !== "object" ||
    typeof (raw as { title?: unknown }).title !== "string" ||
    !(raw as { title: string }).title.trim()
  ) {
    return NextResponse.json({ error: "title is required" }, { status: 400 });
  }
  const parsed = CreateBody.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body" },
      { status: 400 },
    );
  }
  const body = parsed.data;

  // Схема коллекции проверяется на сервере: Headless-клиент не может
  // записать значение в обход ограничений, заданных в CMS.
  const schema = parseCollectionSchema(col.schemaJson);
  let fieldsJson = body.fieldsJson;
  if (fieldsJson !== undefined || schema.length > 0) {
    const checked = validateEntryFieldValues(schema, fieldsJson ?? "{}");
    if (!checked.ok) {
      return NextResponse.json(
        { error: "Invalid fields", message: formatFieldErrors(checked.errors), details: checked.errors },
        { status: 400 },
      );
    }
    fieldsJson = checked.json;
  }

  // Минимальный автор: первый ADMIN, иначе любой пользователь
  const author = await prisma.user.findFirst({ where: { role: "ADMIN" } }) ?? await prisma.user.findFirst();
  if (!author) return NextResponse.json({ error: "No users in system" }, { status: 500 });

  const finalSlug = slugify(body.slug || body.title) || "entry";
  try {
    // API-запись проходит те же инварианты, что и создание в CMS:
    // ревизия v1 + activity в одной транзакции.
    const entry = await prisma.$transaction(async (tx) => {
      const created = await tx.entry.create({
        data: {
          collectionId: col.id,
          title: body.title,
          slug: finalSlug,
          excerpt: body.excerpt,
          fieldsJson,
          authorId: author.id,
        },
      });
      await tx.revision.create({
        data: {
          entryId: created.id,
          version: 1,
          snapshotJson: buildEntrySnapshot(created),
          changeNote: "Создание через Headless API",
          authorId: author.id,
        },
      });
      await tx.activityLog.create({
        data: {
          entryId: created.id,
          userId: author.id,
          action: "CREATED",
          comment: "Создана через Headless API",
        },
      });
      return created;
    });
    return NextResponse.json({ data: entry }, { status: 201 });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") {
      return NextResponse.json({ error: "Slug already exists in collection" }, { status: 409 });
    }
    logError("[api/v1] entry.create failed", { err: serializeError(e) });
    return NextResponse.json({ error: "Failed to create entry" }, { status: 500 });
  }
}
