import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { ZodError } from "zod";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";

export type Role = "ADMIN" | "MANAGER" | "VIEWER";

export const createTRPCContext = async (opts: { headers: Headers }) => {
  const session = await auth.api.getSession({ headers: opts.headers });
  return {
    prisma,
    session,
    user: session?.user as
      | { id: string; email: string; name: string; role: Role }
      | undefined,
  };
};

export type TRPCContext = Awaited<ReturnType<typeof createTRPCContext>>;

// zod 4 убрал ZodError#flatten — собираем ту же форму из error.issues.
// Экспортируется: ровно эта форма читается интерфейсом через
// src/lib/trpc-error.ts, и контракт «что видит правщик» проверяется тестом
// tests/routers/entry-input-copy.test.ts на настоящих отказах входа.
export function flattenZodIssues(error: ZodError) {
  const fieldErrors: Record<string, string[]> = {};
  const formErrors: string[] = [];
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".");
    if (!key) formErrors.push(issue.message);
    else (fieldErrors[key] ??= []).push(issue.message);
  }
  return { fieldErrors, formErrors };
}

const t = initTRPC.context<TRPCContext>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      data: {
        ...shape.data,
        zodError: error.cause instanceof ZodError ? flattenZodIssues(error.cause) : null,
      },
    };
  },
});

export const createCallerFactory = t.createCallerFactory;
export const createTRPCRouter = t.router;

// Prisma-коды, доходящие до клиента, переводятся в коды tRPC: иначе
// `update`/`delete` по несуществующему id дают INTERNAL_SERVER_ERROR (P2025),
// гонка на уникальном поле — 500 вместо 409 (P2002), а удаление связанной
// строки — 500 вместо 400 (P2003). tRPC отдаёт ошибку резолвера не
// исключением, а `{ ok: false, error }`, где исходная ошибка лежит в `cause`;
// поэтому смотрим на результат `next()`, а не на try/catch. Уже собранные
// TRPCError проходят как есть, прочие ошибки не маскируются.
const prismaErrors = t.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const wrapped = result.error;
  const code = (wrapped.cause as { code?: unknown } | undefined)?.code;
  if (code === "P2025") {
    throw new TRPCError({ code: "NOT_FOUND", message: "Запись не найдена", cause: wrapped });
  }
  if (code === "P2002") {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Нарушено ограничение уникальности",
      cause: wrapped,
    });
  }
  if (code === "P2003") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Связанная запись не существует",
      cause: wrapped,
    });
  }
  throw wrapped;
});

const baseProcedure = t.procedure.use(prismaErrors);

export const publicProcedure = baseProcedure;

// Доступно всем авторизованным (ADMIN, MANAGER, VIEWER — чтение)
export const protectedProcedure = baseProcedure.use(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Требуется авторизация" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

// Доступно только ADMIN и MANAGER (создание и редактирование контента)
export const editorProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role === "VIEWER") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Роль VIEWER доступна только для чтения",
    });
  }
  return next({ ctx });
});

// Доступно только ADMIN: коллекции, стадии workflow, медиатека (remove,
// deleteMany), редиректы (removeRedirect), API-ключи, вебхуки и роли.
// Удаление записи — editorProcedure (routers/entry.ts:514): MANAGER теряет
// контент, но не конфигурацию, поэтому слово «удаление» сюда не подходит.
export const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "ADMIN") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Требуются права администратора (ADMIN)",
    });
  }
  return next({ ctx });
});
