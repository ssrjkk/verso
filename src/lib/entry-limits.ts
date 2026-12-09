/**
 * Потолки скаляров записи. Единый источник для entry.create, entry.update,
 * публичного REST v1 и CSV-импорта: пока числа были зашиты в каждую схему,
 * импорт оставался путём в БД вне этих границ.
 */
export const ENTRY_TITLE_MAX = 300;
export const ENTRY_SLUG_MAX = 150;
