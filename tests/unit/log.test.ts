import { afterEach, describe, expect, it, vi } from "vitest";
import {
  logDebug,
  logError,
  logInfo,
  logWarn,
  serializeError,
  type SerializedError,
} from "@/lib/log";

function capture(stream: "stdout" | "stderr") {
  const spy = vi.spyOn(process[stream], "write").mockImplementation(() => true);
  return {
    spy,
    lines: () => spy.mock.calls.map((call) => String(call[0])),
    records: () =>
      spy.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("struct log", () => {
  it("info/debug идут в stdout одной JSON-строкой", () => {
    const out = capture("stdout");
    logInfo("server started", { port: 3000 });
    logDebug("cache hit", { path: "/old" });

    expect(out.spy).toHaveBeenCalledTimes(2);
    for (const line of out.lines()) {
      expect(line.endsWith("\n")).toBe(true);
      expect(line.trim().split("\n")).toHaveLength(1);
    }
    const [info, debug] = out.records();
    expect(info).toMatchObject({ level: "info", msg: "server started", port: 3000 });
    expect(debug).toMatchObject({ level: "debug", msg: "cache hit", path: "/old" });
    expect(Number.isNaN(Date.parse(String(info.time)))).toBe(false);
  });

  it("warn/error идут в stderr", () => {
    const out = capture("stdout");
    const err = capture("stderr");
    logWarn("bad env", { env: "X" });
    logError("request failed", { route: "/api/v1" });

    expect(out.spy).not.toHaveBeenCalled();
    expect(err.records()).toEqual([
      expect.objectContaining({ level: "warn", msg: "bad env", env: "X" }),
      expect.objectContaining({ level: "error", msg: "request failed", route: "/api/v1" }),
    ]);
  });

  it("контекст не может подменить level/time/msg", () => {
    const out = capture("stdout");
    logInfo("real message", { level: "error", msg: "spoofed", time: "not-a-date" });
    const [record] = out.records();
    expect(record.level).toBe("info");
    expect(record.msg).toBe("real message");
    expect(record.time).not.toBe("not-a-date");
  });

  it("несериализуемые поля не роняют обработчик", () => {
    const out = capture("stdout");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => logInfo("cyclic", { cyclic })).not.toThrow();
    const [record] = out.records();
    expect(record).toMatchObject({
      level: "info",
      msg: "cyclic",
      logError: "fields_not_serializable",
    });
  });
});

describe("serializeError", () => {
  it("в production без стека, но с name/message/code", () => {
    const error = Object.assign(new TypeError("boom"), { code: "P2002" });
    const serialized = serializeError(error, false) as SerializedError;
    expect(serialized).toEqual({ name: "TypeError", message: "boom", code: "P2002" });
    expect(serialized.stack).toBeUndefined();
  });

  it("вне production сохраняет стек", () => {
    const error = new Error("boom");
    const serialized = serializeError(error, true) as SerializedError;
    expect(serialized.stack).toContain("boom");
  });

  it("строки и простые значения не теряются", () => {
    expect(serializeError("plain failure", false)).toBe("plain failure");
    expect(serializeError(42, false)).toBe("42");
    expect(serializeError({ reason: "x" }, false)).toBe('{"reason":"x"}');
  });

  it("объект с BigInt/циклом не роняет сериализацию", () => {
    const cyclic: Record<string, unknown> = { n: BigInt(1) };
    cyclic.self = cyclic;
    expect(() => serializeError(cyclic, false)).not.toThrow();
    expect(typeof serializeError(cyclic, false)).toBe("string");
  });
});
