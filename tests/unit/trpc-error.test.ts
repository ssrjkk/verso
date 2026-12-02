import { describe, expect, it } from "vitest";
import { errorReason } from "@/lib/trpc-error";

// Ветви барьера «ошибка запроса → текст». Формы ниже — не выдуманные: первая
// снята с реального ответа /api/trpc/entry.update (замер V20,
// .evidence/v20-measure.log), вторая — с отказа NOT_FOUND того же роутера.
const MEASURED_BAD_REQUEST = {
  message:
    '[\n  {\n    "code": "custom",\n    "path": [\n      "ogImageUrl"\n    ],\n    "message": "OG-изображение: нужен абсолютный http(s)-URL без пробелов и обратных слэшей"\n  }\n]',
  data: {
    code: "BAD_REQUEST",
    httpStatus: 400,
    path: "entry.update",
    zodError: {
      fieldErrors: {
        ogImageUrl: ["OG-изображение: нужен абсолютный http(s)-URL без пробелов и обратных слэшей"],
      },
      formErrors: [],
    },
  },
};

describe("errorReason", () => {
  it("отказ входа называется полем и причиной, а не сериализованным zod", () => {
    const reason = errorReason(MEASURED_BAD_REQUEST);
    expect(reason).toBe("OG-изображение: нужен абсолютный http(s)-URL без пробелов и обратных слэшей");
    expect(reason).not.toContain('"code"');
    expect(reason).not.toContain('"path"');
    expect(reason).not.toMatch(/\[\s*\{/);
  });

  it("несколько полей и дубли не превращаются в кашу", () => {
    const reason = errorReason({
      message: "…",
      data: {
        zodError: {
          fieldErrors: {
            seoTitle: ["SEO-заголовок: не длиннее 200 символов"],
            title: ["Заголовок: обязательное поле", "Заголовок: обязательное поле"],
          },
          formErrors: ["Заголовок: обязательное поле"],
        },
      },
    });
    expect(reason).toBe("SEO-заголовок: не длиннее 200 символов; Заголовок: обязательное поле");
  });

  it("ошибка без zod (NOT_FOUND, CONFLICT) остаётся своим предложением", () => {
    expect(errorReason({ message: "Запись не найдена", data: { code: "NOT_FOUND", zodError: null } })).toBe(
      "Запись не найдена",
    );
  });

  it("обычное исключение из catch читается как раньше", () => {
    expect(errorReason(new Error("Не удалось получить sitemap"))).toBe("Не удалось получить sitemap");
  });

  it("пустая ошибка даёт текст, а не молчание", () => {
    // Молчаливая панель = «кнопка не нажимается»: этот случай и есть то, ради
    // чего у функции есть fallback.
    expect(errorReason({}, "Ошибка загрузки")).toBe("Ошибка загрузки");
    expect(errorReason(null)).toBe("Сервер не прислал текст ошибки");
    expect(errorReason(undefined)).toBe("Сервер не прислал текст ошибки");
    expect(errorReason({ message: "   ", data: { zodError: { fieldErrors: {}, formErrors: [] } } })).toBe(
      "Сервер не прислал текст ошибки",
    );
  });

  it("пробелы вокруг сообщения не попадают на экран", () => {
    expect(errorReason({ message: "  Этап уже выбран  " })).toBe("Этап уже выбран");
  });
});
