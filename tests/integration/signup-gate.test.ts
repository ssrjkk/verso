import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createCredentialUser } from "@/lib/user-provisioning";
import { SIGNUP_DISABLED_MESSAGE } from "@/lib/signup-policy";

/**
 * Гейт регистрации проверяется на настоящем HTTP-пути Better Auth, а не
 * только на чистой функции: смысл дефекта в том, что запрос доходит до вставки
 * строки в "User". Здесь подписка идёт через `auth.handler` на throwaway-БД,
 * поэтому красные строки — это реальная запись, а не мок.
 *
 * Сценарий takeover: пустая инсталляция, ALLOW_SIGNUP не задан (дефолт) —
 * анонимный HTTP-signup обязан получить 403, а не стать ADMIN. Даже при
 * явном ALLOW_SIGNUP=true подписавшийся получает только VIEWER.
 */
let dir = "";
let prisma: PrismaClient;
let appPrisma: PrismaClient;
let auth: { handler: (req: Request) => Promise<Response> };
const savedEnv: Record<string, string | undefined> = {};

function signup(email: string, password = "Sup3r-Secret-pw!", extra: Record<string, unknown> = {}) {
  return auth.handler(
    new Request("http://localhost/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, name: email.split("@")[0], ...extra }),
    }),
  );
}

function signIn(email: string, password: string) {
  return auth.handler(
    new Request("http://localhost/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    }),
  );
}

beforeAll(
  async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "verso-signup-gate-"));
    const dbUrl = `file:${path.join(dir, "test.db").replace(/\\/g, "/")}`;
    // Prisma on Windows needs an existing SQLite file in the fresh test directory.
    fs.closeSync(fs.openSync(path.join(dir, "test.db"), "a"));
    execSync("npx prisma migrate deploy", {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: "pipe",
    });
    for (const key of ["DATABASE_URL", "AUTH_RATELIMIT", "ALLOW_SIGNUP", "BETTER_AUTH_URL"]) {
      savedEnv[key] = process.env[key];
    }
    // Промис-клиент кэшируется в globalThis (src/lib/prisma.ts), поэтому
    // сбрасываем кэш до импорта auth: иначе тест селится на dev-базу.
    process.env.DATABASE_URL = dbUrl;
    process.env.AUTH_RATELIMIT = "off";
    process.env.BETTER_AUTH_URL = "http://localhost";
    delete process.env.ALLOW_SIGNUP;
    (globalThis as { prisma?: unknown }).prisma = undefined;
    const [client, module, singleton] = await Promise.all([
      import("@/lib/prisma-client"),
      import("@/lib/auth"),
      import("@/lib/prisma"),
    ]);
    prisma = client.createPrismaClient(dbUrl);
    appPrisma = singleton.prisma;
    await prisma.$connect();
    auth = module.auth;
  },
  180000,
);

afterAll(async () => {
  // auth работает через синглтон из src/lib/prisma: если его не закрыть,
  // better-sqlite3 держит файл и удаление temp-каталога падает с EPERM.
  await Promise.allSettled([prisma?.$disconnect(), appPrisma?.$disconnect()]);
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  (globalThis as { prisma?: unknown }).prisma = undefined;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("ALLOW_SIGNUP (real HTTP signup, real SQLite)", () => {
  it("дефолт без env закрывает регистрацию даже на пустой БД — takeover невозможен", async () => {
    delete process.env.ALLOW_SIGNUP;
    const res = await signup("owner@gate.dev");
    expect(res.status).toBe(403);
    const body = await res.json().catch(() => null);
    expect(JSON.stringify(body)).toContain(SIGNUP_DISABLED_MESSAGE);
    expect(await prisma.user.count()).toBe(0);
  });

  it("явный ALLOW_SIGNUP=false тоже отбивает подписку до вставки строки", async () => {
    process.env.ALLOW_SIGNUP = "false";
    const res = await signup("explicit-false@gate.dev");
    expect(res.status).toBe(403);
    expect(await prisma.user.count()).toBe(0);
  });

  it("ALLOW_SIGNUP=true на пустой БД принимает пользователя только как VIEWER", async () => {
    process.env.ALLOW_SIGNUP = "true";
    // RED TEAM: клиент подсовывает role:"ADMIN" в тело запроса.
    const res = await signup("first@gate.dev", "Sup3r-Secret-pw!", { role: "ADMIN" });
    expect(res.status).toBeLessThan(300);
    const body = await res.json();
    expect(body?.user?.email).toBe("first@gate.dev");
    expect(body?.user?.role).toBe("VIEWER");
    const row = await prisma.user.findUnique({ where: { email: "first@gate.dev" } });
    expect(row?.role).toBe("VIEWER");
    // Авто-повышения первого подписавшегося до ADMIN больше нет.
    expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(0);
  });

  it("админ создаётся серверно (admin:create) и может войти через HTTP-логин", async () => {
    const created = await createCredentialUser(appPrisma, {
      name: "Owner",
      email: "owner@gate.dev",
      password: "Adm1n-Secret-pw!",
      role: "ADMIN",
    });
    expect(created.role).toBe("ADMIN");
    expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(1);
    const account = await prisma.account.findFirst({ where: { userId: created.id } });
    expect(account).toMatchObject({ providerId: "credential", accountId: created.id });
    expect(account?.password).toBeTruthy();

    // Хэш Better Auth: вход по паролю, заданному CLI-функцией, обязан работать.
    const res = await signIn("owner@gate.dev", "Adm1n-Secret-pw!");
    expect(res.status).toBeLessThan(300);
    const body = await res.json();
    expect(body?.user?.email).toBe("owner@gate.dev");

    const bad = await signIn("owner@gate.dev", "wrong-password");
    expect(bad.status).toBe(401);
  });

  it("при открытой регистрации второй пользователь — VIEWER, а выключение флага закрывает вход", async () => {
    process.env.ALLOW_SIGNUP = "true";
    const res = await signup("second@gate.dev");
    expect(res.status).toBeLessThan(300);
    const row = await prisma.user.findUnique({ where: { email: "second@gate.dev" } });
    expect(row?.role).toBe("VIEWER");

    process.env.ALLOW_SIGNUP = "false";
    const blocked = await signup("stranger@gate.dev");
    expect(blocked.status).toBe(403);
    expect(await prisma.user.findUnique({ where: { email: "stranger@gate.dev" } })).toBeNull();

    delete process.env.ALLOW_SIGNUP;
    const defaultBlocked = await signup("default-blocked@gate.dev");
    expect(defaultBlocked.status).toBe(403);
    // first@ + owner@ + second@: заблокированные попытки строк не добавили.
    expect(await prisma.user.count()).toBe(3);
  });
});
