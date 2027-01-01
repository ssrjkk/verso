/**
 * Конверсия между ISO-датой и значением `<input type="datetime-local">`.
 *
 * `datetime-local` не содержит offset: браузер трактует строку как локальное
 * время пользователя. На сервер всегда уходит ISO-8601 в UTC, поэтому
 * расписание не зависит от TZ сервера (раньше строка без offset парсилась
 * в часовом поясе процесса).
 */

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** ISO/Date → локальное значение для `datetime-local` (YYYY-MM-DDTHH:mm). */
export function toDateTimeLocalValue(value: string | Date | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  ].join("T");
}

/**
 * Значение `datetime-local` → ISO-8601 UTC. Пустая строка означает «снять
 * расписание» и даёт `null`. Некорректная дата — ошибка, а не тихая очистка:
 * иначе опечатка/битый ввод молча сбрасывал бы запланированную публикацию.
 */
export function dateTimeLocalToIso(value: string, original?: string | Date | null): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  // The minute-only input cannot represent seconds or distinguish the two
  // occurrences of a wall-clock minute during an autumn clock change.
  if (original && toDateTimeLocalValue(original) === trimmed) return new Date(original).toISOString();
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    throw new Error("Некорректная дата");
  }
  return date.toISOString();
}

/**
 * Date-only значение поля схемы (`YYYY-MM-DD`) → человекочитаемая дата.
 *
 * Строка якорится на UTC-полночь, поэтому `timeZone: "UTC"` в форматтере
 * обязателен: без него `Intl` берёт пояс процесса, и на сервере западнее UTC
 * «2026-06-01» печаталось как «31 мая 2026 г.». Один помощник на оба рендера
 * (публичная страница и таблица коллекций) держит их в согласии.
 * `null` — значение не разбирается; вызывающий показывает исходную строку.
 */
export function formatDateOnly(
  value: string,
  dateStyle: "short" | "medium" | "long" = "medium",
): string | null {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("ru-RU", { dateStyle, timeZone: "UTC" }).format(date);
}
