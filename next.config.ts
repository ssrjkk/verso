import type { NextConfig } from "next";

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
