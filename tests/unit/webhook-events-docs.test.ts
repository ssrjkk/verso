import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * §6.3: документация не должна расходиться с кодом, который появился в forms_intake.
 *
 * Источник правды — сам код, а не строка, переписанная в тест: список событий
 * импортируется из `WEBHOOK_EVENTS`, поэтому добавление четвертого события без
 * правки README снова сделает гейт красным. Тест читает репо-файлы, а не
 * собранный сайт: расхождение видно там, где его исправляют.
 *
 * Проверка двусторонняя: без переписи (`length > 0`, существование роута) она
 * вырождалась бы в «ноль находок = успех».
 */

const ROOT = process.cwd();
const DOCS = ["README.md", "README.ru.md"];
const INTAKE_ROUTE = path.join("src", "app", "api", "public", "forms", "[id]", "route.ts");

function readDoc(file: string) {
  return fs.readFileSync(path.join(ROOT, file), "utf8");
}

describe("документация intake не расходится с кодом", () => {
  it("каждое событие WEBHOOK_EVENTS названо в обоих README", async () => {
    const { WEBHOOK_EVENTS } = await import("@/lib/webhook-outbox");
    expect(WEBHOOK_EVENTS.length).toBeGreaterThan(0);

    for (const file of DOCS) {
      const doc = readDoc(file);
      for (const event of WEBHOOK_EVENTS) {
        expect(doc, `${file}: событие «${event}» не документировано`).toContain(event);
      }
    }
  });

  it("публичный intake-роут объявлен в обоих README", () => {
    expect(fs.existsSync(path.join(ROOT, INTAKE_ROUTE)), `нет файла ${INTAKE_ROUTE}`).toBe(true);
    for (const file of DOCS) {
      expect(readDoc(file), `${file}: нет описания /api/public/forms`).toContain("/api/public/forms");
    }
  });
});
