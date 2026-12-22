import { ENTRY_STATUSES } from "@/lib/entry-status";

/**
 * Операционные метрики в текстовом формате Prometheus.
 *
 * Метрики читают только состояние БД и процесса, без кардинальности по
 * пользователям/IP/URL: каждый набор значений — фиксированный список статусов
 * плюс несколько сводных gauge'ов. Это позволяет скрейпить `/api/metrics` без
 * роста числа временных рядов и без утечки содержимого записей.
 */
export const WEBHOOK_DELIVERY_STATUSES = [
  "PENDING",
  "DELIVERING",
  "DELIVERED",
  "FAILED",
] as const;

export interface MetricsSnapshot {
  entriesByStatus: Record<string, number>;
  deliveriesByStatus: Record<string, number>;
  /** Возраст самого просроченного PENDING/DELIVERING (0, если очередь пуста/не просрочена). */
  webhookOverdueSeconds: number;
  submissions: number;
  mediaAssets: number;
  mediaBytes: number;
  uptimeSeconds: number;
}

export function escapePrometheusLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function orderedStatuses(known: readonly string[], actual: Record<string, number>): string[] {
  const extra = Object.keys(actual)
    .filter((status) => !known.includes(status))
    .sort();
  return [...known, ...extra];
}

function metricLines(
  name: string,
  help: string,
  type: "gauge" | "counter",
  samples: Array<{ labels?: Record<string, string>; value: number }>,
): string[] {
  const lines = [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} ${type}`,
  ];
  for (const sample of samples) {
    const labels = sample.labels
      ? `{${Object.entries(sample.labels)
          .map(([key, value]) => `${key}="${escapePrometheusLabel(value)}"`)
          .join(",")}}`
      : "";
    lines.push(`${name}${labels} ${sample.value}`);
  }
  return lines;
}

export function renderPrometheusMetrics(snapshot: MetricsSnapshot): string {
  const lines: string[] = [];
  lines.push(
    ...metricLines(
      "verso_entries",
      "Current number of entries by status.",
      "gauge",
      orderedStatuses(ENTRY_STATUSES, snapshot.entriesByStatus).map((status) => ({
        labels: { status },
        value: snapshot.entriesByStatus[status] ?? 0,
      })),
    ),
  );
  lines.push(
    ...metricLines(
      "verso_webhook_deliveries",
      "Current number of webhook deliveries by status.",
      "gauge",
      orderedStatuses(WEBHOOK_DELIVERY_STATUSES, snapshot.deliveriesByStatus).map(
        (status) => ({
          labels: { status },
          value: snapshot.deliveriesByStatus[status] ?? 0,
        }),
      ),
    ),
  );
  lines.push(
    ...metricLines(
      "verso_webhook_overdue_seconds",
      "Seconds the oldest due PENDING/DELIVERING webhook delivery is overdue (0 if none).",
      "gauge",
      [{ value: snapshot.webhookOverdueSeconds }],
    ),
  );
  lines.push(
    ...metricLines(
      "verso_submissions",
      "Current number of stored public form submissions.",
      "gauge",
      [{ value: snapshot.submissions }],
    ),
  );
  lines.push(
    ...metricLines(
      "verso_media_assets",
      "Current number of uploaded media assets.",
      "gauge",
      [{ value: snapshot.mediaAssets }],
    ),
  );
  lines.push(
    ...metricLines(
      "verso_media_bytes",
      "Total size in bytes of uploaded media assets.",
      "gauge",
      [{ value: snapshot.mediaBytes }],
    ),
  );
  lines.push(
    ...metricLines(
      "verso_uptime_seconds",
      "Process uptime in seconds.",
      "gauge",
      [{ value: snapshot.uptimeSeconds }],
    ),
  );
  return `${lines.join("\n")}\n`;
}
