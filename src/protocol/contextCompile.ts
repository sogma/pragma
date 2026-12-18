import type { RootPathsResponse } from "./api.ts";
import { IMAGE_REFERENCES_MAX } from "./flowNodes.ts";
import { createGlossaryIndex, resolveGlossaryName } from "./glossaryNames.ts";
import { findMarkdownReferences, noteLinks } from "./markdownLinks.ts";
import { headingsPast, type MarkdownOutline, type MarkdownSection, outlineOf } from "./markdownSections.ts";
import type { NameIndex } from "./nameIndex.ts";
import {
  createPathIndex,
  type EntryType,
  findEntry,
  matchEntries,
  type PathIndex,
  resolveWrittenPath,
} from "./pathIndex.ts";
import { formatRootPath } from "./relativeReference.ts";
import {
  dirnameOf,
  formatDeclaredPath,
  formatRootedPath,
  isWithin,
  type PathRoot,
  parseRootedPath,
  type RootedPath,
  sameRoot,
} from "./rootedPath.ts";
import { type ScopeFolders, scopeOf } from "./scopes.ts";
import {
  type ContextFile,
  type ContextMessage,
  type ContextPicture,
  type GenerateImageInput,
  isFountainFile,
  isMarkdownFile,
  rasterImageMediaTypeForPath,
} from "./types.ts";
import { worldFilesNamed, worldFolder } from "./worldNames.ts";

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

/** A library can answer path and scope lookups a folder at a time. */
export interface ContextRoot {
  readonly paths: PathIndex;
  readonly scopes: ScopeFolders;
}

/** Keep the listing fixed for the life of the plan. Include all paths
 * except hidden entries and links. Prepare again when paths, scopes or
 * settings change. Text, pictures and grants belong to one evaluation. */
export interface PreparedContext extends ContextRoot {
  worldFiles(filePath: string, source: string): string[];
}

export function prepareContext(listing: RootPathsResponse): PreparedContext {
  const worlds = new Map<string, NameIndex>();
  return {
    paths: createPathIndex(listing),
    scopes: new Set(listing.scopes),
    worldFiles(filePath, source) {
      const folder = worldFolder((scope) => listing.settings?.[scope], filePath);
      if (folder === undefined) return [];
      let world = worlds.get(folder);
      if (!world) {
        world = createGlossaryIndex(listing.files, folder);
        worlds.set(folder, world);
      }
      return worldFilesNamed(source, (name) => resolveGlossaryName(world, name));
    },
  };
}

/** The host withholds private text, including the source whose links would
 * disclose it. Image sizes count the bytes after any conversion, before
 * base64 encoding. */
export interface ContextHost {
  libraries?: ReadonlyMap<string, ContextRoot>;
  readText(entry: RootedPath): Promise<string | { private: boolean }>;
  readPicture(
    entry: RootedPath,
    maxBytes: number,
    remainingBytes: number,
  ): Promise<(GenerateImageInput & { bytes: number }) | "oversized" | "full" | undefined>;
}

function contextRoots(plan: PreparedContext, host: ContextHost) {
  const of = (root: PathRoot) => (root === "space" ? plan : host.libraries?.get(root.library));
  return {
    index: (root: PathRoot) => of(root)?.paths,
    scopeOf: (entry: RootedPath) => {
      const root = of(entry.root);
      if (!root) throw new Error("Missing context root");
      return formatDeclaredPath({ root: entry.root, path: scopeOf(root.scopes, entry.path) });
    },
  };
}

type ContextRoots = ReturnType<typeof contextRoots>;

// An entry inside the folder of the path's own scope, which its grant covers.
const atHome = (scope: string, entry: RootedPath) => entry.root === "space" && isWithin(scope, entry.path);

// Says which folder to allow for what stayed out.
const notAllowed = (shown: string, scope: string) =>
  `Left out ${shown}: it's in ${formatRootPath(parseRootedPath(scope), true)}, which this Flow isn't allowed to send from.`;

/** Where `spacePath` leads in the space's listing, and its scope; undefined
 * when it names nothing there. */
export function placeContext(plan: PreparedContext, spacePath: string): ContextPlace | undefined {
  const found = findEntry(plan.paths, spacePath, "any");
  return found && { ...found, scope: scopeOf(plan.scopes, found.path) };
}

/** The host must authorize the path's own scope before evaluation.
 * Only links and pictures may reach beyond its folder, and only where
 * `allows` permits. Each file goes once, never the source itself. */
export async function readContext(
  host: ContextHost,
  plan: PreparedContext,
  place: ContextPlace,
  {
    pictures = createPictureBudget(1),
    allows = NOTHING_ELSE,
  }: { pictures?: PictureBudget; allows?: ContextAllows } = {},
): Promise<ContextRead> {
  const roots = contextRoots(plan, host);
  const { files, messages } = await contextFiles(host, plan, roots, place, allows);
  const warn = (text: string) => messages.push({ level: "warn", text });
  return {
    files: await attachPictures(host, roots, { scope: place.scope, allows }, files, pictures, warn),
    messages,
  };
}

/** Discover potential scopes before consent, the path's own first. The
 * host supplies privacy-filtered text for local discovery only. No image
 * bytes are read, and the result grants no access for generation. */
export async function contextScopes(host: ContextHost, plan: PreparedContext, place: ContextPlace) {
  const roots = contextRoots(plan, host);
  const scopes = new Set([formatDeclaredPath({ root: "space", path: place.scope })]);
  const { files } = await contextFiles(host, plan, roots, place, () => true);
  for (const entry of files.flatMap((file) => [shownEntry(file.path), ...picturesShown(roots, file)])) {
    if (!atHome(place.scope, entry)) scopes.add(roots.scopeOf(entry));
  }
  return [...scopes];
}

// The files of a context, read, cut and held to its size, before any picture
// they show.
async function contextFiles(
  host: ContextHost,
  plan: PreparedContext,
  roots: ContextRoots,
  place: ContextPlace,
  allows: ContextAllows,
): Promise<ContextRead> {
  const { paths } = plan;
  const dir = place.type === "directory" ? place.path : dirnameOf(place.path);
  const messages: ContextMessage[] = [];
  const warn = (text: string) => messages.push({ level: "warn", text });
  // The scope's own files go only from its folder; what the path names may
  // come from another scope.
  const own = (found?: string) => found && { entry: { root: "space" as const, path: found }, named: false };
  const candidates = [
    own(findEntry(paths, place.scope ? `${place.scope}/AGENTS.md` : "AGENTS.md", "file")?.path),
    own(projectReadme(paths, dir)),
    ...(await namedFiles(host, plan, roots, place, warn)).map((entry) => ({ entry, named: true })),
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
    let content = await host.readText(entry);
    if (typeof content !== "string") {
      if (content.private) warn(`Left out ${shown}: it's private.`);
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
  host: ContextHost,
  plan: PreparedContext,
  bounds: ContextBounds,
  files: readonly ContextFile[],
  budget: PictureBudget,
  warn: (text: string) => void,
): Promise<ContextFile[]> {
  return attachPictures(host, contextRoots(plan, host), bounds, files, budget, warn);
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
  host: ContextHost,
  roots: ContextRoots,
  { scope, allows }: ContextBounds,
  files: readonly ContextFile[],
  budget: PictureBudget,
  warn: (text: string) => void,
): Promise<ContextFile[]> {
  const most = Math.min(PICTURES_MAX, IMAGE_REFERENCES_MAX - budget.firstPin + 1);
  const withEach: ContextFile[] = [];
  // Even an identical note can have different picture grants on another call.
  for (const { pictures: _previous, ...file } of files) {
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
      const remaining = PICTURES_BYTES - budget.bytes;
      const image = await host.readPicture(entry, PICTURE_BYTES, remaining);
      if (!image) continue;
      if (image === "oversized" || (image !== "full" && image.bytes > PICTURE_BYTES)) {
        warn(`Left out ${shown}: it's over ${PICTURE_BYTES / 1024 / 1024} MB.`);
        continue;
      }
      if (image === "full" || image.bytes > remaining) {
        warn(`Left out ${shown}: the pictures are full.`);
        continue;
      }
      budget.bytes += image.bytes;
      const picture: ContextPicture = {
        pin: budget.firstPin + budget.sent.length,
        path: shown,
        note: file.path,
        mediaType: image.mediaType,
        data: image.data,
      };
      budget.sent.push(picture);
      shows.push(picture);
    }
    withEach.push(shows.length ? { ...file, pictures: shows } : file);
  }
  return withEach;
}

// Stop at the nearest README even when two spellings make it ambiguous.
// Falling through would send a parent project's instructions.
function projectReadme(paths: PathIndex, dir: string): string | undefined {
  for (let folder = dir; folder; folder = dirnameOf(folder)) {
    const found = matchEntries(`${folder}/README.md`, "file", paths.names);
    if (found.length) return found.length === 1 ? found[0].path : undefined;
  }
  return undefined;
}

async function namedFiles(
  host: ContextHost,
  plan: PreparedContext,
  roots: ContextRoots,
  place: ContextPlace,
  warn: (text: string) => void,
): Promise<RootedPath[]> {
  if (place.type !== "file" || (!isFountainFile(place.path) && !isMarkdownFile(place.path))) return [];
  const source = await host.readText({ root: "space", path: place.path });
  if (typeof source !== "string") {
    const reason = source.private ? "it's private" : "it couldn't be read";
    warn(`Left out what ${fromRoot(place.path)} names: ${reason}.`);
    return [];
  }
  return namedEntries(plan, place.path, source, "space", roots.index);
}

function namedEntries(
  plan: PreparedContext,
  filePath: string,
  source: string,
  root: PathRoot,
  index: ContextRoots["index"],
): RootedPath[] {
  if (isFountainFile(filePath)) return plan.worldFiles(filePath, source).map((path) => ({ root, path }));
  if (!isMarkdownFile(filePath)) return [];
  const docDir = formatRootedPath({ root, path: dirnameOf(filePath) });
  return noteLinks(source).flatMap((link) => {
    const found = resolveWrittenPath(docDir, link.raw, link.form, index);
    const entry = found?.type === "file" ? parseRootedPath(found.path) : undefined;
    return entry && (isMarkdownFile(entry.path) || isFountainFile(entry.path)) ? [entry] : [];
  });
}

/** A model's link tool follows only links within the root it is reading.
 * Only the initial context can request additional scopes. */
export function filesNamedBy(
  plan: PreparedContext,
  filePath: string,
  source: string,
  root: PathRoot = "space",
): string[] {
  const index = (named: PathRoot) => (sameRoot(named, root) ? plan.paths : undefined);
  return namedEntries(plan, filePath, source, root, index).map((entry) => entry.path);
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
