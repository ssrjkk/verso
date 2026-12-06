import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    environment: "node",
    // Vitest 5 включает clearMocks по умолчанию. Часть тестов проверяет
    // вызовы, сделанные при импорте модуля, поэтому сохраняем поведение 4.x.
    clearMocks: false,
    // 8 логических ядер на dev-машине; при 7 воркерах тяжёлые page-тесты
    // не успевали прислать «started» за 90 с под нагрузкой coverage.
    // На CI обычно 2 ядра — меньше воркеров, чтобы не ловить тот же таймаут.
    maxWorkers: process.env.CI ? 2 : 4,
    coverage: {
      provider: "v8",
      reporter: ["text", "text-summary", "json-summary", "html"],
      // UI-страницы и компоненты проверяются Playwright/e2e. Unit-coverage
      // держит высокую планку для серверного слоя, где ошибки дороже всего.
      include: [
        "src/lib/**/*.{ts,tsx}",
        "src/server/**/*.{ts,tsx}",
        "src/app/api/**/route.ts",
        "src/proxy.ts",
      ],
      exclude: ["src/**/*.d.ts"],
      thresholds: {
        statements: 85,
        branches: 80,
        functions: 85,
        lines: 85,
      },
    },
  },
});
