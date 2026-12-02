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
  const j = (await r.json()) as Array<{ result?: { data: { json: unknown } }; error?: { json: { message: string } } }>;
  return { status: r.status(), op: j[0] };
}

// API-ключи через UI: выпуск (raw виден) -> отзыв (исчез из списка).
// Отзыв требует подтверждения в ConfirmDialog — одного клика недостаточно.
test("apikey UI issue and revoke", async ({ page }) => {
  const nativeDialogs: string[] = [];
  page.on("dialog", (d) => {
    nativeDialogs.push(d.type());
    void d.dismiss();
  });
  const ts = Date.now();
  const name = `E2E key ${ts}`;
  await page.goto("/settings");
  await page.getByLabel("Название ключа").fill(name);
  await page.getByRole("button", { name: /Выпустить/ }).click();
  const rawBox = page.locator("code").first();
  await expect(rawBox).toBeVisible({ timeout: 15000 });
  expect(await rawBox.textContent()).toContain("vrs_live_");

  const row = page.getByTestId("api-key-row").filter({ hasText: name }).first();
  const dialog = page.getByRole("dialog");
  await row.getByRole("button", { name: "Отозвать" }).click();
  await expect(dialog.getByText(/Восстановить тот же ключ нельзя/)).toBeVisible();
  await expect(row).toBeVisible();
  await dialog.getByRole("button", { name: "Отозвать", exact: true }).click();
  // Ключ обязан исчезнуть из списка. page.getByText(name) сюда не годится: имя
  // ключа живёт и в chip строки, и в тексте подтверждения («Ключ «…» перестанет
  // работать»), поэтому матчер резолвится в два элемента ещё до отзыва.
  await expect(row).toBeHidden({ timeout: 15000 });

  // Подтверждение на уровне API: ключа больше нет
  const listed = await trpc(page, "apiKey.list", undefined, true);
  const names = ((listed.op.result?.data.json ?? []) as Array<{ name: string }>).map((k) => k.name);
  expect(names).not.toContain(name);
  expect(nativeDialogs, "нативных confirm() в потоке быть не должно").toEqual([]);
});
