// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { labelInName } from "../helpers/label-in-name";

/**
 * Тесты самого барьера, а не страницы: `labelInName` повторяет алгоритм axe
 * `label-content-name-mismatch`, и без этих случаев проверка «первого ряда»
 * могла бы тихо выключиться — на реальных страницах её сигнал единственный
 * (см. случай со склейкой: слово в имени есть, `missing` пуст).
 */
function button(label: string, html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = `<button type="button" aria-label="${label}">${html}</button>`;
  return host.firstElementChild as HTMLElement;
}

describe("labelInName: второй слой — непрерывность ряда, а не только наличие слов", () => {
  it("склейка соседних блоков («8» + «Заметка…») ловится, хотя все слова на месте", () => {
    // Ровно то, что axe нашёл на /calendar light: текстовые узлы кнопки идут
    // подряд без разделителя, `visibleVirtual` склеивает их в «8заметка», и в
    // имени такой токеновой ряд отсутствует.
    const b = button(
      "декабрь 2026 г.: 8 Заметка о релизе",
      '<div>8</div><div>Заметка о релизе</div>',
    );
    const { checked, offenders } = labelInName([b]);
    expect(checked).toBe(1);
    expect(offenders).toHaveLength(1);
    // Ключевое: по «слова ли на месте» дефект не виден — ловит только порядок.
    expect(offenders[0].missing).toEqual([]);
    expect(offenders[0].order).toBe(true);
  });

  it("тот же день с разделителями пробелом проходит", () => {
    const b = button(
      "декабрь 2026 г.: 8 Заметка о релизе",
      '<div>8</div> <div>Заметка о релизе</div> ',
    );
    expect(labelInName([b]).offenders).toEqual([]);
  });

  it("имя без видимого заголовка ловится обоими слоями", () => {
    // Старый переключатель темы: подпись «Тема: тёмная», имя «Переключить тему».
    const b = button("Переключить тему", "Тема: тёмная");
    const { offenders } = labelInName([b]);
    expect(offenders).toHaveLength(1);
    // «тема» не содержится в «тему»: падеж здесь не совпадает, и теряются оба
    // слова — барьер требует полного вхождения метки, а не «похожести».
    expect(offenders[0].missing).toEqual(["Тема", "тёмная"]);
    expect(offenders[0].order).toBe(true);
  });

  it("иконная кнопка без печатной метки не проверяется", () => {
    const b = button("Назад", '<svg aria-hidden="true"><path /></svg>');
    expect(labelInName([b])).toEqual({ checked: 0, offenders: [] });
  });

  it("известная граница барьера: цифровой маркер «+2» он не видит", () => {
    // `WORDS` берёт только буквы, а axe считает «+2» видимым текстом кнопки.
    // Этот класс на календаре закрыт прямым контрактом в
    // tests/app/calendar-page.test.tsx, а не здесь; случай зафиксирован, чтобы
    // границу не приняли за покрытие.
    const b = button("декабрь 2026 г.: 8 Заметка", '<div>8</div><div>+2</div>');
    expect(labelInName([b]).offenders).toEqual([]);
  });
});
