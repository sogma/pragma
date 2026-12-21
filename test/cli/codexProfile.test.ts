import { execFileSync } from "node:child_process";
import {
  chmodSync,
  fstatSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withCodexSetup } from "../../src/cli/codexAccount.ts";
import { checkCodexLogin, enrollCodexProfile, withCodexProfile } from "../../src/cli/codexProfile.ts";
import { saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { AgentTurnBusyError } from "../../src/server/workArea/sandboxStore.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

const active = new AbortController().signal;
const probe = (profile: string, roots: string[] = []) => withCodexProfile(profile, roots, active, async () => "ok");
const confirmed = 'console.error("Logged in using ChatGPT")';

function fixture(profile = join(tempDir(), "dedicated")) {
  mkdirSync(profile, { mode: 0o700, recursive: true });
  const file = join(profile, "auth.json");
  writeFileSync(file, "opaque test fixture", { mode: 0o600 });
  return { profile, file };
}

function signIn(fd: number) {
  const home = `/proc/self/fd/${fd}`;
  mkdirSync(join(home, "log"));
  writeFileSync(join(home, "log/codex-login.log"), "private test log");
  writeFileSync(join(home, "auth.lock"), "");
  writeFileSync(join(home, "auth.json"), "new login", { mode: 0o600 });
}

describe.skipIf(process.platform !== "linux")("dedicated Codex profile", () => {
  let config: string;
  beforeEach(() => {
    config = isolateConfig();
    vi.stubEnv("HOME", tempDir());
    vi.stubEnv("CODEX_HOME", tempDir());
  });
  afterEach(() => vi.unstubAllEnvs());

  it("excludes every registered space and library before probing the standalone runtime", async () => {
    const [active, closed, library, folder, shared] = Array.from({ length: 5 }, () => tempDir());
    saveGlobalConfig({
      spacePath: active,
      spaces: { closed: { path: closed, libraries: { notes: { path: library, access: "read-only" } } } },
      libraryFolders: [{ id: "books", label: "Books", path: folder }],
      libraries: [{ id: "texts", label: "Texts", path: shared, access: "read-only" }],
    });
    const run = vi.fn();
    for (const root of [active, closed, library, folder, shared]) {
      const { profile } = fixture(join(root, "profile"));
      await expect(withCodexSetup("missing", profile, run)).rejects.toMatchObject({ code: "denied" });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("gives sign-in an empty private home and publishes only its login", async () => {
    const profile = tempDir();
    const file = join(profile, "auth.json");
    let home = -1;
    let inode = -1;
    await enrollCodexProfile(profile, [], active, async (fd) => {
      home = fd;
      expect(fstatSync(fd).ino).not.toBe(statSync(profile).ino);
      expect(fstatSync(fd).mode & 0o777).toBe(0o700);
      expect(readdirSync(`/proc/self/fd/${fd}`)).toEqual([]);
      signIn(fd);
      inode = statSync(`/proc/self/fd/${fd}/auth.json`).ino;
    });
    expect(() => fstatSync(home)).toThrow(/EBADF/);
    expect(readdirSync(profile)).toEqual(["auth.json"]);
    expect(statSync(file)).toMatchObject({ ino: inode, nlink: 1 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await probe(profile)).toBe("ok");
  });

  it("never starts sign-in against an existing login or replaces one created during sign-in", async () => {
    const { profile, file } = fixture();
    const run = vi.fn();
    await expect(enrollCodexProfile(profile, [], active, run)).rejects.toMatchObject({ code: "denied" });
    expect(run).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe("opaque test fixture");

    const other = tempDir();
    const race = enrollCodexProfile(other, [], active, async (fd) => {
      signIn(fd);
      writeFileSync(join(other, "auth.json"), "other login", { mode: 0o600, flag: "wx" });
    });
    await expect(race).rejects.toMatchObject({ code: "denied" });
    expect(readdirSync(other)).toEqual(["auth.json"]);
    expect(readFileSync(join(other, "auth.json"), "utf8")).toBe("other login");
    expect(await probe(other)).toBe("ok");
  });

  it("locks out another sign-in and a turn until the login is ready", async () => {
    const profile = tempDir();
    const run = vi.fn();
    await enrollCodexProfile(profile, [], active, async (fd) => {
      signIn(fd);
      await expect(enrollCodexProfile(profile, [], active, run)).rejects.toMatchObject({ code: "busy" });
      await expect(probe(profile)).rejects.toMatchObject({ code: "busy" });
    });
    expect(run).not.toHaveBeenCalled();
    expect(await probe(profile)).toBe("ok");
  });

  it("keeps the login out of a profile moved into a space during authorization", async () => {
    const parent = tempDir();
    const profile = join(parent, "empty");
    const space = join(parent, "space");
    const moved = join(space, "moved");
    for (const path of [profile, space]) mkdirSync(path, { mode: 0o700 });
    const result = enrollCodexProfile(profile, [space], active, async (fd) => {
      signIn(fd);
      renameSync(profile, moved);
      mkdirSync(profile, { mode: 0o700 });
    });
    await expect(result).rejects.toMatchObject({ code: "denied" });
    expect(readdirSync(moved)).toEqual([]);
    expect(readdirSync(profile)).toEqual([]);
  });

  it("rejects personal, inherited, Pragma and space directories even when empty", async () => {
    const personal = join(String(process.env.HOME), ".codex");
    const root = tempDir();
    const nested = join(root, "login");
    for (const dir of [personal, nested]) mkdirSync(dir, { mode: 0o700 });
    const run = vi.fn();
    for (const path of [personal, String(process.env.CODEX_HOME), config, nested]) {
      const result = enrollCodexProfile(path, [root], active, run);
      await expect(result).rejects.toMatchObject({ code: "denied" });
      await expect(result).rejects.not.toThrow(path);
      expect(readdirSync(path)).toEqual([]);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["symlink", "hard link", "shared", "missing"])("cleans up a rejected sign-in file (%s)", async (kind) => {
    const profile = tempDir();
    const { file } = fixture();
    const result = enrollCodexProfile(profile, [], active, async (fd) => {
      const path = `/proc/self/fd/${fd}/auth.json`;
      if (kind === "symlink") symlinkSync(file, path);
      if (kind === "hard link") linkSync(file, path);
      if (kind === "shared") {
        signIn(fd);
        chmodSync(path, 0o644);
      }
    });
    await expect(result).rejects.toMatchObject({ code: "denied" });
    expect(readdirSync(profile)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("opaque test fixture");
    expect(statSync(file).nlink).toBe(1);
  });

  it("removes incomplete credentials and logs on failure or cancellation and allows a retry", async () => {
    const profile = tempDir();
    const run = vi.fn();
    await expect(enrollCodexProfile(profile, [], AbortSignal.abort(), run)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(run).not.toHaveBeenCalled();
    const failed = enrollCodexProfile(profile, [], active, async (fd) => {
      signIn(fd);
      throw new Error("private test output");
    });
    await expect(failed).rejects.toMatchObject({ code: "denied" });
    await expect(failed).rejects.not.toThrow("private test output");
    expect(readdirSync(profile)).toEqual([]);
    const controller = new AbortController();
    const cancelled = enrollCodexProfile(profile, [], controller.signal, async (fd) => {
      signIn(fd);
      controller.abort();
    });
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(readdirSync(profile)).toEqual([]);
    await enrollCodexProfile(profile, [], active, async (fd) => signIn(fd));
    expect(await probe(profile)).toBe("ok");
  });

  it("keeps the directory pinned while Codex replaces the login and accepts native lock sidecars", async () => {
    const { profile, file } = fixture();
    writeFileSync(join(profile, "auth.lock"), "", { mode: 0o644 });
    writeFileSync(join(profile, "auth.json.lock"), "", { mode: 0o600 });
    const original = statSync(profile).ino;
    const fd = await withCodexProfile(profile, [], active, async (fd) => {
      const replacement = join(profile, ".auth-tmp");
      writeFileSync(replacement, "rotated", { mode: 0o600 });
      renameSync(replacement, file);
      expect(statSync(`/proc/self/fd/${fd}/auth.json`).ino).toBe(statSync(file).ino);
      renameSync(profile, `${profile}-moved`);
      fixture(profile);
      expect(fstatSync(fd).ino).toBe(original);
      return fd;
    });
    expect(() => fstatSync(fd)).toThrow(/EBADF/);
    expect(await probe(`${profile}-moved`)).toBe("ok");
  });

  it("refuses concurrent turns across threads and processes, then releases the lease on failure", async () => {
    const { profile } = fixture();
    const failure = new Error("turn failed");
    const result = withCodexProfile(profile, [], active, async () => {
      expect(readdirSync(profile)).toEqual(["auth.json"]);
      const contender = `
        import { withCodexProfile } from "./src/cli/codexProfile.ts";
        try {
          await withCodexProfile(process.argv[1], [], new AbortController().signal, async () => process.exit(1));
        } catch (error) {
          if (error.code !== "busy") throw error;
        }
      `;
      execFileSync(process.execPath, ["--input-type=module", "-e", contender, profile], {
        env: { PRAGMA_CONFIG_DIR: tempDir(), HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME },
        stdio: "ignore",
      });
      const busy = probe(profile);
      await expect(busy).rejects.toMatchObject({ code: "busy" });
      await expect(busy).rejects.toBeInstanceOf(AgentTurnBusyError);
      await expect(busy).rejects.toThrow("Another turn is using this Codex login.");
      await expect(busy).rejects.not.toThrow(config);
      expect(await probe(fixture().profile)).toBe("ok");
      renameSync(profile, `${profile}-moved`);
      await expect(probe(`${profile}-moved`)).rejects.toMatchObject({ code: "busy" });
      throw failure;
    });
    await expect(result).rejects.toBe(failure);
    expect(await probe(`${profile}-moved`)).toBe("ok");
  });

  it("refuses personal, inherited, aliased, Pragma and space-owned directories", async () => {
    const { profile } = fixture();
    const alias = join(tempDir(), "alias");
    symlinkSync(profile, alias);
    const root = tempDir();
    const nested = fixture(join(root, "profile"));
    for (const path of [
      fixture(join(String(process.env.HOME), ".codex")).profile,
      fixture(process.env.CODEX_HOME).profile,
      fixture(join(config, "profile")).profile,
      nested.profile,
      alias,
      join(root, "missing"),
    ]) {
      const result = probe(path, [root]);
      await expect(result).rejects.toThrow();
      await expect(result).rejects.not.toThrow(path);
    }
  });

  it("excludes extra files, aliases, shared permissions and non-regular sidecars", async () => {
    await expect(probe(tempDir())).rejects.toThrow(/Sign in/);
    const { profile, file } = fixture();
    chmodSync(profile, 0o750);
    await expect(probe(profile)).rejects.toThrow();
    chmodSync(profile, 0o700);
    for (const mode of [0o644, 0o400]) {
      chmodSync(file, mode);
      await expect(probe(profile)).rejects.toThrow();
    }
    chmodSync(file, 0o600);
    linkSync(file, join(tempDir(), "other"));
    await expect(probe(profile)).rejects.toThrow();
    const extra = fixture().profile;
    writeFileSync(join(extra, "config.toml"), "");
    await expect(probe(extra)).rejects.toThrow();
    const linked = tempDir();
    symlinkSync(fixture().file, join(linked, "auth.json"));
    await expect(probe(linked)).rejects.toThrow();
    const locks = fixture().profile;
    mkdirSync(join(locks, "auth.lock"));
    await expect(probe(locks)).rejects.toThrow();
    const writable = fixture().profile;
    const lock = join(writable, "auth.json.lock");
    writeFileSync(lock, "");
    chmodSync(lock, 0o666);
    await expect(probe(writable)).rejects.toThrow();
  });

  it("probes only the isolated login with fd 3 and a clean environment", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-only");
    const script = `
      if (process.env.OPENAI_API_KEY || process.env.CODEX_HOME) process.exit(1);
      if (!require("node:fs").fstatSync(3).isDirectory()) process.exit(1);
      if (process.argv.slice(1).join(" ") !== "/bin/codex login status") process.exit(1);
      ${confirmed};
    `;
    await withCodexProfile(fixture().profile, [], active, (fd) =>
      checkCodexLogin(process.execPath, ["-e", script], fd, active),
    );
  });

  it.each([
    'console.log("Logged in using ChatGPT")',
    'console.error("API key configured - private")',
    'console.error("Logged in using ChatGPT ")',
    `${confirmed}; process.exitCode = 1`,
    `${confirmed}; console.error("private")`,
    'console.error("private".repeat(10000)); setInterval(() => {}, 1000)',
  ])("denies ambiguous or failed probes without disclosing output", async (script) => {
    const result = withCodexProfile(fixture().profile, [], active, (fd) =>
      checkCodexLogin(process.execPath, ["-e", script], fd, active),
    );
    await expect(result).rejects.toThrow(/could not confirm/);
    await expect(result).rejects.not.toThrow("private");
  });

  it("cancels before entry or while probing and releases the profile", async () => {
    const { profile } = fixture();
    const run = vi.fn();
    await expect(withCodexProfile(profile, [], AbortSignal.abort(), run)).rejects.toMatchObject({ name: "AbortError" });
    expect(run).not.toHaveBeenCalled();
    const controller = new AbortController();
    const result = withCodexProfile(profile, [], controller.signal, (fd) => {
      const check = checkCodexLogin(process.execPath, ["-e", "setInterval(() => {}, 1000)"], fd, controller.signal);
      controller.abort();
      return check;
    });
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(await probe(profile)).toBe("ok");
  });

  it("suppresses launcher errors and paths when the status check cannot start", async () => {
    const missing = join(tempDir(), "missing");
    const result = withCodexProfile(fixture().profile, [], active, (fd) => checkCodexLogin(missing, [], fd, active));
    await expect(result).rejects.toThrow(/could not confirm/);
    await expect(result).rejects.not.toThrow(missing);
  });
});
