import { existsSync } from "node:fs";
import path from "node:path";
import { type SimpleGit, simpleGit } from "simple-git";
import { loadGlobalConfig, spaceTrust } from "../config/loadConfig.ts";
import type { GitFileEntry, GitStatus } from "../protocol/api.ts";

export class UntrustedSpaceError extends Error {
  constructor() {
    super("Git is off in this space until you trust it.");
  }
}

// Every git command in this module starts here. A repository's own config can
// name programs git runs — core.fsmonitor on `status`, uploadpack and
// sshCommand on `fetch` — so a space that arrived with its `.git` (a zip, a
// synced folder) would run them the moment it opened. A command added below
// that calls simpleGit directly reopens that.
function trustedGit(spaceRoot: string): SimpleGit {
  if (spaceTrust(loadGlobalConfig(), spaceRoot) !== true) throw new UntrustedSpaceError();
  return simpleGit(spaceRoot);
}

// Where git would find its repository from the space, by looking for `.git`
// rather than asking git, since no git command runs before trust — `rev-parse`
// included. Upward, as git searches: a parent folder's repository serves the
// space too, and is the one to name when asking.
function findRepoRoot(spaceRoot: string): string | undefined {
  for (let dir = path.resolve(spaceRoot); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

/** `fetch: false` reads only the working tree and the refs already fetched:
 * what a recount after a local write needs, without a network round trip. */
export async function getGitStatus(spaceRoot: string, { fetch = true }: { fetch?: boolean } = {}): Promise<GitStatus> {
  const repoRoot = findRepoRoot(spaceRoot);
  if (!repoRoot) return { isRepo: false };

  const trust = spaceTrust(loadGlobalConfig(), spaceRoot);
  if (trust !== true) {
    return {
      isRepo: true,
      restricted: true,
      trust: trust === false ? "declined" : "undecided",
      parentRepo: repoRoot === path.resolve(spaceRoot) ? undefined : repoRoot,
    };
  }

  const git = trustedGit(spaceRoot);
  if (!(await git.checkIsRepo())) return { isRepo: false };

  // `git.status()` alone reports ahead/behind against the last-fetched state
  // of the remote-tracking branch, not its current state — so without an
  // explicit fetch first, "behind" silently stays stale until the user
  // happens to pull. Best-effort: no remote configured (or offline) should
  // still return accurate local status rather than fail the whole request.
  if (fetch) {
    try {
      await git.fetch();
    } catch {
      // no remote, or unreachable — fall through with whatever local refs know
    }
  }

  const status = await git.status();
  return {
    isRepo: true,
    branch: status.current,
    ahead: status.ahead,
    behind: status.behind,
    files: status.files.map((file) => ({
      path: file.path,
      statusCode: `${file.index}${file.working_dir}`,
    })),
  };
}

/** Runs a copy of the space's files, again if they changed under it in a way
 * that would leave the copy half done. */
type WholeCopy = (copy: () => Promise<void>) => Promise<void>;

// `add` copies the files into git's index and `commit` takes only what is
// there, so the copy alone has to be whole.
export async function commitAll(
  spaceRoot: string,
  message: string,
  whole: WholeCopy = (copy) => copy(),
): Promise<void> {
  const git = trustedGit(spaceRoot);
  await whole(async () => {
    await git.add(".");
  });
  await git.commit(message);
}

/** What a pull rewrote on disk. A client holding editor buffers over these
 * files has to re-read them or it will write its now-stale copy back over
 * what was just pulled — so the paths are reported rather than discarded,
 * and the caller reloads exactly these instead of everything it has open. */
export interface WorkingTreeChanges {
  changedPaths: string[];
  deletedPaths: string[];
}

// A pull of branches that have both moved stops until git is told how to
// reconcile them, and a default install never is. Unless the user's own
// git says, the pull merges: git's classic answer, and a conflicted merge can
// be finished or aborted where a stopped rebase strands the repository.
async function pullOptions(git: SimpleGit): Promise<string[]> {
  const branch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim();
  for (const key of ["pull.rebase", "pull.ff", `branch.${branch}.rebase`]) {
    if ((await git.getConfig(key)).value !== null) return [];
  }
  return ["--no-rebase"];
}

export async function gitPull(spaceRoot: string): Promise<WorkingTreeChanges> {
  const git = trustedGit(spaceRoot);
  const result = await git.pull(await pullOptions(git));
  // `files` is everything the pull touched, deletions included; the two are
  // split here because a deleted path can't be re-read, only closed.
  const deletedPaths = result.deleted ?? [];
  const deleted = new Set(deletedPaths);
  return {
    changedPaths: (result.files ?? []).filter((file) => !deleted.has(file)),
    deletedPaths,
  };
}

export async function gitPush(spaceRoot: string): Promise<void> {
  await trustedGit(spaceRoot).push();
}

// First char of a two-char status code is the index status, second is the
// working-tree status (see GitFileEntry). "??" is the one exception, used
// for untracked files rather than a per-column code.
function describeChange(statusCode: string): "add" | "delete" | "rename" | "update" {
  if (statusCode === "??") return "add";
  const [indexStatus, workingDirStatus] = statusCode;
  const code = indexStatus !== " " ? indexStatus : workingDirStatus;
  switch (code) {
    case "A":
      return "add";
    case "D":
      return "delete";
    case "R":
      return "rename";
    default:
      return "update";
  }
}

// How someone reading the history later tells Sync's commits from typed ones,
// so these words never change with the app's language. They are a contract:
// see docs/protocol.md's Sync commits section.
const SYNC_MESSAGE_START = "Space sync: ";

/** Heuristic (non-LLM) commit message, e.g. "Space sync: update notes/todo.md"
 * or "Space sync: add 2 files, update 1 file". */
export function generateCommitMessage(files: GitFileEntry[]): string {
  if (files.length === 1) return `${SYNC_MESSAGE_START}${describeChange(files[0].statusCode)} ${files[0].path}`;

  const counts = new Map<string, number>();
  for (const file of files) {
    const change = describeChange(file.statusCode);
    counts.set(change, (counts.get(change) ?? 0) + 1);
  }

  const changes = [...counts].map(([change, count]) => `${change} ${count} file${count === 1 ? "" : "s"}`);
  return SYNC_MESSAGE_START + changes.join(", ");
}

/** Commit-all (if dirty) → pull → push, in one step, for the primary "Sync" action. */
export async function syncAll(
  spaceRoot: string,
  whole?: WholeCopy,
): Promise<WorkingTreeChanges & { status: GitStatus }> {
  const status = await getGitStatus(spaceRoot);
  if (!status.isRepo) return { status, changedPaths: [], deletedPaths: [] };
  if (status.restricted) throw new UntrustedSpaceError();

  if (status.files.length > 0) {
    await commitAll(spaceRoot, generateCommitMessage(status.files), whole);
  }

  const pulled = await gitPull(spaceRoot);
  await gitPush(spaceRoot);

  return { ...pulled, status: await getGitStatus(spaceRoot) };
}
