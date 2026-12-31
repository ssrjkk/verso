import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  deliverWebhook,
  isPrivateIp,
  resolveTarget,
  sendWebhook,
  testWebhook,
  validateWebhookUrl,
} from "@/lib/webhook";

let servers: Server[] = [];

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  return { server, port: addr.port };
}

function closeAll() {
  for (const s of servers) {
    s.closeAllConnections?.();
    s.close();
  }
  servers = [];
}

const saved = process.env.WEBHOOK_ALLOW_PRIVATE;

beforeEach(() => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
});

afterEach(() => {
  closeAll();
  if (saved === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
  else process.env.WEBHOOK_ALLOW_PRIVATE = saved;
});

describe("validateWebhookUrl", () => {
  it("принимает http(s)", () => {
    expect(validateWebhookUrl("https://example.com/hook").ok).toBe(true);
    expect(validateWebhookUrl("http://example.com:8080/hook").ok).toBe(true);
  });

  it.each([
    "ftp://example.com/hook",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:pass@example.com/hook",
    `https://example.com/${"a".repeat(2048)}`,
  ])("отклоняет %s", (url) => {
    expect(validateWebhookUrl(url).ok).toBe(false);
  });
});

describe("isPrivateIp", () => {
  it.each([
    "127.0.0.1",
    "127.1.2.3",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "0.0.0.0",
    "100.64.0.1",
    "::1",
    "::",
    "fc00::1",
    "fd12::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:7f00:1",
    "0:0:0:0:0:0:0:1",
    "ff02::1",
    "fec0::1",
  ])("считает приватным %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888", "::ffff:808:808"])("считает публичным %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});

describe("SSRF-защита резолва", () => {
  it.each([
    "127.0.0.1",
    "169.254.169.254",
    "::1",
    "10.0.0.1",
    "0.0.0.0",
    "2130706433",
  ])("блокирует %s", async (host) => {
    await expect(resolveTarget(host)).rejects.toThrow(/приватн|Заблокирован/);
  });

  it("блокирует hostname, резолвящийся в приватный IP (localhost)", async () => {
    await expect(resolveTarget("localhost")).rejects.toThrow(/приватн|Заблокирован/);
  });

  it("при WEBHOOK_ALLOW_PRIVATE=1 пропускает приватный адрес (только харнесс)", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    const target = await resolveTarget("127.0.0.1");
    expect(target.address).toBe("127.0.0.1");
  });

  // `new URL("http://[::1]:8080/x").hostname` отдаёт адрес ВМЕСТЕ со скобками, а
  // `net.isIP("[::1]")` — 0. Без нормализации IPv6-эндпоинт уходил в DNS-резолв
  // и падал с ENOTFOUND: эндпоинты на IPv6 были нерабочими, а приватный v6
  // адрес блокировался сообщением про DNS, а не про policy.
  it("IPv6-литерал из URL (в скобках) резолвится в family 6", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    const target = await resolveTarget("[::1]");
    expect(target).toEqual({ address: "::1", family: 6 });
    const global = await resolveTarget("[2001:4860:4860::8888]");
    expect(global).toEqual({ address: "2001:4860:4860::8888", family: 6 });
  });

  it("IPv6-литерал в скобках блокируется как приватный, а не через DNS", async () => {
    await expect(resolveTarget("[::1]")).rejects.toThrow(/Заблокирован приватный адрес/);
    await expect(resolveTarget("[::ffff:127.0.0.1]")).rejects.toThrow(/Заблокирован приватный адрес/);
    const canonical = new URL("http://[::ffff:127.0.0.1]/").hostname;
    await expect(resolveTarget(canonical)).rejects.toThrow(/Заблокирован приватный адрес/);
  });

  it("числовой IPv4 нормализуется и публичный адрес пропускается", async () => {
    // 134744072 === 8.8.8.8: числовая форма не должна обходить проверку,
    // но и не должна блокироваться только за нестандартную запись.
    await expect(resolveTarget("134744072")).resolves.toEqual({
      address: "8.8.8.8",
      family: 4,
    });
  });

  it("hostname резолвится в запись из DNS-ответа", async () => {
    // localhost резолвится локально, без сети; разрешаем приватные адреса,
    // чтобы проверить именно выбор записи из ответа.
    const target = await resolveTarget("localhost", true);
    expect(isPrivateIp(target.address)).toBe(true);
    expect([4, 6]).toContain(target.family);
  });
});

describe("доставка", () => {
  it("без флага не соединяется с 127.0.0.1", async () => {
    const { port } = await listen((_req, res) => res.end("ok"));
    await expect(sendWebhook(`http://127.0.0.1:${port}/hook`, "{}", {}, { timeoutMs: 500 })).rejects.toThrow(
      /приватн|Заблокирован/,
    );
  });

  it("с флагом доставляет на локальный echo и не читает тело", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    let hit = 0;
    const { port } = await listen((req, res) => {
      hit += 1;
      req.resume();
      res.statusCode = 200;
      res.write("partial");
      // Намеренно не завершаем тело: доставка должна закрыться по заголовкам.
    });
    const status = await sendWebhook(`http://127.0.0.1:${port}/hook`, "{}", {}, { timeoutMs: 1000 });
    expect(status).toBe(200);
    expect(hit).toBe(1);
  });

  it("блокирует редирект на metadata-адрес (повторная проверка hop)", async () => {
    let hits = 0;
    const { port } = await listen((_req, res) => {
      hits += 1;
      res.statusCode = 302;
      res.setHeader("location", "http://169.254.169.254/latest/meta-data/");
      res.end();
    });
    // Резолвер подменяет только public.test → 127.0.0.1 (имитация DNS-rebinding);
    // остальные хосты идут через настоящую проверку.
    const resolve = async (host: string) => {
      if (host === "public.test") return { address: "127.0.0.1", family: 4 as const };
      return resolveTarget(host);
    };
    await expect(
      sendWebhook(`http://public.test:${port}/redirect`, "{}", {}, { timeoutMs: 1000, resolve }),
    ).rejects.toThrow(/приватн|Заблокирован/);
    expect(hits).toBe(1);
  });

  it("зависший сервер упирается в таймаут, а не в вечность", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    const { port } = await listen(() => {
      /* никогда не отвечаем */
    });
    const started = Date.now();
    await expect(
      sendWebhook(`http://127.0.0.1:${port}/hang`, "{}", {}, { timeoutMs: 150 }),
    ).rejects.toThrow(/Таймаут/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("делает до 3 попыток с backoff и фиксирует успех", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    let hits = 0;
    const { port } = await listen((req, res) => {
      hits += 1;
      req.resume();
      res.statusCode = hits < 3 ? 500 : 200;
      res.end("x");
    });
    const result = await deliverWebhook(
      { url: `http://127.0.0.1:${port}/retry`, secret: "s" },
      "entry.published",
      { id: 1 },
      { attempts: 3, timeoutMs: 500, backoffMs: 10 },
    );
    expect(result).toEqual({ ok: true, status: 200 });
    expect(hits).toBe(3);
  });

  it("form.submitted подписывает свежую метку каждой попытки, не меняя заявку", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    const data = { submissionId: "sub-old", ts: Date.now() - 3_600_000, fields: {} };
    let now = Date.now();
    const firstSentAt = now;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const hits: Array<{ body: string; sign: string }> = [];
    try {
      const { port } = await listen((req, res) => {
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (chunk: string) => { body += chunk; });
        req.on("end", () => {
          hits.push({ body, sign: String(req.headers["x-verso-sign"]) });
          now += 360_000;
          res.statusCode = hits.length === 1 ? 503 : 200;
          res.end("ok");
        });
      });
      const result = await deliverWebhook(
        { url: `http://127.0.0.1:${port}/retry`, secret: "s" },
        "form.submitted",
        data,
        { attempts: 2, backoffMs: 1 },
      );
      expect(result.ok).toBe(true);
      expect(hits).toHaveLength(2);
      expect(hits.map((hit) => JSON.parse(hit.body))).toEqual([
        { event: "form.submitted", data, sentAt: firstSentAt },
        { event: "form.submitted", data, sentAt: firstSentAt + 360_000 },
      ]);
      for (const hit of hits) {
        expect(hit.sign).toBe(`sha256=${createHmac("sha256", "s").update(hit.body).digest("hex")}`);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("testWebhook не падает, если lastStatus не записался", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    const { port } = await listen((req, res) => {
      req.resume();
      res.statusCode = 204;
      res.end();
    });
    const update = vi.fn(async () => {
      throw new Error("db down");
    });

    const result = await testWebhook(
      { webhookEndpoint: { update } } as never,
      { id: "w1", url: `http://127.0.0.1:${port}/hook`, secret: "s", name: "hook" },
    );

    expect(update).toHaveBeenCalledWith({
      where: { id: "w1" },
      data: { lastStatus: "204", lastDeliveryAt: expect.any(Date) },
    });
    expect(result).toEqual({ ok: true, status: 204 });
  });
});

describe("production guard", () => {
  it("WEBHOOK_ALLOW_PRIVATE=1 валит импорт в production, кроме харнесса и сборки", async () => {
    const env = process.env as Record<string, string | undefined>;
    const savedEnv = {
      nodeEnv: env.NODE_ENV,
      allowPrivate: env.WEBHOOK_ALLOW_PRIVATE,
      harness: env.VERSO_TEST_HARNESS,
      phase: env.NEXT_PHASE,
    };
    try {
      env.NODE_ENV = "production";
      env.WEBHOOK_ALLOW_PRIVATE = "1";
      delete env.VERSO_TEST_HARNESS;
      delete env.NEXT_PHASE;

      vi.resetModules();
      await expect(import("@/lib/webhook")).rejects.toThrow(/WEBHOOK_ALLOW_PRIVATE/);

      env.VERSO_TEST_HARNESS = "1";
      vi.resetModules();
      await expect(import("@/lib/webhook")).resolves.toBeTruthy();

      delete env.VERSO_TEST_HARNESS;
      env.NEXT_PHASE = "phase-production-build";
      vi.resetModules();
      await expect(import("@/lib/webhook")).resolves.toBeTruthy();
    } finally {
      if (savedEnv.nodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = savedEnv.nodeEnv;
      if (savedEnv.allowPrivate === undefined) delete env.WEBHOOK_ALLOW_PRIVATE;
      else env.WEBHOOK_ALLOW_PRIVATE = savedEnv.allowPrivate;
      if (savedEnv.harness === undefined) delete env.VERSO_TEST_HARNESS;
      else env.VERSO_TEST_HARNESS = savedEnv.harness;
      if (savedEnv.phase === undefined) delete env.NEXT_PHASE;
      else env.NEXT_PHASE = savedEnv.phase;
      vi.resetModules();
    }
  });
});
