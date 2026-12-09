import { afterEach, describe, expect, it, vi } from "vitest";
import { allowSignupFlag, assertSignupAllowed, type SignupGateDb } from "@/lib/signup-policy";

const savedFlag = process.env.ALLOW_SIGNUP;

function gateDb(count: number) {
  const fn = vi.fn(async () => count);
  return { db: { user: { count: fn } } as unknown as SignupGateDb, count: fn };
}

describe("allowSignupFlag", () => {
  afterEach(() => {
    if (savedFlag === undefined) delete process.env.ALLOW_SIGNUP;
    else process.env.ALLOW_SIGNUP = savedFlag;
  });

  // Дефолт читается из env, а не из значения по умолчанию аргумента: тест
  // обязан изолировать переменную, иначе запуск с ALLOW_SIGNUP=false в shell
  // меняет смысл «по умолчанию открыто».
  it("без env и с пустым значением — открыто", () => {
    delete process.env.ALLOW_SIGNUP;
    expect(allowSignupFlag()).toBe(true);
    expect(allowSignupFlag("")).toBe(true);
    expect(allowSignupFlag("   ")).toBe(true);
  });

  it("распознаёт выключатель в любом регистре и с пробелами", () => {
    expect(allowSignupFlag("false")).toBe(false);
    expect(allowSignupFlag("FALSE")).toBe(false);
    expect(allowSignupFlag(" false ")).toBe(false);
    expect(allowSignupFlag("0")).toBe(false);
  });

  it("любые прочие значения оставляют регистрацию открытой", () => {
    expect(allowSignupFlag("true")).toBe(true);
    expect(allowSignupFlag("1")).toBe(true);
    expect(allowSignupFlag("yes")).toBe(true);
    // «no» выглядит как закрыто, но whitelist строже: непонятное значение не
    // должен превращать в молчаливый отказ подписки.
    expect(allowSignupFlag("no")).toBe(true);
  });
});

describe("assertSignupAllowed", () => {
  it("открытая регистрация не ходит в БД", async () => {
    const { db, count } = gateDb(5);
    await expect(assertSignupAllowed(db, true)).resolves.toBeUndefined();
    expect(count).not.toHaveBeenCalled();
  });

  it("пустая инсталляция bootstrap проходит даже при закрытой регистрации", async () => {
    const { db, count } = gateDb(0);
    await expect(assertSignupAllowed(db, false)).resolves.toBeUndefined();
    expect(count).toHaveBeenCalledWith({ where: { role: "ADMIN" } });
  });

  it("закрытая регистрация с админом — 403 до записи", async () => {
    const { db } = gateDb(1);
    const err = await assertSignupAllowed(db, false).catch(
      (e) => e as Error & { status?: string; statusCode?: number },
    );
    expect(err).toBeInstanceOf(Error);
    // У better-auth `status` — строка-код, а числовой HTTP-статус лежит в
    // `statusCode`: именно его handler превращает в ответ 403.
    expect(err).toMatchObject({ name: "APIError", status: "FORBIDDEN", statusCode: 403 });
    expect((err as Error).message).toContain("Регистрация закрыта");
  });

  it("счётчик читается при каждом вызове, а не кэшируется", async () => {
    const { db, count } = gateDb(0);
    await assertSignupAllowed(db, false);
    await assertSignupAllowed(db, false);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it("ошибка БД не превращается в молчаливое разрешение", async () => {
    const db = {
      user: { count: vi.fn(async () => { throw new Error("SQLITE_BUSY"); }) },
    } as unknown as SignupGateDb;
    await expect(assertSignupAllowed(db, false)).rejects.toThrow("SQLITE_BUSY");
  });
});
