import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import BlockEditor from "@/components/blocks/BlockEditor";
import { asSafeHref } from "@/lib/safe-link";
import { galleryImages } from "@/lib/og-image";

/**
 * V18: редактор обязан говорить правду о том, что сделает барьер вывода.
 *
 * Билдер показывает «Превью» тем же `BlockRender`, поэтому отбракованное
 * значение видно, но не объяснено: поле «Ссылка кнопки» принимает
 * `//evil.example/x` без единого слова и на странице даёт `href="#"`, а
 * галерея молча теряет плитки с `data:` и пустым `src`. Проверки ниже
 * фиксируют обратное: предупреждение появляется ровно там, где барьер собьёт
 * значение, и не появляется на легальных формах.
 */
const edit = (type: string, value: Record<string, unknown>) =>
  renderToStaticMarkup(<BlockEditor type={type} value={value} onChange={() => {}} />);

describe("редактор HERO/CTA предупреждает, что ссылка не пройдёт барьер", () => {
  const REJECTED = [
    "//evil.example/x",
    "/\\evil.example/x",
    "javascript:alert(1)",
    "data:text/html,x",
    "example.com/x",
  ];
  for (const href of REJECTED) {
    it(`герой: «${href}» помечен`, () => {
      expect(asSafeHref(href), "премисса: барьер обязан сбивать это значение в «#»").toBe("#");
      const html = edit("HERO", { ctaHref: href, ctaLabel: "Кнопка" });
      expect(html).toContain('role="status"');
      expect(html).toContain("Барьер не пропустит этот адрес");
      expect(html).toContain("кнопка останется без ссылки");
    });
  }
  for (const href of ["/docs", "https://example.com/x", "#price", "mailto:a@b.c", "tel:+123"]) {
    it(`герой: легальное «${href}» не помечен`, () => {
      expect(asSafeHref(href), "премисса: значение проходит барьер").not.toBe("#");
      expect(edit("HERO", { ctaHref: href })).not.toContain('role="status"');
    });
  }
  it("пустое значение не считается ошибкой: кнопка без ссылки — норма дефолта", () => {
    expect(edit("HERO", { ctaHref: "" })).not.toContain('role="status"');
    expect(edit("HERO", {})).not.toContain('role="status"');
  });
  it("кнопка CTA проверяется тем же барьером, что и герой", () => {
    expect(asSafeHref("//evil.example/x")).toBe("#");
    expect(edit("CTA", { buttonHref: "//evil.example/x" })).toContain('role="status"');
    expect(edit("CTA", { buttonHref: "/docs" })).not.toContain('role="status"');
  });
});

describe("редактор GALLERY считает плитки, которые не появятся", () => {
  it("три отбракованные из пяти названы числом", () => {
    const images = [
      { src: "https://cdn.example/a.png", alt: "1" },
      { src: "data:image/svg+xml,<svg>", alt: "2" },
      { src: "/uploads/b.png", alt: "3" },
      { src: "", alt: "4" },
      { src: "//evil.example/c.png", alt: "5" },
    ];
    // Премисса: доживают ровно две плитки из пяти, иначе счётчик ниже может
    // совпасть с любым другим разбором списка.
    expect(galleryImages(images)).toHaveLength(2);
    const html = edit("GALLERY", { images });
    expect(html).toContain("3 плитки не появятся на странице");
    expect(html).toContain("недопустимый src");
    expect(html).toContain('role="status"');
  });

  it("легальный список не получает предупреждения", () => {
    const html = edit("GALLERY", {
      images: [
        { src: "https://cdn.example/a.png", alt: "1" },
        { src: "/uploads/b.png?v=2", alt: "2" },
      ],
    });
    expect(html).not.toContain('role="status"');
  });

  it("подсказка называет обе легальные формы, а не одну", () => {
    const html = edit("GALLERY", { images: [] });
    expect(html).toContain("https://… или свой путь /uploads/…");
    expect(html).not.toContain('role="status"');
  });

  it("пустой src и отсутствующее поле считаются одинаково", () => {
    expect(edit("GALLERY", { images: [{ src: "", alt: "x" }] })).toContain(
      "1 плитка не появится на странице",
    );
    expect(edit("GALLERY", { images: [{ alt: "без src" }] })).toContain("1 плитка не появится на странице");
  });

  it("строки вместо объектов — та же форма, что принимает рендер", () => {
    const html = edit("GALLERY", { images: ["https://cdn.example/a.png", "data:text/html,x"] });
    expect(html).toContain("1 плитка не появится на странице");
  });

  it("нелист value.images не превращается в счётчик мусора", () => {
    // Без проверки на массив «длина» считается по строке: «12 плиток не
    // появятся» для адреса, введённого не в том поле.
    expect(edit("GALLERY", { images: "https://cdn.example/a.png" })).not.toContain('role="status"');
    expect(edit("GALLERY", { images: null })).not.toContain('role="status"');
    expect(edit("GALLERY", {})).not.toContain('role="status"');
  });
});
