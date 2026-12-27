// A model's reads of the space: its files listed, their text searched, a file
// read whole or by its sections, and a file's links. A generation's look, the
// assistant and the agent API hand their models these same tools, each with
// limits of its own, so a private, hidden or outside file answers like a
// missing one wherever a model asks. Every read goes through scopedReads.ts.
import path from "node:path";
import { type ToolSet, tool } from "ai";
import { z } from "zod";
import type { Passage, PassageResults, SpaceTreeNode } from "../protocol/api.ts";
import { cut, filesNamedBy, fromRoot, type PreparedContext, prepareContext } from "../protocol/contextLibrary.ts";
import {
  anchorKey,
  findSection,
  type MarkdownOutline,
  type MarkdownSection,
  outlineOf,
  requestedAnchor,
  sectionText,
} from "../protocol/markdownSections.ts";
import { type EntryType, findEntry } from "../protocol/pathIndex.ts";
import { isHiddenPath } from "../protocol/relativeReference.ts";
import { formatRootedPath, isLibraryRoot, isWithin, parseRootedPath } from "../protocol/rootedPath.ts";
import { type ContextFile, type ContextMessage, isMarkdownFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { entryDescription } from "./descriptions.ts";
import { documentIndex } from "./documentIndex.ts";
import { aliasedOnWindows, hiddenBelow, linkBelow, pathOnDisk, spelledBelow } from "./entryOnDisk.ts";
import { hasLineBounds, lineInputs, sliceLines } from "./fileLines.ts";
import { PASSAGE_DESCRIPTION, passageFields, passageInput } from "./passageSearch.ts";
import { presetPaths } from "./presets.ts";
import { namedEntryPath, PathAccessError, pathIndexOnDisk } from "./rootedFiles.ts";
import { libraryTree, readInScope, type SearchMatch, scopeTree, searchFiles, searchPassages } from "./scopedReads.ts";
import { readLibraryFile } from "./spaceFiles.ts";
import { isPrivateFile, isSpaceListedFile, listRootPaths, spaceListing } from "./tree.ts";

/** How much a reader's answers may hold, in characters; a limit left out is
 * none. */
export interface ReaderLimits {
  /** One answer: a list, a search, a note's headings, a file's links. */
  answer?: number;
  /** Default page size. Inventories and attached folders get the full answer allowance. */
  listPage?: number;
  /** One read: past it a long note comes back as its headings, and anything
   * else is cut. */
  file?: number;
  /** Every answer together: once it is spent, the reads stop. */
  total?: number;
  /** The matches a search shows, and how much of each line. */
  matches: number;
  line?: number;
}

/** A library the reads reach besides the space, named by its `lib:<id>/…`
 * address. */
export interface ReaderLibrary {
  id: string;
  label: string;
  /** Its folder on this computer. */
  dir: string;
}

export interface SpaceReaderOptions {
  spaceRoot: string;
  /** Only successful listings and reads count, including an empty folder. */
  onList?(): void;
  onRead?(): void;
  /** The folder the reads are bounded to, "" for the whole space. */
  scope: string;
  /** Share a generation's indexes. Other readers prepare them on first use. */
  context?: PreparedContext;
  /** Paths shown from the root, `/a/b.md`, rather than `a/b.md`. */
  rooted?: boolean;
  /** The reads' bound, as the model is told it. */
  where: string;
  limits: ReaderLimits;
  /** Chat supplies search and link guidance separately. Shorten tool
   * descriptions and show each matching file's link once. */
  compactTools?: boolean;
  lineRanges?: boolean;
  /** A list shows folders, and descriptions, besides files. */
  folders?: boolean;
  descriptions?: boolean;
  /** The link a model copies to name an entry in its reply, by its address. */
  linkTo?: (address: string, folder: boolean) => string | undefined;
  /** Only what the tree lists is read, as the agent API promises. */
  listedOnly?: boolean;
  /** The files the model has already, as the reads show paths, and the one
   * they are about, which they never hand over. */
  given?: readonly string[];
  withheld?: string;
  /** A file or section read once answers as read after. */
  once?: boolean;
  /** Said after a search's matches. */
  afterSearch?: string;
  /** Libraries the reads reach too, each whole: only those a user let the
   * model read. */
  libraries?: readonly ReaderLibrary[];
}

/** What the reads did, for whoever started them: each file taken, each
 * search, and a message for each file cut and for what the model couldn't
 * have. */
export interface ReadTrace {
  files: string[];
  searches: string[];
  messages: ContextMessage[];
}

/** One of the reader's tools, as every surface offers it. */
export interface SpaceTool {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  run(input: Record<string, unknown>): Promise<string>;
}

/** A file's links among the files the reads may show, by address: a bare
 * space path, or `lib:<id>/…` in a library. */
export interface FileLinks {
  path: string;
  linksTo: string[];
  linkedFrom: string[];
}

export interface SpaceReader {
  list(folder?: string): Promise<string>;
  search(query: string, folder?: string): Promise<string>;
  passagesOf(query: string, folder?: string): Promise<(PassageResults & { folder: string }) | undefined>;
  read(written: string, section?: string): Promise<string>;
  links(written: string): Promise<string>;
  /** The same links as data; undefined for a file the reads may not show. */
  linksOf(written: string): Promise<FileLinks | undefined>;
  /** Whether the reads may show the entry at an address, by the rules they
   * read by, whether or not it is still there. */
  sees(address: string, folder?: boolean): Promise<boolean>;
  tools: SpaceTool[];
  trace: ReadTrace;
  /** The text each read took, for an answer asked for after the reads. */
  taken(): ContextFile[];
  /** Whether the total is spent. */
  full(): boolean;
}

/** The answer once the total is spent. */
const FULL = "The context is full.";

const DESCRIPTION_CHARS = 200;

const shownCount = (count: number) => count.toLocaleString("en-US");

const collapseSpaces = (text: string) => text.replace(/\s+/g, " ");

function oneLine(text: string, limit: number, hit?: { start: number; end: number }): string {
  const line = collapseSpaces(text).trim();
  if (line.length <= limit) return line;
  if (!hit) return `${cut(line, limit - 1)}…`;

  // Match offsets precede whitespace folding. Keep the space immediately
  // before the hit. A whole match takes priority over omission marks.
  const before = collapseSpaces(text.slice(0, hit.start)).trimStart().length;
  const width = collapseSpaces(text.slice(hit.start, hit.end)).length;
  if (width <= limit && width + 2 > limit) return line.slice(before, before + width);
  if (limit <= 2) return "…";
  const side = Math.max(0, Math.floor((limit - width - 2) / 2));
  let start = Math.min(before - side, line.length - limit + 1);
  if (start <= 0) return `${cut(line, limit - 1)}…`;
  if (/[\uDC00-\uDFFF]/.test(line[start])) start++;

  // Drop partial words near the edges without losing the match or
  // discarding a long stretch of text with no spaces.
  const edge = Math.floor(side / 4);
  const rest = line.slice(start);
  const more = rest.length >= limit;
  let snippet = more ? cut(rest, limit - 2) : rest;
  if (more && rest[snippet.length] !== " ") {
    const space = snippet.lastIndexOf(" ");
    if (space >= snippet.length - edge) snippet = snippet.slice(0, space);
  }
  if (line[start - 1] !== " ") {
    const space = snippet.indexOf(" ");
    if (space >= 0 && space < edge) snippet = snippet.slice(space + 1);
  }
  return `…${snippet.trim()}${more ? "…" : ""}`;
}

/** The files in a tree, in its order; with `folders`, each folder ahead of
 * what it holds. */
export function entriesOf(nodes: readonly SpaceTreeNode[], folders = false): SpaceTreeNode[] {
  return nodes.flatMap((node) =>
    node.type === "file" ? [node] : [...(folders ? [node] : []), ...entriesOf(node.children ?? [], folders)],
  );
}

const unseen = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof PathAccessError;

// A written path as a space path: "" for the space's own folder, undefined
// for one that climbs out of it.
function spacePathOf(written: string): string | undefined {
  if (aliasedOnWindows(written)) return undefined;
  const normal = path.posix.normalize(written.trim().replace(/^\/+/, "") || ".");
  if (normal === ".." || normal.startsWith("../")) return undefined;
  return normal === "." ? "" : normal.replace(/\/+$/, "");
}

// A folder's description is its README's, which a private README keeps.
async function descriptionIn(rootDir: string, node: SpaceTreeNode): Promise<string | undefined> {
  if (node.description !== undefined) return node.description;
  const dir = contentFiles.path(rootDir, path.posix.dirname(node.path));
  if (node.type === "file") return entryDescription(dir, node.name, "file");
  const readme = namedEntryPath(contentFiles.path(rootDir, node.path), "README.md");
  return (await isPrivateFile(readme)) ? undefined : entryDescription(dir, node.name, "directory");
}

function isPrivateIn(rootDir: string, inside: string) {
  const file = contentFiles.path(rootDir, inside);
  return isPrivateFile(file, pathOnDisk(file));
}

export function createSpaceReader(options: SpaceReaderOptions): SpaceReader {
  const { spaceRoot, scope, where, limits, compactTools } = options;
  const libraries = options.libraries ?? [];
  const show = (spacePath: string, folder = false) =>
    options.rooted ? fromRoot(spacePath, folder) : folder && spacePath ? `${spacePath}/` : spacePath;
  const given = new Set(options.given ?? []);
  const trace: ReadTrace = { files: [], searches: [], messages: [] };
  const warn = (text: string) => trace.messages.push({ level: "warn", text });
  // What of each file was read, by line: a part inside one already read is
  // answered as read.
  const read = new Map<string, { start: number; end: number }[]>();
  const gathered: ContextFile[] = [];
  let room = limits.total ?? Number.POSITIVE_INFINITY;
  let full = false;

  let index = options.context && Promise.resolve(options.context);
  const indexed = () => (index ??= listRootPaths(spaceRoot).then(prepareContext));
  let listingOptions: ReturnType<typeof spaceListing> | undefined;
  const listed = (spacePath: string) => {
    listingOptions ??= spaceListing();
    const filePath = contentFiles.path(spaceRoot, spacePath);
    if (isHiddenPath(spacePath) || hiddenBelow(spaceRoot, filePath)) return false;
    return isSpaceListedFile(path.basename(pathOnDisk(filePath)), listingOptions);
  };

  // A file written as it is on disk needs no listing; anything else is
  // matched as entry names match, so a link, which the listing never holds,
  // leads nowhere. One with no leading slash is tried from the scope's folder
  // first: a model often drops the part of the path it shares with every file
  // it was shown.
  async function find(written: string, want: EntryType): Promise<string | undefined> {
    const relative = spacePathOf(written);
    if (relative === undefined) return undefined;
    if (!options.context && want === "file" && relative) {
      const file = contentFiles.path(spaceRoot, relative);
      const entry = await contentFiles.lstat(file).catch(() => undefined);
      if (entry?.isFile() && spelledBelow(spaceRoot, file) === relative) return relative;
    }
    const paths = want === "directory" && !index ? pathIndexOnDisk(spaceRoot) : (await indexed()).paths;
    const atRoot = findEntry(paths, relative, want)?.path;
    if (!scope || written.trim().startsWith("/")) return atRoot;
    return findEntry(paths, `${scope}/${relative}`, want)?.path ?? atRoot;
  }

  // A written path naming a library, `lib:<id>/…`: the library and the path
  // inside it, "" for its top. Null for a library the reads don't reach,
  // which answers as missing; undefined for a path in the space.
  function libraryPathOf(written: string): { library: ReaderLibrary; inside: string } | null | undefined {
    const trimmed = written.trim();
    if (!trimmed.startsWith("lib:")) return undefined;
    try {
      const { root, path: inside } = parseRootedPath(trimmed.replace(/\/+$/, ""));
      const library = isLibraryRoot(root) ? libraries.find((each) => each.id === root.library) : undefined;
      return library ? { library, inside } : null;
    } catch {
      return null;
    }
  }

  const libraryIndexes = new Map<string, Promise<PreparedContext>>();
  const libraryIndexed = (library: ReaderLibrary) => {
    let found = libraryIndexes.get(library.id);
    if (!found) {
      found = listRootPaths(library.dir).then(prepareContext);
      libraryIndexes.set(library.id, found);
    }
    return found;
  };

  // A library's entry, found as one in the space is. The listing a miss falls
  // back on walks the whole library, which a large one on a slow drive makes
  // worth skipping.
  async function findInLibrary(library: ReaderLibrary, inside: string, want: EntryType): Promise<string | undefined> {
    if (inside === "") return want === "file" ? undefined : "";
    if (isHiddenPath(inside) || aliasedOnWindows(inside)) return undefined;
    const absolute = contentFiles.path(library.dir, inside);
    const entry = await contentFiles.lstat(absolute).catch(() => undefined);
    const isWanted = want === "file" ? entry?.isFile() : want === "directory" ? entry?.isDirectory() : entry;
    if (isWanted && linkBelow(library.dir, absolute) === undefined && !hiddenBelow(library.dir, absolute)) {
      return inside;
    }
    const { paths } = await libraryIndexed(library);
    return findEntry(paths, inside, want)?.path;
  }

  // A missing file and one the model may not see answer alike, so it can't
  // tell them apart.
  const noFile = (written: string) => `There's no file at ${written} in ${where}.`;
  const noFolder = (written: string) => `There's no folder at ${written} in ${where}.`;
  const linkNote = (address: string, folder = false) => {
    const link = options.linkTo?.(address, folder);
    return link ? ` (link ${link})` : "";
  };
  const linked = (spacePath: string, folder = false) => `${show(spacePath, folder)}${linkNote(spacePath, folder)}`;
  // A library's entry as the model is shown it: by its address, a folder
  // ending in `/`, the library's top as `lib:<id>/`.
  const atLibrary = (library: ReaderLibrary, inside: string, folder = false) =>
    `lib:${library.id}/${inside}${folder && inside ? "/" : ""}`;
  const libraryAddress = (library: ReaderLibrary, inside: string) =>
    formatRootedPath({ root: { library: library.id }, path: inside });
  const libraryLinked = (library: ReaderLibrary, inside: string, folder = false) =>
    `${atLibrary(library, inside, folder)}${linkNote(libraryAddress(library, inside), folder)}`;

  async function isPrivate(spacePath: string): Promise<boolean> {
    return isPrivateIn(spaceRoot, spacePath);
  }

  async function sees(address: string, folder = false): Promise<boolean> {
    const inLibrary = libraryPathOf(address);
    if (inLibrary !== undefined) return inLibrary !== null && !isHiddenPath(inLibrary.inside);
    const spacePath = spacePathOf(address);
    if (spacePath === undefined || isHiddenPath(spacePath) || !isWithin(scope, spacePath)) return false;
    if (folder) return true;
    return (!options.listedOnly || listed(spacePath)) && !(await isPrivate(spacePath));
  }

  // Paths the reads may show the model: inside the scope, listed where only
  // the listed are read, never private.
  async function visible(spacePaths: readonly string[]): Promise<string[]> {
    const shown: string[] = [];
    for (const spacePath of new Set(spacePaths)) {
      if (!isWithin(scope, spacePath) || (options.listedOnly && !listed(spacePath))) continue;
      if (!(await isPrivate(spacePath))) shown.push(spacePath);
    }
    return shown;
  }

  // An answer's lines, up to its share and what the total has left, with
  // `rest` said once a line doesn't fit. An answer with no room fills the
  // total, which ends the reads.
  function spendLines(lines: readonly string[], rest?: string, more = false): string {
    const share = Math.min(limits.answer ?? Number.POSITIVE_INFINITY, room);
    let text = "";
    for (const line of lines) {
      const next = text ? `${text}\n${line}` : line;
      if (next.length > share) {
        more = true;
        break;
      }
      text = next;
    }
    if (!text) {
      if (limits.total === undefined) return `${cut(lines[0] ?? "", share - 1)}…`;
      full = true;
      return FULL;
    }
    if (more && rest) text = `${text}\n${rest}`;
    room -= text.length;
    return text;
  }

  // A read fails for a file the model may not see, or one that isn't text:
  // only the second is worth saying to it. A path through a link is one the
  // listing never holds, so it reads as missing too.
  async function failedRead(error: unknown, written: string, shown: string, isPrivateFound: boolean): Promise<string> {
    if (isPrivateFound) {
      warn(`Left out ${shown}: it's private.`);
      return noFile(written);
    }
    return unseen(error) ? noFile(written) : (error as Error).message;
  }

  type ListPage = { from: number; inventory: boolean };

  // A list's lines: each entry by its name and, while they still fit, its
  // description, whose reads are spent only on lines that can show.
  async function listLines(
    entries: readonly SpaceTreeNode[],
    name: (entry: SpaceTreeNode) => string,
    description: (entry: SpaceTreeNode) => Promise<string | undefined>,
    empty: string,
    page?: ListPage,
  ): Promise<string> {
    // Count only visible entries. Always take the first line, even if its
    // path and link alone exceed the page target, so the next page advances.
    const start = (page?.from ?? 1) - 1;
    const share = Math.min(limits.answer ?? Number.POSITIVE_INFINITY, room);
    const limit = page && !page.inventory ? Math.min(limits.listPage ?? share, share) : share;
    const lines: string[] = [];
    let length = 0;
    for (let i = start; i < entries.length; i++) {
      const entry = entries[i];
      const described = options.descriptions ? await description(entry) : undefined;
      const line = described ? `${name(entry)}: ${oneLine(described, DESCRIPTION_CHARS)}` : name(entry);
      if (lines.length && length + line.length > limit) break;
      lines.push(line);
      length += line.length + 1;
      if (length > limit) break;
    }
    const end = start + lines.length;
    const inventory = page?.inventory ? ", inventory=true" : "";
    const rest = limits.listPage
      ? `(Entries ${start + 1}–${end} of ${entries.length}. Continue with list_space_files for the same folder, from ${end + 1}${inventory}.)`
      : "(The list stops here. List one of its folders to see the rest.)";
    const reply = lines.length
      ? spendLines(lines, rest, end < entries.length)
      : entries.length
        ? `Past the end of this folder (${entries.length} listed).`
        : `${empty} holds no files.`;
    if (!full) options.onList?.();
    return reply;
  }

  async function list(folder: string | undefined, page?: ListPage): Promise<string> {
    if (full) return FULL;
    const inLibrary = folder === undefined ? undefined : libraryPathOf(folder);
    if (inLibrary === null) return noFolder(folder ?? "");
    if (inLibrary) {
      const { library } = inLibrary;
      const found = await findInLibrary(library, inLibrary.inside, "directory");
      if (found === undefined) return noFolder(folder ?? "");
      return listLines(
        entriesOf(await libraryTree(library.dir, found), options.folders),
        (entry) => libraryLinked(library, entry.path, entry.type === "directory"),
        (entry) => descriptionIn(library.dir, entry),
        atLibrary(library, found, true),
        page,
      );
    }
    let dir = scope;
    const wanted = folder === undefined ? "" : spacePathOf(folder);
    if (wanted === undefined) return noFolder(folder ?? "");
    if (wanted) {
      const found = await find(folder ?? "", "directory");
      if (found === undefined || !isWithin(scope, found) || isHiddenPath(found)) return noFolder(folder ?? "");
      dir = found;
    }
    return listLines(
      entriesOf(await scopeTree(spaceRoot, dir), options.folders),
      (entry) => linked(entry.path, entry.type === "directory"),
      (entry) => descriptionIn(spaceRoot, entry),
      show(dir, true) || where,
      page,
    );
  }

  const lineLimit = limits.line;
  const preview = lineLimit
    ? (text: string, start: number, end: number) => oneLine(text, lineLimit, compactTools ? { start, end } : undefined)
    : undefined;
  type Name = (inside: string, folder?: boolean) => string;
  function spendMatches(matches: readonly SearchMatch[], shown: Name, note: Name): string {
    // Keep one entry per hit so a file with many matches can still fit in part.
    const lines = matches.slice(0, limits.matches).map((match, i) => {
      if ("type" in match) {
        const folder = match.type === "directory";
        return `${shown(match.path, folder)}${note(match.path, folder)}`;
      }
      const sameFile = compactTools && matches[i - 1]?.path === match.path;
      if ("tag" in match) {
        const prefix = sameFile ? "  " : `${shown(match.path)}${note(match.path)}: `;
        return `${prefix}tagged ${match.tag}`;
      }
      const at = sameFile ? `  ${match.line}` : `${shown(match.path)}:${match.line}${note(match.path)}`;
      return `${at}: ${match.text}`;
    });
    if (matches.length > limits.matches) lines.push("(There are more. Search for something narrower to see them.)");
    const text = spendLines(lines, "(The matches stop here. Search for something narrower to see the rest.)");
    return text === FULL || !options.afterSearch ? text : `${text}\n${options.afterSearch}`;
  }

  async function searchIn(library: ReaderLibrary, inside: string, written: string, wanted: string): Promise<string> {
    const found = await findInLibrary(library, inside, "directory");
    if (found === undefined) return noFolder(written);
    const at = { dir: library.dir, root: { library: library.id } };
    const matches = await searchFiles(spaceRoot, {
      at,
      folder: found,
      query: wanted,
      limit: limits.matches + 1,
      preview,
    });
    if (matches.length === 0) return `Nothing in ${atLibrary(library, found, true)} matches "${wanted}".`;
    const shown: Name = (entry, folder) => atLibrary(library, entry, folder);
    const note: Name = (entry, folder) => linkNote(libraryAddress(library, entry), folder);
    return spendMatches(matches, shown, note);
  }

  async function search(query: string, folder?: string): Promise<string> {
    if (full) return FULL;
    const wanted = query.trim();
    if (!wanted) return "Search for some text.";
    trace.searches.push(wanted);
    let dir = scope;
    if (folder !== undefined && folder.trim() !== "") {
      const inLibrary = libraryPathOf(folder);
      if (inLibrary === null) return noFolder(folder);
      if (inLibrary) return searchIn(inLibrary.library, inLibrary.inside, folder, wanted);
      const found = await find(folder, "directory");
      if (found === undefined || !isWithin(scope, found) || isHiddenPath(found)) return noFolder(folder);
      dir = found;
    }
    const matches = await searchFiles(spaceRoot, {
      at: { dir: spaceRoot, root: "space" },
      folder: dir,
      query: wanted,
      limit: limits.matches + 1,
      preview,
      withheld: options.withheld,
    });
    if (matches.length === 0) return `Nothing in ${dir === scope ? where : show(dir, true)} matches "${wanted}".`;
    return spendMatches(matches, show, linkNote);
  }

  async function passagesOf(query: string, folder?: string) {
    if (folder && libraryPathOf(folder) !== undefined) return undefined;
    const dir = folder?.trim() ? await find(folder, "directory") : scope;
    if (dir === undefined || !isWithin(scope, dir) || isHiddenPath(dir)) return undefined;
    const results = await searchPassages(spaceRoot, dir, query, limits, options.withheld);
    return { folder: dir, ...results };
  }

  async function passages(query: string, folder?: string): Promise<string> {
    if (full) return FULL;
    const wanted = query.trim();
    if (!wanted) return "Search for some text.";
    trace.searches.push(wanted);
    const found = await passagesOf(wanted, folder);
    if (!found) return noFolder(folder ?? scope);
    const location = found.folder ? linked(found.folder, true) : where;
    const format = (hit: Passage) => {
      const file = `${show(hit.path)}:${hit.line}${linkNote(hit.path)}`;
      const heading = hit.heading ? ` › ${hit.heading}` : "";
      const byHeading = compactTools && hit.heading && requestedAnchor(hit.heading) === hit.anchor;
      const anchor = hit.anchor && !byHeading ? ` (section "${hit.anchor}")` : "";
      const target = hit.linksTo ? ` (possible reference to ${linked(hit.linksTo)})` : "";
      return `${file}${heading}${anchor}${target}${hit.passage ? `: ${hit.passage}` : ""}`;
    };
    const lines = found.matches.map(format);
    lines[0] = lines.length ? `Ranked passages in ${location}:\n${lines[0]}` : `No matching passages in ${location}.`;
    if (found.references.length) lines.push(`Possible references:\n${found.references.map(format).join("\n")}`);
    if (options.afterSearch) lines.push(options.afterSearch);
    return spendLines(lines);
  }

  const readAlready = (key: string, start: number, end: number) =>
    options.once && (read.get(key) ?? []).some((part) => part.start <= start && end <= part.end);

  // A long note's headings, each with its size, for the model to choose
  // sections from: cheaper than an opening that may not hold what it needs.
  function outlineReply(shown: string, size: number, outline: MarkdownOutline, within?: MarkdownSection): string {
    const sections = outline.sections.filter(
      (section) => !within || (section.start > within.start && section.end <= within.end),
    );
    const lines = sections.map((section) => {
      const name = `${"#".repeat(section.level)} ${section.title}`;
      const asked = section.anchor === anchorKey(section.title) ? "" : `, read as "${section.anchor}"`;
      return `${name} (${shownCount(sectionText(outline, section).length)}${asked})`;
    });
    const whole = within ? `${within.title} in ${shown}` : shown;
    const head = `${whole} is ${shownCount(size)} characters. Read the sections you need by heading:`;
    return spendLines([head, ...lines], "(The headings stop here.)");
  }

  // Text read into the model's context: held to a read's limit and what the
  // total has left, then gathered for the answer.
  function take(
    key: string,
    shown: string,
    text: string,
    part: { start: number; end: number; title?: string },
  ): string {
    const named = part.title === undefined ? shown : `${shown} › ${part.title}`;
    const over = limits.file !== undefined && text.length > limits.file;
    const content = over ? cut(text, limits.file ?? text.length) : text;
    const limit = shownCount(limits.file ?? 0);
    const reply = over ? `${content}\n\n(Cut to its first ${limit} characters.)` : text;
    if (reply.length > room) {
      warn(`Left out ${named}: the context is full.`);
      full = true;
      return FULL;
    }
    room -= reply.length;
    read.set(key, [...(read.get(key) ?? []), { start: part.start, end: part.end }]);
    trace.files.push(named);
    options.onRead?.();
    gathered.push({ path: shown, ...(part.title === undefined ? {} : { section: part.title }), content });
    if (over) trace.messages.push({ level: "info", text: `Cut ${named} to its first ${limit} characters.` });
    return reply;
  }

  type FileSelection = string | { startLine: number; endLine?: number } | undefined;
  function readText(key: string, shown: string, content: string, section: FileSelection): string {
    if (typeof section === "object") {
      const { startLine, endLine } = section;
      const text = sliceLines(content, startLine, endLine);
      if (text === undefined) return "That line range is past the end of the document.";
      // A bounded read must stay partial even if it spans the entire file.
      return take(key, shown, text, {
        start: startLine - 1,
        end: endLine ?? Number.POSITIVE_INFINITY,
        title: `lines ${startLine}–${endLine ?? "end"}`,
      });
    }
    const outline = isMarkdownFile(key) ? outlineOf(content) : undefined;
    const long = (text: string) => limits.file !== undefined && text.length > limits.file;
    if (section === undefined) {
      if (readAlready(key, 0, Number.POSITIVE_INFINITY)) return "You've read that file already.";
      if (long(content) && outline?.sections.length) return outlineReply(shown, content.length, outline);
      return take(key, shown, content, { start: 0, end: Number.POSITIVE_INFINITY });
    }
    if (!outline?.sections.length) return `${shown} has no headings to read it by. Read it whole.`;
    const part = findSection(outline, section);
    if (!part) return `${shown} has no section "${section}". ${outlineReply(shown, content.length, outline)}`;
    if (readAlready(key, part.start, part.end)) return "You've read that section already.";
    const text = sectionText(outline, part);
    const inside = outline.sections.some((other) => other.start > part.start && other.end <= part.end);
    if (long(text) && inside) return outlineReply(shown, text.length, outline, part);
    return take(key, shown, text, { start: part.start, end: part.end, title: part.title });
  }

  async function readFile(written: string, section: FileSelection): Promise<string> {
    if (full) return FULL;
    const inLibrary = libraryPathOf(written);
    if (inLibrary === null) return noFile(written);
    if (inLibrary) {
      const { library } = inLibrary;
      const found = await findInLibrary(library, inLibrary.inside, "file");
      if (found === undefined) return noFile(written);
      const shown = atLibrary(library, found);
      let content: string;
      try {
        content = await readLibraryFile(library.dir, found);
      } catch (error) {
        return failedRead(error, written, shown, await isPrivateIn(library.dir, found));
      }
      return readText(shown, shown, content, section);
    }
    const found = await find(written, "file");
    if (found === undefined || (options.listedOnly && !listed(found))) return noFile(written);
    const shown = show(found);
    if (!isWithin(scope, found)) {
      warn(`Left out ${shown}: it's outside ${show(scope, true)}.`);
      return noFile(written);
    }
    if (found === options.withheld) return "That's the file the context is for, which it never holds.";
    // One that came cut may still be read by section, past its cut.
    if (given.has(shown) && section === undefined) return "That file came with the instruction.";
    let content: string;
    try {
      content = await readInScope(spaceRoot, scope, found);
    } catch (error) {
      return failedRead(error, written, shown, await isPrivate(found));
    }
    return readText(found, shown, content, section);
  }

  // A library's file links only inside its library, though a space note may
  // link to it.
  async function libraryLinksOf(library: ReaderLibrary, inside: string): Promise<FileLinks | undefined> {
    const found = await findInLibrary(library, inside, "file");
    if (found === undefined) return undefined;
    let source = "";
    try {
      source = await readLibraryFile(library.dir, found);
    } catch (error) {
      if (await isPrivateIn(library.dir, found)) {
        warn(`Left out ${atLibrary(library, found)}: it's private.`);
        return undefined;
      }
      if (unseen(error)) return undefined;
    }
    const plan = await libraryIndexed(library);
    const root = { library: library.id };
    const linksTo: string[] = [];
    for (const named of source ? filesNamedBy(plan, found, source, root) : []) {
      if (!(await isPrivateIn(library.dir, named))) linksTo.push(libraryAddress(library, named));
    }
    const address = libraryAddress(library, found);
    const roots = [
      { dir: spaceRoot, root: "space" as const },
      { dir: library.dir, root },
    ];
    const linkedFrom: string[] = [];
    const spacePaths: string[] = [];
    for (const link of await documentIndex().backlinks(address, roots, presetPaths(spaceRoot))) {
      const rooted = parseRootedPath(link.path);
      if (!isLibraryRoot(rooted.root)) spacePaths.push(rooted.path);
      else if (!(await isPrivateIn(library.dir, rooted.path))) linkedFrom.push(link.path);
    }
    return { path: address, linksTo, linkedFrom: [...(await visible(spacePaths)), ...linkedFrom] };
  }

  // A file that isn't text links to nothing, though a note may link to it.
  async function linksOf(written: string): Promise<FileLinks | undefined> {
    const inLibrary = libraryPathOf(written);
    if (inLibrary === null) return undefined;
    if (inLibrary) return libraryLinksOf(inLibrary.library, inLibrary.inside);
    const found = await find(written, "file");
    if (found === undefined || !isWithin(scope, found) || (options.listedOnly && !listed(found))) return undefined;
    let source = "";
    try {
      source = await readInScope(spaceRoot, scope, found);
    } catch (error) {
      if (await isPrivate(found)) {
        warn(`Left out ${show(found)}: it's private.`);
        return undefined;
      }
      if (unseen(error)) return undefined;
    }
    const plan = await indexed();
    const linksTo = source ? await visible(filesNamedBy(plan, found, source)) : [];
    const space = { dir: spaceRoot, root: "space" as const };
    const target = formatRootedPath({ root: "space", path: found });
    const backlinks = await documentIndex().backlinks(target, [space], presetPaths(spaceRoot));
    const linkedFrom = await visible(backlinks.map((link) => parseRootedPath(link.path).path));
    return { path: found, linksTo, linkedFrom };
  }

  // An address as the model is shown it, with its link.
  function linkedAddress(address: string): string {
    const inLibrary = libraryPathOf(address);
    return inLibrary ? libraryLinked(inLibrary.library, inLibrary.inside) : linked(address);
  }

  async function links(written: string): Promise<string> {
    if (full) return FULL;
    const found = await linksOf(written);
    if (!found) return noFile(written);
    const { linksTo, linkedFrom } = found;
    if (linksTo.length === 0 && linkedFrom.length === 0) {
      const shown = libraryPathOf(found.path) ? found.path : show(found.path);
      return `${shown} links to nothing in ${where}, and nothing there links to it.`;
    }
    const lines = [
      ...(linksTo.length > 0 ? ["Links to:", ...linksTo.map(linkedAddress)] : []),
      ...(linkedFrom.length > 0 ? ["Linked from:", ...linkedFrom.map(linkedAddress)] : []),
    ];
    return spendLines(lines, "(The links stop here.)");
  }

  const pathIs = options.rooted ? "from the root" : "relative to the space";
  // Said only where a library can be read, so a surface with none is told
  // nothing of them.
  const inLibraries = libraries.length > 0;
  const pathHint = compactTools && !options.rooted ? "Space-relative" : `File path ${pathIs}`;
  const pathInput = z.string().describe(pathHint + (inLibraries ? " or `lib:<id>/…`" : ""));
  const each = [options.linkTo && "links", options.descriptions && "available descriptions"];
  const extras = each.filter(Boolean).join(" and ");
  const query = compactTools ? z.string() : z.string().describe("Text and/or `tag:name` terms");
  const searchInput: z.ZodRawShape = inLibraries
    ? {
        query,
        folder: z
          .string()
          .optional()
          .describe(
            compactTools
              ? "Space folder or `lib:<id>/…`. Defaults to space."
              : `Folder ${pathIs}, \`lib:<id>/\` or its subfolder. Defaults to the whole space.`,
          ),
      }
    : { query };
  const folderInput = z.string().optional();
  const tools: SpaceTool[] = [
    {
      name: "list_space_files",
      title: "List space files",
      description: limits.listPage
        ? "List recursively in user order (1-based). Use inventory=true for full lists."
        : `List ${options.folders ? "files and folders" : "files"} in ${where} in user order${extras ? `, with ${extras}` : ""}.`,
      input: limits.listPage
        ? {
            folder: inLibraries ? folderInput.describe("Space path or `lib:<id>/…`") : folderInput,
            from: z.number().int().min(1).optional(),
            inventory: z.boolean().optional(),
          }
        : {
            folder: folderInput.describe(
              `Folder ${pathIs}${inLibraries ? ", `lib:<id>/` or its subfolder" : ""}. Omit for all.`,
            ),
          },
      run: ({ folder, from, inventory }) =>
        list(
          folder as string | undefined,
          limits.listPage ? { from: Number(from ?? 1), inventory: inventory === true } : undefined,
        ),
    },
    {
      name: "search_space_files",
      title: "Search the space",
      description: compactTools
        ? "Match lines ignoring case. Combine text with tag:name (includes nested tags). Tags alone find declarations. " +
          (inLibraries
            ? "Presets require their folder. Libraries also match names."
            : "Excludes presets. List their folder instead.")
        : `Find exact wording in ${where}, ignoring case. Returns matching lines with file${options.linkTo ? ", link" : ""} and line number. ` +
          "`tag:name` includes nested tags. Tags alone locate declarations. " +
          (inLibraries
            ? "Presets require their folder. Library searches also match file and folder names without line numbers."
            : "Presets are excluded. List their folder instead."),
      input: searchInput,
      run: ({ query, folder }) => search(String(query), folder as string | undefined),
    },
    {
      name: "search_space_passages",
      title: "Search note passages",
      description: compactTools
        ? "Rank Markdown notes by shared words. Returns best sections and possible references. Excludes presets and libraries. Empty results cannot prove novelty."
        : `${PASSAGE_DESCRIPTION} Searches ${where}, excluding presets and libraries.`,
      input: compactTools ? passageFields : passageInput,
      run: ({ query, folder }) => passages(String(query), folder as string | undefined),
    },
    {
      name: "read_space_file",
      title: "Read a space file",
      description: options.lineRanges
        ? "Read a section (heading or anchor, includes subsections) or lines (1-based inclusive). Path only for whole files."
        : limits.file === undefined
          ? `Read a file in ${where} or a note section including subsections.`
          : `Read a file in ${where}. Long notes return headings and sizes. Then request the sections you need.`,
      input: {
        path: pathInput,
        ...(options.lineRanges
          ? { section: z.string().optional(), ...lineInputs }
          : { section: z.string().optional().describe("Note heading. Omit for the whole file.") }),
      },
      run: async (input) => {
        const written = String(input.path);
        if (!options.lineRanges || !hasLineBounds(input)) return readFile(written, input.section as string | undefined);
        if (input.section !== undefined) return "Choose a section or a line range, not both.";
        const startLine = Number(input.startLine ?? 1);
        const endLine = input.endLine as number | undefined;
        if (endLine !== undefined && endLine < startLine) return "endLine must be at least startLine.";
        return readFile(written, { startLine, endLine });
      },
    },
    {
      name: "list_space_file_links",
      title: "List a file's links",
      description: compactTools
        ? "Note or screenplay links and backlinks, including world names."
        : `List outgoing links and notes linking to a note or screenplay in ${where}. Includes screenplay world names.`,
      input: { path: pathInput },
      run: ({ path: written }) => links(String(written)),
    },
  ];

  return {
    list,
    search,
    passagesOf,
    read: readFile,
    links,
    linksOf,
    sees,
    tools,
    trace,
    taken: () => [...gathered],
    full: () => full,
  };
}

/** The reader's tools as a model call takes them. */
export function toolSet(tools: readonly SpaceTool[]): ToolSet {
  return Object.fromEntries(
    tools.map((each) => [
      each.name,
      tool({
        description: each.description,
        inputSchema: z.object(each.input),
        execute: (input: Record<string, unknown>) => each.run(input),
      }),
    ]),
  );
}
