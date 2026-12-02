import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * §6.3 «XSS / no dangerouslySetInnerHTML proof» — проверка по исходникам.
 *
 * Поведенческий тест («payload хранится как есть») не доказывает отсутствие XSS:
 * запись может быть чистой, а рендер — слитым в `__html`. Поэтому здесь ровно то,
 * что делает XSS возможным: sink. Правило сформулировано так, чтобы оно выживало
 * после наших правок и ловило чужие:
 *
 *  1. код intake не содержит ни одного sink вообще;
 *  2. если sink появляется в `src`, он обязан быть статической константой
 *     (`JSON.stringify(CONST)` — литерал модуля, не данные запроса) и не может
 *     лежать в авторизованных поверхностях CMS (`(dashboard)`, `src/server`).
 *
 * Единственный текущий sink — JSON-LD на лендинге (`src/app/page.tsx`), он был в
 * репо до forms_intake и данных пользователя не видит.
 */

const SRC = path.join(process.cwd(), "src");
const SINK = /dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|\beval\(|document\.write/;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = walk(SRC);
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/");

describe("XSS-доказательство по исходникам intake (§6.3)", () => {
  it("файлы intake существуют и читаются", () => {
    // Мёртвая проверка «ноль находок в пустом списке» ничего не доказывает,
    // поэтому список целим явно и требуем, чтобы файлы были на месте.
    const targets = ["app/api/public/forms/[id]/route.ts"];
    for (const target of targets) {
      expect(fs.existsSync(path.join(SRC, target)), `нет файла ${target}`).toBe(true);
    }
  });

  it("в коде intake нет ни одного HTML-sink", () => {
    const intake = files.filter((file) => /api\/public\/forms/.test(rel(file)));
    expect(intake.length).toBeGreaterThan(0);
    for (const file of intake) {
      const source = fs.readFileSync(file, "utf8");
      expect(SINK.test(source), `sink в ${rel(file)}`).toBe(false);
    }
  });

  it("каждый __html во всём src — статическая константа, а не данные запроса", () => {
    const sinks: string[] = [];
    const offenders: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(/__html:\s*([^}]+?)\s*\}\}/g)) {
        const value = match[1];
        sinks.push(`${rel(file)}: ${value}`);
        const staticJsonLd = /^JSON\.stringify\([A-Z][A-Z0-9_]*\)$/.test(value);
        const interpolated =
          value.includes("${") || value.includes("req.") || /params|searchParams|data\b/i.test(value);
        if (!staticJsonLd || interpolated) offenders.push(`${rel(file)}: __html: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
    // Перепись обязательна: без неё тест вырождался бы в «ноль находок = успех»,
    // а это то же самое, что молча выключить проверку.
    expect(sinks).toEqual(["app/page.tsx: JSON.stringify(SOFTWARE_JSON_LD)"]);
  });

  it("авторизованные поверхности CMS не рендерят сырой HTML", () => {
    const cms = files.filter((file) => {
      const r = rel(file);
      return r.startsWith("(dashboard)/") || r.startsWith("server/");
    });
    expect(cms.length).toBeGreaterThan(0);
    const dirty = cms.filter((file) => SINK.test(fs.readFileSync(file, "utf8")));
    expect(dirty.map(rel)).toEqual([]);
  });
});
