import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

const db = vi.hoisted(() => ({
  collectionFindUnique: vi.fn(),
  entryFindFirst: vi.fn(),
  entryFindMany: vi.fn(),
  entryCount: vi.fn(),
}));

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    const err = new Error("NEXT_NOT_FOUND") as Error & { digest: string };
    err.digest = "NEXT_NOT_FOUND";
    throw err;
  }),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    collection: { findUnique: db.collectionFindUnique },
    entry: { findFirst: db.entryFindFirst, findMany: db.entryFindMany, count: db.entryCount },
  },
}));

vi.mock("next/navigation", () => ({ notFound }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import PublicEntryPage, { generateMetadata as entryMetadata } from "@/app/p/[collection]/[slug]/page";
import PublicCollectionPage, { generateMetadata as collectionMetadata, resolvePage } from "@/app/c/[slug]/page";

const updatedAt = new Date("2026-02-03T04:05:06.000Z");

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: "e1",
    title: "Привет, мир",
    slug: "privet",
    excerpt: "Короткое описание",
    status: "PUBLISHED",
    seoTitle: null,
    seoDescription: null,
    ogImageUrl: null,
    canonicalUrl: null,
    noIndex: false,
    publishedAt: new Date("2026-02-01T00:00:00.000Z"),
    updatedAt,
    collection: { slug: "posts", name: "Статьи" },
    blocks: [
      {
        id: "b1",
        type: "HERO",
        propsJson: JSON.stringify({ title: "Блок-заголовок", ctaLabel: "Вперёд", ctaHref: "javascript:alert(1)" }),
        isVisible: true,
        order: 0,
      },
    ],
    tags: [{ tag: { name: "новости", color: "#ff0000" } }],
    ...overrides,
  };
}

function params<T extends Record<string, string>>(value: T) {
  return { params: Promise.resolve(value) };
}

beforeEach(() => {
  db.collectionFindUnique.mockReset();
  db.entryFindFirst.mockReset();
  db.entryFindMany.mockReset();
  db.entryCount.mockReset();
  db.entryFindMany.mockResolvedValue([]);
  db.entryCount.mockResolvedValue(0);
  notFound.mockClear();
});

describe("public entry page", () => {
  it("metadata берёт SEO-поля записи", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(
      entry({
        seoTitle: "SEO-заголовок",
        seoDescription: "SEO-описание",
        ogImageUrl: "https://cdn.test/og.png",
        canonicalUrl: "https://site.test/canonical",
        noIndex: true,
      }),
    );

    const meta = await entryMetadata(params({ collection: "posts", slug: "privet" }));

    expect(meta.title).toBe("SEO-заголовок");
    expect(meta.description).toBe("SEO-описание");
    expect(meta.alternates).toEqual({ canonical: "https://site.test/canonical" });
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.openGraph).toMatchObject({
      type: "article",
      title: "SEO-заголовок",
      description: "SEO-описание",
      images: [{ url: "https://cdn.test/og.png" }],
    });
  });

  it("metadata падает обратно на title/excerpt и не ставит robots", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(entry());

    const meta = await entryMetadata(params({ collection: "posts", slug: "privet" }));

    expect(meta.title).toBe("Привет, мир");
    expect(meta.description).toBe("Короткое описание");
    expect(meta.robots).toBeUndefined();
    expect(meta.alternates).toBeUndefined();
  });

  it("metadata для отсутствующей записи пустая", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(null);
    await expect(entryMetadata(params({ collection: "posts", slug: "nope" }))).resolves.toEqual({});
  });

  // SEO-поля читаются с записи как написанные, а в разметку превращаются здесь.
  // Значение, которое барьер вывода отбрасывает, не имеет права попасть в
  // `<link rel=canonical>` или `og:image`: protocol-relative цель для canonical —
  // это чужой хост, а не опечатка автора.
  it("metadata не печатает каноник, который барьер href отбрасывает", async () => {
    for (const bad of ["//evil.example/x", "/\\evil.example/x"]) {
      db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
      db.entryFindFirst.mockResolvedValue(entry({ canonicalUrl: bad }));
      const meta = await entryMetadata(params({ collection: "posts", slug: "privet" }));
      expect(meta.alternates, bad).toBeUndefined();
    }
  });

  it("metadata сохраняет легальный каноник целиком", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(entry({ canonicalUrl: "https://site.test/a?v=1#b" }));
    const meta = await entryMetadata(params({ collection: "posts", slug: "privet" }));
    expect(meta.alternates).toEqual({ canonical: "https://site.test/a?v=1#b" });

    db.entryFindFirst.mockResolvedValue(entry({ canonicalUrl: "/docs" }));
    const own = await entryMetadata(params({ collection: "posts", slug: "privet" }));
    expect(own.alternates).toEqual({ canonical: "/docs" });
  });

  it("metadata не ставит og:image, который не доживёт до <img>", async () => {
    for (const bad of ["https://cdn.test/a b.png", "https://cdn.test/a\\b.png", "//evil.test/x.png"]) {
      db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
      db.entryFindFirst.mockResolvedValue(entry({ ogImageUrl: bad }));
      const meta = await entryMetadata(params({ collection: "posts", slug: "privet" }));
      expect((meta.openGraph as { images?: unknown }).images, bad).toBeUndefined();
    }
  });

  it("запрашивает только PUBLISHED и только видимые блоки по order", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(entry());

    await PublicEntryPage(params({ collection: "posts", slug: "privet" }));

    expect(db.entryFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { collectionId: "c1", slug: "privet", status: "PUBLISHED" },
        include: expect.objectContaining({
          blocks: { where: { isVisible: true }, orderBy: { order: "asc" } },
        }),
      }),
    );
  });

  it("рендерит заголовок, коллекцию, теги, дату и безопасный CTA", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(entry());

    const html = renderToStaticMarkup(await PublicEntryPage(params({ collection: "posts", slug: "privet" })));

    expect(html).toContain("Привет, мир");
    expect(html).toContain("Статьи");
    expect(html).toContain("Короткое описание");
    expect(html).toContain("новости");
    expect(html).toContain("Блок-заголовок");
    expect(html).toContain('href="#"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="/c/posts"');
  });

  it("показывает пустое состояние без блоков", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(entry({ blocks: [] }));

    const html = renderToStaticMarkup(await PublicEntryPage(params({ collection: "posts", slug: "privet" })));

    expect(html).toContain("У этой записи пока нет блоков");
  });

  it("несуществующая коллекция -> notFound", async () => {
    db.collectionFindUnique.mockResolvedValue(null);
    await expect(PublicEntryPage(params({ collection: "nope", slug: "x" }))).rejects.toThrow("NEXT_NOT_FOUND");
    expect(db.entryFindFirst).not.toHaveBeenCalled();
  });

  it("черновик -> notFound", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", slug: "posts", name: "Статьи" });
    db.entryFindFirst.mockResolvedValue(null);
    await expect(PublicEntryPage(params({ collection: "posts", slug: "draft" }))).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("public collection page", () => {
  const card = (i: number) => ({
    id: `e${i}`,
    title: `Запись ${i}`,
    slug: `post-${i}`,
    excerpt: null,
    publishedAt: new Date(`2026-0${(i % 8) + 1}-0${(i % 8) + 1}T00:00:00.000Z`),
    updatedAt,
  });

  it("счётчик берёт count(), а не число карточек на странице", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryCount.mockResolvedValue(137);
    db.entryFindMany.mockResolvedValue(Array.from({ length: 50 }, (_, i) => card(i)));

    const html = renderToStaticMarkup(
      await PublicCollectionPage({
        params: Promise.resolve({ slug: "cases" }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(html).toContain("137 публикаций");
    expect(html).not.toContain("· 50 публикац");
    expect(html).toContain("1–50 из 137");
  });

  it("согласует русский падеж счётчика", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryFindMany.mockResolvedValue([card(1)]);
    for (const [total, want] of [[1, "1 публикация"], [2, "2 публикации"], [5, "5 публикаций"], [21, "21 публикация"], [111, "111 публикаций"]] as const) {
      db.entryCount.mockResolvedValue(total);
      const html = renderToStaticMarkup(
        await PublicCollectionPage({
          params: Promise.resolve({ slug: "cases" }),
          searchParams: Promise.resolve({}),
        }),
      );
      expect(html, `total=${total}`).toContain(want);
    }
  });

  it("берёт страницу через skip/take и считает total отдельно", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryCount.mockResolvedValue(137);
    await PublicCollectionPage({
      params: Promise.resolve({ slug: "cases" }),
      searchParams: Promise.resolve({ page: "3" }),
    });
    expect(db.entryCount).toHaveBeenCalledWith({ where: { collectionId: "c1", status: "PUBLISHED" } });
    expect(db.entryFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { collectionId: "c1", status: "PUBLISHED" },
        orderBy: [{ publishedAt: "desc" }, { updatedAt: "desc" }],
        skip: 100,
        take: 50,
      }),
    );
  });

  it("страница дальше последней не даёт пустой список", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryCount.mockResolvedValue(60);
    db.entryFindMany.mockResolvedValue([card(51)]);

    const html = renderToStaticMarkup(
      await PublicCollectionPage({
        params: Promise.resolve({ slug: "cases" }),
        searchParams: Promise.resolve({ page: "99" }),
      }),
    );

    // 60 записей = 2 страницы: запрос на 99-ю обязан отдать 2-ю.
    expect(db.entryFindMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 50, take: 50 }));
    expect(html).toContain("страница 2 из 2");
    expect(html).not.toContain("пока нет опубликованных записей");
  });

  it("навигация: rel prev/next только там, где они есть", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryCount.mockResolvedValue(137);
    // Мок ведёт себя как настоящая таблица: страница отдаёт остаток строк.
    db.entryFindMany.mockImplementation(
      async ({ skip, take }: { skip: number; take: number }) =>
        Array.from({ length: Math.max(0, Math.min(take, 137 - skip)) }, (_, i) => card(skip + i + 1)),
    );

    const first = renderToStaticMarkup(
      await PublicCollectionPage({
        params: Promise.resolve({ slug: "cases" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(first).toContain('href="/c/cases?page=2"');
    expect(first).toContain('rel="next"');
    expect(first).not.toContain('rel="prev"');
    expect(first).toContain("1–50 из 137");
    // Нумерация сквозная: первая страница начинается с 01.
    expect(first).toContain(">01<");

    const last = renderToStaticMarkup(
      await PublicCollectionPage({
        params: Promise.resolve({ slug: "cases" }),
        searchParams: Promise.resolve({ page: "3" }),
      }),
    );
    expect(last).toContain('rel="prev"');
    expect(last).toContain('href="/c/cases?page=2"');
    expect(last).not.toContain('rel="next"');
    expect(last).toContain("101–137 из 137");
    // Сквозная нумерация: 101-я строка помечена 101, а не 01.
    expect(last).toContain(">101<");
  });

  it("рендерит карточки со ссылками на записи", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: "Наши работы" });
    db.entryCount.mockResolvedValue(2);
    db.entryFindMany.mockResolvedValue([
      { id: "e1", title: "Первый кейс", slug: "first", excerpt: "Описание", publishedAt: updatedAt, updatedAt },
      { id: "e2", title: "Второй кейс", slug: "second", excerpt: null, publishedAt: null, updatedAt },
    ]);

    const html = renderToStaticMarkup(
      await PublicCollectionPage({
        params: Promise.resolve({ slug: "cases" }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(html).toContain("Кейсы");
    expect(html).toContain("Наши работы");
    expect(html).toContain("Первый кейс");
    expect(html).toContain("Второй кейс");
    expect(html).toContain('href="/p/cases/first"');
    expect(html).toContain('href="/p/cases/second"');
  });

  it("одна страница -> никакой навигации", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryCount.mockResolvedValue(3);
    db.entryFindMany.mockResolvedValue([card(1), card(2), card(3)]);
    const html = renderToStaticMarkup(
      await PublicCollectionPage({
        params: Promise.resolve({ slug: "cases" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html).not.toContain("Страницы коллекции");
  });

  it("metadata берёт название и описание коллекции", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: "Наши работы" });
    const meta = await collectionMetadata({
      params: Promise.resolve({ slug: "cases" }),
      searchParams: Promise.resolve({}),
    });
    expect(meta.title).toBe("Кейсы");
    expect(meta.description).toBe("Наши работы");
    expect(meta.openGraph).toMatchObject({ title: "Кейсы", type: "website" });
    expect(meta.alternates).toEqual({ canonical: "/c/cases" });
  });

  it("metadata без описания даёт фолбэк", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    const meta = await collectionMetadata({
      params: Promise.resolve({ slug: "cases" }),
      searchParams: Promise.resolve({}),
    });
    expect(meta.description).toBe("Публикации коллекции «Кейсы»");
  });

  it("metadata страницы 2: canonical, prev и next", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryCount.mockResolvedValue(137);
    const meta = await collectionMetadata({
      params: Promise.resolve({ slug: "cases" }),
      searchParams: Promise.resolve({ page: "2" }),
    });
    expect(meta.title).toBe("Кейсы · страница 2");
    expect(meta.alternates).toEqual({
      canonical: "/c/cases?page=2",
      prev: "/c/cases",
      next: "/c/cases?page=3",
    });
  });

  it("битый ?page не ломает рендер", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Кейсы", slug: "cases", description: null });
    db.entryCount.mockResolvedValue(1);
    db.entryFindMany.mockResolvedValue([card(1)]);
    for (const raw of ["abc", "0", "-4", "1e9x", ""]) {
      const html = renderToStaticMarkup(
        await PublicCollectionPage({
          params: Promise.resolve({ slug: "cases" }),
          searchParams: Promise.resolve({ page: raw }),
        }),
      );
      expect(html, `page=${raw}`).toContain("Запись 1");
    }
    expect(db.entryFindMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0 }));
  });

  it("показывает пустое состояние коллекции", async () => {
    db.collectionFindUnique.mockResolvedValue({ id: "c1", name: "Пусто", slug: "empty", description: null });
    const html = renderToStaticMarkup(
      await PublicCollectionPage({
        params: Promise.resolve({ slug: "empty" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html).toContain("В этой коллекции пока нет опубликованных записей");
    expect(html).toContain("0 публикаций");
  });

  it("несуществующая коллекция -> notFound и ни одного запроса к записям", async () => {
    db.collectionFindUnique.mockResolvedValue(null);
    await expect(
      PublicCollectionPage({
        params: Promise.resolve({ slug: "nope" }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(db.entryCount).not.toHaveBeenCalled();
    expect(db.entryFindMany).not.toHaveBeenCalled();
  });

  it("resolvePage: мусор, ноль и массив -> первая страница", () => {
    expect(resolvePage(undefined)).toBe(1);
    expect(resolvePage("")).toBe(1);
    expect(resolvePage("2")).toBe(2);
    expect(resolvePage("0")).toBe(1);
    expect(resolvePage("-3")).toBe(1);
    expect(resolvePage("не число")).toBe(1);
    expect(resolvePage(["4", "5"])).toBe(4);
    expect(resolvePage("1e3")).toBe(1);
  });
});
