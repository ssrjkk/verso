import { createHmac } from "node:crypto";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { PrismaClient } from "@prisma/client";

const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_ATTEMPTS = 3;
const DEFAULT_BACKOFF_MS = 200;

/**
 * `DEFAULT_TIMEOUT_MS` — пауза в молчании: Node сбрасывает её при любом байте от
 * сервера. Endpoint, который пишет неполные заголовки раз в 20 мс, остаётся
 * «активным» вечно, и молчание никогда не наступает (замерено
 * tests/unit/webhook-deadline.test.ts: до общего потолка вызов висел). Поэтому у
 * всего обмена есть независимый потолок `WEBHOOK_TOTAL_MS_DEFAULT` — редиректы,
 * DNS и тело соединения вместе.
 */
export const WEBHOOK_TOTAL_MS_DEFAULT = 15_000;

// Флаг разрешён ТОЛЬКО явному тестовому харнессу (VERSO_TEST_HARNESS=1).
// В проде с ним процесс обязан упасть, а не молча ходить по внутренней сети.
if (
  process.env.NODE_ENV === "production" &&
  process.env.WEBHOOK_ALLOW_PRIVATE === "1" &&
  process.env.VERSO_TEST_HARNESS !== "1" &&
  !process.env.NEXT_PHASE?.includes("build")
) {
  throw new Error("WEBHOOK_ALLOW_PRIVATE must never be enabled in production");
}

function allowPrivate() {
  return process.env.WEBHOOK_ALLOW_PRIVATE === "1";
}

/**
 * Compare network prefixes, not textual IP spellings. In particular WHATWG URL
 * canonicalizes IPv4-mapped IPv6 literals to hexadecimal; BlockList checks the
 * underlying IPv4 ranges against both their mapped and ordinary forms.
 */
const blockedWebhookAddresses = new net.BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["192.0.0.0", 24],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3], // multicast and reserved
] as const) {
  blockedWebhookAddresses.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96], // unspecified, loopback, deprecated IPv4-compatible addresses
  ["fc00::", 7], // unique-local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // deprecated site-local
  ["ff00::", 8], // multicast
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48], // local-use NAT64
] as const) {
  blockedWebhookAddresses.addSubnet(network, prefix, "ipv6");
}

/** Приватные, loopback, link-local, multicast и зарезервированные диапазоны. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return blockedWebhookAddresses.check(ip, "ipv4");
  if (net.isIPv6(ip)) return blockedWebhookAddresses.check(ip, "ipv6");
  return true;
}

/** Десятичный/шестнадцатеричный IPv4 (2130706433 → 127.0.0.1). */
function numericIpv4(host: string): string | null {
  let value: number | null = null;
  if (/^\d+$/.test(host)) value = Number(host);
  else if (/^0x[0-9a-f]+$/i.test(host)) value = Number.parseInt(host.slice(2), 16);
  if (value === null || !Number.isFinite(value) || value < 0 || value > 0xffffffff) return null;
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

/**
 * Синтаксическая проверка URL вебхука.
 * DNS/private-проверка — в момент доставки (иначе DNS-rebinding обходит её).
 */
export function validateWebhookUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  if (raw.length > MAX_URL_LENGTH) return { ok: false, reason: `URL длиннее ${MAX_URL_LENGTH} символов` };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "Некорректный URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Разрешены только http(s)" };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "URL не должен содержать user:pass@" };
  }
  if (!url.hostname) return { ok: false, reason: "URL без hostname" };
  return { ok: true, url };
}

type ResolvedTarget = { address: string; family: 4 | 6 };

/**
 * `new URL("http://[::1]:8080/x").hostname` — это `[::1]` со скобками, а
 * `net.isIP("[::1]")` возвращает 0. Без нормализации IPv6-эндпоинт уходил в
 * DNS-резолв и падал с ENOTFOUND, а приватный v6-адрес блокировался
 * сообщение про DNS вместо policy-сообщения.
 */
export function normalizeIpLiteral(hostname: string): string {
  const trimmed = hostname.trim();
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
}

/** Резолв + выбор только публичного адреса. */
export async function resolveTarget(rawHostname: string, allowPrivateAddresses = allowPrivate()): Promise<ResolvedTarget> {
  const hostname = normalizeIpLiteral(rawHostname);
  const numeric = numericIpv4(hostname);
  if (numeric) {
    if (!allowPrivateAddresses && isPrivateIp(numeric)) {
      throw new Error(`Заблокирован приватный адрес: ${hostname}`);
    }
    return { address: numeric, family: 4 };
  }
  if (net.isIP(hostname)) {
    if (!allowPrivateAddresses && isPrivateIp(hostname)) {
      throw new Error(`Заблокирован приватный адрес: ${hostname}`);
    }
    return { address: hostname, family: net.isIPv6(hostname) ? 6 : 4 };
  }
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  const usable = records.filter((r) => allowPrivateAddresses || !isPrivateIp(r.address));
  if (usable.length === 0) {
    throw new Error(`Заблокирован приватный адрес: ${hostname}`);
  }
  const pick = usable[0];
  return { address: pick.address, family: pick.family === 6 ? 6 : 4 };
}

type Headers = Record<string, string>;

/**
 * Одна доставка с ручными редиректами (≤3): каждый hop проходит заново
 * синтаксическую проверку и DNS-резолв. Соединение идёт на проверенный IP,
 * hostname остаётся в Host/SNI — DNS-rebinding не успевает подменить адрес.
 */
export async function sendWebhook(
  rawUrl: string,
  body: string,
  headers: Headers,
  opts: {
    timeoutMs?: number;
    totalMs?: number;
    resolve?: (hostname: string) => Promise<ResolvedTarget>;
  } = {},
): Promise<number> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const totalMs = Math.max(1, opts.totalMs ?? WEBHOOK_TOTAL_MS_DEFAULT);
  const resolve = opts.resolve ?? resolveTarget;
  const start = validateWebhookUrl(rawUrl);
  if (!start.ok) throw new Error(start.reason);

  // Активный запрос хранится в объекте-держателе, чтобы потолок времени успевал
  // его убить: иначе отказ Promise.race оставил бы соединение открытым до конца
  // жизни процесса (утечка fd на каждом зависшем endpoint'е). Держатель, а не
  // переменная, — потому что присваивание идёт из вложенного колбэка.
  const active: { req: http.ClientRequest | null } = { req: null };
  let deadlineError: Error | undefined;

  const walk = async (): Promise<number> => {
    let pageUrl = start.url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (deadlineError) throw deadlineError;
      const target = await resolve(pageUrl.hostname);
      // DNS resolution is not cancellable here. Once the overall timer has
      // expired, a late answer must never start a new webhook request.
      if (deadlineError) throw deadlineError;
      const response = await new Promise<{ status: number; location?: string }>(
        (resolveResponse, rejectResponse) => {
          const onResponse = (res: http.IncomingMessage) => {
            const status = res.statusCode ?? 0;
            const location =
              typeof res.headers.location === "string" ? res.headers.location : undefined;
            // Тело не читаем и не буферизуем.
            res.destroy();
            resolveResponse({ status, location });
          };
          const options = {
            method: "POST",
            headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
            timeout: timeoutMs,
            // The global agent may use an environment proxy or pool a socket;
            // make this one request connect directly to the checked address.
            agent: false as const,
            autoSelectFamily: false,
            lookup: (
              _hostname: string,
              _opts: dns.LookupOptions,
              cb: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
            ) => cb(null, target.address, target.family),
          };
          // SNI только для имён: IP-литерал (особенно в скобках) в servername
          // ломает handshake — сертификат на IP проверяется по SAN, не по SNI.
          const sni = net.isIP(normalizeIpLiteral(pageUrl.hostname)) ? undefined : pageUrl.hostname;
          const req =
            pageUrl.protocol === "https:"
              ? https.request(pageUrl, { ...options, servername: sni }, onResponse)
              : http.request(pageUrl, options, onResponse);
          active.req = req;
          req.on("timeout", () => req.destroy(new Error(`Таймаут вебхука (${timeoutMs} мс)`)));
          req.on("error", rejectResponse);
          req.on("close", () => {
            if (active.req === req) active.req = null;
          });
          req.end(body);
        },
      );
      if (response.status >= 300 && response.status < 400 && response.location) {
        if (hop === MAX_REDIRECTS) throw new Error("Слишком много редиректов");
        const next = validateWebhookUrl(new URL(response.location, pageUrl).toString());
        if (!next.ok) throw new Error(`Недопустимый редирект: ${next.reason}`);
        pageUrl = next.url;
        continue;
      }
      return response.status;
    }
    throw new Error("Слишком много редиректов");
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      walk(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          deadlineError = new Error(`Вебхук не уложился в ${totalMs} мс`);
          // Убиваем сокет с ошибкой: иначе запрос доживает до конца жизни
          // процесса, а отказ Promise.race остаётся ничем не подтверждённым.
          const req = active.req;
          active.req = null;
          req?.destroy(deadlineError);
          reject(deadlineError);
        }, totalMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // Если обмен завершился сам, соединение всё равно не оставляем висеть.
    const req = active.req;
    active.req = null;
    req?.destroy();
  }
}

export type DeliveryResult = { ok: boolean; status: number; error?: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Доставка с повторами и backoff. Тело ответа не читается. */
export async function deliverWebhook(
  endpoint: { url: string; secret: string },
  event: string,
  payload: unknown,
  opts?: { attempts?: number; timeoutMs?: number; backoffMs?: number },
): Promise<DeliveryResult> {
  const attempts = opts?.attempts ?? DEFAULT_ATTEMPTS;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const backoffMs = opts?.backoffMs ?? DEFAULT_BACKOFF_MS;

  let status = 0;
  let error: string | undefined;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      // data.ts (creation time) and submissionId stay unchanged across outbox
      // retries. A signed, fresh sentAt lets receivers enforce their replay
      // window even after the retry backoff has exceeded five minutes.
      const body = JSON.stringify({
        event,
        data: payload,
        ...(event === "form.submitted" ? { sentAt: Date.now() } : {}),
      });
      const headers: Headers = {
        "content-type": "application/json",
        "x-verso-event": event,
        "x-verso-sign": `sha256=${createHmac("sha256", endpoint.secret).update(body).digest("hex")}`,
      };
      status = await sendWebhook(endpoint.url, body, headers, { timeoutMs });
      error = undefined;
      if (status >= 200 && status < 300) break;
      error = `HTTP ${status}`;
    } catch (e) {
      status = 0;
      error = e instanceof Error ? e.message : "delivery failed";
    }
    if (attempt < attempts) await sleep(backoffMs * attempt);
  }
  return { ok: status >= 200 && status < 300, status, ...(error ? { error } : {}) };
}

/** Кнопка «Тест»: та же защита, что и у обычной доставки. */
export async function testWebhook(
  prisma: PrismaClient,
  endpoint: { id: string; url: string; secret: string; name: string },
): Promise<DeliveryResult> {
  const payload = { event: "ping", at: new Date().toISOString(), endpoint: endpoint.name };
  const result = await deliverWebhook(endpoint, "ping", payload, { attempts: 1 });
  await prisma.webhookEndpoint
    .update({
      where: { id: endpoint.id },
      data: { lastStatus: String(result.status), lastDeliveryAt: new Date() },
    })
    .catch(() => undefined);
  return result;
}
