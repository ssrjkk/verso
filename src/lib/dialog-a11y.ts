"use client";

import { useEffect, useRef, type RefObject } from "react";

// `button:not([disabled])` матчит и кнопку с tabindex="-1": программный focus()
// на неё работает, а Tab до неё не доходит. Без фильтра ловушка гоняла бы
// фокус по опциям списка, которых в порядке обхода не существует.
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Поведение модального слоя: Escape закрывает, Tab ходит по панели, фон не
 * скроллится, при закрытии фокус возвращается на открывший элемент.
 *
 * Живёт отдельно от `Modal`, потому что слои разные: у диалога формы, у
 * ⌘K-палитры — combobox+listbox со своим фокусом на поле ввода. Правила
 * клавиатуры при этом одни, и две копии такого кода расходятся сразу же:
 * палитра годами стояла без ловушки, пока `Modal` её не получил.
 *
 * Эффект сознательно на `[]`: вешается один раз на показ слоя.
 */
export function useDialogA11y<T extends HTMLElement>(
  panelRef: RefObject<T | null>,
  onClose: () => void,
  onOpen?: (panel: T) => void,
): void {
  // Колбэки в ref: родитель пересоздаёт стрелки на каждый рендер, а зависеть
  // от них нельзя — пересборка эффекта возвращала бы фокус в начало поля,
  // пока пользователь печатает.
  const closeRef = useRef(onClose);
  const openRef = useRef(onOpen);
  useEffect(() => {
    closeRef.current = onClose;
    openRef.current = onOpen;
  });

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (openRef.current) {
      openRef.current(panel);
    } else {
      // Фокус на саму панель, а не на первое поле: иначе у диалога
      // подтверждения фокус вставал бы на «Удалить», и Enter уничтожал бы запись.
      panel.focus();
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      // Фильтр по hidden/aria-hidden, а не по offsetParent: Layout API в тестах
      // недоступен, а скрытый через CSS фокусируемый элемент всё равно остался
      // бы в ловушке и не отдал бы фокус пользователю.
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.tabIndex >= 0 && !el.closest("[hidden], [aria-hidden='true']"),
      );
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      // Панель = «позиция перед первым»: обратный Tab из неё обязан вернуться в
      // конец диалога, а не убежать на страницу под подложкой.
      const atStart = active === first || active === panel;
      if (e.shiftKey && (atStart || !panel.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panel.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey, true);
    // Подложка под модальным окном не должна скроллиться: на мобильном это
    // уводило таблицу из-под диалога при прокрутке формы.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
      opener?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- слой живёт от монтажа до размонтирования
  }, []);
}
