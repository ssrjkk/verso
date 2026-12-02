import { test, expect, type Page } from "@playwright/test";

test.use({ storageState: "tests/e2e/.auth/admin.json" });

// Замерено на этом дереве: если window.requestAnimationFrame не вызывает
// колбэки (так браузер ведёт себя в скрытой/фоновой вкладке), на дашборде
// оставались пустые оболочки — .recharts-bar-rectangle и .recharts-pie-sector
// присутствуют, <path> внутри них ноль. Причина в recharts 3.10: дефолт
// isAnimationActive:'auto' на клиенте означает «анимировать», а
// JavascriptAnimate стартует с animationElapsedTime=0, где бар интерполируется
// от height=0 (у сектора — от нулевого радиуса). Время кадра даёт
// RequestAnimationFrameTimeoutController, то есть прогресс возможен только из
// тика rAF. Сводке редакции анимация не сообщает ничего, поэтому финальная
// геометрия обязана быть в DOM до первого кадра.
const FROZEN_RAF = () => {
  window.requestAnimationFrame = () => 0;
  window.cancelAnimationFrame = () => {};
};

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

/** Запись в этапе и со статусом PUBLISHED: попадает и в столбцы, и в круг. */
async function seedPublishedEntry(page: Page): Promise<void> {
  const cols = await trpc(page, "collection.list", undefined, true);
  const posts = ((cols.op.result?.data.json ?? []) as Array<{ id: string; slug: string }>)
    .find((c) => c.slug === "posts");
  expect(posts, "seed collection posts").toBeTruthy();
  const stages = await trpc(page, "workflow.stages", undefined, true);
  const stage = ((stages.op.result?.data.json ?? []) as Array<{ id: string }>).find((s) => s.id);
  expect(stage, "seed workflow stage").toBeTruthy();

  const created = await trpc(page, "entry.create", {
    collectionId: posts!.id,
    title: `E2E chart ${Date.now()}`,
    stageId: stage!.id,
  });
  const id = (created.op.result?.data.json as { id: string }).id;
  expect(id, "entry created").toBeTruthy();
  const pub = await trpc(page, "entry.publish", { id });
  expect(pub.status, "entry published").toBe(200);
}

async function boxes(page: Page, selector: string): Promise<Array<{ w: number; h: number }>> {
  return page.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const b = (el as SVGGraphicsElement).getBBox();
      return { w: b.width, h: b.height };
    }),
  );
}

test("без тиков rAF столбцы публикаций нарисованы", async ({ page }) => {
  await seedPublishedEntry(page);
  await page.addInitScript(FROZEN_RAF);
  await page.goto("/dashboard", { waitUntil: "load" });
  // Отдельно от высоты: если бы страница не отрисовалась вовсе, падало бы здесь,
  // а не выглядело как «график пустой».
  await expect(page.locator(".recharts-bar-rectangle").first()).toBeAttached({ timeout: 15000 });
  const shapes = await boxes(page, ".recharts-bar-rectangle path");
  expect(shapes.length, "ни одного нарисованного бара").toBeGreaterThan(0);
  expect(Math.max(...shapes.map((s) => s.h)), "бары схлопнуты в нулевую высоту").toBeGreaterThan(0);
});

test("без тиков rAF сектор статусов нарисован", async ({ page }) => {
  await seedPublishedEntry(page);
  await page.addInitScript(FROZEN_RAF);
  await page.goto("/dashboard", { waitUntil: "load" });
  await expect(page.locator(".recharts-pie-sector").first()).toBeAttached({ timeout: 15000 });
  const shapes = await boxes(page, ".recharts-pie-sector path");
  expect(shapes.length, "ни одного нарисованного сектора").toBeGreaterThan(0);
  expect(shapes[0].w, "сектор схлопнут по ширине").toBeGreaterThan(0);
  expect(shapes[0].h, "сектор схлопнут по высоте").toBeGreaterThan(0);
});

// Контроль без заморозки: та же разметка в обычном браузере даёт ненулевую
// геометрию, значит ноль выше — свойство приложения, а не сломанный замер.
test("в обычном браузере бары и секторы нарисованы", async ({ page }) => {
  await seedPublishedEntry(page);
  await page.goto("/dashboard", { waitUntil: "load" });
  await expect(page.locator(".recharts-bar-rectangle path").first()).toBeAttached({ timeout: 15000 });
  await expect(page.locator(".recharts-pie-sector path").first()).toBeAttached({ timeout: 15000 });
  const bars = await boxes(page, ".recharts-bar-rectangle path");
  const sectors = await boxes(page, ".recharts-pie-sector path");
  expect(Math.max(...bars.map((s) => s.h))).toBeGreaterThan(0);
  expect(Math.max(...sectors.map((s) => s.w))).toBeGreaterThan(0);
});
