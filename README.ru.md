# Verso

> **Языки:** [English](README.md) · [Русский](README.ru.md)

**Verso** — редакционный Headless CMS и блочный конструктор страниц.  
Сделан для команд, которым нужен не «ещё один CRUD», а понятный рабочий цикл: коллекции → записи → ревизии → канбан редполитики → публикация → headless-выдача.

> Стек: **Next.js 16 (App Router)** · **React 19** · **TypeScript 6** · **tRPC v11** · **Prisma 7 + SQLite** · **Better Auth** · **Tailwind CSS v4** · **dnd-kit** · **Zod** · **Vitest** · **Playwright + axe**

---

**Сайт:** https://ssrjkk.github.io/verso/

## Скриншоты

Сняты с опубликованного сайта в настоящем браузере (Chrome, 1440×900 и 390×844).

| Главная | Разделы |
| --- | --- |
| <img src="docs/screenshots/home.jpg" width="420" alt="Verso — главная страница"> | <img src="docs/screenshots/content.jpg" width="420" alt="Verso — разделы сайта"> |

<p align="center"><img src="docs/screenshots/mobile.jpg" width="320" alt="Verso — мобильная версия"></p>

## Возможности

| Модуль | Что есть |
|---|---|
| **Контент** | Коллекции и записи со статусами `DRAFT → IN_REVIEW → SCHEDULED → PUBLISHED → ARCHIVED`, теги, поиск/фильтры |
| **Гибкие поля** | Схема полей на коллекцию (текст, многострочный текст, число, дата, список, флажок, URL, email) + 8 отраслевых шаблонов; динамическая форма, колонки таблицы и CSV, блок «Детали» на публичной странице и серверная валидация в tRPC/Headless API |
| **Конструктор** | Блочный page builder (HERO, FEATURES, PRICING, FAQ, RICH_TEXT, GALLERY, CODE, CTA) с drag-and-drop на dnd-kit (мышь + клавиатура) |
| **Редполитика** | Канбан `/board`: перетаскивание карточек между этапами меняет статус; доступна клавиатурная работа |
| **Ревизии** | Снапшоты изменений и откат с подтверждением в диалоге |
| **Медиа** | Загрузка с проверкой magic bytes, случайные имена на диске, ограничение типов/размера, безопасная отдача (`nosniff` + `sandbox` для `/uploads`) |
| **SEO** | Редиректы (301/302), исполняемые в proxy до рендера; валидация путей/цепочек/циклов; атомарный счётчик hits |
| **Календарь** | Задачи и планирование публикаций |
| **Headless API** | `GET /api/v1/[collection]` по API-ключу (`x-api-key` или `Authorization: Bearer`, ключи формата `vrs_live_…`); READ-ключ видит только `PUBLISHED` |
| **Вебхуки** | `entry.published`, `entry.updated`, `form.submitted` — транзакционный outbox: событие фиксируется вместе с записью, доставка с lease, exponential backoff и at-least-once; SSRF-безопасная, с сохранением статуса последней доставки |
| **Intake заявок** | Публичный `POST /api/public/forms/{idOrSlug}`: серверная валидация по схеме формы, honeypot, лимит 20 обращений в минуту с адреса, потолок тела 64 КБ; неактивная форма отвечает `404` |
| **Планировщик** | `SCHEDULED → PUBLISHED` идемпотентно: `POST /api/cron/publish-due` (Bearer `CRON_SECRET`, fail-closed 503) или опциональный `PUBLISH_DUE_TICK_MS`; outbox добирается тиком каждые 60 с или `POST /api/cron/webhooks` |
| **Доступ** | Роли `ADMIN` / `MANAGER` / `VIEWER`; signup всегда → `VIEWER` (только опубликованное чтение), первый `ADMIN` — `npm run admin:create`; защита «последний админ» и запрет смены собственной роли в транзакции |

## Дизайн-система

Verso выглядит как редакционный стол, а не SaaS-шаблон: бумага, тушь и графит, нумерованные разделы, линейки и списки вместо сетки одинаковых карточек.

| Роль | Гарнитура | Где работает |
|---|---|---|
| Display | **Playfair Display** | бренд, заголовки интерфейса, крупные цифры |
| Body | **Inter** | интерфейс, формы, длинный текст |
| Editorial | **Literata** | текст публичных статей, списки коллекций, превью блоков |
| Meta | **JetBrains Mono** | индексы, статусы, API, горячие клавиши, код |

| Токен | Значение | Назначение |
|---|---|---|
| `paper` | `#ffffff` | основной фон |
| `paper-raised` | `#ffffff` | панели и поднятые поверхности |
| `paper-sunken` | `#f5f5f5` | углублённые блоки и полосы |
| `ink-950` | `#161616` | текст и ночной фон |
| `ink-900` | `#262626` | вторичный текст и границы |
| `accent` | `#262626` | основной монохромный акцент |
| `accent-strong` | `#262626` | основные кнопки |
| `accent-soft` | `#eeeeee` | акцент на тёмном фоне |
| `moss` | `#007575` | структурные рамки |
| `ochre` | `#886400` | вторая краска |

Правила: карточки и контролы — `rounded-sm`; пилюли остаются только у статусов; фокус — контрастное кольцо 2px; светлый текст — `stone-600`, тёмные панели — `stone-300/400`. Градиенты допустимы только функциональные (сетка лендинга и shimmer скелетона), не декоративные. Шрифты подключаются через `next/font` и собираются в self-hosted бандл, без внешнего CDN. Те же шрифты и палитру использует статическая витрина [`docs/index.html`](docs/index.html). Актуальные токены — в `src/app/globals.css`; история решения — в ADR 23 и ADR 26 в [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Безопасность и надёжность (реализовано, не «планируется»)

- **Auth/roles:** роль не принимается от клиента; серверные guard’ы в tRPC (`protected`/`editor`/`admin`); UI не является границей доверия. Публичная регистрация по умолчанию **закрыта**: открывает только явное `ALLOW_SIGNUP=true` (или `1`), иначе `POST /api/auth/sign-up/email` получает 403 до вставки строки. HTTP-регистрация всегда даёт только `VIEWER`; `VIEWER` читает только опубликованное — черновики, история и медиатека доступны редакторам; первый `ADMIN` создаётся серверно командой `npm run admin:create` (или демо-сидом на throwaway-стенде). Последнего администратора нельзя понизить.
- **Вебхуки:** только `http(s)`, запрет private/loopback/link-local/metadata по DNS+IP, переподключение к проверенному IP, ручные редиректы с перепроверкой, таймаут, без чтения тела. Флаг `WEBHOOK_ALLOW_PRIVATE=1` — только тестовый стенд; в прод-конфигурации процесс падает fail-fast.
- **API:** ключи только в заголовках (никакого `?key=`), `lastUsedAt` с троттлингом, token-bucket лимиты (`/api/v1/*` и `/api/upload`, `429` + `Retry-After`); карта ведер ограничена 10k, чтобы флуд уникальных IP не раздувал память; IP клиента за прокси берётся из доверенного конца `X-Forwarded-For` (`TRUSTED_PROXY_HOPS`).
- **Поля коллекций:** схема проверяется при записи (tRPC и Headless API), значения — по типам и обязательности; клиентская форма не является границей доверия, неизвестные ключи сохраняются для эволюции схемы.
- **Ссылки на выводе:** тип поля можно сменить после записи, поэтому `href`/`src` строятся только через барьеры — их четыре: `safeImageUrl` (OG-картинка), `safeInternalPath` (редиректы), `safeExternalHref` (поле `url` на публичной странице) и `asSafeHref` (кнопки блоков). Разрешённые формы заданы явно для каждой поверхности: полю — абсолютный http(s) и свой путь `/…`; кнопке — то же плюс `#якорь`, `mailto:` и `tel:`. `javascript:`, `data:`, `//host`, `/\host` и значения с пробелами, control-символами или обратными косыми ссылкой не становятся: поле печатается текстом, кнопка сохраняет подпись с `href="#"`.
- **Загрузки:** magic bytes, управляемые пути `/uploads/<folder>/<uuid>.<ext>`, реальные размеры; `media.create` не принимает произвольный URL/mime/size.
- **Редиректы:** относительные безопасные пути, запрет open-redirect/циклов/длинных цепочек, исполнение в `src/proxy.ts`.
- **Планировщик:** условный статусный флип в транзакции → параллельный запуск даёт ровно 1 ревизию / 1 вебхук на запись.
- **Outbox вебхуков:** событие пишется в транзакции контента, claim/lease не даёт отправить строку дважды при параллельных тиках и инстансах; backoff хранится в БД и переживает рестарт. Гарантия at-least-once — получатель должен быть идемпотентным.
- **A11y:** проверка axe `0 serious/critical` на ключевых страницах в light/dark, контраст ≥ 4.5:1 для обычного текста, видимое фокус-кольцо, клавиатурные сценарии (в т.ч. DnD). В e2e снимаются скриншоты 12 страниц в 3 вьюпортах и 2 темах; автоматически проверяется горизонтальный overflow, снимки остаются артефактом для ревью, а не «визуальным диффом».
- **Базовые headers:** CSP (`default-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'self'`; `unsafe-inline` для script/style — nonce требует динамического рендера всех страниц), `nosniff`, `Referrer-Policy`, `X-Frame-Options: SAMEORIGIN`, `Permissions-Policy` (+ `sandbox` для uploads), `poweredByHeader: false`; контракт закреплён e2e-тестом.
- **SQLite:** миграции с baseline вместо `db push`, индексы под горячие запросы, `WAL` + `synchronous=NORMAL` + `foreign_keys=ON` + `busy_timeout=5000`; backup/restore и обновление — в [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

Подробности и компромиссы — в [`docs/DECISIONS.md`](docs/DECISIONS.md) (проблема → решение → почему → цена).

## Быстрый старт

Требования: **Node.js 22.12+ или 24 LTS** (проверено на Node 22 и 24).

```bash
cp .env.example .env
npm ci              # или npm install
npm run db:migrate  # применить миграции Prisma
npm run db:seed     # демо-данные и пользователи
npm run dev         # http://localhost:3000
```

Демо-аккаунты (создаются сидом), пароль **`Test12345!`**:

| Email | Роль |
|---|---|
| `admin@verso.dev` | ADMIN |
| `editor@verso.dev` | MANAGER |
| `viewer@verso.dev` | VIEWER |

## Переменные окружения

См. [`.env.example`](.env.example). Ключевые:

| Переменная | Назначение |
|---|---|
| `DATABASE_URL` | SQLite, по умолчанию `file:./prisma/dev.db` |
| `BETTER_AUTH_SECRET` | Секрет auth: в проде обязателен, ≥32 символов, без `change-me`/`test`/`demo` (`openssl rand -base64 32`) |
| `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` | Базовые URL приложения; в production оба обязательны, не-loopback только https, origin без пути/query/credentials (fail-fast) |
| `TRUSTED_ORIGINS` | Доп. origin через запятую (опционально) |
| `TRUSTED_PROXY_HOPS` | Число reverse proxy перед приложением для разбора `X-Forwarded-For` (по умолчанию `1`; `0` — прямое подключение) |
| `REDIRECT_CACHE_TTL_MS` | TTL кэша SEO-редиректов в proxy, мс (по умолчанию `30000`; `0` — выключить; мутации `seo.*` сбрасывают кэш сразу) |
| `ALLOW_SIGNUP=true` | Открывает публичную регистрацию (по умолчанию закрыта: 403 на `sign-up`). Новый пользователь всегда `VIEWER`: читает только опубликованное, без черновиков и медиатеки; bootstrap-админ — `npm run admin:create` |
| `CRON_SECRET` | Bearer-секрет для `POST /api/cron/publish-due`, `/api/cron/webhooks` и `GET /api/metrics` (без него маршруты отдают **503**) |
| `PUBLISH_DUE_TICK_MS` | Интервал самопубликации, мс (опционально; по умолчанию выключен) |
| `WEBHOOK_DRAIN_TICK_MS` | Интервал доставки outbox, мс (по умолчанию `60000`; `0` выключает тик) |
| `WEBHOOK_MAX_ATTEMPTS`, `WEBHOOK_BASE_BACKOFF_MS`, `WEBHOOK_LEASE_MS`, `WEBHOOK_DRAIN_BATCH` | Настройки повторов и пачки outbox (по умолчанию 8 попыток, 60 с, 15 мин, 50) |
| `WEBHOOK_RETENTION_DAYS` | Сколько дней хранить `DELIVERED`/`FAILED` (по умолчанию 30; `0` — бессрочно) |
| `FORM_SUBMISSION_RETENTION_DAYS` | Сколько дней хранить публичные заявки (dataJson/IP/User-Agent); по умолчанию `0` — бессрочно; положительное число включает очистку при тике или `/api/cron/webhooks` (`submissionsPruned`) |
| `AUTH_RATELIMIT=off` | **Только e2e/throwaway-БД:** отключает rate-limit входов (проверку секрета не ослабляет) |
| `VERSO_TEST_HARNESS=1` | **Только e2e/throwaway-БД:** разрешает короткий/демо-секрет и `WEBHOOK_ALLOW_PRIVATE`; в проде небезопасен |
| `WEBHOOK_ALLOW_PRIVATE=1` | **Только e2e** (требует `VERSO_TEST_HARNESS=1`); в прод-конфигурации — fail-fast |
| `SEED_ALLOW=1` | **Только throwaway-инстанс:** разрешает `npm run db:seed` с демо-паролем на production |

## API / интеграции

- **Headless read:** `GET /api/v1/{collection}`  
  Заголовок: `x-api-key: vrs_live_…` (или `Authorization: Bearer ...`). READ-ключ возвращает только опубликованные записи. Лимит запросов применяется; при превышении — `429` + `Retry-After`.
- **Headless create:** `POST /api/v1/{collection}`  
  Нужен ключ со scope `READ_WRITE`; тело `{ title, slug?, excerpt?, fieldsJson? }`. `fieldsJson` проверяется схемой коллекции (обязательные поля, типы, варианты списка); при ошибке — `400 {"error":"Invalid fields","message":"…","details":{"key":"…"}}`. Пустая схема сохраняет произвольный JSON-объект для обратной совместимости.
- **Public intake:** `POST /api/public/forms/{idOrSlug}`
  Единственный маршрут без аутентификации. Тело `{ fields: { ... } }`, только поля из схемы формы: неизвестные ключи отбрасываются до записи. Заполненное honeypot-поле отвечает тем же `200 {"ok":true}`, что и живая заявка, — бот не понимает по коду или телу, что его распознали. `400` — битый JSON, не-object, больше 80 ключей верхнего уровня или ошибка схемы (`details` по полям); `404` — нет такой активной формы (в том же ответе, что и неактивная); `413` — тело больше 64 КБ; `429` + `Retry-After` — больше 20 обращений в минуту с адреса (ведро ключуется адресом, а не написанием пути). `cache-control: no-store`.
  Строка `Form` — данные оператора, а не экран: админка форм в этот релиз
  сознательно не входила. Форму заводят Prisma или SQL — нужны `slug`,
  `fieldsJson` в том же формате, что схема коллекции, и `honeypotField`;
  `isActive` выключает приём, не удаляя заявки.
- **Cron publish:** `POST /api/cron/publish-due`  
  Заголовок: `Authorization: Bearer ${CRON_SECRET}`. Идемпотентно публикует просроченные `SCHEDULED`.
- **Cron webhooks:** `POST /api/cron/webhooks`
  Тот же Bearer-секрет. Добирает созревшие доставки outbox и возвращает `{claimed, delivered, retried, failed, pruned, submissionsPruned}`.
- **Метрики:** `GET /api/metrics`
  Тот же Bearer-секрет (`CRON_SECRET`). Отдаёт Prometheus-текст (`text/plain; version=0.0.4`): `verso_entries{status}`, `verso_webhook_deliveries{status}`, `verso_webhook_overdue_seconds`, `verso_submissions`, `verso_media_assets`, `verso_media_bytes`, `verso_uptime_seconds`. Без `CRON_SECRET` — `503`, с чужим токеном — `401`; `Cache-Control: no-store`.
- **Webhooks:** события `entry.published`, `entry.updated`, `form.submitted`; доставка at-least-once из транзакционного outbox, статусы и ошибки последней попытки сохраняются (без логирования секретов/приватных адресов в пользовательском UI). ADMIN видит последние доставки в настройках: статус, число попыток, HTTP-код и текст ошибки (payload и секреты не отдаются).
  Для `form.submitted` подписанный HMAC конверт содержит `sentAt` (Unix-миллисекунды конкретной попытки); `data.ts` и `submissionId` не меняются. Сначала обновите получателя: он проверяет подписанную `sentAt` при наличии, иначе `data.ts` для старого отправителя.
- **Health:** `GET /api/health` — проба для балансировщика/uptime-монитора. Отвечает `200 {"status":"ok","checks":{"database":"ok"}}`, если SQLite доступна, и `503 {"status":"degraded","checks":{"database":"down"}}` без деталей ошибки. `Cache-Control: no-store`.
- **Логи:** серверные ошибки и предупреждения — структурированный JSON в `stderr` (`time`, `level`, `msg`, поля контекста; стек ошибки только вне production), `info`/`debug` — в `stdout`; формат один для `journald`/Docker/Loki.
- **Sitemap:** `/sitemap.xml` (канонический) и совместимый `/api/sitemap.xml`; `robots.txt` запрещает приватные разделы.

## Скрипты

| Команда | Что делает |
|---|---|
| `npm run dev` | Dev-сервер (с `prisma generate` в pre-hook) |
| `npm run build` | `prisma generate` + production build |
| `npm run start` | Запуск production-сборки |
| `npm run typecheck` | `tsc --noEmit` (с `prisma generate` в pre-hook) |
| `npm test` | Vitest (unit/integration) |
| `npm run test:coverage` | Vitest + coverage (общие пороги 85/80/85/85) |
| `npm run coverage:floors` | Пост-гейт: per-file планки покрытия критичных серверных файлов |
| `npm run test:e2e` | Playwright (e2e, свой `e2e.db`, fresh-build guard) |
| `npm run test:all` | **Полный гейт:** lint + typecheck + coverage + floors + build + e2e (как в CI) |
| `npm run db:migrate` | `prisma migrate deploy` — применить миграции (dev/prod/CI) |
| `npm run db:migrate:dev` | `prisma migrate dev` — создать миграцию локально |
| `npm run db:migrate:check` | Проверка drift: миграции должны совпадать со `schema.prisma` |
| `npm run db:push` | Быстрая синхронизация схемы **только для экспериментов**; не для CI/деплоя |
| `npm run db:seed` | Сид демо-данных (с `prisma generate` в pre-hook; на production требует `SEED_ALLOW=1`) |
| `npm run db:backup` | Онлайн-копия SQLite в `backups/` (или `--out <каталог>`) без остановки приложения |
| `npm run admin:create` | Создать `ADMIN` в обход HTTP-регистрации (`--email`, `--password`, `--name` или `ADMIN_EMAIL`/`ADMIN_PASSWORD`/`ADMIN_NAME`; с `prisma generate` в pre-hook) |
| `npm run db:studio` | Prisma Studio |

## Тестирование и CI

- **Vitest:** 102 файла / 1224 тестов (в т.ч. интеграции на реальном SQLite, миграции/PRAGMA, outbox/ретраи, intake-валидация/honeypot/rate-limit/413/SSRF, выключатель регистрации `ALLOW_SIGNUP` (безопасный дефолт «закрыто», запрет takeover и подключение `admin:create` на реальном HTTP-пути auth), health/rate-limit/client-ip/redirect/scheduler/auth/upload контракты, каталог процедур tRPC (мок режет опечатку в имени процедуры вместо тихого `undefined`), сверка документации с кодом, ратчет анимаций графиков, единый барьер `href` для поля `url` и кнопок блоков, барьер `src` для og-поля и галереи блока, порядок секций журнала решений и подсказки редактора блоков — по тому же барьеру, что и вывод; вход `entry.update`, поле `url` схемы, откат ревизии и metadata публичной страницы судят об адресе тем же барьером, а превью различает пустое поле и отклонённый адрес; причина отказа входа берётся из барьера `errorReason`, а не из дампа zod-ошибок, и подписи полей в этих отказах сверяются с разметкой; внешние скрипты документации обязаны иметь SRI, `crossorigin` и пиннутую версию; каждая ссылка «файл:строка» в комментариях обязана вести на непустую строку кода того же репозитория, где в окне рядом стоит названный константный идентификатор).
- **Планки покрытия по файлам (`npm run coverage:floors`).** Общий порог Vitest считается по всему дереву, поэтому слабый файл прячется за сильными соседями: `src/server/routers/entry.ts` держал 76% веток и оставался «зелёным». Скрипт читает `coverage/coverage-summary.json` и требует отдельной планки для каждого критичного файла (роутеры, webhook-outbox, auth, signup-policy, rate-limit, client-ip, log, metrics, redirect-cache, формы, публичный API v1). Раэтчет: планки поднимаются вместе с покрытием, а пропажа закреплённого файла из сводки — это падение гейта, а не исчезнувшая планка.
- **Playwright:** 45 файлов / 102 теста, включая 3 шага auth setup в одном файле (44 файла сценариев / 99 сценариев): axe-проверки доступности, скриншоты с overflow-контролем, клавиатурный DnD, клавиатурный контракт ⌘K-палитры, отрисовка дашборда без тиков rAF, ссылки и картинки публичной страницы.
- **CI (GitHub Actions):** `npm ci` → `npm run audit` → Playwright Chromium → `npx prisma migrate deploy` → `npm run db:migrate:check` → `npm run test:all` на `ubuntu-latest` (Node 22), плюс отдельный `windows-install` (Node 22/24) для проверки нативной установки без Visual Studio Build Tools; с `concurrency` и минимальными `permissions`. Локально воспроизводится тем же `npm run test:all` (e2e сам поднимает `e2e.db` миграциями).

## Структура (ориентир)

```text
src/
  app/                 # App Router: (auth), (dashboard), api/*, robots, sitemap, boundaries
  components/          # UI, блоки конструктора, dashboard-компоненты
  lib/                 # prisma/prisma-client, auth, roles, webhook, webhook-outbox, redirects, publish-due, upload, rate-limit
  server/              # tRPC routers + context/procedures
  proxy.ts             # auth + SEO redirects (до рендера)
  instrumentation.ts   # тики publishDue и доставки outbox
prisma/                # schema, seed, migrations, config
tests/                 # vitest + e2e (playwright)
docs/DECISIONS.md      # ADR-журнал
docs/DEPLOYMENT.md     # деплой, backup/restore, обновление SQLite
```

## Решения и компромиссы

Архитектурные решения зафиксированы в [`docs/DECISIONS.md`](docs/DECISIONS.md): для каждого пункта — **проблема → решение → почему → цена** (роли/bootstrap, вебхуки/SSRF, транзакционный outbox, редиректы, планировщик, headless-лимиты, загрузки/magic bytes, a11y/контраст, воспроизводимая установка, демо-доступы и инварианты публикации).

## Лицензия

[MIT](LICENSE) © 2026 Verso contributors

**Сделано [ssrjkk](https://github.com/ssrjkk).**
