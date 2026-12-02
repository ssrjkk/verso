import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ZodError } from "zod";
import { appRouter } from "@/server/routers/_app";
import { flattenZodIssues } from "@/server/trpc";
import { errorReason } from "@/lib/trpc-error";

// Контракт «что правщик читает в панели», а не «что вернул zod». До V20 тексты
// отказов были дефолтами zod на английском («String must contain at most 200
// character(s)») и называли поле ключом схемы, тогда как на экране тот же ввод
// подписан по-русски. Проверка идёт через настоящий вход роутера и настоящий
// errorFormatter-flatten, поэтому ловит и удаление сообщения, и переименование
// поля в разметке.

const seoPanel = fs.readFileSync(
  path.join(process.cwd(), "src/app/(dashboard)/entries/[id]/page.tsx"),
  "utf8",
);

const caller = appRouter.createCaller({
  prisma: {} as never,
  session: null,
  user: { id: "u", email: "u@t.dev", name: "U", role: "ADMIN" } as never,
} as never);

/** Причина отказа входа `entry.update` ровно в той форме, её видит интерфейс. */
async function banner(input: Record<string, unknown>): Promise<string> {
  let failure: unknown = null;
  try {
    await caller.entry.update(input as never);
  } catch (e) {
    failure = e;
  }
  const cause = (failure as { cause?: unknown } | null)?.cause;
  expect(cause, `отказ обязан прийти из zod-входа, а не из обработчика: ${JSON.stringify(input)}`).toBeInstanceOf(
    ZodError,
  );
  return errorReason({ data: { zodError: flattenZodIssues(cause as ZodError) } });
}

const ENGLISH_DEFAULT = /must contain|Invalid input|invalid_|expected string|received /;

describe("отказ входа entry.update называется по-русски и по полю", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["og с пробелом", { id: "e1", ogImageUrl: "https://cdn.test/a b.png" }, "OG-изображение"],
    ["og protocol-relative", { id: "e1", ogImageUrl: "//cdn.test/a.png" }, "OG-изображение"],
    ["og слишком длинный", { id: "e1", ogImageUrl: `https://cdn.test/${"x".repeat(2000)}` }, "OG-изображение"],
    ["канонический //", { id: "e1", canonicalUrl: "//evil.example/x" }, "Канонический URL"],
    ["seoTitle длиннее 200", { id: "e1", seoTitle: "т".repeat(201) }, "SEO-заголовок"],
    ["seoDescription длиннее 500", { id: "e1", seoDescription: "т".repeat(501) }, "SEO-описание"],
    ["пустой заголовок", { id: "e1", title: "" }, "Заголовок"],
    ["slug длиннее 150", { id: "e1", slug: "a".repeat(151) }, "Slug"],
    ["анонс длиннее 5000", { id: "e1", excerpt: "т".repeat(5001) }, "Анонс"],
    ["расписание не дата", { id: "e1", scheduledFor: "вчера" }, "Запланировать на"],
    ["комментарий длиннее 1000", { id: "e1", changeNote: "т".repeat(1001) }, "Комментарий к изменению"],
  ];

  it.each(cases)("%s", async (_name, input, label) => {
    const reason = await banner(input);
    expect(reason).toContain(label);
    expect(reason).not.toMatch(ENGLISH_DEFAULT);
    // Лейбл обязана совпадать с подписью над полем: иначе сообщение указывает на
    // несуществующий контроль, и правщик ищет не там.
    expect(seoPanel, `«${label}» больше нет в разметке панели`).toContain(label);
    expect(reason).not.toContain("\n");
  });

  it("две ошибки в одном сохранении не теряются", async () => {
    const reason = await banner({ id: "e1", seoTitle: "т".repeat(201), canonicalUrl: "//evil.example/x" });
    expect(reason).toContain("SEO-заголовок");
    expect(reason).toContain("Канонический URL");
  });

  it("entry.create тоже называет поле по-русски", async () => {
    let failure: unknown = null;
    try {
      await caller.entry.create({ collectionId: "c1", title: "" } as never);
    } catch (e) {
      failure = e;
    }
    const reason = errorReason({
      data: { zodError: flattenZodIssues((failure as { cause: ZodError }).cause) },
    });
    expect(reason).toContain("Заголовок");
    expect(reason).not.toMatch(ENGLISH_DEFAULT);
  });
});
