import { test, expect, type Page } from "@playwright/test";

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
  const j = (await r.json()) as Array<{ result?: { data: { json: unknown } }; error?: { json: { message: string } } }>;
  return { status: r.status(), op: j[0] };
}

// ⌘K-палитра: поиск записи -> Enter -> переход в builder.
test("palette finds entry and navigates", async ({ page }) => {
  const ts = Date.now();
  const title = `E2E palette ${ts}`;
  const cols = await trpc(page, "collection.list", undefined, true);
  const posts = ((cols.op.result?.data.json ?? []) as Array<{ id: string; slug: string }>)
    .find((c) => c.slug === "posts");
  expect(posts, "seed posts").toBeTruthy();
  const created = await trpc(page, "entry.create", { collectionId: posts!.id, title });
  const entry = created.op.result?.data.json as { id: string };
  expect(entry.id).toBeTruthy();

  await page.goto("/collections");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  const box = page.getByRole("combobox");
  await expect(box).toBeVisible({ timeout: 10000 });
  await box.fill(title);
  const option = page.getByRole("option", { name: new RegExp(title) }).first();
  await expect(option).toBeVisible({ timeout: 10000 });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/entries/${entry.id}`), { timeout: 15000 });

  // Чистим за собой, чтобы не засорять shared e2e.db
  await trpc(page, "entry.remove", { id: entry.id });
});

/**
 * Клик по триггеру, а не Ctrl+K: обработчик висит на window после гидрации, и
 * на холодном переходе клавиша терялась (замерено). Триггер больше не тоггл,
 * поэтому повторный клик безопасен.
 */
async function openPalette(page: import("@playwright/test").Page) {
  const trigger = page.getByRole("button", { name: /глобальный поиск/i });
  const dialog = page.getByRole("dialog", { name: "Глобальный поиск по контенту" });
  await expect(trigger).toBeVisible();
  await expect
    .poll(
      async () => {
        if (await dialog.isVisible().catch(() => false)) return true;
        await trigger.click({ timeout: 2000 }).catch(() => {});
        return dialog.isVisible().catch(() => false);
      },
      { timeout: 15000, intervals: [200, 500, 1000] },
    )
    .toBe(true);
  return { trigger, dialog, box: page.getByRole("combobox") };
}

// Клавиатурный контракт палитры: ловушка фокуса, опции вне Tab-обхода, активная
// строка всегда в видимой части списка, Escape возвращает фокус.
// Фикстурные коллекции создаёт admin: collection.create/remove — adminProcedure.
test.describe("palette keyboard contract", () => {
  test.use({ storageState: "tests/e2e/.auth/admin.json" });

  test("фокус, Tab, прокрутка активной опции", async ({ page }) => {
    const needle = `e2epal${Date.now()}`;
    const cols = await trpc(page, "collection.list", undefined, true);
    const posts = ((cols.op.result?.data.json ?? []) as Array<{ slug: string; id: string }>)
      .find((c) => c.slug === "posts");
    expect(posts, "seed posts").toBeTruthy();

    // 2 коллекции + 9 записей, но записи слайслятся в 8: всего 10 опций.
    // Строка 36px, контейнер max-h-80 => список заведомо переполняется.
    const createdCols: string[] = [];
    for (const suffix of ["a", "b"]) {
      const r = await trpc(page, "collection.create", {
        name: `${needle}${suffix}`,
        fields: [{ key: "text", label: "Текст", type: "text" }],
      });
      const id = (r.op.result?.data.json as { id: string } | undefined)?.id;
      expect(id, `collection.create: ${JSON.stringify(r.op.error ?? r.op)}`).toBeTruthy();
      createdCols.push(id!);
    }
    const createdEntries: string[] = [];
    for (let i = 0; i < 9; i++) {
      const r = await trpc(page, "entry.create", { collectionId: posts!.id, title: `${needle}-${i}` });
      createdEntries.push((r.op.result?.data.json as { id: string }).id);
    }

    try {
      await page.goto("/collections");
      const { trigger, box } = await openPalette(page);
      await expect(box).toBeFocused();

      await box.fill(needle);
      // Скоуп — диалог: на /collections стоят нативные <select>, чьи <option>
      // тоже имеют роль option, и без скоупа они попали бы в подсчёт.
      const options = page.getByRole("dialog", { name: "Глобальный поиск по контенту" }).getByRole("option");
      await expect(options).toHaveCount(10); // 2 коллекции + 8 записей

      const scroller = page.locator("#command-palette-listbox").locator("xpath=..");
      const geom = await scroller.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        tabIndexes: Array.from(el.querySelectorAll<HTMLElement>('[role="option"]')).map(
          (o) => o.tabIndex,
        ),
      }));
      // Предусловие вслух: без переполнения проверка прокрутки была бы вакуумной.
      expect(geom.scrollHeight, `scrollHeight=${geom.scrollHeight}`).toBeGreaterThan(
        geom.clientHeight,
      );
      // Опции listbox-а вне Tab-обхода: их tabindex обязан быть -1.
      expect(geom.tabIndexes).toEqual(new Array(10).fill(-1));

      // Tab из поля остаётся в диалоге, а не упрыгивает в невидимый сайдбар.
      await page.keyboard.press("Tab");
      await expect(box).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(box).toBeFocused();

      // Стрелками до последней опции — она обязана оказаться в видимой части.
      for (let i = 0; i < 14; i++) await page.keyboard.press("ArrowDown");
      await expect(options.nth(9)).toBeInViewport();
      expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      // ...и подсветка следует за клавиатурой, не выходя за границы.
      await expect(box).toHaveAttribute("aria-activedescendant", "palette-option-9");

      for (let i = 0; i < 14; i++) await page.keyboard.press("ArrowUp");
      await expect(options.nth(0)).toBeInViewport();
      // 8px — вертикальный padding контейнера (p-2): scrollIntoView выравнивает
      // строку по padding-box, поэтому «наверху» остаётся ровно этот зазор.
      expect(await scroller.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(8);
      await expect(box).toHaveAttribute("aria-activedescendant", "palette-option-0");

      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      // До фикса после закрытия фокус оставался на body: следующий Tab начинал
      // обход с начала страницы.
      await expect(trigger).toBeFocused();
    } finally {
      for (const id of createdEntries) await trpc(page, "entry.remove", { id });
      for (const id of createdCols) await trpc(page, "collection.remove", { id });
    }
  });
});
