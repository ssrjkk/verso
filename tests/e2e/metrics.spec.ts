import { test, expect } from "@playwright/test";

// CRON_SECRET задан в playwright.config env; маршрут закрыт тем же секретом,
// что cron: без него 503, с чужим токеном 401.
const SECRET = "e2e-cron-secret";

test.describe("GET /api/metrics", () => {
  test("без Bearer 401, с чужим 401, с CRON_SECRET 200 Prometheus", async ({ request }) => {
    expect((await request.get("/api/metrics")).status()).toBe(401);
    expect(
      (await request.get("/api/metrics", { headers: { authorization: "Bearer nope" } })).status(),
    ).toBe(401);

    const ok = await request.get("/api/metrics", {
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect(ok.status()).toBe(200);
    expect(ok.headers()["content-type"]).toBe("text/plain; version=0.0.4; charset=utf-8");
    expect(ok.headers()["cache-control"]).toBe("no-store");

    const text = await ok.text();
    expect(text).toContain("# TYPE verso_entries gauge");
    expect(text).toMatch(/^verso_entries\{status="(DRAFT|PUBLISHED)"\} \d+$/m);
    expect(text).toMatch(/^verso_webhook_overdue_seconds \d+$/m);
    expect(text).toMatch(/^verso_uptime_seconds \d+$/m);
  });
});
