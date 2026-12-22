import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "./prisma";
import { applySignupRolePolicy, assertSignupAllowed } from "./signup-policy";
import { assertProductionAuthConfig } from "./production-config";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./password-policy";
import { logError, serializeError } from "./log";

// Fail fast: запуск в проде с дефолтным/демо/коротким секретом = скомпрометированные сессии.
// NEXT_PHASE исключает фазу сборки (там секреты не нужны, только статический анализ роутов).
// VERSO_TEST_HARNESS=1 — явная маркировка e2e на throwaway-БД (не переиспользуем
// AUTH_RATELIMIT, чтобы отключение лимита не ослабляло проверку секрета).
// НИКОГДА не выставлять в проде (см. .env.example).
const isTestHarness =
  process.env.VERSO_TEST_HARNESS === "1" || process.env.NODE_ENV === "test";
const secret = process.env.BETTER_AUTH_SECRET;
if (
  process.env.NODE_ENV === "production" &&
  !process.env.NEXT_PHASE?.includes("build") &&
  !isTestHarness &&
  (!secret || secret.length < 32 || /change-me|test|demo|secret123/i.test(secret))
) {
  throw new Error(
    "BETTER_AUTH_SECRET must be a random value of at least 32 characters in production",
  );
}

// Fail fast: в проде без публичных URL и с дефолтными http://localhost
// auth-cookies и trustedOrigins указывают в никуда. No-op вне production,
// на фазе сборки и под VERSO_TEST_HARNESS=1.
assertProductionAuthConfig();

export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: "sqlite" }),
  // Границы длины пароля зафиксированы явно и совпадают с admin:create.
  emailAndPassword: {
    enabled: true,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: MAX_PASSWORD_LENGTH,
  },
  // В e2e (AUTH_RATELIMIT=off) отключаем троттлинг входов, иначе пачка
  // параллельных тестов упирается в 429 и падает flaky-таймаутами.
  rateLimit: { enabled: process.env.AUTH_RATELIMIT !== "off" },
  session: { expiresIn: 60 * 60 * 24 * 7 },
  trustedOrigins: [
    process.env.BETTER_AUTH_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    ...(process.env.TRUSTED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? []),
  ].filter((v): v is string => Boolean(v)),
  user: {
    additionalFields: {
      // Роль НЕ принимается от клиента (input: false) и по умолчанию VIEWER.
      // Повышение — только через user.setRole администратором.
      role: { type: "string", defaultValue: "VIEWER", required: false, input: false },
    },
  },
  databaseHooks: {
    user: {
      create: {
        // Выключатель подписки: безопасный дефолт — закрыто. Открывает только
        // явное ALLOW_SIGNUP=true/1. Проверка в before — до записи, поэтому
        // отклонённая попытка не оставляет строку в БД.
        before: async () => {
          assertSignupAllowed();
        },
        // HTTP-регистрация всегда даёт VIEWER; авто-повышения до ADMIN нет.
        // Bootstrap-админ создаётся серверно: `npm run admin:create`.
        after: async (user) => {
          try {
            await applySignupRolePolicy(prisma, user.id);
          } catch (e) {
            logError("[auth] applySignupRolePolicy failed", { err: serializeError(e) });
          }
        },
      },
    },
  },
});
