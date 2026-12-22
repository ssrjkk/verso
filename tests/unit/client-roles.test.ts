import { describe, expect, it } from "vitest";
import { can, roleOf } from "@/lib/client-roles";

/**
 * Клиентские права зеркалят серверные шлюзы (src/server/trpc.ts:90-120).
 * Расхождение в любую сторону — дефект: лишний клапан (показали то, что
 * сервер отвергнет FORBIDDEN) или отнятая возможность (редактор без своей
 * кнопки). Поэтому матрица проверяется целиком, а не «на глаз».
 */
describe("roleOf", () => {
  it("принимает только настоящие роли", () => {
    expect(roleOf({ role: "ADMIN" })).toBe("ADMIN");
    expect(roleOf({ role: "MANAGER" })).toBe("MANAGER");
    expect(roleOf({ role: "VIEWER" })).toBe("VIEWER");
  });

  it("всё остальное — null, включая отсутствие пользователя", () => {
    expect(roleOf(undefined)).toBeNull();
    expect(roleOf(null)).toBeNull();
    expect(roleOf({})).toBeNull();
    expect(roleOf({ role: null })).toBeNull();
    expect(roleOf({ role: "" })).toBeNull();
    // регистр и опечатки не должны превращаться в права
    expect(roleOf({ role: "admin" })).toBeNull();
    expect(roleOf({ role: "OWNER" })).toBeNull();
  });
});

describe("can — матрица прав", () => {
  const cases = [
    { role: "ADMIN" as const, view: true, edit: true, admin: true },
    { role: "MANAGER" as const, view: true, edit: true, admin: false },
    { role: "VIEWER" as const, view: true, edit: false, admin: false },
    { role: null, view: false, edit: false, admin: false },
  ] as const;

  for (const { role, view, edit, admin } of cases) {
    it(`${role ?? "нет роли"}: view=${view} edit=${edit} admin=${admin}`, () => {
      expect(can.view(role)).toBe(view);
      expect(can.edit(role)).toBe(edit);
      expect(can.admin(role)).toBe(admin);
    });
  }

  it("права монотонны: admin ⊆ edit ⊆ view", () => {
    for (const role of ["ADMIN", "MANAGER", "VIEWER", null] as const) {
      if (can.admin(role)) expect(can.edit(role)).toBe(true);
      if (can.edit(role)) expect(can.view(role)).toBe(true);
    }
  });
});
