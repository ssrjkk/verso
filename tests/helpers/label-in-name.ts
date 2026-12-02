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
  offenders: Array<{ visible: string; missing: string[]; name: string }>;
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

export function labelInName(buttons: HTMLElement[]): LabelInNameResult {
  const offenders: LabelInNameResult["offenders"] = [];
  let checked = 0;
  for (const button of buttons) {
    const words = visibleWords(button);
    if (!words.length) continue;
    const name = accessibleName(button).toLowerCase();
    const missing = words.filter((word) => !name.includes(word.toLowerCase()));
    checked += 1;
    if (missing.length) {
      offenders.push({ visible: norm(button.textContent ?? ""), missing, name });
    }
  }
  return { checked, offenders };
}
