import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostStateParseError,
  readHostStateFile,
  withHostStateLock,
  writeHostStateFile,
} from "../../src/config/hostStateFile.ts";
import { globalConfigPath, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { isolateConfig } from "../support/isolation.ts";

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync), rmSync: vi.fn(actual.rmSync) };
});

let dir: string;

beforeEach(() => {
  dir = isolateConfig();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(renameSync).mockReset();
  vi.mocked(rmSync).mockReset();
});

describe("readHostStateFile", () => {
  it("reads a file back and reports a missing one as undefined", async () => {
    const target = path.join(dir, "state.json");

    expect(readHostStateFile(target)).toBeUndefined();

    writeHostStateFile(target, { hello: "world" });
    expect(readHostStateFile(target)).toEqual({ hello: "world" });
  });

  it("throws on a file that exists but is not parseable JSON", async () => {
    const target = path.join(dir, "state.json");
    writeFileSync(target, '{ "spaces": { "main": ');

    expect(() => readHostStateFile(target)).toThrow(HostStateParseError);
  });

  it("throws on JSON that is not an object", async () => {
    const target = path.join(dir, "state.json");
    writeFileSync(target, "[1, 2, 3]");

    expect(() => readHostStateFile(target)).toThrow(HostStateParseError);
  });
});

describe("writeHostStateFile", () => {
  it("leaves no temp file behind", async () => {
    writeHostStateFile(path.join(dir, "state.json"), { a: 1 });

    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  it.each(["EPERM", "EACCES", "EBUSY"])("retries the same rename after a temporary %s on Windows", (code) => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    const target = path.join(dir, "state.json");
    writeFileSync(target, "{}");
    const rename = vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("busy"), { code });
    });

    writeHostStateFile(target, { updated: true });

    expect(rename.mock.calls[1]).toEqual([rename.mock.calls[0][0], target]);
    expect(readHostStateFile(target)).toEqual({ updated: true });
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  it.each([
    { platform: "win32", code: "EPERM", attempts: 4 },
    { platform: "win32", code: "ENOENT", attempts: 1 },
    { platform: "linux", code: "EPERM", attempts: 1 },
  ])("keeps the previous file and reports $code on $platform", ({ platform, code, attempts }) => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    const target = path.join(dir, "state.json");
    writeFileSync(target, '{"keep":true}');
    const error = Object.assign(new Error("rename failed"), { code });
    vi.mocked(renameSync).mockImplementation(() => {
      throw error;
    });

    expect(() => writeHostStateFile(target, { updated: true })).toThrow(error);
    expect(renameSync).toHaveBeenCalledTimes(attempts);
    expect(readHostStateFile(target)).toEqual({ keep: true });
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  it("reports the rename error even when removing the temporary file also fails", () => {
    vi.mocked(renameSync).mockImplementation(() => {
      throw new Error("rename failed");
    });
    vi.mocked(rmSync).mockImplementationOnce(() => {
      throw new Error("cleanup failed");
    });

    expect(() => writeHostStateFile(path.join(dir, "state.json"), {})).toThrow("rename failed");
    expect(rmSync).toHaveBeenCalledOnce();
  });

  // The failure this exists for: a plain writeFileSync truncates first, so a
  // write that dies partway leaves a file that parses as nothing — which is
  // the input to the next start.
  it("keeps the previous contents when the write fails", async () => {
    const target = path.join(dir, "state.json");
    writeHostStateFile(target, { keep: true });

    // Fails once the file to write is open, as a full disk would.
    const lost = {
      toJSON() {
        throw new Error("disk full");
      },
    };
    expect(() => writeHostStateFile(target, lost)).toThrow("disk full");
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ keep: true });
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });
});

// The whole point of the throw: callers mutate the loaded config by spreading
// it back into the next save, so a `{}` here is indistinguishable from a
// first run and that save persists it over the registry.
describe.skipIf(process.platform === "win32")("config.json's permissions", () => {
  // On the CLI targets it holds keys and sign-in tokens in plaintext.
  it("are owner-only after every save, whatever the file had before", async () => {
    writeFileSync(globalConfigPath(), "{}", { mode: 0o644 });
    saveGlobalConfig({ spacePath: "x" });
    expect(statSync(globalConfigPath()).mode & 0o777).toBe(0o600);
  });
});

describe("withHostStateLock", () => {
  it("runs one holder at a time", async () => {
    const target = path.join(dir, "work");
    const order: string[] = [];
    const run = (name: string) =>
      withHostStateLock(target, async () => {
        order.push(`${name} in`);
        await new Promise((resolve) => setTimeout(resolve, 30));
        order.push(`${name} out`);
      });

    await Promise.all([run("a"), run("b")]);

    expect(order).toEqual(["a in", "a out", "b in", "b out"]);
  });

  // The OS holds the lock, so a file left beside the target says nothing.
  it("runs at once beside a stray lock file, however new", async () => {
    const target = path.join(dir, "work");
    writeFileSync(path.join(dir, ".work.lock"), "");

    expect(await withHostStateLock(target, async () => "ran")).toBe("ran");
  });
});

describe("an unreadable config.json", () => {
  it("is never reported as an empty config", async () => {
    saveGlobalConfig({ spaces: { main: { path: "/spaces/main" } }, defaultTextModel: "anthropic/x" });
    writeFileSync(globalConfigPath(), '{ "spaces": ');

    expect(() => loadGlobalConfig()).toThrow(HostStateParseError);
  });

  it("names the file in its message", async () => {
    writeFileSync(globalConfigPath(), "not json");

    expect(() => loadGlobalConfig()).toThrow(globalConfigPath());
  });
});
