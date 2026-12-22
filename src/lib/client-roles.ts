export type ClientRole = "ADMIN" | "MANAGER" | "VIEWER";

const ROLES: readonly ClientRole[] = ["ADMIN", "MANAGER", "VIEWER"];

/** Роль из сессии: better-auth отдаёт её строкой, и на время выхода её может не быть. */
export function roleOf(user: { role?: string | null } | undefined | null): ClientRole | null {
  return ROLES.includes(user?.role as ClientRole) ? (user?.role as ClientRole) : null;
}

/**
 * Зеркало серверных шлюзов из src/server/trpc.ts:90-120
 * (protectedProcedure / editorProcedure / adminProcedure).
 *
 * Прячет в интерфейсе то, что сервер всё равно отвергнет FORBIDDEN: кнопка,
 * которая заведомо не сработает, учит пользователя, что он что-то сломал.
 * Права при этом остаются на сервере — этот модуль ничего не разрешает.
 */
export const can = {
  view: (role: ClientRole | null) => role !== null,
  edit: (role: ClientRole | null) => role === "ADMIN" || role === "MANAGER",
  admin: (role: ClientRole | null) => role === "ADMIN",
} as const;
