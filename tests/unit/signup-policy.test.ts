import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allowSignupFlag,
  applySignupRolePolicy,
  assertSignupAllowed,
  SIGNUP_DISABLED_MESSAGE,
  type SignupRoleDb,
} from "@/lib/signup-policy";

const savedFlag = process.env.ALLOW_SIGNUP;

afterEach(() => {
  if (savedFlag === undefined) delete process.env.ALLOW_SIGNUP;
  else process.env.ALLOW_SIGNUP = savedFlag;
});

describe("allowSignupFlag", () => {
  // Дефолт читается из env, а не из значения по умолчанию аргумента: тест
  // обязан изолировать переменную, иначе запуск с ALLOW_SIGNUP=true в shell
  // меняет смысл «по умолчанию закрыто».
  it("без env и с пустым значением — закрыто", () => {
    delete process.env.ALLOW_SIGNUP;
    expect(allowSignupFlag()).toBe(false);
    expect(allowSignupFlag("")).toBe(false);
    expect(allowSignupFlag("   ")).toBe(false);
  });

  it("открывает только явное true или 1, в любом регистре и с пробелами", () => {
    expect(allowSignupFlag("true")).toBe(true);
    expect(allowSignupFlag("TRUE")).toBe(true);
    expect(allowSignupFlag(" true ")).toBe(true);
    expect(allowSignupFlag("1")).toBe(true);
  });

  it("false, 0 и любые непонятные значения оставляют регистрацию закрытой", () => {
    expect(allowSignupFlag("false")).toBe(false);
    expect(allowSignupFlag("FALSE")).toBe(false);
    expect(allowSignupFlag("0")).toBe(false);
    // Опечатка или привычное «yes» не должны молча открывать HTTP-регистрацию.
    expect(allowSignupFlag("yes")).toBe(false);
    expect(allowSignupFlag("on")).toBe(false);
    expect(allowSignupFlag("no")).toBe(false);
    expect(allowSignupFlag("tru")).toBe(false);
  });
});

describe("assertSignupAllowed", () => {
  it("явно открытая регистрация пропускает", () => {
    expect(() => assertSignupAllowed(true)).not.toThrow();
  });

  it("явно закрытая — 403 с понятным сообщением", () => {
    let caught: unknown;
    try {
      assertSignupAllowed(false);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    // У better-auth `status` — строка-код, а числовой HTTP-статус лежит в
    // `statusCode`: именно его handler превращает в ответ 403.
    expect(caught).toMatchObject({ name: "APIError", status: "FORBIDDEN", statusCode: 403 });
    expect((caught as Error).message).toContain(SIGNUP_DISABLED_MESSAGE);
  });

  it("без аргумента читает ALLOW_SIGNUP на каждом вызове, а не кэширует", () => {
    delete process.env.ALLOW_SIGNUP;
    expect(() => assertSignupAllowed()).toThrow(SIGNUP_DISABLED_MESSAGE);

    process.env.ALLOW_SIGNUP = "true";
    expect(() => assertSignupAllowed()).not.toThrow();

    process.env.ALLOW_SIGNUP = "false";
    expect(() => assertSignupAllowed()).toThrow(SIGNUP_DISABLED_MESSAGE);
  });
});

describe("applySignupRolePolicy", () => {
  it("переводит новичка в VIEWER одним UPDATE ... WHERE role <> VIEWER", async () => {
    const exec = vi.fn(async () => 1);
    const db = { $executeRawUnsafe: exec } as unknown as SignupRoleDb;

    await expect(applySignupRolePolicy(db, "u1")).resolves.toBeUndefined();

    expect(exec).toHaveBeenCalledTimes(1);
    const [query, id] = exec.mock.calls[0] as unknown as [string, string];
    expect(query).toContain("SET role = 'VIEWER'");
    expect(query).toContain("role <> 'VIEWER'");
    // Авто-повышения до ADMIN в политике регистрации больше нет.
    expect(query).not.toContain("ADMIN");
    expect(id).toBe("u1");
  });
});
