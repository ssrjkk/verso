import "dotenv/config";
import { backupDatabase } from "../src/lib/db-backup";

/**
 * `npm run db:backup` — согласованная копия SQLite без остановки приложения.
 *
 * Запуск:
 *   npm run db:backup
 *   npm run db:backup -- --out D:\backups\verso
 *
 * Восстановление: остановить приложение, положить копию на место
 * `DATABASE_URL` (и удалить старые `-wal`/`-shm`), запустить снова.
 */

function parseOut(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out") {
      const value = argv[i + 1];
      if (!value) throw new Error("Не указано значение для --out");
      return value;
    }
    if (argv[i].startsWith("--out=")) return argv[i].slice("--out=".length);
  }
  return undefined;
}

async function main(): Promise<number> {
  try {
    const outDir = parseOut(process.argv.slice(2));
    const file = await backupDatabase({ outDir });
    process.stdout.write(`backup: ${file}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  },
);
