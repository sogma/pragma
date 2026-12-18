// The space's skills: the folders under `.agents/skills/` at its root, each
// holding a SKILL.md (src/protocol/skills.ts). Every check starts at the
// space root, so a linked `.agents/` or `skills/` is refused as any link
// below a root is, and nothing else under `.agents/` is listed or read.
//
// The user's own skills (src/server/userSkills.ts) are listed beside them and
// only read. That folder is no root, and people link it or each skill in it
// to another tool's, so those two levels are followed; a link inside a skill
// is left out as in the space.

import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatSkillAddress, parseSkillAddress, type SkillAddress } from "../protocol/agentsAddress.ts";
import type { SkillEntry, SkillFileEntry, TrashEntry } from "../protocol/api.ts";
import { entryNameKey, illegalEntryNameReason, isHiddenName } from "../protocol/entryName.ts";
import { editFrontmatter, readFrontmatter } from "../protocol/frontmatter.ts";
import { hasMetadataBlock } from "../protocol/metadata.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import {
  readSkillHead,
  SKILL_DESCRIPTION_MAX,
  SKILL_FILE,
  SKILL_FILES_MAX,
  SKILL_IMPORT_BYTES_MAX,
  type SkillHead,
  skillNameProblem,
} from "../protocol/skills.ts";
import { isMarkdownFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { hiddenBelow, linkBelow } from "./entryOnDisk.ts";
import { forgetEntry } from "./forgetEntry.ts";
import { carryHistoryIntoSkill, moveHistory, writeDocument } from "./history.ts";
import { isSpaceTarget, resolveRootedPath, spaceSkillsFolder } from "./rootedFiles.ts";
import { resolveSiteForPath } from "./sites.ts";
import { moveEntryToTrash, trashEntryPath } from "./spaceFiles.ts";
import { userSkillsFolder } from "./userSkills.ts";
import { recordWrite } from "./writtenPaths.ts";

export interface SkillsOnDisk {
  version: string;
  linked?: string;
  skills: SkillEntry[];
  /** The user's own, while the setting is on. */
  user?: SkillEntry[];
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
 * included, with the version they were read at: the space's, and the
 * user's own while the setting is on. */
export async function listSkills(spaceRoot: string): Promise<SkillsOnDisk> {
  const [walked, user] = await Promise.all([walkSkills(spaceRoot), walkUserSkills()]);
  return {
    version: bothVersions(walked, user),
    ...(walked.linked !== undefined && { linked: walked.linked }),
    skills: await Promise.all(walked.skills.map(readSkill)),
    ...(user && { user: await Promise.all(user.skills.map(readSkill)) }),
  };
}

/** What every skill's files are now, by name, time and size, without
 * reading any: cheap enough for the page to ask with each look for changes. */
export async function skillsVersion(spaceRoot: string): Promise<string> {
  const [walked, user] = await Promise.all([walkSkills(spaceRoot), walkUserSkills()]);
  return bothVersions(walked, user);
}

// The setting is in it too: turning it on with the folder still empty
// changes what the section shows.
function bothVersions(space: Walked, user: Walked | undefined): string {
  return user ? `${versionOf(space)}.${versionOf(user)}` : versionOf(space);
}

async function walkSkills(spaceRoot: string): Promise<Walked> {
  const dir = spaceSkillsFolder(spaceRoot);
  const linked = linkBelow(spaceRoot, dir);
  if (linked !== undefined) return { linked, skills: [] };
  return walkFolders(dir, false);
}

async function walkUserSkills(): Promise<Walked | undefined> {
  const dir = userSkillsFolder();
  return dir === undefined ? undefined : walkFolders(dir, true);
}

// A skill folder that is a link counts only where `followLinks` says so.
async function walkFolders(dir: string, followLinks: boolean): Promise<Walked> {
  const entries = await contentFiles.list(dir).catch(() => []);
  const isFolder = async (entry: (typeof entries)[number]) =>
    entry.isDirectory() ||
    (followLinks &&
      entry.isSymbolicLink() &&
      ((await contentFiles.stat(contentFiles.path(dir, entry.name)).catch(() => undefined))?.isDirectory() ?? false));
  const kept = await Promise.all(entries.map(async (entry) => !isHiddenName(entry.name) && (await isFolder(entry))));
  const folders = entries.filter((_, index) => kept[index]).map((entry) => entry.name);
  return {
    skills: await Promise.all(
      folders.sort(byName).map(async (folder) => ({
        folder,
        dir: contentFiles.path(dir, folder),
        ...(await filesOf(contentFiles.path(dir, folder))),
      })),
    ),
  };
}

// A link inside a skill is left out as a link anywhere below a root is, and
// a hidden entry as everywhere.
async function filesOf(skillDir: string): Promise<{ files: WalkedSkill["files"]; more: boolean }> {
  const files: WalkedSkill["files"] = [];
  let more = false;
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await contentFiles.list(dir).catch(() => []);
    for (const entry of entries.sort((a, b) => byName(a.name, b.name))) {
      if (more) return;
      if (isHiddenName(entry.name)) continue;
      const inside = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = contentFiles.path(dir, entry.name);
      if (entry.isDirectory()) await walk(absolute, inside);
      else if (entry.isFile()) {
        if (files.length === SKILL_FILES_MAX) more = true;
        else {
          const stats = await contentFiles.lstat(absolute).catch(() => undefined);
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
// Markdown document by its frontmatter, a Table, Flow, Class or Canvas by
// its metadata (src/protocol/privacy.ts).
async function readSkill(skill: WalkedSkill): Promise<SkillEntry> {
  let head: SkillHead = { problems: [`It has no ${SKILL_FILE}`] };
  let kept = false;
  const files: SkillFileEntry[] = [];
  for (const file of skill.files) {
    const entry: SkillFileEntry = { path: file.path };
    if (isMarkdownFile(file.path) || hasMetadataBlock(file.path)) {
      const content = await contentFiles.readText(contentFiles.path(skill.dir, file.path)).catch(() => undefined);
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

/** A request about a skill the space can't take, worded for the user. */
export class SkillRequestError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  constructor(message: string, status: 400 | 403 | 404 | 409 = 400) {
    super(message);
    this.status = status;
  }
}

function refuseLink(spaceRoot: string, absolute: string): void {
  const linked = linkBelow(spaceRoot, absolute);
  if (linked !== undefined) throw new SkillRequestError(`${linked} is a link, which Pragma doesn't follow`);
}

function parsedSkillAddress(address: string): SkillAddress {
  try {
    return parseSkillAddress(address);
  } catch (error) {
    throw new SkillRequestError(error instanceof Error ? error.message : String(error));
  }
}

function entryOnDisk(spaceRoot: string, address: string, { skill, path: inside, user }: SkillAddress): string {
  const dir = user ? userSkillsFolder() : spaceSkillsFolder(spaceRoot);
  if (dir === undefined) throw new SkillRequestError("User skills are off in Settings", 404);
  const entryPath = contentFiles.path(dir, skill, inside);
  // The link first: the hidden check reads names on disk, through a link.
  refuseLink(user ? contentFiles.path(dir, skill) : spaceRoot, entryPath);
  if (hiddenBelow(dir, entryPath)) throw new SkillRequestError(`"${address}" names a hidden entry`);
  return entryPath;
}

/** Where on disk the skill, or the file in it, that `address` names is,
 * there or not: reached through no link and no hidden name. */
export function skillEntryPath(spaceRoot: string, address: string): string {
  return entryOnDisk(spaceRoot, address, parsedSkillAddress(address));
}

/** The same for a skill file a tab reads and, unless it is a user skill's,
 * saves: a Markdown file. */
export function skillFilePath(spaceRoot: string, address: string, access: "read" | "write" = "read"): string {
  const parsed = parsedSkillAddress(address);
  if (!isMarkdownFile(parsed.path)) throw new SkillRequestError("Only a skill's Markdown files open in a tab");
  if (parsed.user && access === "write") throw new SkillRequestError("A user skill is only read in Pragma", 403);
  return entryOnDisk(spaceRoot, address, parsed);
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
  const dir = contentFiles.path(spaceSkillsFolder(spaceRoot), name);
  refuseLink(spaceRoot, dir);
  await refuseTaken(spaceRoot, name);
  const filePath = contentFiles.path(dir, SKILL_FILE);
  const address = formatSkillAddress(name, SKILL_FILE);
  recordWrite(address, filePath);
  await mkdir(dir, { recursive: true });
  const content = editFrontmatter("", { name, description: description.trim() });
  await writeFile(filePath, content, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "EEXIST" ? new SkillRequestError(`A skill named “${name}” is already here`, 409) : error;
  });
  return { address, filePath };
}

/** Makes the Markdown file `address` names in a space skill, never over one
 * that is there. A skill that isn't there starts with its SKILL.md, whose
 * frontmatter must name it and say when to use it; any other file goes in a
 * skill that is there. */
export async function addSkillFile(
  spaceRoot: string,
  address: string,
  content: string,
): Promise<{ address: string; filePath: string }> {
  const filePath = skillFilePath(spaceRoot, address, "write");
  const { skill, path: inside } = parseSkillAddress(address);
  const dir = contentFiles.path(spaceSkillsFolder(spaceRoot), skill);
  if (!(await contentFiles.lstat(dir).catch(() => undefined))?.isDirectory()) {
    if (inside !== SKILL_FILE) {
      throw new SkillRequestError(`No skill “${skill}” is here: a new skill starts with its ${SKILL_FILE}`, 404);
    }
    const problem = skillNameProblem(skill) ?? readSkillHead(skill, content).problems[0];
    if (problem) throw new SkillRequestError(problem);
    await refuseTaken(spaceRoot, skill);
  }
  const parent = path.dirname(filePath);
  const taken = (await contentFiles.names(parent).catch((): string[] => [])).find(
    (entry) => entryNameKey(entry) === entryNameKey(path.basename(filePath)),
  );
  if (taken !== undefined) throw new SkillRequestError(`“${taken}” is already in the skill`, 409);
  const written = formatSkillAddress(skill, inside);
  recordWrite(written, filePath);
  await mkdir(parent, { recursive: true });
  await writeFile(filePath, content, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "EEXIST" ? new SkillRequestError(`“${written}” is already there`, 409) : error;
  });
  return { address: written, filePath };
}

// A name a skill folder already has, folded as entry names are; `except` is
// the folder being renamed, which may take its own name in another case.
async function refuseTaken(spaceRoot: string, name: string, except?: string): Promise<void> {
  const taken = (await contentFiles.names(spaceSkillsFolder(spaceRoot)).catch((): string[] => [])).find(
    (folder) => folder !== except && entryNameKey(folder) === entryNameKey(name),
  );
  if (taken !== undefined) throw new SkillRequestError(`A skill named “${taken}” is already here`, 409);
}

// A listed skill's folder by its name on disk, which may break the name rule:
// a rename is how such a skill is mended.
async function skillFolder(spaceRoot: string, folder: unknown): Promise<string> {
  if (typeof folder !== "string" || segmentRefused(folder))
    throw new SkillRequestError("A skill is named by its folder");
  const dir = contentFiles.path(spaceSkillsFolder(spaceRoot), folder);
  refuseLink(spaceRoot, dir);
  if (!(await contentFiles.lstat(dir).catch(() => undefined))?.isDirectory()) {
    throw new SkillRequestError(`No skill “${folder}” is here`, 404);
  }
  return dir;
}

const segmentRefused = (name: string) =>
  !name || name === "." || name === ".." || isHiddenName(name) || /[/\\]/.test(name);

// SKILL.md's text with `name` set, undefined when it already says so.
function namedHead(content: string, name: string): string | undefined {
  const { data, error } = readFrontmatter(content);
  if (error !== undefined) {
    throw new SkillRequestError(`Its ${SKILL_FILE}'s frontmatter doesn't read, so its name can't follow: ${error}`);
  }
  const renamed = editFrontmatter(content, { ...data, name });
  return renamed === content ? undefined : renamed;
}

// The same read from disk before anything moves, so a frontmatter that
// doesn't read stops a rename whole. Undefined when there is no SKILL.md.
async function renamedHead(spaceRoot: string, dir: string, name: string): Promise<string | undefined> {
  const file = contentFiles.path(dir, SKILL_FILE);
  refuseLink(spaceRoot, file);
  const content = await contentFiles.readText(file).catch(() => undefined);
  return content === undefined ? undefined : namedHead(content, name);
}

// A SKILL.md whose frontmatter doesn't read comes in as written, for the
// section to mark, rather than refused at the door.
const leftAsWritten = (error: unknown): undefined => {
  if (error instanceof SkillRequestError) return undefined;
  throw error;
};

/** Renames a skill: its folder moves to `to` and its SKILL.md's `name` is set
 * to match, the versions of its files following it. */
export async function renameSkill(spaceRoot: string, from: string, to: string): Promise<void> {
  const problem = skillNameProblem(to);
  if (problem) throw new SkillRequestError(problem);
  const fromDir = await skillFolder(spaceRoot, from);
  const toDir = contentFiles.path(spaceSkillsFolder(spaceRoot), to);
  refuseLink(spaceRoot, toDir);
  await refuseTaken(spaceRoot, to, from);
  const head = await renamedHead(spaceRoot, fromDir, to);
  if (from !== to) {
    recordWrite(formatSkillAddress(from), fromDir);
    recordWrite(formatSkillAddress(to), toDir);
    await rename(fromDir, toDir);
    await moveHistory(spaceRoot, fromDir, toDir);
  }
  if (head !== undefined)
    await writeDocument(spaceRoot, contentFiles.path(toDir, SKILL_FILE), head, { source: "edit" });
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
  if (!(await contentFiles.lstat(dir).catch(() => undefined))?.isDirectory()) return undefined;
  const file = contentFiles.path(dir, SKILL_FILE);
  if (!(await contentFiles.lstat(file).catch(() => undefined))?.isFile()) return undefined;
  const { data } = readFrontmatter(await contentFiles.readText(file).catch(() => ""));
  const name = typeof data.name === "string" ? data.name.trim() : "";
  return name ? { name } : {};
}

/** Puts a skill from the trash back among the skills as `name`. */
export async function restoreSkill(spaceRoot: string, entry: string, name: string): Promise<{ address: string }> {
  const problem = skillNameProblem(name);
  if (problem) throw new SkillRequestError(problem);
  if ((await trashedSkill(spaceRoot, { name: entry, type: "directory" })) === undefined) {
    throw new SkillRequestError(`“${entry}” in the trash is no skill: it holds no ${SKILL_FILE}`);
  }
  return moveInAsSkill(spaceRoot, trashEntryPath(spaceRoot, entry), name);
}

/** Moves the space folder `from`, holding a SKILL.md, in among the skills as
 * `name`. The space forgets it as a delete forgets an entry, and its files'
 * versions go with it into the skills' store. A folder in a site stays, as
 * its pages would leave the site with no unpublish. */
export async function adoptSkill(spaceRoot: string, from: string, name: string): Promise<{ address: string }> {
  const problem = skillNameProblem(name);
  if (problem) throw new SkillRequestError(problem);
  const source = resolveRootedPath(spaceRoot, from, "write");
  const { filePath } = source;
  if (!isSpaceTarget(source) || filePath === source.rootDir) {
    throw new SkillRequestError("Only a folder in the space can become a skill");
  }
  const folder = path.basename(filePath);
  if (!(await contentFiles.lstat(filePath).catch(() => undefined))?.isDirectory()) {
    throw new SkillRequestError(`“${folder}” is no folder in the space`, 404);
  }
  const head = contentFiles.path(filePath, SKILL_FILE);
  if (!(await contentFiles.lstat(head).catch(() => undefined))?.isFile()) {
    throw new SkillRequestError(`“${folder}” holds no ${SKILL_FILE}, so it can't be a skill`);
  }
  if (resolveSiteForPath(spaceRoot, path.relative(spaceRoot, head).split(path.sep).join("/"))) {
    throw new SkillRequestError(`“${folder}” is in a site, so its pages can't leave the space`);
  }
  return moveInAsSkill(spaceRoot, filePath, name, async () => {
    await forgetEntry(spaceRoot, source);
    await carryHistoryIntoSkill(spaceRoot, filePath, contentFiles.path(spaceSkillsFolder(spaceRoot), name));
  });
}

// Moves the folder `source` in among the skills as `name`, its SKILL.md's
// `name` set to match. `landed` runs once the folder is in, before that
// write, for what follows it from where it was.
async function moveInAsSkill(
  spaceRoot: string,
  source: string,
  name: string,
  landed?: () => Promise<void>,
): Promise<{ address: string }> {
  const dir = contentFiles.path(spaceSkillsFolder(spaceRoot), name);
  refuseLink(spaceRoot, dir);
  await refuseTaken(spaceRoot, name);
  const head = await renamedHead(spaceRoot, source, name).catch(leftAsWritten);
  recordWrite(formatSkillAddress(name), dir);
  await mkdir(spaceSkillsFolder(spaceRoot), { recursive: true });
  await rename(source, dir);
  await landed?.();
  if (head !== undefined) await writeDocument(spaceRoot, contentFiles.path(dir, SKILL_FILE), head, { source: "edit" });
  return { address: formatSkillAddress(name, SKILL_FILE) };
}

// SKILL.md's bytes with `name` set, or as they came when its frontmatter
// doesn't read.
function namedBytes(content: Buffer, name: string): Buffer | string {
  try {
    return namedHead(content.toString("utf8"), name) ?? content;
  } catch {
    return content;
  }
}

/** A file of a folder brought in from outside the space: its path inside the
 * folder, `/`-separated, and its bytes. */
export interface IncomingSkillFile {
  path: string;
  content: Buffer;
}

/** Makes the skill `name` from a folder brought in from outside the space,
 * its SKILL.md's `name` set to match. Every path is checked before anything
 * is written, and a write that fails takes the whole folder back out. */
export async function importSkill(
  spaceRoot: string,
  name: string,
  files: readonly IncomingSkillFile[],
): Promise<{ address: string }> {
  const problem = skillNameProblem(name);
  if (problem) throw new SkillRequestError(problem);
  if (files.length > SKILL_FILES_MAX) throw new SkillRequestError(`A skill holds ${SKILL_FILES_MAX} files at most`);
  if (files.reduce((sum, file) => sum + file.content.length, 0) > SKILL_IMPORT_BYTES_MAX) {
    throw new SkillRequestError(`A skill brought in holds ${SKILL_IMPORT_BYTES_MAX / 1024 / 1024} MB at most`);
  }
  const keys = new Set<string>();
  for (const file of files) {
    const segments = file.path.split("/");
    if (segments.some((segment) => segmentRefused(segment) || illegalEntryNameReason(segment) !== null)) {
      throw new SkillRequestError(`“${file.path}” can't name a file in a skill`);
    }
    // Folded as entry names are, so two can't land on one file on a disk
    // that ignores case.
    const key = segments.map(entryNameKey).join("/");
    if (keys.has(key)) throw new SkillRequestError(`“${file.path}” comes twice`);
    keys.add(key);
  }
  const head = files.find((file) => file.path === SKILL_FILE);
  if (!head) throw new SkillRequestError(`The folder holds no ${SKILL_FILE}, so it can't be a skill`);
  const dir = contentFiles.path(spaceSkillsFolder(spaceRoot), name);
  refuseLink(spaceRoot, dir);
  await refuseTaken(spaceRoot, name);
  recordWrite(formatSkillAddress(name), dir);
  await mkdir(spaceSkillsFolder(spaceRoot), { recursive: true });
  await mkdir(dir).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "EEXIST" ? new SkillRequestError(`A skill named “${name}” is already here`, 409) : error;
  });
  try {
    for (const file of files) {
      const target = contentFiles.path(dir, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file === head ? namedBytes(file.content, name) : file.content, { flag: "wx" });
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { address: formatSkillAddress(name, SKILL_FILE) };
}
