import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Разрушительное действие не должно зависеть от нативного диалога:
 * window.confirm/prompt/alert не наследуют тему, не описывают последствия,
 * плохо управляются с клавиатуры и в отдельных браузерах подавляются вовсе.
 * Вместо них — Modal/ConfirmDialog (src/components/modal.tsx).
 *
 * Проверка по исходникам, а не по поведению: в jsdom «диалог не появился»
 * ничего не доказывает, а вызов `confirm(` в коде — доказывает.
 */

const SRC = path.join(process.cwd(), "src");
// `(` обязательна, поэтому role="alert" и confirmLabel не мешают; lookbehind
// отсекает чужие методы вида dialog.confirm( и слова вида reprompt(.
const NATIVE = /(?<![A-Za-z0-9_$.])(?:window\s*\.\s*)?\b(confirm|prompt|alert)\s*\(/g;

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
const findNativeCalls = (source: string) => [...source.matchAll(NATIVE)].map((m) => m[0].replace(/\s+/g, ""));

describe("гейт: в src нет нативных диалогов браузера", () => {
  it("обход действительно что-то видит", () => {
    // «Ноль находок» в пустом списке — выключенная проверка, а не успех.
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain("app/(dashboard)/settings/page.tsx");
    expect(fs.existsSync(path.join(SRC, "components/modal.tsx"))).toBe(true);
  });

  it("детектор ловит нарушение (самопроверка гейта)", () => {
    expect(findNativeCalls(`if (window.confirm("Точно?")) drop();`)).toEqual(["window.confirm("]);
    expect(findNativeCalls(`const name = prompt("Имя");`)).toEqual(["prompt("]);
    expect(findNativeCalls(`window.alert("Готово");`)).toEqual(["window.alert("]);
    expect(findNativeCalls(`confirm (x)`)).toEqual(["confirm("]);
  });

  it("детектор не даёт ложных срабатываний на нашу модалку", () => {
    expect(findNativeCalls(`<ConfirmDialog confirmLabel="Отозвать" onConfirm={go} />`)).toEqual([]);
    expect(findNativeCalls(`<div role="alert" aria-label="Подтвердите удаление">`)).toEqual([]);
    expect(findNativeCalls(`function ConfirmDialog({ onConfirm }) { return null }`)).toEqual([]);
    expect(findNativeCalls(`await dialog.$confirm()`)).toEqual([]);
  });

  it("ни один файл src не вызывает confirm/prompt/alert", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const hits = findNativeCalls(fs.readFileSync(file, "utf8"));
      if (hits.length) offenders.push(`${rel(file)}: ${hits.join(" | ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("поверхности с разрушительными действиями пользуются ConfirmDialog", () => {
    const mustUseModal = [
      "app/(dashboard)/calendar/page.tsx",
      "app/(dashboard)/collections/[slug]/page.tsx",
      "app/(dashboard)/media/page.tsx",
      "app/(dashboard)/seo/page.tsx",
      "app/(dashboard)/settings/page.tsx",
      "components/blocks/BlockEditor.tsx",
      "components/collections/SchemaEditor.tsx",
    ];
    for (const target of mustUseModal) {
      const source = fs.readFileSync(path.join(SRC, target), "utf8");
      expect(source, `${target} не импортирует модалку`).toContain("@/components/modal");
    }
  });
});
