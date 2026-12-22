/**
 * Проверка публичных URL на боевом запуске.
 *
 * Better Auth без BETTER_AUTH_URL и NEXT_PUBLIC_APP_URL молча берёт
 * http://localhost:3000: в проде это ломает cookies/редиректы и доверяет
 * origin'ам, которых у инсталляции нет. Поэтому production-процесс (кроме
 * фазы сборки и явного тестового харнесса) обязан получить оба URL, а каждый
 * origin — быть чистым http(s)-origin'ом без пути, query и credentials;
 * не-loopback адреса обязаны идти по https.
 *
 * http на loopback разрешён: локальный `npm run build && npm run start` —
 * штатный способ проверить production-сборку без TLS-терминатора.
 */
export interface ProductionAuthEnv {
  NODE_ENV?: string;
  NEXT_PHASE?: string;
  VERSO_TEST_HARNESS?: string;
  BETTER_AUTH_URL?: string;
  NEXT_PUBLIC_APP_URL?: string;
  TRUSTED_ORIGINS?: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function parsePublicOrigin(name: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be a valid absolute URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must use http(s)`);
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${name} must be an origin without path, query or credentials`);
  }
  if (url.protocol !== "https:" && !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(`${name} must use https in production`);
  }
  return url.origin;
}

export function assertProductionAuthConfig(env: ProductionAuthEnv = process.env): void {
  if (
    env.NODE_ENV !== "production" ||
    env.NEXT_PHASE?.includes("build") ||
    env.VERSO_TEST_HARNESS === "1"
  ) {
    return;
  }

  const authUrl = env.BETTER_AUTH_URL?.trim();
  const appUrl = env.NEXT_PUBLIC_APP_URL?.trim();
  if (!authUrl || !appUrl) {
    throw new Error("BETTER_AUTH_URL and NEXT_PUBLIC_APP_URL must be set in production");
  }
  parsePublicOrigin("BETTER_AUTH_URL", authUrl);
  parsePublicOrigin("NEXT_PUBLIC_APP_URL", appUrl);

  const trusted = (env.TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const origin of trusted) {
    parsePublicOrigin("TRUSTED_ORIGINS", origin);
  }
}
