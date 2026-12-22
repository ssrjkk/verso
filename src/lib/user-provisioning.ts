import { hashPassword } from "better-auth/crypto";
import type { PrismaClient } from "@prisma/client";
import type { Role } from "./roles";

import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from "./password-policy";

/**
 * Доверенное создание пользователя с паролем в обход HTTP-регистрации.
 *
 * Используется только серверными скриптами: `npm run admin:create` (первый и
 * дополнительные администраторы) и `npm run db:seed` (демо-стенд, под
 * SEED_ALLOW=1). Формат пароля — тот же scrypt-хэш Better Auth, что и у
 * `signUpEmail`, поэтому вход через /sign-in работает без специальных флагов.
 *
 * Публичный HTTP-signup сюда не попадает: он идёт через auth-хуки и всегда
 * получает VIEWER (src/lib/signup-policy.ts).
 */

export { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./password-policy";
export const MAX_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 254;
// Достаточно строгая форма для оператора: одна @, непустые части, точка в домене.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ProvisioningValidationError extends Error {
  override name = "ProvisioningValidationError";
}

export class UserAlreadyExistsError extends Error {
  override name = "UserAlreadyExistsError";
  constructor(email: string) {
    super(`Пользователь с email ${email} уже существует`);
  }
}

export interface CreateCredentialUserInput {
  name?: string;
  email: string;
  password: string;
  role: Role;
}

export interface ProvisionedUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): string {
  const email = normalizeEmail(raw);
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
    throw new ProvisioningValidationError("Некорректный email");
  }
  return email;
}

export function validatePassword(raw: string): string {
  if (raw.length < MIN_PASSWORD_LENGTH) {
    throw new ProvisioningValidationError(
      `Пароль короче ${MIN_PASSWORD_LENGTH} символов`,
    );
  }
  if (raw.length > MAX_PASSWORD_LENGTH) {
    throw new ProvisioningValidationError(
      `Пароль длиннее ${MAX_PASSWORD_LENGTH} символов`,
    );
  }
  return raw;
}

export function validateName(raw: string | undefined, email: string): string {
  const name = (raw ?? "").trim() || email.split("@")[0];
  if (name.length > MAX_NAME_LENGTH) {
    throw new ProvisioningValidationError(
      `Имя длиннее ${MAX_NAME_LENGTH} символов`,
    );
  }
  return name;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

/**
 * Создаёт User и credential-Account одной транзакцией.
 *
 * Роль задаётся явно вызывающим кодом (ADMIN для CLI, демо-роль для seed) и
 * не проходит через auth-хук, поэтому `applySignupRolePolicy` её не трогает.
 */
export async function createCredentialUser(
  prisma: PrismaClient,
  input: CreateCredentialUserInput,
): Promise<ProvisionedUser> {
  const email = validateEmail(input.email);
  const password = validatePassword(input.password);
  const name = validateName(input.name, email);
  const passwordHash = await hashPassword(password);

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email }, select: { id: true } });
      if (existing) throw new UserAlreadyExistsError(email);
      const user = await tx.user.create({
        data: { name, email, role: input.role, emailVerified: true },
        select: { id: true, name: true, email: true, role: true },
      });
      await tx.account.create({
        data: {
          userId: user.id,
          accountId: user.id,
          providerId: "credential",
          password: passwordHash,
        },
      });
      return { ...user, role: user.role as Role };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserAlreadyExistsError(email);
    throw error;
  }
}
