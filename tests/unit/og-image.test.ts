import { describe, it, expect } from "vitest";
import { safeImageUrl, galleryImages } from "@/lib/og-image";

describe("safeImageUrl", () => {
  it.each([
    ["https://cdn.example.com/a.png", "https://cdn.example.com/a.png"],
    ["http://cdn.example.com/a.png", "http://cdn.example.com/a.png"],
    ["cdn.example.com/a.png", "https://cdn.example.com/a.png"],
    ["  https://ok.example/a.png  ", "https://ok.example/a.png"],
    ["/uploads/og/ab12cd.png", "/uploads/og/ab12cd.png"],
    // V17: `pathname` без `search` молча убивает версионированные и подписанные
    // адреса — `/og.png?v=3` превращается в `/og.png`, то есть в другой объект.
    ["/uploads/og/ab12cd.png?v=3", "/uploads/og/ab12cd.png?v=3"],
    ["/uploads/og/ab12cd.png?v=3&t=4", "/uploads/og/ab12cd.png?v=3&t=4"],
    ["/uploads/og/ab12cd.png#x", "/uploads/og/ab12cd.png#x"],
    ["https://cdn.example.com/a.png?v=3", "https://cdn.example.com/a.png?v=3"],
  ])("keeps %s", (input, expected) => {
    expect(safeImageUrl(input)).toBe(expected);
  });

  // Схемы, которые браузер исполняет или которые уводят на чужой домен.
  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "vbscript:msgbox(1)",
    "blob:https://x/y",
    "about:blank",
    "//evil.example/a.png",
    "/\\evil.example/a.png",
    "\\\\evil.example\\a.png",
    "/uploads/a.png\\",
    "<script>alert(1)</script>",
    "/a b.png",
    "https://",
    "",
    "   ",
    "\njavascript:alert(1)",
  ])("drops %s", (input) => {
    expect(safeImageUrl(input)).toBe("");
  });

  it("drops an absent field", () => {
    expect(safeImageUrl(undefined)).toBe("");
  });
});

// V18: список плиток — та же функция для рендера и редактора. Отдельные
// проверки нужны потому, что редактор считает по ней «сколько плиток не
// появится»: ошибка здесь уводит не только вывод, но и обещание в интерфейсе.
describe("galleryImages", () => {
  it("оставляет только прошедшие барьер и сохраняет alt", () => {
    expect(
      galleryImages([
        { src: "https://cdn.example/a.png", alt: "A" },
        { src: "data:image/svg+xml,<svg/>", alt: "B" },
        { src: "/uploads/b.png?v=2", alt: "B" },
        { src: "", alt: "C" },
        { alt: "без src" },
        { src: "//evil.example/c.png", alt: "D" },
      ]),
    ).toEqual([
      { src: "https://cdn.example/a.png", alt: "A" },
      { src: "/uploads/b.png?v=2", alt: "B" },
    ]);
  });

  it("массив строк — поддерживаемая форма, alt пустой", () => {
    expect(galleryImages(["https://cdn.example/a.png", "blob:https://x/y", "/uploads/b.png"])).toEqual([
      { src: "https://cdn.example/a.png", alt: "" },
      { src: "/uploads/b.png", alt: "" },
    ]);
  });

  it("не массив и null дают пустой список, а не падение", () => {
    expect(galleryImages(undefined)).toEqual([]);
    expect(galleryImages(null)).toEqual([]);
    expect(galleryImages("https://cdn.example/a.png")).toEqual([]);
    expect(galleryImages({ src: "https://cdn.example/a.png" })).toEqual([]);
  });

  it("элементы не-объекты не роняют разбор", () => {
    expect(galleryImages([null, 1, true, ["x"], "https://cdn.example/a.png"])).toEqual([
      { src: "https://cdn.example/a.png", alt: "" },
    ]);
  });

  it("число плиток на выходе никогда не больше числа на входе", () => {
    const input = [
      { src: "https://cdn.example/a.png" },
      { src: "javascript:alert(1)" },
      "https://cdn.example/b.png",
      {},
      null,
    ];
    expect(galleryImages(input).length).toBeLessThanOrEqual(input.length);
  });
});
