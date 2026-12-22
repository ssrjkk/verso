import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => ({
  entry: { groupBy: vi.fn() },
  webhookDelivery: { groupBy: vi.fn(), aggregate: vi.fn() },
  submission: { count: vi.fn() },
  mediaAsset: { aggregate: vi.fn() },
}));
const log = vi.hoisted(() => ({
  logError: vi.fn(),
  serializeError: vi.fn((e: unknown) => String(e)),
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/log", () => log);

import { GET } from "@/app/api/metrics/route";

const savedSecret = process.env.CRON_SECRET;

function req(authorization?: string) {
  const headers = new Headers();
  if (authorization) headers.set("authorization", authorization);
  return new NextRequest("http://localhost/api/metrics", { headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "metrics-secret";
  db.entry.groupBy.mockResolvedValue([{ status: "DRAFT", _count: { _all: 2 } }]);
  db.webhookDelivery.groupBy.mockResolvedValue([{ status: "PENDING", _count: { _all: 1 } }]);
  db.webhookDelivery.aggregate.mockResolvedValue({
    _min: { nextAttemptAt: new Date(Date.parse("2026-01-01T00:00:00.000Z") - 90_000) },
  });
  db.submission.count.mockResolvedValue(4);
  db.mediaAsset.aggregate.mockResolvedValue({
    _count: { _all: 3 },
    _sum: { sizeBytes: 2048 },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (savedSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedSecret;
});

describe("GET /api/metrics", () => {
  it("без CRON_SECRET выключен (503, fail closed) и не трогает БД", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req("Bearer anything"));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(db.entry.groupBy).not.toHaveBeenCalled();
  });

  it("без/с чужим Bearer — 401 и не трогает БД", async () => {
    for (const auth of [undefined, "Bearer wrong", "Basic metrics-secret"]) {
      const res = await GET(req(auth));
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(db.entry.groupBy).not.toHaveBeenCalled();
  });

  it("с верным секретом отдаёт Prometheus-текст и считает overdue", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:00:00.000Z"));
    vi.spyOn(process, "uptime").mockReturnValue(42.9);

    const res = await GET(req("Bearer metrics-secret"));
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "text/plain; version=0.0.4; charset=utf-8",
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toContain('verso_entries{status="DRAFT"} 2');
    expect(body).toContain('verso_entries{status="PUBLISHED"} 0');
    expect(body).toContain('verso_webhook_deliveries{status="PENDING"} 1');
    expect(body).toContain("verso_webhook_overdue_seconds 90");
    expect(body).toContain("verso_submissions 4");
    expect(body).toContain("verso_media_assets 3");
    expect(body).toContain("verso_media_bytes 2048");
    expect(body).toContain("verso_uptime_seconds 42");
    expect(db.webhookDelivery.aggregate).toHaveBeenCalledWith({
      where: { status: { in: ["PENDING", "DELIVERING"] } },
      _min: { nextAttemptAt: true },
    });
  });

  it("пустая очередь и media sum=null дают нули, а не NaN", async () => {
    db.webhookDelivery.aggregate.mockResolvedValue({ _min: { nextAttemptAt: null } });
    db.mediaAsset.aggregate.mockResolvedValue({ _count: { _all: 0 }, _sum: { sizeBytes: null } });

    const res = await GET(req("Bearer metrics-secret"));
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(body).toContain("verso_webhook_overdue_seconds 0");
    expect(body).toContain("verso_media_bytes 0");
    expect(body).not.toContain("NaN");
  });

  it("будущий nextAttemptAt не даёт отрицательного overdue", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:00:00.000Z"));
    db.webhookDelivery.aggregate.mockResolvedValue({
      _min: { nextAttemptAt: new Date(Date.parse("2026-01-01T00:05:00.000Z")) },
    });

    const body = await (await GET(req("Bearer metrics-secret"))).text();
    expect(body).toContain("verso_webhook_overdue_seconds 0");
  });

  it("ошибка БД -> 503 без деталей и с записью в лог", async () => {
    db.entry.groupBy.mockRejectedValue(new Error("db down: /secret/path"));

    const res = await GET(req("Bearer metrics-secret"));
    const body = (await res.json()) as unknown;

    expect(res.status).toBe(503);
    expect(body).toEqual({ error: "Metrics unavailable" });
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(log.logError).toHaveBeenCalledWith(
      "[api/metrics] snapshot failed",
      expect.objectContaining({ err: expect.stringContaining("db down") }),
    );
  });
});
