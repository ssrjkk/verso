// Барьер для `<img src>`: в него попадают только http(s)-адреса и пути того же
// origin. Схемы (javascript:, data:, file:, blob:) и протокол-относительные
// //host отсекаются; пробелы и обратные косые тоже — браузеры нормализуют их в
// чужие хосты. Используется не только og-полем: блок GALLERY получает этот же
// список через `galleryImages` ниже, потому что класс значения одинаковый.
const SAME_ORIGIN = "http://og.invalid";

export function safeImageUrl(value: string | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw || /[\s\\]/.test(raw)) return "";
  if (raw.startsWith("//")) return "";
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw);
  const candidate = hasScheme ? raw : raw.startsWith("/") ? new URL(raw, SAME_ORIGIN).href : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  // query и hash — часть адреса: `/og.png?v=3` без `search` указывает на другой
  // объект (кэш-бастинг и подписанные URL именно там и живут).
  if (raw.startsWith("/")) return parsed.origin === SAME_ORIGIN ? parsed.pathname + parsed.search + parsed.hash : "";
  return parsed.href;
}

export type GalleryImage = { src: string; alt: string };

/**
 * Тот же барьер, применённый к списку: возвращает ровно те плитки, которые
 * доживут до `<img>`.
 *
 * Реализация одна и используется двумя поверхностями — рендером блока и его
 * редактором. Если редактор считает по-своему, он обещает плитку, которой на
 * странице не будет. Отбракованное значение выпадает из списка, а не остаётся
 * с пустым `src`: пустой атрибут браузер разрешает относительно текущей
 * страницы, и плитка тянет саму HTML-страницу как картинку.
 */
export function galleryImages(value: unknown): GalleryImage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((x): GalleryImage[] => {
    const isObject = !!x && typeof x === "object";
    const rec = (isObject ? x : null) as { src?: unknown; alt?: unknown } | null;
    const raw = typeof x === "string" ? x : typeof rec?.src === "string" ? rec.src : "";
    const src = safeImageUrl(raw);
    if (!src) return [];
    return [{ src, alt: typeof rec?.alt === "string" ? rec.alt : "" }];
  });
}
