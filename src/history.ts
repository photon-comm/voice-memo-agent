import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export interface HistoryStore {
  load(spaceId: string): Promise<Turn[]>;
  append(spaceId: string, turns: Turn[]): Promise<void>;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Keeps no history: every message is answered on its own. */
export const noHistory: HistoryStore = {
  load: () => Promise.resolve([]),
  append: () => Promise.resolve(),
};

/**
 * Keeps the last few turns of each conversation in a JSON file per Space,
 * so replies can follow the thread of a conversation across restarts.
 */
export class FileHistoryStore implements HistoryStore {
  readonly #directory: string;
  readonly #maxTurns: number;

  constructor(directory: string, maxExchanges: number) {
    this.#directory = directory;
    this.#maxTurns = maxExchanges * 2;
  }

  #path(spaceId: string): string {
    if (!SAFE_ID.test(spaceId)) {
      throw new Error("Refusing a Space ID that is not a plain identifier");
    }
    return join(this.#directory, `${spaceId}.json`);
  }

  async load(spaceId: string): Promise<Turn[]> {
    let text: string;
    try {
      text = await readFile(this.#path(spaceId), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(text) as { turns?: unknown };
      if (!Array.isArray(parsed.turns)) {
        return [];
      }
      return parsed.turns
        .filter(
          (turn): turn is Turn =>
            !!turn &&
            typeof turn === "object" &&
            (turn.role === "user" || turn.role === "assistant") &&
            typeof turn.content === "string",
        )
        .slice(-this.#maxTurns);
    } catch {
      return [];
    }
  }

  async append(spaceId: string, turns: Turn[]): Promise<void> {
    const path = this.#path(spaceId);
    const all = [...(await this.load(spaceId)), ...turns].slice(-this.#maxTurns);
    await mkdir(this.#directory, { recursive: true });
    const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const handle = await open(temporary, "w", 0o600);
      try {
        await handle.writeFile(JSON.stringify({ turns: all }));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }
}
