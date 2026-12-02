import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import BlockRender from "@/components/blocks/BlockRender";
import { asSafeHref } from "@/lib/safe-link";
import { BLOCK_TYPES, DEFAULT_BLOCKS, type BlockType } from "@/components/blocks/block-defaults";

const EXPECTED: Record<BlockType, string[]> = {
  HERO: ["Новый раздел", "Подробнее", "Заголовок страницы"],
  FEATURES: ["Наши преимущества", "Быстрый старт"],
  PRICING: ["Тарифы", "Старт"],
  FAQ: ["Частые вопросы", "Что такое Verso?"],
  RICH_TEXT: ["О разделе"],
  GALLERY: ["Галерея", "picsum.photos"],
  CODE: ["Пример кода", "typescript", "hello"],
  CTA: ["Готовы начать?", "Создать запись"],
};

// Регрессия на класс бага «молчаливый фолбэк»: каждый тип обязан
// отрендерить свои дефолтные данные, а не только заглушки.
describe("BlockRender: все 8 типов рисуют контент", () => {
  (Object.keys(EXPECTED) as BlockType[]).forEach((type) => {
    it(`${type} renders defaults`, () => {
      const html = renderToStaticMarkup(
        <BlockRender type={type} propsJson={JSON.stringify(DEFAULT_BLOCKS[type])} />,
      );
      for (const needle of EXPECTED[type]) {
        expect(html, `${type} should contain ${JSON.stringify(needle)}`).toContain(needle);
      }
    });
  });

  it("HERO с пустыми пропсами показывает только фолбэк-заголовок", () => {
    const html = renderToStaticMarkup(<BlockRender type="HERO" propsJson="{}" />);
    expect(html).toContain("Заголовок");
    expect(html).not.toContain("Новая страница");
  });

  it("неизвестный тип не падает", () => {
    const html = renderToStaticMarkup(<BlockRender type="NOPE" propsJson="{}" />);
    expect(html).toContain("NOPE");
  });
});

describe("asSafeHref: режем javascript:/data:/vbscript:", () => {
  it.each([
    ["javascript:alert(1)", "#"],
    ["JaVaScRiPt:alert(1)", "#"],
    ["data:text/html,<h1>x</h1>", "#"],
    ["vbscript:msgbox(1)", "#"],
    ["", "#"],
  ])("блокирует %s", (input, expected) => {
    expect(asSafeHref(input)).toBe(expected);
  });

  it.each([
    "https://example.com/x",
    "http://example.com/",
    "/collections/posts",
    "#section",
    "mailto:a@b.c",
    "tel:+70000000000",
  ])("пропускает %s", (input) => {
    expect(asSafeHref(input)).toBe(input);
  });

  // V15. Прежняя регулярка `^(https?:\/\/|\/|#)` считала своим путём всё, что
  // начинается со слэша, а браузер доводит такие значения до чужого хоста:
  // `//host` — protocol-relative адрес того же протокола, `/\host` — то же
  // самое после нормализации обратной косой. Барьер поля `url` (safe-link.ts)
  // их отсекает; кнопка блока обязана отвечать тем же списком разрешённого.
  it.each([
    "//evil.example/x",
    "//evil.example",
    "/\\evil.example\\x",
    "\\evil.example",
    "https:/\\evil.example",
    " //evil.example",
    "//evil.example\u0000",
    "javascript\t:alert(1)",
    "java\u0000script:alert(1)",
    "/\\/evil.example",
  ])("блокирует %j", (input) => {
    expect(asSafeHref(input)).toBe("#");
  });

  it("CTA с javascript-ссылкой рендерит #", () => {
    const html = renderToStaticMarkup(
      <BlockRender type="CTA" propsJson={JSON.stringify({ title: "T", text: "x", buttonLabel: "Go", buttonHref: "javascript:alert(1)" })} />,
    );
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="#"');
  });
});

// V17.1. Фолбэк на дефолты — единственное, что должно происходить с битым
// propsJson: строка прилетает из БД, где её правил человек, и тип обязан
// отрисоваться так же, как со своими дефолтами, а не пустотой и не падением.
// сверяется полная разметка, а не подстрока: «что-то показал» скрывает и
// подмешивание чужих дефолтов, и тихую потерю заголовка.
describe("BlockRender: битый propsJson даёт ровно дефолты своего типа", () => {
  const BROKEN = ["{oops", "null", "[1,2]", '"text"', "42", "", "  ", '{"a":'] as const;
  for (const type of BLOCK_TYPES) {
    for (const propsJson of BROKEN) {
      it(`${type} на ${JSON.stringify(propsJson)} совпадает с дефолтами`, () => {
        const broken = renderToStaticMarkup(<BlockRender type={type} propsJson={propsJson} />);
        const golden = renderToStaticMarkup(
          <BlockRender type={type} propsJson={JSON.stringify(DEFAULT_BLOCKS[type])} />,
        );
        expect(broken).toBe(golden);
      });
    }
  }
});

// V17.2. Типов восемь, и они объявлены в трёх местах: `BlockType`,
// `BLOCK_TYPES` и `DEFAULT_BLOCKS` (плюс был четвёртый — локальный литерал
// внутри BlockRender). Расхождение здесь молчаливое: новый тип либо не
// отрисуется, либо получит `{}` вместо дефолтов.
describe("BlockRender не держит собственный список типов", () => {
  const src = readFileSync("src/components/blocks/BlockRender.tsx", "utf8");

  it("список импортируется из block-defaults, а не дублируется литералом", () => {
    expect(src).toMatch(/import\s*\{[^}]*BLOCK_TYPES[^}]*\}\s*from\s*"\.\/block-defaults"/);
    expect(src, "в BlockRender завёлся второй литерал списка типов").not.toMatch(/const BLOCK_TYPES\s*=/);
  });

  it("switch покрывает все типы из канонического списка", () => {
    for (const type of BLOCK_TYPES) {
      expect(src, `тип ${type} не разобран в switch`).toContain(`case "${type}":`);
    }
  });
});

// V18. Барьер вывода живёт в `src/lib` (§29), компонент его только вызывает.
// Пока `asSafeHref` объявлялся внутри BlockRender, редактор не имел к нему
// доступа и судил о ссылке по себе — подсказка расходилась с результатом.
// Ратчет читает исходники, потому что расхождение именно структурное: второй
// вызов барьера из другой копии тот же вход отклонит по-другому.
describe("барьер вывода живёт в lib, а не в компоненте", () => {
  const renderSrc = readFileSync("src/components/blocks/BlockRender.tsx", "utf8");
  const editorSrc = readFileSync("src/components/blocks/BlockEditor.tsx", "utf8");

  it("BlockRender импортирует оба барьера и не объявляет свои", () => {
    expect(renderSrc).toMatch(/import\s*\{[^}]*asSafeHref[^}]*\}\s*from\s*"@\/lib\/safe-link"/);
    expect(renderSrc).toMatch(/import\s*\{[^}]*galleryImages[^}]*\}\s*from\s*"@\/lib\/og-image"/);
    expect(renderSrc, "в BlockRender завёлось второе определение барьера href").not.toMatch(
      /function asSafeHref/,
    );
    expect(renderSrc, "в BlockRender вернулся локальный фильтр галереи").not.toMatch(
      /function asGalleryImages/,
    );
  });

  it("редактор судит об адресе тем же барьером, что рендер", () => {
    expect(editorSrc).toMatch(/import\s*\{[^}]*asSafeHref[^}]*\}\s*from\s*"@\/lib\/safe-link"/);
    expect(editorSrc).toMatch(/import\s*\{[^}]*galleryImages[^}]*\}\s*from\s*"@\/lib\/og-image"/);
  });
});

// V17.3. Картинка галереи — та же категория вывода, что og-изображение:
// значение идёт из JSON-поля, а `<img src>` принимает и `data:`, и пустую
// строку. Пустой src браузер разрешает относительно текущей страницы, то есть
// плитка тянет саму HTML-страницу как картинку.
describe("GALLERY: src проходит барьер изображений", () => {
  const gallery = (images: unknown) =>
    renderToStaticMarkup(
      <BlockRender type="GALLERY" propsJson={JSON.stringify({ title: "Галерея", images })} />,
    );

  const REJECTED = [
    "data:image/svg+xml,<svg onload=alert(1)>",
    "blob:https://example.com/1",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "//evil.example/x.png",
    "/\\evil.example/x.png",
    " https://cdn.example /a.png",
    "",
    "   ",
  ];
  for (const src of REJECTED) {
    it(`отклоняет ${JSON.stringify(src)}`, () => {
      const html = gallery([{ src, alt: "подпись" }]);
      expect(html).not.toContain("<img");
      expect(html).toContain("Нет изображений");
    });
  }

  const ACCEPTED = [
    "https://cdn.example/a.png",
    "http://cdn.example/a.png",
    "/uploads/a.png",
    "/uploads/a.png?v=2",
  ];
  for (const src of ACCEPTED) {
    it(`пропускает ${JSON.stringify(src)}`, () => {
      const html = gallery([{ src, alt: "подпись" }]);
      expect(html).toContain("<img");
      expect(html).toContain(src);
    });
  }

  it("смешанный список теряет только отклонённые плитки", () => {
    const html = gallery([
      { src: "https://cdn.example/ok.png", alt: "норма" },
      { src: "data:image/svg+xml,<svg>", alt: "плохо" },
      { src: "/uploads/тоже-ок.png", alt: "локально" },
    ]);
    // `new URL()` нормализует не-ASCII путь в percent-encoding — это тот же
    // ресурс, поэтому сравниваем декодированные значения, а не сырые подстроки.
    const srcs = [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => decodeURI(m[1]));
    expect(srcs).toEqual(["https://cdn.example/ok.png", "/uploads/тоже-ок.png"]);
    expect(html).not.toContain("data:image");
    // Считать надо плитки, а не непустые `src`: отбракованное значение
    // приходит в фильтр как пустая строка, и без этого счётчика пустой `<img>`
    // (запрос самой страницы) прятался бы под совпадением выше.
    expect(html.match(/<img/g) ?? []).toHaveLength(2);
  });

  it("массив строк остаётся поддерживаемой формой", () => {
    const html = gallery(["https://cdn.example/a.png", "data:text/html,x"]);
    expect(html.match(/<img/g) ?? []).toHaveLength(1);
    expect(html).toContain("cdn.example/a.png");
  });
});
