import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { cronAuthorized } from "@/lib/cron-auth";
import { logError, serializeError } from "@/lib/log";
import { renderPrometheusMetrics, WEBHOOK_DELIVERY_STATUSES } from "@/lib/metrics";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const QUEUED_STATUSES = WEBHOOK_DELIVERY_STATUSES.filter(
  (status) => status === "PENDING" || status === "DELIVERING",
);

/**
 * GET /api/metrics — операционные метрики для Prometheus/совместимого
 * скрейпера. Доступ только по `Authorization: Bearer <CRON_SECRET>`:
 * без настроенного секрета маршрут выключен (503, fail closed), с чужим —
 * 401. Ответ не кэшируется и не содержит текста ошибок БД.
 */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json(
      { error: "Metrics disabled" },
      { status: 503, headers: NO_STORE },
    );
  }
  if (!cronAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  try {
    const [entryGroups, deliveryGroups, oldestQueued, submissions, media] = await Promise.all([
      prisma.entry.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.webhookDelivery.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.webhookDelivery.aggregate({
        where: { status: { in: [...QUEUED_STATUSES] } },
        _min: { nextAttemptAt: true },
      }),
      prisma.submission.count(),
      prisma.mediaAsset.aggregate({
        _count: { _all: true },
        _sum: { sizeBytes: true },
      }),
    ]);

    const entriesByStatus: Record<string, number> = {};
    for (const group of entryGroups) entriesByStatus[group.status] = group._count._all;
    const deliveriesByStatus: Record<string, number> = {};
    for (const group of deliveryGroups) deliveriesByStatus[group.status] = group._count._all;

    const now = Date.now();
    const oldest = oldestQueued._min.nextAttemptAt;
    const overdueMs = oldest ? now - oldest.getTime() : 0;

    const body = renderPrometheusMetrics({
      entriesByStatus,
      deliveriesByStatus,
      webhookOverdueSeconds: Math.max(0, Math.floor(overdueMs / 1000)),
      submissions,
      mediaAssets: media._count._all,
      mediaBytes: media._sum.sizeBytes ?? 0,
      uptimeSeconds: Math.floor(process.uptime()),
    });

    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    logError("[api/metrics] snapshot failed", { err: serializeError(e) });
    return NextResponse.json(
      { error: "Metrics unavailable" },
      { status: 503, headers: NO_STORE },
    );
  }
}
