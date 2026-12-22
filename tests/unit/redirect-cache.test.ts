import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_REDIRECT_CACHE_MAX_ENTRIES,
  DEFAULT_REDIRECT_CACHE_TTL_MS,
  MAX_REDIRECT_CACHE_TTL_MS,
  clearRedirectCache,
  getCachedRedirect,
  redirectCacheTtlMs,
  setCachedRedirect,
} from "@/lib/redirect-cache";

const row = { toPath: "/new", statusCode: 301, isActive: true };

beforeEach(() => {
  clearRedirectCache();
});

describe("redirectCacheTtlMs", () => {
  it("пустое/unset значение → дефолт", () => {
    expect(redirectCacheTtlMs(undefined)).toBe(DEFAULT_REDIRECT_CACHE_TTL_MS);
    expect(redirectCacheTtlMs("")).toBe(DEFAULT_REDIRECT_CACHE_TTL_MS);
    expect(redirectCacheTtlMs("   ")).toBe(DEFAULT_REDIRECT_CACHE_TTL_MS);
  });

  it("принимает 0 (выключено) и целые миллисекунды до часа", () => {
    expect(redirectCacheTtlMs("0")).toBe(0);
    expect(redirectCacheTtlMs("15000")).toBe(15_000);
    expect(redirectCacheTtlMs(String(MAX_REDIRECT_CACHE_TTL_MS))).toBe(
      MAX_REDIRECT_CACHE_TTL_MS,
    );
  });

  it.each(["-1", "1.5", "abc", "Infinity", String(MAX_REDIRECT_CACHE_TTL_MS + 1)])(
    "некорректное значение %s откатывается к дефолту",
    (raw) => {
      expect(redirectCacheTtlMs(raw)).toBe(DEFAULT_REDIRECT_CACHE_TTL_MS);
    },
  );
});

describe("TTL-кэш редиректов", () => {
  it("промах до записи и попадание после", () => {
    expect(getCachedRedirect("/old")).toBeUndefined();
    setCachedRedirect("/old", row, { ttlMs: 1000, now: 100 });
    expect(getCachedRedirect("/old", 200)).toEqual({ value: row });
  });

  it("кэширует отрицательный ответ (null), не путая его с промахом", () => {
    setCachedRedirect("/missing", null, { ttlMs: 1000, now: 100 });
    expect(getCachedRedirect("/missing", 200)).toEqual({ value: null });
  });

  it("запись истекает на границе TTL и удаляется", () => {
    setCachedRedirect("/old", row, { ttlMs: 1000, now: 100 });
    expect(getCachedRedirect("/old", 1099)).toEqual({ value: row });
    expect(getCachedRedirect("/old", 1100)).toBeUndefined();
    setCachedRedirect("/old", row, { ttlMs: 1000, now: 2000 });
    expect(getCachedRedirect("/old", 3001)).toBeUndefined();
  });

  it("ttl=0 выключает кэш", () => {
    setCachedRedirect("/old", row, { ttlMs: 0, now: 100 });
    expect(getCachedRedirect("/old", 101)).toBeUndefined();
  });

  it("перезапись пути обновляет значение и срок", () => {
    setCachedRedirect("/old", null, { ttlMs: 1000, now: 100 });
    setCachedRedirect("/old", row, { ttlMs: 5000, now: 500 });
    expect(getCachedRedirect("/old", 1500)).toEqual({ value: row });
  });

  it("вытесняет самый старый путь при переполнении", () => {
    setCachedRedirect("/a", row, { ttlMs: 1000, now: 100, maxEntries: 2 });
    setCachedRedirect("/b", row, { ttlMs: 1000, now: 100, maxEntries: 2 });
    setCachedRedirect("/c", row, { ttlMs: 1000, now: 100, maxEntries: 2 });
    expect(getCachedRedirect("/a", 200)).toBeUndefined();
    expect(getCachedRedirect("/b", 200)).toEqual({ value: row });
    expect(getCachedRedirect("/c", 200)).toEqual({ value: row });
  });

  it("попадание омолаживает путь: вытесняется давно не запрашиваемый", () => {
    setCachedRedirect("/a", row, { ttlMs: 1000, now: 100, maxEntries: 2 });
    setCachedRedirect("/b", row, { ttlMs: 1000, now: 100, maxEntries: 2 });
    // /a запросили снова — теперь он «свежее» /b.
    expect(getCachedRedirect("/a", 150)).toEqual({ value: row });
    setCachedRedirect("/c", row, { ttlMs: 1000, now: 200, maxEntries: 2 });
    expect(getCachedRedirect("/b", 250)).toBeUndefined();
    expect(getCachedRedirect("/a", 250)).toEqual({ value: row });
    expect(getCachedRedirect("/c", 250)).toEqual({ value: row });
  });

  it("по умолчанию вместимость ограничена", () => {
    expect(DEFAULT_REDIRECT_CACHE_MAX_ENTRIES).toBeGreaterThan(0);
    for (let i = 0; i <= DEFAULT_REDIRECT_CACHE_MAX_ENTRIES; i += 1) {
      setCachedRedirect(`/p${i}`, null, {
        ttlMs: 60_000,
        now: 1000,
      });
    }
    expect(getCachedRedirect("/p0", 2000)).toBeUndefined();
    expect(getCachedRedirect(`/p${DEFAULT_REDIRECT_CACHE_MAX_ENTRIES}`, 2000)).toEqual({
      value: null,
    });
  });

  it("clearRedirectCache сбрасывает всё", () => {
    setCachedRedirect("/a", row, { ttlMs: 1000, now: 100 });
    setCachedRedirect("/b", null, { ttlMs: 1000, now: 100 });
    clearRedirectCache();
    expect(getCachedRedirect("/a", 200)).toBeUndefined();
    expect(getCachedRedirect("/b", 200)).toBeUndefined();
  });
});
