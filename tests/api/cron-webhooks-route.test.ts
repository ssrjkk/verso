import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const lib = vi.hoisted(() => ({
  drain: vi.fn(),
  prune: vi.fn(),
  submissions: vi.fn(),
  prisma: { marker: "prisma" },
}));

vi.mock("@/lib/prisma", () => ({ prisma: lib.prisma }));
vi.mock("@/lib/webhook-outbox", () => ({
  drainWebhookDeliveries: lib.drain,
  maybePruneWebhookDeliveries: lib.prune,
}));
vi.mock("@/lib/submission-retention", () => ({
  maybePruneSubmissions: lib.submissions,
}));

import { POST } from "@/app/api/cron/webhooks/route";

const saved = process.env.CRON_SECRET;

function req(auth?: string) {
  return new NextRequest("http://localhost/api/cron/webhooks", {
    method: "POST",
    ...(auth ? { headers: { authorization: auth } } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "s3cr3t";
  lib.drain.mockResolvedValue({ claimed: 3, delivered: 2, retried: 1, failed: 0 });
  lib.prune.mockResolvedValue(4);
  lib.submissions.mockResolvedValue(0);
});

afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});

describe("POST /api/cron/webhooks", () => {
  it("без CRON_SECRET — fail closed (503), drain не запускается", async () => {
    delete process.env.CRON_SECRET;
    const res = await POST(req("Bearer anything"));
    expect(res.status).toBe(503);
    expect(lib.drain).not.toHaveBeenCalled();
    expect(lib.prune).not.toHaveBeenCalled();
  });

  it("чужой секрет — 401", async () => {
    const res = await POST(req("Bearer wrong"));
    expect(res.status).toBe(401);
    expect(lib.drain).not.toHaveBeenCalled();
  });

  it("верный секрет дренирует outbox и отдаёт счётчики вместе с prune", async () => {
    const res = await POST(req("Bearer s3cr3t"));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      claimed: 3,
      delivered: 2,
      retried: 1,
      failed: 0,
      pruned: 4,
      submissionsPruned: 0,
    });
    expect(lib.drain).toHaveBeenCalledWith(lib.prisma);
    expect(lib.prune).toHaveBeenCalledWith(lib.prisma);
    expect(lib.submissions).toHaveBeenCalledWith(lib.prisma);
  });

  it("ошибка drain не маскируется и не запускает prune", async () => {
    lib.drain.mockRejectedValue(new Error("db down"));
    await expect(POST(req("Bearer s3cr3t"))).rejects.toThrow("db down");
    expect(lib.prune).not.toHaveBeenCalled();
  });
});
