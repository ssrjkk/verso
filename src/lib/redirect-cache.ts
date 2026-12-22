/**
 * Небольшой TTL-кэш SEO-редиректов для `src/proxy.ts`.
 *
 * Proxy выполняется на каждый GET/HEAD страницы, и без кэша каждый запрос
 * (включая 404-пути, которых нет в таблице) делал бы `Redirect.findUnique`.
 * Здесь кэшируются и положительные ответы, и отрицательные (null), поэтому
 * БД читается один раз на путь за TTL.
 *
 * Состояние лежит в `globalThis` под строковым ключом, а не в модульной
 * переменной: proxy и tRPC-роутер в production-сборке Next.js живут в разных
 * бандлах одного процесса, и только общий global позволяет мутациям
 * (`seo.upsertRedirect` / `toggleRedirect` / `removeRedirect`) сразу сбросить
 * кэш, не дожидаясь TTL. Если процесс всё же перезапущен или запись изменена
 * в обход tRPC (Prisma Studio, seed), изменения подхватятся через TTL.
 *
 * `REDIRECT_CACHE_TTL_MS` управляет временем жизни: 0 полностью выключает
 * кэш, некорректное значение откатывается к безопасному дефолту.
 */

export interface CachedRedirect {
  toPath: string;
  statusCode: number;
  isActive: boolean;
}

interface CacheEntry {
  value: CachedRedirect | null;
  expiresAt: number;
}

export const DEFAULT_REDIRECT_CACHE_TTL_MS = 30_000;
export const MAX_REDIRECT_CACHE_TTL_MS = 60 * 60_000;
export const DEFAULT_REDIRECT_CACHE_MAX_ENTRIES = 1000;

const CACHE_SLOT = "__versoRedirectCache_v1";

interface CacheGlobal {
  [CACHE_SLOT]?: Map<string, CacheEntry>;
}

function cacheMap(): Map<string, CacheEntry> {
  const globalStore = globalThis as unknown as CacheGlobal;
  let map = globalStore[CACHE_SLOT];
  if (!map) {
    map = new Map<string, CacheEntry>();
    globalStore[CACHE_SLOT] = map;
  }
  return map;
}

export function redirectCacheTtlMs(
  raw: string | undefined = process.env.REDIRECT_CACHE_TTL_MS,
): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_REDIRECT_CACHE_TTL_MS;
  const ttl = Number(raw);
  if (!Number.isInteger(ttl) || ttl < 0 || ttl > MAX_REDIRECT_CACHE_TTL_MS) {
    return DEFAULT_REDIRECT_CACHE_TTL_MS;
  }
  return ttl;
}

/**
 * Возвращает `{ value }` при попадании (включая закэшированный null) и
 * `undefined` при промахе или истёкшем TTL. Попадание омолаживает запись в
 * Map, чтобы вытеснялись давно не запрашиваемые пути.
 */
export function getCachedRedirect(
  fromPath: string,
  now: number = Date.now(),
): { value: CachedRedirect | null } | undefined {
  const map = cacheMap();
  const entry = map.get(fromPath);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    map.delete(fromPath);
    return undefined;
  }
  map.delete(fromPath);
  map.set(fromPath, entry);
  return { value: entry.value };
}

export function setCachedRedirect(
  fromPath: string,
  value: CachedRedirect | null,
  options: { now?: number; ttlMs?: number; maxEntries?: number } = {},
): void {
  const ttlMs = options.ttlMs ?? redirectCacheTtlMs();
  if (ttlMs <= 0) return;
  const now = options.now ?? Date.now();
  const maxEntries = options.maxEntries ?? DEFAULT_REDIRECT_CACHE_MAX_ENTRIES;
  const map = cacheMap();
  map.delete(fromPath);
  map.set(fromPath, { value, expiresAt: now + ttlMs });
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function clearRedirectCache(): void {
  cacheMap().clear();
}
