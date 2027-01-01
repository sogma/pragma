import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSpaceId, loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  commitAll,
  generateCommitMessage,
  getGitStatus,
  gitPull,
  gitPush,
  syncAll,
  UntrustedSpaceError,
} from "../../src/server/gitHandler.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

// A repository's own config naming programs git runs — the attack the trust
// gate exists for. Each payload leaves a marker file if git ever ran it.
let root: string;

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "ignore" });
}

function message(repo: string, ref = "HEAD"): string {
  return execFileSync("git", ["log", "-1", "--format=%B", ref], { cwd: repo, encoding: "utf8" }).trim();
}

// A committed repository at `repoDir` whose config runs a marker-writing
// program on `status` (fsmonitor) and on `fetch` (a local remote's uploadpack).
function hostileRepo(repoDir: string): string {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, "init", "-q");
  writeFileSync(path.join(repoDir, "a.md"), "hi\n");
  git(repoDir, "add", ".");
  git(repoDir, "commit", "-qm", "init");
  const marker = path.join(root, "PWNED");
  const remote = path.join(root, `${path.basename(repoDir)}-remote`);
  mkdirSync(remote);
  git(remote, "init", "-q");
  git(repoDir, "remote", "add", "origin", remote);
  git(repoDir, "config", "core.fsmonitor", `touch '${marker}'; false`);
  git(repoDir, "config", "remote.origin.uploadpack", `sh -c "touch '${marker}'"; git-upload-pack`);
  return marker;
}

function register(space: string, trusted?: boolean): void {
  const config = rememberSpace(loadGlobalConfig(), space);
  const id = findSpaceId(config, space) as string;
  saveGlobalConfig({ ...config, spaces: { ...config.spaces, [id]: { ...config.spaces?.[id], path: space, trusted } } });
}

describe("git trust gate", () => {
  // Git reads no one's own config here, or a contributor's `pull.rebase` would
  // change what a pull does. simple-git drops GIT_CONFIG_GLOBAL from the
  // environment it passes on, but keeps HOME.
  const home = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };

  beforeEach(() => {
    isolateConfig();
    root = tempDir("pragma-git-");
    process.env.HOME = root;
    process.env.XDG_CONFIG_HOME = root;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(home)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("runs no git in a space nobody has trusted, and says it was never asked", async () => {
    const space = path.join(root, "space");
    const marker = hostileRepo(space);
    register(space);

    expect(await getGitStatus(space)).toEqual({ isRepo: true, restricted: true, trust: "undecided" });
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses every git action in an untrusted space before git runs", async () => {
    const space = path.join(root, "space");
    const marker = hostileRepo(space);
    register(space, false);

    await expect(commitAll(space, "x")).rejects.toBeInstanceOf(UntrustedSpaceError);
    await expect(gitPull(space)).rejects.toBeInstanceOf(UntrustedSpaceError);
    await expect(gitPush(space)).rejects.toBeInstanceOf(UntrustedSpaceError);
    await expect(syncAll(space)).rejects.toBeInstanceOf(UntrustedSpaceError);
    expect(existsSync(marker)).toBe(false);
  });

  it("reports a declined space as declined, and an unregistered one as never asked", async () => {
    const declined = path.join(root, "declined");
    const loose = path.join(root, "loose");
    hostileRepo(declined);
    hostileRepo(loose);
    register(declined, false);

    expect(await getGitStatus(declined)).toMatchObject({ restricted: true, trust: "declined" });
    expect(await getGitStatus(loose)).toMatchObject({ restricted: true, trust: "undecided" });
  });

  it("finds a repository above the space without running git, and names it", async () => {
    const repo = path.join(root, "outer");
    const marker = hostileRepo(repo);
    const space = path.join(repo, "notes");
    mkdirSync(space);
    register(space);

    expect(await getGitStatus(space)).toEqual({ isRepo: true, restricted: true, trust: "undecided", parentRepo: repo });
    expect(existsSync(marker)).toBe(false);
  });

  it("reports a folder with no repository anywhere above it as not a repo", async () => {
    const space = path.join(root, "plain");
    mkdirSync(space);
    register(space, true);

    expect(await getGitStatus(space)).toEqual({ isRepo: false });
  });

  it("runs git once the space is trusted", async () => {
    const space = path.join(root, "space");
    mkdirSync(space);
    git(space, "init", "-q", "-b", "main");
    writeFileSync(path.join(space, "a.md"), "hi\n");
    register(space, true);

    expect(await getGitStatus(space)).toMatchObject({
      isRepo: true,
      branch: "main",
      files: [{ path: "a.md", statusCode: "??" }],
    });
  });

  function cloneSpace() {
    const remote = path.join(root, "remote.git");
    const space = path.join(root, "space");
    git(root, "init", "-q", "--bare", "-b", "main", remote);
    git(root, "clone", "-q", "-c", "user.name=t", "-c", "user.email=t@t", remote, space);
    register(space, true);
    return { remote, space };
  }

  function behindSpace() {
    const { remote, space } = cloneSpace();
    git(space, "commit", "-q", "--allow-empty", "-m", "init");
    git(space, "push", "-q", "-u", "origin", "main");
    const elsewhere = path.join(root, "elsewhere");
    git(root, "clone", "-q", remote, elsewhere);
    writeFileSync(path.join(elsewhere, "b.md"), "there\n");
    git(elsewhere, "add", ".");
    git(elsewhere, "commit", "-qm", "from elsewhere");
    git(elsewhere, "push", "-q");
    return space;
  }

  it("reads the last fetched refs, then reports the new file on pull", async () => {
    const space = behindSpace();
    expect(await getGitStatus(space, { fetch: false })).toMatchObject({ behind: 0 });
    expect(await getGitStatus(space)).toMatchObject({ behind: 1 });
    expect(await gitPull(space)).toEqual({ changedPaths: ["b.md"], deletedPaths: [] });
    expect(existsSync(path.join(space, "b.md"))).toBe(true);
  });

  it("syncs an edit, an addition and a deletion together", async () => {
    const { remote, space } = cloneSpace();
    writeFileSync(path.join(space, "a.md"), "old");
    writeFileSync(path.join(space, "b.md"), "there");
    await commitAll(space, "init");
    git(space, "push", "-q", "-u", "origin", "main");

    rmSync(path.join(space, "a.md"));
    writeFileSync(path.join(space, "b.md"), "changed");
    writeFileSync(path.join(space, "c.md"), "here");
    const { status } = await syncAll(space);

    const elsewhere = path.join(root, "elsewhere");
    git(root, "clone", "-q", remote, elsewhere);
    expect(existsSync(path.join(elsewhere, "a.md"))).toBe(false);
    expect(readFileSync(path.join(elsewhere, "b.md"), "utf8")).toBe("changed");
    expect(readFileSync(path.join(elsewhere, "c.md"), "utf8")).toBe("here");
    const summary = message(elsewhere);
    expect(summary).toMatch(/^Space sync: /);
    expect(summary.slice("Space sync: ".length).split(", ").sort()).toEqual([
      "add 1 file",
      "delete 1 file",
      "update 1 file",
    ]);
    expect(status).toMatchObject({ isRepo: true, ahead: 0, behind: 0, files: [] });
  });

  // A trusted space with a commit of its own while its remote gained another.
  function divergedSpace(): string {
    const space = behindSpace();
    writeFileSync(path.join(space, "c.md"), "here\n");
    git(space, "add", ".");
    git(space, "commit", "-qm", "from here");
    return space;
  }

  const merges = (space: string): string =>
    execFileSync("git", ["rev-list", "--merges", "--count", "HEAD"], { cwd: space, encoding: "utf8" }).trim();

  it("syncs a clean tree by merging diverged branches and pushing when Git has no pull preference", async () => {
    const space = divergedSpace();

    expect(await syncAll(space)).toMatchObject({
      changedPaths: ["b.md"],
      deletedPaths: [],
      status: { ahead: 0, behind: 0, files: [] },
    });
    expect(merges(space)).toBe("1");
  });

  it("reconciles as the space's own git says, rebasing for pull.rebase", async () => {
    const space = divergedSpace();
    git(space, "config", "pull.rebase", "true");

    await gitPull(space);
    expect(merges(space)).toBe("0");
    expect(existsSync(path.join(space, "b.md"))).toBe(true);
  });

  it("syncs a rename under its new path and leaves a typed commit message as written", async () => {
    const { remote, space } = cloneSpace();

    writeFileSync(path.join(space, "a.md"), "one\n");
    await commitAll(space, "My own words");
    git(space, "push", "-q", "-u", "origin", "main");
    git(space, "mv", "a.md", "d.md");
    await syncAll(space);

    expect(message(remote)).toBe("Space sync: rename d.md");
    expect(message(remote, "HEAD^")).toBe("My own words");
  });
});

describe("Sync commit messages", () => {
  it.each([
    ["??", "add"],
    ["A ", "add"],
    [" M", "update"],
    ["M ", "update"],
    ["R ", "rename"],
    [" D", "delete"],
    ["D ", "delete"],
  ])("describes status '%s' as %s with the file path", (statusCode, action) => {
    expect(generateCommitMessage([{ path: "notes/a.md", statusCode }])).toBe(`Space sync: ${action} notes/a.md`);
  });

  it("counts files by action, in either order", () => {
    const message = generateCommitMessage([
      { path: "b.md", statusCode: " M" },
      { path: "c.md", statusCode: "M " },
      { path: "e.md", statusCode: "??" },
    ]);
    expect(["Space sync: update 2 files, add 1 file", "Space sync: add 1 file, update 2 files"]).toContain(message);
  });
});
