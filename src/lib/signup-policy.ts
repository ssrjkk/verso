import { APIError } from "better-auth";

/**
 * Выключатель публичной регистрации.
 *
 * Строка подписки в verso одна: `POST /api/auth/sign-up/email`, и до этого
 * модуля она была открыта всегда. Первый подписавшийся становится ADMIN
 * (src/lib/first-admin.ts), поэтому на инсталляции, которую кто-то нашёл до
 * владельца, любой прохожий получает полный доступ; после bootstrap остаётся
 * как минимум спам-конвейер VIEWER-аккаунтов.
 *
 * Дефолт — открытая регистрация: инвайтов в verso нет, и закрытый старт
 * сделал бы продукт однопользовательским. `ALLOW_SIGNUP=false` закрывает
 * подписку, но bootstrap пустой инсталляции остаётся возможным — иначе
 * владелец не смог бы создать первого админа на заранее настроенном сервере.
 */
export interface SignupGateDb {
  user: {
    count(args: { where: { role: string } }): Promise<number>;
  };
}

export function allowSignupFlag(raw: string | undefined = process.env.ALLOW_SIGNUP): boolean {
  if (raw === undefined) return true;
  const value = raw.trim().toLowerCase();
  return value !== "false" && value !== "0";
}

export async function assertSignupAllowed(
  db: SignupGateDb,
  allow: boolean = allowSignupFlag(),
): Promise<void> {
  if (allow) return;
  const admins = await db.user.count({ where: { role: "ADMIN" } });
  if (admins > 0) {
    throw new APIError("FORBIDDEN", { message: "Регистрация закрыта владельцем инсталляции" });
  }
}
