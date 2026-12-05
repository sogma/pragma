// The space's skills: the folders under `.agents/skills/` at its root, each
// holding a SKILL.md (src/protocol/skills.ts). Every check starts at the
// space root, so a linked `.agents/` or `skills/` is refused as any link
// below a root is, and nothing else under `.agents/` is listed or read.
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { AGENTS_FOLDER, SKILLS_FOLDER } from "../protocol/agentsAddress.ts";
import type { SkillEntry, SkillFileEntry } from "../protocol/api.ts";
import { isHiddenName } from "../protocol/entryName.ts";
import { hasMetadataBlock } from "../protocol/metadata.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import { readSkillHead, SKILL_FILE, type SkillHead } from "../protocol/skills.ts";
import { isMarkdownFile } from "../protocol/types.ts";
import { linkBelow } from "./entryOnDisk.ts";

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
