import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { assert, describe, expect, it } from "vitest";
import { withFileLock } from "../../src/config/fileLock.ts";
import { withHostStateLock } from "../../src/config/hostStateFile.ts";
import { globalSpaceStorageDir, globalThreadsDir } from "../../src/config/loadConfig.ts";
import type { ByteSource } from "../../src/server/workArea/byteSource.ts";
import {
  agentFiles,
  assertAgentRuntime,
  assertSandboxId,
  assertSandboxPath,
  createSandboxStore,
  validateSandboxFiles,
  withSandboxRecords,
} from "../../src/server/workArea/sandboxStore.ts";
import { DiskError } from "../../src/server/workArea/spaceFS.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";
import { rewriteFile } from "../support/rewriteFile.ts";

function fixture() {
  const space = tempDir();
  const host = path.join(tempDir(), "host");
  const root = path.join(host, "waiting");
  const base = path.join(root, "default");
  const log = path.join(root, "changes.jsonl");
  const store = createSandboxStore("test", space, host);
  return { space, host, root, base, log, store };
}

const bytes = new Uint8Array([0, 255, 32, 97]);
const idle = async () => undefined;
const accept = () => undefined;

type Store = ReturnType<typeof createSandboxStore>;
const begin = (store: Store) => store.locked(async () => store.replaceLog({ ok: true }, accept));
const records = (store: Store) => store.locked(async () => store.readLog().records);

describe("sandbox storage", () => {
  it("keeps Codex approvals and working folders separate from the shared provider and its lock", () => {
    isolateConfig();
    const spaces = [tempDir(), tempDir()];
    const first = agentFiles("one", "codex", spaces, true);
    const second = agentFiles("two", "codex", spaces, true);
    expect(second.provider).toBe(first.provider);
    expect(second.providerLock).toBe(first.providerLock);
    expect(second.trust).not.toBe(first.trust);
    expect(second.lock).not.toBe(first.lock);
    expect(second.cwd).not.toBe(first.cwd);
    expect(agentFiles("two", "claude", spaces).provider).not.toBe(first.provider);
    writeFileSync(first.provider, "{}");
    linkSync(first.provider, path.join(spaces[0], "record"));
    expect(() => agentFiles("two", "codex", spaces)).toThrow("Unsafe sandbox file");
  });

  it("shares a fresh Antigravity login across spaces without adopting per-space credentials or approvals", () => {
    const config = realpathSync.native(isolateConfig());
    const spaces = [tempDir(), tempDir()];
    const host = globalSpaceStorageDir("one");
    const previous = path.join(host, "antigravity-work");
    mkdirSync(previous, { recursive: true });
    writeFileSync(path.join(previous, "login"), "private");
    writeFileSync(path.join(host, "antigravity-trust.json"), '{"account":"one"}');
    const first = agentFiles("one", "antigravity", spaces, true);
    expect(first.cwd).toBe(path.join(config, "antigravity-work"));
    expect(readdirSync(first.cwd)).toEqual([]);
    expect(first.trust).toBe(path.join(realpathSync.native(host), "antigravity-approval.json"));
    expect(existsSync(first.trust)).toBe(false);
    const second = agentFiles("two", "antigravity", spaces);
    expect(second.cwd).toBe(first.cwd);
    expect(second.trust).not.toBe(first.trust);
    expect(second.lock).not.toBe(first.lock);
    expect(existsSync(globalSpaceStorageDir("two"))).toBe(false);
    expect(readFileSync(path.join(previous, "login"), "utf8")).toBe("private");
  });

  it("checks the shared profile against reserved roots and rejects redirection even before space setup", () => {
    isolateConfig();
    const space = tempDir();
    const { cwd } = agentFiles("one", "antigravity", [space]);
    const inspect = (roots: string[], prepare = false) => agentFiles("one", "antigravity", roots, prepare);
    expect(() => inspect([space, path.join(cwd, "offline")], true)).toThrow("outside");
    expect(existsSync(cwd)).toBe(false);
    symlinkSync(space, cwd, "junction");
    expect(() => inspect([space])).toThrow("Unsafe sandbox folder");
    expect(() => inspect([space], true)).toThrow("Unsafe sandbox folder");
    expect(readdirSync(space)).toEqual([]);
  });

  it("keeps the space registered while its Antigravity setup holds the lock", async () => {
    isolateConfig();
    const id = "spc_1234abcd";
    const { lock } = agentFiles(id, "antigravity", [tempDir()], true);
    const remove = () => withSandboxRecords(id, idle, true);
    await withFileLock(lock, async () => {
      await expect(remove()).rejects.toMatchObject({ code: "busy" });
    });
    await remove();
  });

  it("rejects agent mounts that expose kept folders, host storage or a replaced install", () => {
    const config = realpathSync.native(isolateConfig());
    const space = realpathSync.native(tempDir());
    const modules = path.join(realpathSync.native(tempDir()), "node_modules");
    mkdirSync(modules);
    const runtime = [modules];
    assertAgentRuntime(runtime, [space, path.join(space, "disconnected")]);
    expect(() => assertAgentRuntime([config], [space])).toThrow("outside");
    expect(() => assertAgentRuntime([path.dirname(config)], [space])).toThrow("outside");
    expect(() => assertAgentRuntime(runtime, [space, path.dirname(modules)])).toThrow("outside");
    expect(() => assertAgentRuntime(runtime, [space, path.join(modules, "library")])).toThrow("outside");
    renameSync(modules, `${modules}-old`);
    symlinkSync(space, modules, "junction");
    expect(() => assertAgentRuntime(runtime, [space])).toThrow("moved");
  });

  it("keeps each agent home private to one thread outside the space and library roots", async () => {
    isolateConfig();
    const space = tempDir();
    const id = "spc_1234abcd";
    const thread = "a".repeat(32);
    const other = "b".repeat(32);
    const libraries: string[] = [];
    const store = createSandboxStore(id, space, undefined, libraries);
    const home = (thread: string) => store.locked(async () => store.agentHome(thread, "claude"));
    await expect(home("../escape")).rejects.toMatchObject({ code: "invalid" });
    const location = await home(thread);
    writeFileSync(path.join(location, "session"), "private");
    expect(await home(thread)).toBe(location);
    const codex = await store.locked(async () => store.agentHome(thread, "codex"));
    expect(codex).not.toBe(location);
    expect(readdirSync(codex)).toEqual([]);
    const antigravity = await store.locked(async () => store.agentHome(thread, "antigravity"));
    expect([location, codex]).not.toContain(antigravity);
    expect(readdirSync(antigravity)).toEqual([]);
    expect(readdirSync(await home(other))).toEqual([]);
    expect(readdirSync(space)).toEqual([]);
    for (const library of [path.dirname(location), path.join(location, "missing")]) {
      libraries[0] = library;
      await expect(home(thread)).rejects.toMatchObject({ code: "storage" });
    }
    libraries.length = 0;
    const redirected = "c".repeat(32);
    symlinkSync(space, path.join(globalThreadsDir(id), redirected), "junction");
    await expect(home(redirected)).rejects.toMatchObject({ code: "storage" });
    expect(readdirSync(space)).toEqual([]);
  });

  it("uses the registered host directory and leaves the kept space alone", async () => {
    isolateConfig();
    const space = tempDir();
    const id = "spc_1234abcd";
    const store = createSandboxStore(id, space);
    await store.locked(async () => {
      expect(store.readLog().records).toEqual([]);
      store.replaceLog({ sandbox: "default" }, accept);
      expect(() => store.append({ sandbox: "other" })).toThrow("Read the sandbox log");
      expect(store.readLog().records).toEqual([{ sandbox: "default" }]);
      store.append({ sandbox: "other" });
      expect(store.readLog().records).toEqual([{ sandbox: "default" }, { sandbox: "other" }]);
    });
    const log = path.join(globalSpaceStorageDir(id), "waiting", "changes.jsonl");
    expect(readFileSync(log, "utf8")).toBe('{"sandbox":"default"}\n{"sandbox":"other"}\n');
    expect(readdirSync(space)).toEqual([]);
  });

  it("preserves a split UTF-8 character before accepting another record", async () => {
    const { root, log, store } = fixture();
    const fragment = Buffer.from([123, 34, 0xe2, 0x82]);
    await begin(store);
    appendFileSync(log, fragment);
    await store.locked(async () => {
      expect(store.readLog().records).toEqual([{ ok: true }]);
      store.append({ second: true });
    });
    const saved = readdirSync(root).find((name) => name.endsWith(".fragment"));
    assert(saved);
    expect(readFileSync(path.join(root, saved))).toEqual(fragment);
    expect(readFileSync(log, "utf8")).toBe('{"ok":true}\n{"second":true}\n');
  });

  it("blocks a malformed complete line even when a repairable fragment follows", async () => {
    const { log, store } = fixture();
    await begin(store);
    const damaged = Buffer.concat([Buffer.from('{"ok":true}\n{"bad":"'), Buffer.from([255]), Buffer.from('"}\n{')]);
    writeFileSync(log, damaged);
    await expect(records(store)).rejects.toThrow("line 2");
    expect(readFileSync(log)).toEqual(damaged);
  });

  it("refuses to start over if the log disappears after a version was installed", async () => {
    const { log, store } = fixture();
    await begin(store);
    const hash = await store.locked(async () => store.install("default", bytes));
    unlinkSync(log);
    await expect(records(store)).rejects.toMatchObject({ code: "storage" });
    expect(existsSync(log)).toBe(false);
    expect(store.read("default", hash)).toEqual(bytes);
  });

  it("keeps each sandbox's versions independent and refuses to replace a damaged one", async () => {
    const { base, store } = fixture();
    const hash = await store.locked(async () => {
      const hash = store.install("default", bytes);
      expect(store.install("default", bytes)).toBe(hash);
      expect(() => store.read("other", hash)).toThrow();
      expect(store.install("other", bytes)).toBe(hash);
      return hash;
    });
    expect(readdirSync(path.join(base, "versions"))).toEqual([hash]);
    const version = path.join(base, "versions", hash);
    writeFileSync(version, "unexpected");
    expect(() => store.read("default", hash)).toThrow("Damaged");
    expect(store.read("other", hash)).toEqual(bytes);
    await expect(store.locked(async () => store.install("default", bytes))).rejects.toMatchObject({ code: "storage" });
    expect(readFileSync(version, "utf8")).toBe("unexpected");
  });

  it("streams reusable buffers to a version, a working copy and a second sandbox", async () => {
    const { base, store } = fixture();
    const chunk = Buffer.alloc(8193);
    function visit(consume: (part: Uint8Array) => void) {
      for (let i = 0; i < 40; i++) consume(chunk.fill(i));
    }
    const digest = createHash("sha256");
    visit((part) => digest.update(part));
    const input = { size: chunk.length * 40, hash: digest.digest("hex"), visit };
    const source = await store.locked(async () => {
      const hash = store.install("default", input);
      const source = store.source("default", hash);
      store.materialize("default", new Map([["video.mov", hash]]));
      expect(store.install("other", source)).toBe(hash);
      return source;
    });
    expect(source).toMatchObject({ size: input.size, hash: input.hash });
    const actual = createHash("sha256");
    source.visit((part) => {
      expect(part.byteLength).toBeLessThanOrEqual(64 * 1024);
      actual.update(part);
    });
    expect(actual.digest("hex")).toBe(input.hash);
    expect(readFileSync(path.join(base, "files/video.mov")).equals(store.read("other", input.hash))).toBe(true);
    rewriteFile(path.join(base, "versions", input.hash), Buffer.alloc(input.size));
    expect(() => source.visit(() => {})).toThrow("Damaged");
    expect(() => store.source("default", input.hash)).toThrow("Damaged");
  });

  it("drops incomplete or misidentified input without publishing a version", async () => {
    const { base, store } = fixture();
    const input: ByteSource = {
      size: bytes.length,
      hash: createHash("sha256").update(bytes).digest("hex"),
      visit: (consume) => consume(bytes),
    };
    await store.locked(async () => {
      for (const invalid of [
        { ...input, size: 1 },
        { ...input, size: 5 },
        { ...input, hash: "a".repeat(64) },
      ]) {
        expect(() => store.install("default", invalid)).toThrow();
      }
      expect(readdirSync(path.join(base, "tmp"))).toEqual([]);
      expect(readdirSync(path.join(base, "versions"))).toEqual([]);
      expect(store.install("default", input)).toBe(input.hash);
    });
  });

  it("repairs stale copies, saves unknown bytes and removes obsolete files and directories", async () => {
    const { base, store } = fixture();
    const copies = path.join(base, "files");
    const file = path.join(copies, "Notes", "A.md");
    await store.locked(async () => {
      const hash = store.install("default", bytes);
      const files = new Map<string, string | null>([
        ["Notes/A.md", hash],
        ["Empty", null],
      ]);
      store.materialize("default", files);
      expect(readdirSync(path.join(copies, "Empty"))).toEqual([]);
      writeFileSync(file, "external edit");
      expect(store.read("default", hash)).toEqual(bytes);
      store.materialize("default", files);
      expect(readFileSync(file)).toEqual(Buffer.from(bytes));
      const recovery = path.join(base, "recovery");
      const [saved] = readdirSync(recovery);
      expect(readFileSync(path.join(recovery, saved, "Notes/A.md"), "utf8")).toBe("external edit");
      unlinkSync(file);
      store.materialize("default", files);
      expect(readFileSync(file)).toEqual(Buffer.from(bytes));
      store.materialize("default", new Map([["Notes", hash]]));
      expect(readFileSync(path.join(copies, "Notes"))).toEqual(Buffer.from(bytes));
      store.materialize("default", new Map());
      expect(readdirSync(copies)).toEqual([]);
      expect(store.read("default", hash)).toEqual(bytes);
    });
  });
});

describe("reading a log no further back than needed", () => {
  it("reads only the records added since, and the whole of any other log", async () => {
    const { log, store } = fixture();
    await begin(store);
    const { mark } = await store.locked(async () => store.readLog());
    await store.locked(async () => {
      expect(store.readLog(mark)).toEqual({ records: [], whole: false, mark });
      store.append({ next: 1 });
    });
    const grown = await store.locked(async () => store.readLog(mark));
    expect(grown).toMatchObject({ records: [{ next: 1 }], whole: false });
    rewriteFile(log, '{"ok":true}\n{"next":2}\n');
    const all = [{ ok: true }, { next: 2 }];
    expect(await store.locked(async () => store.readLog(grown.mark))).toMatchObject({ records: all, whole: true });
    await store.locked(async () => store.replaceLog({ again: true, padding: "x".repeat(200) }, accept));
    expect(await store.locked(async () => store.readLog(grown.mark))).toMatchObject({
      records: [{ again: true }],
      whole: true,
    });
  });

  it("notices each kind of change without taking the lock, and answers no when it can't look", async () => {
    const { host, log, store } = fixture();
    await begin(store);
    let { mark } = await store.locked(async () => store.readLog());
    await withHostStateLock(host, async () => expect(store.isAt(mark)).toBe(true));
    const again = async () => {
      ({ mark } = await store.locked(async () => store.readLog()));
      expect(store.isAt(mark)).toBe(true);
    };
    await store.locked(async () => {
      store.readLog();
      store.append({ next: true });
    });
    expect(store.isAt(mark)).toBe(false);
    await again();
    rewriteFile(log, readFileSync(log, "utf8").replace("next", "same"));
    expect(store.isAt(mark)).toBe(false);
    await again();
    await begin(store);
    expect(store.isAt(mark)).toBe(false);
    await again();
    unlinkSync(log);
    expect(store.isAt(mark)).toBe(false);
  });

  it("keeps the log there is when the one to replace it is refused, and ignores one left behind", async () => {
    const { root, log, store } = fixture();
    await begin(store);
    const refuse = () => {
      throw new Error("it differs");
    };
    await expect(store.locked(async () => store.replaceLog({ other: true }, refuse))).rejects.toThrow();
    expect(readdirSync(root)).toEqual(["changes.jsonl"]);
    expect(readFileSync(log, "utf8")).toBe('{"ok":true}\n');
    writeFileSync(path.join(root, "changes.next.jsonl"), '{"half');
    expect(await records(store)).toEqual([{ ok: true }]);
    await store.locked(async () => store.replaceLog({ other: true }, accept));
    expect(await records(store)).toEqual([{ other: true }]);
    expect(readdirSync(root)).toEqual(["changes.jsonl"]);
  });
});

describe("failed disk calls", () => {
  it("says what went wrong in the user's words and keeps the host path to itself", () => {
    const failed = (code: string) => {
      const cause = Object.assign(new Error(`${code}: open '/home/me/.config/log'`), { code });
      const error = new DiskError(cause, "the folder");
      expect(error).toMatchObject({ code: "storage", cause });
      return error.message;
    };
    for (const code of ["EACCES", "EPERM", "EROFS"]) {
      expect(failed(code)).toBe("Pragma has no permission to use the folder");
    }
    expect(failed("ENOSPC")).toBe("The disk is full, so Pragma can't use the folder");
    expect(failed("EIO")).toBe("Pragma couldn't use the folder (EIO)");
    expect(new DiskError("odd", "the folder").message).toBe("Pragma couldn't use the folder");
  });
});

describe("unused versions", () => {
  it("removes what nothing holds after a minute, and leaves the rest and what it doesn't know alone", async () => {
    const { base, store } = fixture();
    const folder = path.join(base, "versions");
    await store.locked(async () => {
      const [held, old, recent, unlisted, fresh] = ["held", "old", "recent", "unlisted", "fresh"].map((text) =>
        store.install("default", Buffer.from(text)),
      );
      const past = Date.now() - 61_000;
      for (const hash of [held, unlisted]) utimesSync(path.join(folder, hash), past / 1000, past / 1000);
      writeFileSync(path.join(folder, "note.txt"), "mine");
      mkdirSync(path.join(folder, "a".repeat(64)));
      const times = new Map([
        [held, past],
        [old, past],
        [recent, Date.now() - 1_000],
        ["a".repeat(64), past],
      ]);
      store.prune("default", { held: new Set([held]), released: (hash) => times.get(hash), began: 0 });
      const names = [held, recent, fresh, "note.txt", "a".repeat(64)];
      expect(readdirSync(folder).sort()).toEqual(names.sort());
      expect(() => store.read("default", old)).toThrow();
    });
  });
});

describe("versions let go before the log began", () => {
  it("counts their minute from the log's own start", async () => {
    const { base, store } = fixture();
    await store.locked(async () => {
      const hash = store.install("default", bytes);
      const file = path.join(base, "versions", hash);
      utimesSync(file, 1, 1);
      const prune = (began: number) => store.prune("default", { held: new Set(), released: () => undefined, began });
      prune(Date.now() - 1_000);
      expect(existsSync(file)).toBe(true);
      prune(Date.now() - 61_000);
      expect(existsSync(file)).toBe(false);
    });
  });
});

describe("sandbox boundaries", () => {
  it("rejects unsafe IDs, names, hashes and colliding pending paths", async () => {
    const { store } = fixture();
    for (const id of ["", ".", "..", "../host", "one/two", "Foo", "con", "changes.jsonl"]) {
      expect(() => assertSandboxId(id)).toThrow("Invalid sandbox ID");
    }
    for (const name of ["", "../outside", "a/../b", "lib:a/b", "/file", "NUL.md", "a\\b", "a./b"]) {
      expect(() => assertSandboxPath(name)).toThrow("Unsafe sandbox path");
    }
    expect(() => store.read("default", "../../space")).toThrow("Invalid sandbox version");
    await store.locked(async () => {
      const files = new Map([
        ["Notes/a", null],
        ["notes/B", null],
      ]);
      expect(() => validateSandboxFiles(files)).toThrow("Ambiguous");
      expect(() => store.materialize("default", files)).toThrow("Ambiguous");
    });
  });

  it("refuses host paths inside the space before creating even the lock file", async () => {
    const space = tempDir();
    const store = createSandboxStore("test", space, path.join(space, "nested/host"));
    await expect(store.locked(idle)).rejects.toMatchObject({ code: "storage" });
    expect(readdirSync(space)).toEqual([]);
  });

  it("checks library overlap in both directions before reading versions or taking the lock", async () => {
    const { space, host, root } = fixture();
    const library = tempDir();
    const nested = path.join(root, "library");
    mkdirSync(nested, { recursive: true });
    for (const store of [
      createSandboxStore("test", space, path.join(library, "host"), [library]),
      createSandboxStore("test", space, host, [nested]),
    ]) {
      expect(() => store.read("default", "a".repeat(64))).toThrow("outside kept roots");
      await expect(store.locked(idle)).rejects.toMatchObject({ code: "storage" });
    }
    expect(readdirSync(library)).toEqual([]);
    expect(readdirSync(root)).toEqual(["library"]);
  });

  it("refuses redirected folders at the host, version and working-copy boundaries", async () => {
    const { space, host, base, store } = fixture();
    const alias = path.join(path.dirname(host), "alias");
    symlinkSync(space, alias, "junction");
    const unsafe = createSandboxStore("test", space, path.join(alias, "host"));
    await expect(unsafe.locked(idle)).rejects.toMatchObject({ code: "storage" });
    await store.locked(async () => {
      mkdirSync(path.join(base, "files"), { recursive: true });
      symlinkSync(space, path.join(base, "files/Notes"), "junction");
      const hash = store.install("default", bytes);
      expect(() => store.materialize("default", new Map([["Notes/A.md", hash]]))).toThrow();
    });
    const other = path.join(base, "../other");
    mkdirSync(other);
    symlinkSync(space, path.join(other, "versions"), "junction");
    await expect(store.locked(async () => store.install("other", bytes))).rejects.toMatchObject({ code: "storage" });
    expect(readdirSync(space)).toEqual([]);
  });

  it("never appends to a log hard-linked to a kept file", async () => {
    const { space, log, store } = fixture();
    await begin(store);
    const file = path.join(space, "A.md");
    writeFileSync(file, '{"ok":true}\n');
    unlinkSync(log);
    linkSync(file, log);
    await expect(records(store)).rejects.toMatchObject({ code: "storage" });
    expect(readFileSync(file, "utf8")).toBe('{"ok":true}\n');
  });
});
