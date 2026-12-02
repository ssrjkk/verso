/**
 * Барьер для `href` на публичной странице записи (V11).
 *
 * Поле типа `url` валидится только в момент записи (collection-schema.ts,
 * «только http(s)-ссылки»). Схема коллекции меняется независимо от записей:
 * поле `text` с `javascript:alert(1)` потом перекрашивается в `url` — и значение
 * остаётся лежать в fieldsJson, а на /p/[collection]/[slug] из него строится
 * живая ссылка. Тот же класс дефекта, что `safeImageUrl` (og-image.ts) и
 * `safeInternalPath` (safe-redirect.ts): доверять надо месту вывода, а не
 * месту ввода.
 */
import { describe, expect, it } from "vitest";
import { safeExternalHref } from "@/lib/safe-link";

describe("safeExternalHref", () => {
  it("пустое и не-строка -> пусто", () => {
    expect(safeExternalHref(undefined)).toBe("");
    expect(safeExternalHref("")).toBe("");
    expect(safeExternalHref("   ")).toBe("");
    expect(safeExternalHref(null as unknown as string)).toBe("");
    expect(safeExternalHref(7 as unknown as string)).toBe("");
  });

  it("нормальные http(s)-адреса проходят без изменений", () => {
    expect(safeExternalHref("https://example.com/a?b=c#d")).toBe("https://example.com/a?b=c#d");
    expect(safeExternalHref("http://example.com")).toBe("http://example.com/");
    expect(safeExternalHref("  https://ok.example/x  ")).toBe("https://ok.example/x");
  });

  it("свой путь остаётся своим путём, query и hash сохраняются", () => {
    expect(safeExternalHref("/pricing")).toBe("/pricing");
    expect(safeExternalHref("/c/posts?page=2#top")).toBe("/c/posts?page=2#top");
    expect(safeExternalHref("/")).toBe("/");
  });

  it("схемы-ловушки отсекаются", () => {
    const hostile = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "JAVASCRIPT:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java\u0000script:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://example.com/8e3a",
      "view-source:https://example.com",
      "mailto:hack@example.com",
      "tel:+1234567890",
    ];
    for (const value of hostile) {
      expect(safeExternalHref(value), value).toBe("");
    }
  });

  it("чужой хост под видом относительного пути отсекается", () => {
    for (const value of [
      "//evil.com/x",
      "\\\\evil.com\\x",
      "\\evil.com",
      "https:/\\evil.com",
      "http://evil.com\\@example.com",
    ]) {
      expect(safeExternalHref(value), value).toBe("");
    }
  });

  it("непарсящийся мусор не превращается в ссылку", () => {
    expect(safeExternalHref("https://")).toBe("");
    expect(safeExternalHref("http://%20%")).toBe("");
    expect(safeExternalHref("not a url")).toBe("");
    // Без схемы и не с `/` — это не адрес и не путь: лучше текст, чем битая
    // относительная ссылка на несуществующую страницу.
    expect(safeExternalHref("example.com/x")).toBe("");
  });
});
