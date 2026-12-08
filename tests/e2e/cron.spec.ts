import { test, expect } from "@playwright/test";

test.use({ storageState: "tests/e2e/.auth/admin.json" });

// Cron-триггеры в настроенном харнессе (CRON_SECRET задан в playwright.config):
// отказ строго 401, публикация и доставка не происходят. Размытый
// «[401, 503]» прощал и маршрут без авторизации вовсе — 503 здесь означает
// только «секрет не настроен», а он настроен.
// Положительный вызов не дёргаем: у него единственный побочный эффект —
// реальная публикация/доставка в общую e2e.db, что ломает другие сценарии.
// Принятие валидного секрета покрыто tests/api/cron-route.test.ts и
// tests/api/cron-webhooks-route.test.ts.
test("cron-маршруты отклоняют неавторизованные вызовы", async ({ page }) => {
  const cases: Record<string, string>[] = [
    {},
    { authorization: "Bearer wrong-secret" },
    { authorization: "Bearer " },
    { authorization: "wrong-secret" },
  ];
  for (const route of ["publish-due", "webhooks"]) {
    for (const headers of cases) {
      const res = await page.request.post(`/api/cron/${route}`, { headers });
      expect(res.status(), `статус ${route} для ${JSON.stringify(headers)}`).toBe(401);
      const body = (await res.json()) as { error?: string; published?: unknown };
      expect(body.error, "тело объясняет отказ").toBeTruthy();
      expect(body.published, "ничего не опубликовано").toBeUndefined();
    }
  }
});
