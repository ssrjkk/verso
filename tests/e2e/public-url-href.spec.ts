import { test, expect, type Page } from "@playwright/test";

/**
 * Регресс V11 (живой сервер, real SQLite).
 *
 * Поле типа `url` проверяется только в момент записи, а схема коллекции
 * правится независимо от записей: `text` со значением `javascript:alert(...)`
 * перекрашивается в `url`, и уже сохранённое значение становится href на
 * публичной странице /p/[collection]/[slug]. Спека проходит ровно этот путь
 * через tRPC и проверяет вывод: опасная схема не попадает в href, а нормальные
 * адреса — внешний https и свой путь — ссылками остаются.
 */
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
  const j = (await r.json()) as Array<{
    result?: { data: { json: unknown } };
    error?: { json: { code: string; message: string } };
  }>;
  return { status: r.status(), op: j[0] };
}

const stamp = Date.now();
const colName = `e2e-href-${stamp}`;
const HOSTILE = "javascript:alert(document.domain)";

let collectionId = "";
let entryId = "";
let publicUrl = "";

test.describe.serial("url-поле: барьер схемы на выводе", () => {
  test("значение, ставшее url-полем после записи, не получает href", async ({ page }) => {
    const created = await trpc(page, "collection.create", {
      name: colName,
      fields: [
        { key: "site", label: "Сайт", type: "text" },
        { key: "promo", label: "Промо", type: "text" },
        { key: "docs", label: "Доки", type: "text" },
      ],
    });
    expect(created.op.error).toBeUndefined();
    const collection = created.op.result?.data.json as { id: string; slug: string };
    collectionId = collection.id;

    const entryRes = await trpc(page, "entry.create", {
      collectionId,
      title: `E2E href ${stamp}`,
      fieldsJson: JSON.stringify({ site: HOSTILE, promo: "//evil.example/phish", docs: "/pricing" }),
    });
    expect(entryRes.op.error).toBeUndefined();
    const entry = entryRes.op.result?.data.json as { id: string; slug: string };
    entryId = entry.id;
    publicUrl = `/p/${collection.slug}/${entry.slug}`;
    expect((await trpc(page, "entry.publish", { id: entryId })).op.error).toBeUndefined();

    // Схема говорит «url», значение в fieldsJson осталось прежним — ровно тот
    // момент, когда защита «валидируем на записи» перестаёт что-либо значить.
    const retyped = await trpc(page, "collection.update", {
      id: collectionId,
      fields: [
        { key: "site", label: "Сайт", type: "url" },
        { key: "promo", label: "Промо", type: "url" },
        { key: "docs", label: "Доки", type: "url" },
      ],
    });
    expect(retyped.op.error).toBeUndefined();

    const html = await (await page.request.get(publicUrl)).text();
    expect(html).toContain("Детали");
    // Значение не исчезает со страницы: оно печатается текстом…
    expect(html).toContain(HOSTILE);
    // …но не превращается в клик.
    expect(html, "javascript: не должен попасть в href").not.toContain('href="javascript:');
    // Protocol-relative React сам не чинит: такой href уводит с сайта как есть,
    // и это единственный вектор здесь, который реально работает в браузере.
    expect(html, "//host не должен попасть в href").not.toContain('href="//');
    expect(html).toContain("//evil.example/phish");

    await page.goto(publicUrl);
    await expect(page.locator('main a[href^="javascript:"]')).toHaveCount(0);
    await expect(page.locator('main a[href^="//"]')).toHaveCount(0);
    await expect(page.getByRole("link", { name: /javascript:/ })).toHaveCount(0);
    // Свой путь проходит барьер: фильтр разрешает, а не вырезает всё подряд.
    await expect(page.locator('main a[href="/pricing"]')).toHaveCount(1);
  });

  test("легальный https-адрес остаётся ссылкой с noopener", async ({ page }) => {
    const upd = await trpc(page, "entry.update", {
      id: entryId,
      fieldsJson: JSON.stringify({ site: "https://example.com/a?b=c#d" }),
    });
    expect(upd.op.error).toBeUndefined();

    await page.goto(publicUrl);
    const link = page.locator('a[href="https://example.com/a?b=c#d"]');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noreferrer noopener");
  });

  // V15: у кнопки блока свой барьер (asSafeHref в BlockRender), и он обязан
  // отвечать тем же правилом, что и поле `url`: чужой хост, записанный как
  // «свой путь», ссылкой не становится. Проверяется на живом /p/-рендерe,
  // потому что именно там href уходит в DOM без участия React-валидации.
  test("cta-кнопка блока не получает чужой хост, легальные цели остаются ссылками", async ({ page }) => {
    const up = await trpc(page, "block.upsertMany", {
      entryId,
      blocks: [
        {
          type: "CTA",
          order: 0,
          isVisible: true,
          propsJson: JSON.stringify({
            title: "Чужой хост",
            text: "x",
            buttonLabel: "PhishProtocol",
            buttonHref: "//evil.example/x",
          }),
        },
        {
          type: "HERO",
          order: 1,
          isVisible: true,
          propsJson: JSON.stringify({
            title: "Обратная косая",
            ctaLabel: "PhishBackslash",
            ctaHref: "/\\evil.example\\x",
          }),
        },
        {
          type: "HERO",
          order: 2,
          isVisible: true,
          propsJson: JSON.stringify({
            title: "Почта",
            ctaLabel: "WriteMail",
            ctaHref: "mailto:editor@verso.example",
          }),
        },
        {
          type: "CTA",
          order: 3,
          isVisible: true,
          propsJson: JSON.stringify({
            title: "Свой путь",
            text: "y",
            buttonLabel: "OwnPath",
            buttonHref: "/docs",
          }),
        },
      ],
    });
    expect(up.op.error).toBeUndefined();

    await page.goto(publicUrl);
    await expect(page.locator('main a[href^="//"]')).toHaveCount(0);
    await expect(page.locator('a[href*="evil.example"]')).toHaveCount(0);
    // Режется ссылка, а не блок: подпись кнопки на месте и значение видно.
    await expect(page.getByRole("link", { name: "PhishProtocol" })).toHaveAttribute("href", "#");
    await expect(page.getByRole("link", { name: "PhishBackslash" })).toHaveAttribute("href", "#");
    // Барьер не вырезает всё подряд — иначе «зелёный» ничего не значил бы.
    await expect(page.locator('main a[href="mailto:editor@verso.example"]')).toHaveCount(1);
    await expect(page.locator('main a[href="/docs"]')).toHaveCount(1);

    // Блок от этого не исчезает и не ломается: видны заголовок и текст.
    const body = await page.locator("main").innerText();
    expect(body).toContain("Чужой хост");
    expect(body).toContain("Свой путь");
  });

  // V17: `<img src>` — та же категория вывода, что href: значение приходит из
  // JSON-поля блока, а картинка принимает и `data:`, и пустую строку. Пустой
  // src особенно коварен: браузер разрешает его относительно текущей страницы,
  // и плитка тянет саму HTML-страницу как изображение.
  test("галерея блока не получает чужую схему, легальные картинки остаются", async ({ page }) => {
    const up = await trpc(page, "block.upsertMany", {
      entryId,
      blocks: [
        {
          type: "GALLERY",
          order: 0,
          isVisible: true,
          propsJson: JSON.stringify({
            title: "Картинки",
            images: [
              { src: "data:image/svg+xml,<svg onload=alert(1)>", alt: "ВекторData" },
              { src: "//evil.example/x.png", alt: "ВекторHost" },
              { src: "", alt: "ВекторПусто" },
              { src: "https://cdn.example/ok.png", alt: "ЛегальноСнаружи" },
              { src: "/uploads/ok.png", alt: "ЛегальноСвоё" },
            ],
          }),
        },
      ],
    });
    expect(up.op.error).toBeUndefined();

    await page.goto(publicUrl);
    await expect(page.locator('main img[src^="data:"]')).toHaveCount(0);
    await expect(page.locator('main img[src^="//"]')).toHaveCount(0);
    // Пустой атрибут — это не «нет картинки», а запрос самой страницы.
    await expect(page.locator('main img[src=""]')).toHaveCount(0);
    await expect(page.locator('main img[src*="evil.example"]')).toHaveCount(0);
    // Остались ровно две легальные плитки, а не «что-то показала»: фильтр
    // отсекает значения, а не всю галерею.
    await expect(page.locator("main img")).toHaveCount(2);
    await expect(page.locator('main img[src="https://cdn.example/ok.png"]')).toHaveCount(1);
    await expect(page.locator('main img[src="/uploads/ok.png"]')).toHaveCount(1);
    await expect(page.getByText("Картинки")).toBeVisible();
  });

  test("cleanup", async ({ page }) => {
    if (entryId)
      expect((await trpc(page, "entry.remove", { id: entryId })).op.error).toBeUndefined();
    if (collectionId)
      expect(
        (await trpc(page, "collection.remove", { id: collectionId })).op.error,
      ).toBeUndefined();
  });
});
