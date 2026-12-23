import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { entryNamesIn, isSpaceSkillAddress, parseSkillAddress } from "../../protocol/agentsAddress.ts";
import type { PassageResults, SpaceTreeNode } from "../../protocol/api.ts";
import { isAssistantRulesFile } from "../../protocol/assistantRules.ts";
import { illegalEntryNameReason, isHiddenName } from "../../protocol/entryName.ts";
import { isPresetPath, PRESETS_FILENAME, presetFolders } from "../../protocol/presets.ts";
import { isPrivateContent } from "../../protocol/privacy.ts";
import { isHiddenPath } from "../../protocol/relativeReference.ts";
import {
  basenameOf,
  dirnameOf,
  formatRootedPath,
  isLibraryPath,
  isWithinAddress,
  parseRootedPath,
  type RootedPath,
} from "../../protocol/rootedPath.ts";
import { parseTableFile } from "../../protocol/tableFile.ts";
import { serializeTableFile } from "../../protocol/tableHtml.ts";
import {
  emptyTable,
  type GenerateImageInput,
  holdsPath,
  isAppletFile,
  isCanvasFile,
  isClassFile,
  isFlowFile,
  isFountainFile,
  isMarkdownFile,
  isTableFile,
  mediaTypeForPath,
  type TableColumn,
  type TableFile,
  type TableRow,
  tableCell,
  unusedRowId,
  vectorImageMediaTypeForPath,
} from "../../protocol/types.ts";
import { checkCanvas } from "../canvasChange.ts";
import { checkFlowInView } from "../checkProposal.ts";
import { applyChanges, changesInput } from "../findReplace.ts";
import { createPassageSearch, PASSAGE_DESCRIPTION, passageInput } from "../passageSearch.ts";
import { isLookable, type LookItem, lookInputs, pictureName } from "../shownPictures.ts";
import type { WriteDocument } from "./directWrites.ts";
import type { AgentScreen } from "./screen.ts";
import { checkSkillFile, isOpenSkill } from "./skillChange.ts";
import { type PendingSet, type SpaceFS, WorkAreaError, type WorkAreaFailure, type WorkThread } from "./spaceFS.ts";
import type { Receipt, StagingBackend } from "./stagingBackend.ts";

const path = z.string().min(1);
export const agentInputs = {
  list_space_files: z.strictObject({ path: z.string() }),
  read_space_file: z.strictObject({ path }),
  search_space_passages: z.strictObject(passageInput),
  ...lookInputs,
  propose_create_document: z.strictObject({ path, content: z.string() }),
  propose_edits: z.strictObject({ path, changes: changesInput }),
  propose_edit_file: z.strictObject({ path, newContent: z.string() }),
};
export const workingPassages = {
  description: `${PASSAGE_DESCRIPTION} Searches the thread's readable working folders, excluding presets, instructions and libraries.`,
  inputSchema: agentInputs.search_space_passages,
};
const command = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("list_space_files"), arguments: agentInputs.list_space_files }),
  z.strictObject({ name: z.literal("read_space_file"), arguments: agentInputs.read_space_file }),
  z.strictObject({ name: z.literal("search_space_passages"), arguments: agentInputs.search_space_passages }),
  z.strictObject({ name: z.literal("look_at_image"), arguments: agentInputs.look_at_image }),
  z.strictObject({ name: z.literal("look_at_gallery"), arguments: agentInputs.look_at_gallery }),
  z.strictObject({ name: z.literal("propose_create_document"), arguments: agentInputs.propose_create_document }),
  z.strictObject({ name: z.literal("propose_edits"), arguments: agentInputs.propose_edits }),
  z.strictObject({ name: z.literal("propose_edit_file"), arguments: agentInputs.propose_edit_file }),
]);

export type AgentCommand = z.infer<typeof command>;
export type CommandResult =
  | { kind: "list"; paths: string[]; more: boolean }
  /** `waiting` marks a thread's own rules nobody has accepted. */
  | { kind: "read"; path: string; content: string; waiting?: true }
  | { kind: "passages"; data: PassageResults & { folders: string[] } }
  | { kind: "pictures"; items: LookItem[] }
  /** `outside` marks one outside the folders the thread changes. */
  | { kind: "staged"; callId: string; receipt: Receipt; outside?: true }
  /** Changed in the space itself. */
  | { kind: "written"; path: string; undo: boolean }
  /** Another thread's waiting changes hold the path, or supply what it needs. */
  | { kind: "blocked"; path: string; thread: string; needs?: string[] }
  | { kind: "refused"; code: WorkAreaFailure; problems?: string[] };

export interface AgentImage extends GenerateImageInput {
  label: string;
}

/** A reader's answer, and the document it read whole to give it, if one. */
export interface Reading {
  text: string;
  whole?: { path: string; content: string };
}

export interface AgentRequest {
  readonly prompt: string;
  readonly images?: readonly AgentImage[];
  readonly sessionId?: string;
  readonly signal: AbortSignal;
  readonly writable: boolean;
  /** Changes are made in the space itself, but for those that must wait. */
  readonly direct: boolean;
  /** The addresses on screen, a library's among them only while the
   * assistant may see it. */
  readonly shown: readonly string[];
  /** The looks this turn has something to look at with. */
  readonly looks: { image: boolean; gallery: boolean };
  revoke(): void;
  progress(text: string): void;
  invoke(command: AgentCommand): Promise<CommandResult>;
  /** Runs a reader of the host's own in turn with the commands, so it sees what
   * the last of them changed. A document read whole may then be edited, as
   * after the command that reads one. It throws once access is gone. Never
   * handed to an agent in another process: the reader keeps its own bounds. */
  consult(read: () => Promise<Reading>): Promise<string>;
  /** The text this thread has waiting for an `AGENTS.md` or a skill's file,
   * which every other reader shows as the space keeps it. Null while another
   * thread's waits there. */
  waitingRules(path: string): string | null | undefined;
}

export interface AgentOutcome {
  readonly status: "completed" | "cancelled" | "failed";
  readonly sessionId?: string;
  readonly reason?: string;
}

export interface AgentAdapter {
  run(request: AgentRequest): Promise<AgentOutcome>;
}

/** Exact rooted folders from kept policy. Omit edit for a read-only turn.
 * Returning no grants revokes the connection. */
export interface AgentGrants {
  readonly read: readonly string[];
  readonly edit?: readonly string[];
  /** Files on screen, each readable wherever it sits. */
  readonly shown?: readonly string[];
  /** The space's skills are within reach: only in a trusted space. */
  readonly skills?: boolean;
}

export interface AgentHost {
  prompt(turn: {
    turnId: string;
    prompt: string;
    images?: readonly AgentImage[];
    signal: AbortSignal;
    screen?: AgentScreen;
    grants(thread: WorkThread): AgentGrants | undefined;
    /** Writes to the space itself. Given in Editing alone: without it every
     * change waits for review. */
    write?: WriteDocument;
    progress?(text: string): void;
  }): Promise<AgentOutcome>;
}

/** What became of a change, in words for the model that asked for it. */
export function changeOutcome(result: Extract<CommandResult, { kind: "staged" | "written" | "blocked" }>): string {
  if (result.kind === "staged") {
    const { paths } = result.receipt;
    return [
      `Staged for thread review: ${JSON.stringify(paths)}. The kept files are unchanged.`,
      result.outside &&
        "It's outside the folders this thread changes, so it waits for the user in every mode. They may keep it, " +
          "and may let this thread change its folder from now on. Say so in your reply.",
      paths.some(isAssistantRulesFile) &&
        "It changes instructions, so it waits for the user in every mode. Until they keep it, go on following " +
          "the instructions as the space has them.",
    ]
      .filter(Boolean)
      .join(" ");
  }
  const path = JSON.stringify(result.path);
  if (result.kind === "written")
    return `Changed in the space: ${path}. ${result.undo ? "The user can undo it." : "It can't be undone from the thread."}`;
  const needs = result.needs?.length ? `It needs ${JSON.stringify(result.needs)}, which` : "It";
  const waits = result.needs?.length
    ? "only another thread's waiting changes supply"
    : "has another thread's changes waiting for review";
  return `Nothing was changed at ${path}. ${needs} ${waits}. Tell the user, who can keep or discard them in that thread.`;
}

/** Follows a thread's own waiting rules wherever they are read. */
export const RULES_NOT_IN_FORCE =
  "[This is the text you proposed, which the user hasn't kept. Change it if asked, but go on following the " +
  "instructions as the space has them.]";

/** What to do about a refusal that gave no problems, for the model it was
 * given to. */
export const REFUSED_NEXT: Partial<Record<WorkAreaFailure, string>> = {
  conflict: "The document changed. Read it again before editing.",
  invalid: "Check the document format and read the whole file before editing.",
};

function address(input: string, folder = false): string {
  let rooted: RootedPath;
  try {
    rooted = parseRootedPath(input);
  } catch {
    throw new WorkAreaError("invalid", "Invalid file address");
  }
  const names = rooted.root === "space" ? entryNamesIn(rooted.path) : rooted.path.split("/");
  if ((!rooted.path && !folder) || names.some(illegalEntryNameReason)) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  return formatRootedPath(rooted);
}

function within(folders: readonly string[], path: string): boolean {
  return folders.some((folder) => isWithinAddress(folder, path));
}

/** What a thread may change, each kind one its review can show and keep. */
export function supportedDocument(path: string) {
  return isMarkdownFile(path) || isFountainFile(path) || isTableFile(path) || isFlowFile(path) || isCanvasFile(path);
}

/** What a thread may read, wider than what it may change. */
export function readableDocument(path: string) {
  return (
    supportedDocument(path) ||
    isClassFile(path) ||
    isAppletFile(path) ||
    vectorImageMediaTypeForPath(path) !== undefined
  );
}

function mayRead(access: AgentGrants, path: string) {
  if (isSpaceSkillAddress(path)) return !!access.skills;
  return within(access.read, path) || !!access.shown?.includes(path);
}

function visibleFile(
  view: SpaceFS,
  kept: SpaceFS,
  target: string,
  access: AgentGrants,
  readable: (path: string) => boolean = readableDocument,
) {
  if (!mayRead(access, target)) throw new WorkAreaError("unavailable", "No such file");
  const file = view.stat(target, "literal");
  if (file?.kind !== "file" || file.sources?.some((path) => !mayRead(access, path))) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  // A pending rename can change which parser checks privacy. Test the working
  // bytes under every spelling and preserve the restrictions of kept files.
  const paths = [target, ...(file.sources ?? [])];
  if (!paths.every(readable)) throw new WorkAreaError("unavailable", "No such file");
  const content = view.readText(target);
  if (
    content.includes("\0") ||
    // Rules nobody has accepted reach only the thread that wrote them, whose
    // review view alone holds them.
    (view.view.kind !== "review" &&
      paths.some(isAssistantRulesFile) &&
      file.revision !== kept.stat(target)?.revision) ||
    (isSpaceSkillAddress(target) && !isOpenSkill(view, kept, parseSkillAddress(target).skill)) ||
    paths.some(
      (path) =>
        isPrivateContent(path, content) ||
        (kept.stat(path, "literal")?.kind === "file" && isPrivateContent(path, kept.readText(path))),
    )
  ) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  return { content, revision: file.revision, paths };
}

function unlessUnavailable<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof WorkAreaError && error.code === "unavailable") return;
    throw error;
  }
}

function listedFile(view: SpaceFS, kept: SpaceFS, path: string, access: AgentGrants) {
  if (!readableDocument(path) || isAssistantRulesFile(path)) return;
  return unlessUnavailable(() => visibleFile(view, kept, path, access));
}

/** An entry of the space on screen or open behind it, for the assistant to be
 * told of wherever it sits: a folder, a file whose text it can read, or one
 * of another kind. Undefined for a private file, and for nothing there. */
export function openedEntry(view: SpaceFS, kept: SpaceFS, target: string) {
  const entry = view.stat(target, "literal");
  if (entry?.kind === "directory") return { kind: "folder" as const };
  if (!entry) return;
  if (!readableDocument(target)) return { kind: "file" as const };
  const file = unlessUnavailable(() => visibleFile(view, kept, target, { read: [""] }));
  return file && { kind: "file" as const, content: file.content };
}

/** Drops the private files from a gallery's listing, by the kept copy of each
 * as well as the pending one. */
export async function listedInGallery(view: SpaceFS, kept: SpaceFS, entries: SpaceTreeNode[]) {
  const listed: SpaceTreeNode[] = [];
  for (const [index, entry] of entries.entries()) {
    // Reads are synchronous, and a folder can hold thousands of files.
    if (index % 64 === 63) await setImmediate();
    if (openedEntry(view, kept, entry.path)) listed.push(entry);
  }
  return listed;
}

// A folder's entries as every listing shows them. Skills have readers of their
// own.
function shownIn(view: SpaceFS, folder: string) {
  return view.list(folder).filter((entry) => !isHiddenName(basenameOf(entry.path)));
}

function listing(view: SpaceFS, kept: SpaceFS, target: string, access: AgentGrants): CommandResult {
  if (!within(access.read, target) || isHiddenPath(target)) throw new WorkAreaError("unavailable", "No such folder");
  const paths: string[] = [];
  let size = 0;
  for (const entry of shownIn(view, target)) {
    if (entry.kind === "file" && !listedFile(view, kept, entry.path, access)) continue;
    size += entry.path.length + 1;
    if (size > 20_000) return { kind: "list", paths, more: true };
    paths.push(entry.path + (entry.kind === "directory" ? "/" : ""));
  }
  return { kind: "list", paths, more: false };
}

// Only the kept declaration controls discovery. A pending edit must not
// hide a folder or turn its templates into ordinary notes.
function presets(kept: SpaceFS) {
  const file = kept.stat(PRESETS_FILENAME, "as-spelled");
  if (file?.kind !== "file") return [];
  const raw = kept.readText(file.path);
  try {
    return presetFolders(JSON.parse(raw));
  } catch {
    return [];
  }
}

async function passages(
  view: SpaceFS,
  kept: SpaceFS,
  access: AgentGrants,
  grants: () => AgentGrants | undefined,
  query: string,
  folder?: string,
): Promise<CommandResult> {
  if (folder !== undefined && (isLibraryPath(folder) || isHiddenPath(folder) || !within(access.read, folder))) {
    throw new WorkAreaError("unavailable", "No such folder");
  }
  const folders = folder === undefined ? access.read.filter((path) => !isLibraryPath(path)) : [folder];
  const excluded = presets(kept);
  const search = createPassageSearch(query);
  let batch = 0;
  // Overlapping grants must not change how common a word is.
  const pending = new Set(folders);
  for (const dir of pending) {
    if (isPresetPath(excluded, dir)) continue;
    for (const entry of shownIn(view, dir)) {
      // Snapshot reads are synchronous. Let the editor and cancellation
      // through without switching snapshots halfway through a ranking.
      if (++batch % 64 === 0) {
        await setImmediate();
        const live = grants();
        if (!live || !access.read.every((path) => within(live.read, path))) {
          throw new WorkAreaError("denied", "Tool access revoked");
        }
      }
      if (entry.kind === "directory") {
        pending.add(entry.path);
      } else if (isMarkdownFile(entry.path)) {
        const file = listedFile(view, kept, entry.path, access);
        if (file && !file.paths.some((path) => isPresetPath(excluded, path))) search.add(entry.path, file.content);
      }
    }
  }
  return { kind: "passages", data: { folders, ...search.results() } };
}

function checkEditable(access: AgentGrants, paths: readonly string[]) {
  if (!access.edit?.length || paths.some(isLibraryPath)) throw new WorkAreaError("denied", "Read-only");
}

/** Whether a path is outside the folders a thread changes. A skill belongs to
 * the whole space, so no folder of a thread's holds one. */
export function isOutside({ edit = [] }: AgentGrants, path: string): boolean {
  return !isSpaceSkillAddress(path) && !within(edit, path);
}

// What the user decides whatever the mode, so no agent rewrites its own
// rules, nor reaches past the folders it was given, unseen.
function mustWait(access: AgentGrants, path: string): boolean {
  return isAssistantRulesFile(path) || isOutside(access, path);
}

/** What a Flow at `path` may write to: the thread's folders. One outside them
 * waits for the user whole, so there it is what the thread reads. */
export function flowAccess(access: AgentGrants, path: string): AgentGrants {
  return isOutside(access, path) ? { ...access, edit: access.read } : access;
}

// The first line of a Table written otherwise than Pragma writes it.
function miswritten(text: string, table: TableFile): string | undefined {
  const lines = text.trim().split("\n");
  const exact = serializeTableFile(table).trim().split("\n");
  const at = exact.findIndex((line, index) => line !== lines[index]);
  if (at === -1 && lines.length === exact.length) return;
  const quoted = (line: string | undefined) => (line === undefined ? "nothing" : `\`${line.slice(0, 300)}\``);
  const index = at === -1 ? exact.length : at;
  return `Line ${index + 1} is ${quoted(lines[index])} where Pragma writes ${quoted(exact[index])}.`;
}

// What in a Table keeps it from being staged at all, whatever its rows say.
function unsupportedTable({ version, columns, links }: TableFile, added: boolean): string | undefined {
  if (version !== emptyTable().version) return `its format version is ${JSON.stringify(version)}`;
  if (!columns.length) return "it has no columns";
  if (links?.length) return "it links Flows";
  for (const { id, type, mediaFolder, unknownType, unknownAttributes } of columns) {
    if (added && (holdsPath(type) || mediaFolder)) return `its column ${JSON.stringify(id)} holds paths`;
    if (unknownType || unknownAttributes) {
      return `its column ${JSON.stringify(id)} has a type or an attribute Pragma doesn't know`;
    }
  }
}

// Gives each added row an id, or says which path cell changed. Nothing here
// checks what a path names, so only the user sets one: a row keeps its own.
//
// A row already there never gains an id. One without is told by its cells when
// unchanged, else by its place or its paths, never by a value many rows share.
// A row that lost only its path is that row still, not an added one.
function settleRows({ columns, rows }: TableFile, prior: readonly TableRow[]): string | undefined {
  const paths = columns.filter(({ type }) => holdsPath(type));
  const others = columns.filter(({ type }) => !holdsPath(type));
  const cell = (row: TableRow | undefined, { id }: TableColumn) => (row && tableCell(row.values, id)) ?? "";
  const same = (row: TableRow, was: TableRow, among: readonly TableColumn[]) =>
    among.every((each) => cell(row, each) === cell(was, each));
  const filled = (row: TableRow, among: readonly TableColumn[]) => among.some((each) => cell(row, each));
  const cells = (row: TableRow) => JSON.stringify(columns.map((each) => cell(row, each)));

  const left = new Set(prior.filter(({ id }) => !id));
  const byId = new Map(prior.map((row) => [row.id, row]));
  const byCells = Map.groupBy(left, cells);
  // Every unchanged row is claimed before a changed one looks for its own.
  const claimed = rows.map((row) => (row.id ? byId.get(row.id) : byCells.get(cells(row))?.shift()));
  for (const was of claimed) if (was) left.delete(was);
  const changedRow = (row: TableRow, inPlace: TableRow | undefined) => {
    if (inPlace && left.has(inPlace) && same(row, inPlace, paths)) return inPlace;
    const among = filled(row, paths) ? paths : others;
    return filled(row, among) ? [...left].find((was) => same(row, was, among)) : undefined;
  };

  const ids = new Set([...prior, ...rows].map(({ id }) => id));
  let place = 0;
  for (const [index, row] of rows.entries()) {
    const was = claimed[index] ?? (row.id ? undefined : changedRow(row, prior[place]));
    if (was) {
      left.delete(was);
      place = prior.indexOf(was) + 1;
    }
    const changed = paths.find((each) => cell(row, each) !== cell(was, each));
    if (changed) {
      return (
        `A path can't be set, changed or cleared from here: row ${index + 1}, column ${JSON.stringify(changed.id)}. ` +
        "Leave each row's paths and `data-id` as they are and a new row's paths empty. Tell the user, who can edit them."
      );
    }
    if (row.id || was) continue;
    row.id = unusedRowId(ids);
    ids.add(row.id);
  }
}

// The general reader tolerates markup it cannot preserve. Only accept tables
// that round-trip, without linked actions, new paths or schema edits.
// A refusal says why, since the model can fix its own text but not the file.
function tableContent(text: string, before?: string): { text: string } | { problem: string } {
  const prior = before === undefined ? undefined : parseTableFile(before);
  if (before !== undefined) {
    const why = !prior
      ? "Pragma can't read it"
      : (unsupportedTable(prior, false) ?? (miswritten(before, prior) && "it isn't written the way Pragma writes one"));
    if (why) return { problem: `This Table can't be changed from here: ${why}. Tell the user, who can edit it.` };
  }
  const table = parseTableFile(text);
  if (!table) return { problem: "This isn't a Table Pragma can read." };
  const why = !prior && unsupportedTable(table, true);
  if (why) return { problem: `This Table can't be made from here: ${why}.` };
  if (prior && serializeTableFile({ ...table, rows: [] }) !== serializeTableFile({ ...prior, rows: [] })) {
    return {
      problem: "Only a Table's rows can change here. Leave its title, metadata, columns, layout and cards as they are.",
    };
  }
  const line = miswritten(text, table);
  if (line) return { problem: `The Table isn't in Pragma's exact format. ${line}` };
  if (!prior && table.metadata?.length) return { problem: "Leave a new Table's metadata block empty." };
  const fields = new Set(table.columns.map((column) => column.id));
  if (fields.size < table.columns.length || table.columns.some((column) => !column.id.trim())) {
    return { problem: "Each column needs a `data-field` of its own." };
  }
  if ([...(table.card ?? []), ...(table.smallCard ?? [])].some((tile) => "field" in tile && !fields.has(tile.field))) {
    return { problem: "The Table's card names a column it doesn't have." };
  }
  const ids = new Set<string>();
  for (const { id } of table.rows) {
    if (!id) continue;
    if (!id.trim() || ids.has(id)) {
      return {
        problem: `A row's \`data-id\` is blank or used twice: ${JSON.stringify(id)}. Omit it on a new row.`,
      };
    }
    ids.add(id);
  }
  const problem = settleRows(table, prior?.rows ?? []);
  return problem ? { problem } : { text: serializeTableFile(table) };
}

function checkedText(target: string, content: string, before?: string) {
  if (
    !supportedDocument(target) ||
    content.includes("\0") ||
    !content.isWellFormed() ||
    isPrivateContent(target, content)
  ) {
    throw new WorkAreaError("invalid", "Unsupported document");
  }
  return isTableFile(target) ? tableContent(content, before) : { text: content };
}

// Validation can yield before the stage or Keep lock is acquired. Pin the
// referenced files and permissions, including the Table behind derived pins.
export async function prepareFlow(
  view: SpaceFS,
  kept: SpaceFS,
  access: AgentGrants,
  target: string,
  content: string,
  before?: string,
) {
  const dependencies = new Map<string, { revision?: string; write: boolean }>();
  const checked = await checkFlowInView(
    {
      at(path, use) {
        if (isLibraryPath(path) || !within(access.read, path) || isAssistantRulesFile(path)) return;
        const write = use === "write" || !!dependencies.get(path)?.write;
        if (write && !within(access.edit ?? [], path)) return;
        const entry = view.stat(path);
        if (!entry || entry.sources?.length) return;
        const revision = entry.kind === "file" ? entry.revision : undefined;
        dependencies.set(path, { revision, write });
        if (entry.kind === "directory") return "folder";
        if (mediaTypeForPath(path)) return { text: "" };
        return { text: visibleFile(view, kept, path, access, supportedDocument).content };
      },
    },
    target,
    content,
    before,
  );
  return {
    ...checked,
    needs: [...dependencies].filter(([, entry]) => entry.revision).map(([path]) => path),
    verify(current: SpaceFS, grants?: AgentGrants) {
      for (const [path, { revision, write }] of dependencies) {
        if (!grants || !within(grants.read, path) || (write && !within(grants.edit ?? [], path)))
          throw new WorkAreaError("denied", "Access to a Flow dependency changed.");
        const entry = current.stat(path);
        if (!entry || entry.sources?.length || (revision ? entry.revision !== revision : entry.kind !== "directory"))
          throw new WorkAreaError("conflict", "A Flow dependency changed. Review the Flow again.");
      }
    },
  };
}

const UNCHANGEABLE =
  "Only notes, screenplays, Tables, Flows and canvases can change from this thread. Describe the change for the user to make.";

/** The folder a gallery look shows: the first pane's that shows one of the
 * space. */
function shownGallery(view: SpaceFS, screen: AgentScreen | undefined): string | undefined {
  return screen?.panes.find((path) => !isLibraryPath(path) && view.stat(path)?.kind === "directory");
}

// What a turn could look at as it starts. A tool with nothing to show is
// never offered.
function looksOffered(view: SpaceFS, screen: AgentScreen | undefined): AgentRequest["looks"] {
  const gallery = shownGallery(view, screen) !== undefined;
  return {
    image: gallery || !!screen?.shown.some(isLookable),
    gallery: gallery && !!screen?.thumbnails,
  };
}

type Writing = Extract<AgentCommand, { name: `propose_${string}` }>;

// The whole text a call asks for, over the file's own when it has one.
function newText(request: Writing, before = "") {
  if (request.name === "propose_edits") return applyChanges(before, request.arguments.changes);
  return { text: request.name === "propose_edit_file" ? request.arguments.newContent : request.arguments.content };
}

function editorTools(
  backend: StagingBackend & { refresh?(): Promise<void> },
  set: PendingSet,
  turnId: string,
  grants: () => AgentGrants | undefined,
  screen: AgentScreen | undefined,
  write: WriteDocument | undefined,
): Pick<AgentRequest, "invoke" | "consult" | "waitingRules"> {
  const reads = new Map<string, string>();
  // What each file the turn wrote in the space was left as.
  const left = new Map<string, string | undefined>();
  function current() {
    const access = grants();
    if (!access) throw new WorkAreaError("denied", "Tool access revoked");
    backend.review(set);
    return {
      access: { ...access, shown: screen?.shown },
      view: backend.working(set.sandboxId),
      kept: backend.kept(),
    };
  }

  // The library a file on screen comes from can be closed to the assistant
  // while the turn runs, so its setting is read again each time.
  function onScreenLibrary(target: string) {
    if (!screen?.shown.includes(target) || screen.closed(target))
      throw new WorkAreaError("unavailable", "No such file");
    return screen;
  }

  async function lookAt(target: string): Promise<CommandResult> {
    const missing = () => new WorkAreaError("unavailable", "No picture of that name on screen");
    if (!screen || !isLookable(target)) throw missing();
    if (isLibraryPath(target)) onScreenLibrary(target);
    else {
      const { view, kept } = current();
      if (!screen.shown.includes(target) && !screen.panes.includes(dirnameOf(target))) throw missing();
      const entry = openedEntry(view, kept, target);
      if (entry?.kind !== "file") throw missing();
    }
    try {
      const image = await screen.picture(target);
      current();
      return { kind: "pictures", items: [{ text: `The ${pictureName(target)}:`, image }] };
    } catch (error) {
      if (error instanceof WorkAreaError) throw error;
      // A disk error's words hold the file's place on this computer.
      const { code, message } = error as NodeJS.ErrnoException;
      const why = code === undefined ? message : `The ${pictureName(target)} can't be read.`;
      return { kind: "refused", code: "unavailable", problems: [why] };
    }
  }

  async function lookAtGallery(from: number): Promise<CommandResult> {
    const { view, kept } = current();
    const folder = shownGallery(view, screen);
    if (folder === undefined || !screen?.thumbnails) throw new WorkAreaError("unavailable", "No gallery on screen");
    const items = await screen.thumbnails(folder, from, (entries) => listedInGallery(view, kept, entries));
    current();
    return { kind: "pictures", items };
  }

  // A file as this thread sees it. Rules are the kept ones, but for those it
  // has waiting itself, which it can go on changing.
  function seenFile(target: string) {
    const { access, view, kept } = current();
    const from = isAssistantRulesFile(target) ? backend.reviewView(set) : view;
    return visibleFile(from, kept, target, access);
  }

  function waitingRules(input: string) {
    if (!isAssistantRulesFile(input)) return;
    let target: string;
    try {
      target = address(input);
    } catch {
      return;
    }
    const holder = backend.owner(set.sandboxId, target);
    if (holder === undefined) return;
    return holder === set.threadId ? unlessUnavailable(() => seenFile(target).content) : null;
  }

  // Asked only once the thread may change the path, so a refusal never tells
  // of one it can't see.
  function checkOwner(target: string) {
    const holder = backend.owner(set.sandboxId, target);
    if (holder && holder !== set.threadId) throw new WorkAreaError("owned", "Another thread owns this path");
  }

  function replacement(target: string) {
    const file = seenFile(target);
    checkEditable(current().access, file.paths);
    checkOwner(target);
    return file;
  }

  function creation(target: string) {
    const { access, view, kept } = current();
    if (isSpaceSkillAddress(target) ? !access.skills : !within(access.read, target)) {
      throw new WorkAreaError("unavailable", "No such folder");
    }
    checkEditable(access, [target]);
    checkOwner(target);
    if (view.stat(target, "as-spelled") || kept.stat(target, "as-spelled")) {
      throw new WorkAreaError("conflict", "Destination unavailable");
    }
  }

  // A layer draws the file it names, and the thread can ask to see the
  // picture: naming one is reading it, so only a file it may read will do.
  async function canvasText(target: string, content: string, before: string | undefined) {
    const { access, view, kept } = current();
    // A layer only needs its picture to be there, whichever version it has.
    const needs = new Set<string>();
    const checked = await checkCanvas(content, target, before, (path) => {
      if (isLibraryPath(path) || !within(access.read, path) || view.stat(path)?.kind !== "file")
        return `this thread can't read a file at "${path}".`;
      if (kept.stat(path)?.kind !== "file") needs.add(path);
      return undefined;
    });
    return { ...checked, needs: [...needs] };
  }

  // What of `needs` one view has otherwise than the other.
  function differing(needs: readonly string[], one: SpaceFS, other: SpaceFS) {
    return needs.filter((path) => {
      const [a, b] = [one.stat(path), other.stat(path)];
      return a?.kind !== b?.kind || (a?.kind === "file" && a.revision !== b?.revision);
    });
  }

  // Names the thread whose waiting changes stand in the way.
  function blocked(path: string, needs?: string[]): CommandResult {
    const thread = backend.owner(set.sandboxId, needs?.[0] ?? path);
    return thread ? { kind: "blocked", path, thread, ...(needs && { needs }) } : { kind: "refused", code: "owned" };
  }

  // A passage is found again in the text as it stands, so one edit may follow
  // the turn's own last change without a fresh read. A whole new text may
  // not: it would undo what the model hasn't read.
  function leftByTurn(target: string, revision: string) {
    if (left.get(target) === revision) return true;
    return backend
      .review(set)
      .operations.some(
        (operation) =>
          operation.by.kind === "assistant" &&
          operation.by.turn === turnId &&
          operation.changes.some(({ path, after }) => path === target && after?.revision === revision),
      );
  }

  async function invoke(input: AgentCommand, priorReads: ReadonlyMap<string, string>): Promise<CommandResult> {
    const parsed = command.safeParse(input);
    if (!parsed.success) return { kind: "refused", code: "invalid" };
    const request = parsed.data;
    let target = "";
    try {
      if (!grants()) throw new WorkAreaError("denied", "Tool access revoked");
      await backend.refresh?.();
      if (request.name === "search_space_passages") {
        const { access, view, kept } = current();
        const { query, folder } = request.arguments;
        return await passages(
          view,
          kept,
          access,
          grants,
          query,
          folder === undefined ? undefined : address(folder, true),
        );
      }
      if (request.name === "look_at_gallery") return await lookAtGallery(request.arguments.from ?? 1);
      target = address(request.arguments.path, request.name === "list_space_files");
      if (request.name === "look_at_image") return await lookAt(target);
      if (request.name === "list_space_files") {
        const { access, view, kept } = current();
        return listing(view, kept, target, access);
      }
      if (request.name === "read_space_file") {
        const { access } = current();
        if (isLibraryPath(target) && !within(access.read, target)) {
          if (!readableDocument(target)) throw new WorkAreaError("unavailable", "No such file");
          const content = await onScreenLibrary(target)
            .readLibrary(target)
            .catch(() => {
              throw new WorkAreaError("unavailable", "No such file");
            });
          return { kind: "read", path: target, content };
        }
        const file = seenFile(target);
        reads.set(target, file.revision);
        const waiting = typeof waitingRules(target) === "string";
        return { kind: "read", path: target, content: file.content, ...(waiting && { waiting }) };
      }
      // Told by the name alone, so it says nothing of what is there.
      if (readableDocument(target) && !supportedDocument(target)) {
        return { kind: "refused", code: "invalid", problems: [UNCHANGEABLE] };
      }
      const file = request.name === "propose_create_document" ? undefined : replacement(target);
      if (!file) creation(target);
      else if (request.name !== "propose_edits" || !leftByTurn(target, file.revision)) {
        const expected = priorReads.get(target);
        if (expected === undefined) return { kind: "refused", code: "invalid" };
        if (expected !== file.revision) return { kind: "refused", code: "conflict" };
      }
      const written = newText(request, file?.content);
      if ("problem" in written) return { kind: "refused", code: "invalid", problems: [written.problem] };
      const misfit = isSpaceSkillAddress(target)
        ? checkSkillFile(backend.reviewView(set), backend.kept(), target, written.text, file?.content)
        : [];
      if (misfit.length) return { kind: "refused", code: "invalid", problems: [...misfit] };
      const checked = checkedText(target, written.text, file?.content);
      if ("problem" in checked) return { kind: "refused", code: "invalid", problems: [checked.problem] };
      const canvas = isCanvasFile(target) ? await canvasText(target, checked.text, file?.content) : undefined;
      if (canvas?.problems.length) return { kind: "refused", code: "invalid", problems: canvas.problems };
      const text = canvas?.content ?? checked.text;
      const { view, kept, access } = current();
      let flow: Awaited<ReturnType<typeof prepareFlow>> | undefined;
      if (isFlowFile(target)) {
        flow = await prepareFlow(view, kept, flowAccess(access, target), target, text, file?.content);
        if (flow.problems.length) return { kind: "refused", code: "invalid", problems: flow.problems };
      }
      // What Keep will check it against: the space and this thread's changes.
      // Another thread's could be discarded, and leave this one broken.
      const own = backend.reviewView(set);
      const foreign = differing(flow?.needs ?? canvas?.needs ?? [], view, own);
      if (foreign.length) {
        flow &&= await prepareFlow(own, kept, flowAccess(access, target), target, text, file?.content);
        if (!flow || flow.problems.length) return blocked(target, foreign);
      }
      const needs = flow?.needs ?? canvas?.needs ?? [];
      const change = { path: target, content: flow?.content ?? text, needs: flow?.needs };
      const recheck = (): undefined => {
        if (file) replacement(target);
        else creation(target);
        flow?.verify(backend.reviewView(set), flowAccess(current().access, target));
      };
      const waits =
        mustWait(access, target) || backend.owner(set.sandboxId, target) || differing(needs, own, kept).length;
      if (write && !waits) {
        // The user can take a folder back while the write waits its turn.
        const authorize = (): undefined => {
          recheck();
          if (mustWait(current().access, target)) throw new WorkAreaError("denied", "This change must wait");
        };
        const document = { set, path: target, expected: file?.revision, content: change.content };
        const { undo } = await write(document, authorize);
        left.set(target, backend.kept().stat(target)?.revision);
        return { kind: "written", path: target, undo };
      }
      const callId = randomUUID();
      const receipt = await backend.stage(
        { set, turnId, callId },
        [file ? { kind: "replace", expected: file.revision, ...change } : { kind: "create", ...change }],
        recheck,
      );
      return { kind: "staged", callId, receipt, ...(isOutside(access, target) && { outside: true }) };
    } catch (error) {
      const code = error instanceof WorkAreaError ? error.code : "storage";
      if (code === "owned") return blocked(target);
      // A file open in a window says what keeps it from taking the change.
      return { kind: "refused", code, ...(code === "busy" && { problems: [(error as Error).message] }) };
    }
  }

  async function consult(read: () => Promise<Reading>): Promise<string> {
    if (!grants()) throw new WorkAreaError("denied", "Tool access revoked");
    await backend.refresh?.();
    const { text, whole } = await read();
    current();
    // The reader looked after the refresh. Only the text the host holds too
    // can be what an edit is checked against.
    const path = whole && address(whole.path);
    const file = path && unlessUnavailable(() => seenFile(path));
    if (path && file && file.content === whole.content) reads.set(path, file.revision);
    return text;
  }

  // Parallel calls must not see a half-refreshed grant or use another
  // concurrent call's read as the basis for a blind replacement.
  let ready = Promise.resolve();
  function inTurn<T>(run: () => Promise<T>): Promise<T> {
    const result = ready.then(run);
    ready = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  return {
    invoke(input) {
      const priorReads = new Map(reads);
      return inTurn(() => invoke(input, priorReads));
    },
    consult: (read) => inTurn(() => consult(read)),
    waitingRules,
  };
}

/** Bind one provider session to one Pragma thread. Each turn gets fresh
 * authority and full reads, even when the provider resumes a conversation. */
export function createAgentHost(
  backend: StagingBackend & { refresh?(): Promise<void> },
  thread: WorkThread,
  adapter: AgentAdapter,
  sessionId?: string,
): AgentHost {
  let running = false;
  return {
    async prompt({ turnId, prompt, images, signal, screen, grants, write, progress }) {
      if (running) throw new WorkAreaError("busy", "A turn is running");
      if (signal.aborted) return { status: "cancelled" };
      let active = true;
      const live = () => active && !signal.aborted;
      const access = () => {
        if (!live()) return undefined;
        const current = grants(thread);
        if (!current) active = false;
        return current;
      };
      const initial = access();
      if (!initial) throw new WorkAreaError("denied", "Tool access revoked");
      const set = backend.begin(thread);
      running = true;
      try {
        // The folder on screen can be one made since the last read.
        if (screen?.shown.length) await backend.refresh?.();
        const outcome = await adapter.run({
          prompt,
          images,
          sessionId,
          signal,
          writable: !!initial.edit?.length,
          direct: !!write,
          shown: screen?.shown ?? [],
          looks: looksOffered(backend.working(set.sandboxId), screen),
          revoke() {
            active = false;
          },
          progress(text) {
            if (live()) progress?.(text);
          },
          ...editorTools(backend, set, turnId, access, screen, write),
        });
        sessionId = outcome.sessionId ?? sessionId;
        return signal.aborted ? { status: "cancelled", sessionId } : outcome;
      } finally {
        active = false;
        running = false;
      }
    },
  };
}
