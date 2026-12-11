import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileCursorStore } from "../src/cursor.ts";
import { silentLogger } from "../src/log.ts";

const PROJECT = "pho_prj_01aaaaaaaaaaaaaaaaaaaaaaaa";

async function store() {
  const directory = await mkdtemp(join(tmpdir(), "cursor-test-"));
  const path = join(directory, "state", "photon-cursor.json");
  return { directory, path, cursor: new FileCursorStore(path, PROJECT, silentLogger) };
}

describe("FileCursorStore", () => {
  it("starts from 0 when no cursor is saved", async () => {
    const { cursor } = await store();
    expect(await cursor.load()).toBe(0);
    expect(cursor.current()).toBe(0);
  });

  it("saves a cursor that survives a restart", async () => {
    const { path, cursor } = await store();
    await cursor.save(42);
    const restarted = new FileCursorStore(path, PROJECT, silentLogger);
    expect(await restarted.load()).toBe(42);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ projectId: PROJECT, seq: 42 });
  });

  it("never moves backwards", async () => {
    const { path, cursor } = await store();
    await cursor.save(10);
    await cursor.save(7);
    expect(cursor.current()).toBe(10);
    expect(await new FileCursorStore(path, PROJECT, silentLogger).load()).toBe(10);
  });

  it("leaves no temporary files behind", async () => {
    const { path, cursor } = await store();
    await cursor.save(1);
    await cursor.save(2);
    expect(await readdir(join(path, ".."))).toEqual(["photon-cursor.json"]);
  });

  it("ignores a corrupt file or one written for another project", async () => {
    const { path, cursor } = await store();
    await cursor.save(5);
    await writeFile(path, "{not json");
    expect(await cursor.load()).toBe(0);
    await writeFile(path, JSON.stringify({ projectId: "pho_prj_other", seq: 99 }));
    expect(await cursor.load()).toBe(0);
    await writeFile(path, JSON.stringify({ projectId: PROJECT, seq: -3 }));
    expect(await cursor.load()).toBe(0);
  });

  it("rejects cursors that are not non-negative safe integers", async () => {
    const { cursor } = await store();
    await expect(cursor.save(-1)).rejects.toThrow(RangeError);
    await expect(cursor.save(1.5)).rejects.toThrow(RangeError);
  });
});
