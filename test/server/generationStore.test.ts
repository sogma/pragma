import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { localDay } from "../../src/protocol/localDay.ts";
import { createFileGenerationStore, type GenerationLine } from "../../src/server/generationStore.ts";
import { tempDir } from "../support/isolation.ts";

// A space's generation log: one file of lines per local day, in the space's
// own host folder.

let root: string;
const dirOf = (spaceId: string) => path.join(root, spaceId, "generations");

beforeEach(() => {
  root = tempDir("pragma-generations-");
});

const DAY = 24 * 60 * 60 * 1000;
const noon = new Date(2026, 11, 10, 12).getTime();

const line = (id: string, at: number, fields: Record<string, unknown> = {}): GenerationLine => ({
  id,
  spaceId: "spc_1",
  at,
  kind: "call",
  ...fields,
});

describe("createFileGenerationStore", () => {
  it("keeps each day's lines in a file of its own, read back oldest first", async () => {
    const store = createFileGenerationStore(dirOf);
    await store.append(line("b", noon));
    await store.append(line("a", noon - DAY, { model: "m" }));
    await store.append(line("c", noon + 60_000));
    expect(readdirSync(dirOf("spc_1")).sort()).toEqual([
      `${localDay(new Date(noon - DAY))}.jsonl`,
      `${localDay(new Date(noon))}.jsonl`,
    ]);
    const read = await createFileGenerationStore(dirOf).read("spc_1", 0);
    expect(read.map((each) => each.id)).toEqual(["a", "b", "c"]);
    expect(read[0]).toEqual(line("a", noon - DAY, { model: "m" }));
  });

  it("reads only the lines from `since` on, and each space its own", async () => {
    const store = createFileGenerationStore(dirOf);
    await store.append(line("old", noon - 2 * DAY));
    await store.append(line("new", noon));
    await store.append({ ...line("other", noon), spaceId: "spc_2" });
    expect((await store.read("spc_1", noon - DAY)).map((each) => each.id)).toEqual(["new"]);
    expect((await store.read("spc_2", 0)).map((each) => each.id)).toEqual(["other"]);
  });

  it("skips a line cut short, and starts the next on a line of its own", async () => {
    const store = createFileGenerationStore(dirOf);
    await store.append(line("a", noon));
    appendFileSync(path.join(dirOf("spc_1"), `${localDay(new Date(noon))}.jsonl`), '{"id":"torn","spa');
    await store.append(line("b", noon + 1));
    expect((await store.read("spc_1", 0)).map((each) => each.id)).toEqual(["a", "b"]);
  });

  it("puts a changed line in place and keeps every other byte, a torn line's included", async () => {
    const store = createFileGenerationStore(dirOf);
    const file = path.join(dirOf("spc_1"), `${localDay(new Date(noon))}.jsonl`);
    await store.append(line("a", noon, { model: "old" }));
    appendFileSync(file, '{"id":"torn","spa\n{ "id": "b",  "spaceId": "spc_1", "at": 1, "kind": "call" }\n');
    const before = readFileSync(file, "utf8");
    await store.rewrite("spc_1", (each) => each);
    expect(readFileSync(file, "utf8")).toBe(before);
    await store.rewrite("spc_1", (each) => (each.model === "old" ? { ...each, model: "new" } : each));
    expect(readFileSync(file, "utf8")).toBe(before.replace('"old"', '"new"'));
  });

  it("makes nothing for a space with no log when lines are rewritten", async () => {
    await createFileGenerationStore(dirOf).rewrite("spc_1", (each) => each);
    expect(readdirSync(root)).toEqual([]);
  });

  it("lets every day before the cutoff's go", async () => {
    const store = createFileGenerationStore(dirOf);
    for (const days of [9, 8, 7, 1, 0]) await store.append(line(`d${days}`, noon - days * DAY));
    await store.prune("spc_1", noon - 7 * DAY);
    expect((await store.read("spc_1", 0)).map((each) => each.id)).toEqual(["d7", "d1", "d0"]);
  });

  it("clears every day of one space, and none of another's", async () => {
    const store = createFileGenerationStore(dirOf);
    await store.append(line("a", noon - DAY));
    await store.append(line("b", noon));
    await store.append({ ...line("other", noon), spaceId: "spc_2" });
    await store.clear("spc_1");
    expect(await store.read("spc_1", 0)).toEqual([]);
    expect((await store.read("spc_2", 0)).map((each) => each.id)).toEqual(["other"]);
    await store.append(line("c", noon));
    expect((await store.read("spc_1", 0)).map((each) => each.id)).toEqual(["c"]);
  });

  it.skipIf(process.platform === "win32")("keeps the log readable by its owner alone", async () => {
    const store = createFileGenerationStore(dirOf);
    await store.append(line("a", noon));
    expect(statSync(dirOf("spc_1")).mode & 0o777).toBe(0o700);
    const [file] = readdirSync(dirOf("spc_1"));
    const mode = () => statSync(path.join(dirOf("spc_1"), file)).mode & 0o777;
    expect(mode()).toBe(0o600);
    await store.rewrite("spc_1", (each) => ({ ...each, model: "m" }));
    expect(mode()).toBe(0o600);
  });
});
