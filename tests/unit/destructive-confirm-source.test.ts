import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Гейт V8: разрушительная мутация не может стартовать с одного клика.
 *
 * Откат к ревизии (`entry.restoreRevision`) перезаписывает запись и все её
 * блоки, а `block.upsertMany`/`entry.remove` устроены так, что обратно правку
 * без истории не вернуть. Первый клик открывает подтверждение (Modal +
 * ConfirmDialog, src/components/modal.tsx), и только «Подтвердить» отправляет
 * запрос. Тот же круг уже закрыт для удалений (no-native-dialogs.test.ts), но
 * откат остался вне поля зрения — отсюда дефект V8.
 *
 * Правило формулируется по исходникам, потому что в jsdom «диалог появился» —
 * свойство модалки, а «мутация не ушла по клику» — свойство обработчика:
 * последнее ловится именно как структура вызова.
 */

const SRC = path.join(process.cwd(), "src");

// Глаголы, после которых запрос что-то необратимо меняет или удаляет.
const DESTRUCTIVE = /(?:^|\.)((?:remove|delete|destroy|purge|revoke|rotate|restoreRevision)\w*)$/;
// const foo = trpc.a.b.useMutation / trpc.a.b.useMutation(
const BINDING = /const\s+(\w+)\s*=\s*trpc\.((?:[a-zA-Z]+\.)+[a-zA-Z]+)\.useMutation/g;
// onClick={() => foo.mutate(  — то есть мутация начинается прямо в обработчике.
const ONE_CLICK = (name: string) =>
  new RegExp(`onClick=\\{\\s*(?:async\\s+)?\\(\\s*\\)\\s*=>\\s*${name}\\.mutate\\s*\\(`, "g");
// Разрешённые точки запуска: обработчик подтверждения диалога или ветка с
// локальным состоянием «ждём подтверждения».
const GUARDS = [/onConfirm=\{/, /\bif\s*\(\s*pending/i];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = walk(SRC);
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/");

/** Имена деструктивных мутаций, объявленные в файле, вместе с их trpc-путями. */
function destructiveBindings(source: string): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [];
  for (const m of source.matchAll(BINDING)) {
    if (DESTRUCTIVE.test(m[2])) out.push({ name: m[1], path: m[2] });
  }
  return out;
}

/** Вызов name.mutate( не из подтверждения? Возвращает текст строки-нарушения. */
function unguardedCalls(source: string, name: string): string[] {
  const bad: string[] = [];
  const call = new RegExp(`${name}\\.mutate\\s*\\(`, "g");
  for (const m of source.matchAll(call)) {
    const before = source.slice(Math.max(0, (m.index ?? 0) - 400), m.index);
    if (!GUARDS.some((re) => re.test(before))) {
      const line = source.slice(0, m.index).split("\n").length;
      bad.push(`${name}.mutate (строка ${line})`);
    }
  }
  return bad;
}

describe("гейт: деструктивные мутации запускаются только из подтверждения", () => {
  const bound = files.flatMap((file) =>
    destructiveBindings(fs.readFileSync(file, "utf8")).map((b) => ({ ...b, file: rel(file) })),
  );

  it("обход видит поверхности с разрушительными действиями", () => {
    // «Ноль находок» — это выключенный гейт. Список ниже = реальные точки,
    // где UI может удалить запись или перезаписать её состоянием из прошлого.
    expect(files.length).toBeGreaterThan(50);
    expect(bound.length).toBeGreaterThanOrEqual(8);
    for (const route of [
      "entry.restoreRevision",
      "entry.remove",
      "collection.remove",
      "media.remove",
      "task.remove",
      "seo.removeRedirect",
      "apiKey.revoke",
      "webhook.remove",
    ]) {
      expect(bound.map((b) => b.path), `нет обхода для ${route}`).toContain(route);
    }
  });

  it("детектор ловит нарушение (самопроверка гейта)", () => {
    const offender = `const drop = trpc.entry.remove.useMutation();
<button onClick={() => drop.mutate({ id })}>Удалить</button>`;
    expect(destructiveBindings(offender).map((b) => b.name)).toEqual(["drop"]);
    expect(unguardedCalls(offender, "drop")).toHaveLength(1);
    // Ровно та форма, что была в V8 до правки:
    const rollback = `const restore = trpc.entry.restoreRevision.useMutation();
<button onClick={() => restore.mutate({ entryId: id, revisionId: r.id })} />`;
    expect(unguardedCalls(rollback, "restore")).toHaveLength(1);
  });

  it("детектор не считает нарушением подтверждение", () => {
    const ok = `const drop = trpc.entry.remove.useMutation();
{pending ? <ConfirmDialog onConfirm={() => drop.mutate({ id })} /> : null}`;
    expect(unguardedCalls(ok, "drop")).toEqual([]);
    const guarded = `if (pendingDelete) remove.mutate({ id: pendingDelete.id });`;
    expect(unguardedCalls(guarded, "remove")).toEqual([]);
    // Не деструктивный путь не попадает в список вовсе.
    expect(destructiveBindings(`const save = trpc.block.upsertMany.useMutation();`)).toEqual([]);
  });

  it("ни одна деструктивная мутация не уходит по одному клику", () => {
    const offenders: string[] = [];
    for (const item of bound) {
      const source = fs.readFileSync(path.join(SRC, item.file), "utf8");
      const bad = unguardedCalls(source, item.name);
      const inline = [
        ...source.matchAll(ONE_CLICK(item.name)),
      ].map((m) => m[0].replace(/\s+/g, " "));
      if (bad.length || inline.length) {
        offenders.push(`${item.file} → ${item.path}: ${[...bad, ...inline].join(" | ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("каждая такая поверхность импортирует модалку и рендерит ConfirmDialog", () => {
    const offenders: string[] = [];
    for (const item of bound) {
      const source = fs.readFileSync(path.join(SRC, item.file), "utf8");
      if (!source.includes("@/components/modal") || !source.includes("<ConfirmDialog")) {
        offenders.push(`${item.file} → ${item.path}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("откат ревизии подтверждается диалогом с версией и предупреждением о потере правок", () => {
    const source = fs.readFileSync(
      path.join(SRC, "app/(dashboard)/entries/[id]/page.tsx"),
      "utf8",
    );
    // Кнопка в списке ревизий только открывает диалог.
    expect(source).toContain("setPendingRestore({");
    // Диалог: разрушающий, с номером версии и с блокировкой на время запроса.
    expect(source).toContain("Откатить к версии v${pendingRestore.version}");
    // The restore confirmation is now blocked during *any* builder write.
    // Require the real prop on the restore dialog and the entire OR expression;
    // a comment, an unrelated alias, or dropping restorePending cannot pass.
    const restoreDialog = source.match(/<ConfirmDialog\b[\s\S]*?onConfirm=\{\(\) =>\s*restoreRevision\.mutate\(/);
    expect(restoreDialog?.[0]).toContain("pending={writeBusy}");
    const pending = source.match(/\bconst\s+writeBusy\s*=\s*([^;]+);/);
    expect(pending).not.toBeNull();
    expect(pending![1].split("||").map((part) => part.trim()).sort()).toEqual([
      "publishEntry.isPending",
      "restoreRevision.isPending",
      "saveBlocks.isPending",
      "updateEntry.isPending",
    ]);
    const modal = fs.readFileSync(path.join(SRC, "components", "modal.tsx"), "utf8");
    expect(modal).toMatch(/onClick=\{onConfirm\}\s+disabled=\{pending\}/);
    expect(source).toContain("destructive");
    // Несохранившиеся правки не теряются молча: и флаг в шапке, и подпись в
    // диалоге, и предупреждение браузера при закрытии вкладки.
    expect(source).toContain("несохранённые правки блоков");
    expect(source).toContain('addEventListener("beforeunload"');
  });
});
