import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupDatabase, backupFileName, sqliteFileFromUrl } from "@/lib/db-backup";

const NOW = new Date("2026-03-04T05:06:07.008Z");
const dirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "verso-backup-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("sqliteFileFromUrl", () => {
  it("принимает только file:-URL и разрешает путь от cwd", () => {
    expect(sqliteFileFromUrl("file:./prisma/dev.db")).toBe(path.resolve("prisma/dev.db"));
    expect(() => sqliteFileFromUrl("postgres://localhost/db")).toThrow(/file:/);
    expect(() => sqliteFileFromUrl("file:")).toThrow(/пуст/);
  });
});

describe("backupFileName", () => {
  it("UTC-метка без двоеточий сортируется по времени", () => {
    expect(backupFileName(NOW)).toBe("verso-2026-03-04T05-06-07-008Z.db");
    expect(
      backupFileName(new Date("2026-03-04T05:06:08.000Z")) > backupFileName(NOW),
    ).toBe(true);
  });
});

describe("backupDatabase", () => {
  it("копирует живую БД в WAL вместе с ещё не перенесёнными страницами", async () => {
    const dir = tmpDir();
    const source = path.join(dir, "live.db");
    const db = new Database(source);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)");
    db.prepare("INSERT INTO t (value) VALUES (?)").run("in-wal");

    // Соединение не закрыто: бэкап обязан работать на живой БД.
    const out = await backupDatabase({
      databaseUrl: `file:${source}`,
      outDir: path.join(dir, "out"),
      now: NOW,
    });

    const copy = new Database(out, { readonly: true });
    try {
      expect(copy.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(copy.prepare("SELECT value FROM t").get()).toEqual({ value: "in-wal" });
    } finally {
      copy.close();
      db.close();
    }
    expect(path.basename(out)).toBe(backupFileName(NOW));
  });

  it("несуществующая БД -> ошибка, файл копии не создаётся", async () => {
    const dir = tmpDir();
    const outDir = path.join(dir, "out");
    await expect(
      backupDatabase({
        databaseUrl: `file:${path.join(dir, "nope.db")}`,
        outDir,
        now: NOW,
      }),
    ).rejects.toThrow();
    expect(fs.existsSync(path.join(outDir, backupFileName(NOW)))).toBe(false);
  });
});
