// docs/protocol.md's Context of a path: the files a generation's `context`
// pin sends with its call. Every read goes through the space's privacy
// doorway, and nothing outside the folder of the scope the path sits in is
// sent, since that folder is what the person allowed.
import path from "node:path";
import type { RootPathsResponse } from "../protocol/api.ts";
import { IMAGE_REFERENCES_MAX } from "../protocol/flowNodes.ts";
import { findMarkdownReferences, noteLinks } from "../protocol/markdownLinks.ts";
import { createNameIndex, projectFolder } from "../protocol/nameIndex.ts";
import {
  createPathIndex,
  type EntryType,
  findEntry,
  type PathIndex,
  resolveWrittenPath,
} from "../protocol/pathIndex.ts";
import { formatRootPath } from "../protocol/relativeReference.ts";
import {
  dirnameOf,
  formatRootedPath,
  isWithin,
  type PathRoot,
  parseRootedPath,
  sameRoot,
} from "../protocol/rootedPath.ts";
import { scopeOf } from "../protocol/scopes.ts";
import {
  type ContextFile,
  type ContextMessage,
  type ContextPicture,
  isFountainFile,
  isMarkdownFile,
  rasterImageMediaTypeForPath,
} from "../protocol/types.ts";
import { createWorldIndex, resolveWorldName, worldFilesNamed, worldFolder } from "../protocol/worldNames.ts";
import { headingsPast, type MarkdownOutline, type MarkdownSection, outlineOf } from "./markdownSections.ts";
import { readRasterImage, readSpaceFile } from "./spaceFiles.ts";
import { isPrivateFile } from "./tree.ts";

/** One file's longest share of a context, in characters, and the whole's. A
 * model on the writer's own machine may have a few thousand tokens in all. */
export const CONTEXT_FILE_LIMIT = 8000;
const CONTEXT_LIMIT = 32000;

/** How many pictures a context sends, and one's bytes and all of theirs:
 * under the per-call caps the providers in common use set. */
const PICTURES_MAX = 10;
const PICTURE_BYTES = 5 * 1024 * 1024;
const PICTURES_BYTES = 20 * 1024 * 1024;

/** The pictures one call's context sends, kept across the files it starts
 * from and those its look reads, so each goes once, the limits hold for the
 * call, and each is labeled past the node's own images, from `firstPin`. */
export interface PictureBudget {
  readonly sent: ContextPicture[];
  readonly firstPin: number;
  bytes: number;
}

export function createPictureBudget(firstPin: number): PictureBudget {
  return { sent: [], firstPin, bytes: 0 };
}

/** Where a context path leads, spelled as on disk, and the folder of the
 * scope it sits in, "" for the space's own. */
export interface ContextPlace {
  path: string;
  type: EntryType;
  scope: string;
}

/** What a context sends: the files, and a message for each one cut or left
 * out, for the person who started the run. */
export interface ContextRead {
  files: ContextFile[];
  messages: ContextMessage[];
}

/** A space path as a context shows it, from the root. */
export const fromRoot = (spacePath: string, folder = false) =>
  formatRootPath({ root: "space", path: spacePath }, folder);

/** Where `spacePath` leads in the space's listing, and its scope; undefined
 * when it names nothing there. */
export function placeContext(listing: RootPathsResponse, spacePath: string): ContextPlace | undefined {
  const found = findEntry(createPathIndex(listing), spacePath, "any");
  return found && { ...found, scope: scopeOf(new Set(listing.scopes), found.path) };
}

/** The context of the entry at `place`, in the order it goes: its scope's
 * AGENTS.md, its project's README, then each note or screenplay it names, in
 * the order it first names them. Never the entry itself, never a file twice,
 * and within each file's and the whole's size limit. */
export async function readContext(
  spaceRoot: string,
  listing: RootPathsResponse,
  place: ContextPlace,
  pictures = createPictureBudget(1),
): Promise<ContextRead> {
  const paths = createPathIndex(listing);
  const names = createNameIndex(listing.files);
  const project = projectFolder(names, place.type === "directory" ? place.path : dirnameOf(place.path));
  const messages: ContextMessage[] = [];
  const warn = (text: string) => messages.push({ level: "warn", text });
  const candidates = [
    findEntry(paths, place.scope ? `${place.scope}/AGENTS.md` : "AGENTS.md", "file")?.path,
    project === undefined ? undefined : findEntry(paths, `${project}/README.md`, "file")?.path,
    ...(await namedFiles(spaceRoot, listing, paths, place, warn)),
  ];

  const files: ContextFile[] = [];
  const seen = new Set([place.path]);
  let room = CONTEXT_LIMIT;
  for (const candidate of candidates) {
    if (candidate === undefined || seen.has(candidate)) continue;
    seen.add(candidate);
    const shown = fromRoot(candidate);
    if (!isWithin(place.scope, candidate)) {
      warn(`Left out ${shown}: it's outside ${fromRoot(place.scope, true)}.`);
      continue;
    }
    let content: string;
    try {
      content = await readSpaceFile(spaceRoot, candidate);
    } catch {
      if (await isPrivateFile(path.join(spaceRoot, ...candidate.split("/")))) warn(`Left out ${shown}: it's private.`);
      continue;
    }
    if (content.length > CONTEXT_FILE_LIMIT) {
      const outline = isMarkdownFile(candidate) ? outlineOf(content) : undefined;
      content = cut(content, CONTEXT_FILE_LIMIT) + cutMark(outline);
      messages.push({
        level: "info",
        text: `Cut ${shown} to its first ${CONTEXT_FILE_LIMIT.toLocaleString("en-US")} characters.`,
      });
    }
    if (content.length > room) {
      warn(`Left out ${shown}: the context is full.`);
      continue;
    }
    room -= content.length;
    files.push({ path: shown, content });
  }
  return { files: await withPictures(spaceRoot, listing, place.scope, files, pictures, warn), messages };
}

/** `files`, each with the pictures its sent text embeds, read for the model
 * under the call's budget: raster images inside the scope's folder, each
 * once. A picture left out is said, as a file is. */
export async function withPictures(
  spaceRoot: string,
  listing: RootPathsResponse,
  scope: string,
  files: readonly ContextFile[],
  budget: PictureBudget,
  warn: (text: string) => void,
): Promise<ContextFile[]> {
  const paths = createPathIndex(listing);
  const most = Math.min(PICTURES_MAX, IMAGE_REFERENCES_MAX - budget.firstPin + 1);
  const withEach: ContextFile[] = [];
  for (const file of files) {
    const notePath = file.path.replace(/^\//, "");
    const shows: ContextPicture[] = [];
    for (const reference of isMarkdownFile(notePath) ? findMarkdownReferences(file.content) : []) {
      if (!reference.isImage) continue;
      const found = resolveWrittenPath(dirnameOf(notePath), reference.raw, "markdown", (root) =>
        root === "space" ? paths : undefined,
      );
      const picturePath = found?.type === "file" ? parseRootedPath(found.path).path : undefined;
      if (picturePath === undefined || !rasterImageMediaTypeForPath(picturePath)) continue;
      const shown = fromRoot(picturePath);
      if (budget.sent.some((picture) => picture.path === shown)) continue;
      if (!isWithin(scope, picturePath)) {
        warn(`Left out ${shown}: it's outside ${fromRoot(scope, true)}.`);
        continue;
      }
      if (budget.sent.length >= most) {
        warn(`Left out ${shown}: a call sends at most ${most} pictures.`);
        continue;
      }
      let image: Awaited<ReturnType<typeof readRasterImage>>;
      try {
        image = await readRasterImage(spaceRoot, picturePath);
      } catch {
        continue;
      }
      if (image.data.byteLength > PICTURE_BYTES) {
        warn(`Left out ${shown}: it's over ${PICTURE_BYTES / 1024 / 1024} MB.`);
        continue;
      }
      if (budget.bytes + image.data.byteLength > PICTURES_BYTES) {
        warn(`Left out ${shown}: the pictures are full.`);
        continue;
      }
      budget.bytes += image.data.byteLength;
      const picture: ContextPicture = {
        pin: budget.firstPin + budget.sent.length,
        path: shown,
        note: file.path,
        mediaType: image.mediaType,
        data: Buffer.from(image.data).toString("base64"),
      };
      budget.sent.push(picture);
      shows.push(picture);
    }
    withEach.push(shows.length ? { ...file, pictures: shows } : file);
  }
  return withEach;
}

// Read through the doorway, so a private note's links stay unread too:
// which files it names says something of what it holds.
async function namedFiles(
  spaceRoot: string,
  listing: RootPathsResponse,
  paths: PathIndex,
  place: ContextPlace,
  warn: (text: string) => void,
): Promise<string[]> {
  if (place.type !== "file" || (!isFountainFile(place.path) && !isMarkdownFile(place.path))) return [];
  let source: string;
  try {
    source = await readSpaceFile(spaceRoot, place.path);
  } catch {
    warn(`Left out what ${fromRoot(place.path)} names: it's private.`);
    return [];
  }
  return filesNamedBy(listing, paths, place.path, source);
}

/** The notes and screenplays the document at `filePath` names in `source`,
 * in the order it first names them: a screenplay's world files, a note's
 * links. `listing` and `paths` are the root the document sits in, the space
 * or a library, and the paths come back inside it: a library's documents
 * name nothing outside their library. */
export function filesNamedBy(
  listing: RootPathsResponse,
  paths: PathIndex,
  filePath: string,
  source: string,
  root: PathRoot = "space",
): string[] {
  if (isFountainFile(filePath)) {
    const folder = worldFolder((scope) => listing.settings?.[scope], filePath);
    if (folder === undefined) return [];
    const world = createWorldIndex(listing.files, folder);
    return worldFilesNamed(source, (name) => resolveWorldName(world, name));
  }
  if (!isMarkdownFile(filePath)) return [];
  const docDir = formatRootedPath({ root, path: dirnameOf(filePath) });
  return noteLinks(source).flatMap((link) => {
    const found = resolveWrittenPath(docDir, link.raw, link.form, (named) =>
      sameRoot(named, root) ? paths : undefined,
    );
    const named = found?.type === "file" ? parseRootedPath(found.path).path : undefined;
    return named !== undefined && (isMarkdownFile(named) || isFountainFile(named)) ? [named] : [];
  });
}

// Says where a file was cut and, for a note, the headings past the cut, so a
// model that may look further can ask for those sections by name.
function cutMark(outline: MarkdownOutline | undefined): string {
  const { within, after } = outline ? headingsPast(outline, CONTEXT_FILE_LIMIT) : { after: [] };
  const named = (section: MarkdownSection) => `${"#".repeat(section.level)} ${section.title}`;
  const where = within ? `, in ${named(within)}` : "";
  const rest = after.length > 0 ? ` It goes on with ${after.map(named).join(", ")}.` : "";
  return `\n\n(Cut to its first ${CONTEXT_FILE_LIMIT.toLocaleString("en-US")} characters${where}.${rest})`;
}

// Never between the halves of a surrogate pair, which would hand the model
// half a character.
export function cut(text: string, limit: number): string {
  return text.slice(0, /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit);
}
