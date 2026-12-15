// docs/protocol.md's Context of a path: the files a generation's `context`
// pin sends with its call. Every read goes through the space's privacy
// doorway. Outside the folder of the scope the path sits in, only what the
// path names and the pictures sent files show may go, and only from a scope
// the user allowed: each scope's folder is what a user allows.
import path from "node:path";
import type { RootPathsResponse } from "../protocol/api.ts";
import { IMAGE_REFERENCES_MAX } from "../protocol/flowNodes.ts";
import { createGlossaryIndex, resolveGlossaryName } from "../protocol/glossaryNames.ts";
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
  formatDeclaredPath,
  formatRootedPath,
  isLibraryRoot,
  isWithin,
  type PathRoot,
  parseRootedPath,
  type RootedPath,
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
import { worldFilesNamed, worldFolder } from "../protocol/worldNames.ts";
import { readLibraries } from "./libraries.ts";
import { headingsPast, type MarkdownOutline, type MarkdownSection, outlineOf } from "./markdownSections.ts";
import { pathIndexOnDisk } from "./rootedFiles.ts";
import { readRasterImage, readRootedFile, readSpaceFile } from "./spaceFiles.ts";
import { isPrivateFile, scopesOnDisk } from "./tree.ts";

/** One file's longest share of a context, in characters, and the whole's. A
 * model on the user's own machine may have a few thousand tokens in all. */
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
 * out, for the user who started the run. */
export interface ContextRead {
  files: ContextFile[];
  messages: ContextMessage[];
}

/** A space path as a context shows it, from the root. */
export const fromRoot = (spacePath: string, folder = false) =>
  formatRootPath({ root: "space", path: spacePath }, folder);

/** Whether a context may send from a scope other than its path's, named by
 * the address of that scope's folder (`space:a/b`, `lib:<id>/c`). */
export type ContextAllows = (scope: string) => boolean;

/** How far a context goes: its path's scope's folder, and the other scopes
 * its files may come from. */
export interface ContextBounds {
  scope: string;
  allows: ContextAllows;
}

const NOTHING_ELSE: ContextAllows = () => false;

// A context's path as it was shown, back to the entry it names.
const shownEntry = (shown: string): RootedPath =>
  shown.startsWith("/") ? { root: "space", path: shown.slice(1) } : parseRootedPath(shown);

/** Where a context's paths lead: the space by its listing, and each library
 * this host has located by its folders on disk, so finding a file never
 * walks a whole library. */
interface ContextRoots {
  index(root: PathRoot): PathIndex | undefined;
  folderOf(root: PathRoot): string;
  // The address of the folder of the scope an entry sits in.
  scopeOf(entry: RootedPath): string;
}

function contextRoots(spaceRoot: string, listing: RootPathsResponse): ContextRoots {
  const space = createPathIndex(listing);
  const spaceScopes = new Set(listing.scopes);
  const libraries = new Map(readLibraries(spaceRoot).map((library) => [library.id, library.path]));
  const folderOf = (root: PathRoot) => (isLibraryRoot(root) ? (libraries.get(root.library) ?? "") : spaceRoot);
  return {
    index: (root) =>
      !isLibraryRoot(root) ? space : libraries.has(root.library) ? pathIndexOnDisk(folderOf(root)) : undefined,
    folderOf,
    scopeOf: (entry) => {
      const scopes = isLibraryRoot(entry.root) ? scopesOnDisk(folderOf(entry.root)) : spaceScopes;
      return formatDeclaredPath({ root: entry.root, path: scopeOf(scopes, entry.path) });
    },
  };
}

// An entry inside the folder of the path's own scope, which its grant covers.
const atHome = (scope: string, entry: RootedPath) => entry.root === "space" && isWithin(scope, entry.path);

// Says which folder to allow for what stayed out.
const notAllowed = (shown: string, scope: string) =>
  `Left out ${shown}: it's in ${formatRootPath(parseRootedPath(scope), true)}, which this Flow isn't allowed to send from.`;

/** Where `spacePath` leads in the space's listing, and its scope; undefined
 * when it names nothing there. */
export function placeContext(listing: RootPathsResponse, spacePath: string): ContextPlace | undefined {
  const found = findEntry(createPathIndex(listing), spacePath, "any");
  return found && { ...found, scope: scopeOf(new Set(listing.scopes), found.path) };
}

/** The context of the entry at `place`, in the order it goes: its scope's
 * AGENTS.md, its project's README, then each note or screenplay it names, as
 * it first names them, each with the pictures it shows. Never the entry
 * itself, never a file twice, and within the size limits. What it names, and
 * those pictures, may come from another scope only where `allows` says. */
export async function readContext(
  spaceRoot: string,
  listing: RootPathsResponse,
  place: ContextPlace,
  {
    pictures = createPictureBudget(1),
    allows = NOTHING_ELSE,
  }: { pictures?: PictureBudget; allows?: ContextAllows } = {},
): Promise<ContextRead> {
  const roots = contextRoots(spaceRoot, listing);
  const { files, messages } = await contextFiles(spaceRoot, listing, roots, place, allows);
  const warn = (text: string) => messages.push({ level: "warn", text });
  return {
    files: await attachPictures(spaceRoot, roots, { scope: place.scope, allows }, files, pictures, warn),
    messages,
  };
}

/** Every scope the context of `place` would send from, as the address of its
 * folder, the path's own first: what a run asks for before its call, worked
 * out as if each were allowed. Only what the run starts from counts, since
 * a model can't wait on a user while it looks. */
export async function contextScopes(spaceRoot: string, listing: RootPathsResponse, place: ContextPlace) {
  const roots = contextRoots(spaceRoot, listing);
  const scopes = new Set([formatDeclaredPath({ root: "space", path: place.scope })]);
  const { files } = await contextFiles(spaceRoot, listing, roots, place, () => true);
  for (const entry of files.flatMap((file) => [shownEntry(file.path), ...picturesShown(roots, file)])) {
    if (!atHome(place.scope, entry)) scopes.add(roots.scopeOf(entry));
  }
  return [...scopes];
}

// The files of a context, read, cut and held to its size, before any picture
// they show.
async function contextFiles(
  spaceRoot: string,
  listing: RootPathsResponse,
  roots: ContextRoots,
  place: ContextPlace,
  allows: ContextAllows,
): Promise<ContextRead> {
  const paths = createPathIndex(listing);
  const names = createNameIndex(listing.files);
  const project = projectFolder(names, place.type === "directory" ? place.path : dirnameOf(place.path));
  const messages: ContextMessage[] = [];
  const warn = (text: string) => messages.push({ level: "warn", text });
  // The scope's own files go only from its folder; what the path names may
  // come from another scope.
  const own = (found?: string) => found && { entry: { root: "space" as const, path: found }, named: false };
  const candidates = [
    own(findEntry(paths, place.scope ? `${place.scope}/AGENTS.md` : "AGENTS.md", "file")?.path),
    own(project === undefined ? undefined : findEntry(paths, `${project}/README.md`, "file")?.path),
    ...(await namedFiles(spaceRoot, listing, roots, place, warn)).map((entry) => ({ entry, named: true })),
  ];

  const files: ContextFile[] = [];
  const seen = new Set([formatDeclaredPath({ root: "space", path: place.path })]);
  let room = CONTEXT_LIMIT;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const { entry, named } = candidate;
    const address = formatDeclaredPath(entry);
    if (seen.has(address)) continue;
    seen.add(address);
    const shown = formatRootPath(entry);
    if (!atHome(place.scope, entry)) {
      if (!named) {
        warn(`Left out ${shown}: it's outside ${fromRoot(place.scope, true)}.`);
        continue;
      }
      const scope = roots.scopeOf(entry);
      if (!allows(scope)) {
        warn(notAllowed(shown, scope));
        continue;
      }
    }
    let content: string;
    try {
      content = await readRootedFile(spaceRoot, address);
    } catch {
      const onDisk = path.join(roots.folderOf(entry.root), ...entry.path.split("/"));
      if (await isPrivateFile(onDisk)) warn(`Left out ${shown}: it's private.`);
      continue;
    }
    if (content.length > CONTEXT_FILE_LIMIT) {
      const outline = isMarkdownFile(entry.path) ? outlineOf(content) : undefined;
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
  return { files, messages };
}

/** `files`, each with the pictures its sent text embeds, read for the model
 * under the call's budget: raster images from the scope's folder or one
 * `allows` lets it send from, each once. A picture left out is said, as a file is. */
export async function withPictures(
  spaceRoot: string,
  listing: RootPathsResponse,
  bounds: ContextBounds,
  files: readonly ContextFile[],
  budget: PictureBudget,
  warn: (text: string) => void,
): Promise<ContextFile[]> {
  return attachPictures(spaceRoot, contextRoots(spaceRoot, listing), bounds, files, budget, warn);
}

/** The raster pictures a context file's text embeds, as entries: a library
 * note's from its own library, a space note's from the space or a library. */
function picturesShown(roots: ContextRoots, file: ContextFile): RootedPath[] {
  const note = shownEntry(file.path);
  if (!isMarkdownFile(note.path)) return [];
  const docDir = formatRootedPath({ root: note.root, path: dirnameOf(note.path) });
  const index = (root: PathRoot) =>
    note.root === "space" || sameRoot(root, note.root) ? roots.index(root) : undefined;
  return findMarkdownReferences(file.content).flatMap((reference) => {
    if (!reference.isImage) return [];
    const found = resolveWrittenPath(docDir, reference.raw, "markdown", index);
    const entry = found?.type === "file" ? parseRootedPath(found.path) : undefined;
    return entry && rasterImageMediaTypeForPath(entry.path) ? [entry] : [];
  });
}

async function attachPictures(
  spaceRoot: string,
  roots: ContextRoots,
  { scope, allows }: ContextBounds,
  files: readonly ContextFile[],
  budget: PictureBudget,
  warn: (text: string) => void,
): Promise<ContextFile[]> {
  const most = Math.min(PICTURES_MAX, IMAGE_REFERENCES_MAX - budget.firstPin + 1);
  const withEach: ContextFile[] = [];
  for (const file of files) {
    const shows: ContextPicture[] = [];
    for (const entry of picturesShown(roots, file)) {
      const shown = formatRootPath(entry);
      if (budget.sent.some((picture) => picture.path === shown)) continue;
      if (!atHome(scope, entry) && !allows(roots.scopeOf(entry))) {
        warn(notAllowed(shown, roots.scopeOf(entry)));
        continue;
      }
      if (budget.sent.length >= most) {
        warn(`Left out ${shown}: a call sends at most ${most} pictures.`);
        continue;
      }
      let image: Awaited<ReturnType<typeof readRasterImage>>;
      try {
        image = await readRasterImage(spaceRoot, formatDeclaredPath(entry));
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
// which files it names says something of what it holds. A screenplay's world
// is in the space; a note's links may lead into a library too.
async function namedFiles(
  spaceRoot: string,
  listing: RootPathsResponse,
  roots: ContextRoots,
  place: ContextPlace,
  warn: (text: string) => void,
): Promise<RootedPath[]> {
  if (place.type !== "file" || (!isFountainFile(place.path) && !isMarkdownFile(place.path))) return [];
  let source: string;
  try {
    source = await readSpaceFile(spaceRoot, place.path);
  } catch {
    warn(`Left out what ${fromRoot(place.path)} names: it's private.`);
    return [];
  }
  if (isFountainFile(place.path)) {
    const world = filesNamedBy(listing, createPathIndex(listing), place.path, source);
    return world.map((path) => ({ root: "space", path }));
  }
  return noteLinks(source).flatMap((link) => {
    const found = resolveWrittenPath(dirnameOf(place.path), link.raw, link.form, roots.index);
    const entry = found?.type === "file" ? parseRootedPath(found.path) : undefined;
    return entry && (isMarkdownFile(entry.path) || isFountainFile(entry.path)) ? [entry] : [];
  });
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
    const world = createGlossaryIndex(listing.files, folder);
    return worldFilesNamed(source, (name) => resolveGlossaryName(world, name));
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
