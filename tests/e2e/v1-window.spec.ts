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
  const j = (await r.json()) as Array<{ result?: { data: { json: unknown } }; error?: unknown }>;
  return { status: r.status(), op: j[0] };
}

type List = {
  data: Array<{ id: string }>;
  meta: { total: number; limit: number; offset: number; returned: number; hasMore: boolean };
};

// Живой сервер проверяет то, чего не видно на моках: что окна реально
// перекрывают коллекцию без потерь и дублей, а потолок держится в SQL.
test("v1: список оконруется, offset листает без потерь, потолок держится", async ({ page }) => {
  const ts = Date.now();
  const cols = await trpc(page, "collection.list", undefined, true);
  const posts = ((cols.op.result?.data.json ?? []) as Array<{ id: string; slug: string }>)
    .find((c) => c.slug === "posts");
  expect(posts, "seed posts").toBeTruthy();

  // Три публикации: окно проверяется только тогда, когда есть что отсекать.
  for (let i = 0; i < 3; i += 1) {
    const created = await trpc(page, "entry.create", {
      collectionId: posts!.id,
      title: `E2E window ${ts}-${i}`,
    });
    const entry = created.op.result?.data.json as { id: string };
    expect(entry.id, "запись создана").toBeTruthy();
    await trpc(page, "entry.publish", { id: entry.id });
  }

  const key = await trpc(page, "apiKey.create", { name: `e2e-window-${ts}`, scope: "READ" });
  expect(key.op.error).toBeUndefined();
  const raw = (key.op.result?.data.json as { raw: string }).raw;
  const list = async (qs: string): Promise<List> => {
    const res = await page.request.get(`/api/v1/posts${qs}`, { headers: { "x-api-key": raw } });
    expect(res.status()).toBe(200);
    return (await res.json()) as List;
  };

  const first = await list("?limit=2");
  expect(first.data.length).toBe(2);
  expect(first.meta.limit).toBe(2);
  expect(first.meta.offset).toBe(0);
  expect(first.meta.returned).toBe(2);
  expect(first.meta.total, "total считает всю коллекцию, а не окно").toBeGreaterThanOrEqual(3);
  expect(first.meta.hasMore, "за окном остались записи").toBe(true);

  // Перебор до конца: объединение окон = ровно total уникальных записей.
  const seen: string[] = [];
  for (let offset = 0; offset < first.meta.total; offset += 2) {
    const part = await list(`?limit=2&offset=${offset}`);
    expect(part.meta.offset).toBe(offset);
    expect(part.data.length).toBeLessThanOrEqual(2);
    seen.push(...part.data.map((e) => e.id));
    if (part.data.length === 0) break;
  }
  expect(new Set(seen).size, "окна не дублируют записи").toBe(seen.length);
  expect(seen.length, "окна не теряют записи").toBe(first.meta.total);

  // Потолок: просьба о 9999 записях не превращается в дамп коллекции.
  const greedy = await list("?limit=9999");
  expect(greedy.meta.limit, "применённый лимит — потолок, а не запрошенное число").toBe(100);
  expect(greedy.data.length).toBeLessThanOrEqual(100);

  // limit=0 — не «всё»: иначе за красивым параметром осталась бы дыра.
  expect((await list("?limit=0")).meta.limit).toBe(50);
});
