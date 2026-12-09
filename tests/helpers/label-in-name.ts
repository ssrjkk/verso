/**
 * WCAG 2.5.3 «Label in Name»: доступное имя обязано включать то, что написано
 * на кнопке. Расхождение ломает голосовое управление («нажми Тест» — и кнопка
 * с aria-label «Проверить Crmpush» не находится), а в e2e локатор по видимому
 * тексту падает с «element(s) not found» — ровно так упал
 * tests/e2e/webhook-ui.spec.ts, когда кнопке добавили aria-label.
 *
 * Вторая сторона того же правила видна на календаре: aria-label ячейки дня
 * перекрывал всё содержимое кнопки, и названия записей внутри дня для AT
 * исчезали. Поэтому проверяется каждое слово видимого текста, а не строка
 * целиком: содержимое кнопки обязано оставаться в её имени.
 *
 * Иконные кнопки (без слова на виду) не проверяем: печатной метки у них нет.
 */
export type LabelInNameResult = {
  checked: number;
  offenders: Array<{ visible: string; missing: string[]; name: string; order?: boolean }>;
};

const norm = (value: string) => value.replace(/\s+/g, " ").trim();
// Слова из ≥2 букв: «—», «×», «+3», «⌘K» меткой не считаются.
const WORDS = /[A-Za-zА-Яа-яЁё]{2,}/g;

/**
 * Видимые слова берутся по отдельным текстовым узлам, а не из склеенного
 * textContent: соседние узлы сливаются без пробела («релизеПрогнать»), и такая
 * «метка» не требовала бы ничего — проверка молча вырождалась бы в успех.
 */
function visibleWords(button: HTMLElement): string[] {
  const words = new Set<string>();
  const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const word of node.nodeValue?.match(WORDS) ?? []) words.add(word);
  }
  return [...words];
}

function accessibleName(button: HTMLElement): string {
  const explicit = button.getAttribute("aria-label");
  if (explicit) return norm(explicit);
  const referenced = button.getAttribute("aria-labelledby");
  if (referenced) {
    const text = referenced
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    if (norm(text)) return norm(text);
  }
  return norm(button.textContent ?? "");
}

/**
 * Второй слой проверки — порядок слов, а не только их наличие. axe в
 * `label-content-name-mismatch` требует, чтобы видимый текст кнопки шёл в имени
 * одним непрерывным рядом (`isContiguousSubsequence`): имя
 * «7 декабря 2026 г.: Заметка, Задача» содержит все слова ячейки, но рвёт ряд
 * после номера дня, и axe даёт serious. На одних «слова ли на месте» этот класс
 * не ловится вообще.
 */
function splitWords(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: "word" });
    return [...seg.segment(text)].map((s) => s.segment).filter((s) => s.trim());
  }
  return text.split(/\s+/).filter(Boolean);
}

function tokens(text: string): string[] {
  return splitWords(
    text
      .normalize("NFKD")
      .replace(/\([^()]*\)/g, " ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .toLowerCase(),
  );
}

function isContiguousSubsequence(haystack: string[], needle: string[]): boolean {
  if (!needle.length) return true;
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((word, j) => haystack[i + j] === word)) return true;
  }
  return false;
}

/** Видимый текст кнопки в порядке DOM, склеенный как в axe: `visibleVirtual`
 *  делает `join('')` по дочерним узлам, поэтому соседние блоки дают склейку
 *  («8Probe over…»), а не два слова. Разделение на слова — тот же путь, что у
 *  axe: NFKD, скобки, не-буквы/не-цифры как разделитель, `Intl.Segmenter`. */
function visibleRun(button: HTMLElement): string[] {
  const parts: string[] = [];
  const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = (node as Text).parentElement;
    if (el && el.closest("[aria-hidden=true]")) continue;
    parts.push(node.nodeValue ?? "");
  }
  return tokens(parts.join(""));
}

export function labelInName(buttons: HTMLElement[]): LabelInNameResult {
  const offenders: LabelInNameResult["offenders"] = [];
  let checked = 0;
  for (const button of buttons) {
    const words = visibleWords(button);
    if (!words.length) continue;
    const name = accessibleName(button).toLowerCase();
    const missing = words.filter((word) => !name.includes(word.toLowerCase()));
    checked += 1;
    // Без явного имени порядок обеспечен самим содержимым — сравнивать нечего.
    const explicit = Boolean(
      button.getAttribute("aria-label") ?? button.getAttribute("aria-labelledby"),
    );
    const run = visibleRun(button);
    const order = explicit && run.length > 1 && !isContiguousSubsequence(tokens(name), run);
    if (missing.length || order) {
      offenders.push({
        visible: norm(button.textContent ?? ""),
        missing,
        name,
        order,
      });
    }
  }
  return { checked, offenders };
}
