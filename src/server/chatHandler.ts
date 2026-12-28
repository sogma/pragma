import path from "node:path";
import { isStepCount, type ModelMessage, streamText, type ToolSet, tool } from "ai";
import { z } from "zod";
import {
  keepsGenerationLog,
  loadGlobalConfig,
  type ResolvedMcpServer,
  resolveMcpServers,
  spaceTrust,
} from "../config/loadConfig.ts";
import {
  formatSkillAddress,
  isSkillAddress,
  isSpaceSkillAddress,
  parseSkillAddress,
} from "../protocol/agentsAddress.ts";
import type {
  AssistantAccess,
  ChatAttachment,
  ChatImageReference,
  ChatMessage,
  ChatMode,
  ChatResponse,
  ChatUnanswered,
  EffortLevel,
  LibraryRow,
  SelectedRange,
  TurnChange,
} from "../protocol/api.ts";
import { IMAGE_ASPECT_RATIOS } from "../protocol/aspectRatio.ts";
import { isAssistantRulesFile, waitReasons } from "../protocol/assistantRules.ts";
import { createdFileName, newEntryNameProblem } from "../protocol/entryName.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { IMAGE_REFERENCES_MAX } from "../protocol/flowNodes.ts";
import {
  credentialRefusal,
  noTextModelError,
  openModel,
  type ProviderLanguageModel,
  resolveModel,
  usageFromSteps,
} from "../protocol/modelProvider.ts";
import { describePropertyTypes } from "../protocol/propertyTypes.ts";
import {
  formatRootedPath,
  isLibraryPath,
  isLibraryRoot,
  isWithinAddress,
  parseRootedPath,
} from "../protocol/rootedPath.ts";
import { enclosingScopes, rootedScopeOf } from "../protocol/scopes.ts";
import { readSkillHead, SKILL_FILE } from "../protocol/skills.ts";
import { parseTableFile } from "../protocol/tableFile.ts";
import type { TokenUsage } from "../protocol/tokenUsage.ts";
import {
  audioMediaTypeForPath,
  imageMediaTypeForPath,
  isAppletFile,
  isCanvasFile,
  isFlowFile,
  isLutFile,
  isMarkdownFile,
  pdfMediaTypeForPath,
  rasterImageMediaTypeForPath,
  videoMediaTypeForPath,
} from "../protocol/types.ts";
import { CONTEXT_SECTION_LIMIT, type ContextSourceRegistry } from "./assistantContext.ts";
import {
  assistantReader,
  CHAT_ANSWER_LIMIT,
  createSkillReads,
  itsLink,
  LINKS_GUIDE,
  type LinkTo,
  linksFrom,
  namedAttachmentTexts,
  readAttached,
  SEARCH_GUIDE,
  WEB_GUIDE,
} from "./assistantReading.ts";
import {
  type AssistantSkill,
  assistantSkills,
  CREATE_SKILL_GUIDE,
  namedSkillsSection,
  skillsSection,
} from "./assistantSkills.ts";
import { CANVAS_GUIDE } from "./canvasChange.ts";
import { type CanvasPictureStore, createDiskCanvasPictureStore } from "./canvasPictureStore.ts";
import {
  attachmentPassage,
  characterBoundary,
  PASSAGE_CHARS,
  sectionIndex,
  suppliedAttachmentSource,
  textPassage,
} from "./chatAttachments.ts";
import { createFolderPreviews, type FolderPreview } from "./chatFolders.ts";
import { compactHistory, replyPassage } from "./chatHistory.ts";
import { currentPdfReader, pdfPassage } from "./chatPdfs.ts";
import { describeSelectedNode, describeSelection } from "./chatSelection.ts";
import { compactToolResults, createDocumentReads, minRepeatChars, previewMcpResults } from "./chatToolResults.ts";
import { chatToolSelection } from "./chatToolSelection.ts";
import { checkProposal, type ProposedEntries, RECORDED_GUIDE } from "./checkProposal.ts";
import { contentFiles } from "./contentFiles.ts";
import { hasLineBounds, lineInputs, sliceLines } from "./fileLines.ts";
import { applyChanges, CHANGES_DESCRIPTION, changesInput, type TextChange } from "./findReplace.ts";
import { generationsTool } from "./generationsTool.ts";
import { pictureForModel } from "./imageProcessor.ts";
import { isClosedLibraryPath, libraryRows } from "./libraries.ts";
import { collectMcpTools, type McpConnector, type McpToolSurface } from "./mcpTools.ts";
import { type PlaceTypes, placeTypes } from "./propertyTypes.ts";
import { addressKey, changeAddress, createStagedChanges } from "./proposedChanges.ts";
import { loadProtocolSpec, noSuchSection, specSectionInput, specToolDescription } from "./protocolSpec.ts";
import { type ChatPages, readWebpageTool } from "./readWebpage.ts";
import {
  formatWithinRoot,
  type ResolvedRootedPath,
  resolveRootedPath,
  resolveWithinSpace,
  spaceSkillsFolder,
} from "./rootedFiles.ts";
import {
  createLooks,
  folderEntries,
  isLookable,
  isSpaceCanvas,
  LOOK_AT_GALLERY_DESCRIPTION,
  LOW_DETAIL,
  type LookItem,
  type Looks,
  lookAtImageDescription,
  lookInputs,
  namingPictures,
  pictureName,
} from "./shownPictures.ts";
import { skillFilePath } from "./skills.ts";
import {
  findNameCollision,
  findNearestReadme,
  foldersToMake,
  type NearestReadme,
  readRevision,
  readRootedFile,
  readScopeRulesFile,
  readSpaceFile,
  readSpaceRulesFile,
} from "./spaceFiles.ts";
import { type SpaceTool, toolSet } from "./spaceReader.ts";
import { readStructure } from "./structure.ts";
import { columnIdChanges } from "./tableChange.ts";
import type { ChatImages } from "./threads.ts";
import type { ThumbnailStore } from "./thumbnailStore.ts";
import { isPrivateFile, rootScopesOnDisk } from "./tree.ts";
import { type Reading, RULES_NOT_IN_FORCE } from "./workArea/agentHost.ts";
import type { AssistantTurn } from "./workArea/assistantTurn.ts";
import type { ChatActivity } from "./workArea/chatProgress.ts";
import { withoutContentView } from "./workArea/contentView.ts";

// A selection or a second pane doesn't grant the focused tab's PDF read.
const PDF_UNREAD = "whose text you can read if the user focuses its tab or attaches it to a message";

// A turn asked its model for an effort level the model doesn't take.
// Refused rather than sent without one: the reply would read as made at the
// effort the user picked.
export class EffortLevelError extends Error {
  constructor(model: string, level: string) {
    super(`Model "${model}" takes no "${level}" effort level.`);
    this.name = "EffortLevelError";
  }
}

// A proposal with problems records nothing, so the model can fix the file and
// propose it again within the turn, rather than the user accepting a file
// that won't open as it says.
function unproposed(target: string, problems: readonly string[], mode: ChatMode): string {
  return [
    `Nothing was ${mode === "editing" ? "changed" : "proposed"}: \`${target}\` has problems. Fix them, then call this again.`,
    ...problems.map((problem) => `- ${problem}`),
  ].join("\n");
}

// Said when the user sees other text than the model sent, so it doesn't
// take what's shown for its own words.
function filledIn(proposed: string, shown: string): string {
  return shown === proposed ? "" : " Pragma filled in what it derives and wrote the file as its editor would.";
}

// How the model sees an image on screen: a raster image by asking for it, a
// vector image as the source it is.
function howToSee(image: ImageView): string {
  if (!rasterImageMediaTypeForPath(image.filePath)) return "It's a vector image: read_space_file reads its source.";
  return (
    "You know its name and folder, not what it depicts: call look_at_image only when the answer " +
    "depends on what it depicts, and then without asking first."
  );
}

// How the model sees a canvas named on screen: its layers as its file, and a
// canvas in the space as its flattened image too. A library hands out only
// its raster images, so its canvas is read as a file alone.
async function howToSeeCanvas(filePath: string, address: string): Promise<string> {
  if (await isPrivateFile(filePath)) {
    return "It's marked `visibility: private`, so its content must never reach you, and read_space_file refuses it.";
  }
  const layers = "Its file lists its layers, which read_space_file reads.";
  if (!isSpaceCanvas(address)) return layers;
  return (
    `${layers} You know its name and folder, not what it depicts: call look_at_image for its flattened ` +
    "image only when the answer depends on what it depicts, and then without asking first."
  );
}

// The ceiling on model ↔ tool round-trips in one turn. A turn rarely
// exceeds a handful of steps (read, search, read, edit); the ceiling exists
// so a model that loops on a tool can't spend the user's budget
// indefinitely. The last step can call no tool, so a turn that reaches it
// still ends in an answer rather than on a tool call.
const MAX_CHAT_STEPS = 25;

// The most one model call in a turn may write. Thinking spends it before the
// reply does, so a model that reasons gets room for a high effort level and
// an answer after it. Each such model takes the larger cap or is held to its
// own by its provider; an API may refuse a cap above a model's maximum, so
// any other model keeps the smaller one.
const OUTPUT_TOKENS = 16_384;
const REASONING_OUTPUT_TOKENS = 64_000;

// Ends a stretch of a request that the next one repeats, for the provider
// that rereads it at a lower price only when asked to. Set on the blocks
// themselves, never on the whole request: some servers that speak that
// provider's API refuse the request-wide field.
const CACHE_TO_HERE = { anthropic: { cacheControl: { type: "ephemeral" } } } satisfies ModelMessage["providerOptions"];

const passageInputs = {
  query: z.string().optional(),
  offset: z.number().int().nonnegative().optional(),
  length: z.number().int().positive().max(PASSAGE_CHARS).optional(),
};

interface ChatInstructions {
  shared: string;
  current: string;
}

// Keep the space rules and project context reusable when only the editor
// changes. Some endpoints accept a single system message only.
function cachedInstructions({ shared, current }: ChatInstructions, split: boolean) {
  const marked = (content: string) => ({ role: "system" as const, content, providerOptions: CACHE_TO_HERE });
  if (split && current) return [marked(shared), marked(current)];
  return marked([shared, current].filter(Boolean).join("\n\n"));
}

// Two of four marks can go to the system. The last preview survives the
// next batch of shortened replies. Move the final mark with each step or
// the SDK will carry old marks forward and exhaust the allowance.
function cachedToLast(messages: readonly ModelMessage[], lastPreview?: number): ModelMessage[] {
  const last = messages.length - 1;
  return messages.map((message, at) => ({
    ...message,
    providerOptions: at === last || at === lastPreview ? CACHE_TO_HERE : undefined,
  }));
}

/** An image is the one view a library's file comes in, so it also carries the
 * path it's named by: bare in the space, `lib:<id>/…` in a library. */
type ImageView = { view: "image"; filePath: string; path: string };

/** A picture the user has on screen, an image's or a canvas's, by its file
 * and the path it's named by. */
type ShownPicture = { filePath: string; path: string };

/** A file the focused pane points at apart from its own: the one its preview
 * shows, or a gallery's selected tile. Named by its path as an image is, since
 * a library's raster image can be one. */
export type SelectedFile = { filePath: string; path: string; previewing: boolean };

/** A tab open behind another, by its file and the path it's named by. */
export type OpenTab = { filePath: string; path: string };

/** The most background tabs a turn names: past it the list says little about
 * what the user is doing, and every turn pays for it. */
export const OPEN_TABS_NAMED = 50;

/** What the editor's center pane is showing, down to no file at all. The
 * assistant's context and tools key off this rather than a bare file path, so
 * a stale `filePath` can't make `edit_current_document` overwrite an open
 * image's bytes with text, or rewrite a file under the pane that renders it.
 *
 * `path` is the address a library's file is named by, which a view of one
 * must carry; a file in the space is named from where it sits. */
export type EditorContext =
  | { view: "document"; filePath: string; path?: string; selection?: SelectedRange }
  | { view: "folder"; dirPath: string; path?: string }
  | ImageView
  | { view: "video"; filePath: string; path?: string }
  | { view: "audio"; filePath: string; path?: string }
  | { view: "lut"; filePath: string; path?: string }
  | { view: "pdf"; filePath: string; path?: string }
  | { view: "applet"; filePath: string; path?: string }
  | { view: "flow"; filePath: string; path?: string; node?: string }
  | { view: "table"; filePath: string; path?: string }
  | { view: "class"; filePath: string; path?: string }
  | { view: "canvas"; filePath: string; path?: string }
  | { view: "none" };

// The address a view names its file by: a library's as the route gave it, a
// space file's from where it sits.
function addressOf(spaceRoot: string, view: Exclude<EditorContext, { view: "none" }>): string {
  if (view.path !== undefined) return view.path;
  const target = view.view === "folder" ? view.dirPath : view.filePath;
  return path.relative(spaceRoot, target).split(path.sep).join("/");
}

// A file's text for the model, by its address, through the doorway of the
// root it sits in, or a skill's own, which the space's refuses.
async function readAddressed(spaceRoot: string, address: string): Promise<string> {
  if (isSpaceSkillAddress(address)) return contentFiles.readText(skillFilePath(spaceRoot, address));
  return isLibraryPath(address) ? readRootedFile(spaceRoot, address) : readSpaceFile(spaceRoot, address);
}

// An open skill's file reaches the model only as the skill would: in a
// trusted space, and only a skill it may read. Any other reads as no file.
function skillShown(spaceRoot: string, view: EditorContext, skills: readonly AssistantSkill[]): EditorContext {
  if (view.view !== "document" || view.path !== undefined) return view;
  const address = addressOf(spaceRoot, view);
  if (!isSpaceSkillAddress(address)) return view;
  try {
    skillFilePath(spaceRoot, address);
    const { skill } = parseSkillAddress(address);
    return skills.some((each) => !each.user && each.folder === skill) ? view : { view: "none" };
  } catch {
    return { view: "none" };
  }
}

/** What the assistant may do with an entry, by its address: whatever the mode
 * allows in the space, and in a library what that library allows here. A
 * library this computer hasn't located, or whose folder is gone, gives
 * none. */
function assistantAccessOf(rows: readonly LibraryRow[], address: string): AssistantAccess | "space" {
  const row = libraryRowOf(rows, address);
  if (row === null) return "space";
  return row === undefined || row.missing ? "none" : row.assistant;
}

// The library an address names: null for one in the space, or one that
// doesn't parse, which the space's own checks answer; undefined for a
// library the space doesn't declare.
function libraryRowOf(rows: readonly LibraryRow[], address: string): LibraryRow | null | undefined {
  let root: ReturnType<typeof parseRootedPath>["root"];
  try {
    ({ root } = parseRootedPath(address.trim()));
  } catch {
    return null;
  }
  return isLibraryRoot(root) ? rows.find((library) => library.id === root.library) : null;
}

type PaneBacked = "flow" | "table" | "canvas";

// A Flow, Table or canvas pane holds its file in memory and writes the whole
// of it back on its next save, so a write under one would turn that save
// into a conflict.
function isPaneBackedView(context: EditorContext): context is Extract<EditorContext, { view: PaneBacked }> {
  return context.view === "flow" || context.view === "table" || context.view === "canvas";
}

// A change to an open Flow, Table or canvas reaches its pane instead, merged
// with the user's edits there.
function refusesChat(context: EditorContext, mode: ChatMode): boolean {
  return isPaneBackedView(context) && mode === "viewing";
}

// Editing's one exception, in its prompt's, its tools' and their results' words.
const RULES_WAIT =
  "A change to your instructions, an `AGENTS.md` or a skill, waits for the user to accept it in " +
  "Editing too, and so does a change that needs one: nothing is written until they do.";

function openPaneEdit(view: PaneBacked, mode: ChatMode): string {
  const surface = { flow: "graph", table: "Table", canvas: "canvas" }[view];
  const lands =
    mode !== "editing"
      ? `the change is drawn on the user's ${surface}, for them to accept or reject whole`
      : view === "table"
        ? "the change lands on the user's Table, and they can undo it"
        : `the change lands on the user's ${surface} as one step they can undo`;
  const known = {
    flow: "",
    table:
      " Keep each row's `data-id` and each column's `data-field` as they are, since the Table knows its " +
      "rows and columns by them; a new row needs no `data-id`.",
    canvas: ` ${CANVAS_GUIDE}`,
  }[view];
  return (
    "To change it, read its file whole and use propose_edits, or give propose_edit_file the whole new file: " +
    `${lands}, and a ` +
    `${view === "table" ? "cell" : "value"} they've changed since you read it stays theirs.${known} Its ` +
    `${view === "canvas" ? "name" : "name, metadata"} and format version can't be changed while it's open.`
  );
}

// What an open Flow's or Table's pane saves from its own copy, so a change
// to it from chat would be lost: the name, metadata and format version, and
// a Table's column ids, which the pane changes only after rewriting the
// Flows that name them.
function heldByPane(relative: string, before: string, after: string): string[] {
  // A canvas's one held field, its title, is refused wherever it is changed.
  if (isCanvasFile(relative)) return [];
  const [was, wants] = isFlowFile(relative)
    ? [parseFlowFile(before), parseFlowFile(after)]
    : [parseTableFile(before), parseTableFile(after)];
  if (!was || !wants) return [];
  const held = [
    was.name !== wants.name ? "its name" : "",
    JSON.stringify(was.metadata ?? []) !== JSON.stringify(wants.metadata ?? []) ? "its metadata" : "",
    was.version !== wants.version ? "its format version" : "",
  ];
  if ("columns" in was && "columns" in wants) {
    for (const id of columnIdChanges(was, wants)) held.push(`the \`${id}\` column's id (its \`data-field\`)`);
  }
  return held.filter(Boolean);
}

// A skill open on screen, whose folder no listing holds, so the rest of the
// screen's context leaves it out.
async function describeOpenSkills(
  spaceRoot: string,
  views: readonly EditorContext[],
  skills: readonly AssistantSkill[],
  waitingRules: (address: string) => string | null | undefined,
  changes: boolean,
): Promise<string[]> {
  const open: string[] = [];
  for (const [at, view] of views.entries()) {
    if (view.view !== "document" || skillShown(spaceRoot, view, skills).view === "none") continue;
    const address = addressOf(spaceRoot, view);
    if (!isSpaceSkillAddress(address) || (await isPrivateFile(view.filePath))) continue;
    const where = at === 0 ? "open" : "open in the other editor group";
    open.push(
      `The user has the skill file \`${address}\` ${where}. read_space_file reads it.` +
        (changes ? " A change to it waits for the user to keep it." : ""),
    );
    // The tab shows what waits. Another thread's isn't this one's to read, so
    // a selection in it can't be placed in the text the skill has.
    const waiting = waitingRules(address);
    const content =
      view.selection && waiting !== null
        ? (waiting ?? (await readAddressed(spaceRoot, address).catch(() => undefined)))
        : undefined;
    const selection =
      content && view.selection && describeSelection(content, address, view.selection, "read_space_file");
    if (selection) open.push(selection);
  }
  return open;
}

async function describeShownFolder(
  spaceRoot: string,
  dirPath: string,
  address: string,
  pane: "focused" | "beside",
  preview: FolderPreview,
): Promise<string> {
  const library = isLibraryPath(address);
  const read = async () => {
    if (isClosedLibraryPath(spaceRoot, address)) throw new Error("Folder unavailable.");
    const { rootDir, filePath } = resolveRootedPath(spaceRoot, address, "read");
    if (filePath !== path.resolve(dirPath)) throw new Error("Folder unavailable.");
    const entries = await folderEntries(rootDir, filePath, library);
    return { address, entries, descriptions: !library && !!readStructure(filePath) };
  };
  const listing = await read().catch(() => undefined);
  if (!listing) return "The folder is unavailable.";
  const { entries, descriptions } = listing;
  if (entries.length === 0) return "The folder is empty.";
  const excerpt = preview(pane, listing, read);
  if (library) return excerpt ?? `Its entries are: ${entries.map((node) => node.name).join(", ")}.`;
  if (descriptions) {
    if (excerpt) return `It keeps a manual order (\`_structure.json\`). ${excerpt}`;
    const listed = entries
      .map((node, index) => `${index + 1}. \`${node.name}\`${node.description ? `: ${node.description}` : ""}`)
      .join("\n");
    return `It keeps a manual order (\`_structure.json\`); its entries, in order, are:\n${listed}`;
  }
  if (excerpt) return `It has no \`_structure.json\`. ${excerpt}`;
  const names = entries.map((node) => node.name).join(", ");
  return `It has no \`_structure.json\`, so its entries come in the folder's own order: ${names}.`;
}

/** The other tabs open in the editor, named and never read here: a private
 * one, or one that isn't there to open, is left out. */
async function describeOpenTabs(tabs: readonly OpenTab[], linkTo: LinkTo): Promise<string | undefined> {
  const named = await Promise.all(
    tabs.map(async ({ filePath, path: address }) => {
      const entry = await contentFiles.stat(filePath).catch(() => undefined);
      if (!entry || (await isPrivateFile(filePath))) return [];
      return [`- \`${address || "."}\`.${itsLink(linkTo, address, entry.isDirectory())}`];
    }),
  );
  const lines = named.flat();
  if (lines.length === 0) return undefined;
  const more = lines.length - OPEN_TABS_NAMED;
  return [
    "The user also has these open in tabs they aren't looking at. They're named only so you know what's open: " +
      "read one when they ask about it.",
    "",
    ...lines.slice(0, OPEN_TABS_NAMED),
    ...(more > 0 ? [`- And ${more} more.`] : []),
  ].join("\n");
}

/** The tab the user's other editor group shows. Named, never quoted: the
 * model reads it when a question needs it, as it reads the focused document,
 * so a private one is named as private and never read. */
async function describeBeside(
  spaceRoot: string,
  beside: EditorContext,
  linkTo: LinkTo,
  mode: ChatMode,
  previewFolder: FolderPreview,
): Promise<string | undefined> {
  if (beside.view === "none") return undefined;
  const relative = addressOf(spaceRoot, beside);
  const named = `\`${relative || "."}\``;
  const surface = {
    document: `the document ${named}`,
    folder: `the folder ${named} in the gallery`,
    image: `the image ${named}`,
    video: `the video ${named}, which you can't read`,
    audio: `the audio file ${named}, which you can't read`,
    lut: `the LUT ${named}, which you can't read`,
    pdf: `the PDF ${named}, ${PDF_UNREAD}`,
    applet: `the applet ${named}, running`,
    flow: `the Flow ${named} as its node graph`,
    table: `the Table ${named} as rows and columns`,
    class: `the Class ${named} as its notes`,
    canvas: `the canvas ${named}`,
  }[beside.view];
  const sentences = [
    `The user's other editor group shows ${surface}.${itsLink(linkTo, relative, beside.view === "folder")}`,
  ];
  if (beside.view === "folder")
    sentences.push(await describeShownFolder(spaceRoot, beside.dirPath, relative, "beside", previewFolder));
  if (beside.view === "image") sentences.push(howToSee(beside));
  const canvas = beside.view === "canvas";
  if (canvas) sentences.push(await howToSeeCanvas(beside.filePath, relative));
  const hidden =
    beside.view === "document" || beside.view === "applet" || beside.view === "class" || isPaneBackedView(beside);
  const isPrivate = hidden && (await isPrivateFile(beside.filePath));
  if (hidden && !canvas) {
    sentences.push(
      isPrivate
        ? "It's marked `visibility: private`, so its content must never reach you, and read_space_file refuses it."
        : "Read it with read_space_file when answering needs what it contains.",
    );
  }
  if (isPaneBackedView(beside)) {
    sentences.push(
      refusesChat(beside, mode) || isPrivate
        ? "It can't be changed from chat while it's open."
        : openPaneEdit(beside.view, mode),
    );
  }
  return sentences.join(" ");
}

/** The file the focused pane points at, named as the tab beside is and
 * hedged as a selection is: one left selected a while ago may not be what a
 * question means by "this". */
async function describeSelectedFile(selected: SelectedFile & { folder: boolean }, linkTo: LinkTo): Promise<string> {
  const { filePath, folder } = selected;
  const named = `\`${selected.path}\``;
  const image = !folder && imageMediaTypeForPath(filePath) !== undefined;
  const canvas = !folder && isCanvasFile(filePath);
  const unreadable = videoMediaTypeForPath(filePath)
    ? "video"
    : audioMediaTypeForPath(filePath)
      ? "audio file"
      : pdfMediaTypeForPath(filePath)
        ? "PDF"
        : isLutFile(filePath)
          ? "LUT"
          : undefined;
  const surface = folder
    ? `the folder ${named}`
    : image
      ? `the image ${named}`
      : canvas
        ? `the canvas ${named}`
        : unreadable
          ? `the ${unreadable} ${named}, ${unreadable === "PDF" ? PDF_UNREAD : "which you can't read"}`
          : `the file ${named}`;
  const sentences = [
    `${selected.previewing ? "The user is previewing" : "The user has selected"} ${surface}.` +
      itsLink(linkTo, selected.path, folder),
  ];
  if (image) sentences.push(howToSee({ view: "image", filePath, path: selected.path }));
  else if (canvas) sentences.push(await howToSeeCanvas(filePath, selected.path));
  else if (!folder && !unreadable) {
    sentences.push(
      (await isPrivateFile(filePath))
        ? "It's marked `visibility: private`, so its content must never reach you, and read_space_file refuses it."
        : "Read it with read_space_file when answering needs what it contains.",
    );
  }
  sentences.push("This may or may not be what they're asking about.");
  return sentences.join(" ");
}

// What a library's file is to the assistant, said where the file is named;
// nothing for a file in the space.
function libraryNote(rows: readonly LibraryRow[], address: string): string {
  const access = assistantAccessOf(rows, address);
  if (access === "space" || access === "none") return "";
  const label = libraryRowOf(rows, address)?.label;
  return access === "read-write"
    ? ` It's in the library "${label}", where you may read and change files.`
    : ` It's in the library "${label}", which you may read but not change.`;
}

/** The libraries the space declares and what the assistant may do in each, so
 * it names them by address and can say how to open one up to it. */
function describeLibraries(rows: readonly LibraryRow[], linkTo: LinkTo, changes: boolean): string | undefined {
  if (rows.length === 0) return undefined;
  const lines = rows.map((row) => {
    const named = `- \`lib:${row.id}/\` "${row.label}"${row.description ? `: ${row.description}` : ""}.`;
    const link = itsLink(linkTo, `lib:${row.id}`, true);
    if (row.path === undefined) return `${named} It isn't on this computer, so nothing in it can be read.`;
    if (row.missing) return `${named} Its folder can't be reached right now.`;
    if (row.assistant === "read-write") return `${named} You may read it and change its files.${link}`;
    if (row.assistant === "read-only") return `${named} You may read it, but not change it.${link}`;
    return `${named} You may not see it: the user can let you in the library's Properties, under Assistant.`;
  });
  const writable = changes && rows.some((row) => row.assistant === "read-write" && !row.missing);
  return [
    "## Libraries",
    "",
    "Folders the space declares besides its own, each named by its address. Read one you may see with the " +
      "tools that read the space, passing its address, `lib:<id>/`, or a path inside it." +
      (writable
        ? " propose_create_document, propose_edits and propose_edit_file take a library's paths where you may change it. A " +
          "change in a library past this thread's own folder waits for the user, in Editing too, unless they've " +
          "let this thread change that folder: propose it all the same, and say in your reply that it waits."
        : ""),
    "",
    ...lines,
  ].join("\n");
}

interface ScopeRules {
  folder: string;
  path: string;
  content: string;
}

// The rules each scope around a thread's gives, outermost first, past the
// space root's own, which every thread reads: a library thread's start at its
// library's top.
async function scopeRules(spaceRoot: string, scope: string): Promise<ScopeRules[]> {
  let folders: string[];
  try {
    const { root, path: inRoot } = parseRootedPath(scope);
    folders = enclosingScopes(rootScopesOnDisk(spaceRoot, scope), inRoot)
      .map((each) => formatRootedPath({ root, path: each }))
      .filter((folder) => folder !== "");
  } catch {
    return [];
  }
  const read = await Promise.all(folders.map((folder) => readScopeRulesFile(spaceRoot, folder)));
  return folders.flatMap((folder, at) => {
    const rules = read[at];
    return rules ? [{ folder, ...rules }] : [];
  });
}

// The rules around each of `folders` in turn, each scope's once: those the
// prompt carries, and through `more` those of a scope the model proposes a
// change in, which it hasn't been told.
async function toldRules(spaceRoot: string, folders: readonly string[]) {
  const told = new Set<string>();
  async function untold(scope: string): Promise<ScopeRules[]> {
    const rules = (await scopeRules(spaceRoot, scope)).filter((each) => !told.has(addressKey(each.folder)));
    for (const { folder } of rules) told.add(addressKey(folder));
    return rules;
  }
  const around: ScopeRules[] = [];
  for (const folder of folders) around.push(...(await untold(folder)));
  return {
    around,
    async more(scope: string): Promise<string> {
      return (await untold(scope))
        .map(
          (rules) =>
            `\n\nThe folder \`${rules.folder}\` gives rules of its own (${rules.path}), which apply inside it and ` +
            `win over the space's where the two differ:\n\n${rules.content}`,
        )
        .join("");
    },
  };
}

/** Assembles the assistant's orientation: what's open in the editor, the
 * operating rules of the space and of each scope around the thread's folders
 * (their AGENTS.md), the nearest project README and the space's libraries.
 * This lets the assistant answer "what project is this" without first guessing
 * it should go looking.
 *
 * A library's file has no project around it. Each module's context source
 * adds its own section after the README. A pane outside the thread's folders
 * takes a change as Suggesting's are taken. */
async function buildSpaceContext(
  spaceRoot: string,
  context: EditorContext,
  openDocumentIsPrivate: boolean,
  beside: EditorContext | undefined,
  selected: (SelectedFile & { folder: boolean }) | undefined,
  contextSources: ContextSourceRegistry | undefined,
  linkTo: LinkTo,
  libraries: readonly LibraryRow[],
  mode: ChatMode,
  skills: readonly AssistantSkill[],
  scopedRules: readonly ScopeRules[],
  outside: (address: string) => boolean,
  tabs: readonly OpenTab[],
  previewFolder: FolderPreview,
  focusPdf: (address: string) => string | undefined,
): Promise<ChatInstructions> {
  const sections: string[] = [];
  const paneMode = (view: EditorContext): ChatMode =>
    mode === "editing" && view.view !== "none" && outside(addressOf(spaceRoot, view)) ? "suggesting" : mode;

  if (context.view === "document") {
    const address = addressOf(spaceRoot, context);
    sections.push(
      `The currently open document is \`${address}\`.${itsLink(linkTo, address)}${libraryNote(libraries, address)}`,
    );
    // Through the same gate that withholds the document tools: a private
    // document's text must not reach the model, and a selection is its text.
    if (context.selection && !openDocumentIsPrivate) {
      const content = await readAddressed(spaceRoot, address).catch(() => undefined);
      const selection = content && describeSelection(content, address, context.selection);
      if (selection) sections.push(selection);
    }
  } else if (context.view === "folder") {
    const address = addressOf(spaceRoot, context);
    const description = await describeShownFolder(spaceRoot, context.dirPath, address, "focused", previewFolder);
    sections.push(
      `The user is viewing the folder \`${address || "."}\` in the gallery.${itsLink(linkTo, address, true)} ${description}` +
        libraryNote(libraries, address),
    );
  } else if (
    context.view === "image" ||
    context.view === "video" ||
    context.view === "audio" ||
    context.view === "lut" ||
    context.view === "pdf"
  ) {
    const address = addressOf(spaceRoot, context);
    const surface = {
      image: `the image \`${address}\` open in a read-only preview`,
      video: `the video \`${address}\` open in a player`,
      audio: `the audio file \`${address}\` open in a player, which you can't read`,
      lut: `the LUT \`${address}\` open in a read-only preview, which you can't read`,
      pdf: `the PDF \`${address}\` open in a read-only viewer`,
    }[context.view];
    sections.push(
      `The user has ${surface}.${itsLink(linkTo, address)}` +
        (context.view === "image" ? ` ${howToSee(context)}` : "") +
        (context.view === "pdf" ? ` ${focusPdf(address) ?? "Its text is unavailable."}` : "") +
        libraryNote(libraries, address),
    );
  } else if (isPaneBackedView(context)) {
    const address = addressOf(spaceRoot, context);
    const surface = {
      flow: `the Flow \`${address}\` open as its node graph`,
      table: `the Table \`${address}\` open as rows and columns`,
      canvas: `the canvas \`${address}\` open in its editor`,
    }[context.view];
    const read =
      context.view === "canvas"
        ? await howToSeeCanvas(context.filePath, address)
        : openDocumentIsPrivate
          ? "It's marked `visibility: private`, so its content must never reach you, and read_space_file refuses it."
          : "Read its file with read_space_file when answering needs what it contains.";
    const change =
      refusesChat(context, mode) || openDocumentIsPrivate
        ? "It can't be changed from chat while it's open: describe any change for the user to make in the " +
          "pane instead."
        : openPaneEdit(context.view, paneMode(context));
    // A private Flow's node is its content, which must not reach the model.
    let node: string | undefined;
    if (context.view === "flow" && context.node !== undefined && !openDocumentIsPrivate) {
      const content = await readSpaceFile(spaceRoot, address).catch(() => undefined);
      if (content) node = describeSelectedNode(content, context.node);
    }
    const runs = context.view === "flow" && !openDocumentIsPrivate ? flowRunsNote(address, node && context.node) : "";
    sections.push(
      `The user currently has ${surface}.${itsLink(linkTo, address)} ${read} ${change}${runs}${libraryNote(libraries, address)}`,
    );
    if (node) sections.push(node);
  } else if (context.view === "class") {
    const address = addressOf(spaceRoot, context);
    const read = (await isPrivateFile(context.filePath))
      ? "It's marked `visibility: private`, so its content must never reach you, and read_space_file refuses it."
      : "Its file holds which notes it takes and how it shows them: read it with read_space_file when answering " +
        "needs that.";
    sections.push(
      `The user currently has the Class \`${address}\` open as its notes.${itsLink(linkTo, address)} ${read}${libraryNote(libraries, address)}`,
    );
  } else if (context.view === "applet") {
    const address = addressOf(spaceRoot, context);
    sections.push(`The user has the applet \`${address}\` running in its sandboxed pane.${itsLink(linkTo, address)}`);
  } else {
    sections.push("The user has no file open in the editor.");
  }

  if (selected) sections.push(await describeSelectedFile(selected, linkTo));

  const besideDescription =
    beside && (await describeBeside(spaceRoot, beside, linkTo, paneMode(beside), previewFolder));
  if (besideDescription) sections.push(besideDescription);

  const openTabs = await describeOpenTabs(tabs, linkTo);
  if (openTabs) sections.push(openTabs);

  const shared: string[] = [];
  const rules = await readSpaceRulesFile(spaceRoot);
  if (rules) shared.push(`## This space's operating rules (AGENTS.md)\n\n${rules}`);
  for (const scoped of scopedRules) {
    shared.push(
      `## Operating rules for \`${scoped.folder}\` (${scoped.path})\n\n` +
        `The folder \`${scoped.folder}\` gives rules of its own.${itsLink(linkTo, scoped.folder, true)} ` +
        `They apply inside it, and win over the rules above where the two differ.\n\n${scoped.content}`,
    );
  }

  const place = await placeSections(spaceRoot, context, {
    contextSources,
    linkTo,
    libraries,
    changes: mode !== "viewing",
    skills,
  });
  shared.push(...place.sections);
  if (shared.length) sections.unshift("## Current editor");
  if (place.typed) sections.push(place.typed);
  return { shared: shared.join("\n\n"), current: sections.join("\n\n") };
}

// Project logs can grow with every entry. Keep both ends since projects
// can put new entries first or last. A preview cannot authorize an edit.
function projectContext({ path, content }: NearestReadme, linkTo: LinkTo): string {
  const heading = `## Project context (${path})\n\n`;
  if (content.length <= CONTEXT_SECTION_LIMIT) return heading + content;
  const intro = content.slice(0, characterBoundary(content, 2_000));
  const tail = content.slice(characterBoundary(content, content.length - 1_000));
  return (
    "## Project context\n\n" +
    `Preview of \`${path}\`.${itsLink(linkTo, path)}${sectionIndex(path, content)} ` +
    "Use read_space_file for missing details. Pass section for a heading or just path for the whole file.\n\n" +
    `${intro}\n\n[Middle omitted]\n\n${tail}`
  );
}

/** What the place the user is in adds to a turn's prompt, however the turn's
 * changes go: the nearest project README, the types its properties take, the
 * space's libraries, the skills, and what each module adds. A library's file
 * places the turn at the space's root. */
async function placeSections(
  spaceRoot: string,
  view: EditorContext,
  {
    contextSources,
    linkTo,
    libraries,
    changes,
    skills,
  }: {
    contextSources: ContextSourceRegistry | undefined;
    linkTo: LinkTo;
    libraries: readonly LibraryRow[];
    changes: boolean;
    skills: readonly AssistantSkill[];
  },
): Promise<{ sections: string[]; typed: string | undefined }> {
  const sections: string[] = [];
  const address = view.view === "none" ? "" : addressOf(spaceRoot, view);
  const startDir =
    view.view === "none" || isLibraryPath(address)
      ? spaceRoot
      : view.view === "folder"
        ? view.dirPath
        : path.dirname(view.filePath);
  const readme = await findNearestReadme(spaceRoot, startDir);
  if (readme) sections.push(projectContext(readme, linkTo));

  const libraryList = describeLibraries(libraries, linkTo, changes);
  if (libraryList) sections.push(libraryList);

  if (skills.length > 0) sections.push(`## Skills\n\n${skillsSection(skills, CONTEXT_SECTION_LIMIT)}`);

  for (const section of (await contextSources?.sections(spaceRoot, startDir)) ?? []) {
    sections.push(`## ${section.title}\n\n${section.body}`);
  }
  return { sections, typed: propertyTypesSection(spaceRoot, address) };
}

// Without this the model reads the Flow's file and guesses at why it failed. A
// library's Flow never runs, and with the log off no run is kept. The caller
// leaves out a private Flow.
function flowRunsNote(address: string, node?: string): string {
  if (isLibraryPath(address) || !keepsGenerationLog(loadGlobalConfig())) return "";
  return (
    ` Its runs from the last 7 days are in the generation log, with each model call's prompt, values ` +
    `and reply and each failed node's error. When asked why it failed or gave what it gave, read them ` +
    `first with read_generations, passing flow \`${address}\`` +
    `${node ? ` and node \`${node}\` for the selected node's calls` : ""}.`
  );
}

// The types the open place's contexts give frontmatter keys, so a note the
// model writes there reads as typed. None when nothing types a key.
function propertyTypesSection(spaceRoot: string, address: string): string | undefined {
  let place: PlaceTypes;
  try {
    place = placeTypes(spaceRoot, address);
  } catch {
    return undefined;
  }
  const lines = describePropertyTypes(place.types, place.typedIn);
  if (lines.length === 0) return undefined;
  return (
    `## Property types\n\nThe contexts around \`${address || "."}\` type these frontmatter keys. When you set ` +
    `one in a note here, write its value in that format:\n\n${lines.join("\n")}`
  );
}

// What the model is told about tools that aren't pragma's own: which
// server each came from, that they act outside the space with that server's
// access (so nothing about them is propose-then-confirm), and which
// configured servers are missing this turn. Empty when nothing is
// configured, so the base prompt is byte-identical to the no-MCP case.
function describeExternalTools(
  described: Array<{ name: string; server: string }>,
  failures: Array<{ server: string; message: string }>,
  readOnly: boolean,
): string {
  if (described.length === 0 && failures.length === 0) return "";
  const lines = [
    "",
    "",
    "## External tools (MCP)",
    "",
    "The user's MCP tools run immediately outside the space with the server's access, without confirmation. " +
      "Say what you'll do before calling one. Never send space file contents unless the user explicitly asks for that." +
      (readOnly ? " Viewing offers only tools that claim to be read-only." : ""),
  ];
  // The schemas carry the descriptions. Keep server ownership explicit
  // even when server IDs and tool names both contain underscores.
  const byServer = new Map<string, string[]>();
  for (const { name, server } of described) {
    const entries = byServer.get(server) ?? [];
    entries.push(`\`${name}\``);
    byServer.set(server, entries);
  }
  for (const [server, entries] of byServer) lines.push(`Server \`${server}\` offers ${entries.join(", ")}.`);
  for (const failure of failures) {
    lines.push(
      "",
      `Server \`${failure.server}\` couldn't be reached this turn (${failure.message}); its tools are unavailable.`,
    );
  }
  return lines.join("\n");
}

/** The assistant's external tool sources for one turn: every MCP server
 * switched on for the assistant, plus an injectable connector so the loop's
 * handling of them is testable without a server. */
export interface ExternalTools {
  servers: ResolvedMcpServer[];
  connect?: McpConnector;
}

/** What a turn may look at on screen: a picture there by the path it's named
 * by, refused by throwing, and a gallery's thumbnails when one is shown. */
export interface ScreenLooks {
  gallery: boolean;
  image(path: string): Promise<{ path: string; mediaType: string; data: Uint8Array }>;
  thumbnails?(from: number): Promise<LookItem[]> | LookItem[];
}

/** What a turn's model calls came to: its steps, the tokens they took in
 * and wrote, and why the last one stopped. */
export interface TurnCounts {
  steps: number;
  usage?: TokenUsage;
  finish?: string;
}

/** A turn defaults to suggesting changes in the space's own thread. */
export interface ChatTurn {
  sandbox?: AssistantTurn;
  activity?: Pick<ChatActivity, "listed" | "read" | "staged">;
  effort?: EffortLevel;
  mode?: ChatMode;
  scope?: string;
  allowed?: readonly string[];
  beside?: EditorContext;
  selected?: SelectedFile;
  /** The tabs open behind the ones on screen. */
  tabs?: readonly OpenTab[];
  chatImages?: ChatImages;
  addedPictures?: readonly string[];
  attached?: readonly ChatAttachment[];
  /** First appended note in each history message, by message index and character offset. */
  noteStarts?: ReadonlyMap<number, number>;
  attachmentNames?: readonly string[];
  fileText?: (name: string) => string | undefined;
  /** The thread's web pages; without them the assistant reads none. */
  pages?: ChatPages;
  /** Told what the turn's calls came to, once its model has answered. */
  counted?: (counts: TurnCounts) => void;
  /** Ends a turn outside the sandbox, whose own turns bring their signal. */
  signal?: AbortSignal;
}

/** Read/write scoped to the open document, plus read-only navigation across
 * the rest of the space — never a direct write outside the open file (see
 * architecture.md). With no open document (a gallery, say) the
 * current-document tools are left out rather than present but meaningless.
 * Reads share tree.ts/spaceFiles.ts with the MCP surface, never a copy. */
export async function runChat(
  spaceRoot: string,
  context: EditorContext,
  history: ChatMessage[],
  message: string,
  modelRef: string | undefined,
  turn: ChatTurn & {
    contextSources?: ContextSourceRegistry;
    thumbnails?: ThumbnailStore;
    canvasPictures?: CanvasPictureStore;
  } = {},
): Promise<ChatResponse> {
  if (!modelRef) throw noTextModelError();
  // Opened up front, before any space reads, so a missing or unusable key
  // fails fast with the provider named rather than after the context has been
  // built.
  const model = await openModel(resolveModel(modelRef));
  if (turn.effort !== undefined && !model.effortLevels.includes(turn.effort)) {
    throw new EffortLevelError(model.wireModel, turn.effort);
  }
  const servers = resolveMcpServers(loadGlobalConfig()).filter((server) => server.assistant);
  // A refused key or lapsed sign-in is named here, where the provider is known.
  const response = await runChatOn(model.languageModel, spaceRoot, context, history, message, {
    ...turn,
    external: { servers },
    imagesInToolResults: model.imagesInToolResults,
    reasons: model.effortLevels.length > 0,
    maxTokensFloor: model.connection.maxTokens,
  }).catch((error: unknown) => {
    throw credentialRefusal(error, model.providerId, modelRef) ?? error;
  });
  if (!response.changes) return response;
  return { ...response, changes: response.changes.map((change) => madeOn(change, modelRef)) };
}

// An edit names the model that made it, which its save hands to History.
function madeOn(change: TurnChange, modelRef: string): TurnChange {
  return change.kind === "edit" ? { ...change, model: modelRef } : change;
}

// "length" ends a call that wrote up to its cap and one whose conversation
// filled the model's context window alike: writing less than the cap tells
// them apart. A vendor's SDK may hold the cap below the one asked for, to its
// model's own, so a raw reason that names the output cap counts as the cap.
const OUTPUT_CAP_REASON = /^max_(output_)?tokens$/i;

function cutShort(
  step: { usage: { outputTokens: number | undefined }; rawFinishReason: string | undefined },
  outputTokens: number,
  thinking: boolean,
): ChatUnanswered {
  const written = step.usage.outputTokens;
  const toCap = written === undefined || written >= outputTokens || OUTPUT_CAP_REASON.test(step.rawFinishReason ?? "");
  return toCap ? { reason: "outputLimit", outputTokens, thinking } : { reason: "contextLimit" };
}

/** The loop itself, on an already-resolved model — split from the entry
 * point above so the tool surface and the propose-then-confirm recording can
 * be exercised against `ai/test`'s mock model without a provider config. */
export async function runChatOn(
  languageModel: ProviderLanguageModel,
  spaceRoot: string,
  shown: EditorContext,
  history: ChatMessage[],
  message: string,
  {
    external = { servers: [] },
    sandbox,
    activity,
    effort,
    mode = "suggesting",
    scope = "",
    allowed: allowances = [],
    beside: shownBeside,
    selected,
    tabs = [],
    chatImages,
    addedPictures = [],
    attached = [],
    noteStarts,
    attachmentNames = [],
    fileText = () => undefined,
    pages,
    counted,
    signal,
    contextSources,
    thumbnails,
    canvasPictures = createDiskCanvasPictureStore(),
    imagesInToolResults = false,
    reasons = false,
    maxTokensFloor = 0,
  }: ChatTurn & {
    external?: ExternalTools;
    contextSources?: ContextSourceRegistry;
    // Where the galleries' thumbnails are kept; without it no gallery look.
    thumbnails?: ThumbnailStore;
    canvasPictures?: CanvasPictureStore;
    imagesInToolResults?: boolean;
    // Whether the model takes an effort level, which is to say it thinks.
    reasons?: boolean;
    // The provider's own floor on a call's budget, its config `maxTokens`.
    maxTokensFloor?: number;
  } = {},
): Promise<ChatResponse> {
  let imagesForNextStep: Array<{ caption: string; mediaType: string; data: Uint8Array; low?: boolean }> = [];
  const outputTokens = Math.max(reasons ? REASONING_OUTPUT_TOKENS : OUTPUT_TOKENS, maxTokensFloor);

  const spec = await loadProtocolSpec();
  const specTools: ToolSet = {};
  if (spec) {
    specTools.read_pragma_spec = tool({
      description: specToolDescription(spec),
      inputSchema: z.object({ section: specSectionInput }),
      execute: async ({ section }) => spec.read(section) ?? noSuchSection(spec, section),
    });
  }
  const systemSpec = spec
    ? "Before proposing or describing changes to Flows, Tables, Classes, canvases or Applets, read the format " +
      `with read_pragma_spec. For a Flow, also read the section for each node type it uses. ${RECORDED_GUIDE}`
    : "";

  // Both looks, for a turn in the sandbox and one outside it. A provider
  // whose tool results carry text only gets the pictures in a message after.
  const lookTools = (looks: ScreenLooks): ToolSet => {
    const follows = (caption: string) => ({ type: "text" as const, value: `${caption} follows, in the next message.` });
    const tools: ToolSet = {
      look_at_image: tool({
        description: lookAtImageDescription(looks.gallery),
        inputSchema: lookInputs.look_at_image,
        execute: async (input) => {
          const shown = await looks.image(input.path);
          if (!imagesInToolResults) {
            imagesForNextStep.push({ caption: `The ${pictureName(shown.path)} you asked to look at:`, ...shown });
          }
          return shown;
        },
        toModelOutput: ({ output }) =>
          imagesInToolResults
            ? {
                type: "content",
                value: [
                  { type: "text", text: `The ${pictureName(output.path)}:` },
                  { type: "file", data: { type: "data", data: output.data }, mediaType: output.mediaType },
                ],
              }
            : follows(`The ${pictureName(output.path)}`),
      }),
    };
    const { thumbnails } = looks;
    if (!thumbnails) return tools;
    tools.look_at_gallery = tool({
      description: LOOK_AT_GALLERY_DESCRIPTION,
      inputSchema: lookInputs.look_at_gallery,
      execute: async ({ from = 1 }) => {
        const items = await thumbnails(from);
        if (!imagesInToolResults) {
          for (const { text, image } of items) {
            if (image) imagesForNextStep.push({ caption: text, ...image, low: true });
          }
        }
        return items;
      },
      toModelOutput: ({ output }) => {
        if (!imagesInToolResults) {
          const shown = output.filter((item) => item.image).length;
          const follow = shown > 0 ? [`The ${shown} thumbnails follow, in the next message.`] : [];
          return { type: "text", value: [...output.map((item) => item.text), ...follow].join("\n") };
        }
        return {
          type: "content",
          value: output.flatMap((item) => [
            { type: "text" as const, text: item.text },
            ...(item.image
              ? [
                  {
                    type: "file" as const,
                    data: { type: "data" as const, data: item.image.data },
                    mediaType: item.image.mediaType,
                    providerOptions: LOW_DETAIL,
                  },
                ]
              : []),
          ]),
        };
      },
    });
    return tools;
  };

  // Viewing hands the model no tool that changes a file.
  const changes = mode !== "viewing";
  const trusted = spaceTrust(loadGlobalConfig(), spaceRoot) === true;
  const skills = await assistantSkills(spaceRoot, trusted);
  const linkTo = linksFrom(spaceRoot);
  // The same readers prepare named skills and attachments. Count only
  // the calls the model makes once it has that context.
  let readerActivity: ChatTurn["activity"];
  const openFolders = createFolderPreviews(linkTo, () => readerActivity?.listed());
  let readPdf: ReturnType<typeof currentPdfReader> | undefined;
  function focusPdf(address: string) {
    if (shown.view !== "pdf" || !pdfMediaTypeForPath(address)) return;
    readPdf = currentPdfReader(spaceRoot, address, shown.filePath);
    return "Call read_current_pdf only when the answer needs its text. No attachment is needed.";
  }

  function pdfTools(consult?: (read: () => Promise<Reading>) => Promise<string>): ToolSet {
    const reader = readPdf;
    if (!reader) return {};
    return {
      read_current_pdf: tool({
        description:
          "Read the focused PDF. Use page (1-based) for one page or query for an exact, case-sensitive match. " +
          "For a whole-document summary use summary=true for longer passages. " +
          "Offsets start at zero in the PDF or page. Continue at next, keeping page or summary and omitting query.",
        inputSchema: z.strictObject({
          page: z.number().int().positive().optional(),
          summary: z.boolean().optional(),
          ...passageInputs,
        }),
        execute: async (input, { abortSignal }) => {
          let passage: ReturnType<typeof pdfPassage> | undefined;
          const read = async () => {
            passage = pdfPassage(await reader(abortSignal, input.page), input);
            readerActivity?.read();
            return passage;
          };
          if (!consult) return read();
          // The sandbox can return a refusal instead of the requested text.
          const text = await consult(read);
          return passage?.text === text ? passage : text;
        },
      }),
    };
  }
  // What an edit is based on: each file the model read whole this turn, as
  // it read it, by address, with the revision read before the text, so a
  // change landing after the read is refused at the write.
  const wholeReads = new Map<string, { content: string; revision: string }>();

  const skillReads = createSkillReads(spaceRoot, skills, {
    onRead: () => readerActivity?.read(),
    onWhole: (address, file) => wholeReads.set(addressKey(address), file),
  });
  const namedReads = await skillReads.named(message);
  const namedTexts = namedReads.map((read) => read.text);
  const namedBlock = namedTexts.length ? namedSkillsSection(namedTexts) : "";
  const systemNamed = sandbox ? namedBlock.trim() : namedBlock;
  // Trimming the managed instructions can remove the end of the last
  // skill. Only refer to answers that reached the model verbatim.
  const documentReads = createDocumentReads(
    shown.view === "document" ? addressOf(spaceRoot, shown) : undefined,
    systemNamed === namedBlock ? namedTexts : namedTexts.slice(0, -1),
    skillReads.resolve,
  );

  // A bare filename can also mean a live document or this turn's upload.
  // Leave those choices to the model with the original attachment reader.
  function earlierAttachments() {
    if (!attachmentNames.length) return [];
    const present = new Set<string>();
    for (const view of [shown, shownBeside, selected, ...tabs]) {
      if (view && "filePath" in view) present.add(path.basename(view.filePath));
    }
    for (const each of attached) {
      if ("file" in each) present.add(each.file);
      else {
        present.add(path.posix.basename(each.path));
        if (each.text) present.add(each.text);
      }
    }
    return namedAttachmentTexts(message, attachmentNames, fileText, present);
  }
  const previous = compactHistory(history, noteStarts, pages?.inHistory, message, earlierAttachments());
  const web = pages && readWebpageTool({ ...pages, inHistory: previous.fullPages });

  // An image made in this thread is the thread's, not the space's, so it is
  // seen by the name the thread keeps it under rather than by a path.
  const lookedAtChatImages: string[] = [];
  const chatImageNames = chatImages?.names ?? [];
  const threadTools: ToolSet = {};
  if (chatImages && chatImageNames.length > 0) {
    const kept = chatImages;
    threadTools.look_at_chat_image = tool({
      description: "View a whole thread image only when its contents matter. Look again on later turns if needed.",
      inputSchema: z.object({
        name: z.enum(chatImageNames as [string, ...string[]]).describe("Exact thread image name"),
      }),
      execute: async ({ name }) => {
        const keptImage = await kept.read(name);
        if (!keptImage) throw new Error(`This thread keeps no image named "${name}".`);
        const image = await pictureForModel(keptImage);
        if (!lookedAtChatImages.includes(name)) lookedAtChatImages.push(name);
        if (!imagesInToolResults) {
          imagesForNextStep.push({ caption: `The image "${name}" you asked to look at:`, ...image });
        }
        return { name, ...image };
      },
      toModelOutput: ({ output }) =>
        imagesInToolResults
          ? {
              type: "content",
              value: [
                { type: "text", text: `The image "${output.name}":` },
                { type: "file", data: { type: "data", data: output.data }, mediaType: output.mediaType },
              ],
            }
          : { type: "text", value: `The image "${output.name}" follows, in the next message.` },
    });
  }

  const wholeAttachments = new Set(previous.attachments.filter((block) => !block.section).map((block) => block.name));
  if (attachmentNames.some((name) => !wholeAttachments.has(name))) {
    threadTools.read_chat_attachment = tool({
      description:
        "Read a thread attachment by name and optional heading or anchor. Query is literal and case-sensitive. " +
        "Character offsets start at zero in the file or section. Continue at next without query.",
      inputSchema: z.object({
        name: z.string(),
        section: z.string().optional(),
        ...passageInputs,
      }),
      execute: async ({ name, ...passage }) => {
        const text = attachmentNames.includes(name) ? fileText(name) : undefined;
        if (text === undefined) throw new Error("No readable attachment by that name in this thread.");
        readerActivity?.read();
        return attachmentPassage(name, text, passage);
      },
      toModelOutput: ({ input, output }) => {
        const source =
          output.text.length >= minRepeatChars("read_chat_attachment") &&
          suppliedAttachmentSource(previous.attachments, input, output);
        return {
          type: "json",
          value: source ? { ...output, text: `Same text as the ${source} in the user's message.` } : output,
        };
      },
    });
  }

  if (previous.webResults.size) {
    threadTools.read_web_result = tool({
      description:
        "Read a previewed web result by number as shown earlier. No download. Query is literal and case-sensitive. " +
        "Continue at next without query.",
      inputSchema: z.object({ result: z.number().int().positive(), ...passageInputs }),
      execute: async ({ result, ...passage }) => {
        const text = previous.webResults.get(result);
        if (text === undefined) throw new Error("Use the number on a web result preview in this thread.");
        const found = textPassage(text, passage);
        readerActivity?.read();
        return { result, ...found };
      },
    });
  }

  if (previous.replies.size) {
    threadTools.read_chat_reply = tool({
      description:
        "Read a previewed reply by number or search the full replies with an exact, case-sensitive query. " +
        "Check omitted details before quoting. To continue, pass reply and set offset to next without query.",
      inputSchema: z.object({
        reply: z.number().int().positive().optional(),
        ...passageInputs,
      }),
      execute: async (input) => {
        const result = replyPassage(previous.replies, input);
        readerActivity?.read();
        return result;
      },
    });
  }

  const attachedReads = {
    spaceRoot,
    linkTo,
    chatImages,
    fileText,
    onChatImage(name: string) {
      if (!lookedAtChatImages.includes(name)) lookedAtChatImages.push(name);
    },
  };

  const readerFor = (libraries: readonly LibraryRow[]) =>
    assistantReader(spaceRoot, {
      libraries,
      linkTo,
      onList: () => readerActivity?.listed(),
      onRead: () => readerActivity?.read(),
    });
  const runReaderTool = async (tools: readonly SpaceTool[], name: string, input: Record<string, unknown>) =>
    (await tools.find((each) => each.name === name)?.run(input)) ?? "";
  if (sandbox) return managedTurn(sandbox);

  // Editing words the same tools as changes already made, since the client
  // applies them as the reply arrives.
  const editing = mode === "editing";
  const context = skillShown(spaceRoot, shown, skills);
  const beside = shownBeside && skillShown(spaceRoot, shownBeside, skills);
  const libraries = libraryRows(spaceRoot).libraries;
  const mayChange = (address: string) => {
    const access = assistantAccessOf(libraries, address);
    return access === "space" || access === "read-write";
  };
  // A thread changes what its scope's folder holds, a scope inside it
  // included, and what the folders the user let it change hold. A
  // library's Assistant setting caps every thread, an allowance there included.
  const libraryThread = isLibraryPath(scope);
  if (libraryThread && assistantAccessOf(libraries, scope) === "none") {
    throw new Error("The assistant can't see this library: its Assistant setting, in its Properties, is None.");
  }
  const allowed = allowances.filter(mayChange);
  const inScope = (address: string) =>
    [scope, ...allowed].some((folder) => isWithinAddress(addressKey(folder), addressKey(address)));
  // A change past those folders is staged anyway, in the space or a library
  // it may change, marked with the scope it falls in: it waits for the
  // user, who alone may allow it.
  const outsideOf = (address: string): string | undefined =>
    mayChange(address) && !inScope(address) ? rootedScopeOf(rootScopesOnDisk(spaceRoot, address), address) : undefined;
  // What the panes on screen hold: a Flow, Table or canvas takes a change
  // there, but in Viewing.
  const onScreen = [context, ...(beside ? [beside] : [])].filter(isPaneBackedView);
  const heldByPanes = onScreen.filter((view) => refusesChat(view, mode)).map((view) => view.filePath);
  const inPanes = onScreen.filter((view) => !refusesChat(view, mode)).map((view) => view.filePath);
  const staged = createStagedChanges((count) => activity?.staged(count));
  // Whether the change staged for `target` is written as the reply arrives,
  // by the rule the change card applies, over the turn as it stands.
  const waitsFor = (target: string) => {
    const turn = staged.ordered();
    const at = turn.findIndex((change) => addressKey(changeAddress(change)) === addressKey(target));
    return waitReasons(turn, mode === "editing" ? "editing" : "suggesting")[at];
  };
  const writesNow = (target: string): boolean => editing && waitsFor(target) === undefined;
  // The rules of the scopes around the thread's folders, which the prompt
  // carries, and so every folder whose rules the model has been told.
  const scopedRules = await toldRules(spaceRoot, [scope, ...allowed]);
  // Why the change staged for `target` waits. One outside the thread's
  // folders names the scope the user may allow, with the rules around it
  // the model hasn't been told yet.
  async function waitsWhy(target: string): Promise<string> {
    const why = waitsFor(target);
    const outside = staged.at(target)?.outside;
    if (why !== "outside" || outside === undefined) {
      // Suggesting's tools already say that every change waits.
      if (!editing) return "";
      if (why === "instructions" || why === "skill") return ` ${RULES_WAIT}`;
      return why === "needs" ? " It waits for the user, as a change it needs does." : "";
    }
    return (
      ` It's outside what this thread may change, in ${outside === "" ? "the space's own scope" : `the scope \`${outside}\``}, ` +
      `so it waits for the user${editing ? ", in Editing too" : ""}: they may accept it, and may let this thread ` +
      `change ${outside === "" ? "the whole space" : `\`${outside}\``} from now on. Say so in your reply.` +
      (await scopedRules.more(outside))
    );
  }
  // What a proposal's paths find before the space's: the turn's other
  // proposals, a file by the text it's proposed with.
  const proposedEntries: ProposedEntries = {
    at(address) {
      const change = staged.at(address);
      if (change?.kind === "create") return change.type === "directory" ? "folder" : { text: change.content ?? "" };
      return change && { text: change.newContent };
    },
  };
  // A change can leave a Flow or Applet staged before it with problems, or
  // with what it copied from the change stale: each other one is checked and
  // filled in again, and one that no longer passes is withdrawn, the model
  // told why, until none is.
  async function recheckStaged(after: string): Promise<string> {
    const notes: string[] = [];
    for (let withdrew = true; withdrew; ) {
      withdrew = false;
      for (const { needs: _needs, ...change } of staged.ordered()) {
        const address = changeAddress(change);
        const text = change.kind === "create" ? change.content : change.newContent;
        if (addressKey(address) === addressKey(after) || text === undefined) continue;
        if (!isFlowFile(address) && !isAppletFile(address)) continue;
        const before = change.kind === "edit" ? change.before : undefined;
        const checked = await checkProposal(spaceRoot, address, text, before, proposedEntries);
        if (checked.problems.length > 0) {
          staged.withdraw(address);
          withdrew = true;
          notes.push(
            [
              `Your proposal for \`${address}\` was withdrawn: this leaves it with problems. Fix them, then propose it again.`,
              ...checked.problems.map((problem) => `- ${problem}`),
            ].join("\n"),
          );
          continue;
        }
        const filled =
          change.kind === "create"
            ? { ...change, content: checked.content }
            : { ...change, newContent: checked.content };
        staged.stage(filled, checked.needs);
      }
    }
    return notes.map((note) => `\n\n${note}`).join("");
  }
  let proposedImage: ChatResponse["proposedImage"];
  // Checked up front (not just inside read_current_document's own run
  // callback) because it also decides whether edit_current_document and the
  // system prompt's framing below are even offered — see docs/architecture.md's
  // Privacy section: a private open document must never reach this remote
  // model, not just refuse a read once asked.
  const openDocumentIsPrivate =
    context.view === "document" || isPaneBackedView(context) ? await isPrivateFile(context.filePath) : false;

  const documentTools: ToolSet = {};
  const closedLibraryFile = (path: string) =>
    isLibraryPath(path) && isClosedLibraryPath(spaceRoot, path)
      ? `There's no file at ${path} in the space.`
      : undefined;
  const openAddress = context.view === "none" ? undefined : addressOf(spaceRoot, context);
  // Whether the open document's own tools may change it: a library the
  // assistant may only read keeps them to reading.
  // Any thread may propose a change to a skill, which waits all the same.
  const openOutsideScope =
    changes && openAddress !== undefined && outsideOf(openAddress) !== undefined && !isSpaceSkillAddress(openAddress);
  const changesOpen = changes && openAddress !== undefined && mayChange(openAddress) && !openOutsideScope;
  if (context.view === "document" && !openDocumentIsPrivate) {
    const filePath = context.filePath;
    const relativePath = addressOf(spaceRoot, context);
    documentTools.read_current_document = tool({
      description: "Read lines (1-based inclusive). Omit both bounds for the whole document.",
      inputSchema: z.object(lineInputs),
      // Goes through the shared space reader — the same doorway
      // search_space_files/read_space_file and actions use — rather than a raw
      // fs read, so this stays safe even if the tool-omission gate above this
      // block ever changes; see docs/architecture.md's Privacy section.
      execute: async ({ startLine, endLine }) => {
        const closed = closedLibraryFile(relativePath);
        if (closed) return closed;
        if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
          return "endLine must be at least startLine.";
        }
        const revision = await readRevision(filePath);
        const content = await readAddressed(spaceRoot, relativePath);
        if (startLine === undefined && endLine === undefined) {
          wholeReads.set(addressKey(relativePath), { content, revision });
          activity?.read();
          return content;
        }
        // Named rather than returned empty: a range past the end of a file
        // the user has since shortened would otherwise read as an empty
        // document, which the model would happily "restore".
        const range = sliceLines(content, startLine, endLine);
        if (range === undefined) return "That line range is past the end of the document.";
        activity?.read();
        return range;
      },
    });
    if (changesOpen) {
      const editsOpen = editing && !isAssistantRulesFile(relativePath);
      documentTools.edit_current_document = tool({
        description:
          (editsOpen
            ? "Replace immediately with undo. "
            : "Propose replacement. Reads return the original pending review. ") +
          "First call read_current_document without bounds this turn. Omitted text is lost. " +
          "Supply the entire file once. Repeats overwrite prior edits. Use propose_edits for passages. Fix validation errors and retry.",
        inputSchema: z.object({
          newContent: z.string(),
        }),
        // Recorded, never written here: the client draws it over the open
        // document, where a change reaches the buffer once the user accepts
        // it, or at once in Editing. The base is the model's own last full read
        // rather than a fresh one, so what the user typed meanwhile doesn't
        // read as the model deleting it.
        execute: async (input) => {
          const read = wholeReads.get(addressKey(relativePath));
          if (!read) {
            return (
              `Nothing was ${editing ? "changed" : "proposed"}: read the whole document first, with ` +
              "read_current_document and no line numbers, so your edit is based on all of it."
            );
          }
          const before = read.content;
          const checked = await checkProposal(spaceRoot, relativePath, input.newContent, before, proposedEntries);
          if (checked.problems.length > 0) return unproposed(relativePath, checked.problems, mode);
          const edit = { path: relativePath, before, newContent: checked.content, revision: read.revision };
          const replaced = staged.stage({ kind: "edit", ...edit }, checked.needs);
          return (
            (writesNow(relativePath)
              ? "Changes applied to the document; the user can undo them."
              : `Changes shown to the user for review; nothing is applied until they accept.${await waitsWhy(relativePath)}`) +
            (replaced ? " They take the place of your earlier edit to it." : "") +
            filledIn(input.newContent, checked.content) +
            (await recheckStaged(relativePath))
          );
        },
      });
    }
  }

  // A file the pane points at that has gone since is neither named nor seen.
  const selectedOnDisk =
    selected &&
    (await contentFiles.stat(selected.filePath).then(
      (entry) => ({ ...selected, folder: entry.isDirectory() }),
      () => undefined,
    ));

  // The tools for on-screen images may show only what the user has in
  // view. A canvas counts as its flattened image.
  const looks = createLooks(spaceRoot, {
    closed: (address) => assistantAccessOf(libraries, address) === "none",
    thumbnails,
    canvasPictures,
  });
  const onScreenImages: ShownPicture[] = [context, ...(beside ? [beside] : [])].flatMap((view) => {
    if (view.view !== "image" && view.view !== "canvas") return [];
    const address = addressOf(spaceRoot, view);
    return isLookable(address) ? [{ filePath: view.filePath, path: address }] : [];
  });
  if (selectedOnDisk && !selectedOnDisk.folder && isLookable(selectedOnDisk.path)) {
    onScreenImages.push({ filePath: selectedOnDisk.filePath, path: selectedOnDisk.path });
  }
  // A gallery of the space shows its folder's images: each counts as on
  // screen for look_at_image. look_at_gallery shows the thumbnails of one,
  // the focused group's first.
  const galleries = [context, ...(beside ? [beside] : [])].flatMap((view) => {
    if (view.view !== "folder" || isLibraryPath(addressOf(spaceRoot, view))) return [];
    return [resolveRootedPath(spaceRoot, addressOf(spaceRoot, view), "read")];
  });
  const inGallery = (filePath: string): ShownPicture | undefined => {
    const gallery = galleries.find((each) => path.dirname(filePath) === each.filePath);
    const address = gallery && formatWithinRoot(gallery, filePath);
    return address !== undefined && isLookable(address) ? { filePath, path: address } : undefined;
  };
  const seesThumbnails = galleries.length > 0 && thumbnails !== undefined;
  const imageTools: ToolSet = {};
  if (onScreenImages.length > 0 || galleries.length > 0) {
    Object.assign(
      imageTools,
      lookTools({
        gallery: galleries.length > 0,
        async image(named) {
          const { filePath } = resolveRootedPath(spaceRoot, named, "read");
          const shown = onScreenImages.find((view) => view.filePath === filePath) ?? inGallery(filePath);
          if (!shown) throw new Error(`\`${named}\` isn't an image or canvas the user has on screen.`);
          return { path: shown.path, ...(await looks.image(shown.path)) };
        },
        // Never the files, and numbered as the folder's listing above is: this
        // install's sort stays the gallery's own (localSorts.ts).
        thumbnails: looks.gallery && galleries[0] && ((from) => looks.gallery?.(galleries[0], from) ?? []),
      }),
    );
  }

  const changesSkills = changes && trusted;
  const reader = readerFor(libraries);
  // Said to a path in a library the assistant may read but not change.
  const readOnlyLibrary = (address: string) =>
    `The library "${libraryRowOf(libraries, address)?.label}" lets you read it, not change it: ` +
    "describe the change for the user to make instead.";
  const insideScope = scope === "" ? "" : ". Out-of-scope changes wait for approval";
  // Where a path leads, as the create route resolves it: what the scope
  // check measures, so no spelling of `..` or a separator passes for a path
  // inside the thread's folder.
  const resolvedAddress = (written: string) => {
    try {
      const resolved = resolveRootedPath(spaceRoot, written, "read");
      return formatWithinRoot(resolved, resolved.filePath);
    } catch {
      return undefined;
    }
  };
  const writesLibraries = changes && libraries.some((row) => row.assistant === "read-write" && !row.missing);

  // Where a path the model wrote leads, as an edit names it: the file, and
  // its address. Undefined for one no root holds.
  const editTarget = (written: string): { resolved: string; relative: string } | undefined => {
    try {
      if (assistantAccessOf(libraries, written) === "space") {
        const resolved = resolveWithinSpace(spaceRoot, written);
        return { resolved, relative: path.relative(spaceRoot, resolved).split(path.sep).join("/") };
      }
      const found = resolveRootedPath(spaceRoot, written.trim(), "read");
      return { resolved: found.filePath, relative: formatRootedPath(found.rooted) };
    } catch {
      return undefined;
    }
  };

  const readerTools = reader.tools.map((each) => {
    // A page must not reuse a directory index or library grant from before
    // the user moved a folder or closed a library.
    if (each.name === "list_space_files") {
      return {
        ...each,
        run: (input: Record<string, unknown>) =>
          runReaderTool(readerFor(libraryRows(spaceRoot).libraries).tools, each.name, input),
      };
    }
    if (each.name !== "read_space_file") return each;
    // An edit needs a whole read and revision for the same spelling of the
    // file. The shared reader never takes a skill, so this tool alone does.
    return {
      ...each,
      run: async (input: Record<string, unknown>) => {
        const written = String(input.path ?? "").trim();
        const closed = closedLibraryFile(written);
        if (closed) return closed;
        if (hasLineBounds(input)) {
          return isSkillAddress(written) ? "Read skill files with path only." : each.run(input);
        }
        const skill = isSkillAddress(written) ? await skillReads.at(written) : undefined;
        if (skill) return skill.text;
        const target = input.section === undefined ? editTarget(String(input.path)) : undefined;
        const revision = target && (await readRevision(target.resolved).catch(() => undefined));
        const took = reader.taken().length;
        const answer = await each.run(input);
        const read = reader
          .taken()
          .slice(took)
          .find((file) => file.section === undefined);
        if (target && revision !== undefined && read && addressKey(read.path) === addressKey(target.relative)) {
          wholeReads.set(addressKey(target.relative), { content: read.content, revision });
        }
        return answer;
      },
    };
  });

  const review = editing
    ? "AGENTS.md, skills and dependent changes require user approval."
    : "Report proposals as pending until the user accepts.";

  // Never writes anything itself — it only records the proposal so the
  // caller can render an Accept/Reject card, and the write goes through the
  // same /api/space/create the file tree's "New note" uses, once the user
  // clicks Accept, or as the reply arrives in the Editing mode they picked.
  // Either way the model can only ask; the user's client commits it.
  const proposeCreateDocumentTool = tool({
    description:
      (editing ? "Create on reply. Undo moves it to Trash. " : "Propose a file or folder. ") +
      `${review} Create dependencies first. Repeating a path replaces its proposal. ` +
      "Parent folders are automatic. Create directories explicitly only if empty. Fix validation errors and retry. Explain why." +
      (changesSkills ? ` ${CREATE_SKILL_GUIDE}` : ""),
    inputSchema: z.object({
      parentPath: z
        .string()
        .describe(
          (scope === ""
            ? 'Space-relative folder ("" for root)'
            : `${libraryThread ? "`lib:<id>/…` or space-relative" : "Space-relative"} folder`) +
            (writesLibraries && !libraryThread ? " or writable `lib:<id>/…`" : "") +
            (changesSkills ? " or `.agents/skills/<skill>` for Markdown" : "") +
            insideScope,
        ),
      name: z.string(),
      type: z.enum(["file", "directory"]),
      content: z.string().optional().describe("Omit for empty files and directories"),
    }),
    execute: async (input) => {
      const written = path.posix.join(input.parentPath.trim(), input.name.trim());
      if (isSpaceSkillAddress(`${written}/`)) return proposeSkillFile(written, input.type, input.content ?? "");
      const access = assistantAccessOf(libraries, input.parentPath);
      if (access === "none") return `There's no folder at ${input.parentPath} in the space.`;
      if (access === "read-only") return readOnlyLibrary(input.parentPath);
      // Named as the create route will name it, so the path proposed is the
      // path made, and a name it would refuse is refused within the turn.
      const typed = input.name.trim();
      const nameProblem = newEntryNameProblem(typed);
      if (nameProblem) return `Nothing was ${editing ? "created" : "proposed"}: ${nameProblem}.`;
      const name = input.type === "file" ? createdFileName(typed) : typed;
      // A library's tree never lists one, so it would be made out of sight.
      if (access === "read-write" && (isFlowFile(name) || isAppletFile(name))) {
        return "A library holds no Flows or Applets: make it in the space instead.";
      }
      // Staged under the folder's own spelling: the create route writes to a
      // path as spelled, and refuses one that differs only by case.
      const folder = input.parentPath === "." ? "" : input.parentPath;
      const parentPath = resolvedAddress(folder) ?? folder;
      const target = path.posix.join(parentPath, name);
      const outside = outsideOf(target);
      const where = await createProblem(parentPath, name, input.type);
      if (where) return `Nothing was ${editing ? "created" : "proposed"}: ${where}`;
      let { content } = input;
      let needs: string[] = [];
      if (input.type === "file" && content !== undefined) {
        const checked = await checkProposal(spaceRoot, target, content, undefined, proposedEntries);
        if (checked.problems.length > 0) return unproposed(target, checked.problems, mode);
        ({ content, needs } = checked);
      }
      const replaced = staged.stage(
        {
          kind: "create",
          parentPath,
          name,
          type: input.type,
          ...(input.type === "file" && content !== undefined && { content }),
          ...(outside !== undefined && { outside }),
        },
        needs,
      );
      return (
        (writesNow(target)
          ? `Created \`${target}\`; the user can undo it.`
          : `Proposed \`${target}\`.${await waitsWhy(target)}`) +
        (replaced ? " It takes the place of your earlier proposal for that path." : "") +
        filledIn(input.content ?? "", content ?? "") +
        (await recheckStaged(target))
      );
    },
  });

  // Why an entry can't be made where it's proposed, or undefined when it
  // can: its name is free, and the folders it goes in are there or can be
  // made, as the create route makes them with it.
  async function createProblem(parentPath: string, name: string, type: "file" | "directory") {
    let resolved: ResolvedRootedPath;
    try {
      resolved = resolveRootedPath(spaceRoot, parentPath, "read");
    } catch {
      return `there's no folder at ${parentPath} in the space.`;
    }
    const parentDir = resolved.filePath;
    const parent = await contentFiles.stat(parentDir).catch(() => undefined);
    if (parent && !parent.isDirectory()) return `\`${parentPath}\` is a file, not a folder.`;
    const above = parent ? undefined : foldersToMake(resolved.rootDir, parentDir);
    if (above && "blocked" in above) {
      const there = formatWithinRoot(resolved, above.blocked);
      return (await contentFiles.stat(above.blocked)).isDirectory()
        ? `\`${there}\` is already there, spelled that way: put the entry in it.`
        : `\`${there}\` is a file, not a folder.`;
    }
    const taken = parent && findNameCollision(parentDir, name);
    if (taken) {
      const there = path.posix.join(parentPath, taken);
      return `\`${there}\` already exists.${type === "file" ? " To change it, use propose_edits or propose_edit_file." : ""}`;
    }
    return undefined;
  }

  const unnamedSkill = (done: string, problems: readonly string[]) =>
    [
      `Nothing was ${done}: a new skill's ${SKILL_FILE} must name it and say when to use it, in its frontmatter. ` +
        "Fix these, then propose it again.",
      ...problems.map((problem) => `- ${problem}`),
    ].join("\n");

  // A new skill, or a new Markdown file in one, is a proposal the user
  // accepts, as an edit to a skill is. Its folders come with its files, a
  // new skill's SKILL.md first, so the skill is never made without one; a
  // file of any other kind stays the user's to add.
  const proposeSkillFile = async (written: string, type: "file" | "directory", content: string): Promise<string> => {
    const done = editing ? "created" : "proposed";
    if (!changesSkills) {
      return `Nothing was ${done}: this space isn't trusted, so its skills don't reach you. Describe the skill for the user to make.`;
    }
    let parsed: ReturnType<typeof parseSkillAddress>;
    try {
      parsed = parseSkillAddress(written);
    } catch (error) {
      return `Nothing was ${done}: ${error instanceof Error ? error.message : String(error)}.`;
    }
    const head = formatSkillAddress(parsed.skill, SKILL_FILE);
    if (type === "directory" || parsed.path === "") {
      return `Nothing was ${done}: a skill's folders come with the files in them. Propose the file itself, \`${head}\` first for a new skill.`;
    }
    if (!isMarkdownFile(parsed.path)) {
      return `Nothing was ${done}: only Markdown files are added to a skill from chat. Describe this file for the user to add.`;
    }
    const address = formatSkillAddress(parsed.skill, parsed.path);
    let filePath: string;
    try {
      filePath = skillFilePath(spaceRoot, address, "write");
    } catch (error) {
      return `Nothing was ${done}: ${error instanceof Error ? error.message : String(error)}.`;
    }
    const skillsDir = spaceSkillsFolder(spaceRoot);
    const taken = contentFiles.exists(skillsDir) ? findNameCollision(skillsDir, parsed.skill) : undefined;
    const listed = skills.some((each) => !each.user && each.folder === taken);
    if (taken !== undefined && !listed) {
      return `Nothing was ${done}: a skill \`${taken}\` is already here and you can't read it, so pick another name.`;
    }
    if (taken !== undefined && taken !== parsed.skill) {
      return `Nothing was ${done}: that skill's folder is \`${taken}\`, so name the file \`${formatSkillAddress(taken, parsed.path)}\`.`;
    }
    const parent = path.dirname(filePath);
    const there = contentFiles.exists(parent) ? findNameCollision(parent, path.basename(filePath)) : undefined;
    if (there !== undefined) {
      const at = formatSkillAddress(parsed.skill, path.posix.join(path.posix.dirname(parsed.path), there));
      return `Nothing was ${done}: \`${at}\` already exists. To change it, read it whole and use propose_edits or propose_edit_file.`;
    }
    const needs: string[] = [];
    if (!listed && parsed.path === SKILL_FILE) {
      const problems = readSkillHead(parsed.skill, content).problems;
      if (problems.length > 0) {
        return unnamedSkill(done, problems);
      }
    } else if (!listed) {
      if (staged.at(head)?.kind !== "create") {
        return `Nothing was ${done}: there's no skill \`${parsed.skill}\`. Propose its \`${head}\` first, then its other files.`;
      }
      needs.push(head);
    }
    const replaced = staged.stage(
      {
        kind: "create",
        parentPath: path.posix.dirname(address),
        name: path.posix.basename(address),
        type: "file",
        content,
      },
      needs,
    );
    return (
      `Proposed \`${address}\`.${await waitsWhy(address)}` +
      (replaced ? " It takes the place of your earlier proposal for that path." : "")
    );
  };

  // An edit as its tool gives it: a file's whole new text, or changes to
  // passages of the text it has.
  type Edit = { newContent: string } | { changes: readonly TextChange[] };
  const edited = (edit: Edit, text: string) =>
    "changes" in edit ? applyChanges(text, edit.changes) : { text: edit.newContent };
  // What an edit to an existing file builds on: the turn's whole read of it
  // or, for changes to passages, the edit already staged for it, so small
  // edits add up. That one's own `before` and revision stay: taking a later
  // read's would let the write undo what the user saved between the two.
  const editBase = (address: string, edit: Edit) => {
    const earlier = staged.at(address);
    if ("changes" in edit && earlier?.kind === "edit") {
      const { before, newContent, revision } = earlier;
      return { before, revision, text: newContent, adds: true };
    }
    const read = wholeReads.get(addressKey(address));
    return read && { before: read.content, revision: read.revision, text: read.content, adds: false };
  };
  // A read answers with the file, never with what the turn has staged for it.
  const onEarlier =
    " Changes are made in the text your earlier change gives this file, not in the file as you read it.";
  const alsoStaged = (adds: boolean) =>
    adds ? " It adds to your earlier edit to that file." : " It takes the place of your earlier edit to that file.";
  const remade = (edit: Edit) =>
    "changes" in edit
      ? "with these changes to what you gave it before."
      : "with this text in place of what you gave it before.";

  // A skill's file changes only by a proposal the user accepts, from any
  // thread, since a skill is the whole space's; only its Markdown files do, so
  // a script keeps what it is.
  const proposeSkillEdit = async (written: string, edit: Edit): Promise<string> => {
    const done = editing ? "changed" : "proposed";
    const absent = `There's no file at ${written} in the space.`;
    let parsed: ReturnType<typeof parseSkillAddress>;
    try {
      parsed = parseSkillAddress(written.trim());
    } catch {
      return absent;
    }
    if (parsed.user) return "A user skill is only read in Pragma: describe the change for the user to make.";
    const address = formatSkillAddress(parsed.skill, parsed.path);
    // A file proposed this turn is made with the text the edit gives it.
    const creating = staged.at(address);
    if (creating?.kind === "create" && creating.type === "file") {
      const next = edited(edit, creating.content ?? "");
      if ("problem" in next) return next.problem + onEarlier;
      const listed = skills.some((each) => !each.user && each.folder === parsed.skill);
      const problems = !listed && parsed.path === SKILL_FILE ? readSkillHead(parsed.skill, next.text).problems : [];
      if (problems.length > 0) {
        return unnamedSkill(done, problems);
      }
      staged.stage(
        { ...creating, content: next.text },
        listed || parsed.path === SKILL_FILE ? [] : [formatSkillAddress(parsed.skill, SKILL_FILE)],
      );
      return `Proposed \`${address}\` ${remade(edit)}${await waitsWhy(address)}`;
    }
    if (!skills.some((each) => !each.user && each.folder === parsed.skill)) return absent;
    if (!isMarkdownFile(parsed.path)) {
      return `Nothing was ${done}: only a skill's Markdown files change from chat. Describe this change for the user to make.`;
    }
    const base = editBase(address, edit);
    if (!base) {
      return `Nothing was ${done}: read \`${address}\` whole first, with read_skill or read_space_file, so your edit is based on all of it.`;
    }
    const next = edited(edit, base.text);
    if ("problem" in next) return next.problem + (base.adds ? onEarlier : "");
    // Only what the edit breaks: a skill the user left wanting stays theirs.
    const was = parsed.path === SKILL_FILE ? readSkillHead(parsed.skill, base.before).problems : [];
    const breaks =
      parsed.path === SKILL_FILE
        ? readSkillHead(parsed.skill, next.text).problems.filter((problem) => !was.includes(problem))
        : [];
    if (breaks.length > 0) {
      return [
        `Nothing was ${done}: this leaves the skill's ${SKILL_FILE} with problems. Fix them, then propose it again.`,
        ...breaks.map((problem) => `- ${problem}`),
      ].join("\n");
    }
    const replaced = staged.stage({
      kind: "edit",
      path: address,
      before: base.before,
      newContent: next.text,
      revision: base.revision,
    });
    return `Proposed the edit to \`${address}\`.${await waitsWhy(address)}${replaced ? alsoStaged(base.adds) : ""}`;
  };

  // The edit counterpart to propose_create_document, only ever a proposal: the
  // client draws it over the file when an editor shows it, else as a card
  // whose Apply, or in Editing the reply's arrival, writes it through the PUT
  // an ordinary save uses, on the revision the model's whole read found.
  //
  // That read is the only base, through the shared space reader or, for a
  // skill's file, read_skill: both refuse a `visibility: private` .md or an
  // image, so neither reaches a diff.
  const proposeFileEdit = async (written: string, edit: Edit): Promise<string> => {
    if (isSkillAddress(written.trim())) return proposeSkillEdit(written, edit);
    const access = assistantAccessOf(libraries, written);
    if (access === "none") return `There's no file at ${written} in the space.`;
    if (access === "read-only") return readOnlyLibrary(written);
    const target = editTarget(written);
    if (!target) {
      return access === "space"
        ? `\`${written}\` is outside the space.`
        : `There's no file at ${written} in the space.`;
    }
    const { resolved, relative } = target;
    const outside = outsideOf(relative);
    if (access !== "space" && (isFlowFile(relative) || isAppletFile(relative))) {
      return "Pragma doesn't open a library's Flows or Applets, so it doesn't change them from chat either.";
    }
    const isOpen = context.view === "document" && resolved === context.filePath;
    if ("newContent" in edit && isOpen && documentTools.edit_current_document) {
      return (
        "That's the document the user currently has open — use edit_current_document for it, " +
        "not propose_edit_file."
      );
    }
    if (heldByPanes.includes(resolved)) {
      return (
        "That file is open in the user's editor, which saves over it, so it can't be changed from " +
        "chat while it's open. Describe the change for the user to make there instead."
      );
    }
    // A file proposed this turn is made with the text the edit gives it.
    const creating = staged.at(relative);
    if (creating?.kind === "create" && creating.type === "file") {
      const next = edited(edit, creating.content ?? "");
      if ("problem" in next) return next.problem + onEarlier;
      const checked = await checkProposal(spaceRoot, relative, next.text, undefined, proposedEntries);
      if (checked.problems.length > 0) return unproposed(relative, checked.problems, mode);
      staged.stage({ ...creating, content: checked.content }, checked.needs);
      const now = writesNow(relative);
      return (
        `${now ? "Created" : "Proposed"} \`${relative}\` ${remade(edit)}` +
        (now ? "" : await waitsWhy(relative)) +
        filledIn(next.text, checked.content) +
        (await recheckStaged(relative))
      );
    }
    if (!contentFiles.exists(resolved)) {
      return `No file exists at \`${written}\`. Use propose_create_document to create a new file.`;
    }
    const base = editBase(relative, edit);
    if (!base) {
      return (
        `Nothing was ${editing ? "changed" : "proposed"}: read \`${relative}\` whole first, with ` +
        "read_space_file and just the path, so your edit is based on all of it."
      );
    }
    const next = edited(edit, base.text);
    if ("problem" in next) return next.problem + (base.adds ? onEarlier : "");
    const checked = await checkProposal(spaceRoot, relative, next.text, base.before, proposedEntries);
    if (checked.problems.length > 0) return unproposed(relative, checked.problems, mode);
    const held = inPanes.includes(resolved) ? heldByPane(relative, base.before, checked.content) : [];
    if (held.length > 0) {
      const pane = isFlowFile(relative)
        ? "as a graph in the user's editor, which takes a change to its graph block only"
        : "as a Table in the user's editor, which keeps its name, metadata, format version and column ids";
      return (
        `Nothing was changed: \`${relative}\` is open ${pane}. Keep ${held.join(" and ")} unchanged, and ` +
        "describe that change for the user to make instead."
      );
    }
    const replaced = staged.stage(
      {
        kind: "edit",
        path: relative,
        before: base.before,
        newContent: checked.content,
        revision: base.revision,
        ...(outside !== undefined && { outside }),
      },
      checked.needs,
    );
    return (
      (writesNow(relative)
        ? `Written to \`${relative}\`; the user can undo it.`
        : `Proposed the edit to \`${relative}\`.${await waitsWhy(relative)}`) +
      (replaced ? alsoStaged(base.adds) : "") +
      filledIn(next.text, checked.content) +
      (await recheckStaged(relative))
    );
  };

  const editedPath = z
    .string()
    .describe(
      `${libraryThread ? "`lib:<id>/…` or space-relative" : "Space-relative"} file path` +
        (writesLibraries && !libraryThread ? " or writable `lib:<id>/…`" : "") +
        (changesSkills ? " or `.agents/skills/<skill>/<file>`" : "") +
        insideScope,
    );
  const editRules =
    " Edits update pending creations. Fix validation errors and retry. " +
    (changesSkills
      ? "Edit only Markdown in skills. Use full paths. You can also read whole files via read_skill. "
      : "") +
    (editing ? "Applies on reply with undo. " : "") +
    review;

  const proposeEditsTool = tool({
    description:
      "Edit passages. First read the whole file this turn with read_space_file (path only)" +
      (documentTools.read_current_document ? " or read_current_document (no bounds)" : "") +
      `. ${CHANGES_DESCRIPTION} Repeats build on prior edits.${editRules}`,
    inputSchema: z.object({ path: editedPath, changes: changesInput }),
    execute: ({ path: written, changes }) => proposeFileEdit(written, { changes }),
  });

  const proposeEditFileTool = tool({
    description:
      "Rewrite a file. First read it whole this turn with read_space_file (path only). " +
      (documentTools.edit_current_document ? "Use edit_current_document for the open document. " : "") +
      `Use propose_edits for passages. Repeats replace prior edits.${editRules}`,
    inputSchema: z.object({
      path: editedPath,
      newContent: z.string().describe("Entire file"),
    }),
    execute: ({ path: written, newContent }) => proposeFileEdit(written, { newContent }),
  });

  // A reference the assistant names is one it could look at: an image on the
  // user's screen, one this thread keeps, or one the user added to the
  // thread on any turn, unless its library has since shut the assistant out.
  // The user adds others on the card, where every reference shows before
  // anything is sent.
  const addedPaths = addedPictures.filter((each) => assistantAccessOf(libraries, each) !== "none");
  // Named to the assistant as written, so it copies a path rather than
  // retyping a long name.
  const pathList = (paths: readonly string[]) => paths.map((each) => `\`${each}\``).join(", ");
  const addedPicture = (filePath: string): { path: string } | undefined => {
    for (const each of addedPaths) {
      try {
        if (resolveRootedPath(spaceRoot, each, "read").filePath === filePath) return { path: each };
      } catch {
        // A picture whose library is gone or closed is no longer there to send.
      }
    }
    return undefined;
  };
  const referenceable = (reference: { path?: string; chatImage?: string }): { path: string } | { image: string } => {
    if (reference.chatImage !== undefined && reference.path === undefined) {
      if (!chatImageNames.includes(reference.chatImage)) {
        throw new Error(`This thread keeps no image named "${reference.chatImage}".`);
      }
      return { image: reference.chatImage };
    }
    if (reference.path === undefined || reference.chatImage !== undefined) {
      throw new Error("Give each reference either `path` or `chatImage`.");
    }
    const { filePath } = resolveRootedPath(spaceRoot, reference.path, "read");
    const shown =
      onScreenImages.find((view) => view.filePath === filePath) ?? inGallery(filePath) ?? addedPicture(filePath);
    if (!shown) {
      const passable = [...new Set([...onScreenImages.map((view) => view.path), ...addedPaths])];
      throw new Error(
        `\`${reference.path}\` isn't an image the user has on screen or added to this thread.` +
          (passable.length ? ` Pass one of these exactly as written: ${pathList(passable)}.` : "") +
          (galleries.length > 0 ? " Any image in the gallery the user is viewing counts as on screen." : ""),
      );
    }
    return { path: shown.path };
  };

  // Records the image the assistant would make, for the card where the user
  // picks the model and decides. Making one costs money, so Editing shows the
  // card too rather than making it.
  const proposeImageTool = tool({
    description:
      "Offer one image card per turn only on request. Describe the intended image. The user can edit the prompt " +
      "and references, choose model and ratio, and decide whether to generate. Never claim generation beforehand. " +
      "Images stay in the thread until saved to the space. Number references @image_1, @image_2, etc. in prompt order " +
      "regardless of user labels." +
      (addedPaths.length
        ? ` The pictures the user added to this thread, to pass by \`path\` exactly as written: ${pathList(addedPaths)}.`
        : ""),
    inputSchema: z.object({
      prompt: z.string().describe("Image generation prompt"),
      aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).optional().describe("Width:height, default 1:1"),
      references: z
        .array(
          z.object({
            path: z.string().optional().describe("Exact path of an on-screen or attached image"),
            chatImage: z.string().optional().describe("Thread image name, uploaded or generated"),
          }),
        )
        .max(IMAGE_REFERENCES_MAX)
        .optional()
        .describe("In prompt order, each with either path or chatImage"),
    }),
    execute: async ({ prompt, aspectRatio, references = [] }) => {
      const numbered: ChatImageReference[] = references.map((reference, at) => ({
        ...referenceable(reference),
        pin: at + 1,
      }));
      proposedImage = {
        prompt,
        ...(aspectRatio && { aspectRatio }),
        ...(numbered.length && { references: numbered }),
      };
      return "Card shown to the user, who decides whether to generate the image. Don't call this again this turn.";
    },
  });

  const readTool = readerTools.find((each) => each.name === "read_space_file");
  const added = await readAttached(attached, {
    ...attachedReads,
    closed: (address) => assistantAccessOf(libraries, address) === "none",
    read: async (path) => {
      const took = reader.taken().length;
      const text = (await readTool?.run({ path })) ?? "";
      documentReads.rememberAttachment(path, text, reader.taken()[took]?.content);
      return text;
    },
    list: (folder) => reader.list(folder),
    viewing: (run) => run(),
    looks,
  });
  const spaceContext = await buildSpaceContext(
    spaceRoot,
    context,
    openDocumentIsPrivate,
    beside,
    selectedOnDisk,
    contextSources,
    linkTo,
    libraries,
    mode,
    skills,
    scopedRules.around,
    (address) => outsideOf(address) !== undefined,
    tabs,
    openFolders.preview,
    focusPdf,
  );

  const systemForView =
    "You are Pragma's writing assistant. Consult space files as needed. " +
    (context.view === "document"
      ? openDocumentIsPrivate
        ? "The open document is marked `visibility: private`. Never access its contents. Explain this if asked."
        : changesOpen
          ? "Read the open document whole with read_current_document before editing. " +
            "Use edit_current_document for a full rewrite."
          : "The user has an open document, which you can read with read_current_document." +
            (openOutsideScope
              ? " It's outside what this thread may change, so edit_current_document isn't offered: propose a " +
                "change to it with propose_edits or propose_edit_file, and it waits for the user."
              : "")
      : "No text document is open. read_space_file reads text only, never a raster image, video, or PDF." +
        (context.view === "folder" && seesThumbnails
          ? " You know its images' names, not what they depict: call look_at_gallery when their contents matter, without asking first."
          : ""));

  // The whole space's allowance holds every other folder of the space, and
  // no library's.
  const wholeSpace = allowed.includes("");
  const allowedNames = allowed
    .filter((folder) => (wholeSpace ? isLibraryPath(folder) : true))
    .map((folder) => `\`${folder}\``);
  const allowedList =
    allowedNames.length <= 1
      ? (allowedNames[0] ?? "")
      : `${allowedNames.slice(0, -1).join(", ")} and ${allowedNames[allowedNames.length - 1]}`;
  const allowedWords = wholeSpace
    ? `The user let this thread change anything in the space${allowedNames.length > 0 ? `, and files in ${allowedList}` : ""}. `
    : allowedNames.length > 0
      ? `The user let this thread change files in ${allowedList} too. `
      : "";
  const systemCreation = !changes
    ? ""
    : " Use propose_create_document for new files or folders, with `content` for initial text. " +
      "Use propose_edits for partial changes and propose_edit_file for full rewrites of other files. " +
      "For multiple files, call the tool once for each, in sequence.";
  const systemScope =
    !changes || scope === ""
      ? ""
      : ` This thread belongs to the folder \`${scope}\`.${itsLink(linkTo, scope, true)} ` +
        (libraryThread && !mayChange(scope)
          ? "Its library lets you read its files but not change them. "
          : "You can create and change files inside it. ") +
        allowedWords +
        "You may read the whole space." +
        (allowed.includes("")
          ? ""
          : ` A change anywhere else in the space waits for the user${editing ? ", in Editing too" : ""}: ` +
            "propose it all the same, rather than asking first, and say in your reply that it waits. The user " +
            "may accept it, and may let this thread change that scope from now on.") +
        (changesSkills ? " Any thread may propose a new skill, or a change to one of yours." : "");

  // The mode the user picked, stated once so a refusal or an applied change
  // doesn't surprise them.
  const systemMode =
    mode === "viewing"
      ? " Viewing mode is read-only. Write requested changes in your reply and explain that switching " +
        "to Suggesting or Editing lets you make them."
      : editing
        ? ` Editing mode applies changes on reply with undo. Make only requested changes and report them. ${RULES_WAIT}`
        : " Propose only requested changes. They remain unwritten until the user accepts.";

  const result = await answered(
    (connected, offered) => {
      const image = offered.includes("propose_image")
        ? " If the user asks for an image, call propose_image: they pick the model on its card and generate it there."
        : "";
      const format = offered.includes("read_pragma_spec") ? ` ${systemSpec}` : "";
      const instructions = `${systemForView} ${SEARCH_GUIDE} ${LINKS_GUIDE}${systemCreation}${image}${systemScope}${systemMode}${format}`;
      const guides = `${instructions}${web ? ` ${WEB_GUIDE}` : ""}${connected}`;
      return {
        shared: [guides, spaceContext.shared].filter(Boolean).join("\n\n"),
        current: [spaceContext.current, systemNamed].filter(Boolean).join("\n\n"),
      };
    },
    {
      reading: {
        ...documentTools,
        ...imageTools,
        ...pdfTools(),
        ...openFolders.tools(),
        ...toolSet([...readerTools, generationsTool(spaceRoot, reader, { threads: true, answer: CHAT_ANSWER_LIMIT })]),
        ...skillReads.tools(),
      },
      writing: changes
        ? {
            propose_create_document: proposeCreateDocumentTool,
            propose_edits: proposeEditsTool,
            propose_edit_file: proposeEditFileTool,
            propose_image: proposeImageTool,
          }
        : {},
    },
    askedWith(added),
    looks,
    signal,
  );

  const proposed = staged.ordered();
  return { ...result, changes: proposed.length > 0 ? proposed : undefined, proposedImage };

  // A turn whose changes the host makes: written in the space, or left there
  // for review. Each read of the space sees what waits, and takes its turn
  // among the changes, so it sees the last of them too.
  async function managedTurn(sandbox: AssistantTurn): Promise<ChatResponse> {
    const tabPath = (tab?: EditorContext) => (tab && tab.view !== "none" ? addressOf(spaceRoot, tab) : undefined);
    const editor = {
      focused: tabPath(shown),
      beside: tabPath(shownBeside),
      selectedFile: selected?.path,
      selection: shown.view === "document" ? shown.selection : undefined,
      node: shown.view === "flow" ? shown.node : undefined,
      tabs: tabs.map((tab) => tab.path),
    };
    // Read again for each call: a library can be closed, and a file made,
    // while the turn runs.
    const libraries = () => libraryRows(spaceRoot).libraries;
    const readers = () => {
      const reader = readerFor(libraries());
      const generations = generationsTool(spaceRoot, reader, { threads: true, answer: CHAT_ANSWER_LIMIT });
      return { reader, tools: [...reader.tools, generations] };
    };
    const scopedRules = await toldRules(spaceRoot, [scope, ...allowances]);
    const rules = (path: string) => scopedRules.more(rootedScopeOf(rootScopesOnDisk(spaceRoot, path), path));
    return sandbox.run(
      {
        message,
        mode,
        editor,
        notes: { link: linkTo, flow: flowRunsNote, rules, previewFolder: openFolders.preview, focusPdf },
      },
      async ({
        instructions,
        formatInstructions,
        tools,
        signal,
        context,
        looks,
        pictures,
        consult,
        viewing,
        waitingRules,
      }) => {
        const readWith = async (name: string, input: Record<string, unknown>, attaching = false) => {
          const written = String(input.path ?? "").trim();
          let document: string | undefined;
          const answer = await consult(async () => {
            const waiting = name === "read_space_file" ? waitingRules(written) : undefined;
            if (
              name === "read_space_file" &&
              hasLineBounds(input) &&
              (typeof waiting === "string" || isSkillAddress(written))
            ) {
              return { text: "Read skills and pending instructions with path only." };
            }
            if (typeof waiting === "string") {
              return { text: `${waiting}\n\n${RULES_NOT_IN_FORCE}`, whole: { path: written, content: waiting } };
            }
            const skill = name === "read_space_file" && isSkillAddress(written) && (await skillReads.at(written));
            if (skill) return skill;
            const { reader, tools } = readers();
            const text = await runReaderTool(tools, name, input);
            const whole = reader.taken().find((file) => file.section === undefined);
            document = whole?.content;
            return { text, whole };
          });
          if (attaching) documentReads.rememberAttachment(written, answer, document);
          return answer;
        };
        // A skill the user named was read before the turn could count it as
        // read whole, which an edit to it needs.
        for (const named of namedReads) if (named.whole) await consult(async () => named);
        const [spaceRules, openSkills] = await withoutContentView(() =>
          Promise.all([
            readSpaceRulesFile(spaceRoot),
            describeOpenSkills(
              spaceRoot,
              [shown, ...(shownBeside ? [shownBeside] : [])],
              skills,
              waitingRules,
              changes,
            ),
          ]),
        );
        const place = await viewing(() =>
          placeSections(spaceRoot, skillShown(spaceRoot, shown, skills), {
            contextSources,
            linkTo,
            // Nothing here changes a library, whatever its setting would allow.
            libraries: libraries().map((row) => ({
              ...row,
              assistant: row.assistant === "read-write" ? "read-only" : row.assistant,
            })),
            changes: false,
            skills,
          }),
        );
        const added = await readAttached(attached, {
          ...attachedReads,
          closed: (address) => assistantAccessOf(libraries(), address) === "none",
          read: (path) => readWith("read_space_file", { path }, true),
          list: (folder) => consult(async () => ({ text: await readerFor(libraries()).list(folder) })),
          viewing,
          looks: pictures,
        });
        const around = [
          spaceRules && `Space instructions\n${spaceRules}`,
          ...scopedRules.around.map((rule) => `Instructions for ${JSON.stringify(rule.folder)}\n${rule.content}`),
          ...place.sections,
        ];
        const current = [context, ...openSkills, place.typed, systemNamed].filter(Boolean).join("\n\n");
        return answered(
          (connected, offered) => {
            const format = !spec || offered.includes("read_pragma_spec");
            const rules = format && formatInstructions ? `${instructions}\n${formatInstructions}` : instructions;
            const guides = [rules, SEARCH_GUIDE, LINKS_GUIDE, format && systemSpec, web && WEB_GUIDE];
            return { shared: [...guides, connected.trim(), ...around].filter(Boolean).join("\n\n"), current };
          },
          {
            reading: {
              ...pdfTools(consult),
              ...openFolders.tools(consult),
              ...toolSet(readers().tools.map((each) => ({ ...each, run: (input) => readWith(each.name, input) }))),
              ...skillReads.tools(consult),
              ...(looks && lookTools(looks)),
            },
            writing: tools,
          },
          askedWith(added),
          pictures,
          signal,
        );
      },
    );
  }

  // The user's message with what they attached to it, after the history.
  function askedWith({ texts, pictures }: Awaited<ReturnType<typeof readAttached>>): ModelMessage[] {
    const text = [message, ...texts, ...previous.attachments.map((block) => block.text)].join("\n\n");
    const content = pictures.flatMap(({ caption, mediaType, data }) => [
      { type: "text" as const, text: caption },
      { type: "file" as const, mediaType, data },
    ]);
    return [
      ...previous.messages,
      { role: "user", content: content.length > 0 ? [{ type: "text", text }, ...content] : text },
    ];
  }

  // The reply, and what it read for the thread to show. The connected tools
  // are opened for it and closed after it on every path. A server that can't
  // be reached is dropped for the turn with a note in the prompt, never a
  // failed turn.
  async function answered(
    prompt: (connected: string, offered: readonly string[]) => ChatInstructions,
    { reading, writing }: { reading: ToolSet; writing: ToolSet },
    messages: ModelMessage[],
    looks: Pick<Looks, "sent">,
    signal?: AbortSignal,
  ): Promise<ChatResponse> {
    readerActivity = activity;
    const mcp = await collectMcpTools(external.servers, external.connect, { readOnly: !changes });
    try {
      const connected = describeExternalTools(mcp.described, mcp.failures, !changes);
      const result = await streamReply(
        (offered) => prompt(connected, offered),
        {
          ...reading,
          ...threadTools,
          ...specTools,
          ...(web && { read_webpage: web.read_webpage }),
          ...writing,
        },
        mcp,
        messages,
        signal,
      );
      return {
        ...result,
        ...looks.sent(),
        lookedAtChatImages: lookedAtChatImages.length > 0 ? lookedAtChatImages : undefined,
        usedSkills: skillReads.used.length > 0 ? [...skillReads.used] : undefined,
        readPages: web?.readPages.length ? web.readPages : undefined,
        askedToRead: web?.askedToRead.length ? web.askedToRead : undefined,
      };
    } catch (error) {
      throw namingPictures(error, { ...looks.sent(), lookedAtChatImages });
    } finally {
      await mcp.close();
    }
  }

  async function streamReply(
    prompt: (offered: readonly string[]) => ChatInstructions,
    native: ToolSet,
    mcp: McpToolSurface,
    messages: ModelMessage[],
    signal?: AbortSignal,
  ): Promise<ChatResponse> {
    const lastStepNote =
      "A note from Pragma, not from the user: this is the turn's last step, so no tool can run now. " +
      "Answer the user: say what you did this turn and what's left to do.";

    const { tools, initial, expand } = chatToolSelection(native, mcp, message, history, {
      shown,
      beside: shownBeside,
      selected,
      attached,
      servers: external.servers,
    });
    const anthropic =
      languageModel.provider === "anthropic.messages" ||
      (languageModel.provider === "gateway" && languageModel.modelId.startsWith("anthropic/"));
    const offer = (activeTools: string[]) => ({
      activeTools,
      instructions: cachedInstructions(prompt(activeTools), anthropic),
    });
    let current = offer(initial);
    const results = new Map<number, string>();
    if (mcp.described.length) {
      tools.read_mcp_result = tool({
        description:
          "Read a local passage from this turn's MCP result. Query is literal and case-sensitive. " +
          "Offsets start at zero. Continue at next without query. Never reruns the action.",
        inputSchema: z.strictObject({ result: z.number().int().positive(), ...passageInputs }),
        execute: async ({ result, ...passage }) => {
          const text = results.get(result);
          if (text === undefined) throw new Error("Use the number on an MCP result preview from this turn.");
          return { result, ...textPassage(text, passage) };
        },
      });
    }

    // A long unstreamed response can hit the host's idle timeout and cause
    // the SDK to repeat a call. Drain the stream even for a single reply.
    const turn = streamText({
      model: languageModel,
      maxOutputTokens: outputTokens,
      reasoning: effort,
      ...current,
      tools,
      abortSignal: signal,
      stopWhen: isStepCount(MAX_CHAT_STEPS),
      messages,
      // An override carries forward, so each image is added once.
      prepareStep: ({ messages, responseMessages, stepNumber, steps }) => {
        const canRead = stepNumber < MAX_CHAT_STEPS - 1;
        const compact = compactToolResults(messages, responseMessages, documentReads, web?.keepFull);
        // A new preview on the last step would leave no way to read its middle.
        const stepMessages = canRead ? previewMcpResults(compact, mcp.tools, results) : compact;
        const images = imagesForNextStep;
        imagesForNextStep = [];
        const content = images.flatMap((image) => [
          { type: "text" as const, text: image.caption },
          {
            type: "file" as const,
            mediaType: image.mediaType,
            data: image.data,
            ...(image.low && { providerOptions: LOW_DETAIL }),
          },
        ]);
        const next: ModelMessage[] = content.length > 0 ? [...stepMessages, { role: "user", content }] : stepMessages;
        if (canRead) {
          const loaded = expand(steps.at(-1)?.toolResults ?? []);
          if (loaded) current = offer(loaded);
        }
        const activeTools = results.size ? [...current.activeTools, "read_mcp_result"] : current.activeTools;
        const selection = { ...current, activeTools };
        if (canRead)
          return { ...selection, messages: cachedToLast(next, anthropic ? previous.lastPreview : undefined) };
        // The note goes after the conversation, never into the instructions:
        // a change there makes the provider read the tools and them afresh.
        // Turning the tools off already does that to the messages, and no step
        // follows to reread them, so they carry no mark.
        const unmarked = next.map((message) => ({ ...message, providerOptions: undefined }));
        return { ...selection, toolChoice: "none", messages: [...unmarked, { role: "user", content: lastStepNote }] };
      },
      // A managed tool might have committed before the stream failed.
      streamRetries: sandbox ? 0 : 2,
      // Each attempt's error, which would go to the console; the one that
      // fails the turn is thrown below.
      onError: () => {},
    });
    // The stream's first error fails the turn, as a thrown one would: the
    // SDK otherwise hands back a generic no-output error, or none at all
    // once an earlier step has finished. The stream carries only an error
    // the retries didn't get past.
    let failure: { error: unknown } | undefined;
    const steps = [];
    try {
      for await (const part of turn.fullStream) {
        if (part.type === "error") failure ??= { error: part.error };
        if (part.type === "finish-step") steps.push(part);
      }
    } catch (error) {
      failure ??= { error };
    }
    // A later tool or stream failure doesn't undo completed calls.
    const usage = usageFromSteps(steps);
    const finalStep = steps.at(-1);
    if (finalStep) {
      if (usage && (failure || signal?.aborted)) usage.partial = true;
      counted?.({ steps: steps.length, usage, finish: finalStep.finishReason });
    }
    if (failure) throw failure.error;
    signal?.throwIfAborted();
    const text = await turn.text;
    // A turn that ends without a reply says why, rather than landing as an
    // empty message.
    const reply = text.trim() === "" ? "" : text;
    const unanswered: ChatUnanswered | undefined = reply
      ? undefined
      : finalStep?.finishReason === "length"
        ? cutShort(finalStep, outputTokens, reasons)
        : steps.length >= MAX_CHAT_STEPS
          ? { reason: "stepLimit", steps: MAX_CHAT_STEPS }
          : { reason: "empty" };

    return {
      reply,
      unanswered,
      ...(steps.length >= MAX_CHAT_STEPS && { stepLimit: MAX_CHAT_STEPS }),
      ...(usage && { usage }),
    };
  }
}
