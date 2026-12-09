import type { PrismaClient } from "@prisma/client";
import { enqueueWebhooks, kickWebhookDrain } from "@/lib/webhook-outbox";
import { buildEntrySnapshot } from "@/lib/entry-snapshot";

/**
 * Публикация записей по расписанию.
 *
 * Одна транзакция на пачку: SCHEDULED → PUBLISHED + publishedAt + ревизия.
 * Флип условный (`updateMany` с фильтром по статусу и дате): параллельный
 * прогон видит уже PUBLISHED и пропускает запись — ровно одна ревизия.
 * Повторный прогон ничего не находит — идемпотентность бесплатно.
 * Снапшот строится общим `buildEntrySnapshot` (скаляры + блоки + теги):
 * relations вырезаются, поэтому откат на эту ревизию восстанавливает
 * ровно то состояние, которое было на момент публикации.
 *
 * Вебхуки `entry.published` ставятся в outbox в той же транзакции, что и
 * публикация; сеть — отдельным drain после коммита. Время — явный параметр:
 * тесты фиксируют `now`, в проде передаётся `new Date()` (UTC, ISO-8601
 * в SQLite).
 */
// Писатель в SQLite один, а на каждую публикацию приходится update + revision +
// activityLog + строка outbox. Один «опубликуй всё просроченное» на бэклоге в
// десятки тысяч записей = одна длинная транзакция, которая кладёт CMS на всё
// время разбора. Тик берёт пачку, остаток видно в `remaining`, следующий тик
// продолжает. Число зафиксировано тестом (tests/unit/publish-due-batch.test.ts).
export const PUBLISH_DUE_BATCH = 200;

export type PublishDueResult = { ids: string[]; remaining: number };

export async function publishDue(
  prisma: PrismaClient,
  now: Date = new Date(),
  limit: number = PUBLISH_DUE_BATCH,
): Promise<PublishDueResult> {
  // Ноль, NaN и отрицательное не могут означать «вся очередь».
  const take = Math.min(Math.max(1, Math.trunc(limit) || 1), PUBLISH_DUE_BATCH);
  const dueWhere = { status: "SCHEDULED" as const, scheduledFor: { lte: now } };
  const published = await prisma.$transaction(async (tx) => {
    const due = await tx.entry.findMany({
      where: dueWhere,
      include: { blocks: true, tags: { include: { tag: true } } },
      orderBy: { scheduledFor: "asc" },
      take,
    });
    const ids: string[] = [];
    for (const e of due) {
      // Первая публикация ставит now, повторная сохраняет исходную дату — тот же
      // инвариант, что entry.ts:281 и entry.ts:343 (`publishedAt ?? new Date()`).
      const publishedAt = e.publishedAt ?? now;
      const flipped = await tx.entry.updateMany({
        where: { id: e.id, status: "SCHEDULED", scheduledFor: { lte: now } },
        data: { status: "PUBLISHED", publishedAt },
      });
      if (flipped.count !== 1) continue;
      const count = await tx.revision.count({ where: { entryId: e.id } });
      const tagNames = (e.tags ?? []).flatMap((t) => (t.tag?.name ? [t.tag.name] : []));
      await tx.revision.create({
        data: {
          entryId: e.id,
          version: count + 1,
          snapshotJson: buildEntrySnapshot(
            { ...e, status: "PUBLISHED", publishedAt },
            e.blocks,
            tagNames,
          ),
          changeNote: "Публикация по расписанию",
          // Ревизия системная по триггеру, авторство — владелец записи.
          authorId: e.authorId,
        },
      });
      // Тот же аудит-след, что и у ручной публикации: лента активности
      // не должна терять записи, опубликованные планировщиком.
      await tx.activityLog.create({
        data: {
          entryId: e.id,
          userId: e.authorId,
          action: "PUBLISHED",
          comment: "Публикация по расписанию",
        },
      });
      // Payload — та же форма, что у entry.publish: скаляры + блоки + теги.
      await enqueueWebhooks(tx, "entry.published", {
        ...e,
        status: "PUBLISHED",
        publishedAt,
      });
      ids.push(e.id);
    }
    if (ids.length === 0 && due.length === 0) return { ids: [], remaining: 0 };
    // Очередь считается после записей этого тика, а не до: remaining обязан
    // отвечать на вопрос «сколько ещё ждать», а не «сколько было в начале».
    const remaining = await tx.entry.count({ where: dueWhere });
    return { ids, remaining };
  });

  if (published.ids.length > 0) kickWebhookDrain(prisma);
  return published;
}
