import { z } from "zod";
import { TRPCError } from "@trpc/server";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createTRPCRouter, protectedProcedure, editorProcedure, adminProcedure } from "../trpc";
import { slugify } from "@/lib/slug";
import { toCsv, parseCsv, sanitizeCsvCell } from "@/lib/csv";
import { EntryStatus } from "@/lib/entry-status";
import { createEntryWithHistory } from "@/lib/entry-history";
import { ENTRY_TITLE_MAX } from "@/lib/entry-limits";
import {
  checkCollectionSchema,
  collectionSchemaSchema,
  parseCollectionSchema,
  parseFieldValues,
  serializeCollectionSchema,
  validateEntryFieldValues,
  type CollectionField,
} from "@/lib/collection-schema";

type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Единая точка входа схемы: structured `fields` для UI, `schemaJson` для
 * совместимости и Headless-клиентов. Оба варианта проходят одну проверку,
 * поэтому в БД никогда не попадает половина валидной схемы.
 */
function resolveSchemaJson(input: {
  fields?: CollectionField[];
  schemaJson?: string;
}): string | undefined {
  if (input.fields !== undefined && input.schemaJson !== undefined) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Передайте либо fields, либо schemaJson, но не оба",
    });
  }
  if (input.fields !== undefined) return serializeCollectionSchema(input.fields);
  if (input.schemaJson !== undefined) {
    const checked = checkCollectionSchema(input.schemaJson);
    if (!checked.ok) throw new TRPCError({ code: "BAD_REQUEST", message: checked.message });
    return checked.json;
  }
  return undefined;
}

type ImportRow = {
  collectionId: string;
  title: string;
  slug: string;
  authorId: string;
  fieldsJson?: string;
};

const CSV_BASE_COLUMNS = ["title", "slug", "status", "updatedAt"] as const;

// Потолок строк на один импорт: 5 МБ CSV — это до ~50 000 строк, а каждая строка
// стоит entry.create + revision + activityLog. Перебор ограничивается до чтения
// коллизий slug, чтобы отказ не стоил обращений к БД.
const MAX_IMPORT_ROWS = 2000;
// SQLite пишет один процесс, а на строку приходится три запроса: одна
// транзакция на весь файл блокирует CMS на всё время разбора. Пачка держит лок
// коротким, accounting (imported/conflicts) остаётся точным между пачками.
const IMPORT_CHUNK = 200;

// A CSV column has one owner. Export uses the case-sensitive metadata name
// updatedAt; an existing schema may also legally define the exact key updatedat.
function csvFieldColumns(schema: CollectionField[], rawHeader: string[]) {
  const system = new Set(CSV_BASE_COLUMNS.map(column => column.toLowerCase()));
  const keys = new Set(schema.map(field => field.key));
  const columns = new Map<string, number>();
  const ambiguous = () => new TRPCError({ code: "BAD_REQUEST", message: "CSV: неоднозначные заголовки столбцов." });

  rawHeader.forEach((raw, index) => {
    const name = raw.toLowerCase();
    if (system.has(name) && !(keys.has(name) && raw === name)) {
      if (name === "title" || name === "slug") {
        if (columns.has(name)) throw ambiguous();
        columns.set(name, index);
      }
      return;
    }
    columns.set(name, columns.has(name) ? -1 : index);
  });

  const claimedAliases = new Set<string>();
  return schema.flatMap(field => {
    let index = columns.get(field.key);
    if (index === undefined) {
      const label = field.label.trim().toLowerCase();
      if (system.has(label) || keys.has(label)) return [];
      index = columns.get(label);
      if (index === undefined) return [];
      if (claimedAliases.has(label)) throw ambiguous();
      claimedAliases.add(label);
    }
    if (index < 0) throw ambiguous();
    return [{ field, index }];
  });
}

function csvFieldValue(field: CollectionField, value: unknown): string {
  // Only a finite, already-typed numeric field can emit a raw number literal.
  // A negative number must round-trip as a number rather than a protected text
  // cell. All text (including stale values in a numeric schema) remains guarded.
  if (field.type === "number" && typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (value === undefined || value === null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return sanitizeCsvCell(typeof value === "object" ? JSON.stringify(value) : value);
}

function parseCsvCheckbox(raw: string): boolean | undefined {
  const value = raw.trim().toLowerCase();
  if (["true", "1", "yes", "да"].includes(value)) return true;
  if (["false", "0", "no", "нет"].includes(value)) return false;
  return undefined;
}

/** Импорт — не «сырая» вставка: запись получает ревизию v1 и activity. */
async function createImportedEntry(tx: Prisma.TransactionClient, data: ImportRow) {
  return createEntryWithHistory(
    tx,
    data,
    "Импорт из CSV",
    (title) => `Импортирована запись «${title}»`,
  );
}

// Свободный slug с автосуффиксом (-2, -3, …): дубль названия не должен
// ронять создание P2002, а молча получать уникальный slug.
async function uniqueCollectionSlug(
  prisma: Pick<DbClient, "collection">,
  base: string,
): Promise<string> {
  const root = slugify(base) || "collection";
  for (let i = 0; i < 100; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const exists = await prisma.collection.findUnique({ where: { slug: candidate } });
    if (!exists) return candidate;
  }
  throw new TRPCError({ code: "CONFLICT", message: "Не удалось подобрать свободный slug" });
}

export const collectionRouter = createTRPCRouter({
  list: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(1000).optional() }).optional())
    .query(({ ctx, input }) => {
      const take = input?.limit ?? 500;
      // VIEWER видит только опубликованное, поэтому и счётчик коллекции
      // не должен раскрывать число черновиков.
      if (ctx.user.role === "VIEWER") {
        return ctx.prisma.collection.findMany({
          include: { _count: { select: { entries: { where: { status: "PUBLISHED" } } } } },
          orderBy: { createdAt: "asc" },
          take,
        });
      }
      return ctx.prisma.collection.findMany({
        include: { _count: { select: { entries: true } } },
        orderBy: { createdAt: "asc" },
        take,
      });
    }),
  get: protectedProcedure.input(z.object({ slug: z.string() })).query(({ ctx, input }) =>
    ctx.prisma.collection.findUnique({
      where: { slug: input.slug },
      include: {
        entries: {
          take: 50,
          orderBy: { updatedAt: "desc" },
          ...(ctx.user.role === "VIEWER" ? { where: { status: "PUBLISHED" } } : {}),
        },
      },
    }),
  ),
  create: adminProcedure
    .input(
      z.object({
        name: z.string().min(1).max(200),
        slug: z.string().max(150).optional(),
        description: z.string().max(2000).optional(),
        icon: z.string().max(50).default("FileText"),
        // Структурированный ввод для UI; schemaJson остаётся для
        // совместимости и интеграций.
        fields: collectionSchemaSchema.optional(),
        schemaJson: z.string().max(200_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const schemaJson = resolveSchemaJson(input) ?? "[]";
      // Retry on P2002 like entry.create: recompute a free slug and retry.
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const slug = input.slug
            ? await uniqueCollectionSlug(ctx.prisma, input.slug)
            : await uniqueCollectionSlug(ctx.prisma, input.name);
          return await ctx.prisma.collection.create({
            data: {
              name: input.name,
              slug,
              description: input.description,
              icon: input.icon,
              schemaJson,
            },
          });
        } catch (e) {
          if ((e as { code?: string }).code === 'P2002' && attempt < 4) {
            lastError = e;
            continue;
          }
          throw e;
        }
      }
      throw lastError;
    }),
  update: adminProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).max(200).optional(),
        description: z.string().max(2000).optional(),
        fields: collectionSchemaSchema.optional(),
        schemaJson: z.string().max(200_000).optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const schemaJson = resolveSchemaJson(input);
      return ctx.prisma.collection.update({
        where: { id: input.id },
        data: { name: input.name, description: input.description, schemaJson },
      });
    }),
  remove: adminProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) =>
    ctx.prisma.collection.delete({ where: { id: input.id } }),
  ),

  // Экспорт записей коллекции в CSV (RFC 4180). Возвращает строку CSV.
  exportCsv: protectedProcedure
    .input(
      z.object({
        collectionId: z.string(),
        status: EntryStatus.optional(),
        search: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      // VIEWER экспортирует только опубликованное: CSV не должен уносить черновики.
      const status = ctx.user.role === "VIEWER" ? "PUBLISHED" : input.status;
      const collection = await ctx.prisma.collection.findUnique({
        where: { id: input.collectionId },
        select: { schemaJson: true },
      });
      const schema = parseCollectionSchema(collection?.schemaJson);
      const entries = await ctx.prisma.entry.findMany({
        where: {
          collectionId: input.collectionId,
          status,
          ...(input.search
            ? { OR: [{ title: { contains: input.search } }, { slug: { contains: input.search } }] }
            : {}),
        },
        orderBy: { updatedAt: "desc" },
        take: 10_000,
      });
      // Колонки схемы идут после системных: заголовки — стабильные ключи
      // API, поэтому экспорт остаётся машинно-читаемым и переимпортируемым.
      const columns = [...CSV_BASE_COLUMNS, ...schema.map((field) => field.key)];
      return toCsv(
        entries.map((e) => {
          const values = parseFieldValues(e.fieldsJson);
          const row: Record<string, unknown> = {
            title: sanitizeCsvCell(e.title),
            slug: e.slug,
            status: e.status,
            updatedAt: e.updatedAt instanceof Date ? e.updatedAt.toISOString() : String(e.updatedAt),
          };
          for (const field of schema) {
            row[field.key] = csvFieldValue(field, values[field.key]);
          }
          return row;
        }),
        columns,
      );
    }),

  // Импорт записей из CSV-строки. Строки без title и дубли slug пропускаются.
  importCsv: editorProcedure
    .input(z.object({ collectionId: z.string(), csv: z.string().max(5_000_000), authorId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      let rows: string[][];
      try {
        rows = parseCsv(input.csv);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new TRPCError({ code: "BAD_REQUEST", message: "CSV: не закрыты кавычки в поле.", cause: error });
      }
      if (!rows.length) return { imported: 0, skipped: 0 };
      // Leading empty logical records must not turn the header into entry data.
      const headerIndex = rows.findIndex(row => row.some(cell => cell.trim() !== ""));
      const rawHeader = (rows[headerIndex] ?? []).map(h => h.trim());
      const header = rawHeader.map(h => h.toLowerCase());
      const hasHeader = header.includes("title") || header.includes("slug");
      // Drop only the header; blank records still count towards skipped rows.
      const body = hasHeader ? rows.filter((_, index) => index !== headerIndex) : rows;
      if (body.length > MAX_IMPORT_ROWS) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Слишком большой файл: ${body.length} строк, максимум ${MAX_IMPORT_ROWS}. Разбейте импорт.`,
        });
      }
      const ti = hasHeader ? header.indexOf("title") : 0;
      const si = hasHeader ? header.indexOf("slug") : 1;

      // Required fields belong to the destination, even when the CSV omits their columns.
      const collection = await ctx.prisma.collection.findUnique({
        where: { id: input.collectionId },
        select: { schemaJson: true },
      });
      const schema = parseCollectionSchema(collection?.schemaJson);
      // Колонки схемы ищем по ключу или человекочитаемому названию: экспорт
      // пишет ключи, а файл из Excel может содержать заголовки-лейблы.
      const fieldColumns = hasHeader ? csvFieldColumns(schema, rawHeader) : [];

      // authorId приходит от клиента: несуществующий автор — это 404,
      // а не P2003/500 на вставке. Указать другого автора может только ADMIN:
      // редактор не должен записывать импорт на чужое имя.
      if (input.authorId && input.authorId !== ctx.user.id && ctx.user.role !== "ADMIN") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Назначать автора импорта может только администратор",
        });
      }
      if (input.authorId) {
        const author = await ctx.prisma.user.findUnique({
          where: { id: input.authorId },
          select: { id: true },
        });
        if (!author) throw new TRPCError({ code: "NOT_FOUND", message: "Автор не найден" });
      }
      const existing = await ctx.prisma.entry.findMany({
        where: { collectionId: input.collectionId },
        select: { slug: true },
      });
      const seen = new Set(existing.map((e) => e.slug));
      const authorId = input.authorId ?? ctx.user.id;
      const data: ImportRow[] = [];
      let skipped = 0;
      let invalid = 0;
      for (const row of body) {
        const title = (row[ti] ?? "").trim();
        if (!title) {
          skipped += 1;
          continue;
        }
        // Та же граница, что у entry.create: импорт не должен оставаться дырой
        // в валидации, через которую в БД проходит заголовок на мегабайт. Slug
        // дополнительно проверять нечем — slugify режет его до 120 символов.
        if (title.length > ENTRY_TITLE_MAX) {
          invalid += 1;
          continue;
        }
        const rawSlug = si >= 0 ? (row[si] ?? "").trim() : "";
        const slug = slugify(rawSlug || title);
        if (!slug || seen.has(slug)) {
          skipped += 1;
          continue;
        }

        let fieldsJson: string | undefined;
        if (schema.length > 0) {
          const values: Record<string, unknown> = {};
          let checkboxBroken = false;
          for (const { field, index } of fieldColumns) {
            const cell = row[index] ?? "";
            const raw = cell.trim();
            if (raw === "") continue;
            if (field.type === "checkbox") {
              const parsed = parseCsvCheckbox(raw);
              if (parsed === undefined) {
                checkboxBroken = true;
                break;
              }
              values[field.key] = parsed;
            } else {
              // Text fields preserve meaningful whitespace just like the editor.
              values[field.key] = field.type === "text" || field.type === "textarea" ? cell : raw;
            }
          }
          const checked = checkboxBroken
            ? ({ ok: false } as const)
            : validateEntryFieldValues(schema, JSON.stringify(values));
          if (!checked.ok) {
            invalid += 1;
            continue;
          }
          if (checked.json !== "{}") fieldsJson = checked.json;
        }

        seen.add(slug);
        data.push({
          collectionId: input.collectionId,
          title,
          slug,
          authorId,
          ...(fieldsJson ? { fieldsJson } : {}),
        });
      }
      const withInvalid = <T extends { imported: number; skipped: number; conflicts: number }>(
        result: T,
      ) => (invalid > 0 ? { ...result, invalid } : result);
      if (data.length) {
        let imported = 0;
        let conflicts = 0;
        for (let offset = 0; offset < data.length; offset += IMPORT_CHUNK) {
          const chunk = data.slice(offset, offset + IMPORT_CHUNK);
          try {
            await ctx.prisma.$transaction(async (tx) => {
              for (const d of chunk) await createImportedEntry(tx, d);
            });
            imported += chunk.length;
            continue;
          } catch (e) {
            // Гонка параллельных импортов: P2002 на дубле slug. Добиваем
            // построчно с точным учётом; прочие ошибки не глотаем.
            if ((e as { code?: string }).code !== "P2002") throw e;
          }
          // Добор ограничен одной пачкой: уже закоммиченные строки предыдущих
          // пачек не должны превратиться в конфликты повторной вставкой.
          for (const d of chunk) {
            try {
              await ctx.prisma.$transaction(async (tx) => {
                await createImportedEntry(tx, d);
              });
              imported++;
            } catch (rowError) {
              if ((rowError as { code?: string }).code !== "P2002") throw rowError;
              conflicts++;
            }
          }
        }
        return withInvalid({ imported, skipped, conflicts });
      }
      return withInvalid({ imported: 0, skipped, conflicts: 0 });
    }),
});
