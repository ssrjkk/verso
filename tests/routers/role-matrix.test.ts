import { describe, expect, it, vi } from "vitest";

// Внешние эффекты не нужны: проверяется только гейт ролей на реальных процедурах.
vi.mock("@/lib/webhook-outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webhook-outbox")>();
  return {
    ...actual,
    enqueueWebhooks: vi.fn(async () => 0),
    kickWebhookDrain: vi.fn(),
    drainWebhookDeliveries: vi.fn(),
  };
});
vi.mock("@/lib/webhook", () => ({ deliverWebhook: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/media-files", () => ({ removeManagedUpload: vi.fn(async () => undefined) }));

import { appRouter } from "@/server/routers/_app";

/**
 * Матрица доступа по процедурам настоящего роутера.
 *
 * `tests/routers/rbac.test.ts` зеркалит правила вручную и останется зелёным,
 * если поменять `adminProcedure` на `editorProcedure` в роутере. Здесь
 * ожидания привязаны к фактическому `appRouter`: каждый путь обязан быть в
 * манифесте, а role-гейт проверяется вызовом самой процедуры. Валидация входа
 * идёт после `.use()` (tRPC добавляет input-middleware на месте `.input()`),
 * поэтому пустой объект в качестве входа достаточен, чтобы отличить
 * FORBIDDEN от остальных ошибок.
 */

type Role = "ADMIN" | "MANAGER" | "VIEWER";
type Access = "read" | "editor" | "admin" | "owner";

// read   — protectedProcedure: любой аутентифицированный;
// editor — editorProcedure: MANAGER и ADMIN;
// admin  — adminProcedure: только ADMIN;
// owner  — protectedProcedure с проверкой владельца (task.remove).
const READ = [
  "block.list",
  "collection.exportCsv",
  "collection.get",
  "collection.list",
  "entry.get",
  "entry.list",
  "entry.listActivity",
  "media.list",
  "media.stats",
  "seo.redirects",
  "task.list",
  "workflow.stages",
] as const;
const EDITOR = [
  "block.remove",
  "block.upsertMany",
  "collection.importCsv",
  "entry.addActivity",
  "entry.create",
  "entry.moveStage",
  "entry.publish",
  "entry.remove",
  "entry.restoreRevision",
  "entry.setTags",
  "entry.update",
  "media.create",
  "media.updateAlt",
  "seo.toggleRedirect",
  "seo.upsertRedirect",
  "task.create",
  "task.toggle",
] as const;
const ADMIN = [
  "apiKey.create",
  "apiKey.list",
  "apiKey.revoke",
  "apiKey.updateExpiry",
  "collection.create",
  "collection.remove",
  "collection.update",
  "media.deleteMany",
  "media.remove",
  "seo.removeRedirect",
  "user.list",
  "user.setRole",
  "webhook.create",
  "webhook.deliveries",
  "webhook.list",
  "webhook.remove",
  "webhook.test",
  "webhook.toggle",
  "webhook.update",
  "workflow.createStage",
] as const;
const OWNER = ["task.remove"] as const;

const ACCESS: Record<string, Access> = Object.fromEntries([
  ...READ.map((p) => [p, "read"] as const),
  ...EDITOR.map((p) => [p, "editor"] as const),
  ...ADMIN.map((p) => [p, "admin"] as const),
  ...OWNER.map((p) => [p, "owner"] as const),
]);

// `_def.procedures` самого appRouter: список путей не дублируется руками.
const PROCEDURES: string[] = Object.keys(
  (appRouter as unknown as { _def?: { procedures?: Record<string, unknown> } })._def
    ?.procedures ?? {},
).sort();

/**
 * Универсальный мок Prisma: любой путь (`db.entry.findMany`) вызываем и
 * возвращает промис с `[]`. Отдельные пути, важные для решения процедуры,
 * переопределены: транзакция прокидывает тот же мок, `task.remove` видит
 * задачу, назначенную вызывающему пользователю.
 */
function mockPrisma(role: Role | null) {
  const make = (path: string[]): unknown =>
    new Proxy(function () {}, {
      get(_target, prop) {
        if (prop === "then") return undefined;
        if (prop === Symbol.toPrimitive) return () => "";
        if (prop === "toJSON") return () => ({});
        return make([...path, String(prop)]);
      },
      apply(_target, _this, args: unknown[]) {
        const joined = path.join(".");
        if (joined === "$transaction" && typeof args[0] === "function") {
          return (args[0] as (tx: unknown) => unknown)(make([]));
        }
        if (joined === "$executeRawUnsafe" || joined === "$executeRaw") {
          return Promise.resolve(1);
        }
        if (joined === "editorialTask.findUnique") {
          return Promise.resolve({ id: "t1", assigneeId: `u-${role}` });
        }
        return Promise.resolve([]);
      },
    });
  return make([]);
}

function caller(role: Role | null) {
  const user = role
    ? { id: `u-${role}`, email: `${role.toLowerCase()}@test.dev`, name: role, role }
    : undefined;
  return appRouter.createCaller({
    prisma: mockPrisma(role),
    session: user ? { user } : null,
    user,
  } as never);
}

/** Код tRPC-ошибки или "ok"/"error" для не-tRPC исключения. */
async function outcome(path: string, role: Role | null): Promise<string> {
  // Навигация по пути внутри caller'а нужной роли: функции caller'а замкнуты
  // на его контекст, и общий ADMIN-caller подменил бы проверяемую роль.
  const call = path
    .split(".")
    .reduce<Record<string, unknown>>(
      (node, part) => node[part] as Record<string, unknown>,
      caller(role) as unknown as Record<string, unknown>,
    ) as unknown as (input: unknown) => Promise<unknown>;
  try {
    await call({});
    return "ok";
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return typeof code === "string" ? code : "error";
  }
}

describe("матрица ролей настоящего appRouter", () => {
  it("каждая процедура роутера описана в манифесте ровно один раз", () => {
    expect(PROCEDURES.length).toBeGreaterThanOrEqual(50);
    expect(Object.keys(ACCESS).sort()).toEqual(PROCEDURES);
  });

  it("без сессии все процедуры отвечают UNAUTHORIZED", async () => {
    const failures: string[] = [];
    for (const path of PROCEDURES) {
      const code = await outcome(path, null);
      if (code !== "UNAUTHORIZED") failures.push(`${path}: ${code}`);
    }
    expect(failures).toEqual([]);
  });

  it("VIEWER: чтение и свои задачи доступны, editor/admin-мутации FORBIDDEN", async () => {
    const failures: string[] = [];
    for (const path of PROCEDURES) {
      const level = ACCESS[path];
      const code = await outcome(path, "VIEWER");
      if (level === "editor" || level === "admin") {
        if (code !== "FORBIDDEN") failures.push(`${path}: ожидалось FORBIDDEN, получено ${code}`);
      } else if (code === "FORBIDDEN" || code === "UNAUTHORIZED") {
        failures.push(`${path}: неожиданный отказ ${code}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("MANAGER: editor-процедуры доступны, admin-зона FORBIDDEN", async () => {
    const failures: string[] = [];
    for (const path of PROCEDURES) {
      const code = await outcome(path, "MANAGER");
      if (ACCESS[path] === "admin") {
        if (code !== "FORBIDDEN") failures.push(`${path}: ожидалось FORBIDDEN, получено ${code}`);
      } else if (code === "FORBIDDEN" || code === "UNAUTHORIZED") {
        failures.push(`${path}: неожиданный отказ ${code}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("ADMIN: ни одна процедура не отклоняется по роли", async () => {
    const failures: string[] = [];
    for (const path of PROCEDURES) {
      const code = await outcome(path, "ADMIN");
      if (code === "FORBIDDEN" || code === "UNAUTHORIZED") failures.push(`${path}: ${code}`);
    }
    expect(failures).toEqual([]);
  });
});
