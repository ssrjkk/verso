import { describe, expect, it } from "vitest";
import {
  escapePrometheusLabel,
  renderPrometheusMetrics,
  type MetricsSnapshot,
} from "@/lib/metrics";

function snapshot(overrides: Partial<MetricsSnapshot> = {}): MetricsSnapshot {
  return {
    entriesByStatus: { DRAFT: 2, PUBLISHED: 1 },
    deliveriesByStatus: { PENDING: 3, FAILED: 1 },
    webhookOverdueSeconds: 0,
    submissions: 4,
    mediaAssets: 5,
    mediaBytes: 1234,
    uptimeSeconds: 99,
    ...overrides,
  };
}

describe("escapePrometheusLabel", () => {
  it("экранирует обратный слэш, кавычки и перевод строки", () => {
    expect(escapePrometheusLabel('a\\b"c\nd')).toBe('a\\\\b\\"c\\nd');
  });
});

describe("renderPrometheusMetrics", () => {
  it("отдаёт известные статусы с нулями и добавляет неизвестные", () => {
    const text = renderPrometheusMetrics(
      snapshot({ entriesByStatus: { DRAFT: 2, LEGACY: 7 } }),
    );
    expect(text).toContain("# TYPE verso_entries gauge");
    expect(text).toContain('verso_entries{status="DRAFT"} 2');
    expect(text).toContain('verso_entries{status="IN_REVIEW"} 0');
    expect(text).toContain('verso_entries{status="ARCHIVED"} 0');
    expect(text).toContain('verso_entries{status="LEGACY"} 7');
    // Неизвестный статус идёт после известных (предсказуемый порядок).
    expect(text.indexOf('status="LEGACY"')).toBeGreaterThan(text.indexOf('status="ARCHIVED"'));
  });

  it("метрики доставок и скалярные gauge'ы", () => {
    const text = renderPrometheusMetrics(
      snapshot({
        deliveriesByStatus: { PENDING: 3, FAILED: 1 },
        webhookOverdueSeconds: 90,
        submissions: 4,
        mediaAssets: 5,
        mediaBytes: 1234,
        uptimeSeconds: 99,
      }),
    );
    expect(text).toContain('verso_webhook_deliveries{status="PENDING"} 3');
    expect(text).toContain('verso_webhook_deliveries{status="DELIVERING"} 0');
    expect(text).toContain('verso_webhook_deliveries{status="FAILED"} 1');
    expect(text).toContain("verso_webhook_overdue_seconds 90");
    expect(text).toContain("verso_submissions 4");
    expect(text).toContain("verso_media_assets 5");
    expect(text).toContain("verso_media_bytes 1234");
    expect(text).toContain("verso_uptime_seconds 99");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("каждая метрика объявлена один раз с HELP и TYPE", () => {
    const text = renderPrometheusMetrics(snapshot({ entriesByStatus: { WEIRD: 1 } }));
    for (const name of [
      "verso_entries",
      "verso_webhook_deliveries",
      "verso_webhook_overdue_seconds",
      "verso_submissions",
      "verso_media_assets",
      "verso_media_bytes",
      "verso_uptime_seconds",
    ]) {
      expect(text.match(new RegExp(`# HELP ${name} `, "g"))).toHaveLength(1);
      expect(text.match(new RegExp(`# TYPE ${name} `, "g"))).toHaveLength(1);
    }
  });

  it("экранирует метку статуса", () => {
    const text = renderPrometheusMetrics(snapshot({ entriesByStatus: { 'a"b\\c\nd': 1 } }));
    expect(text).toContain('verso_entries{status="a\\"b\\\\c\\nd"} 1');
  });
});
