import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { COLLECTION_FIELD_TYPES } from "@/lib/collection-schema";
import { COLLECTION_TEMPLATES } from "@/lib/collection-templates";

/**
 * Документация и копирайт обязаны совпадать с кодом (DECISIONS §26).
 *
 * Источник правды — файлы репозитория, а не строка, переписанная в тесте: число
 * файлов берётся обходом `tests/`, токены — из `@theme`, команды — из
 * `package.json`. Поэтому добавление девятого типа поля, нового токена или
 * переименование скрипта само делает гейт красным, а не оставляет README
 * врать ещё один релиз.
 *
 * Каждый тест двусторонний: «нет находок = успех» превратил бы проверку в
 * вакуум, поэтому там, где сравниваем список, сверяем и длину, и состав.
 */

const ROOT = process.cwd();
const READMES = ["README.md", "README.ru.md"];
const SKILL = ".agents/skills/verso-design/SKILL.md";

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function walk(dir: string, re: RegExp, acc: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, re, acc);
    else if (re.test(ent.name)) acc.push(full);
  }
  return acc;
}

const scripts = Object.keys(
  JSON.parse(read("package.json")).scripts as Record<string, string>,
);

describe("команды из README существуют", () => {
  it("каждый npm run <скрипт> объявлен в package.json", () => {
    const found = new Set<string>();
    for (const file of READMES) {
      for (const m of read(file).matchAll(/\bnpm run ([A-Za-z0-9:_-]+)/g)) {
        found.add(m[1]);
      }
      // «npm test» — тоже вызов скрипта, а не встроенная команда npm.
      if (/\bnpm test\b/.test(read(file))) found.add("test");
    }
    expect(found.size, "в README нет ни одной npm-команды — проверка выродилась").toBeGreaterThan(0);
    for (const name of found) {
      expect(scripts, `README вызывает несуществующий «npm run ${name}»`).toContain(name);
    }
  });
});

describe("счётчики тестов в README", () => {
  const ru = read("README.ru.md");
  const vitestFiles = walk(path.join(ROOT, "tests"), /\.test\.tsx?$/).length;
  const specFiles = walk(path.join(ROOT, "tests"), /\.spec\.ts$/).length;
  const setupFiles = walk(path.join(ROOT, "tests"), /\.setup\.ts$/).length;
  const setupSteps = (read(path.join("tests", "e2e", "auth.setup.ts")).match(/^\s*setup\(/gm) ?? []).length;

  it("vitest: число файлов совпадает с обходом tests/", () => {
    // `\w` в JS не понимает кириллицу, поэтому окончания — классом [а-яё].
    const m = ru.match(/\*\*Vitest:\*\*\s*(\d+)\s*файл[а-яё]*/i);
    expect(m, "в README.ru.md нет строки Vitest в ожидающей форме").toBeTruthy();
    expect(Number(m![1]), `README: ${m![1]}, на диске: ${vitestFiles}`).toBe(vitestFiles);
  });

  it("playwright: файлы сценариев и setup совпадают с обходом", () => {
    const m = ru.match(
      /\*\*Playwright:\*\*\s*(\d+)\s*файл[а-яё]*\s*\/\s*(\d+)\s*тест[а-яё]*[^()]*\(\s*(\d+)\s*файл[а-яё]*\s*сценариев\s*\/\s*(\d+)/i,
    );
    expect(m, "в README.ru.md нет строки «**Playwright:** …» в ожидающей форме").toBeTruthy();
    const [, totalFiles, totalTests, specClaim, scenariosClaim] = m!;
    expect(Number(specClaim), `README: ${specClaim} spec-файлов, на диске: ${specFiles}`).toBe(specFiles);
    expect(Number(totalFiles), `README: ${totalFiles} файлов, на диске: ${specFiles + setupFiles}`).toBe(
      specFiles + setupFiles,
    );
    // Полное число = сценарии + шаги auth setup; иначе «91» и «88» могли
    // разъехаться между собой, оставаясь обе близкими к истине.
    expect(
      Number(totalTests) - Number(scenariosClaim),
      `README: ${totalTests} тестов против ${scenariosClaim} сценариев, шагов setup: ${setupSteps}`,
    ).toBe(setupSteps);
    expect(setupSteps, "auth.setup.ts не объявляет ни одного шага").toBeGreaterThan(0);
  });
});

// Журнал ссылается не только на код: логи красных прогонов и скрипты негативного
// контроля лежат в рабочем каталоге, который в репозиторий не попадает. Без
// проверки такой путь — правка, которую невозможно опровергнуть: через пять
// релизов читатель не узнает, что артефакта не было и числа взять неоткуда.
describe("пути в журнале разрешимы", () => {
  const journal = read(path.join("docs", "DECISIONS.md"));
  // Верхние каталоги дерева: путь с таким префиксом обязан существовать.
  const REPO_DIRS = ["src/", "tests/", "docs/", "prisma/", "public/", "scripts/"];
  // Вне дерева: рабочий каталог замеров (`.evidence/…`, `forms_intake/…`,
  // `integration/…) и генератор Prisma — в verso он пишет в node_modules, а
  // `src/generated/…` в журнале относится к дереву corvid. Каждый обязан быть
  // назван в преамбуле, иначе ссылка в никуда снова становится правдой.
  const OUT_OF_TREE = ["src/generated/", ".evidence/", "forms_intake/", "integration/"];
  const EXT = /\.(?:ts|tsx|js|mjs|cjs|py|log|raw|json|txt|stdout|sql|md|yml|yaml)\b/;
  const candidates = [
    ...new Set([...journal.matchAll(/`([^`\s]{3,160})`/g)].map((m) => m[1])),
  ]
    .map((p) => p.replace(/:.*$/, "").replace(/^\.\//, ""))
    .filter(
      (p) =>
        p.includes("/") &&
        !p.includes("*") &&
        EXT.test(p) &&
        [...REPO_DIRS, ...OUT_OF_TREE].some((prefix) => p.startsWith(prefix)),
    );

  it("квалифицированных путей достаточно, чтобы проверка не выродилась", () => {
    expect(candidates.length, `найдено путей: ${candidates.length}`).toBeGreaterThanOrEqual(30);
  });

  it("каждый путь существует либо объявлен вне дерева", () => {
    const preamble = journal.slice(0, journal.indexOf("## P0-A"));
    const undeclared = OUT_OF_TREE.filter((prefix) => !preamble.includes(prefix));
    expect(undeclared, `преамбула журнала не объявляет: ${undeclared.join(", ")}`).toEqual([]);

    const missing = candidates.filter(
      (p) => !OUT_OF_TREE.some((prefix) => p.startsWith(prefix)) && !fs.existsSync(path.join(ROOT, p)),
    );
    expect(missing, `несуществующие пути: ${missing.join(", ")}`).toEqual([]);
  });
});

describe("журнал решений — это журнал", () => {
  // §28 попал в файл раньше §27, и в документе на тысячу строк такой перекос не
  // замечает никто: читатель, который ищет «последнее решение», уходит в конец и
  // находит более старое. Номера секций обязаны идти подряд с начала файла.
  const journal = read(path.join("docs", "DECISIONS.md"));
  const nums = [...journal.matchAll(/^### (\d+)\./gm)].map((m) => Number(m[1]));

  it("номера секций идут 1…N без пропусков, дублей и возвратно", () => {
    expect(nums.length, "в DECISIONS.md нет нумерованных секций — проверка выродилась").toBeGreaterThan(20);
    expect(nums[0], "журнал начинается не с §1").toBe(1);
    for (let i = 1; i < nums.length; i += 1) {
      expect(nums[i], `§${nums[i]} стоит после §${nums[i - 1]} — секции перепутаны местами`).toBe(nums[i - 1] + 1);
    }
    const unnumbered = [...journal.matchAll(/^### (?!\d+\.)[^\n]+/gm)].length;
    expect(unnumbered, "подзаголовок без номера ломает ссылку вида «DECISIONS §N»").toBe(0);
  });
});

describe("перечисление типов поля полное", () => {
  it("README называет столько типов в скобках, сколько их в схеме", () => {
    const row = read("README.ru.md")
      .split("\n")
      .find((l) => l.includes("Гибкие поля"));
    expect(row, "в README.ru.md нет строки «Гибкие поля»").toBeTruthy();
    const paren = row!.match(/\(([^)]+)\)/);
    expect(paren, "в строке «Гибкие поля» нет перечисления типов в скобках").toBeTruthy();
    const items = paren![1].split(",").map((s) => s.trim()).filter(Boolean);
    expect(items.length, `README перечисляет ${items.length} типов, в коде ${COLLECTION_FIELD_TYPES.length}`).toBe(
      COLLECTION_FIELD_TYPES.length,
    );
    expect(items.some((i) => /многострочн/i.test(i)), "пропущен textarea").toBe(true);
    const tpl = row!.match(/(\d+)\s*отраслевых шаблонов/i);
    expect(tpl, "в README.ru.md нет числа отраслевых шаблонов").toBeTruthy();
    expect(Number(tpl![1]), `README: ${tpl![1]} шаблонов, в коде ${COLLECTION_TEMPLATES.length}`).toBe(
      COLLECTION_TEMPLATES.length,
    );
  });

  it("лендинг называет все типы, а число шаблонов интерполирует массив", () => {
    const landing = read(path.join("src", "app", "page.tsx"));
    const m = landing.match(/схема: ([^.]+)\./);
    expect(m, "на лендинге нет перечисления типов поля").toBeTruthy();
    const items = m![1].split(/,|\sи\s/).map((s) => s.trim()).filter(Boolean);
    expect(items.length, `лендинг перечисляет ${items.length} типов, в коде ${COLLECTION_FIELD_TYPES.length}`).toBe(
      COLLECTION_FIELD_TYPES.length,
    );
    expect(
      landing,
      "число отраслевых шаблонов в описании задано литералом, а не COLLECTION_TEMPLATES.length",
    ).toContain("${COLLECTION_TEMPLATES.length} отраслевых шаблонов");
    expect(/\d+\s+отраслевых шаблонов/.test(landing), "в файле остался литерал с числом шаблонов").toBe(false);
  });
});

describe("числа копирайта берутся из массивов, а не из памяти", () => {
  const files = [path.join("src", "app", "page.tsx"), path.join("src", "components", "auth-shell.tsx")];

  it("ни «шаблонов», ни «типов полей» не заданы строковым литералом", () => {
    let checked = 0;
    for (const rel of files) {
      for (const m of read(rel).matchAll(/\{\s*value:\s*([^,]+?),\s*label:\s*"([^"]*)"/g)) {
        if (!/шаблон|типов полей/.test(m[2])) continue;
        checked += 1;
        expect(m[1].trim(), `${rel}: «${m[2]}» записан литералом ${m[1].trim()}`).not.toMatch(/^"/);
      }
    }
    expect(checked, "ни одного счётчика в копирайте не найдено — проверка выродилась").toBeGreaterThanOrEqual(4);
  });

  it("оба файла ссылаются на длину массивов-источников", () => {
    for (const rel of files) {
      const src = read(rel);
      expect(src, `${rel}: нет COLLECTION_TEMPLATES.length`).toContain("COLLECTION_TEMPLATES.length");
      expect(src, `${rel}: нет COLLECTION_FIELD_TYPES.length`).toContain("COLLECTION_FIELD_TYPES.length");
    }
    expect(COLLECTION_TEMPLATES.length).toBeGreaterThan(0);
    expect(COLLECTION_FIELD_TYPES.length).toBeGreaterThan(0);
  });
});

describe("SKILL.md описывает текущую тему", () => {
  const css = read(path.join("src", "app", "globals.css"));
  const layout = read(path.join("src", "app", "layout.tsx"));
  const skill = read(SKILL);

  const colors = [...css.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})/g)].map((m) => [
    m[1],
    m[2].toLowerCase(),
  ]);
  const fonts = [...css.matchAll(/--font-[a-z]+:\s*"([^"]+)"/g)].map((m) => m[1]);

  it("все токены темы названы в SKILL вместе со значением", () => {
    expect(colors.length, "в globals.css нет ни одного --color- токена").toBeGreaterThan(0);
    const tokensSection = skill.split(/^## /m).find((s) => s.startsWith("Токены")) ?? "";
    for (const [name, hex] of colors) {
      expect(tokensSection, `SKILL не называет токен ${name}`).toContain(name);
      expect(tokensSection, `SKILL не приводит значение ${name} (${hex})`).toContain(hex);
    }
  });

  it("SKILL не выдумывает цветов, которых нет в теме", () => {
    const tokensSection = skill.split(/^## /m).find((s) => s.startsWith("Токены")) ?? "";
    const declared = new Set(colors.map(([, hex]) => hex));
    for (const m of tokensSection.matchAll(/#[0-9a-fA-F]{3,8}/g)) {
      expect(declared, `SKILL заявляет цвет ${m[0]}, которого нет в @theme`).toContain(m[0].toLowerCase());
    }
  });

  it("гарнитуры и defaultTheme взяты из layout.tsx", () => {
    expect(fonts.length).toBe(3);
    for (const family of fonts) {
      expect(skill, `SKILL не упоминает гарнитуру ${family}`).toContain(family);
      expect(layout, `${family} не подключена в layout.tsx`).toContain(family.replace(/ /g, "_"));
    }
    const theme = layout.match(/defaultTheme="([a-z]+)"/);
    expect(theme, "в layout.tsx нет defaultTheme").toBeTruthy();
    expect(skill, `SKILL расходится с defaultTheme="${theme![1]}"`).toContain(`defaultTheme="${theme![1]}"`);
  });
});

describe("обещание отката сверяется с тем, как откат устроен", () => {
  // V8 сделал откат разрушительным действием с подтверждением. Текст в README,
  // на странице документации и в дефолтном FAQ-блоке жил своей жизнью и
  // обещал «в один клик» — то есть врал про собственный интерфейс. Источник
  // правды здесь — исходник билдера, а не память о том, как было удобно.
  const builder = read(path.join("src", "app", "(dashboard)", "entries", "[id]", "page.tsx"));
  const PROMISE = /(в один клик|в 1 клик|одним кликом|one[- ]click)/i;
  const surfaces = [
    "README.md",
    "README.ru.md",
    path.join("docs", "index.html"),
    path.join("src", "components", "blocks", "block-defaults.ts"),
    // Комментарий в роутере — тоже документация: следующий читатель решает по нему,
    // нужен ли гейт на сервере или достаточно UI.
    path.join("src", "server", "routers", "entry.ts"),
  ];

  it("билдер действительно требует подтверждения (без этого тест ниже вакуум)", () => {
    expect(
      [...builder.matchAll(/restoreRevision\.mutate\(/g)].length,
      "вызовов мутации отката не ровно один — контракт надо пересматривать осознанно",
    ).toBe(1);
    expect(builder, "мутация ушла из onConfirm — диалог больше не гейтит откат").toMatch(
      /onConfirm=\{\(\) =>\s*restoreRevision\.mutate\(/,
    );
    expect(builder, "диалог отката не помечен разрушительным").toContain("destructive");
    expect(builder).toContain("pendingRestore");
  });

  it("ни один поставляемый текст не обещает откат в один клик", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const rel of surfaces) {
      read(rel)
        .split("\n")
        .forEach((line, i) => {
          if (!/откат|rollback/i.test(line)) return;
          scanned += 1;
          if (PROMISE.test(line)) offenders.push(`${rel}:${i + 1}`);
        });
    }
    expect(scanned, "ни одного упоминания отката в проверяемых файлах — проверка выродилась").toBeGreaterThanOrEqual(4);
    expect(offenders, `обещание расходится с гейтом V8 в: ${offenders.join(", ")}`).toEqual([]);
  });

  it("регэксп ловит ту формулировку, ради которой написан", () => {
    // Анти-вакуум: без этого теста опечатка в паттерне сделала бы проверку
    // вечно зелёной — ровно тот класс, что закрыт в §26.
    for (const sample of [
      "откат — в один клик",
      "Ревизии | Снапшоты изменений и откат в 1 клик",
      "revision snapshots and one-click rollback",
    ]) {
      expect(PROMISE.test(sample), `паттерн не ловит: ${sample}`).toBe(true);
      expect(/откат|rollback/i.test(sample), `контекст отката не пойман: ${sample}`).toBe(true);
    }
  });
});

describe("тёплый передний план живёт в токене", () => {
  it("в src нет класса-литерала text-[#f2ede2]", () => {
    const offenders = walk(path.join(ROOT, "src"), /\.(tsx|ts|css)$/)
      .filter((f) => read(path.relative(ROOT, f)).includes("text-[#f2ede2]"))
      .map((f) => path.relative(ROOT, f));
    expect(offenders, `hex-литерал вернулся в: ${offenders.join(", ")}`).toEqual([]);
    expect(read(path.join("src", "app", "globals.css")), "нет токена --color-on-ink").toContain("--color-on-ink");
  });
});

/**
 * Ссылки вида `webhook-outbox.ts:48` — это утверждение о дереве, а не украшение:
 * по ним читатель идёт проверять контракт, не открывая поиск. Класс дефекта живой —
 * правка V21 вынесла `WEBHOOK_DRAIN_BATCH_DEFAULT` в экспортируемую константу,
 * и комментарий в tests/integration/webhook-outbox.test.ts остался ссылаться на
 * строку 40, где после сдвига оказался текст про lease, а не число 50. Такая ссылка
 * не падает и не краснеет — она просто ведёт не туда, поэтому проверяется гейтом.
 *
 * Проверяются четыре свойства: файл разрешается однозначно, номер строки внутри
 * файла, строка не пустая и не одна закрывающая скобка, и названная в цитате
 * константа (SCREAMING_SNAKE от 10 символов) стоит в окрестности указанной
 * строки. Последнее — причина писать в цитате имя константы рядом с номером:
 * без имени ссылка деградирует до «где-то там в файле» и проверить её нельзя.
 *
 * Цитаты ищутся по токенам, а не регуляркой по строке: класс символов с точкой
 * разворачивается квадратично на длинных строках. Измерено в соседнем репозитории
 * на строке в 83 667 символов — 7.2 с против долей миллисекунды; тест ниже не
 * даёт этому вернуться. Сгенерированные каталоги из обхода исключены: их нет в
 * поставке, и цитат в них быть не может.
 */
describe("ссылки «файл:строка» в комментариях ведут на правду", () => {
  const GENERATED = /(^|\/)(generated|node_modules|coverage|dist|build)\//;
  const SOURCES = [
    ...walk(path.join(ROOT, "src"), /\.(tsx?|css)$/),
    ...walk(path.join(ROOT, "tests"), /\.tsx?$/),
  ]
    .map((f) => path.relative(ROOT, f).replace(/\\/g, "/"))
    .filter((rel) => !GENERATED.test(rel))
    .sort();

  const TOKEN = /[^A-Za-z0-9_.[\]:/-]+/;
  // Имя обязано содержать хотя бы один «словесный» символ: `.ts:12` — не цитата.
  const REF = /^((?:[\w.[\]/-]*\w)\.(?:ts|tsx|css|prisma|json|md|mjs)):(\d+)(?:-(\d+))?$/;
  const CLOSER = /^[)\]}]+[,;]?$/;
  const SYMBOL = /\b[A-Z][A-Z0-9_]{9,}\b/g;
  const SYMBOL_WINDOW = 3;
  // Дальше линейный разбор перестаёт быть линейным, а осмысленной цитаты такой
  // длины в комментариях не бывает.
  const MAX_TOKEN = 200;

  function resolveRef(label: string, target: string): string | null {
    const clean = target.replace(/^\//, "");
    if (SOURCES.includes(clean)) return clean;
    const sibling = path.posix.join(path.dirname(label), clean);
    if (SOURCES.includes(sibling)) return sibling;
    const matches = SOURCES.filter((rel) => rel === clean || rel.endsWith(`/${clean}`));
    return matches.length === 1 ? matches[0] : null;
  }

  function forEachRef(text: string, hit: (tok: RegExpExecArray, line: number) => void): void {
    text.split(/\r?\n/).forEach((line, idx) => {
      for (const tok of line.split(TOKEN)) {
        if (tok.length === 0 || tok.length > MAX_TOKEN) continue;
        const m = REF.exec(tok);
        if (m) hit(m, idx);
      }
    });
  }

  function refViolations(rel: string, text: string): string[] {
    const lines = text.split(/\r?\n/);
    const bad: string[] = [];
    forEachRef(text, (m, idx) => {
      const start = Number(m[2]);
      const end = Number(m[3] ?? m[2]);
      const label = `${m[1]}:${m[2]}${m[3] ? `-${m[3]}` : ""}`;
      const target = resolveRef(rel, m[1]);
      if (!target) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: файл не найден или ссылка неоднозначна`);
        return;
      }
      if (start < 1 || end < start) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: пустой диапазон строк`);
        return;
      }
      const targetLines = read(target).split(/\r?\n/);
      if (end > targetLines.length) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: вне длины ${target} (${targetLines.length})`);
        return;
      }
      const hit = targetLines[start - 1].trim();
      if (hit === "") {
        bad.push(`«${label}» в ${rel}:${idx + 1}: строка ${target}:${start} пуста`);
        return;
      }
      if (CLOSER.test(hit)) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: строка ${target}:${start} — «${hit}», не код`);
        return;
      }
      const claimed = [
        ...new Set(lines.slice(Math.max(0, idx - 2), idx + 3).join("\n").match(SYMBOL) ?? []),
      ];
      const around = targetLines
        .slice(Math.max(0, start - 1 - SYMBOL_WINDOW), end + SYMBOL_WINDOW)
        .join("\n");
      for (const sym of claimed) {
        if (!around.includes(sym)) {
          bad.push(`«${label}» в ${rel}:${idx + 1}: ${sym} нет в строках ${target}:${start}-${end}`);
        }
      }
    });
    return bad;
  }

  it("каждая ссылка разрешима и указывает на живую строку кода", () => {
    const bad: string[] = [];
    let refs = 0;
    for (const rel of SOURCES) {
      const text = read(rel);
      forEachRef(text, () => {
        refs += 1;
      });
      bad.push(...refViolations(rel, text));
    }
    // Анти-вакуум: 20 ссылок в дереве есть всегда, а ноль найденных значил бы,
    // что паттерн сломался и гейт молча выключился.
    expect(refs, "найдено меньше 20 ссылок «файл:строка» — паттерн больше не ловит текст").toBeGreaterThanOrEqual(20);
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("токенами, а не строкой: длинная минифицированная строка не вешает гейт", () => {
    const monster = `${"a".repeat(60_000)}.ts:12 ${"b".repeat(20_000)}.json:3-4`;
    const started = Date.now();
    const found = refViolations("src/generated/monster.ts", `// ${monster}`);
    const elapsed = Date.now() - started;
    expect(found).toEqual([]);
    expect(elapsed, `разбор одной строки занял ${elapsed} мс — паттерн квадратичен`).toBeLessThan(500);
  });

  it("детектор ловит каждый из четырёх дефектов (самопроверка)", () => {
    const file = path.join("src", "lib", "webhook-outbox.ts");
    const lines = read(file).split(/\r?\n/);
    const blankAt = lines.findIndex((l) => l.trim() === "") + 1;
    const closerAt = lines.findIndex((l) => CLOSER.test(l.trim())) + 1;
    expect(blankAt, "в файле нет пустой строки — пропуск пустоты не проверить").toBeGreaterThan(0);
    expect(closerAt, "в файле нет строки-скобки — пропуск скобки не проверить").toBeGreaterThan(0);

    const batchLine = lines.findIndex((l) => l.includes("WEBHOOK_DRAIN_BATCH_DEFAULT")) + 1;
    expect(batchLine, "константа размера батча не найдена — проверка имён не проверить").toBeGreaterThan(0);

    const MISSING = `zz-${"missing"}-file.ts`;
    const probes: Array<[string, number]> = [
      // Имя несуществующего файла собирается из переменной: литерал с расширением
      // и номером утонул бы в основном обходе — гейт проверял бы свой собственный пример.
      [`// нет такого файла: ${MISSING}:5`, 1],
      [`// вне файла: ${file}:100000`, 1],
      [`// пустая строка: ${file}:${blankAt}`, 1],
      [`// на скобку: ${file}:${closerAt}`, 1],
      // Ровно мой дефект V21: номер строки сместился, имя константы осталось.
      [`// батч WEBHOOK_DRAIN_BATCH_DEFAULT — ${file}:${batchLine + 40}`, 1],
      // Верная форма той же ссылки: имя и номер указывают на одно место.
      [`// батч WEBHOOK_DRAIN_BATCH_DEFAULT — ${file}:${batchLine}`, 0],
    ];
    for (const [sample, expected] of probes) {
      const found = refViolations(path.join("tests", "unit", "probe.ts"), sample);
      expect(found, `проверка не нашла дефект в: ${sample}`).toHaveLength(expected);
    }
  });
});
