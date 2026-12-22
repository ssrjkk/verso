import { APIError } from "better-auth";

/**
 * Политика публичной регистрации.
 *
 * Строка подписки в verso одна: `POST /api/auth/sign-up/email`. До этого
 * модуля она была открыта всегда, а первый подписавшийся становился ADMIN
 * (авто-повышение в after-хуке) — то есть на инсталляции, которую кто-то нашёл
 * раньше владельца, любой прохожий получал полный доступ к CMS.
 *
 * Теперь безопасный дефолт — регистрация ЗАКРЫТА. Открывает её только явное
 * `ALLOW_SIGNUP=true` (или `1`); любое другое значение, включая отсутствие
 * переменной и опечатку, читается как «закрыто». Первый администратор
 * создаётся не через HTTP, а на сервере: `npm run admin:create`.
 *
 * Даже при открытой регистрации новый пользователь ВСЕГДА получает роль
 * VIEWER (см. applySignupRolePolicy ниже); самоповышения до ADMIN нет.
 */
export const SIGNUP_DISABLED_MESSAGE = "Регистрация закрыта владельцем инсталляции";

/**
 * Читает ALLOW_SIGNUP. Белый список значений, а не чёрный: опечатка в env
 * должна закрывать регистрацию, а не открывать её.
 */
export function allowSignupFlag(raw: string | undefined = process.env.ALLOW_SIGNUP): boolean {
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  return value === "true" || value === "1";
}

/**
 * Гейт вызывается в `databaseHooks.user.create.before`, до вставки строки в
 * "User": отклонённая попытка не оставляет пользователя в БД.
 */
export function assertSignupAllowed(allow: boolean = allowSignupFlag()): void {
  if (allow) return;
  throw new APIError("FORBIDDEN", { message: SIGNUP_DISABLED_MESSAGE });
}

/**
 * Минимальный контракт БД, достаточный для фиксации роли при регистрации.
 * Совместим с реальным PrismaClient (интеграционные тесты гоняют настоящую SQLite).
 */
export interface SignupRoleDb {
  $executeRawUnsafe(query: string, ...params: unknown[]): Promise<number>;
}

/**
 * Политика ролей для новой регистрации (вызывается из
 * databaseHooks.user.create.after).
 *
 * Раньше пустая БД повышала первого подписавшегося до ADMIN. Теперь такого
 * пути нет: bootstrap-администратор создаётся только доверенным серверным
 * кодом (`npm run admin:create` → src/lib/user-provisioning.ts), а любой
 * пользователь, созданный через auth-хук, жёстко фиксируется на VIEWER —
 * даже если клиент подсунул другое значение в теле signup-запроса или в БД
 * до хука (защита вглубь к input: false и defaultValue).
 */
export async function applySignupRolePolicy(db: SignupRoleDb, userId: string): Promise<void> {
  await db.$executeRawUnsafe(
    "UPDATE \"User\" SET role = 'VIEWER' WHERE id = ? AND role <> 'VIEWER'",
    userId,
  );
}
