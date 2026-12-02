import { test, expect, type Page } from "@playwright/test";

test.use({ storageState: "tests/e2e/.auth/admin.json" });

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
  const j = (await r.json()) as Array<{ result?: { data: { json: unknown } }; error?: { message: string } }>;
  return { status: r.status(), op: j[0] };
}

// Expiry — собственный диалог (Modal с полем даты), не нативный prompt():
// нативное окно не даёт ни подписанного поля, ни состояния ошибки, ни стиля.
test("apikey expiry via UI dialog", async ({ page }) => {
  const nativeDialogs: string[] = [];
  page.on("dialog", (d) => {
    nativeDialogs.push(d.type());
    void d.dismiss();
  });
  const ts = Date.now();
  const name = `E2E exp ${ts}`;
  await page.goto("/settings");
  await page.getByLabel("Название ключа").fill(name);
  await page.getByRole("button", { name: "Выпустить" }).click();
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 15000 });

  const row = page.getByTestId("api-key-row").filter({ hasText: name }).first();
  const dialog = page.getByRole("dialog");

  await row.getByRole("button", { name: "Expiry" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Дата окончания").fill("2027-05-01");
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(row.getByText(/2027/)).toBeVisible({ timeout: 10000 });
  await expect(dialog).toBeHidden();

  const listed = await trpc(page, "apiKey.list", undefined, true);
  const keys = (listed.op.result?.data.json ?? []) as Array<{ id: string; name: string; expiresAt: string | null }>;
  const key = keys.find((k) => k.name === name)!;
  expect(new Date(key.expiresAt!).getFullYear()).toBe(2027);

  await row.getByRole("button", { name: "Expiry" }).click();
  await dialog.getByRole("button", { name: "Сделать бессрочным" }).click();
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(row.getByText(/бессрочный/)).toBeVisible({ timeout: 10000 });

  // Отмена не должна отзывать ключ.
  await row.getByRole("button", { name: "Отозвать" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: "Отозвать" }).click();
  await dialog.getByRole("button", { name: "Отозвать", exact: true }).click();
  // Строка обязана исчезнуть; по тексту имени — нельзя: то же имя печатается
  // и в подтверждении отзыва.
  await expect(row).toBeHidden({ timeout: 10000 });

  expect(nativeDialogs, "нативных prompt()/confirm() в потоке быть не должно").toEqual([]);
});
