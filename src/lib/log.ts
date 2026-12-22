/**
 * Структурированный серверный лог: одна JSON-строка на событие.
 *
 * Формат рассчитан на сбор логов journald/Docker/Loki без парсинга
 * человекочитаемого текста: `time` (ISO-8601), `level`, `msg` и плоские
 * поля контекста. `warn`/`error` идут в stderr, `debug`/`info` — в stdout.
 *
 * В `production` из ошибки не пишется стек: сообщение, имя и код достаточны
 * для алерта, а стек может содержать пути и фрагменты данных. Вне production
 * стек сохраняется для отладки. Сериализация защищена от циклических полей:
 * лог не должен ронять обработчик запроса.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface SerializedError {
  name: string;
  message: string;
  code?: string;
  stack?: string;
}

export type LogFields = Record<string, unknown>;

export function serializeError(
  error: unknown,
  includeStack: boolean = process.env.NODE_ENV !== "production",
): SerializedError | string {
  if (error instanceof Error) {
    const out: SerializedError = { name: error.name, message: error.message };
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" || typeof code === "number") out.code = String(code);
    if (includeStack && error.stack) out.stack = error.stack;
    return out;
  }
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function emit(level: LogLevel, msg: string, fields: LogFields = {}): void {
  const time = new Date().toISOString();
  let line: string;
  try {
    // Базовые поля идут последними, чтобы контекст не мог их подменить.
    line = JSON.stringify({ ...fields, time, level, msg });
  } catch {
    line = JSON.stringify({
      time,
      level,
      msg,
      logError: "fields_not_serializable",
    });
  }
  const stream = level === "warn" || level === "error" ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

export function logDebug(msg: string, fields?: LogFields): void {
  emit("debug", msg, fields);
}

export function logInfo(msg: string, fields?: LogFields): void {
  emit("info", msg, fields);
}

export function logWarn(msg: string, fields?: LogFields): void {
  emit("warn", msg, fields);
}

export function logError(msg: string, fields?: LogFields): void {
  emit("error", msg, fields);
}
