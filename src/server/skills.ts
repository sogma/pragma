// The space's skills: the folders under `.agents/skills/` at its root, each
// holding a SKILL.md (src/protocol/skills.ts). Every check starts at the
// space root, so a linked `.agents/` or `skills/` is refused as any link
// below a root is, and nothing else under `.agents/` is listed or read.
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AGENTS_FOLDER, formatSkillAddress, parseSkillAddress, SKILLS_FOLDER } from "../protocol/agentsAddress.ts";
import type { SkillEntry, SkillFileEntry, TrashEntry } from "../protocol/api.ts";
import { entryNameKey, isHiddenName } from "../protocol/entryName.ts";
import { editFrontmatter, readFrontmatter } from "../protocol/frontmatter.ts";
import { hasMetadataBlock } from "../protocol/metadata.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import {
  readSkillHead,
  SKILL_DESCRIPTION_MAX,
  SKILL_FILE,
  type SkillHead,
  skillNameProblem,
} from "../protocol/skills.ts";
import { isMarkdownFile } from "../protocol/types.ts";
import { hiddenBelow, linkBelow } from "./entryOnDisk.ts";
import { moveSkillHistory, writeDocument } from "./history.ts";
import { moveEntryToTrash, trashEntryPath } from "./spaceFiles.ts";
import { recordWrite } from "./writtenPaths.ts";

/** The most files a skill lists: as many as the MCP skills extension
 * serves of one. */
export const SKILL_FILES_MAX = 512;

export interface SkillsOnDisk {
  version: string;
  linked?: string;
  skills: SkillEntry[];
}

interface WalkedSkill {
  folder: string;
  dir: string;
  files: { path: string; stats: Stats }[];
  more: boolean;
}

interface Walked {
  linked?: string;
  skills: WalkedSkill[];
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** The skills as the Skills section lists them, privacy and problems
 * included, with the version they were read at. */
export async function listSkills(spaceRoot: string): Promise<SkillsOnDisk> {
  const walked = await walkSkills(spaceRoot);
  return {
    version: versionOf(walked),
    ...(walked.linked !== undefined && { linked: walked.linked }),
    skills: await Promise.all(walked.skills.map(readSkill)),
  };
}

/** What every skill's files are now, by name, time and size, without
 * reading any: cheap enough for the page to ask with each look for changes. */
export async function skillsVersion(spaceRoot: string): Promise<string> {
  return versionOf(await walkSkills(spaceRoot));
}

async function walkSkills(spaceRoot: string): Promise<Walked> {
  const dir = path.join(spaceRoot, AGENTS_FOLDER, SKILLS_FOLDER);
  const linked = linkBelow(spaceRoot, dir);
  if (linked !== undefined) return { linked, skills: [] };
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const folders = entries
    .filter((entry) => entry.isDirectory() && !isHiddenName(entry.name))
    .map((entry) => entry.name);
  return {
    skills: await Promise.all(
      folders
        .sort(byName)
        .map(async (folder) => ({ folder, dir: path.join(dir, folder), ...(await filesOf(path.join(dir, folder))) })),
    ),
  };
}

// A link inside a skill is left out as a link anywhere below a root is, and
// a hidden entry as everywhere.
async function filesOf(skillDir: string): Promise<{ files: WalkedSkill["files"]; more: boolean }> {
  const files: WalkedSkill["files"] = [];
  let more = false;
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => byName(a.name, b.name))) {
      if (more) return;
      if (isHiddenName(entry.name)) continue;
      const inside = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(absolute, inside);
      else if (entry.isFile()) {
        if (files.length === SKILL_FILES_MAX) more = true;
        else {
          const stats = await lstat(absolute).catch(() => undefined);
          if (stats) files.push({ path: inside, stats });
        }
      }
    }
  };
  await walk(skillDir, "");
  files.sort((a, b) => (a.path === SKILL_FILE ? -1 : b.path === SKILL_FILE ? 1 : byName(a.path, b.path)));
  return { files, more };
}

function versionOf(walked: Walked): string {
  const lines = walked.linked === undefined ? [] : [`linked\t${walked.linked}`];
  for (const skill of walked.skills) {
    lines.push(`${skill.folder}/`);
    for (const file of skill.files)
      lines.push(`${skill.folder}/${file.path}\t${file.stats.mtimeMs}\t${file.stats.size}`);
  }
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

// Only a file whose kind can be marked private is read to find out: a
// Markdown document by its frontmatter, a Table, Flow or Class by its
// metadata (src/protocol/privacy.ts).
async function readSkill(skill: WalkedSkill): Promise<SkillEntry> {
  let head: SkillHead = { problems: [`It has no ${SKILL_FILE}`] };
  let kept = false;
  const files: SkillFileEntry[] = [];
  for (const file of skill.files) {
    const entry: SkillFileEntry = { path: file.path };
    if (isMarkdownFile(file.path) || hasMetadataBlock(file.path)) {
      const content = await readFile(path.join(skill.dir, ...file.path.split("/")), "utf8").catch(() => undefined);
      if (file.path === SKILL_FILE) {
        head =
          content === undefined
            ? { problems: [`Its ${SKILL_FILE} can't be read`] }
            : readSkillHead(skill.folder, content);
        kept = content === undefined || isPrivateContent(file.path, content);
      } else if (content === undefined || isPrivateContent(file.path, content)) entry.private = true;
    }
    files.push(entry);
  }
  const problems = skill.more
    ? [...head.problems, `It has more than ${SKILL_FILES_MAX} files, and only that many are listed`]
    : head.problems;
  return {
    folder: skill.folder,
    ...(head.name !== undefined && { name: head.name }),
    ...(head.description !== undefined && { description: head.description }),
    problems,
    private: kept,
    files,
  };
}

/** A request about a skill the space can't take, worded for the writer. */
export class SkillRequestError extends Error {
  readonly status: 400 | 404 | 409;
  constructor(message: string, status: 400 | 404 | 409 = 400) {
    super(message);
    this.status = status;
  }
}

const skillsDir = (spaceRoot: string) => path.join(spaceRoot, AGENTS_FOLDER, SKILLS_FOLDER);

function refuseLink(spaceRoot: string, absolute: string): void {
  const linked = linkBelow(spaceRoot, absolute);
  if (linked !== undefined) throw new SkillRequestError(`${linked} is a link, which Pragma doesn't follow`);
}

/** Where on disk the skill file `address` names is, for a tab to read and
 * save: a Markdown file, reached through no link and no hidden name. */
export function skillFilePath(spaceRoot: string, address: string): string {
  let inside: string;
  let skill: string;
  try {
    ({ skill, path: inside } = parseSkillAddress(address));
  } catch (error) {
    throw new SkillRequestError(error instanceof Error ? error.message : String(error));
  }
  if (!isMarkdownFile(inside)) throw new SkillRequestError("Only a skill's Markdown files open in a tab");
  const filePath = path.join(skillsDir(spaceRoot), skill, ...inside.split("/"));
  // The link first: the hidden check reads names on disk, through a link.
  refuseLink(spaceRoot, filePath);
  if (hiddenBelow(skillsDir(spaceRoot), filePath)) throw new SkillRequestError(`"${address}" names a hidden entry`);
  return filePath;
}

/** Why `description` can't describe a skill, or undefined when it can. */
export function skillDescriptionProblem(description: string): string | undefined {
  if (!description.trim()) return "A skill needs a description: what it does and when to use it";
  if (description.trim().length > SKILL_DESCRIPTION_MAX) {
    return `A description runs to ${SKILL_DESCRIPTION_MAX.toLocaleString("en-US")} characters at most`;
  }
  return undefined;
}

/** Makes a skill: its folder and a SKILL.md holding the format's two fields,
 * named as written for the request's response. Refuses a name a skill folder
 * already has, folded as entry names are, and a linked `.agents` or `skills`. */
export async function createSkill(
  spaceRoot: string,
  name: string,
  description: string,
): Promise<{ address: string; filePath: string }> {
  const problem = skillNameProblem(name) ?? skillDescriptionProblem(description);
  if (problem) throw new SkillRequestError(problem);
  const dir = path.join(skillsDir(spaceRoot), name);
  refuseLink(spaceRoot, dir);
  await refuseTaken(spaceRoot, name);
  const filePath = path.join(dir, SKILL_FILE);
  const address = formatSkillAddress(name, SKILL_FILE);
  recordWrite(address, filePath);
  await mkdir(dir, { recursive: true });
  const content = editFrontmatter("", { name, description: description.trim() });
  await writeFile(filePath, content, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "EEXIST" ? new SkillRequestError(`A skill named “${name}” is already here`, 409) : error;
  });
  return { address, filePath };
}

// A name a skill folder already has, folded as entry names are; `except` is
// the folder being renamed, which may take its own name in another case.
async function refuseTaken(spaceRoot: string, name: string, except?: string): Promise<void> {
  const taken = (await readdir(skillsDir(spaceRoot)).catch((): string[] => [])).find(
    (folder) => folder !== except && entryNameKey(folder) === entryNameKey(name),
  );
  if (taken !== undefined) throw new SkillRequestError(`A skill named “${taken}” is already here`, 409);
}

// A listed skill's folder by its name on disk, which may break the name rule:
// a rename is how such a skill is mended.
async function skillFolder(spaceRoot: string, folder: unknown): Promise<string> {
  if (typeof folder !== "string" || segmentRefused(folder))
    throw new SkillRequestError("A skill is named by its folder");
  const dir = path.join(skillsDir(spaceRoot), folder);
  refuseLink(spaceRoot, dir);
  if (!(await lstat(dir).catch(() => undefined))?.isDirectory()) {
    throw new SkillRequestError(`No skill “${folder}” is here`, 404);
  }
  return dir;
}

const segmentRefused = (name: string) =>
  !name || name === "." || name === ".." || isHiddenName(name) || /[/\\]/.test(name);

// SKILL.md's text with `name` set, read before anything moves, so a
// frontmatter that doesn't read stops a rename whole. Undefined when the
// skill has no SKILL.md or already says `name`.
async function renamedHead(spaceRoot: string, dir: string, name: string): Promise<string | undefined> {
  const file = path.join(dir, SKILL_FILE);
  refuseLink(spaceRoot, file);
  const content = await readFile(file, "utf8").catch(() => undefined);
  if (content === undefined) return undefined;
  const { data, error } = readFrontmatter(content);
  if (error !== undefined) {
    throw new SkillRequestError(`Its ${SKILL_FILE}'s frontmatter doesn't read, so its name can't follow: ${error}`);
  }
  const renamed = editFrontmatter(content, { ...data, name });
  return renamed === content ? undefined : renamed;
}

/** Renames a skill: its folder moves to `to` and its SKILL.md's `name` is set
 * to match, the versions of its files following it. */
export async function renameSkill(spaceRoot: string, from: string, to: string): Promise<void> {
  const problem = skillNameProblem(to);
  if (problem) throw new SkillRequestError(problem);
  const fromDir = await skillFolder(spaceRoot, from);
  const toDir = path.join(skillsDir(spaceRoot), to);
  refuseLink(spaceRoot, toDir);
  await refuseTaken(spaceRoot, to, from);
  const head = await renamedHead(spaceRoot, fromDir, to);
  if (from !== to) {
    recordWrite(formatSkillAddress(from), fromDir);
    recordWrite(formatSkillAddress(to), toDir);
    await rename(fromDir, toDir);
    await moveSkillHistory(spaceRoot, formatSkillAddress(from), formatSkillAddress(to));
  }
  if (head !== undefined) await writeDocument(spaceRoot, path.join(toDir, SKILL_FILE), head, { source: "edit" });
}

/** Moves a skill into the space's `.trash/`, or removes it for good when
 * `trash` is false. */
export async function deleteSkill(spaceRoot: string, folder: string, trash: boolean): Promise<void> {
  const dir = await skillFolder(spaceRoot, folder);
  recordWrite(formatSkillAddress(folder), dir);
  if (trash) await moveEntryToTrash(spaceRoot, dir);
  else await rm(dir, { recursive: true });
}

/** Whether a trash entry is a skill: a folder, not a link, holding a
 * SKILL.md file, with the name its frontmatter gives. */
export async function trashedSkill(spaceRoot: string, entry: TrashEntry): Promise<TrashEntry["skill"]> {
  if (entry.type !== "directory") return undefined;
  const dir = trashEntryPath(spaceRoot, entry.name);
  if (!(await lstat(dir).catch(() => undefined))?.isDirectory()) return undefined;
  const file = path.join(dir, SKILL_FILE);
  if (!(await lstat(file).catch(() => undefined))?.isFile()) return undefined;
  const { data } = readFrontmatter(await readFile(file, "utf8").catch(() => ""));
  const name = typeof data.name === "string" ? data.name.trim() : "";
  return name ? { name } : {};
}

/** Puts a skill from the trash back among the skills as `name`, its
 * SKILL.md's `name` set to match unless its frontmatter doesn't read, which
 * the section then marks for repair. */
export async function restoreSkill(spaceRoot: string, entry: string, name: string): Promise<{ address: string }> {
  const problem = skillNameProblem(name);
  if (problem) throw new SkillRequestError(problem);
  const source = trashEntryPath(spaceRoot, entry);
  if ((await trashedSkill(spaceRoot, { name: entry, type: "directory" })) === undefined) {
    throw new SkillRequestError(`“${entry}” in the trash is no skill: it holds no ${SKILL_FILE}`);
  }
  const dir = path.join(skillsDir(spaceRoot), name);
  refuseLink(spaceRoot, dir);
  await refuseTaken(spaceRoot, name);
  const head = await renamedHead(spaceRoot, source, name).catch((error: unknown) => {
    if (error instanceof SkillRequestError) return undefined;
    throw error;
  });
  recordWrite(formatSkillAddress(name), dir);
  await mkdir(skillsDir(spaceRoot), { recursive: true });
  await rename(source, dir);
  if (head !== undefined) await writeDocument(spaceRoot, path.join(dir, SKILL_FILE), head, { source: "edit" });
  return { address: formatSkillAddress(name, SKILL_FILE) };
}
