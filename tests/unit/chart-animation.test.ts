import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// rAF-гейт для графиков. Механика (recharts 3.10, проверено на дереве):
// дефолт isAnimationActive:'auto' на клиенте = «анимировать», JavascriptAnimate
// стартует с animationElapsedTime=0, а интерполяторы из этого нуля и рисуют
// бар/сектор; время кадра даёт RequestAnimationFrameTimeoutController. Если rAF
// не тикает (скрытая/фоновая вкладка), в DOM остаётся пустая оболочка без
// <path>. Поэтому анимация mount в аналитике запрещена — финальная геометрия
// обязана быть в первом же кадре.
//
// Живой замер — tests/e2e/chart-animation.spec.ts (замораживает rAF и меряет
// getBBox). Этот файл — рatchet на исходниках: он ловит новый график, которого
// в е2е ещё нет. Источник правды — файлы src/, а не строка в тесте.

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");

// Компоненты recharts, у которых есть entrance-анимация.
const ANIMATED = ["Bar", "Line", "Area", "Pie", "Radar", "Scatter", "Funnel"];

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.tsx?$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

/** Атрибуты JSX-элемента: от `<Tag` до закрывающего `>` вне фигурных скобок. */
function openingTag(src: string, from: number): string {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) return src.slice(from, i + 1);
  }
  return src.slice(from);
}

function animatedElements(file: string) {
  const src = fs.readFileSync(file, "utf8");
  const found: Array<{ tag: string; attrs: string }> = [];
  for (const tag of ANIMATED) {
    const re = new RegExp(`<${tag}[\\s/>]`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      found.push({ tag, attrs: openingTag(src, m.index) });
    }
  }
  return found;
}

const chartFiles = walk(SRC).filter((f) => /from "recharts"/.test(fs.readFileSync(f, "utf8")));

describe("графики не зависят от тиков requestAnimationFrame", () => {
  it("в src/ есть файлы с recharts", () => {
    expect(chartFiles.length, "ни один файл не импортирует recharts — проверка выключилась").toBeGreaterThan(0);
  });

  it("каждый анимируемый элемент явно отключает анимацию mount", () => {
    let checked = 0;
    for (const file of chartFiles) {
      for (const el of animatedElements(file)) {
        checked++;
        const rel = path.relative(ROOT, file).replace(/\\/g, "/");
        expect(
          el.attrs,
          `${rel}: <${el.tag}> без isAnimationActive={false} — без тика rAF график не отрисуется`,
        ).toContain("isAnimationActive={false}");
      }
    }
    // Антивакуум: 0 найденных элементов означал бы, что парсер перестал видеть
    // JSX, а не то, что код чист.
    expect(checked, "парсер не нашёл ни одного анимируемого элемента").toBeGreaterThanOrEqual(2);
  });
});
