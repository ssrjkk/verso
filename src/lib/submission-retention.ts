import type { PrismaClient } from "@prisma/client";

/**
 * Retention публичных заявок (`Submission`).
 *
 * В отличие от терминальных доставок вебхуков это бизнес-данные (лиды), поэтому
 * очистка по умолчанию выключена: `FORM_SUBMISSION_RETENTION_DAYS` не задан
 * или `0` — хранить бессрочно. Положительное значение задаёт срок в днях;
 * очистка идёт не чаще раза в 6 часов на процесс, как у вебхуков.
 *
 * `pruneSubmissions` удаляет строки старше срока по `createdAt`
 * (индекс `(formId, createdAt)` используется только для формы; глобальный
 * проход по `createdAt` — это DELETE с фильтром, для self-hosted объёмов
 * приемлемо).
 */

export const DEFAULT_SUBMISSION_RETENTION_DAYS = 0;
const PRUNE_INTERVAL_MS = 6 * 60 * 60_000;

export function submissionRetentionDays(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_SUBMISSION_RETENTION_DAYS;
  const value = Number(raw);
  if (Number.isFinite(value) && value >= 0) return Math.floor(value);
  return DEFAULT_SUBMISSION_RETENTION_DAYS;
}

export async function pruneSubmissions(
  prisma: PrismaClient,
  options: { now?: Date; retentionDays?: number } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const retentionDays =
    options.retentionDays ?? submissionRetentionDays(process.env.FORM_SUBMISSION_RETENTION_DAYS);
  if (retentionDays <= 0) return 0;
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const result = await prisma.submission.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  return result.count;
}

let lastPruneAt = Number.NEGATIVE_INFINITY;

/** Чистит заявки не чаще раза в 6 часов на процесс; ошибка не сдвигает троттл. */
export async function maybePruneSubmissions(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<number> {
  if (now.getTime() - lastPruneAt < PRUNE_INTERVAL_MS) return 0;
  const pruned = await pruneSubmissions(prisma, { now });
  lastPruneAt = now.getTime();
  return pruned;
}
