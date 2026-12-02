import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Внешний <script> без integrity — это чужой код на нашей странице: если CDN
 * (или его цепочка поставок) подменит байты, браузер выполнит подмену молча.
 * SRI превращает подмену в ошибку загрузки, а пиннинг версии в URL — условие,
 * при котором хэш вообще имеет смысл: «@latest» ломает доверие к хэсу сам.
 *
 * Проверка по исходнику docs/, а не по сети: тест не должен зависеть от
 * доступности jsdelivr, а байты gsap@3.13.0 сверялись офлайн (sha384
 * совпал у python hashlib и openssl; замер — в REPORT.md, раздел V20).
 */

const DOCS = path.join(process.cwd(), "docs");

function htmlFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".html"))
    .map((f) => path.join(dir, f));
}

const files = htmlFiles(DOCS);
const rel = (file: string) => path.relative(DOCS, file).replace(/\\/g, "/");
// `[^>]` сам пропускает переводы строк — флаг `s` не нужен (и ломает typecheck
// на target ниже es2018).
const SCRIPT_TAG = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const EXTERNAL = /^https?:\/\//i;
const SRI = /integrity\s*=\s*["']sha384-[A-Za-z0-9+/]{43,}={0,2}["']/i;
const CORS = /crossorigin\s*=\s*["']anonymous["']/i;
// Пиннинг: @<мажор>.<минор>[.<патч>] в пути CDN. «latest», «@3» и диапазон —
// не пиннинг: байт под тем же URL может смениться, и хэш перестанет сходиться.
const PINNED = /@(\d+\.\d+\.\d+|[0-9a-f]{40})(?![\w.])/i;

type External = { file: string; url: string; tag: string };

function externalScripts(source: string, file: string): External[] {
  return [...source.matchAll(SCRIPT_TAG)]
    .filter((m) => EXTERNAL.test(m[1]))
    .map((m) => ({ file, url: m[1], tag: m[0] }));
}

function allExternals(): External[] {
  return files.flatMap((f) => externalScripts(fs.readFileSync(f, "utf8"), rel(f)));
}

describe("гейт: внешние скрипты docs под SRI и с пиннингом", () => {
  it("обход действительно что-то видит", () => {
    // «Ноль находок» в пустом списке — выключенная проверка, а не успех.
    expect(files.map(rel)).toContain("index.html");
    expect(allExternals().length).toBeGreaterThanOrEqual(2);
  });

  it("детектор ловит нарушение (самопроверка гейта)", () => {
    const bare = `<script src="https://cdn.example/a@1.2.3/dist/a.min.js"></script>`;
    expect(externalScripts(bare, "x").length).toBe(1);
    expect(externalScripts(bare, "x")[0].tag).not.toMatch(SRI);
    const okTag =
      `<script src="https://cdn.example/a@1.2.3/dist/a.min.js" ` +
      `integrity="sha384-${"A".repeat(43)}=" crossorigin="anonymous"></script>`;
    expect(externalScripts(okTag, "x")[0].tag).toMatch(SRI);
    expect(externalScripts(okTag, "x")[0].tag).toMatch(CORS);
  });

  it("детектор не считает скриптом инлайновый <script> или ссылку", () => {
    const source = `<script>gsap.registerPlugin(ScrollTrigger);</script>
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <a href="https://github.com/x/y">GitHub</a>`;
    expect(externalScripts(source, "x")).toEqual([]);
  });

  it("каждый внешний скрипт имеет sha384, crossorigin и пиннутую версию", () => {
    const offenders: string[] = [];
    for (const { file, url, tag } of allExternals()) {
      if (!SRI.test(tag)) offenders.push(`${file}: без integrity — ${url}`);
      if (!CORS.test(tag)) offenders.push(`${file}: без crossorigin — ${url}`);
      if (!PINNED.test(url)) offenders.push(`${file}: версия не пиннута — ${url}`);
    }
    expect(offenders).toEqual([]);
  });

  it("подписанный хэш принадлежит именно тем байтам, что лежат в репо-замере", () => {
    // Хэш в теге обязан совпасть с хэсом, зафиксированным при замере. Это не
    // проверка «свежести» CDN, а защита от правки атрибута без пересчёта.
    const MEASURED: Record<string, string> = {
      "gsap@3.13.0/dist/gsap.min.js":
        "sha384-HOvlOYPIs/zjoIkWUGXkVmXsjr8GuZLV+Q+rcPwmJOVZVpvTSXQChiN4t9Euv9Vc",
      "gsap@3.13.0/dist/ScrollTrigger.min.js":
        "sha384-P8VzCVnT9NBUkMrpcIZrJbA7EBjJvh/fJS6PmP+4nLIM284DtsImIv8D0fFjIkeh",
    };
    const pairs = allExternals().map((e) => ({
      key: e.url.replace(/^https:\/\/cdn\.jsdelivr\.net\/npm\//, ""),
      integrity: (e.tag.match(/integrity\s*=\s*["']([^"']+)["']/i) ?? [])[1] ?? "",
    }));
    expect(pairs.length).toBeGreaterThan(0);
    for (const p of pairs) {
      expect(MEASURED[p.key], `нет замера для ${p.key}`).toBeTruthy();
      expect(p.integrity).toBe(MEASURED[p.key]);
    }
  });
});
