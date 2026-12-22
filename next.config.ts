import type { NextConfig } from "next";

// CSP без nonce: nonce требует динамического рендера всех страниц (Next не
// вставляет его в статически собранный HTML), поэтому inline-скрипты и стили
// разрешены. Политика всё равно закрывает чужие origin'ы для скриптов,
// <base>, object/embed, отправку форм и фрейминг извне.
const isDev = process.env.NODE_ENV === "development";
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // OG-превью показывает произвольные внешние картинки записи.
  `img-src 'self' data: blob: https:${isDev ? " http:" : ""}`,
  "font-src 'self'",
  "media-src 'self' blob:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["superjson"],
  async headers() {
    return [
      {
        // Базовые заголовки безопасности для всего приложения.
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: CSP },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // Защита загруженных файлов: никакого сниффинга + песочница
        // (второй рубеж после строгой валидации mime/расширения в upload-validation.ts).
        source: "/uploads/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Content-Security-Policy", value: "sandbox" },
        ],
      },
      {
        // Headless API: ответ зависит от API-ключа, а ключ не входит в ключ
        // кэша URL. Общий кэш (CDN/proxy) не должен отдавать ответ одного
        // клиента другому.
        source: "/api/v1/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default nextConfig;
