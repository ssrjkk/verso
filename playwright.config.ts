import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  // Случайно закоммиченный .only не должен молча выключать остальные тесты.
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://localhost:3100",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node tests/e2e/serve.mjs",
    port: 3100,
    // e2e.db пересоздаётся только при старте serve.mjs: переиспользованный
    // локальный сервер оставил бы данные прошлого прогона.
    reuseExistingServer: false,
    timeout: 420 * 1000,
    env: {
      DATABASE_URL: "file:./prisma/e2e.db",
      AUTH_RATELIMIT: "off",
      // e2e-спеки проверяют регистрацию VIEWER через HTTP; в проде дефолт закрыт.
      ALLOW_SIGNUP: "true",
      // Явный тестовый харнесс: отключает проверку стойкости секрета,
      // но не маскируется под настройку rate-limit.
      VERSO_TEST_HARNESS: "1",
      // Демо-сид разрешён только этому throwaway-инстансу.
      SEED_ALLOW: "1",
      // Разрешает e2e-эхо на 127.0.0.1; в проде с этим флагом процесс падает.
      WEBHOOK_ALLOW_PRIVATE: "1",
      BETTER_AUTH_SECRET: "e2e-test-secret-32-chars-minimum!!",
      BETTER_AUTH_URL: "http://localhost:3100",
      NEXT_PUBLIC_APP_URL: "http://localhost:3100",
      // Cron-маршруты настроены: отказ обязан быть 401, а не размытым
      // «401 или 503». Случай ненастроенного секрета (503) покрыт
      // tests/unit/cron-auth.test.ts и tests/api/cron-route.test.ts.
      CRON_SECRET: "e2e-cron-secret",
    },
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    // workers: 1 — все тесты делят e2e.db и public/uploads, параллель даёт гонки.
    { name: "chromium", dependencies: ["setup"], use: { ...devices["Desktop Chrome"] } },
  ],
  workers: 1,
});
