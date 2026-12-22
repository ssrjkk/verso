import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { pluralRu } from "@/lib/text";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ page?: string }> };

const PAGE_SIZE = 50;

/** «1»/«»/мусор/отрицательное → первая страница. Потолок по total — ниже. */
export function resolvePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const page = Number.parseInt(value ?? "1", 10);
  return Number.isFinite(page) && page > 1 ? page : 1;
}

const COLLECTION_META = { id: true, name: true, slug: true, description: true } as const;
const ENTRY_CARD_SELECT = {
  id: true,
  title: true,
  slug: true,
  excerpt: true,
  publishedAt: true,
  updatedAt: true,
} as const;
const ENTRY_ORDER = [{ publishedAt: "desc" as const }, { updatedAt: "desc" as const }];

/**
 * Одна страница коллекции + честное число всех опубликованных записей.
 *
 * раньше страница брала `collection.entries` с `take: 50` и печатала это
 * число как «N публикаций»: у коллекции со 137 записями сайт утверждал 50 и
 * никогда не показывал остальные 87. Здесь total считается `count()`, а
 * карточки — `skip/take`, поэтому счётчик и навигация не расходятся.
 */
const getCollectionPage = cache(async (slug: string, page: number) => {
  const collection = await prisma.collection.findUnique({ where: { slug }, select: COLLECTION_META });
  if (!collection) return null;

  const where = { collectionId: collection.id, status: "PUBLISHED" } as const;
  const total = await prisma.entry.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // Просят страницу дальше последней — отдаём последнюю, а не пустой список:
  // битая ссылка из старого шаринга не должна выглядеть как «записей нет».
  const current = Math.min(page, pageCount);
  const entries = await prisma.entry.findMany({
    where,
    orderBy: ENTRY_ORDER,
    skip: (current - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    select: ENTRY_CARD_SELECT,
  });
  return { ...collection, entries, total, current, pageCount };
});

function pageHref(slug: string, page: number): string {
  return page > 1 ? `/c/${slug}?page=${page}` : `/c/${slug}`;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = resolvePage((await searchParams).page);
  const collection = await getCollectionPage(slug, page);
  if (!collection) return {};

  const description = collection.description?.trim() || `Публикации коллекции «${collection.name}»`;
  const alternates = {
    canonical: pageHref(collection.slug, collection.current),
    ...(collection.current > 1 ? { prev: pageHref(collection.slug, collection.current - 1) } : {}),
    ...(collection.current < collection.pageCount ? { next: pageHref(collection.slug, collection.current + 1) } : {}),
  };
  return {
    title: collection.current > 1 ? `${collection.name} · страница ${collection.current}` : collection.name,
    description,
    openGraph: { title: collection.name, description, type: "website" },
    alternates,
  };
}

export default async function PublicCollectionPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const page = resolvePage((await searchParams).page);
  const collection = await getCollectionPage(slug, page);
  if (!collection) notFound();

  const fmt = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" });
  const hasPrev = collection.current > 1;
  const hasNext = collection.current < collection.pageCount;
  const firstOnPage = (collection.current - 1) * PAGE_SIZE;

  return (
    <div className="min-h-screen bg-paper text-ink-950 dark:bg-ink-950 dark:text-on-ink">
      <header className="border-b border-ink-950/10 bg-paper/85 backdrop-blur dark:border-white/10 dark:bg-ink-950/85">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-6 py-4">
          <Link href="/" className="inline-flex items-center gap-2">
            <span
              aria-hidden="true"
              className="grid size-7 place-items-center rounded-[2px] bg-accent-strong font-mono text-[10px] font-semibold text-white"
            >
              V
            </span>
            <span className="font-display text-lg font-bold">Verso</span>
          </Link>
          <Link
            href="/"
            className="font-mono text-[10px] uppercase tracking-[0.14em] text-stone-600 hover:text-accent-ink dark:text-stone-400 dark:hover:text-accent-soft"
          >
            На главную
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl px-6 py-10 sm:py-14">
        <header className="max-w-2xl font-editorial">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-accent-ink dark:text-accent-soft">
            Коллекция · {collection.total}{" "}
            {pluralRu(collection.total, "публикация", "публикации", "публикаций")}
            {collection.pageCount > 1 ? ` · страница ${collection.current} из ${collection.pageCount}` : ""}
          </p>
          <h1 className="mt-3 font-display text-4xl font-bold leading-tight tracking-[-0.03em] sm:text-5xl">
            {collection.name}
          </h1>
          {collection.description ? (
            <p className="mt-4 text-base leading-relaxed text-stone-600 dark:text-stone-300">
              {collection.description}
            </p>
          ) : null}
        </header>

        {collection.entries.length > 0 ? (
          <ul className="mt-10 border-t border-ink-950/20 font-editorial dark:border-white/20" role="list">
            {collection.entries.map((entry, index) => {
              const date = entry.publishedAt ?? entry.updatedAt;
              return (
                <li key={entry.id} className="border-b border-ink-950/10 dark:border-white/10">
                  <Link
                    href={`/p/${collection.slug}/${entry.slug}`}
                    className="group grid gap-2 py-5 focus-visible:outline-none sm:grid-cols-[7rem_1fr] sm:gap-5"
                  >
                    <div className="flex items-baseline gap-3 sm:flex-col sm:gap-1">
                      <span className="font-mono text-[10px] text-stone-600 dark:text-stone-400">
                        {String(firstOnPage + index + 1).padStart(2, "0")}
                      </span>
                      <time
                        dateTime={date.toISOString()}
                        className="font-mono text-[10px] uppercase tracking-[0.12em] text-stone-600 dark:text-stone-400"
                      >
                        {fmt.format(date)}
                      </time>
                    </div>
                    <div>
                      <h2 className="font-display text-xl font-semibold leading-snug tracking-[-0.015em] group-hover:text-accent-ink dark:group-hover:text-accent-soft">
                        {entry.title}
                      </h2>
                      {entry.excerpt ? (
                        <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-stone-600 dark:text-stone-400">
                          {entry.excerpt}
                        </p>
                      ) : null}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="mt-10 border border-dashed border-ink-950/20 p-10 text-center text-sm text-stone-600 dark:border-white/20 dark:text-stone-400">
            В этой коллекции пока нет опубликованных записей.
          </div>
        )}

        {hasPrev || hasNext ? (
          <nav
            aria-label="Страницы коллекции"
            className="mt-8 flex flex-wrap items-center justify-between gap-3"
          >
            {hasPrev ? (
              <Link
                href={pageHref(collection.slug, collection.current - 1)}
                rel="prev"
                className="rounded-sm border border-ink-950/15 px-4 py-2 text-sm font-semibold hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:border-white/15"
              >
                ← Раньше
              </Link>
            ) : (
              <span aria-hidden="true" />
            )}
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-stone-600 dark:text-stone-400">
              {firstOnPage + 1}–{firstOnPage + collection.entries.length} из {collection.total}
            </span>
            {hasNext ? (
              <Link
                href={pageHref(collection.slug, collection.current + 1)}
                rel="next"
                className="rounded-sm border border-ink-950/15 px-4 py-2 text-sm font-semibold hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:border-white/15"
              >
                Позже →
              </Link>
            ) : (
              <span aria-hidden="true" />
            )}
          </nav>
        ) : null}
      </main>

      <footer className="border-t border-ink-950/10 py-6 dark:border-white/10">
        <p className="mx-auto w-full max-w-4xl px-6 font-mono text-[10px] uppercase tracking-[0.12em] text-stone-600 dark:text-stone-400">
          Опубликовано в <span className="font-semibold text-stone-700 dark:text-stone-200">Verso</span>
        </p>
      </footer>
    </div>
  );
}
