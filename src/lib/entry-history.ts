import type { Prisma } from "@prisma/client";
import { buildEntrySnapshot } from "@/lib/entry-snapshot";

type HistoryDb = Pick<Prisma.TransactionClient, "entry" | "revision" | "activityLog">;
type SnapshotSource = {
  id: string;
  blocks?: readonly object[];
  tags?: readonly { tag?: { name: string } | null }[];
};

/** All creation channels must write the initial history in the same transaction. */
export async function createEntryWithHistory(
  tx: HistoryDb,
  data: Prisma.EntryUncheckedCreateInput,
  changeNote: string,
  comment: (title: string) => string,
) {
  const entry = await tx.entry.create({ data });
  await tx.revision.create({
    data: {
      entryId: entry.id,
      version: 1,
      snapshotJson: buildEntrySnapshot(entry),
      changeNote,
      authorId: data.authorId,
    },
  });
  await tx.activityLog.create({
    data: {
      entryId: entry.id,
      userId: data.authorId,
      action: "CREATED",
      comment: comment(entry.title),
    },
  });
  return entry;
}

/** Keep snapshots consistent across editor, block builder and scheduled publishing. */
export async function recordEntryRevision<T extends SnapshotSource>(
  tx: Pick<HistoryDb, "revision">,
  entry: T,
  authorId: string,
  changeNote: string,
) {
  const count = await tx.revision.count({ where: { entryId: entry.id } });
  return tx.revision.create({
    data: {
      entryId: entry.id,
      version: count + 1,
      snapshotJson: buildEntrySnapshot(
        entry,
        entry.blocks ?? [],
        (entry.tags ?? []).flatMap((t) => (t.tag?.name ? [t.tag.name] : [])),
      ),
      changeNote,
      authorId,
    },
  });
}
