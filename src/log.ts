export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function isLogLevel(value: string): value is LogLevel {
  return value in LEVELS;
}

function describeError(error: unknown): unknown {
  if (error instanceof Error) {
    const status = (error as { status?: unknown }).status;
    const requestId = (error as { requestId?: unknown }).requestId;
    return {
      name: error.name,
      message: error.message,
      ...(typeof status === "number" ? { status } : {}),
      ...(typeof requestId === "string" ? { requestId } : {}),
    };
  }
  return String(error);
}

function normalizeFields(fields: LogFields | undefined): LogFields {
  if (!fields) {
    return {};
  }
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      out[key] = value instanceof Error ? describeError(value) : value;
    }
  }
  return out;
}

export interface LoggerOptions {
  level?: LogLevel;
  json?: boolean;
  write?: (line: string, level: LogLevel) => void;
}

/**
 * Writes one line per entry: JSON for log collectors such as Railway, or
 * readable text on a terminal.
 */
export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = LEVELS[options.level ?? "info"];
  const json = options.json ?? !process.stdout.isTTY;
  const write =
    options.write ??
    ((line: string, level: LogLevel) => {
      (level === "error" || level === "warn" ? process.stderr : process.stdout).write(`${line}\n`);
    });

  const emit = (level: LogLevel, message: string, fields?: LogFields) => {
    if (LEVELS[level] < threshold) {
      return;
    }
    const extra = normalizeFields(fields);
    if (json) {
      const entry = { time: new Date().toISOString(), level, message };
      write(JSON.stringify({ ...entry, ...extra, ...entry }), level);
      return;
    }
    const tail = Object.entries(extra)
      .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join(" ");
    write(`${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}${tail ? ` ${tail}` : ""}`, level);
  };

  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
  };
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
