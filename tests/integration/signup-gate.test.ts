import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";

/**
 * Выключатель регистрации проверяется на настоящем HTTP-пути Better Auth, а не
 * только на чистой функции: смысл дефекта в том, что запрос доходит до вставки
 * строки в "User". Здесь подписка идёт через `auth.handler` на throwaway-БД,
 * поэтому красные строки — это реальная запись, а не мок.
 */
let dir = "";
let prisma: PrismaClient;
let appPrisma: PrismaClient;
let auth: { handler: (req: Request) => Promise<Response> };
const savedEnv: Record<string, string | undefined> = {};

function signup(email: string, password = "Sup3r-Secret-pw!") {
  return auth.handler(
    new Request("http://localhost/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, name: email.split("@")[0] }),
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
  it(
    "пустая инсталляция: bootstrap открыт и при закрытой регистрации, и без флага",
    { timeout: 60000 },
    async () => {
      process.env.ALLOW_SIGNUP = "false";
      const res = await signup("owner@gate.dev");
      expect(res.status).toBeLessThan(300);
      const body = await res.json();
      expect(body?.user?.email).toBe("owner@gate.dev");
      expect(await prisma.user.count()).toBe(1);
      // Первый подписавшийся остаётся админом: выключатель не ломает bootstrap.
      expect(await prisma.user.findFirst({ where: { email: "owner@gate.dev" } })).toMatchObject({
        role: "ADMIN",
      });
    },
  );

  it("закрытая регистрация отбивает подписку до вставки строки", async () => {
    process.env.ALLOW_SIGNUP = "false";
    const res = await signup("stranger@gate.dev");
    expect(res.status).toBe(403);
    const body = await res.json().catch(() => null);
    expect(JSON.stringify(body)).toContain("Регистрация закрыта");
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.user.findFirst({ where: { email: "stranger@gate.dev" } })).toBeNull();
  });

  it("открытая регистрация принимает второго пользователя как VIEWER", async () => {
    process.env.ALLOW_SIGNUP = "true";
    const res = await signup("second@gate.dev");
    expect(res.status).toBeLessThan(300);
    const row = await prisma.user.findFirst({ where: { email: "second@gate.dev" } });
    expect(row).toMatchObject({ role: "VIEWER" });
  });
});
