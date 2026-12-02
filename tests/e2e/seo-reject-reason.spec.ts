import { test, expect, type Page } from "@playwright/test";

// V20: панель записи показывает причину отказа входа. Барьер `entry.update`
// (V19) отклоняет адрес, который не доживёт до вывода, но сообщение приходит с
// сервера в форме tRPC, а не фразой: если в `onError` печатать `err.message`
// как есть, правщик видит сериализованный список zod-ошибок вместо ответа про
// своё поле. Здесь меряется ровно то, что человек видит на экране.
test.use({ storageState: "tests/e2e/.auth/editor.json" });

async function trpc(page: Page, path: string, json?: unknown, isQuery = false) {
  const payload = json === undefined
    ? { "0": { json: null, meta: { values: ["undefined"], v: 1 } } }
    : { "0": { json } };
  const r = isQuery
    ? await page.request.get(
        `/api/trpc/${path}?batch=1&input=${encodeURIComponent(JSON.stringify(payload))}`,
      )
    : await page.request.post(`/api/trpc/${path}?batch=1`, {
        headers: { "content-type": "application/json" },
        data: payload,
      });
  // Ошибка обязана быть слышна: молча вернуть undefined при отказе — значит
  // написать тест, который «проходит», потому что ничего не проверил.
  const j = (await r.json()) as Array<{
    result?: { data: { json: unknown } };
    error?: { json?: { message?: string } };
  }>;
  if (j[0]?.error) {
    throw new Error(
      `${path} -> ${r.status()}: ${j[0].error?.json?.message ?? JSON.stringify(j[0].error)}`,
    );
  }
  return j[0].result?.data.json as never;
}

async function newEntry(page: Page, tag: string) {
  const cols = (await trpc(page, "collection.list", undefined, true)) as Array<{
    id: string;
    slug: string;
  }>;
  const posts = cols.find((c) => c.slug === "posts");
  expect(posts, "seed posts").toBeTruthy();
  const created = (await trpc(page, "entry.create", {
    collectionId: posts!.id,
    title: `E2E отказ входа ${tag}`,
  })) as { id: string };
  return created.id;
}

const FEEDBACK = /^Ошибка обновления:|^Запись обновлена$/;

test("панель называет поле и причину отказа og-адреса, а не сериализованный zod", async ({ page }) => {
  const id = await newEntry(page, String(Date.now()));
  await page.goto(`/entries/${id}`);
  // Пробел в адресе отклоняет барьер вывода: значение сохранилось бы, но на
  // странице og:image не появился бы.
  await page.getByLabel("OG-изображение (URL)").fill("https://cdn.test/a b.png");
  const done = page.waitForResponse(/entry\.update/, { timeout: 15000 });
  await page.getByRole("button", { name: "Сохранить SEO" }).click();
  await done;

  const shown = await page.getByText(FEEDBACK).first().textContent();
  expect(shown, "панель обязана назвать поле").toContain("OG-изображение");
  expect(shown).toMatch(/абсолютн|пробел|обратн/);
  expect(shown).not.toMatch(/\[\{|"code"|"path"|invalid_|expected /);
});

test("отказ входа объявлен скринридеру, а не только глазами", async ({ page }) => {
  const id = await newEntry(page, String(Date.now()));
  await page.goto(`/entries/${id}`);
  await page.getByLabel("Канонический URL").fill("//evil.example/x");
  const done = page.waitForResponse(/entry\.update/, { timeout: 15000 });
  await page.getByRole("button", { name: "Сохранить SEO" }).click();
  await done;

  // Регионов alert на странице несколько (подсказка slug, объявление маршрута
  // Next), поэтому засчитывается только тот, что назвал поле.
  const announced = page.getByRole("alert").filter({ hasText: "Канонический URL" });
  await expect(announced).toHaveCount(1, { timeout: 10000 });
});

// Анти-вакуум: если бы переход или кнопка были сломаны, первые два теста падали
// бы по той же причине. Этот проходит и на сломанной панели, поэтому доказывает
// именно различие: легальное значение сохраняется, отказ — нет.
test("легальный og-адрес сохраняется, и панель сообщает об успехе", async ({ page }) => {
  const ts = Date.now();
  const id = await newEntry(page, String(ts));
  await page.goto(`/entries/${id}`);
  const og = `https://cdn.test/og-${ts}.png`;
  await page.getByLabel("OG-изображение (URL)").fill(og);
  const done = page.waitForResponse(/entry\.update/, { timeout: 15000 });
  await page.getByRole("button", { name: "Сохранить SEO" }).click();
  await done;
  await expect(page.getByText("Запись обновлена")).toBeVisible({ timeout: 10000 });

  await page.reload();
  await expect(page.getByLabel("OG-изображение (URL)")).toHaveValue(og);
});

test("записи после сценария не остаются", async ({ page }) => {
  const cols = (await trpc(page, "collection.list", undefined, true)) as Array<{
    id: string;
    slug: string;
  }>;
  const posts = cols.find((c) => c.slug === "posts")!;
  const list = (await trpc(page, "entry.list", { collectionId: posts.id }, true)) as Array<{
    id: string;
    title: string;
  }>;
  for (const e of list.filter((x) => x.title.startsWith("E2E отказ входа"))) {
    await trpc(page, "entry.remove", { id: e.id });
  }
  const left = (await trpc(page, "entry.list", { collectionId: posts.id }, true)) as Array<{
    title: string;
  }>;
  expect(left.filter((x) => x.title.startsWith("E2E отказ входа"))).toEqual([]);
});
