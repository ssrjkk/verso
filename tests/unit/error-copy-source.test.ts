import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Гейт V20: у текста об ошибке на экране один барьер — errorReason
 * (src/lib/trpc-error.ts). Наивный `err.message` печатает то, что кладёт в
 * message сам tRPC: сериализованный список zod-ошибок
 * (`[\n {\n "code": "custom",\n "path": [\n "ogImageUrl"]…`), — замер V20 в
 * .evidence/v20-measure.log. Такие дампы жили в 31 месте интерфейса, и каждое
 * следующее «просто показать ошибку» воспроизводило дефект, поэтому проверка
 * строится по исходникам: в клиентском файле читать `.message` разрешено только
 * у объектов, чей текст написан человеком.
 */

const SRC = path.join(process.cwd(), "src");
// `check`/`schemaCheck` — ответ checkCollectionSchema (русская фраза),
// `issue` — элемент client-схемы в EntryForm. Всё остальное — ошибка запроса.
const HUMAN_OWNED = new Set(["check", "schemaCheck", "issue"]);
const MESSAGE_READ = /(?<![A-Za-z0-9_$])([A-Za-z_$][\w$]*)\??\.message\b/g;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const allFiles = walk(SRC);
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/");
// «Клиентский» = модуль исполняется в браузере: у страницы/компонента есть
// директива "use client". Серверные роуты и lib без неё не в счёт: там .message
// уходит в журнал доставки вебхуков, а не на экран.
const clientFiles = allFiles.filter((f) => /^["']use client["']/.test(fs.readFileSync(f, "utf8").trimStart()));

const dumps = (source: string) =>
  [...source.matchAll(MESSAGE_READ)]
    .map((m) => m[1])
    .filter((owner) => !HUMAN_OWNED.has(owner));

describe("гейт: обход клиентских исходников", () => {
  it("действительно видит поверхности с ошибками", () => {
    expect(allFiles.length).toBeGreaterThan(50);
    expect(clientFiles.length).toBeGreaterThan(10);
    const seen = clientFiles.map(rel);
    for (const must of [
      "app/(dashboard)/entries/[id]/page.tsx",
      "app/(dashboard)/settings/page.tsx",
      "app/(dashboard)/seo/page.tsx",
      "components/entries/EntryForm.tsx",
    ]) {
      expect(seen, must).toContain(must);
    }
  });
});

describe("гейт: детектор дампа", () => {
  it("ловит чтение .message у ошибки запроса (самопроверка)", () => {
    expect(dumps("{listQuery.error.message}")).toEqual(["error"]);
    expect(dumps("`Не удалось: ${tasksQuery.error?.message}`")).toEqual(["error"]);
    expect(dumps("setError(listErrorInfo.message)")).toEqual(["listErrorInfo"]);
    expect(dumps("onError: (e) => setError(e.message)")).toEqual(["e"]);
    expect(dumps("const m = err.message;")).toEqual(["err"]);
  });

  it("не считает дампом человекские тексты и сам барьер", () => {
    expect(dumps("{check.message}")).toEqual([]);
    expect(dumps("setError(schemaCheck.message)")).toEqual([]);
    expect(dumps("if (!fieldErrors[key]) fieldErrors[key] = issue.message;")).toEqual([]);
    expect(dumps("setFeedback(errorReason(entryQuery.error))")).toEqual([]);
    expect(dumps('<div role="alert" aria-label="Ошибка"></div>')).toEqual([]);
  });
});

describe("гейт: дерево src", () => {
  it("ни один клиентский файл не читает .message у ошибки запроса", () => {
    const offenders: string[] = [];
    for (const file of clientFiles) {
      const hits = dumps(fs.readFileSync(file, "utf8"));
      if (hits.length) offenders.push(`${rel(file)}: ${hits.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("барьер подключён там, где показывается ошибка запроса", () => {
    // Анти-вакуум: без этого пункта зелёный проход получился бы и из дерева,
    // где errorReason не импортирован вовсе.
    const users = clientFiles.filter((f) => fs.readFileSync(f, "utf8").includes("@/lib/trpc-error"));
    expect(users.length).toBeGreaterThanOrEqual(13);
    expect(users.map(rel)).toContain("app/(dashboard)/entries/[id]/page.tsx");
  });
});
