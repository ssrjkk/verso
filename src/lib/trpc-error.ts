// ЕДИНСТВЕННЫЙ перевод ошибки запроса в текст для человека.
//
// tRPC приносит отказ входа в двух местах одновременно: `message` — это
// сериализованный список zod-ошибок (его печатает errorFormatter как есть), а
// `data.zodError` — уже разложенный по полям результат той же валидации
// (`errorFormatter` в src/server/trpc.ts). До V20 `data.zodError` не читал никто,
// и клиентские поверхности печатали `err.message`: правщик видел
// `[\n {\n "code": "custom",\n "path": [\n "ogImageUrl"]…` вместо ответа про
// своё поле (дамп замерен спекой tests/e2e/seo-reject-reason.spec.ts).
//
// Правило то же, что для safeImageUrl/safeExternalHref (§29–31): у класса
// «текст ошибки на экране» один барьер, и любая поверхность, его печатающая,
// обязана идти через него. Гейт — tests/unit/error-copy-source.test.ts; он же не
// даёт обнулиться самому себе: требует, чтобы барьер был подключён минимум в 13
// файлах и чтобы четыре известные поверхности остались в списке.
export type FlatZodError = {
  fieldErrors?: Record<string, readonly string[] | undefined> | undefined;
  formErrors?: readonly string[] | undefined;
};

type ErrorLike = {
  message?: unknown;
  data?: { zodError?: FlatZodError | null } | undefined;
};

/**
 * Причина отказа одной строкой. `fallback` — что сказать, если сервер не
 * прислал ничего читаемого: пустая строка на экране означает «кнопка молча не
 * сработала», поэтому молчание здесь хуже неточной фразы.
 */
export function errorReason(err: unknown, fallback = "Сервер не прислал текст ошибки"): string {
  const shape = (err ?? null) as ErrorLike | null;
  const reasons: string[] = [];
  const zod = shape?.data?.zodError;
  if (zod) {
    for (const messages of Object.values(zod.fieldErrors ?? {})) {
      for (const message of messages ?? []) reasons.push(message);
    }
    for (const message of zod.formErrors ?? []) reasons.push(message);
  }
  if (reasons.length > 0) return [...new Set(reasons)].join("; ");

  const message = typeof shape?.message === "string" ? shape.message.trim() : "";
  return message.length > 0 ? message : fallback;
}
