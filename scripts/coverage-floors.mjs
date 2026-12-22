// Пост-гейт покрытия: per-file потолки для файлов, где ошибка дороже всего.
//
// Общий порог vitest (statements 85 / branches 80) считается по всему дереву,
// поэтому слабый файл может прятаться за сильными соседями: `entry.ts` при
// 76% веток оставался «зелёным», пока остальные тянули среднее вверх. Этот
// скрипт читает `coverage/coverage-summary.json` и держит планку по каждому
// критичному файлу отдельно.
//
// Значения — раэтчет: поднимаются вместе с покрытием и не опускаются молча.
// Файл, пропавший из сводки (переименование, удаление из include), — ошибка,
// иначе планка исчезнет вместе с файлом.
//
// Планки сняты с локального прогона 2026-12-07 (Windows/Node 24) и занижены на
// 2 п.п.: CI идёт на ubuntu, а платформенные и env-ветки (win32-разделители,
// process.platform) покрываются на разных ОС по-разному. Без этого запаса гейт
// краснел бы от смены раннера, а не от регрессии покрытия.
//
// Запуск: npm run test:coverage && npm run coverage:floors
import fs from "node:fs";
import path from "node:path";

/** @type {Record<string, {statements: number, branches: number, functions: number}>} */
const FLOORS = {
  // Роутеры: самая большая и ветвистая поверхность, entry.ts исторически слабее
  // всех (201 ветка, 76% покрыто) и прятался за общим порогом.
  "src/server/routers/entry.ts": { statements: 96, branches: 86, functions: 94 },
  "src/server/routers/collection.ts": { statements: 91, branches: 81, functions: 98 },
  "src/server/routers/content.ts": { statements: 96, branches: 88, functions: 95 },
  // Внешний контур: аутентификация cron, исходящие хуки, вход формы, публичный API.
  "src/lib/cron-auth.ts": { statements: 88, branches: 81, functions: 98 },
  "src/lib/webhook.ts": { statements: 91, branches: 85, functions: 98 },
  "src/lib/webhook-outbox.ts": { statements: 96, branches: 86, functions: 98 },
  "src/lib/signup-policy.ts": { statements: 98, branches: 98, functions: 98 },
  "src/lib/auth.ts": { statements: 98, branches: 98, functions: 98 },
  "src/lib/rate-limit.ts": { statements: 90, branches: 82, functions: 98 },
  "src/lib/client-ip.ts": { statements: 98, branches: 98, functions: 98 },
  "src/lib/log.ts": { statements: 98, branches: 93, functions: 98 },
  "src/lib/metrics.ts": { statements: 98, branches: 98, functions: 98 },
  "src/lib/redirect-cache.ts": { statements: 95, branches: 94, functions: 98 },
  "src/app/api/public/forms/[id]/route.ts": { statements: 93, branches: 89, functions: 82 },
  "src/app/api/v1/[collection]/route.ts": { statements: 98, branches: 95, functions: 98 },
  // Разбор чужих данных: схема коллекции, CSV, валидация загрузки.
  "src/lib/collection-schema.ts": { statements: 96, branches: 87, functions: 98 },
  "src/lib/csv.ts": { statements: 98, branches: 94, functions: 98 },
  "src/lib/upload-validation.ts": { statements: 96, branches: 89, functions: 98 },
};

const SUMMARY = path.join(process.cwd(), "coverage", "coverage-summary.json");

function fail(lines) {
  console.error("coverage floors: ПРОВАЛ\n" + lines.map((l) => "  - " + l).join("\n"));
  process.exit(1);
}

if (!fs.existsSync(SUMMARY)) {
  fail([`нет ${SUMMARY}: запускать после npm run test:coverage`]);
}

const summary = JSON.parse(fs.readFileSync(SUMMARY, "utf8"));
const problems = [];

for (const [rel, floor] of Object.entries(FLOORS)) {
  const key = Object.keys(summary).find((k) => k.replace(/\\/g, "/").endsWith(`/${rel}`));
  if (!key) {
    problems.push(`${rel}: файла нет в сводке покрытия (переименован или выпал из include)`);
    continue;
  }
  const file = summary[key];
  for (const metric of ["statements", "branches", "functions"]) {
    const actual = file[metric].pct;
    if (actual < floor[metric]) {
      problems.push(
        `${rel}: ${metric} ${actual}% ниже планки ${floor[metric]}% ` +
          `(${file[metric].covered}/${file[metric].total})`,
      );
    }
  }
}

if (problems.length) fail(problems);

const rows = Object.keys(FLOORS).map((rel) => {
  const key = Object.keys(summary).find((k) => k.replace(/\\/g, "/").endsWith(`/${rel}`));
  const f = summary[key];
  return `${rel}: ${f.statements.pct}% / ${f.branches.pct}% / ${f.functions.pct}%`;
});
console.log(
  `coverage floors: OK (${Object.keys(FLOORS).length} файлов)\n` + rows.map((r) => "  " + r).join("\n"),
);
