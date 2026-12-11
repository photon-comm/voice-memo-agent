import { describe, expect, it } from "vitest";
import { createLogger, type LogLevel } from "../src/log.ts";

function capture(json: boolean) {
  const lines: { line: string; level: LogLevel }[] = [];
  const log = createLogger({ level: "debug", json, write: (line, level) => lines.push({ line, level }) });
  return { log, lines };
}

describe("createLogger", () => {
  it("writes one JSON object per entry with its fields", () => {
    const { log, lines } = capture(true);
    log.info("answered", { messageId: "pho_msg_1", as: "voice" });
    expect(JSON.parse(lines[0]?.line ?? "")).toMatchObject({
      level: "info",
      message: "answered",
      messageId: "pho_msg_1",
      as: "voice",
    });
  });

  it("keeps the entry's own message, level and time when a field has the same name", () => {
    const { log, lines } = capture(true);
    log.warn("event stream error", { message: "server shutting down", level: "x", time: "y" });
    const entry = JSON.parse(lines[0]?.line ?? "");
    expect(entry.message).toBe("event stream error");
    expect(entry.level).toBe("warn");
    expect(entry.time).not.toBe("y");
    expect(Object.keys(entry).slice(0, 3)).toEqual(["time", "level", "message"]);
  });

  it("skips entries below the level", () => {
    const lines: string[] = [];
    const log = createLogger({ level: "warn", json: true, write: (line) => lines.push(line) });
    log.info("hidden");
    log.error("shown");
    expect(lines).toHaveLength(1);
  });

  it("writes readable text when not JSON", () => {
    const { log, lines } = capture(false);
    log.info("answered", { messageId: "pho_msg_1" });
    expect(lines[0]?.line).toMatch(/ INFO {2}answered messageId=pho_msg_1$/);
  });
});
