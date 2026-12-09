import { appRouter } from "@/server/routers/_app";

/**
 * Каталог процедур реального роутера. `trpc-mock` был прокси, который принимает
 * любой путь: опечатка в имени процедуры (`entry.lis`) или переименование на
 * сервере молча давали `data: undefined`, и компонентный тест оставался
 * зелёным, ничего не проверяя. Здесь источник истины — сам `appRouter`,
 * поэтому каталог не разъезжается с кодом.
 */
type RouterWithProcedures = { _def?: { procedures?: Record<string, unknown> } };

const flat = Object.keys(
  ((appRouter as unknown as RouterWithProcedures)._def?.procedures ?? {}) as Record<string, unknown>,
);

export const PROCEDURE_PATHS: ReadonlySet<string> = new Set(flat);

/** Префиксы-роутеры (`entry`, `webhook.toggle` → `webhook`): их принимает utils. */
export const ROUTER_PREFIXES: ReadonlySet<string> = new Set(
  flat.flatMap((p) => {
    const parts = p.split(".");
    return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("."));
  }),
);

export function assertKnownProcedure(path: string): void {
  if (!PROCEDURE_PATHS.has(path)) {
    throw new Error(
      `trpc-mock: процедуры «${path}» нет в appRouter. Известные пути: ` +
        `${[...PROCEDURE_PATHS].filter((p) => p.startsWith(path.split(".")[0])).join(", ") || "нет этого роутера"}`,
    );
  }
}

export function assertKnownUtilsPath(path: string): void {
  if (!PROCEDURE_PATHS.has(path) && !ROUTER_PREFIXES.has(path)) {
    throw new Error(`trpc-mock: роутера или процедуры «${path}» нет в appRouter`);
  }
}
