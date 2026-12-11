import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "./log.ts";

export interface CursorStore {
  /** The last fully handled cursor, or 0 when none is saved. */
  current(): number;
  load(): Promise<number>;
  save(seq: number): Promise<void>;
}

/**
 * Keeps the event stream cursor in a JSON file. Each save writes a temporary
 * file, flushes it to disk and renames it over the old one, so a crash leaves
 * either the old cursor or the new one, never a torn file.
 */
export class FileCursorStore implements CursorStore {
  readonly #path: string;
  readonly #projectId: string;
  readonly #log: Logger;
  #seq = 0;

  constructor(path: string, projectId: string, log: Logger) {
    this.#path = path;
    this.#projectId = projectId;
    this.#log = log;
  }

  current(): number {
    return this.#seq;
  }

  async load(): Promise<number> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.#seq = 0;
        return 0;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.#log.warn("cursor file is not valid JSON; starting from new events", { path: this.#path });
      this.#seq = 0;
      return 0;
    }
    const record = parsed as { projectId?: unknown; seq?: unknown };
    if (record.projectId !== this.#projectId) {
      this.#log.warn("cursor file belongs to another project; starting from new events", { path: this.#path });
      this.#seq = 0;
      return 0;
    }
    if (typeof record.seq !== "number" || !Number.isSafeInteger(record.seq) || record.seq < 0) {
      this.#log.warn("cursor file holds no valid cursor; starting from new events", { path: this.#path });
      this.#seq = 0;
      return 0;
    }
    this.#seq = record.seq;
    return record.seq;
  }

  async save(seq: number): Promise<void> {
    if (!Number.isSafeInteger(seq) || seq < 0) {
      throw new RangeError(`A cursor must be a non-negative safe integer, got ${seq}`);
    }
    if (seq <= this.#seq) {
      return;
    }
    await mkdir(dirname(this.#path), { recursive: true });
    const temporary = `${this.#path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const handle = await open(temporary, "w", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify({ projectId: this.#projectId, seq })}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, this.#path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    this.#seq = seq;
  }
}

export class MemoryCursorStore implements CursorStore {
  #seq: number;
  readonly saved: number[] = [];

  constructor(seq = 0) {
    this.#seq = seq;
  }

  current(): number {
    return this.#seq;
  }

  load(): Promise<number> {
    return Promise.resolve(this.#seq);
  }

  save(seq: number): Promise<void> {
    if (seq > this.#seq) {
      this.#seq = seq;
      this.saved.push(seq);
    }
    return Promise.resolve();
  }
}
