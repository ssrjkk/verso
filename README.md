# Verso

> **Languages:** [English](README.md) · [Русский](README.ru.md)

Editorial headless CMS and block page builder for teams that need a complete
workflow: collections, entries, revisions, editorial board, scheduling and headless
delivery. The full Russian documentation is in [README.ru.md](README.ru.md).

**Site:** https://ssrjkk.github.io/verso/  
**Source:** https://github.com/ssrjkk/verso

## Screenshot

![Verso](docs/screenshots/home.jpg)

## Features

- Entry statuses: `DRAFT`, `IN_REVIEW`, `SCHEDULED`, `PUBLISHED`, `ARCHIVED`.
- Per-collection field schemas with dynamic forms and server-side validation.
- Block page builder with keyboard-accessible drag-and-drop.
- Editorial Kanban board, revision snapshots and rollback behind a confirmation.
- Media uploads with magic-byte checks, UUID filenames and sandboxed delivery.
- SEO redirects with path, chain and cycle validation.
- Publication calendar and idempotent scheduled publishing.
- Headless API with scoped API keys and rate limits.
- Headless intake: public form endpoint with server-side schema validation,
  honeypot, per-IP rate limit and a body cap.
- Transactional webhook outbox with retries and SSRF-safe delivery.
- Prometheus metrics at `GET /api/metrics` (cron secret), structured JSON
  server logs, and a TTL cache for SEO redirect lookups.
- ADMIN, MANAGER and VIEWER roles with last-admin protection; VIEWER reads
  published content only (drafts, history and the media library are for editors).

## Quick start

Node.js 22.12+ or 24 LTS is required.

```bash
cp .env.example .env
npm ci
npm run db:migrate
npm run db:seed
npm run dev
```

Set `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` and the application URLs.
Production requires a real auth secret; test-only switches are documented in
`.env.example` and must not be enabled in production.

## Checks

```bash
npm test
npm run lint
npm run typecheck
npm run audit
npm run test:coverage
npm run coverage:floors
npm run build
npm run test:e2e
```

`npm run coverage:floors` reads the summary from the previous command and holds a
separate per-file floor for the server files where a regression is most expensive
(the shared Vitest threshold is tree-wide, so a weak `entry.ts` can hide behind
strong neighbours). The floors are a ratchet: they go up, and a pinned file
disappearing from the summary is a failure.

## API

- `GET /api/v1/{collection}` returns published entries for a read key. The list
  is windowed: `?limit=` (default 50, capped at 100) and `?offset=` page through
  it, and every response carries `meta` with `total`, `limit`, `offset`,
  `returned` and `hasMore`, so a client can tell it did not read the whole
  collection. Entries are heavy (up to 60 blocks plus a 200 KB field payload),
  so an unbounded dump is not offered.
- `POST /api/v1/{collection}` requires a `READ_WRITE` key.
- `POST /api/public/forms/{idOrSlug}` accepts an intake submission from a public
  form: JSON `{ fields: { ... } }`, body capped at 64 KB, 20 requests per minute
  per IP, honeypot field discarded with the same `200` as a real submission.
  Only active forms answer; inactive or unknown ones return `404`, oversized
  bodies `413`, rate-limited clients `429` with `Retry-After`. No credentials.
- A `Form` row is operator data, not a screen: this release ships the intake
  without an admin UI. Create the row with Prisma or SQL — `slug`, `fieldsJson`
  (the same field format as a collection schema) and `honeypotField` are all
  that a submission needs; `isActive` is the on/off switch.
- `POST /api/cron/publish-due` publishes due entries — up to 200 per call, with
  `published`, `remaining` and `ids` in the response, so a monitor can see that
  a backlog is still draining. The next tick takes the rest.
- `POST /api/cron/webhooks` drains pending outbox deliveries and prunes
  terminal ones; with `FORM_SUBMISSION_RETENTION_DAYS` set it also prunes
  public form submissions older than that many days (`submissionsPruned`).
- `GET /api/metrics` returns Prometheus text metrics (entries by status,
  webhook deliveries and overdue age, submissions, media count/bytes, uptime)
  behind the same `Authorization: Bearer ${CRON_SECRET}`; `503` without a
  configured secret, `401` with a wrong one, always `no-store`.
- Webhook events are `entry.published`, `entry.updated` and `form.submitted`;
  each endpoint subscribes to a comma-separated subset.
  For `form.submitted`, the HMAC-signed envelope carries a fresh `sentAt`
  (Unix milliseconds) per delivery attempt; `data.ts` and `submissionId` remain
  unchanged. Update consumers that check freshness to use signed `sentAt`
  when present (legacy senders fall back to `data.ts`) before enabling the new sender.

API keys belong in headers, never query strings. Cron routes require
`Authorization: Bearer ${CRON_SECRET}`.

## Stack

Next.js 16, React 19, TypeScript 6, Tailwind CSS v4, tRPC, Prisma, SQLite, Better Auth,
dnd-kit, Zod, Vitest, Playwright and axe.

## Security

- Server-side authorization guards and scoped API keys.
- Public sign-up is off by default: only `ALLOW_SIGNUP=true` or `1` opens
  `POST /api/auth/sign-up/email`; any other value rejects it with 403 before the
  user row is written. HTTP sign-up always yields `VIEWER`; the first `ADMIN` is
  created server-side with `npm run admin:create` (or the demo seed on a
  throwaway instance).
- DNS and IP checks for webhook destinations, including redirects.
- Controlled upload paths, MIME checks and size limits.
- Output-side URL barriers, four of them: `safeImageUrl` for OG images,
  `safeInternalPath` for redirects, `safeExternalHref` for custom `url` fields on
  public pages and `asSafeHref` for block buttons. Each surface declares the
  forms it allows — fields: absolute http(s) and a same-origin `/path`; block
  buttons: the same plus `#anchor`, `mailto:` and `tel:`. `javascript:`, `data:`,
  `//host`, `/\host` and values carrying spaces, control characters or backslashes
  never become a link: the field prints as text, the button keeps its label with
  `href="#"`.
- Idempotent scheduling and transactional outbox.
- SQLite WAL, foreign keys, migrations and backup/restore tooling.
- Accessibility and security-header checks in E2E.

## Documentation

- [Russian README](README.ru.md)
- [Architecture decisions](docs/DECISIONS.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Security policy](SECURITY.md)

## License

MIT — see [LICENSE](LICENSE).

**Made by [ssrjkk](https://github.com/ssrjkk).**
