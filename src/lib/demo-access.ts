/**
 * Демо-доступы и защита от запуска сида на проде.
 *
 * `npm run db:seed` создаёт пользователей с общеизвестным паролем. На
 * production-инстансе это мгновенный захват админки, поэтому сид требует
 * явного `SEED_ALLOW=1` (осознанное решение оператора), а форма входа
 * подставляет демо-креды только вне production.
 */
export const DEMO_ADMIN_EMAIL = "admin@verso.dev";
export const DEMO_PASSWORD = "Test12345!";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function publicHost(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return LOOPBACK_HOSTS.has(host) ? null : host;
  } catch {
    return null;
  }
}

export interface SeedEnv {
  NODE_ENV?: string;
  SEED_ALLOW?: string;
  BETTER_AUTH_URL?: string;
  NEXT_PUBLIC_APP_URL?: string;
}

/**
 * Сид разрешён без флага только на локальном стенде. Признаки боевого
 * инстанса: `NODE_ENV=production` или публичный (не-loopback) URL приложения.
 * Второй признак важен потому, что standalone-скрипт не получает
 * `NODE_ENV=production` автоматически: `npm run db:seed` на живом сервере с
 * реальным `.env` создал бы ADMIN с общеизвестным паролем.
 */
export function assertSeedAllowed(env: SeedEnv = process.env): void {
  if (env.SEED_ALLOW === "1") return;
  if (env.NODE_ENV === "production") {
    throw new Error(
      "Refusing to seed demo users in production. Set SEED_ALLOW=1 only for a throwaway instance.",
    );
  }
  const liveHost = publicHost(env.BETTER_AUTH_URL) ?? publicHost(env.NEXT_PUBLIC_APP_URL);
  if (liveHost) {
    throw new Error(
      `Refusing to seed demo users for public host ${liveHost}. Set SEED_ALLOW=1 only for a throwaway instance.`,
    );
  }
}

export function demoCredentials(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): { email: string; password: string } {
  if (nodeEnv === "production") return { email: "", password: "" };
  return { email: DEMO_ADMIN_EMAIL, password: DEMO_PASSWORD };
}
