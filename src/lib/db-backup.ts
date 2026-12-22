import Database from "better-sqlite3";
import { mkdir } from "node:fs/promises";
import path from "node:path";

/**
 * Online-backup SQLite через API `better-sqlite3` (`.backup()`).
 *
 * Копирование файла на живой БД опаснее, чем кажется: WAL может содержать
 * ещё не перенесённые страницы, а запись во время копирования даёт
 * несогласованный снимок. `.backup()` использует страничный API SQLite и
 * работает при активных читателях и писателе, не блокируя CMS.
 *
 * `DATABASE_URL` принимает только `file:`-URL (SQLite); относительный путь
 * разрешается от cwd, как это делает Prisma.
 */

export function sqliteFileFromUrl(url: string): string {
  if (!url.startsWith("file:")) {
    throw new Error("DATABASE_URL должен быть file:-URL SQLite");
  }
  const file = url.slice("file:".length);
  if (!file.trim()) throw new Error("DATABASE_URL пуст");
  return path.resolve(file);
}

/** Имя копии с UTC-меткой: сортируется лексикографически по времени. */
export function backupFileName(now: Date = new Date()): string {
  return `verso-${now.toISOString().replace(/[:.]/g, "-")}.db`;
}

export async function backupDatabase(
  options: { databaseUrl?: string; outDir?: string; now?: Date } = {},
): Promise<string> {
  const source = sqliteFileFromUrl(
    options.databaseUrl ?? process.env.DATABASE_URL ?? "file:./prisma/dev.db",
  );
  const outDir = path.resolve(options.outDir ?? "backups");
  await mkdir(outDir, { recursive: true });
  const destination = path.join(outDir, backupFileName(options.now));

  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destination);
  } finally {
    db.close();
  }
  return destination;
}
