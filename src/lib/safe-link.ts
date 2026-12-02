/**
 * Барьер схемы для `href` (V11).
 *
 * Валидация поля типа `url` живёт на записи (collection-schema.ts: «только
 * http(s)-ссылки»), но схема коллекции меняется независимо от записей: поле
 * `text` с `javascript:`-значением перекрашивается в `url`, значение остаётся в
 * `fieldsJson` — и на публичной странице из него собирается живая ссылка.
 * Вывод не может полагаться на то, какой была схема в момент ввода.
 *
 * Тот же круг, что `safeImageUrl` (og-image.ts) и `safeInternalPath`
 * (safe-redirect.ts): список разрешённых форм, а не чёрный список схем.
 */
const SAME_ORIGIN = "https://verso.invalid";

/**
 * Разрешено ровно два: абсолютный http(s)-адрес и путь того же origin.
 * Всё остальное — пустая строка, и вызывающий код печатает значение текстом.
 */
export function safeExternalHref(value: unknown): string {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  // Пробел, control-символы и обратная косая черта браузером нормализуются в
  // чужой хост или в живую схему («починить» нельзя, только отбросить).
  if (!raw || /[\s\u0000-\u001f\\]/.test(raw)) return "";
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw);
  // Без схемы принимается только собственный путь: `example.com/x` как href —
  // это относительная ссылка внутри сайта, а не сайт автора записи.
  if (!hasScheme && !raw.startsWith("/")) return "";
  if (raw.startsWith("//")) return "";
  let parsed: URL;
  try {
    parsed = new URL(raw, SAME_ORIGIN);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  // Относительная цель обязана остаться на нашем origin; query и hash живы.
  if (raw.startsWith("/") && !hasScheme) {
    return parsed.origin === SAME_ORIGIN ? parsed.pathname + parsed.search + parsed.hash : "";
  }
  return parsed.href;
}

/**
 * Политика href для кнопок: сверх `safeExternalHref` разрешены ровно те цели,
 * которые кнопке нужны по смыслу, — якорь, почта, телефон.
 *
 * Живёт в lib, а не в компоненте (§29): одно значение обязано получать один
 * ответ на любом выводе. Пока функция сидела в `BlockRender`, редактор блока
 * судил о той же строке по себе и показывал адрес, который страница потом
 * собьёт в «#» — подсказка ниже по коду опирается именно на этот ответ.
 */
export function asSafeHref(value: unknown, fallback = "#"): string {
  if (typeof value !== "string") return fallback;
  const raw = value.trim();
  if (!raw) return fallback;
  if (raw.startsWith("#") || /^(mailto|tel):/i.test(raw)) return raw;
  return safeExternalHref(raw) || fallback;
}
