// Code marked TODO(x.y.z) is due to be removed by that release. Run by
// `npm version`, before it commits or tags, so no release ships past one.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MARK = /TODO\((\d+)\.(\d+)\.(\d+)\)/g;

const numbers = (version: string) => version.split(/[-+]/)[0].split(".").map(Number);

function atOrBefore(due: number[], version: number[]): boolean {
  const at = due.findIndex((part, index) => part !== version[index]);
  return at === -1 || due[at] < version[at];
}

/** The `file:line` of every removal in `files` due by `version`. */
export function dueRemovals(files: Iterable<readonly [path: string, text: string]>, version: string): string[] {
  const release = numbers(version);
  const due: string[] = [];
  for (const [path, text] of files)
    text.split("\n").forEach((line, index) => {
      if ([...line.matchAll(MARK)].some(([, ...parts]) => atOrBefore(parts.map(Number), release)))
        due.push(`${path}:${index + 1}`);
    });
  return due;
}

function trackedFilesWithMarks(): [string, string][] {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  try {
    const paths = git("grep", "-lzIE", "TODO\\([0-9]+\\.[0-9]+\\.[0-9]+\\)").split("\0").filter(Boolean);
    return paths.map((path) => [path, readFileSync(path, "utf8")]);
  } catch (error) {
    // git grep exits with 1 when nothing matches.
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
}

if (import.meta.main) {
  const version = process.env.npm_new_version;
  if (!version) throw new Error("Run by `npm version`, which says the new version");
  const due = dueRemovals(trackedFilesWithMarks(), version);
  if (due.length) {
    console.error(`Can't release ${version}. Due for removal:\n${due.map((at) => `  ${at}`).join("\n")}`);
    process.exitCode = 1;
  }
}
