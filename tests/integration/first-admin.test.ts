import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { verifyPassword } from "better-auth/crypto";
import { createPrismaClient } from "@/lib/prisma-client";
import { applySignupRolePolicy } from "@/lib/signup-policy";
import {
  createCredentialUser,
  MAX_NAME_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  ProvisioningValidationError,
  UserAlreadyExistsError,
} from "@/lib/user-provisioning";

let dir = "";
let dbUrl = "";
let prisma: PrismaClient;
let seq = 0;

function uid(prefix: string) {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}`;
}

function runCli(args: string[], extraEnv: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: dbUrl };
  delete env.ADMIN_EMAIL;
  delete env.ADMIN_PASSWORD;
  delete env.ADMIN_NAME;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/admin-create.ts", ...args], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
  });
}

beforeAll(
  async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "verso-firstadmin-"));
    const dbFile = path.join(dir, "test.db").replace(/\\/g, "/");
    // Prisma on Windows needs an existing SQLite file in the fresh test directory.
    fs.closeSync(fs.openSync(path.join(dir, "test.db"), "a"));
    dbUrl = `file:${dbFile}`;
    execSync("npx prisma migrate deploy", {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: "pipe",
    });
    prisma = createPrismaClient(dbUrl);
    await prisma.$connect();
  },
  180000,
);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("политика ролей HTTP-регистрации (real SQLite)", () => {
  it(
    "на пустой БД никто не становится ADMIN, даже при параллельных вызовах",
    { timeout: 60000 },
    async () => {
      const ids = Array.from({ length: 5 }, (_, i) => `u${Date.now()}-${i}`);
      for (const id of ids) {
        await prisma.user.create({ data: { id, name: id, email: `${id}@t.dev` } });
      }
      await Promise.all(ids.map((id) => applySignupRolePolicy(prisma, id)));
      expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(0);
      expect(await prisma.user.count({ where: { role: "VIEWER", id: { in: ids } } })).toBe(5);
    },
  );

  it("принудительно снимает ADMIN, подсунутый в БД до хука", async () => {
    const id = uid("late");
    await prisma.user.create({ data: { id, name: "late", email: `${id}@t.dev`, role: "ADMIN" } });
    await applySignupRolePolicy(prisma, id);
    const row = await prisma.user.findUnique({ where: { id }, select: { role: true } });
    expect(row?.role).toBe("VIEWER");
    // Повторный вызов идемпотентен.
    await applySignupRolePolicy(prisma, id);
    expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(0);
  });
});

describe("createCredentialUser (real SQLite)", () => {
  it("валидирует email, пароль и имя до записи в БД", async () => {
    const before = await prisma.user.count();
    const base = { name: "X", password: "Sup3r-Secret-pw!", role: "ADMIN" as const };
    await expect(createCredentialUser(prisma, { ...base, email: "" })).rejects.toBeInstanceOf(
      ProvisioningValidationError,
    );
    await expect(createCredentialUser(prisma, { ...base, email: "not-an-email" })).rejects.toBeInstanceOf(
      ProvisioningValidationError,
    );
    await expect(
      createCredentialUser(prisma, { ...base, email: `${"a".repeat(250)}@x.dev` }),
    ).rejects.toBeInstanceOf(ProvisioningValidationError);
    await expect(
      createCredentialUser(prisma, { ...base, email: "short@x.dev", password: "x".repeat(MIN_PASSWORD_LENGTH - 1) }),
    ).rejects.toBeInstanceOf(ProvisioningValidationError);
    await expect(
      createCredentialUser(prisma, { ...base, email: "long@x.dev", password: "x".repeat(MAX_PASSWORD_LENGTH + 1) }),
    ).rejects.toBeInstanceOf(ProvisioningValidationError);
    await expect(
      createCredentialUser(prisma, {
        ...base,
        email: "longname@x.dev",
        name: "n".repeat(MAX_NAME_LENGTH + 1),
      }),
    ).rejects.toBeInstanceOf(ProvisioningValidationError);
    expect(await prisma.user.count()).toBe(before);
  });

  it("создаёт ADMIN с credential-аккаунтом и scrypt-хэшем, совместимым с Better Auth", async () => {
    const created = await createCredentialUser(prisma, {
      email: "  Owner@Example.Dev  ",
      password: "Adm1n-Secret-pw!",
      name: "  ",
      role: "ADMIN",
    });
    expect(created).toMatchObject({ email: "owner@example.dev", name: "owner", role: "ADMIN" });
    expect(created.id).toBeTruthy();

    const account = await prisma.account.findFirst({ where: { userId: created.id } });
    expect(account).toMatchObject({
      providerId: "credential",
      accountId: created.id,
      userId: created.id,
    });
    expect(account?.password).toBeTruthy();
    expect(account?.password).not.toContain("Adm1n-Secret-pw!");
    await expect(
      verifyPassword({ hash: account!.password!, password: "Adm1n-Secret-pw!" }),
    ).resolves.toBe(true);
    await expect(
      verifyPassword({ hash: account!.password!, password: "wrong-password" }),
    ).resolves.toBe(false);

    const row = await prisma.user.findUnique({ where: { id: created.id } });
    expect(row).toMatchObject({ role: "ADMIN", emailVerified: true });
  });

  it("дубль email (без учёта регистра и пробелов) — UserAlreadyExistsError, строки не добавлены", async () => {
    const users = await prisma.user.count();
    const accounts = await prisma.account.count();
    await expect(
      createCredentialUser(prisma, {
        email: " OWNER@example.dev ",
        password: "Adm1n-Secret-pw!",
        role: "VIEWER",
      }),
    ).rejects.toBeInstanceOf(UserAlreadyExistsError);
    expect(await prisma.user.count()).toBe(users);
    expect(await prisma.account.count()).toBe(accounts);
  });

  it("минимальная длина пароля принимается", async () => {
    const created = await createCredentialUser(prisma, {
      email: "minimal@example.dev",
      password: "x".repeat(MIN_PASSWORD_LENGTH),
      role: "VIEWER",
    });
    expect(created.role).toBe("VIEWER");
  });
});

describe("CLI npm run admin:create (scripts/admin-create.ts)", () => {
  it("--help печатает использование и выходит с 0", { timeout: 60000 }, () => {
    const res = runCli(["--help"]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("Использование");
  });

  it("без обязательных аргументов и с неизвестным флагом — код 2", { timeout: 60000 }, () => {
    const missing = runCli([]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("Нужны --email и --password");

    const unknown = runCli(["--bogus", "1"]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("Неизвестный аргумент");
  });

  it("создаёт ADMIN, отклоняет дубль и некорректный ввод", { timeout: 60000 }, async () => {
    const email = `cli-${Date.now()}@example.dev`;
    const created = runCli([
      "--email",
      email,
      "--password",
      "Cli-Secret-pw!",
      "--name",
      "CLI Owner",
    ]);
    expect(created.status, created.stderr).toBe(0);
    expect(created.stdout).toContain("ADMIN создан");

    const user = await prisma.user.findUnique({ where: { email } });
    expect(user).toMatchObject({ role: "ADMIN", name: "CLI Owner" });
    const account = await prisma.account.findFirst({ where: { userId: user!.id } });
    expect(account).toMatchObject({ providerId: "credential" });
    await expect(
      verifyPassword({ hash: account!.password!, password: "Cli-Secret-pw!" }),
    ).resolves.toBe(true);

    const dup = runCli(["--email", email, "--password", "Cli-Secret-pw!"]);
    expect(dup.status).toBe(1);
    expect(dup.stderr).toContain("уже существует");

    const bad = runCli(["--email", "bad-email", "--password", "Cli-Secret-pw!"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("Некорректный email");
  });

  it("читает ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_NAME из окружения", { timeout: 60000 }, async () => {
    const email = `env-cli-${Date.now()}@example.dev`;
    const res = runCli([], {
      ADMIN_EMAIL: email,
      ADMIN_PASSWORD: "Env-Secret-pw!",
      ADMIN_NAME: "Env Owner",
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("ADMIN создан");
    const row = await prisma.user.findUnique({ where: { email } });
    expect(row).toMatchObject({ role: "ADMIN", name: "Env Owner" });
  });
});
