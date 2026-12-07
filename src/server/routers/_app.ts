import { createTRPCRouter } from "../trpc";
import { collectionRouter } from "./collection";
import { entryRouter } from "./entry";
import { blockRouter, workflowRouter, mediaRouter, seoRouter, apiKeyRouter, webhookRouter } from "./content";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, editorProcedure } from "../trpc";
import { userRouter } from "./user";

const TaskStatus = z.enum(["TODO", "IN_PROGRESS", "DONE"]);
const TaskPriority = z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]);

// Ни один экран не читает `task.entry`, а без потолка список тянул все задачи
// вместе со строкой записи (fieldsJson, seo-поля) на каждую — на каждый рендер
// дашборда и календаря.
const TASK_LIST_MAX = 200;

const taskRouter = createTRPCRouter({
  list: protectedProcedure.query(({ ctx }) =>
    ctx.prisma.editorialTask.findMany({ orderBy: { dueDate: "asc" }, take: TASK_LIST_MAX }),
  ),
  create: editorProcedure
    .input(z.object({
      title: z.string().min(1).max(300),
      description: z.string().max(5000).optional(),
      dueDate: z.string().refine((v) => !Number.isNaN(Date.parse(v)), { message: "Некорректная дата" }).optional(),
      entryId: z.string().optional(),
      priority: TaskPriority.default("MEDIUM"),
    }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.editorialTask.create({
        data: {
          title: input.title, description: input.description, priority: input.priority,
          entryId: input.entryId, dueDate: input.dueDate ? new Date(input.dueDate) : undefined,
          assigneeId: ctx.user.id,
        },
      }),
    ),
  toggle: editorProcedure.input(z.object({ id: z.string(), status: TaskStatus })).mutation(({ ctx, input }) =>
    ctx.prisma.editorialTask.update({ where: { id: input.id }, data: { status: input.status } }),
  ),
  // Удаление: автор задачи или привилегированная роль (ADMIN/MANAGER).
  // VIEWER чужую задачу удалить не может — сервер решает, UI только прячет кнопку.
  remove: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const task = await ctx.prisma.editorialTask.findUnique({ where: { id: input.id } });
      if (!task) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Задача не найдена" });
      }
      const isAuthor = task.assigneeId === ctx.user.id;
      const isPrivileged = ctx.user.role === "ADMIN" || ctx.user.role === "MANAGER";
      if (!isAuthor && !isPrivileged) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Удалять можно только свои задачи" });
      }
      return ctx.prisma.editorialTask.delete({ where: { id: input.id } });
    }),
});

export const appRouter = createTRPCRouter({
  user: userRouter,
  collection: collectionRouter,
  entry: entryRouter,
  block: blockRouter,
  workflow: workflowRouter,
  media: mediaRouter,
  seo: seoRouter,
  apiKey: apiKeyRouter,
  webhook: webhookRouter,
  task: taskRouter,
});

export type AppRouter = typeof appRouter;
