import { createHash } from "node:crypto";
import fs, {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { type ByteSource, copyBytes } from "../../src/server/workArea/byteSource.ts";
import { applyStep, type KeepStep, planSteps, preflightSteps, scanKept } from "../../src/server/workArea/keptTree.ts";
import { tempDir } from "../support/isolation.ts";
import { canLockFolders, lockedFolder } from "../support/lockedFolder.ts";
import { rewriteFile } from "../support/rewriteFile.ts";

const text = (value: string) => new TextEncoder().encode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const old = text("old");
const next = text("revised");
const create: KeepStep = { path: "Plan.md", before: null, after: hash(next) };
const replace: KeepStep = { ...create, before: hash(old) };

function unexpectedRead(): never {
  throw new Error("An applied step must not fetch the stored version again");
}

function withoutHardLinks() {
  const { linkSync } = fs;
  fs.linkSync = () => {
    throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    fs.linkSync = linkSync;
    syncBuiltinESMExports();
  });
}

describe("large kept files", () => {
  const mib = 1024 * 1024;
  const name = "Clip.mp4";

  it("bounds reads during scans, preflight, publication and retry, with an eager default", () => {
    const root = tempDir();
    const origin = tempDir();
    const bytes = Buffer.alloc(2 * mib + 3, 7);
    bytes.fill(12, mib, 2 * mib);
    writeFileSync(path.join(origin, name), bytes);
    writeFileSync(path.join(origin, "Small.md"), bytes.subarray(0, mib));
    writeFileSync(path.join(root, name), Buffer.alloc(mib + 1));
    expect(scanKept(origin).get(name)).toBeInstanceOf(Uint8Array);

    const readFile = contentFiles.withReaderSync;
    const requests: number[] = [];
    const spy = vi.spyOn(contentFiles, "withReaderSync").mockImplementation((file, consume, verify) =>
      readFile(
        file,
        (read) =>
          consume((chunk, offset) => {
            requests.push(chunk.byteLength);
            return read(chunk, offset);
          }),
        verify,
      ),
    );
    try {
      const entries = scanKept(origin, true);
      const small = entries.get("Small.md");
      assert(small);
      requests.length = 0;
      expect(copyBytes(small)).toEqual(new Uint8Array(bytes.subarray(0, mib)));
      expect(requests).toEqual([]);
      const source = entries.get(name);
      assert(source && !(source instanceof Uint8Array));
      expect(source.hash).toBe(hash(bytes));
      expect(source.size).toBe(bytes.byteLength);
      const chunks: number[] = [];
      source.visit((chunk) => chunks.push(chunk.byteLength));
      expect(chunks.reduce((sum, n) => sum + n, 0)).toBe(bytes.byteLength);
      expect(Math.max(...chunks)).toBeLessThanOrEqual(mib);
      const [step] = planSteps(scanKept(root, true), new Map([[name, source]]));
      preflightSteps(root, [step]);
      applyStep(root, step, () => source);
      applyStep(root, step, unexpectedRead);
      expect(hash(readFileSync(path.join(root, name)))).toBe(hash(bytes));
      expect(Math.max(...requests)).toBeLessThanOrEqual(mib);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(["replace", "redirect", "swap at open"])(
    "checks the source again before yielding bytes after %s",
    (change) => {
      const root = tempDir();
      const folder = path.join(root, "Media");
      const file = path.join(folder, name);
      mkdirSync(folder);
      writeFileSync(file, Buffer.alloc(mib + 1, 4));
      const source = scanKept(root, true).get(`Media/${name}`);
      assert(source && !(source instanceof Uint8Array));
      const readFile = contentFiles.withReaderSync;
      const spy = vi.spyOn(contentFiles, "withReaderSync");
      function replaceFile() {
        renameSync(file, path.join(root, "Original"));
        writeFileSync(file, Buffer.alloc(mib + 1, 5));
      }
      try {
        if (change === "replace") replaceFile();
        else if (change === "redirect") {
          renameSync(folder, path.join(root, "Other"));
          symlinkSync(path.join(root, "Other"), folder, "junction");
        } else {
          spy.mockImplementationOnce((...args) => {
            replaceFile();
            return readFile(...args);
          });
        }
        const consume = vi.fn();
        expect(() => source.visit(consume)).toThrow(expect.objectContaining({ code: "conflict" }));
        expect(consume).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("checks streamed length and digest before publishing and removes incomplete copies", () => {
    const root = tempDir();
    writeFileSync(path.join(root, replace.path), old);
    const valid: ByteSource = { size: next.byteLength, hash: hash(next), visit: (consume) => consume(next) };
    const damaged: ByteSource[] = [
      { ...valid, size: valid.size - 1 },
      { ...valid, size: valid.size + 1 },
      { ...valid, visit: (consume) => consume(new Uint8Array(valid.size)) },
    ];
    for (const source of damaged) {
      expect(() => applyStep(root, replace, () => source)).toThrow(expect.objectContaining({ code: "storage" }));
      expect(readFileSync(path.join(root, replace.path), "utf8")).toBe("old");
      expect(readdirSync(root)).toEqual([replace.path]);
    }
  });
});

describe("kept tree", () => {
  it("scans exact names and bytes, including empty entries, without exposing hidden files", () => {
    const root = tempDir();
    const picture = new Uint8Array([255, 0, 41, 190]);
    mkdirSync(path.join(root, "Notes/Empty"), { recursive: true });
    mkdirSync(path.join(root, ".pragma"));
    writeFileSync(path.join(root, ".pragma/host"), "private");
    writeFileSync(path.join(root, "Notes/.hidden"), "hidden");
    writeFileSync(path.join(root, "Notes/Empty.md"), "");
    writeFileSync(path.join(root, "Picture.png"), picture);
    expect([...scanKept(root)]).toEqual([
      ["Notes", null],
      ["Notes/Empty", null],
      ["Notes/Empty.md", text("")],
      ["Picture.png", picture],
    ]);
  });

  it("replays the unfinished step of a folder rename, replacement and both kind changes", () => {
    const root = tempDir();
    mkdirSync(path.join(root, "Notes/Empty"), { recursive: true });
    writeFileSync(path.join(root, "Notes/Plan.md"), old);
    writeFileSync(path.join(root, "Index.md"), old);
    writeFileSync(path.join(root, "ToFolder"), old);
    mkdirSync(path.join(root, "ToFile"));
    writeFileSync(path.join(root, "ToFile/Child.md"), old);
    const before = scanKept(root);
    const after = new Map<string, Uint8Array | null>([
      ["notes/Empty", null],
      ["notes/Plan.md", old],
      ["notes", null],
      ["ToFolder/Empty.md", text("")],
      ["ToFolder", null],
      ["ToFile", next],
      ["Index.md", next],
    ]);
    const versions = new Map([old, next, text("")].map((bytes) => [hash(bytes), bytes]));
    const steps = planSteps(before, after);
    expect(steps).toEqual(planSteps(new Map([...before].reverse()), new Map([...after].reverse())));
    expect(steps.filter((step) => step.path === "Index.md")).toEqual([{ ...replace, path: "Index.md" }]);
    preflightSteps(root, steps);
    for (const step of steps) {
      applyStep(root, step, (id) => versions.get(id) ?? unexpectedRead());
      applyStep(root, step, unexpectedRead);
    }
    expect(scanKept(root)).toEqual(after);
    expect(planSteps(scanKept(root), after)).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(["Index.md", "ToFile", "ToFolder", "notes"]);
  });

  it("blocks a folder removal before touching its visible children if a hidden child remains", () => {
    const root = tempDir();
    mkdirSync(path.join(root, "Notes"));
    writeFileSync(path.join(root, "Notes/Plan.md"), old);
    writeFileSync(path.join(root, "Notes/.hidden"), "metadata");
    const steps = planSteps(scanKept(root), new Map());
    expect(() => preflightSteps(root, steps)).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(readdirSync(path.join(root, "Notes")).sort()).toEqual([".hidden", "Plan.md"]);
  });

  it("rejects changed targets before recording intent even if the incoming bytes match", () => {
    const root = tempDir();
    writeFileSync(path.join(root, create.path), next);
    for (const step of [create, replace, { ...create, path: "PLAN.md" }]) {
      expect(() => preflightSteps(root, [step])).toThrow(expect.objectContaining({ code: "conflict" }));
    }
    expect(readFileSync(path.join(root, create.path), "utf8")).toBe("revised");
  });

  it("fails before mutation on stale states, missing parents and damaged stored bytes", () => {
    const root = tempDir();
    const target = path.join(root, create.path);
    writeFileSync(target, old);
    expect(() => applyStep(root, create, unexpectedRead)).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(() => applyStep(root, { ...create, path: "Missing/New.md" }, unexpectedRead)).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
    expect(() => applyStep(root, replace, () => old)).toThrow(expect.objectContaining({ code: "storage" }));
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(root)).toEqual([create.path]);
  });

  it.each([create, replace])("retains a concurrent save before publishing from $before", (step) => {
    const root = tempDir();
    const target = path.join(root, step.path);
    if (step.before) writeFileSync(target, old);
    expect(() =>
      applyStep(root, step, () => {
        writeFileSync(target, "manual");
        return next;
      }),
    ).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(readFileSync(target, "utf8")).toBe("manual");
    expect(readdirSync(root)).toEqual([step.path]);
  });

  it.each(["New.md", ".hidden"])("never deletes an unexpected child named %s", (name) => {
    const root = tempDir();
    mkdirSync(path.join(root, "Notes"));
    const [remove] = planSteps(scanKept(root), new Map());
    const child = path.join(root, "Notes", name);
    writeFileSync(child, "new");
    expect(() => applyStep(root, remove, unexpectedRead)).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(readFileSync(child, "utf8")).toBe("new");
  });

  it("refuses duplicate and late colliding spellings at the leaf and ancestors", () => {
    const root = tempDir();
    const entries = new Map([
      ["Café.md", old],
      ["CAFE\u0301.md", next],
    ]);
    expect(() => planSteps(new Map(), entries)).toThrow(expect.objectContaining({ code: "conflict" }));
    writeFileSync(path.join(root, "Café.md"), old);
    mkdirSync(path.join(root, "Notes"));
    for (const name of ["CAFE\u0301.md", "notes/Plan.md"]) {
      expect(() => applyStep(root, { ...create, path: name }, unexpectedRead)).toThrow(
        expect.objectContaining({ code: "conflict" }),
      );
    }
    expect(readFileSync(path.join(root, "Café.md"), "utf8")).toBe("old");
    expect(readdirSync(path.join(root, "Notes"))).toEqual([]);
  });

  it("rejects invalid steps and hidden or unrooted paths before writing", () => {
    const root = tempDir();
    for (const name of [
      "",
      "../outside",
      "/Plan.md",
      "lib:media/Plan.md",
      "Notes\\Plan.md",
      "Plan.md:Zone.Identifier",
      "Who?/Plan.md",
      ".pragma/host",
      "A/.config",
    ]) {
      expect(() => applyStep(root, { ...create, path: name }, unexpectedRead)).toThrow(
        expect.objectContaining({ code: "invalid" }),
      );
    }
    expect(() => applyStep(root, { ...create, after: "../version" }, unexpectedRead)).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuses a substituted folder after loading the new version", () => {
    const root = tempDir();
    const outside = tempDir();
    const notes = path.join(root, "Notes");
    mkdirSync(notes);
    expect(() =>
      applyStep(root, { ...create, path: "Notes/Plan.md" }, () => {
        renameSync(notes, path.join(root, "Original"));
        symlinkSync(outside, notes, "junction");
        return next;
      }),
    ).toThrow(expect.objectContaining({ code: "denied" }));
    expect([...scanKept(root)]).toEqual([["Original", null]]);
    expect(() => scanKept(notes)).toThrow(expect.objectContaining({ code: "denied" }));
    expect(() => applyStep(notes, create, unexpectedRead)).toThrow(expect.objectContaining({ code: "denied" }));
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(["Notes", "Original"]);
  });

  it("refuses a leaf link even if its bytes would match the expected result", () => {
    const root = tempDir();
    const outside = path.join(tempDir(), "outside.md");
    writeFileSync(outside, next);
    symlinkSync(outside, path.join(root, create.path));
    expect([...scanKept(root)]).toEqual([]);
    expect(() => preflightSteps(root, [create])).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(() => applyStep(root, replace, unexpectedRead)).toThrow(expect.objectContaining({ code: "denied" }));
    expect(readFileSync(outside, "utf8")).toBe("revised");
  });

  it("changes one file beside names that differ only by case, but neither of those two", () => {
    const other = text("other");
    const before = new Map([
      ["Plan.md", old],
      ["Cast.md", old],
      ["cast.md", other],
    ]);
    expect(planSteps(before, new Map([...before, ["Plan.md", next]]))).toEqual([replace]);
    expect(() => planSteps(before, new Map([...before, ["cast.md", next]]))).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
  });

  it("adds a file on a drive without hard links and never replaces one that arrives first", () => {
    withoutHardLinks();
    const root = tempDir();
    const target = path.join(root, create.path);
    applyStep(root, create, () => next);
    expect(readFileSync(target, "utf8")).toBe("revised");
    expect(readdirSync(root)).toEqual([create.path]);
    rmSync(target);
    const { renameSync: rename } = fs;
    fs.renameSync = () => {
      throw Object.assign(new Error("EIO: rename"), { code: "EIO" });
    };
    syncBuiltinESMExports();
    try {
      expect(() => applyStep(root, create, () => next)).toThrow(expect.objectContaining({ code: "storage" }));
    } finally {
      fs.renameSync = rename;
      syncBuiltinESMExports();
    }
    expect(readdirSync(root)).toEqual([]);
    expect(() =>
      applyStep(root, create, () => {
        writeFileSync(target, "manual");
        return next;
      }),
    ).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(readFileSync(target, "utf8")).toBe("manual");
  });

  it.skipIf(!canLockFolders)("lists around what it can't open and names a locked folder before writing", async () => {
    const root = tempDir();
    for (const dir of ["Notes", "Sealed"]) mkdirSync(path.join(root, dir));
    writeFileSync(path.join(root, "Notes/Plan.md"), old);
    writeFileSync(path.join(root, "Sealed/Plan.md"), old);
    writeFileSync(path.join(root, "Secret.md"), old);
    chmodSync(path.join(root, "Secret.md"), 0o000);
    await lockedFolder(path.join(root, "Sealed"), async () => {
      const entries = scanKept(root, true);
      expect([...entries.keys()]).toEqual(["Notes", "Notes/Plan.md", "Sealed", "Secret.md"]);
      const secret = entries.get("Secret.md");
      assert(secret && !(secret instanceof Uint8Array));
      expect(() => secret.visit(() => {})).toThrow(expect.objectContaining({ code: "unavailable" }));
      expect(scanKept(root, true).get("Secret.md")).toMatchObject({ hash: secret.hash });
      expect(() => preflightSteps(root, [{ ...create, path: "Sealed/New.md" }])).toThrow('Can\'t write in "Sealed"');
    });
    chmodSync(path.join(root, "Notes"), 0o555);
    onTestFinished(() => chmodSync(path.join(root, "Notes"), 0o755));
    expect(() => preflightSteps(root, [{ ...replace, path: "Notes/Plan.md" }])).toThrow('Can\'t write in "Notes"');
  });

  it.skipIf(!canLockFolders)("names the entry a disk refused, never where the space is", () => {
    const root = tempDir();
    mkdirSync(path.join(root, "Notes"));
    const file = path.join(root, "Notes/Plan.md");
    writeFileSync(file, old);
    chmodSync(file, 0o000);
    const step = { ...replace, path: "Notes/Plan.md" };
    expect(() => preflightSteps(root, [step])).toThrow(/^Pragma has no permission to use "Notes\/Plan.md"$/);
    chmodSync(file, 0o644);
    chmodSync(root, 0o555);
    onTestFinished(() => chmodSync(root, 0o755));
    const refused = `Pragma has no permission to use the folder "${path.basename(root)}"`;
    expect(() => applyStep(root, step, () => next)).toThrow(refused);
  });

  it.skipIf(process.platform === "win32")(
    "gives an added file the user's usual permissions, and keeps an old one's",
    () => {
      const root = tempDir();
      const mode = (name: string) => statSync(path.join(root, name)).mode & 0o777;
      writeFileSync(path.join(root, "Usual.md"), old);
      applyStep(root, create, () => next);
      expect(mode(create.path)).toBe(mode("Usual.md"));
      chmodSync(path.join(root, "Usual.md"), 0o600);
      applyStep(root, { ...replace, path: "Usual.md" }, () => next);
      expect(mode("Usual.md")).toBe(0o600);
      withoutHardLinks();
      applyStep(root, { ...create, path: "Shared.md" }, () => next);
      expect(mode("Shared.md")).toBe(mode(create.path));
    },
  );

  it("checks the listed spelling and every parent during a single-file scan", () => {
    const root = tempDir();
    const notes = path.join(root, "Notes");
    mkdirSync(notes);
    writeFileSync(path.join(notes, "Plan.md"), old);
    writeFileSync(path.join(notes, "Other.md"), next);
    const scan = (name: string) => scanKept(root, true, [name]);
    expect([...scan("Notes/Plan.md").keys()]).toEqual(["Notes", "Notes/Plan.md"]);
    expect(scan("Notes/plan.md").has("Notes/plan.md")).toBe(false);

    const outside = tempDir();
    writeFileSync(path.join(outside, "Plan.md"), next);
    renameSync(notes, path.join(root, "Original"));
    symlinkSync(outside, notes, "junction");
    expect(scan("Notes/Plan.md").size).toBe(0);
  });

  it("reads again only what changed since the last scan, once a file's times can tell", () => {
    const root = tempDir();
    mkdirSync(path.join(root, "Notes"));
    const names = ["Clip.mp4", "Notes/Plan.md", "Photo.jpg"];
    for (const name of names) writeFileSync(path.join(root, name), "same length 1");
    const spy = vi.spyOn(contentFiles, "withReaderSync");
    onTestFinished(() => spy.mockRestore());
    const scan = () => {
      spy.mockClear();
      const entries = scanKept(root, true);
      const read = spy.mock.calls.map(([file]) => path.relative(root, file).split(path.sep).join("/"));
      return { entries, read: read.sort() };
    };
    // A second change could still leave the same times, so both scans read.
    expect(scan().read).toEqual(names);
    expect(scan().read).toEqual(names);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_000 });
    onTestFinished(() => void vi.useRealTimers());
    expect(scan().read).toEqual(names);
    const first = scan();
    expect(first.read).toEqual([]);
    scanKept(root, true, ["Notes/Plan.md"]);
    rewriteFile(path.join(root, "Notes/Plan.md"), "same length 2");
    const second = scan();
    expect(second.read).toEqual(["Notes/Plan.md"]);
    expect(second.entries.get("Notes/Plan.md")).toMatchObject({ hash: hash(text("same length 2")) });
    expect(second.entries.get("Clip.mp4")).toBe(first.entries.get("Clip.mp4"));
    renameSync(path.join(root, "Photo.jpg"), path.join(root, "Notes/Photo.jpg"));
    const third = scan();
    expect(third.read).toEqual(["Notes/Photo.jpg"]);
    expect([...third.entries.keys()]).toEqual(["Clip.mp4", "Notes", "Notes/Photo.jpg", "Notes/Plan.md"]);
  });

  it("lists a file that is still being written and reads it once it settles", () => {
    const root = tempDir();
    const file = path.join(root, "Log.md");
    writeFileSync(file, "start");
    writeFileSync(path.join(root, "Plan.md"), old);
    const readFile = contentFiles.withReaderSync;
    let writes = Number.POSITIVE_INFINITY;
    const spy = vi.spyOn(contentFiles, "withReaderSync").mockImplementation((name, consume, verify) => {
      if (name === file && writes-- > 0) appendFileSync(file, ".");
      return readFile(name, consume, verify);
    });
    onTestFinished(() => spy.mockRestore());
    const growing = scanKept(root, true);
    expect(growing.get("Plan.md")).toMatchObject({ hash: hash(text("old")) });
    const log = growing.get("Log.md");
    assert(log && !(log instanceof Uint8Array));
    expect(() => log.visit(() => {})).toThrow(expect.objectContaining({ code: "unavailable" }));
    writes = 1;
    expect(scanKept(root, true).get("Log.md")).toMatchObject({ hash: hash(text("start...")) });
  });
});
