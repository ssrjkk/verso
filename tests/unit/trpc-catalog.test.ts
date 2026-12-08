import { describe, expect, it } from "vitest";
import {
  PROCEDURE_PATHS,
  ROUTER_PREFIXES,
  assertKnownProcedure,
  assertKnownUtilsPath,
} from "../helpers/trpc-catalog";
import { trpc } from "../helpers/trpc-mock";

describe("каталог процедур tRPC", () => {
  it("не пустой и покрыт горячими роутерами", () => {
    // Антивакуум: если tRPC поменяет форму `_def`, каталог станет пустым, и
    // проверка молча перестанет ловить опечатки.
    expect(PROCEDURE_PATHS.size, `найдено процедур: ${PROCEDURE_PATHS.size}`).toBeGreaterThanOrEqual(45);
    for (const path of [
      "entry.list",
      "entry.create",
      "collection.importCsv",
      "block.upsertMany",
      "media.stats",
      "seo.redirects",
      "webhook.toggle",
    ]) {
      expect(PROCEDURE_PATHS.has(path), `нет процедуры ${path}`).toBe(true);
    }
  });

  it("префиксы роутеров отделены от процедур", () => {
    expect(ROUTER_PREFIXES.has("entry")).toBe(true);
    expect(ROUTER_PREFIXES.has("entry.list")).toBe(false);
    expect(PROCEDURE_PATHS.has("entry")).toBe(false);
  });

  it("assertKnownProcedure режет опечатку и не трогает верный путь", () => {
    expect(() => assertKnownProcedure("entry.list")).not.toThrow();
    expect(() => assertKnownProcedure("entry.lis")).toThrow(/entry\.lis/);
    expect(() => assertKnownProcedure("nope.list")).toThrow(/нет этого роутера/);
  });

  it("assertKnownUtilsPath принимает процедуру и роутер", () => {
    expect(() => assertKnownUtilsPath("task.list")).not.toThrow();
    expect(() => assertKnownUtilsPath("task")).not.toThrow();
    expect(() => assertKnownUtilsPath("task.lst")).toThrow(/task\.lst/);
  });
});

describe("trpc-mock сверяет пути с appRouter", () => {
  const anyTrpc = trpc as unknown as Record<string, Record<string, {
    useQuery: () => unknown;
    useMutation: () => unknown;
  }>>;

  it("useQuery на несуществующей процедуре бросает, а не отдаёт undefined", () => {
    expect(() => anyTrpc.entry.lis.useQuery()).toThrow(/entry\.lis/);
    expect(() => anyTrpc.entry.list.useQuery()).not.toThrow();
  });

  it("useMutation на снятой с сервера процедуре бросает", () => {
    expect(() => anyTrpc.entry.removeRevision.useMutation()).toThrow(/entry\.removeRevision/);
  });

  // Прокидывает путь до листа и вызывает его: `throw` живёт в apply-хендлере
  // прокси, поэтому опечатка ловится именно на вызове, а не на обращении.
  const callUtils = (path: string) => {
    const utils = (trpc as unknown as { useUtils: () => Record<string, unknown> }).useUtils();
    const segs = path.split(".");
    const leaf = segs.pop() as string;
    const node = segs.reduce<Record<string, unknown>>(
      (acc, key) => acc[key] as Record<string, unknown>,
      utils,
    );
    return (node[leaf] as () => unknown)();
  };

  it("utils.invalidate проверяет путь до вызова", () => {
    expect(() => callUtils("entry.list.invalidate")).not.toThrow();
    expect(() => callUtils("entry.invalidate")).not.toThrow();
    expect(() => callUtils("entry.lst.invalidate")).toThrow(/entry\.lst/);
  });

  it("корневой utils.invalidate() без пути валиден", () => {
    // Настройки зовут `utils.invalidate()` для сброса всего кэша. Если гейт
    // начнёт требовать путь и у корневого вызова, исключение утонет в
    // onSuccess-колбэке React и тесты останутся зелёными с красным раннером.
    expect(() => callUtils("invalidate")).not.toThrow();
  });
});
