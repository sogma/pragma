import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { writeFileAtomic, writeFileAtomicSync } from "../../src/server/spaceFiles.ts";
import { tempDir } from "../support/isolation.ts";

let dir: string;

beforeEach(() => {
  dir = tempDir("pragma-atomic-");
});

describe("writeFileAtomic", () => {
  it("writes a new file and replaces an existing one", async () => {
    const target = path.join(dir, "note.md");

    await writeFileAtomic(target, "first");
    expect(readFileSync(target, "utf8")).toBe("first");

    await writeFileAtomic(target, "second");
    expect(readFileSync(target, "utf8")).toBe("second");
  });

  it("leaves no temp file behind", async () => {
    await writeFileAtomic(path.join(dir, "note.md"), "content");

    expect(readdirSync(dir)).toEqual(["note.md"]);
  });

  it("keeps overlapping writes to the same path in separate temp files within one clock tick", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => now.mockRestore());
    const target = path.join(dir, "note.md");
    async function* chunks() {
      yield Buffer.from("one");
      writeFileAtomicSync(target, "another write");
      expect(readFileSync(target, "utf8")).toBe("another write");
      yield Buffer.from(" two");
    }
    await writeFileAtomic(target, chunks());
    expect(readFileSync(target, "utf8")).toBe("one two");
    expect(readdirSync(dir)).toEqual(["note.md"]);
  });

  // The failure this exists for: a plain writeFile truncates first, so a
  // write that dies partway leaves the old content destroyed and the new
  // content nowhere. Here the original has to survive untouched.
  it("keeps the previous contents when the write fails", async () => {
    const target = path.join(dir, "note.md");
    writeFileSync(target, "the good copy");

    // Fails with some of the new content written, as a full disk would.
    async function* chunks() {
      yield Buffer.from("half of the n");
      throw new Error("disk full");
    }
    await expect(writeFileAtomic(target, chunks())).rejects.toThrow("disk full");
    expect(readFileSync(target, "utf8")).toBe("the good copy");
    expect(readdirSync(dir)).toEqual(["note.md"]);
  });
});
