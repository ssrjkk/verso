/**
 * Единый контракт длины пароля для Better Auth и серверных скриптов
 * (admin:create, seed). Значения совпадают с дефолтами Better Auth, но заданы
 * явно: смена библиотеки не должна молча ослаблять или ломать вход.
 */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
