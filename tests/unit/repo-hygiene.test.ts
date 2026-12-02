import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Локальный прогон пишет артефакты прямо в рабочее дерево (`.gate1.log`,
 * `coverage/`, `test-results/`, `prisma/dev.db-wal`, `public/uploads/`). Всё, чего
 * `.gitignore` не накрывает, уезжает в репозиторий первым же `git add -A`, и дыра
 * видна только уже в удалённой ветке. Поэтому файл исключений проверяется как код:
 * по реальному списку путей, которые проект производит, матчером, соблюдающим
 * порядок правил git — позднее переопределяет, `!` возвращает файл из игнора.
 *
 * `*.log` появился здесь не «на всякий случай»: до него `.gate1.log`, который
 * пишет `gate1.sh`, оставался единственным файлом дерева, не накрытым ни одним
 * правилом, — обход дерева дал его одного.
 */

const ROOT = process.cwd();

type Rule = { negated: boolean; re: RegExp };

function escapeSegment(seg: string): string {
  return seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
}

function compile(raw: string): Rule | null {
  let p = raw.trim();
  if (!p || p.startsWith("#")) return null;
  let negated = false;
  if (p.startsWith("!")) {
    negated = true;
    p = p.slice(1);
  }
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  // Pattern with a slash is anchored to the repository root; without one it
  // matches the name at any depth. This is git's rule, not a simplification.
  const anchored = p.startsWith("/") || p.includes("/");
  if (p.startsWith("/")) p = p.slice(1);
  const body = p.split("/").map(escapeSegment).join("/");
  const prefix = anchored ? "^" : "^(?:.*/)?";
  return { negated, re: new RegExp(`${prefix}${body}${dirOnly ? "(?:/.*)?$" : "/?$"}`) };
}

function match(rules: Rule[], target: string): boolean {
  let ignored = false;
  for (const rule of rules) if (rule.re.test(target)) ignored = !rule.negated;
  return ignored;
}

function decide(rules: Rule[], target: string): boolean {
  const parts = target.split("/");
  // Каталог, попавший под игнор, закрывает всё внутри себя, и вернуть оттуда
  // файл правилом `!` в git нельзя. Без обхода предков правило `build` (в
  // .gitignore такие бывают без слэша на конце) не покрыло бы `build/out.js` —
  // и тест ругался бы на репозиторий, а не на собственный матчер.
  for (let depth = 1; depth < parts.length; depth += 1) {
    if (match(rules, parts.slice(0, depth).join("/"))) return true;
  }
  return match(rules, target);
}

const rules = fs
  .readFileSync(path.join(ROOT, ".gitignore"), "utf8")
  .split(/\r?\n/)
  .map(compile)
  .filter((r): r is Rule => r !== null);

function isIgnored(target: string): boolean {
  return decide(rules, target);
}

const ARTEFACTS = [
  ".gate1.log",
  "gate1.log",
  "coverage/lcov.info",
  "test-results/.last-run.json",
  "playwright-report/index.html",
  "next-env.d.ts",
  "tsconfig.tsbuildinfo",
  "node_modules/vitest/package.json",
  ".next/BUILD_ID",
  "prisma/dev.db",
  "prisma/dev.db-wal",
  "prisma/dev.db-shm",
  "public/uploads/2026/secret-invoice.pdf",
  ".env",
  ".env.local",
  "tests/e2e/.auth/state.json",
];

const SOURCES = [
  "prisma/schema.prisma",
  "src/lib/trpc-error.ts",
  "README.ru.md",
  ".env.example",
  "tests/unit/repo-hygiene.test.ts",
];

describe("рабочее дерево не может протечь в репозиторий", () => {
  it("список артефактов и правил непустые (анти-вакуум)", () => {
    expect(rules.length).toBeGreaterThan(10);
    expect(ARTEFACTS.length).toBeGreaterThan(10);
    // Пустой список правил дал бы «всё не игнорируется», и проверка ниже
    // краснела бы по правильной причине; пустой список артефактов — наоборот.
    expect(SOURCES.length).toBeGreaterThan(3);
  });

  it("каждый артефакт локального прогона игнорируется", () => {
    expect(ARTEFACTS.filter((p) => !isIgnored(p))).toEqual([]);
  });

  it("исходники и обязательные файлы не игнорируются", () => {
    expect(SOURCES.filter((p) => isIgnored(p))).toEqual([]);
  });

  it("матчер читает git-семантику (самопроверка гейта)", () => {
    const probe = (lines: string[], target: string) =>
      decide(lines.map(compile).filter((r): r is Rule => r !== null), target);
    expect(probe(["*.log"], "a/gate1.log")).toBe(true);
    expect(probe(["/only-root"], "nested/only-root/x.txt")).toBe(false);
    expect(probe(["build/"], "build/out.js")).toBe(true);
    expect(probe(["build"], "build/out.js")).toBe(true);
    expect(probe(["build/", "!build/keep.js"], "build/keep.js")).toBe(true);
    expect(probe(["*.db", "!keep.db"], "keep.db")).toBe(false);
    expect(probe(["x.log", "!x.log", "x.log"], "x.log")).toBe(true);
    expect(probe(["# *.log", "", "   "], "x.log")).toBe(false);
  });
});
