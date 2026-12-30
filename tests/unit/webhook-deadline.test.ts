import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import net from "node:net";
import { WEBHOOK_TOTAL_MS_DEFAULT, sendWebhook } from "@/lib/webhook";
import {
  WEBHOOK_DRAIN_BATCH_DEFAULT,
  WEBHOOK_LEASE_MS_DEFAULT,
} from "@/lib/webhook-outbox";

/**
 * У доставки вебхука два разных предела. `timeoutMs` — пауза в молчании: Node
 * сбрасывает её при любом байте, поэтому endpoint, который пишет неполные
 * заголовки раз в 20 мс, никогда не считается неактивным и висит вечность
 * (замерено до фикса: вызов не завершился и через 5 с). Один такой endpoint
 * ставил на паузу весь `drainWebhookDeliveries` — строки идут последовательно, а
 * lease пере-открывал строку второму дрэйну, то есть событие ушло бы дважды.
 * Отсюда второй предел: потолок на весь обмен, `totalMs`.
 */

const servers: Server[] = [];
let savedAllowPrivate: string | undefined;

function listen(server: Server): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("no port");
      resolve(addr.port);
    });
  });
}

/**
 * Счётчики открытий/закрытий принадлежат ЭТОМУ серверу, а не модулю: негативный
 * контроль (nc_v21_deadline.py, M1) показал, что на модульных переменных тест
 * «потолок убивает соединение» оставался зелёным даже с выключенными обеими
 * очистками сокета — сокет предыдущего теста закрывался уже после обнуления
 * счётчиков, и `[1, 1]` засчитывал чужое соединение.
 */
function dripServer(): Promise<{ port: number; sockets: () => [number, number] }> {
  const server = createServer();
  let opened = 0;
  let closed = 0;
  server.on("connection", (socket: net.Socket) => {
    opened += 1;
    socket.on("close", () => {
      closed += 1;
    });
    // Статусная строка без пустой строки в конце: парсер ждёт продолжения, а
    // каждые 20 мс получает байты — сокет никогда не молчит `timeoutMs`.
    const timer = setInterval(() => socket.write("X-Re: drip\r\n"), 20);
    socket.write("HTTP/1.1 200 OK\r\n");
    socket.on("close", () => clearInterval(timer));
  });
  return listen(server).then((port) => ({
    port,
    sockets: (): [number, number] => [opened, closed],
  }));
}

/** Отдаёт `hops` редиректов на относительный адрес, потом 200. */
function redirectChain(hops: number): Promise<{ port: number; hits: () => number }> {
  const server = createServer();
  let count = 0;
  server.on("request", (req, res) => {
    count += 1;
    const n = Number((req.url ?? "").replace(/\D/g, "")) || 0;
    req.resume();
    if (n < hops) {
      res.statusCode = 302;
      res.setHeader("location", `/h${n + 1}`);
      res.end();
      return;
    }
    res.statusCode = 200;
    res.end("ok");
  });
  return listen(server).then((port) => ({ port, hits: () => count }));
}

beforeEach(() => {
  savedAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE;
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
});

afterEach(() => {
  for (const s of servers) {
    s.closeAllConnections?.();
    s.close();
  }
  servers.length = 0;
  if (savedAllowPrivate === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
  else process.env.WEBHOOK_ALLOW_PRIVATE = savedAllowPrivate;
});

describe("sendWebhook: потолок на весь обмен", () => {
  it("сочащийся сервер прерывается по общему лимиту, а не висит", async () => {
    const { port } = await dripServer();
    const started = Date.now();
    await expect(
      sendWebhook(`http://127.0.0.1:${port}/drip`, "{}", {}, { timeoutMs: 5000, totalMs: 400 }),
    ).rejects.toThrow(/не уложился в 400 мс/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("потолок убивает соединение, а не только ожидание", async () => {
    const { port, sockets } = await dripServer();
    await expect(
      sendWebhook(`http://127.0.0.1:${port}/drip`, "{}", {}, { timeoutMs: 5000, totalMs: 300 }),
    ).rejects.toThrow(/не уложился/);
    // Без destroy() сокет жил бы до конца процесса: на каждом зависшем endpoint'е
    // — утечка fd, а дрэйнов много (тик, cron, kick после коммита).
    await expect.poll(sockets, { timeout: 2000 }).toEqual([1, 1]);
  });

  it("просроченный DNS-резолв не отправляет вебхук после таймаута", async () => {
    let hits = 0;
    const server = createServer((req, res) => {
      hits += 1;
      req.resume();
      res.end("ok");
    });
    const port = await listen(server);
    let finishDns!: (target: { address: string; family: 4 }) => void;
    const dnsPending = new Promise<{ address: string; family: 4 }>((resolve) => {
      finishDns = resolve;
    });
    const sending = sendWebhook(`http://127.0.0.1:${port}/late`, "{}", {}, {
      timeoutMs: 5000,
      totalMs: 50,
      resolve: () => dnsPending,
    });
    await expect(sending).rejects.toThrow(/не уложился/);
    finishDns({ address: "127.0.0.1", family: 4 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(hits).toBe(0);
  });

  it("обычный ответ и цепочка редиректов работают под дефолтным потолком", async () => {
    const ok = createServer((req, res) => {
      req.resume();
      res.statusCode = 200;
      res.end("ok");
    });
    const okPort = await listen(ok);
    await expect(sendWebhook(`http://127.0.0.1:${okPort}/`, "{}", {})).resolves.toBe(200);

    const hops = 3;
    const chain = await redirectChain(hops);
    await expect(
      sendWebhook(`http://127.0.0.1:${chain.port}/h0`, "{}", {}, { totalMs: WEBHOOK_TOTAL_MS_DEFAULT }),
    ).resolves.toBe(200);
    // Максимальная цепочка (MAX_REDIRECTS = 3) обязана проходить целиком: потолок
    // времени считается на весь обмен, а не на хоп.
    expect(chain.hits()).toBe(hops + 1);
  });
});

describe("ёмкость дрэйна согласована с lease", () => {
  it("lease переживает худший дрэйн: batch × total ≤ lease", () => {
    const worstDrainMs = WEBHOOK_DRAIN_BATCH_DEFAULT * WEBHOOK_TOTAL_MS_DEFAULT;
    expect(WEBHOOK_LEASE_MS_DEFAULT).toBeGreaterThanOrEqual(worstDrainMs);
    // Анти-вакуум: иначе «0 ≤ 0» прошло бы и при обнулении констант.
    expect(worstDrainMs).toBeGreaterThan(0);
    expect(WEBHOOK_DRAIN_BATCH_DEFAULT).toBeGreaterThanOrEqual(10);
  });
});
