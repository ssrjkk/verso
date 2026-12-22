import { test, expect } from "@playwright/test";

test("v1 without key -> 401 JSON", async ({ request }) => {
  const r = await request.get("/api/v1/posts");
  expect(r.status()).toBe(401);
  expect(await r.json()).toEqual({ error: "Unauthorized" });
});

test("health -> 200 ok with no-store", async ({ request }) => {
  const r = await request.get("/api/health");
  expect(r.status()).toBe(200);
  expect(r.headers()["cache-control"]).toBe("no-store");
  expect(await r.json()).toEqual({ status: "ok", checks: { database: "ok" } });
});

test("sitemap -> 200 xml", async ({ request }) => {
  const r = await request.get("/api/sitemap.xml");
  expect(r.status()).toBe(200);
  expect(r.headers()["content-type"]).toContain("xml");
  expect(await r.text()).toContain("<urlset");
});

test("upload without session -> 403", async ({ request }) => {
  const r = await request.post("/api/upload", {
    multipart: {
      file: { name: "t.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) },
    },
  });
  expect(r.status()).toBe(403);
});

test("security headers -> базовый контракт", async ({ request }) => {
  const r = await request.get("/");
  expect(r.status()).toBe(200);

  const headers = r.headers();
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
  expect(headers["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=()");
  expect(headers["x-powered-by"]).toBeUndefined();

  const csp = headers["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self' 'unsafe-inline'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain("form-action 'self'");
  expect(csp).toContain("frame-ancestors 'self'");
  expect(csp).not.toContain("'unsafe-eval'");
});
