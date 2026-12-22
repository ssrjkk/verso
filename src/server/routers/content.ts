import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, protectedProcedure, editorProcedure, adminProcedure } from "../trpc";
import { testWebhook, validateWebhookUrl } from "@/lib/webhook";
import { buildEntrySnapshot } from "@/lib/entry-snapshot";
import {
  enqueueWebhooks,
  kickWebhookDrain,
  WEBHOOK_EVENTS,
  type WebhookEvent,
} from "@/lib/webhook-outbox";
import { mediaCreateIssue } from "@/lib/upload-validation";
import { validateRedirect } from "@/lib/redirects";
import { clearRedirectCache } from "@/lib/redirect-cache";
import { EntryStatus } from "@/lib/entry-status";
import { removeManagedUpload } from "@/lib/media-files";

const API_KEY_SAFE_SELECT = {
  id: true,
  name: true,
  prefix: true,
  scope: true,
  lastUsedAt: true,
  expiresAt: true,
  createdAt: true,
} as const;

const WebhookUrl = z
  .string()
  .max(2048)
  .superRefine((value, ctx) => {
    const result = validateWebhookUrl(value);
    if (!result.ok) ctx.addIssue({ code: "custom", message: result.reason });
  });

export const blockRouter = createTRPCRouter({
  list: protectedProcedure.input(z.object({ entryId: z.string() })).query(({ ctx, input }) =>
    ctx.prisma.pageBlock.findMany({
      where: {
        entryId: input.entryId,
        ...(ctx.user.role === "VIEWER" ? { entry: { status: "PUBLISHED" } } : {}),
      },
      orderBy: { order: "asc" },
    }),
  ),
  upsertMany: editorProcedure
    .input(z.object({
      entryId: z.string(),
      // Потолки обязательны: каждое сохранение блоков пишет snapshot со ВСЕМИ
      // propsJson в новую Revision (строка ниже), то есть неограниченный блок
      // размножается на каждое нажатие «сохранить». Бюджет взят как у
      // entry.fieldsJson (200_000 в entry.update): блоки — единственное тело
      // публикации, поэтому запихнуть весь текст в один propsJson должно быть
      // можно, а вот суммарный размер снимка не имеет права быть больше
      // разового снимка полей той же записи.
      blocks: z
        .array(z.object({
          id: z.string().optional(),
          type: z.enum(["HERO", "FEATURES", "PRICING", "FAQ", "RICH_TEXT", "GALLERY", "CODE", "CTA"]),
          order: z.number().int().min(0).max(9_999),
          isVisible: z.boolean().default(true),
          propsJson: z.string().max(50_000).default("{}"),
        }))
        .max(60)
        .superRefine((blocks, ctx) => {
          const total = blocks.reduce((sum, b) => sum + b.propsJson.length, 0);
          if (total > 200_000) {
            ctx.addIssue({
              code: "custom",
              message: `Суммарный размер блоков ${total} превышает 200000 символов`,
            });
          }
        }),
    }))
    .mutation(async ({ ctx, input }) => {
      // delete + createMany + чтение — одна транзакция: сбой посередине
      // не должен оставить запись без блоков. Сохранение блоков — такая же
      // правка контента, как entry.update: ревизия, activity и вебхук
      // фиксируются атомарно с новым состоянием страницы.
      const updated = await ctx.prisma.$transaction(async (tx) => {
        const entry = await tx.entry.findUnique({
          where: { id: input.entryId },
          select: { id: true },
        });
        if (!entry) throw new TRPCError({ code: "NOT_FOUND", message: "Запись не найдена" });

        await tx.pageBlock.deleteMany({ where: { entryId: input.entryId } });
        if (input.blocks.length) {
          await tx.pageBlock.createMany({
            data: input.blocks.map((b) => ({
              entryId: input.entryId, type: b.type, order: b.order, isVisible: b.isVisible, propsJson: b.propsJson,
            })),
          });
        }
        // updatedAt двигает список записей и снимок; include отдаёт новые блоки
        // и теги для того же снапшота, что строит entry.update.
        const fresh = await tx.entry.update({
          where: { id: input.entryId },
          data: { updatedAt: new Date() },
          include: { blocks: { orderBy: { order: "asc" } }, tags: { include: { tag: true } } },
        });
        const count = await tx.revision.count({ where: { entryId: input.entryId } });
        await tx.revision.create({
          data: {
            entryId: input.entryId,
            version: count + 1,
            snapshotJson: buildEntrySnapshot(
              fresh,
              fresh.blocks,
              fresh.tags.flatMap((t) => (t.tag?.name ? [t.tag.name] : [])),
            ),
            changeNote: "Обновление блоков",
            authorId: ctx.user.id,
          },
        });
        await tx.activityLog.create({
          data: {
            entryId: input.entryId,
            userId: ctx.user.id,
            action: "BLOCKS_UPDATED",
            comment: "Блоки сохранены",
          },
        });
        await enqueueWebhooks(tx, "entry.updated", fresh);
        return fresh;
      });
      // Сеть — только после коммита, как в entry.update/publish.
      kickWebhookDrain(ctx.prisma);
      return updated.blocks;
    }),
  remove: editorProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) =>
    ctx.prisma.pageBlock.delete({ where: { id: input.id } }),
  ),
});

// Доска и дашборд читают из записи шесть полей (board/page.tsx:28-34 плюс
// publishedAt на dashboard/page.tsx:29), а `include: { entries: { include: { collection: true } } }`
// тянул ещё fieldsJson (≤200k) и весь Collection со schemaJson (≤200k) —
// на каждую карточку. Плюс строка без лимита: N записей = N×200k в одном
// ответе. Проекция ниже отвечает только то, что рисуется, и ограничивает
// колонку; `total` остаётся честным числом всех записей этапа.
const BOARD_ENTRY_LIMIT = 500;

export const workflowRouter = createTRPCRouter({
  stages: protectedProcedure.query(async ({ ctx }) => {
    const onlyPublished = ctx.user.role === "VIEWER";
    const stages = await ctx.prisma.workflowStage.findMany({
      orderBy: { order: "asc" },
      include: {
        entries: {
          ...(onlyPublished ? { where: { status: "PUBLISHED" } } : {}),
          orderBy: { updatedAt: "desc" },
          take: BOARD_ENTRY_LIMIT + 1,
          select: {
            id: true,
            title: true,
            status: true,
            updatedAt: true,
            publishedAt: true,
            collection: { select: { name: true } },
          },
        },
        _count: {
          select: { entries: onlyPublished ? { where: { status: "PUBLISHED" } } : true },
        },
      },
    });
    return stages.map(({ entries, _count, ...stage }) => ({
      ...stage,
      entries: entries.slice(0, BOARD_ENTRY_LIMIT),
      total: _count.entries,
      truncated: _count.entries > BOARD_ENTRY_LIMIT,
    }));
  }),
  createStage: adminProcedure
    .input(z.object({ name: z.string().min(1).max(200), color: z.string().default("#b23a2b"), targetState: EntryStatus.default("DRAFT") }))
    .mutation(async ({ ctx, input }) => {
      const count = await ctx.prisma.workflowStage.count();
      return ctx.prisma.workflowStage.create({ data: { ...input, order: count } });
    }),
});

export const mediaRouter = createTRPCRouter({
  list: editorProcedure
    .input(z.object({
      folder: z.string().optional(),
      search: z.string().optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    }))
    .query(({ ctx, input }) =>
      ctx.prisma.mediaAsset.findMany({
        where: {
          ...(input.folder && input.folder !== "all" ? { folder: input.folder } : {}),
          ...(input.search ? { filename: { contains: input.search } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: input.limit ?? 200,
      }),
    ),
  create: editorProcedure
    .input(z.object({
      filename: z.string().min(1).max(500), url: z.string().max(2000), mimeType: z.string().max(100), sizeBytes: z.number().int().min(0),
      width: z.number().optional(), height: z.number().optional(), altText: z.string().max(500).default(""), folder: z.string().max(40).default("root"),
    }))
    .mutation(({ ctx, input }) => {
      // Прямая запись обязана ссылаться на управляемый файл: произвольные
      // url/mime/size (внешние хосты, text/html, гигабайты) отклоняются.
      const issue = mediaCreateIssue(input);
      if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
      return ctx.prisma.mediaAsset.create({ data: input });
    }),
  updateAlt: editorProcedure
    .input(z.object({ id: z.string(), altText: z.string() }))
    .mutation(({ ctx, input }) => ctx.prisma.mediaAsset.update({ where: { id: input.id }, data: { altText: input.altText } })),
  remove: adminProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const asset = await ctx.prisma.mediaAsset.findUnique({ where: { id: input.id } });
    if (!asset) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Файл не найден" });
    }
    await ctx.prisma.mediaAsset.delete({ where: { id: input.id } });
    // Удаляем физический файл, чтобы не копились сироты в public/uploads.
    await removeManagedUpload(asset.url);
    return { ok: true };
  }),
  deleteMany: adminProcedure
    .input(z.object({ ids: z.array(z.string()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      // Сначала читаем URL, потом удаляем строки: после deleteMany узнать
      // пути уже неоткуда, и файлы остались бы навсегда.
      const assets = await ctx.prisma.mediaAsset.findMany({
        where: { id: { in: input.ids } },
        select: { url: true },
      });
      const result = await ctx.prisma.mediaAsset.deleteMany({ where: { id: { in: input.ids } } });
      await Promise.all(assets.map((asset) => removeManagedUpload(asset.url)));
      return result;
    }),
  stats: editorProcedure.query(async ({ ctx }) => {
    // Не выгружаем все строки в память: считает SQLite, сюда приходят только
    // агрегаты (медиатека растёт вместе с загрузками).
    const [total, groups, bytes] = await Promise.all([
      ctx.prisma.mediaAsset.count(),
      ctx.prisma.mediaAsset.groupBy({ by: ["mimeType"], _count: { _all: true } }),
      ctx.prisma.mediaAsset.aggregate({ _sum: { sizeBytes: true } }),
    ]);
    const byType = { image: 0, pdf: 0, video: 0, other: 0 };
    for (const group of groups) {
      const count = group._count._all;
      if (group.mimeType.startsWith("image/")) byType.image += count;
      else if (group.mimeType === "application/pdf") byType.pdf += count;
      else if (group.mimeType.startsWith("video/")) byType.video += count;
      else byType.other += count;
    }
    return { total, totalBytes: bytes._sum.sizeBytes ?? 0, ...byType };
  }),
});

export const seoRouter = createTRPCRouter({
  redirects: protectedProcedure.query(({ ctx }) =>
    ctx.prisma.redirect.findMany({ orderBy: { createdAt: "desc" } }),
  ),
  upsertRedirect: editorProcedure
    .input(
      z.object({
        fromPath: z.string().min(1).max(512),
        toPath: z.string().min(1).max(2048),
        statusCode: z.union([z.literal(301), z.literal(302)]).default(301),
      }),
    )
    .mutation(({ ctx, input }) =>
      // Чтение активных рёбер и запись — в одной транзакции: два параллельных
      // upsert'а не могут создать петлю или цепочку сверх лимита.
      ctx.prisma
        .$transaction(async (tx) => {
          const existing = await tx.redirect.findMany({
            where: { isActive: true },
            select: { fromPath: true, toPath: true },
          });
          const issue = validateRedirect(input.fromPath, input.toPath, existing);
          if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
          const row = await tx.redirect.upsert({
            where: { fromPath: input.fromPath },
            create: input,
            update: { toPath: input.toPath, statusCode: input.statusCode, isActive: true },
          });
          return row;
        })
        .then((row) => {
          // Сброс после коммита: proxy перестаёт отдавать старое правило
          // сразу, не дожидаясь REDIRECT_CACHE_TTL_MS.
          clearRedirectCache();
          return row;
        }),
    ),
  removeRedirect: adminProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) =>
    ctx.prisma.redirect.delete({ where: { id: input.id } }).then((row) => {
      clearRedirectCache();
      return row;
    }),
  ),
  toggleRedirect: editorProcedure
    .input(z.object({ id: z.string(), isActive: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.redirect
        .update({ where: { id: input.id }, data: { isActive: input.isActive } })
        .then((row) => {
          clearRedirectCache();
          return row;
        }),
    ),
});

export const apiKeyRouter = createTRPCRouter({
  // keyHash не покидает сервер даже для ADMIN: клиенту достаточно метаданных.
  list: adminProcedure.query(({ ctx }) =>
    ctx.prisma.apiKey.findMany({
      orderBy: { createdAt: "desc" },
      select: API_KEY_SAFE_SELECT,
    }),
  ),
  create: adminProcedure
    .input(z.object({
      name: z.string().min(1).max(200),
      scope: z.enum(["READ", "READ_WRITE"]).default("READ"),
      expiresAt: z
        .string()
        .refine((v) => !Number.isNaN(Date.parse(v)), { message: "Некорректная дата" })
        .optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const crypto = await import("node:crypto");
      const raw = `vrs_live_${crypto.randomBytes(24).toString("hex")}`;
      const hash = crypto.createHash("sha256").update(raw).digest("hex");
      const created = await ctx.prisma.apiKey.create({
        data: {
          name: input.name,
          prefix: "vrs_live_",
          keyHash: hash,
          scope: input.scope,
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : undefined,
        },
        select: API_KEY_SAFE_SELECT,
      });
      // raw показывается ровно один раз; в БД лежит только sha256-хэш.
      return { ...created, raw };
    }),
  revoke: adminProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) =>
    ctx.prisma.apiKey.delete({ where: { id: input.id } }),
  ),
  updateExpiry: adminProcedure
    .input(z.object({ id: z.string(), expiresAt: z.string().nullable().refine((v) => v === null || !Number.isNaN(Date.parse(v as string)), { message: 'Invalid date' }) }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.apiKey.update({
        where: { id: input.id },
        data: { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null },
      }),
    ),
});

// wire into appRouter as webhook
const KNOWN_WEBHOOK_EVENTS = WEBHOOK_EVENTS;

// HMAC-секрет не покидает сервер: ADMIN задаёт его при создании/ротации,
// но прочитать сохранённый через tRPC нельзя. Раньше `list` и `toggle`
// (editorProcedure) возвращали полную строку, включая secret.
const WEBHOOK_SAFE_SELECT = {
  id: true,
  name: true,
  url: true,
  events: true,
  isActive: true,
  lastStatus: true,
  lastDeliveryAt: true,
  createdAt: true,
} as const;

// Payload не отдаём: это полный снимок записи, для диагностики достаточно
// статуса, числа попыток, HTTP-кода и текста ошибки.
const WEBHOOK_DELIVERY_SAFE_SELECT = {
  id: true,
  endpointId: true,
  event: true,
  status: true,
  attempts: true,
  nextAttemptAt: true,
  lastAttemptAt: true,
  responseStatus: true,
  error: true,
  deliveredAt: true,
  createdAt: true,
  endpoint: { select: { name: true } },
} as const;

export const webhookRouter = createTRPCRouter({
  list: adminProcedure.query(({ ctx }) =>
    ctx.prisma.webhookEndpoint.findMany({
      orderBy: { createdAt: "desc" },
      select: WEBHOOK_SAFE_SELECT,
    }),
  ),
  create: adminProcedure
    .input(z.object({
      name: z.string().min(1).max(200),
      url: WebhookUrl,
      secret: z.string().min(1).max(500),
      events: z.string().max(500).default("entry.published,entry.updated")
      .refine((v) => v.split(",").map((s) => s.trim()).filter(Boolean).every((s) => KNOWN_WEBHOOK_EVENTS.includes(s as WebhookEvent)), {
        message: `Unknown event. Allowed: ${KNOWN_WEBHOOK_EVENTS.join(", ")}`,
      }),
      isActive: z.boolean().default(true),
    }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.webhookEndpoint.create({ data: input, select: WEBHOOK_SAFE_SELECT }),
    ),
  update: adminProcedure
    .input(z.object({
      id: z.string(),
      name: z.string().min(1).max(200).optional(),
      url: WebhookUrl.optional(),
      secret: z.string().min(1).max(500).optional(),
      events: z.string().max(500).optional().refine((v) => v === undefined || v.split(",").map((s) => s.trim()).filter(Boolean).every((s) => KNOWN_WEBHOOK_EVENTS.includes(s as WebhookEvent)), {
      message: `Unknown event. Allowed: ${KNOWN_WEBHOOK_EVENTS.join(", ")}`,
    }),
    }))
    .mutation(({ ctx, input }) => {
      const { id, ...data } = input;
      return ctx.prisma.webhookEndpoint.update({
        where: { id },
        data,
        select: WEBHOOK_SAFE_SELECT,
      });
    }),
  // adminProcedure, а не editorProcedure: выключение эндпоинта не «правка
  // контента», а остановка доставки — очередь на неактивном эндпоинте
  // закрывается как FAILED/"Endpoint disabled" (webhook-outbox.ts:224-238),
  // то есть MANAGER одним кликом теряет накопленные события без следа.
  toggle: adminProcedure
    .input(z.object({ id: z.string(), isActive: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.webhookEndpoint.update({
        where: { id: input.id },
        data: { isActive: input.isActive },
        select: WEBHOOK_SAFE_SELECT,
      }),
    ),
  remove: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.webhookEndpoint.delete({
        where: { id: input.id },
        select: WEBHOOK_SAFE_SELECT,
      }),
    ),
  test: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const endpoint = await ctx.prisma.webhookEndpoint.findUnique({ where: { id: input.id } });
      if (!endpoint) throw new TRPCError({ code: "NOT_FOUND", message: "Вебхук не найден" });
      return testWebhook(ctx.prisma, endpoint);
    }),
  // Последние доставки outbox для диагностики в админке. Только чтение:
  // повторная отправка — задача drain-тика/cron, а не UI.
  deliveries: adminProcedure
    .input(
      z.object({
        endpointId: z.string().optional(),
        status: z.enum(["PENDING", "DELIVERING", "DELIVERED", "FAILED"]).optional(),
        limit: z.number().int().min(1).max(100).default(20),
      }).default({ limit: 20 }),
    )
    .query(({ ctx, input }) =>
      ctx.prisma.webhookDelivery.findMany({
        where: {
          ...(input.endpointId ? { endpointId: input.endpointId } : {}),
          ...(input.status ? { status: input.status } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: input.limit,
        select: WEBHOOK_DELIVERY_SAFE_SELECT,
      }),
    ),
});
