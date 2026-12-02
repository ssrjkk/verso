import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OgPreview from "@/components/seo/OgPreview";

const BASE = { title: "Заголовок", description: "Описание", url: "example.com/p" };
type Props = Parameters<typeof OgPreview>[0];

function markup(props: Partial<Props>) {
  return renderToStaticMarkup(<OgPreview {...BASE} {...props} />);
}

describe("OgPreview: og-image", () => {
  it("renders an absolute http(s) url", () => {
    expect(markup({ image: "https://cdn.example.com/a.png" })).toContain(
      'src="https://cdn.example.com/a.png"',
    );
  });

  it("adds the scheme when the field has none", () => {
    expect(markup({ image: "cdn.example.com/a.png" })).toContain(
      'src="https://cdn.example.com/a.png"',
    );
  });

  // Ключевое: в src не попадают схемы, которые браузер исполняет, и чужой host.
  for (const bad of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "vbscript:msgbox(1)",
    "//evil.example/a.png",
    "/\\evil.example/a.png",
    "https://",
  ]) {
    it(`drops ${bad.slice(0, 24)}`, () => {
      const html = markup({ image: bad });
      expect(html).not.toContain("<img");
      expect(html).toContain("Адрес отклонён");
    });
  }

  // «Нет og-изображения» — про пустое поле. Для заполненного, но отклонённого
  // адреса эта фраза ложь: автор видит «я ничего не ввёл» там, где барьер сказал «нет».
  it("пустое поле и отклонённый адрес называются разными словами", () => {
    expect(markup({ image: "" })).toContain("Нет og-изображения");
    expect(markup({})).toContain("Нет og-изображения");
    const rejected = markup({ image: "https://cdn.test/a b.png" });
    expect(rejected).not.toContain("Нет og-изображения");
    expect(rejected).toContain("Адрес отклонён");
  });

  // Панель SEO держит свой живой регион для загрузки списка. Статичное «нет
  // изображения» анонсировать нельзя: второй `role="status"` на странице ломает
  // единственность региона, по которой читалка ведёт автора.
  it("пустое состояние не живой регион, отказ — живой", () => {
    expect(markup({ image: "" })).not.toContain('role="status"');
    expect(markup({ image: "//evil.example/a.png" })).toContain('role="status"');
  });

  // Загруженные в саму панель картинки хранятся путями того же origin.
  it("keeps same-origin paths", () => {
    expect(markup({ image: "/uploads/og/ab12cd.png" })).toContain('src="/uploads/og/ab12cd.png"');
  });

  it("escapes meta-characters in the title instead of reinterpreting them", () => {
    const html = markup({ title: '<img src=x onerror=alert(1)>' });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});
