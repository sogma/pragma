import path from "node:path";
import { APICallError, isStepCount, type ModelMessage, streamText, type ToolSet, tool } from "ai";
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
  CanvasLayerRead,
  ChatAttachment,
  ChatImageReference,
  ChatMessage,
  ChatMode,
  ChatResponse,
  ChatUnanswered,
  CopilotAccess,
  EffortLevel,
  LibraryRow,
  SelectedRange,
  TurnChange,
} from "../protocol/api.ts";
import { IMAGE_ASPECT_RATIOS } from "../protocol/aspectRatio.ts";
import { isChatTextFile } from "../protocol/chatFiles.ts";
import { isCopilotRulesFile, waitReasons } from "../protocol/copilotRules.ts";
import { createdFileName, newEntryNameProblem } from "../protocol/entryName.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { FLOW_NODE_REGISTRY, IMAGE_REFERENCES_MAX } from "../protocol/flowNodes.ts";
import {
  credentialRefusal,
  noTextModelError,
  openModel,
  type ProviderLanguageModel,
  resolveModel,
} from "../protocol/modelProvider.ts";
import { attachmentMentions } from "../protocol/pictureRegions.ts";
import { describePropertyTypes } from "../protocol/propertyTypes.ts";
import {
  formatRootedPath,
  isLibraryPath,
  isLibraryRoot,
  isWithinAddress,
  parseRootedPath,
} from "../protocol/rootedPath.ts";
import { enclosingScopes, rootedScopeOf, type ScopeFolders } from "../protocol/scopes.ts";
import { formatSelectedRange } from "../protocol/selectedRange.ts";
import { readSkillHead, SKILL_FILE, skillsNamedIn } from "../protocol/skills.ts";
import { parseTableFile } from "../protocol/tableFile.ts";
import {
  audioMediaTypeForPath,
  type FlowEdgeInstance,
  imageMediaTypeForPath,
  isAppletFile,
  isCanvasFile,
  isFlowFile,
  isMarkdownFile,
  pdfMediaTypeForPath,
  rasterImageMediaTypeForPath,
  rowWithId,
  type TableColumn,
  thumbnailKindForPath,
  videoMediaTypeForPath,
} from "../protocol/types.ts";
import { wikilinkFromRoot } from "../protocol/wikilink.ts";
import { drawCanvasFor } from "./canvasPicture.ts";
import { type CanvasPictureStore, createDiskCanvasPictureStore } from "./canvasPictureStore.ts";
import { attachedPdf, attachedText, inTheMessage, REGION_BOXES, regionsInWords } from "./chatLog.ts";
import type { ChatImages } from "./chats.ts";
import { checkProposal, type ProposedEntries } from "./checkProposal.ts";
import { contentFiles } from "./contentFiles.ts";
import { CONTEXT_SECTION_LIMIT, type ContextSourceRegistry } from "./copilotContext.ts";
import {
  type CopilotSkill,
  copilotSkills,
  namedSkillsSection,
  readSkillForCopilot,
  skillsSection,
} from "./copilotSkills.ts";
import { generationsTool } from "./generationsTool.ts";
import {
  type InlinePicture,
  imageProcessor,
  inlinePicture,
  type NamedBox,
  type Picture,
  pictureForModel,
} from "./imageProcessor.ts";
import { libraryRows } from "./libraries.ts";
import { collectMcpTools, type McpConnector } from "./mcpTools.ts";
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
import { skillFilePath } from "./skills.ts";
import {
  findNameCollision,
  findNearestReadme,
  foldersToMake,
  readRasterImage,
  readRevision,
  readRootedFile,
  readScopeRulesFile,
  readSpaceFile,
  readSpaceRulesFile,
} from "./spaceFiles.ts";
import { createSpaceReader, toolSet } from "./spaceReader.ts";
import { readStructure } from "./structure.ts";
import { fileVersion, type ThumbnailFacts, type ThumbnailStore, thumbnailMediaType } from "./thumbnailStore.ts";
import { buildTree, filterPrivateNodes, isPrivateFile, rootScopesOnDisk, scopesOnDisk, spaceListing } from "./tree.ts";
import type { AssistantTurn } from "./workArea/assistantTurn.ts";
import { withoutContentView } from "./workArea/contentView.ts";

/** The link the copilot copies to name an entry, a folder ending in `/`;
 * undefined for a path no root of the space holds. */
export type LinkTo = (rootedPath: string, folder?: boolean) => string | undefined;

/** Written as a document at the space root writes it, the way chat reads a
 * reply's paths (chat.ts): change one and the other breaks. The model is
 * handed links to copy, never the rule, so a change to the rule reaches the
 * links it writes too. A folder's scope is looked up once a turn. */
export function linksFrom(spaceRoot: string): LinkTo {
  const onDisk = scopesOnDisk(spaceRoot);
  const known = new Map<string, boolean>();
  const scopes: ScopeFolders = {
    has(folder) {
      const opens = known.get(folder) ?? onDisk.has(folder);
      known.set(folder, opens);
      return opens;
    },
  };
  return (rootedPath, folder = false) => {
    // No listing holds a skill's file, so no link finds one.
    if (isSkillAddress(rootedPath)) return undefined;
    try {
      return wikilinkFromRoot(parseRootedPath(rootedPath), scopes, folder);
    } catch {
      return undefined;
    }
  };
}

// How the model is told of a PDF it is shown but not handed.
const PDF_UNREAD = "whose text you can read only once the user attaches it to a message";

// The sentence handing the model an entry's link, after the one naming it;
// nothing for the space itself or a path outside it.
function itsLink(linkTo: LinkTo, rootedPath: string, folder = false): string {
  const link = rootedPath === "" ? undefined : linkTo(rootedPath, folder);
  return link ? ` Its link is ${link}.` : "";
}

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
  return shown === proposed
    ? ""
    : " Pragma filled in what it derives from the space and wrote the Flow as its editor would.";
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
// canvas in the space as its flattened picture too. A library hands out only
// its raster images, so its canvas is read as a file alone.
async function howToSeeCanvas(filePath: string, address: string): Promise<string> {
  if (await isPrivateFile(filePath)) {
    return "It's marked `visibility: private`, so its content must never reach you, and read_space_file refuses it.";
  }
  const layers = "Its file lists its layers, which read_space_file reads.";
  if (!isSpaceCanvas(address)) return layers;
  return (
    `${layers} You know its name and folder, not what it depicts: call look_at_image for its flattened ` +
    "picture only when the answer depends on what it depicts, and then without asking first."
  );
}

/** Whether an address names a canvas in the space, which the model is shown
 * as its flattened picture. */
function isSpaceCanvas(address: string): boolean {
  try {
    const target = parseRootedPath(address);
    return target.root === "space" && isCanvasFile(target.path);
  } catch {
    return false;
  }
}

// Said of an open canvas: its pane saves the file it holds over any other write.
const CANVAS_HELD = "It can't be changed from chat while it's open: describe any change for the user to make there.";

// A model that takes no images, or none this large, refuses the request that
// carries one; a rate limit or an outage says nothing about the image.
function refusedRequest(error: unknown): error is APICallError {
  return APICallError.isInstance(error) && [400, 413, 415, 422].includes(error.statusCode ?? 0);
}

// The ceiling on model ↔ tool round-trips in one turn. A turn rarely
// exceeds a handful of steps (read, search, read, edit); the ceiling exists
// so a model that loops on a tool can't spend the user's budget
// indefinitely. The last step can call no tool, so a turn that reaches it
// still ends in an answer rather than on a tool call.
const MAX_CHAT_STEPS = 20;

// The most one model call in a turn may write. Thinking spends it before the
// reply does, so a model that reasons gets room for a high effort level and
// an answer after it. Each such model takes the larger cap or is held to its
// own by its provider; an API may refuse a cap above a model's maximum, so
// any other model keeps the smaller one.
const OUTPUT_TOKENS = 16_384;
const REASONING_OUTPUT_TOKENS = 64_000;

// What one list, search or file's links may hold, in characters, and how
// many lines a search shows, each held to a line. A read is never cut: the
// copilot proposes a file's whole new text, so it reads the whole of one.
const CHAT_ANSWER_LIMIT = 20_000;
const CHAT_SEARCH_MATCHES = 50;
const CHAT_LINE_CHARS = 200;

// How many thumbnails one look at a gallery sends, and one turn at most.
// Each rides along with every later step of the turn, and a provider may
// refuse a request carrying more than 100 images.
const GALLERY_LOOK_IMAGES = 20;
const GALLERY_TURN_IMAGES = 40;

// Asks for a thumbnail at low detail, a flat charge per image, of the one
// provider that takes it per image. Another sets a resolution for a whole
// request only, which would blur a full image looked at in the same turn.
const LOW_DETAIL = { openai: { imageDetail: "low" } };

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

/** What the editor's center pane is showing, down to no file at all. The
 * copilot's context and tools key off this rather than a bare file path, so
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
  | { view: "pdf"; filePath: string; path?: string }
  | { view: "applet"; filePath: string; path?: string }
  | { view: "flow"; filePath: string; path?: string; node?: string }
  | { view: "table"; filePath: string; path?: string }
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
function skillShown(spaceRoot: string, view: EditorContext, skills: readonly CopilotSkill[]): EditorContext {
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

/** What the copilot may do with an entry, by its address: whatever the mode
 * allows in the space, and in a library what that library allows here. A
 * library this computer hasn't located, or whose folder is gone, gives
 * none. */
function copilotAccessOf(rows: readonly LibraryRow[], address: string): CopilotAccess | "space" {
  const row = libraryRowOf(rows, address);
  if (row === null) return "space";
  return row === undefined || row.missing ? "none" : row.copilot;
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

// A Flow or Table pane holds its file in memory and writes the whole
// of it back on its next save, so a write under one would turn that save
// into a conflict.
function isPaneBackedView(context: EditorContext): context is Extract<EditorContext, { view: "flow" | "table" }> {
  return context.view === "flow" || context.view === "table";
}

// A change to an open Flow or Table reaches its pane instead, merged with
// the user's edits there.
function refusesChat(context: EditorContext, mode: ChatMode): boolean {
  return isPaneBackedView(context) && mode === "viewing";
}

// Editing's one exception, in its prompt's, its tools' and their results' words.
const RULES_WAIT =
  "A change to your instructions, an `AGENTS.md` or a skill, waits for the user to accept it in " +
  "Editing too, and so does a change that needs one: nothing is written until they do.";

function openPaneEdit(view: "flow" | "table", mode: ChatMode): string {
  const surface = view === "flow" ? "graph" : "Table";
  const lands =
    mode !== "editing"
      ? `the change is drawn on the user's ${surface}, for them to accept or reject whole`
      : view === "flow"
        ? "the change lands on the user's graph as one step they can undo"
        : "the change lands on the user's Table, and they can undo it";
  const known =
    view === "table"
      ? " Keep each row's `data-id` and each column's `data-field` as they are, since the Table knows its " +
        "rows and columns by them; a new row needs no `data-id`."
      : "";
  return (
    `To change it, read its file whole and give propose_edit_file the whole new file: ${lands}, and a ` +
    `${view === "flow" ? "value" : "cell"} they've changed since you read it stays theirs.${known} Its name, ` +
    "metadata and format version can't be changed while it's open."
  );
}

// What an open Flow's or Table's pane saves from its own copy, so a change
// to it from chat would be lost: the name, metadata and format version, and
// a Table's column ids, which the pane changes only after rewriting the
// Flows that name them. A column whose cells reappear under a new id, or
// whose label does, had its id changed.
function heldByPane(relative: string, before: string, after: string): string[] {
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
    const kept = new Set(wants.columns.map((column) => column.id));
    const old = new Set(was.columns.map((column) => column.id));
    const added = wants.columns.filter((column) => !old.has(column.id));
    const rows = was.rows.flatMap((row) => {
      const now = row.id && rowWithId(was.rows, row.id) === row ? rowWithId(wants.rows, row.id) : undefined;
      return now ? [[row, now] as const] : [];
    });
    for (const column of was.columns.filter((each) => !kept.has(each.id))) {
      const moved = (to: TableColumn) =>
        rows.some(([row]) => (row.values[column.id] ?? "") !== "") &&
        rows.every(([row, now]) => (row.values[column.id] ?? "") === (now.values[to.id] ?? ""));
      if (added.some((to) => to.label === column.label || moved(to))) {
        held.push(`the \`${column.id}\` column's id (its \`data-field\`)`);
      }
    }
  }
  return held.filter(Boolean);
}

// How much of a selection is quoted into the prompt before only its range
// is named. A user who selects a whole chapter shouldn't spend the turn's
// budget re-sending it: the model can pull back exactly those lines through
// read_current_document once it knows the selection matters.
const MAX_INLINE_SELECTION_CHARS = 2000;

/** A file's lines, split the way CodeMirror splits them (see
 * web/services/documents.ts), so a CRLF file numbers here exactly as it
 * does in the editor a line number came from. */
function fileLines(content: string): string[] {
  return content.split(/\r\n?|\n/);
}

/** One inclusive, 1-based line range of a file's text. */
function sliceLines(content: string, startLine: number, endLine: number): string {
  return fileLines(content)
    .slice(startLine - 1, endLine)
    .join("\n");
}

/** The text a selected range covers and the whole lines it spans, or
 * undefined when the range doesn't fit the file. */
function sliceRange(content: string, range: SelectedRange): { text: string; lines: string[] } | undefined {
  const lines = fileLines(content).slice(range.startLine - 1, range.endLine);
  const last = lines.at(-1);
  if (last === undefined || lines.length !== range.endLine - range.startLine + 1) return undefined;
  if (range.startColumn > lines[0].length + 1 || range.endColumn > last.length + 1) return undefined;
  const spanned = lines.join("\n");
  return { text: spanned.slice(range.startColumn - 1, spanned.length - last.length + range.endColumn - 1), lines };
}

/** What the user has highlighted, named by its `path:line:column` range
 * and quoted while it's short. A part of one line comes with that whole
 * line while both fit, so the model sees the words in place. The quote is
 * what tells it which words: a model can't count its way to a column.
 *
 * The hedge at the end is load-bearing: a selection is often left over from
 * reading, and without it a model treats every stray highlight as the thing
 * being asked about.
 *
 * Undefined when the range no longer matches the file — it was measured in
 * the browser, against a save that has since landed. */
function describeSelection(
  content: string,
  relativePath: string,
  range: SelectedRange,
  read = `read_current_document with startLine ${range.startLine} and endLine ${range.endLine}`,
): string | undefined {
  const selected = sliceRange(content, range);
  if (!selected || selected.text.trim() === "") return undefined;

  const { text, lines } = selected;
  const reference = `\`${relativePath}:${formatSelectedRange(range)}\``;
  const hedge = "This may or may not be what they're asking about.";
  if (text.length > MAX_INLINE_SELECTION_CHARS) {
    return `The user has ${reference} selected, too much to quote here. Call ${read} to read the lines it spans. ${hedge}`;
  }
  const parts = [`The user has ${reference} selected:\n\n\`\`\`\n${text}\n\`\`\``];
  const [line] = lines;
  if (lines.length === 1 && line !== text && line.length + text.length <= MAX_INLINE_SELECTION_CHARS) {
    parts.push(`It's part of line ${range.startLine}:\n\n\`\`\`\n${line}\n\`\`\``);
  }
  return [...parts, hedge].join("\n\n");
}

// An Applet node's rules sit in protocol.md's Applet nodes, the one type the
// node catalog leaves out; every other type's sit under its own id.
function specSectionOf(type: string): string {
  return type === "applet" ? "applet-nodes" : type;
}

/** The wires into and out of one node, each named by the ports it joins. */
function describeWires(edges: readonly FlowEdgeInstance[], nodeId: string): string {
  const into = edges
    .filter((edge) => edge.target === nodeId)
    .map((edge) => `\`${edge.source}.${edge.sourcePort}\` → \`${edge.targetPort}\``);
  const out = edges
    .filter((edge) => edge.source === nodeId)
    .map((edge) => `\`${edge.sourcePort}\` → \`${edge.target}.${edge.targetPort}\``);
  if (into.length === 0 && out.length === 0) return "It has no wires.";
  return [
    into.length > 0 ? `Wired in: ${into.join(", ")}.` : "Nothing is wired in.",
    out.length > 0 ? `Wired out: ${out.join(", ")}.` : "Nothing is wired out.",
  ].join(" ");
}

/** The node the user has selected on a Flow's canvas, quoted from the
 * saved file with its wires and hedged as a text selection is. Its layout
 * and styling are left out.
 *
 * Undefined when the saved Flow has no such node: the save that added it
 * failed, or the file isn't a Flow that reads. */
function describeSelectedNode(content: string, nodeId: string): string | undefined {
  const graph = parseFlowFile(content)?.graph;
  const node = graph?.nodes.find((each) => each.id === nodeId);
  if (!graph || !node) return undefined;

  const { position, size, color, buttonIcon, collapsed, appModeOrder, appModeSize, ...kept } = node;
  const definition = FLOW_NODE_REGISTRY[node.type];
  const named = definition
    ? `The user has selected the ${definition.label} node \`${node.id}\` in the graph` +
      (node.label ? `, labelled "${node.label}"` : "")
    : `The user has selected the node \`${node.id}\` in the graph, of type \`${node.type}\`, which this ` +
      "version of Pragma doesn't have";
  const quoted = JSON.stringify(kept);
  const parts = [
    quoted.length > MAX_INLINE_SELECTION_CHARS
      ? `${named}. It's too long to quote here: read it in the Flow's file with read_space_file when the ` +
        "answer needs it."
      : `${named}:\n\n\`\`\`json\n${quoted}\n\`\`\``,
    describeWires(graph.edges, node.id),
  ];
  if (definition) parts.push(`Its type's rules are in the spec section \`${specSectionOf(node.type)}\`.`);
  return [...parts, "This may or may not be what they're asking about."].join("\n\n");
}

/** Describes the folder a gallery shows, for the copilot: its entries in
 * the folder's own order, each with its description where the folder keeps
 * a manual order, so the copilot's picture of "what's showing" matches what
 * the user is looking at. A private document is left out, as it is from
 * every tree a model is handed.
 *
 * A library's folder, under the library's `rootDir`, keeps no order. */
// A folder's entries as the copilot is told them: the folder's own order,
// private files left out. A gallery look numbers them the same way, so a
// position it gives is the one in this listing.
async function folderEntries(rootDir: string, dirPath: string, library = false) {
  return filterPrivateNodes(
    rootDir,
    await buildTree(dirPath, rootDir, library ? "library" : "space", { depth: 1, ...(library ? {} : spaceListing()) }),
  );
}

async function describeFolder(rootDir: string, dirPath: string, library = false): Promise<string> {
  const entries = await folderEntries(rootDir, dirPath, library);
  if (entries.length === 0) return "The folder is empty.";
  if (library) return `Its entries are: ${entries.map((node) => node.name).join(", ")}.`;
  if (readStructure(dirPath)) {
    const listed = entries
      .map((node, index) => `${index + 1}. \`${node.name}\`${node.description ? `: ${node.description}` : ""}`)
      .join("\n");
    return `It keeps a manual order (\`_structure.json\`); its entries, in order, are:\n${listed}`;
  }
  const names = entries.map((node) => node.name).join(", ");
  return `It has no \`_structure.json\`, so its entries come in the folder's own order: ${names}.`;
}

/** One entry a gallery look names: its line, and its thumbnail when it has one. */
type GalleryItem = { text: string; image?: { mediaType: string; data: Uint8Array } };

// A clip's length as the player shows it: 0:05, 1:02:03.
function clipLength(seconds: number): string {
  const whole = Math.round(seconds);
  const pad = (n: number) => String(n).padStart(2, "0");
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60)];
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

function describeThumbnail(kind: "image" | "video", { width, height, duration }: ThumbnailFacts): string {
  return kind === "video" && duration !== undefined
    ? `video, ${width} × ${height}, ${clipLength(duration)}`
    : `${kind}, ${width} × ${height}`;
}

/** A look at a space gallery from position `from`: the next images and clips,
 * each with the thumbnail the gallery made of it, sending at most `room`.
 * One with no thumbnail yet is named as not seen, so the model doesn't take
 * the gap for the folder's end. */
async function lookAtGallery(
  folder: ResolvedRootedPath,
  store: ThumbnailStore,
  from: number,
  room: number,
): Promise<GalleryItem[]> {
  const turnLimit =
    `That's the ${GALLERY_TURN_IMAGES} thumbnails one turn may see. Answer from those; the rest can be ` +
    "seen in a later turn.";
  if (room <= 0) return [{ text: turnLimit }];
  const entries = await folderEntries(folder.rootDir, folder.filePath);
  const items: GalleryItem[] = [];
  let walked = 0;
  let sent = 0;
  for (let index = from - 1; index < entries.length; index++) {
    const node = entries[index];
    if (node.type !== "file") continue;
    const file = contentFiles.path(folder.filePath, node.name);
    const named = `${index + 1}. \`${formatWithinRoot(folder, file)}\``;
    const kind = thumbnailKindForPath(node.name);
    if (!kind) {
      if (imageMediaTypeForPath(node.name)) {
        items.push({ text: `${named}: a vector image; read_space_file reads its source.` });
      } else if (isCanvasFile(node.name)) {
        items.push({ text: `${named}: a canvas, not seen here; look_at_image sees its flattened picture.` });
      }
      continue;
    }
    if (sent === room) return [...items, { text: turnLimit }];
    if (walked === GALLERY_LOOK_IMAGES) {
      const next = `More follow: call look_at_gallery with from ${index + 1} for the next ${GALLERY_LOOK_IMAGES}.`;
      return [...items, { text: next }];
    }
    walked++;
    const stats = await contentFiles.stat(file).catch(() => undefined);
    if (!stats) continue;
    const key = { root: folder.rootDir, file, version: fileVersion(stats) };
    const facts = await store.facts(key);
    const data = facts && facts.thumbnail !== false ? await store.read(key) : undefined;
    const mediaType = data && thumbnailMediaType(data);
    if (!facts) {
      items.push({ text: `${named}: ${kind}, not seen: it has no thumbnail until the gallery shows its tile.` });
    } else if (!data || !mediaType) {
      items.push({ text: `${named}: ${describeThumbnail(kind, facts)}, not seen: the browser couldn't draw it.` });
    } else {
      items.push({ text: `${named}: ${describeThumbnail(kind, facts)}`, image: { mediaType, data } });
      sent++;
    }
  }
  return items.length > 0 ? items : [{ text: `There are no images or clips from position ${from} on.` }];
}

/** The tab the user's other editor group shows. Named, never quoted: the
 * model reads it when a question needs it, as it reads the focused document,
 * so a private one is named as private and never read. */
async function describeBeside(
  spaceRoot: string,
  beside: EditorContext,
  linkTo: LinkTo,
  mode: ChatMode,
): Promise<string | undefined> {
  if (beside.view === "none") return undefined;
  const relative = addressOf(spaceRoot, beside);
  const named = `\`${relative || "."}\``;
  const surface = {
    document: `the document ${named}`,
    folder: `the folder ${named} in the gallery`,
    image: `the image ${named}`,
    video: `the video ${named}, which you can't read`,
    pdf: `the PDF ${named}, ${PDF_UNREAD}`,
    applet: `the applet ${named}, running`,
    flow: `the Flow ${named} as its node graph`,
    table: `the Table ${named} as rows and columns`,
    canvas: `the canvas ${named}`,
  }[beside.view];
  const sentences = [
    `The user's other editor group shows ${surface}.${itsLink(linkTo, relative, beside.view === "folder")}`,
  ];
  if (beside.view === "image") sentences.push(howToSee(beside));
  if (beside.view === "canvas") sentences.push(await howToSeeCanvas(beside.filePath, relative), CANVAS_HELD);
  const hidden = beside.view === "document" || beside.view === "applet" || isPaneBackedView(beside);
  const isPrivate = hidden && (await isPrivateFile(beside.filePath));
  if (hidden) {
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

// What a library's file is to the copilot, said where the file is named;
// nothing for a file in the space.
function libraryNote(rows: readonly LibraryRow[], address: string): string {
  const access = copilotAccessOf(rows, address);
  if (access === "space" || access === "none") return "";
  const label = libraryRowOf(rows, address)?.label;
  return access === "read-write"
    ? ` It's in the library "${label}", where you may read and change files.`
    : ` It's in the library "${label}", which you may read but not change.`;
}

/** The libraries the space declares and what the copilot may do in each, so
 * it names them by address and can say how to open one up to it. */
function describeLibraries(rows: readonly LibraryRow[], linkTo: LinkTo, changes: boolean): string | undefined {
  if (rows.length === 0) return undefined;
  const lines = rows.map((row) => {
    const named = `- \`lib:${row.id}/\` "${row.label}"${row.description ? `: ${row.description}` : ""}.`;
    const link = itsLink(linkTo, `lib:${row.id}`, true);
    if (row.path === undefined) return `${named} It isn't on this computer, so nothing in it can be read.`;
    if (row.missing) return `${named} Its folder can't be reached right now.`;
    if (row.copilot === "read-write") return `${named} You may read it and change its files.${link}`;
    if (row.copilot === "read-only") return `${named} You may read it, but not change it.${link}`;
    return `${named} You may not see it: the user can let you in the library's Properties, under Copilot.`;
  });
  const writable = changes && rows.some((row) => row.copilot === "read-write" && !row.missing);
  return [
    "## Libraries",
    "",
    "Folders the space declares besides its own, each named by its address. Read one you may see with the " +
      "tools that read the space, passing its address, `lib:<id>/`, or a path inside it." +
      (writable
        ? " propose_create_document and propose_edit_file take a library's paths where you may change it. A " +
          "change in a library past this chat's own folder waits for the user, in Editing too, unless they've " +
          "let this chat change that folder: propose it all the same, and say in your reply that it waits."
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

// The rules each scope around a chat's gives, outermost first, past the
// space root's own, which every chat reads: a library chat's start at its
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

// The rules around each of `folders` in turn, each scope's once.
async function rulesAround(spaceRoot: string, folders: readonly string[]): Promise<ScopeRules[]> {
  const all: ScopeRules[] = [];
  for (const folder of folders) {
    for (const rules of await scopeRules(spaceRoot, folder)) {
      if (!all.some((each) => addressKey(each.folder) === addressKey(rules.folder))) all.push(rules);
    }
  }
  return all;
}

/** Assembles the copilot's orientation: what's open in the editor, the
 * operating rules of the space and of each scope around the chat's folders
 * (their AGENTS.md), the nearest project README and the space's libraries. This lets the copilot answer "what project is this"
 * without first guessing it should go looking.
 *
 * A library's file has no project around it. Each module's context source
 * adds its own section after the README. A pane outside the chat's folders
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
  skills: readonly CopilotSkill[],
  scopedRules: readonly ScopeRules[],
  outside: (address: string) => boolean,
): Promise<string> {
  const sections: string[] = [];
  let startDir: string;
  const paneMode = (view: EditorContext): ChatMode =>
    mode === "editing" && view.view !== "none" && outside(addressOf(spaceRoot, view)) ? "suggesting" : mode;
  // A library's file places the turn nowhere in the space.
  const placed = (address: string, dir: string) => (isLibraryPath(address) ? spaceRoot : dir);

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
    startDir = placed(address, path.dirname(context.filePath));
  } else if (context.view === "folder") {
    const address = addressOf(spaceRoot, context);
    const library = libraryRowOf(libraries, address);
    const description = library?.path
      ? await describeFolder(library.path, context.dirPath, true)
      : await describeFolder(spaceRoot, context.dirPath);
    sections.push(
      `The user is currently viewing the folder \`${address || "."}\` in the gallery, as tiles or cards, ` +
        `not a single document — there is no "current document" open, so read_current_document and ` +
        `edit_current_document aren't available this turn.${itsLink(linkTo, address, true)} ${description}` +
        libraryNote(libraries, address),
    );
    startDir = placed(address, context.dirPath);
  } else if (context.view === "image" || context.view === "video" || context.view === "pdf") {
    const address = addressOf(spaceRoot, context);
    const surface =
      context.view === "image"
        ? `the image \`${address}\` open in a read-only preview`
        : context.view === "video"
          ? `the video \`${address}\` open in a player`
          : `the PDF \`${address}\` open in a read-only viewer, ${PDF_UNREAD}`;
    sections.push(
      `The user currently has ${surface}, not a text ` +
        `document — there is no "current document" open, so read_current_document and ` +
        `edit_current_document aren't available this turn.${itsLink(linkTo, address)}` +
        (context.view === "image" ? ` ${howToSee(context)}` : "") +
        libraryNote(libraries, address),
    );
    startDir = placed(address, path.dirname(context.filePath));
  } else if (context.view === "canvas") {
    const address = addressOf(spaceRoot, context);
    sections.push(
      `The user currently has the canvas \`${address}\` open in its editor, not a text document: there is no ` +
        `"current document" open, so read_current_document and edit_current_document aren't available this ` +
        `turn.${itsLink(linkTo, address)} ${await howToSeeCanvas(context.filePath, address)} ${CANVAS_HELD}` +
        libraryNote(libraries, address),
    );
    startDir = placed(address, path.dirname(context.filePath));
  } else if (isPaneBackedView(context)) {
    const address = addressOf(spaceRoot, context);
    const surface =
      context.view === "flow"
        ? `the Flow \`${address}\` open as its node graph`
        : `the Table \`${address}\` open as rows and columns`;
    const read = openDocumentIsPrivate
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
    // Without this the model reads the Flow's file and guesses at why it
    // failed. A private Flow's runs and a library's (which never run) aren't
    // in the log the model reads, and none are with the log off.
    const runs =
      context.view === "flow" &&
      !openDocumentIsPrivate &&
      !isLibraryPath(address) &&
      keepsGenerationLog(loadGlobalConfig())
        ? ` Its runs from the last 7 days are in the generation log, with each model call's prompt, values ` +
          `and reply and each failed node's error. When asked why it failed or gave what it gave, read them ` +
          `first with read_generations, passing flow \`${address}\`` +
          `${node && context.node ? ` and node \`${context.node}\` for the selected node's calls` : ""}.`
        : "";
    sections.push(
      `The user currently has ${surface} — not a text document — so there is no "current document" ` +
        `open, and read_current_document and edit_current_document aren't available this turn.` +
        `${itsLink(linkTo, address)} ${read} ${change}${runs}${libraryNote(libraries, address)}`,
    );
    if (node) sections.push(node);
    startDir = placed(address, path.dirname(context.filePath));
  } else if (context.view === "applet") {
    const address = addressOf(spaceRoot, context);
    sections.push(
      `The user currently has the applet \`${address}\` open, running in its own sandboxed pane — not ` +
        `a text document — there is no "current document" open, so read_current_document and ` +
        `edit_current_document aren't available this turn.${itsLink(linkTo, address)}`,
    );
    startDir = placed(address, path.dirname(context.filePath));
  } else {
    sections.push(
      `The user has no file open in the editor right now — there is no "current document", so ` +
        `read_current_document and edit_current_document aren't available this turn.`,
    );
    startDir = spaceRoot;
  }

  if (selected) sections.push(await describeSelectedFile(selected, linkTo));

  const besideDescription = beside && (await describeBeside(spaceRoot, beside, linkTo, paneMode(beside)));
  if (besideDescription) sections.push(besideDescription);

  const rules = await readSpaceRulesFile(spaceRoot);
  if (rules) sections.push(`## This space's operating rules (AGENTS.md)\n\n${rules}`);
  for (const scoped of scopedRules) {
    sections.push(
      `## Operating rules for \`${scoped.folder}\` (${scoped.path})\n\n` +
        `The folder \`${scoped.folder}\` gives rules of its own.${itsLink(linkTo, scoped.folder, true)} ` +
        `They apply inside it, and win over the rules above where the two differ.\n\n${scoped.content}`,
    );
  }

  const readme = await findNearestReadme(spaceRoot, startDir);
  if (readme) {
    sections.push(`## Project context (${readme.path})\n\n${readme.content}`);
  }

  const typed = propertyTypesSection(spaceRoot, context.view === "none" ? "" : addressOf(spaceRoot, context));
  if (typed) sections.push(typed);

  const libraryList = describeLibraries(libraries, linkTo, mode !== "viewing");
  if (libraryList) sections.push(libraryList);

  if (skills.length > 0) sections.push(`## Skills\n\n${skillsSection(skills, CONTEXT_SECTION_LIMIT)}`);

  for (const section of (await contextSources?.sections(spaceRoot, startDir)) ?? []) {
    sections.push(`## ${section.title}\n\n${section.body}`);
  }

  return sections.join("\n\n");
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
  described: Array<{ name: string; server: string; description?: string }>,
  failures: Array<{ server: string; message: string }>,
  readOnly: boolean,
): string {
  if (described.length === 0 && failures.length === 0) return "";
  const lines = [
    "",
    "",
    "## External tools (MCP servers the user connected)",
    "",
    "Tools named `mcp_<server>_<tool>` come from MCP servers the user configured, not from Pragma. " +
      "They run outside the space with whatever access that server has, and their effects are immediate — " +
      "there is no confirm card — so say what you're about to do with one before calling it, and never " +
      "pass the contents of a space file to one unless the user asked for exactly that." +
      (readOnly ? " In Viewing mode only the tools that say they change nothing are offered." : ""),
  ];
  const byServer = new Map<string, string[]>();
  for (const tool of described) {
    const entry = `- \`${tool.name}\`${tool.description ? `: ${tool.description}` : ""}`;
    byServer.set(tool.server, [...(byServer.get(tool.server) ?? []), entry]);
  }
  for (const [server, entries] of byServer) lines.push("", `Server \`${server}\`:`, ...entries);
  for (const failure of failures) {
    lines.push(
      "",
      `Server \`${failure.server}\` couldn't be reached this turn (${failure.message}); its tools are unavailable.`,
    );
  }
  return lines.join("\n");
}

/** The copilot's external tool sources for one turn: every MCP server
 * switched on for the copilot, plus an injectable connector so the loop's
 * handling of them is testable without a server. */
export interface ExternalTools {
  servers: ResolvedMcpServer[];
  connect?: McpConnector;
}

/** How one turn runs: the model's effort, what the copilot may change
 * (absent is "suggesting"), the folder whose chat it is (absent is the
 * space's) and the folders the user let it change besides, what the other
 * editor group shows, the file the focused pane points at, the chat's images
 * and added pictures, what this turn adds and the text of each text file. */
/** What a turn's model calls came to: its steps, the tokens they took in
 * and wrote, and why the last one stopped. */
export interface TurnCounts {
  steps: number;
  input: number;
  output: number;
  finish?: string;
}

export interface ChatTurn {
  sandbox?: AssistantTurn;
  effort?: EffortLevel;
  mode?: ChatMode;
  scope?: string;
  allowed?: readonly string[];
  beside?: EditorContext;
  selected?: SelectedFile;
  chatImages?: ChatImages;
  addedPictures?: readonly string[];
  attached?: readonly ChatAttachment[];
  fileText?: (name: string) => string | undefined;
  /** The chat's web pages; without them the copilot reads none. */
  pages?: ChatPages;
  /** Told what the turn's calls came to, once its model has answered. */
  counted?: (counts: TurnCounts) => void;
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
  const servers = turn.sandbox ? [] : resolveMcpServers(loadGlobalConfig()).filter((server) => server.copilot);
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
    effort,
    mode = "suggesting",
    scope = "",
    allowed: allowances = [],
    beside: shownBeside,
    selected,
    chatImages,
    addedPictures = [],
    attached = [],
    fileText = () => undefined,
    pages,
    counted,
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
    ? ` ${sandbox ? "Flows and Tables" : "Flows, Tables and Applets"} have exact file formats: read the kind's section with ` +
      "read_pragma_spec, and for a Flow the section of each node type it uses, before proposing or " +
      "describing a change to one, rather than inferring the format from an existing file."
    : "";

  if (sandbox) {
    const opened = shown.view === "document" || isPaneBackedView(shown) ? addressOf(spaceRoot, shown) : undefined;
    return sandbox.run({ message, mode, opened }, async (instructions, tools, signal, readable, current) => {
      const [rules, scoped] = await withoutContentView(() =>
        Promise.all([
          readSpaceRulesFile(spaceRoot),
          rulesAround(
            spaceRoot,
            [scope, ...allowances].filter((folder) => readable.some((root) => isWithinAddress(root, folder))),
          ),
        ]),
      );
      let selection: string | undefined;
      if (current && shown.view === "document" && shown.selection) {
        selection = describeSelection(current.content, current.path, shown.selection, "read_space_file");
      }
      if (current && shown.view === "flow" && shown.node) {
        selection = describeSelectedNode(current.content, shown.node);
      }
      const prompt = [
        instructions,
        systemSpec.trim(),
        current && `Open ${shown.view === "flow" ? "Flow" : "document"}: ${JSON.stringify(current.path)}.`,
        selection,
        rules && `Space instructions\n${rules}`,
        ...scoped.map((rule) => `Instructions for ${JSON.stringify(rule.folder)}\n${rule.content}`),
      ]
        .filter(Boolean)
        .join("\n\n");
      return streamReply(prompt, { ...tools, ...specTools }, [...history, { role: "user", content: message }], signal);
    });
  }

  // Viewing hands the model no tool that changes a file; Editing words the
  // same tools as changes already made, since the client applies them as the
  // reply arrives.
  const changes = mode !== "viewing";
  const editing = mode === "editing";
  const trusted = spaceTrust(loadGlobalConfig(), spaceRoot) === true;
  const skills = await copilotSkills(spaceRoot, trusted);
  const context = skillShown(spaceRoot, shown, skills);
  const beside = shownBeside && skillShown(spaceRoot, shownBeside, skills);
  // A library reaches the model only as far as it lets the copilot here,
  // read once a turn: the route already left out one it may not see.
  const libraries = libraryRows(spaceRoot).libraries;
  const mayChange = (address: string) => {
    const access = copilotAccessOf(libraries, address);
    return access === "space" || access === "read-write";
  };
  // A chat changes what its scope's folder holds, a scope inside it
  // included, and what the folders the user let it change hold. A
  // library's Copilot setting caps every chat, an allowance there included.
  const libraryChat = isLibraryPath(scope);
  if (libraryChat && copilotAccessOf(libraries, scope) === "none") {
    throw new Error("The copilot can't see this library: its Copilot setting, in its Properties, is None.");
  }
  const allowed = allowances.filter(mayChange);
  const inScope = (address: string) =>
    [scope, ...allowed].some((folder) => isWithinAddress(addressKey(folder), addressKey(address)));
  // A change past those folders is staged anyway, in the space or a library
  // it may change, marked with the scope it falls in: it waits for the
  // user, who alone may allow it.
  const outsideOf = (address: string): string | undefined =>
    mayChange(address) && !inScope(address) ? rootedScopeOf(rootScopesOnDisk(spaceRoot, address), address) : undefined;
  // What the panes on screen hold: a Flow or Table takes a change there,
  // but in Viewing.
  const onScreen = [context, ...(beside ? [beside] : [])].filter(isPaneBackedView);
  const heldByPanes = [
    ...onScreen.filter((view) => refusesChat(view, mode)).map((view) => view.filePath),
    ...[context, ...(beside ? [beside] : [])].flatMap((view) => (view.view === "canvas" ? [view.filePath] : [])),
  ];
  const inPanes = onScreen.filter((view) => !refusesChat(view, mode)).map((view) => view.filePath);
  const staged = createStagedChanges();
  // Whether the change staged for `target` is written as the reply arrives,
  // by the rule the change card applies, over the turn as it stands.
  const waitsFor = (target: string) => {
    const turn = staged.ordered();
    const at = turn.findIndex((change) => addressKey(changeAddress(change)) === addressKey(target));
    return waitReasons(turn, mode === "editing" ? "editing" : "suggesting")[at];
  };
  const writesNow = (target: string): boolean => editing && waitsFor(target) === undefined;
  // The rules of the scopes around the chat's folders, which the prompt
  // carries, and so every folder whose rules the model has been told.
  const promptRules = await rulesAround(spaceRoot, [scope, ...allowed]);
  const toldRules = new Set(promptRules.map((rules) => addressKey(rules.folder)));
  // Why the change staged for `target` waits. One outside the chat's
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
    const unread = (await scopeRules(spaceRoot, outside)).filter((rules) => !toldRules.has(addressKey(rules.folder)));
    for (const rules of unread) toldRules.add(addressKey(rules.folder));
    return (
      ` It's outside what this chat may change, in ${outside === "" ? "the space's own scope" : `the scope \`${outside}\``}, ` +
      `so it waits for the user${editing ? ", in Editing too" : ""}: they may accept it, and may let this chat ` +
      `change ${outside === "" ? "the whole space" : `\`${outside}\``} from now on. Say so in your reply.` +
      unread
        .map(
          (rules) =>
            `\n\nThe folder \`${rules.folder}\` gives rules of its own (${rules.path}), which apply inside it and ` +
            `win over the space's where the two differ:\n\n${rules.content}`,
        )
        .join("")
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
  // What an edit is based on: each file the model read whole this turn, as
  // it read it, by address, with the revision read before the text, so a
  // change landing after the read is refused at the write.
  const wholeReads = new Map<string, { content: string; revision: string }>();

  // Checked up front (not just inside read_current_document's own run
  // callback) because it also decides whether edit_current_document and the
  // system prompt's framing below are even offered — see docs/architecture.md's
  // Privacy section: a private open document must never reach this remote
  // model, not just refuse a read once asked.
  const openDocumentIsPrivate =
    context.view === "document" || isPaneBackedView(context) ? await isPrivateFile(context.filePath) : false;

  const documentTools: ToolSet = {};
  const openAddress = context.view === "none" ? undefined : addressOf(spaceRoot, context);
  // Whether the open document's own tools may change it: a library the
  // copilot may only read keeps them to reading.
  // Any chat may propose a change to a skill, which waits all the same.
  const openOutsideScope =
    changes && openAddress !== undefined && outsideOf(openAddress) !== undefined && !isSpaceSkillAddress(openAddress);
  const changesOpen = changes && openAddress !== undefined && mayChange(openAddress) && !openOutsideScope;
  if (context.view === "document" && !openDocumentIsPrivate) {
    const filePath = context.filePath;
    const relativePath = addressOf(spaceRoot, context);
    documentTools.read_current_document = tool({
      description:
        "Read the current text of the document the user has open. Omit both line numbers for " +
        "the whole document, or pass them to read just that range — 1-based and inclusive, " +
        "counting from the file's first line, the same numbers a selection is reported in.",
      inputSchema: z.object({
        startLine: z.number().int().min(1).optional().describe("First line to read, 1-based and inclusive"),
        endLine: z.number().int().min(1).optional().describe("Last line to read, 1-based and inclusive"),
      }),
      // Goes through the shared space reader — the same doorway
      // search_space_files/read_space_file and actions use — rather than a raw
      // fs read, so this stays safe even if the tool-omission gate above this
      // block ever changes; see docs/architecture.md's Privacy section.
      execute: async ({ startLine, endLine }) => {
        const revision = await readRevision(filePath);
        const content = await readAddressed(spaceRoot, relativePath);
        if (startLine === undefined && endLine === undefined) {
          wholeReads.set(addressKey(relativePath), { content, revision });
          return content;
        }
        // Named rather than returned empty: a range past the end of a file
        // the user has since shortened would otherwise read as an empty
        // document, which the model would happily "restore".
        return (
          sliceLines(content, startLine ?? 1, endLine ?? Number.MAX_SAFE_INTEGER) ||
          "That line range is past the end of the document."
        );
      },
    });
    if (changesOpen) {
      const editsOpen = editing && !isCopilotRulesFile(relativePath);
      documentTools.edit_current_document = tool({
        description:
          (editsOpen
            ? "Replace the text of the whole document the user has open. The changes are applied in " +
              "the user's editor as soon as you call this, and they can undo them."
            : "Propose new text for the whole document the user has open. This writes nothing: the " +
              "changes are shown in the user's editor, where they accept or reject each one, and " +
              "read_current_document returns the old text until they do.") +
          " Always read the whole " +
          "document first — read_current_document with no line numbers — so your edit is based on " +
          "its current contents: what you pass here replaces the entire file, so a reply built from " +
          "only a line range would delete everything outside it. An edit before you've read it whole " +
          "this turn is refused. A Flow, Table, Class or Applet is " +
          `checked first: if this answers with problems, nothing was ${editing ? "changed" : "proposed"}, so fix them and call it ` +
          "again. Call it once, with every change in it: calling it again replaces the earlier edit.",
        inputSchema: z.object({
          newContent: z.string().describe("The complete new text of the document"),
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

  // An image reaches the model only through this tool: one the user has on
  // screen, for the turn that asks, since history carries text alone. A
  // provider whose tool results carry text only gets it in a message after.
  // A canvas in the space on screen counts as its picture.
  const onScreenImages: ShownPicture[] = [context, ...(beside ? [beside] : [])].flatMap((view) => {
    if (view.view === "image") return rasterImageMediaTypeForPath(view.filePath) ? [view] : [];
    if (view.view !== "canvas") return [];
    const address = addressOf(spaceRoot, view);
    return isSpaceCanvas(address) ? [{ filePath: view.filePath, path: address }] : [];
  });
  if (
    selectedOnDisk &&
    !selectedOnDisk.folder &&
    (rasterImageMediaTypeForPath(selectedOnDisk.filePath) || isSpaceCanvas(selectedOnDisk.path))
  ) {
    onScreenImages.push({ filePath: selectedOnDisk.filePath, path: selectedOnDisk.path });
  }
  // A gallery of the space shows its folder's images: each counts as on
  // screen for look_at_image, and look_at_gallery shows their thumbnails.
  const gallery =
    context.view === "folder" && !isLibraryPath(addressOf(spaceRoot, context))
      ? resolveRootedPath(spaceRoot, addressOf(spaceRoot, context), "read")
      : undefined;
  const inGallery = (filePath: string): ShownPicture | undefined =>
    gallery &&
    path.dirname(filePath) === gallery.filePath &&
    (rasterImageMediaTypeForPath(filePath) || isCanvasFile(filePath))
      ? { filePath, path: formatWithinRoot(gallery, filePath) }
      : undefined;
  // A canvas reaches the model as its flattened picture, drawn only from
  // images the copilot may see: a layer from a library set to None refuses
  // the whole picture, which would show that library's pixels.
  const canvasForModel = async (address: string): Promise<InlinePicture> => {
    const allow = (layer: CanvasLayerRead) => {
      if (copilotAccessOf(libraries, layer.path) !== "none") return;
      throw new Error(`its layer "${layer.name}" draws from a library the copilot can't see`);
    };
    const drawn = await drawCanvasFor(spaceRoot, address, allow, canvasPictures).catch((error: Error) => {
      throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new Error("it isn't there") : error;
    });
    if (!drawn) throw new Error("this version of Pragma can't read it as a canvas");
    return inlinePicture({ mediaType: "image/png", data: drawn.data });
  };
  // Why a canvas can't be shown, to end a sentence of the caller's.
  const unshown = (error: Error) => error.message.replace(/\.$/, "");
  const pictureNamed = (address: string) => `${isSpaceCanvas(address) ? "canvas" : "image"} \`${address}\``;
  const lookedAt: string[] = [];
  let lookedAtGallery: ChatResponse["lookedAtGallery"];
  const imageTools: ToolSet = {};
  if (onScreenImages.length > 0 || gallery) {
    imageTools.look_at_image = tool({
      description:
        "See an image the user has on screen, or a canvas as its flattened picture, by the path it's named by " +
        "above. Each call " +
        "sends you the whole image, so call it only when the answer depends on what the image depicts: " +
        "never for what you're already told, such as its name or folder, nor for a task its content " +
        "doesn't change. You see it for this turn alone: for a later question about what it depicts, " +
        "look again." +
        (gallery ? " Every image in the gallery the user is viewing counts as on screen." : ""),
      inputSchema: z.object({
        path: z.string().describe("Path of an image or canvas the user has on screen, as it's named above"),
      }),
      execute: async (input) => {
        const { filePath } = resolveRootedPath(spaceRoot, input.path, "read");
        const shown = onScreenImages.find((view) => view.filePath === filePath) ?? inGallery(filePath);
        if (!shown) throw new Error(`\`${input.path}\` isn't an image or canvas the user has on screen.`);
        const picture = isSpaceCanvas(shown.path)
          ? await canvasForModel(shown.path).catch((error: Error) => {
              throw new Error(`The canvas \`${shown.path}\` can't be shown: ${unshown(error)}.`);
            })
          : await readRasterImage(spaceRoot, shown.path);
        const image = await pictureForModel(picture);
        if (!lookedAt.includes(shown.path)) lookedAt.push(shown.path);
        if (!imagesInToolResults) {
          imagesForNextStep.push({ caption: `The ${pictureNamed(shown.path)} you asked to look at:`, ...image });
        }
        return { path: shown.path, ...image };
      },
      toModelOutput: ({ output }) =>
        imagesInToolResults
          ? {
              type: "content",
              value: [
                { type: "text", text: `The ${pictureNamed(output.path)}:` },
                { type: "file", data: { type: "data", data: output.data }, mediaType: output.mediaType },
              ],
            }
          : { type: "text", value: `The ${pictureNamed(output.path)} follows, in the next message.` },
    });
  }

  // A gallery's images reach the model as the thumbnails the gallery made,
  // never the files, numbered as the folder's listing above is: this
  // install's sort stays the gallery's own (localSorts.ts).
  if (gallery && thumbnails) {
    const store = thumbnails;
    let sentThisTurn = 0;
    imageTools.look_at_gallery = tool({
      description:
        "See the images and clips in the gallery the user is viewing, as its thumbnails (at most 512 px), " +
        `${GALLERY_LOOK_IMAGES} at a time in the folder's order, each after its position and path. Call it ` +
        "only when the answer depends on what they depict, and then without asking first. One turn sees at " +
        `most ${GALLERY_TURN_IMAGES}. For one image in full detail, use look_at_image.`,
      inputSchema: z.object({
        from: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("The position to start from, as the folder's listing numbers its entries; 1 when omitted"),
      }),
      execute: async ({ from = 1 }) => {
        const items = await lookAtGallery(gallery, store, from, GALLERY_TURN_IMAGES - sentThisTurn);
        const seen = items.flatMap((item) => (item.image ? [{ caption: item.text, ...item.image }] : []));
        sentThisTurn += seen.length;
        if (sentThisTurn > 0) {
          lookedAtGallery = { folder: formatWithinRoot(gallery, gallery.filePath), images: sentThisTurn };
        }
        if (!imagesInToolResults) imagesForNextStep.push(...seen.map((image) => ({ ...image, low: true })));
        return items;
      },
      toModelOutput: ({ output }) => {
        const shown = output.filter((item) => item.image).length;
        if (!imagesInToolResults) {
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
  }

  // An image made in this chat is the chat's, not the space's, so it is
  // seen by the name the chat keeps it under rather than by a path.
  const lookedAtChatImages: string[] = [];
  const chatImageNames = chatImages?.names ?? [];
  if (chatImages && chatImageNames.length > 0) {
    const kept = chatImages;
    imageTools.look_at_chat_image = tool({
      description:
        "See an image generated in this chat, by the name it's kept under. Each call sends you the whole " +
        "image, so call it only when the answer depends on what the image depicts. You see it for this " +
        "turn alone: for a later question about what it depicts, look again.",
      inputSchema: z.object({
        name: z.enum(chatImageNames as [string, ...string[]]).describe("The image's name, as the chat's notes give it"),
      }),
      execute: async ({ name }) => {
        const keptImage = await kept.read(name);
        if (!keptImage) throw new Error(`This chat keeps no image named "${name}".`);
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

  // Registered here alone, never on the shared reader, which the look and
  // the agent API take whole.
  // A space skill's file read whole is what an edit to it is based on, as a
  // space file read whole is; a user skill is only read in Pragma.
  const keepSkillRead = (
    { folder, user }: CopilotSkill,
    file: string | undefined,
    whole: { content: string; revision: string } | undefined,
  ) => {
    if (whole && !user) wholeReads.set(addressKey(formatSkillAddress(folder, file ?? SKILL_FILE)), whole);
  };
  const changesSkills = changes && trusted;
  const usedSkills: string[] = [];
  const skillTools: ToolSet = {};
  if (skills.length > 0) {
    skillTools.read_skill = tool({
      description:
        "Read one of your skills: its SKILL.md and the list of its other files, or one of those " +
        "files by `file`. Read a skill before doing a task it describes.",
      inputSchema: z.object({
        skill: z
          .enum(skills.map((each) => each.folder) as [string, ...string[]])
          .describe("The skill's name, as the skills list gives it"),
        file: z.string().optional().describe("One of the skill's other files, by the path its list gives"),
      }),
      execute: async ({ skill, file }) => {
        const listed = skills.find((each) => each.folder === skill);
        if (!listed) return `There's no skill "${skill}".`;
        const answer = await readSkillForCopilot(spaceRoot, listed, file, CHAT_ANSWER_LIMIT);
        if (answer.read && !usedSkills.includes(skill)) usedSkills.push(skill);
        keepSkillRead(listed, file, answer.whole);
        return answer.text;
      },
    });
  }
  // A skill the user named with `/name` is read before the turn starts, so
  // the model never has to choose to read it.
  const namedReads: string[] = [];
  const named = skillsNamedIn(
    message,
    skills.map((each) => each.folder),
  );
  for (const folder of named) {
    const listed = skills.find((each) => each.folder === folder);
    if (!listed) continue;
    const answer = await readSkillForCopilot(spaceRoot, listed, undefined, CHAT_ANSWER_LIMIT);
    if (!answer.read) continue;
    usedSkills.push(folder);
    namedReads.push(answer.text);
    keepSkillRead(listed, undefined, answer.whole);
  }

  const linkTo = linksFrom(spaceRoot);
  const reader = createSpaceReader({
    spaceRoot,
    scope: "",
    where: "the space",
    limits: { answer: CHAT_ANSWER_LIMIT, matches: CHAT_SEARCH_MATCHES, line: CHAT_LINE_CHARS },
    folders: true,
    descriptions: true,
    linkTo,
    libraries: libraries.flatMap((row) =>
      row.copilot === "none" || row.missing || row.path === undefined
        ? []
        : [{ id: row.id, label: row.label, dir: row.path }],
    ),
  });
  // Said to a path in a library the copilot may read but not change.
  const readOnlyLibrary = (address: string) =>
    `The library "${libraryRowOf(libraries, address)?.label}" lets you read it, not change it: ` +
    "describe the change for the user to make instead.";
  const insideScope = scope === "" ? "" : "; one outside what this chat may change waits for the user";
  // Where a path leads, as the create route resolves it: what the scope
  // check measures, so no spelling of `..` or a separator passes for a path
  // inside the chat's folder.
  const resolvedAddress = (written: string) => {
    try {
      const resolved = resolveRootedPath(spaceRoot, written, "read");
      return formatWithinRoot(resolved, resolved.filePath);
    } catch {
      return undefined;
    }
  };
  const writesLibraries = changes && libraries.some((row) => row.copilot === "read-write" && !row.missing);

  // Where a path the model wrote leads, as an edit names it: the file, and
  // its address. Undefined for one no root holds.
  const editTarget = (written: string): { resolved: string; relative: string } | undefined => {
    try {
      if (copilotAccessOf(libraries, written) === "space") {
        const resolved = resolveWithinSpace(spaceRoot, written);
        return { resolved, relative: path.relative(spaceRoot, resolved).split(path.sep).join("/") };
      }
      const found = resolveRootedPath(spaceRoot, written.trim(), "read");
      return { resolved: found.filePath, relative: formatRootedPath(found.rooted) };
    } catch {
      return undefined;
    }
  };

  // A skill's file the model may read, by its address, answered as read_skill
  // answers; undefined for any other path, which the space reader answers.
  const readSkillAt = async (written: string): Promise<string | undefined> => {
    let parsed: ReturnType<typeof parseSkillAddress>;
    try {
      parsed = parseSkillAddress(written);
    } catch {
      return undefined;
    }
    const listed = skills.find((each) => each.folder === parsed.skill && each.user === parsed.user);
    if (!listed) return undefined;
    const file = parsed.path === "" || parsed.path === SKILL_FILE ? undefined : parsed.path;
    const answer = await readSkillForCopilot(spaceRoot, listed, file, CHAT_ANSWER_LIMIT);
    if (answer.read && !usedSkills.includes(listed.folder)) usedSkills.push(listed.folder);
    keepSkillRead(listed, file, answer.whole);
    return answer.text;
  };

  // A whole read through the space reader is what an edit to that file is
  // based on. Its revision is read before the text, so both must be of one
  // file: a read the reader found under another spelling records nothing.
  // The shared reader never takes a skill, so this tool alone does.
  const readerTools = reader.tools.map((each) =>
    each.name !== "read_space_file"
      ? each
      : {
          ...each,
          run: async (input: Record<string, unknown>) => {
            const written = String(input.path ?? "").trim();
            const skillText = isSkillAddress(written) ? await readSkillAt(written) : undefined;
            if (skillText !== undefined) return skillText;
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
        },
  );

  // Never writes anything itself — it only records the proposal so the
  // caller can render an Accept/Reject card, and the write goes through the
  // same /api/space/create the file tree's "New note" uses, once the user
  // clicks Accept, or as the reply arrives in the Editing mode they picked.
  // Either way the model can only ask; the user's client commits it.
  const proposeCreateDocumentTool = tool({
    description:
      (editing
        ? "Create a new file or directory in the space. It's created as your reply reaches the user, " +
          "who can undo it, which moves it to the Trash. Pass `content` when the new file should start " +
          `with text (scaffolding an \`.applet.html\`, say). ${RULES_WAIT} `
        : "Propose creating a new file or directory in the space. This creates nothing by itself: the " +
          "user reviews the turn's proposals once you reply, and an entry is created only if they " +
          "accept it. Pass `content` when the new file should start with text (scaffolding an " +
          "`.applet.html`, say) so the user sees it. ") +
      "Call it once for each file the request needs, one call at a time, a file before one that names " +
      "it, such as a Table before the Flow that writes to it; calling it again for the same path " +
      "replaces the earlier one. A file's folders are made with it, so propose a folder only to leave " +
      "it empty. A Flow, Table, " +
      `Class or Applet is checked first: if this answers with problems, nothing was ${editing ? "created" : "proposed"}, so ` +
      "fix them and call it again. " +
      (changesSkills
        ? "To add a skill, create `.agents/skills/<name>/SKILL.md`, whose frontmatter gives its `name`, the " +
          "folder's, and its `description`, what it does and when to use it; then any other Markdown files it " +
          "needs in that folder. "
        : "") +
      (editing
        ? "Once you've made every change, say in your reply what you created and why."
        : "Once you've proposed every change, say in your reply what you're proposing and why. Never " +
          "tell the user something was created until they've accepted it."),
    inputSchema: z.object({
      parentPath: z
        .string()
        .describe(
          (scope === ""
            ? 'Space-relative directory the new entry goes in ("" for the space root)'
            : `${libraryChat ? "`lib:<id>/…` or space-relative" : "Space-relative"} directory the new entry goes in${insideScope}`) +
            (writesLibraries && !libraryChat ? ", or `lib:<id>/…` for one in a library you may change" : "") +
            (changesSkills ? ", or `.agents/skills/<skill>` for a skill's Markdown file" : ""),
        ),
      name: z.string().describe('File or directory name, e.g. "aria.md" or "characters"'),
      type: z.enum(["file", "directory"]),
      content: z.string().optional().describe("Initial file contents. Omit for an empty file or a directory."),
    }),
    execute: async (input) => {
      const written = path.posix.join(input.parentPath.trim(), input.name.trim());
      if (isSpaceSkillAddress(`${written}/`)) return proposeSkillFile(written, input.type, input.content ?? "");
      const access = copilotAccessOf(libraries, input.parentPath);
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
      const parentPath = input.parentPath === "." ? "" : input.parentPath;
      const target = path.posix.join(parentPath, name);
      const lands = path.posix.join(resolvedAddress(parentPath) ?? parentPath, name);
      const outside = outsideOf(lands);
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
    const above = parent ? undefined : foldersToMake(parentDir);
    if (above && "blocked" in above) {
      const there = formatWithinRoot(resolved, above.blocked);
      return (await contentFiles.stat(above.blocked)).isDirectory()
        ? `\`${there}\` is already there, spelled that way: put the entry in it.`
        : `\`${there}\` is a file, not a folder.`;
    }
    const taken = parent && findNameCollision(parentDir, name);
    if (taken) {
      const there = path.posix.join(parentPath, taken);
      return `\`${there}\` already exists.${type === "file" ? " To change it, use propose_edit_file." : ""}`;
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
      return `Nothing was ${done}: \`${at}\` already exists. To change it, read it whole and use propose_edit_file.`;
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

  // A skill's file changes only by a proposal the user accepts, from any
  // chat, since a skill is the whole space's; only its Markdown files do, so
  // a script keeps what it is.
  const proposeSkillEdit = async (written: string, newContent: string): Promise<string> => {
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
      const listed = skills.some((each) => !each.user && each.folder === parsed.skill);
      const problems = !listed && parsed.path === SKILL_FILE ? readSkillHead(parsed.skill, newContent).problems : [];
      if (problems.length > 0) {
        return unnamedSkill(done, problems);
      }
      staged.stage(
        { ...creating, content: newContent },
        listed || parsed.path === SKILL_FILE ? [] : [formatSkillAddress(parsed.skill, SKILL_FILE)],
      );
      return `Proposed \`${address}\` with this text in place of what you gave it before.${await waitsWhy(address)}`;
    }
    if (!skills.some((each) => !each.user && each.folder === parsed.skill)) return absent;
    if (!isMarkdownFile(parsed.path)) {
      return `Nothing was ${done}: only a skill's Markdown files change from chat. Describe this change for the user to make.`;
    }
    const read = wholeReads.get(addressKey(address));
    if (!read) {
      return `Nothing was ${done}: read \`${address}\` whole first, with read_skill or read_space_file, so your edit is based on all of it.`;
    }
    // Only what the edit breaks: a skill the user left wanting stays theirs.
    const was = parsed.path === SKILL_FILE ? readSkillHead(parsed.skill, read.content).problems : [];
    const breaks =
      parsed.path === SKILL_FILE
        ? readSkillHead(parsed.skill, newContent).problems.filter((problem) => !was.includes(problem))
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
      before: read.content,
      newContent,
      revision: read.revision,
    });
    return (
      `Proposed the edit to \`${address}\`.${await waitsWhy(address)}` +
      (replaced ? " It takes the place of your earlier edit to that file." : "")
    );
  };

  // The edit counterpart to propose_create_document, for a file that ISN'T
  // the open document, and only ever a proposal: the client draws it over the
  // file when the other group shows it, else as a card whose Apply, or in
  // Editing the reply's arrival, writes it through the PUT an ordinary save
  // uses, on the revision the model's whole read found.
  //
  // That read is the only base, through the shared space reader or, for a
  // skill's file, read_skill: both refuse a `visibility: private` .md or an
  // image, so neither reaches a diff.
  const proposeEditFileTool = tool({
    description:
      (editing
        ? "Replace the entire contents of an existing space file that ISN'T the one the user " +
          "currently has open (for that one, use edit_current_document). The new text is written as " +
          `your reply reaches the user, who can undo it. ${RULES_WAIT} `
        : "Propose replacing the entire contents of an existing space file that ISN'T the one the " +
          "user currently has open (for that one, use edit_current_document). This writes nothing by " +
          "itself — it shows the user the change, over the file in their editor when it's open " +
          "beside, for review with the turn's other proposals otherwise — and the file changes only if " +
          "they accept. ") +
      "Read the whole file first (read_space_file, no section) so your replacement is a complete, " +
      "correct new version: an edit to a file you haven't read whole this turn is refused. Call it " +
      "once for each file the request needs changed, one call at a time; calling it again for the same " +
      "file replaces the earlier edit, and an edit to a file you're creating this turn changes what it's " +
      "created with. A Flow, Table, Class or Applet is checked first: if this answers with problems, " +
      `nothing was ${editing ? "changed" : "proposed"}, so fix them and call it again. ` +
      (changesSkills
        ? "To change one of your skills, read its file whole, with read_skill or with read_space_file and its " +
          "path, `.agents/skills/<skill>/<file>`, and give that path: only a skill's Markdown files change from chat. "
        : "") +
      (editing
        ? "Once you've made every change, say what you changed."
        : "Once you've proposed every change, explain what you're proposing. Never tell the user a " +
          "file was changed until they've accepted it."),
    inputSchema: z.object({
      path: z
        .string()
        .describe(
          `${libraryChat ? "`lib:<id>/…` or space-relative" : "Space-relative"} path of the existing file to edit${insideScope}` +
            (writesLibraries && !libraryChat ? ", or `lib:<id>/…` for one in a library you may change" : "") +
            (changesSkills ? ", or `.agents/skills/<skill>/<file>` for a skill's" : ""),
        ),
      newContent: z.string().describe("The complete new text of the file"),
    }),
    execute: async (input) => {
      if (isSkillAddress(input.path.trim())) return proposeSkillEdit(input.path, input.newContent);
      const access = copilotAccessOf(libraries, input.path);
      if (access === "none") return `There's no file at ${input.path} in the space.`;
      if (access === "read-only") return readOnlyLibrary(input.path);
      const target = editTarget(input.path);
      if (!target) {
        return access === "space"
          ? `\`${input.path}\` is outside the space.`
          : `There's no file at ${input.path} in the space.`;
      }
      const { resolved, relative } = target;
      const outside = outsideOf(relative);
      if (access !== "space" && (isFlowFile(relative) || isAppletFile(relative))) {
        return "Pragma doesn't open a library's Flows or Applets, so it doesn't change them from chat either.";
      }
      if (context.view === "document" && resolved === context.filePath && documentTools.edit_current_document) {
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
        const checked = await checkProposal(spaceRoot, relative, input.newContent, undefined, proposedEntries);
        if (checked.problems.length > 0) return unproposed(relative, checked.problems, mode);
        staged.stage({ ...creating, content: checked.content }, checked.needs);
        const now = writesNow(relative);
        return (
          `${now ? "Created" : "Proposed"} \`${relative}\` with this text in place of what you gave it before.` +
          (now ? "" : await waitsWhy(relative)) +
          filledIn(input.newContent, checked.content) +
          (await recheckStaged(relative))
        );
      }
      if (!contentFiles.exists(resolved)) {
        return `No file exists at \`${input.path}\`. Use propose_create_document to create a new file.`;
      }
      const read = wholeReads.get(addressKey(relative));
      if (!read) {
        return (
          `Nothing was ${editing ? "changed" : "proposed"}: read \`${relative}\` whole first, with ` +
          "read_space_file and no section, so your edit is based on all of it."
        );
      }
      const checked = await checkProposal(spaceRoot, relative, input.newContent, read.content, proposedEntries);
      if (checked.problems.length > 0) return unproposed(relative, checked.problems, mode);
      const held = inPanes.includes(resolved) ? heldByPane(relative, read.content, checked.content) : [];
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
          before: read.content,
          newContent: checked.content,
          revision: read.revision,
          ...(outside !== undefined && { outside }),
        },
        checked.needs,
      );
      return (
        (writesNow(relative)
          ? `Written to \`${relative}\`; the user can undo it.`
          : `Proposed the edit to \`${relative}\`.${await waitsWhy(relative)}`) +
        (replaced ? " It takes the place of your earlier edit to that file." : "") +
        filledIn(input.newContent, checked.content) +
        (await recheckStaged(relative))
      );
    },
  });

  // A reference the copilot names is one it could look at: an image on the
  // user's screen, one this chat keeps, or one the user added to the
  // chat on any turn, unless its library has since shut the copilot out.
  // The user adds others on the card, where every reference shows before
  // anything is sent.
  const addedPaths = addedPictures.filter((each) => copilotAccessOf(libraries, each) !== "none");
  // Named to the copilot as written, so it copies a path rather than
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
        throw new Error(`This chat keeps no image named "${reference.chatImage}".`);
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
        `\`${reference.path}\` isn't an image the user has on screen or added to this chat.` +
          (passable.length ? ` Pass one of these exactly as written: ${pathList(passable)}.` : "") +
          (gallery ? " Any image in the gallery the user is viewing counts as on screen." : ""),
      );
    }
    return { path: shown.path };
  };

  // Records the image the copilot would make, for the card where the user
  // picks the model and decides. Making one costs money, so Editing shows the
  // card too rather than making it.
  const proposeImageTool = tool({
    description:
      "Offer to generate an image the user asks for. This makes nothing by itself: it shows the user " +
      "a card with your prompt, which they can change, where they pick the image model and the aspect " +
      "ratio and decide whether to generate it. The image is kept with this chat, not in the space, until " +
      "the user saves a copy. Call it at most once per turn, then say in your reply what the image is " +
      "meant to show. Never say an image was made until the user has generated it. To make it from " +
      "images the user has on screen, added to this chat or generated in it, a new take on one or a " +
      "mix of several, pass them as `references`; the prompt names the first as @image_1, the second as " +
      "@image_2 and so on, whatever the user's message called them. The user can remove references " +
      "on the card and add others." +
      (addedPaths.length
        ? ` The pictures the user added to this chat, to pass by \`path\` exactly as written: ${pathList(addedPaths)}.`
        : ""),
    inputSchema: z.object({
      prompt: z.string().describe("What the image shows, written as a prompt for an image model"),
      aspectRatio: z
        .enum(IMAGE_ASPECT_RATIOS)
        .optional()
        .describe('The image\'s shape, as width:height; "1:1" when omitted'),
      references: z
        .array(
          z.object({
            path: z
              .string()
              .optional()
              .describe("An image the user has on screen or added to this chat, by its path as named above"),
            chatImage: z
              .string()
              .optional()
              .describe("An image this chat keeps, generated in it or added from the computer, by its name"),
          }),
        )
        .max(IMAGE_REFERENCES_MAX)
        .optional()
        .describe(
          "Images the new one is made from, each by `path` or by `chatImage`, in the order the prompt numbers them",
        ),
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

  // What the user added to the turn is read before it starts, so the model
  // never has to choose to: a document whole, as read_space_file reads it,
  // which an edit to it is then based on; a folder as its list; an image
  // with the message, as one the copilot looked at; a PDF as the text the
  // chat keeps of it.
  const added: string[] = [];
  const addedImages: Array<{ caption: string; mediaType: string; data: Uint8Array }> = [];
  const readTool = readerTools.find((each) => each.name === "read_space_file");
  const mentions = attachmentMentions(attached);
  const regionWords = regionsInWords(attached, mentions);
  for (const [at, each] of attached.entries()) {
    const inMessage = inTheMessage(mentions[at]);
    const addPicture = async (caption: string, picture: InlinePicture) =>
      addedImages.push({ caption, ...(await pictureForModel(picture)) });
    const addImage = async (caption: string, image: InlinePicture) => {
      const regions = each.regions ?? [];
      if (regions.length === 0) return addPicture(caption, image);
      const named = regions.map((region, place) => ({ name: `@${mentions[at]?.regions[place]}`, box: region.box }));
      const marked = await markedRegions(image, named).catch(() => undefined);
      if (!marked) {
        await addPicture(`${caption} The user selected regions on it: ${regionWords[at]}.${REGION_BOXES}`, image);
        return;
      }
      const names = named.map((region) => region.name).join(", ");
      await addPicture(
        `${caption} The regions the user selected, ${names}, are drawn on it, each named under its box:`,
        marked.copy,
      );
      for (const [place, crop] of marked.crops.entries())
        await addPicture(`${named[place].name}, cut from it at full resolution:`, crop);
    };
    if ("file" in each) {
      const name = `"${each.file}"`;
      if (isChatTextFile(each.file)) {
        const text = fileText(each.file);
        added.push(
          text === undefined
            ? `(The user added ${name}, which this chat doesn't keep.)`
            : attachedText(`The file ${name} the user added to this chat:`, text),
        );
        continue;
      }
      const image = await chatImages?.read(each.file).catch((error: Error) => error);
      if (!image || image instanceof Error) {
        const why = image ? `couldn't be read: ${image.message}` : "this chat doesn't keep";
        added.push(`(The user added the image ${name}${inMessage}, which ${why}.)`);
        continue;
      }
      if (!lookedAtChatImages.includes(each.file)) lookedAtChatImages.push(each.file);
      await addImage(`The image ${name} the user added to this chat${inMessage}:`, image);
      continue;
    }
    const link = itsLink(linkTo, each.path, each.folder);
    if (each.text !== undefined) {
      added.push(attachedPdf(each.path, link, fileText(each.text)));
    } else if (each.folder) {
      const heading = `The user attached the folder \`${each.path}\`.${link} It holds:`;
      added.push(attachedText(heading, await reader.list(each.path)));
    } else if (isSpaceCanvas(each.path)) {
      const picture = await canvasForModel(each.path).catch((error: Error) => error);
      if (picture instanceof Error) {
        added.push(
          `(The user attached the canvas \`${each.path}\`${inMessage}, which can't be shown: ${unshown(picture)}.)`,
        );
        continue;
      }
      if (!lookedAt.includes(each.path)) lookedAt.push(each.path);
      const caption = `The user attached the canvas \`${each.path}\`${inMessage}, as its flattened picture.${link}`;
      await addImage(`${caption} Its file lists its layers, which read_space_file reads.`, picture);
    } else if (rasterImageMediaTypeForPath(each.path) && copilotAccessOf(libraries, each.path) !== "none") {
      const image = await readRasterImage(spaceRoot, each.path).catch((error: NodeJS.ErrnoException) => error);
      if (image instanceof Error) {
        const why = image.code === "ENOENT" ? "which isn't there" : `which couldn't be read: ${image.message}`;
        added.push(`(The user attached the image \`${each.path}\`${inMessage}, ${why}.)`);
        continue;
      }
      if (!lookedAt.includes(each.path)) lookedAt.push(each.path);
      await addImage(`The user attached the image \`${each.path}\`${inMessage}.${link}`, image);
    } else if (readTool) {
      const heading = `The user attached \`${each.path}\`.${link}`;
      added.push(attachedText(heading, await readTool.run({ path: each.path })));
    }
  }
  const asked = [message, ...added].join("\n\n");
  const messages: ModelMessage[] = [
    ...history,
    {
      role: "user",
      content:
        addedImages.length === 0
          ? asked
          : [
              { type: "text", text: asked },
              ...addedImages.flatMap((image) => [
                { type: "text" as const, text: image.caption },
                { type: "file" as const, mediaType: image.mediaType, data: image.data },
              ]),
            ],
    },
  ];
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
    promptRules,
    (address) => outsideOf(address) !== undefined,
  );

  const systemForView =
    context.view === "document"
      ? openDocumentIsPrivate
        ? "You are a writing collaborator embedded in a text editor. The user currently has a " +
          "document open that's marked `visibility: private` in its frontmatter, so its content " +
          "must never reach you — read_current_document and edit_current_document aren't available " +
          "this turn, and you have no way to see what the document contains. Say so plainly if asked " +
          "about it. Use list_space_files, search_space_files, and read_space_file to help with " +
          "anything else in the space (private files are already excluded from those too)."
        : "You are a writing collaborator embedded in a text editor, scoped to a single open " +
          (!changesOpen
            ? "document, which you can read with read_current_document." +
              (openOutsideScope
                ? " It's outside what this chat may change, so edit_current_document isn't offered: propose a " +
                  "change to it with propose_edit_file, and it waits for the user."
                : "")
            : editing
              ? "document. Call read_current_document before editing so your changes build on the latest " +
                "text, and use edit_current_document to make the changes the user asks for: they're " +
                "applied to the document at once, and the user can undo them."
              : "document. Call read_current_document before editing so your changes build on the latest " +
                "text, and use edit_current_document to propose changes the user asks for — they review " +
                "each change in the editor, so treat it as not yet made until they accept.") +
          " You may also " +
          "consult the rest of the space — with list_space_files, search_space_files, and " +
          "read_space_file — when answering needs information beyond the open document (e.g. a " +
          "character's backstory living in a sibling file, or a related project's notes)."
      : context.view === "folder"
        ? "You are a writing collaborator embedded in a text editor. The user currently has a " +
          "folder open in the gallery rather than a single document — there is nothing open to " +
          "edit right now. Use list_space_files, search_space_files, and read_space_file to look " +
          "at its entries (or anything else in the space) when answering needs more than the " +
          "entries and descriptions already given to you below." +
          (imageTools.look_at_gallery
            ? " You know its images' names, not what they depict: call look_at_gallery when the answer " +
              "depends on what they show, and then without asking first."
            : "")
        : "You are a writing collaborator embedded in a text editor. The user doesn't have a text " +
          "document open right now — what they're looking at is described below — so there is " +
          "nothing open to edit. Use list_space_files, search_space_files, and read_space_file to " +
          "look at files in the space when answering needs more than what's already given to you " +
          "below (read_space_file reads text only, never a raster image, video, or PDF).";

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
    ? `The user let this chat change anything in the space${allowedNames.length > 0 ? `, and files in ${allowedList}` : ""}. `
    : allowedNames.length > 0
      ? `The user let this chat change files in ${allowedList} too. `
      : "";
  const systemCreation = !changes
    ? ""
    : " If the user wants a new file or directory added to the space, call propose_create_document " +
      "(pass `content` when the new file should start with text, e.g. scaffolding an Applet) " +
      "rather than trying to create one through edit_current_document. To change an existing file " +
      "that isn't the one currently open, call propose_edit_file. When a request needs several files " +
      "created or changed, call the tool once for each, one call at a time." +
      (editing
        ? ` They apply as your reply arrives, and the user can undo each. ${RULES_WAIT}`
        : " The user reviews them once you reply instead of their being written immediately, so " +
          "treat each change as not yet made until they accept it.") +
      " If the user asks for an image, call propose_image: they pick the model on its card and " +
      "generate it there." +
      (scope === ""
        ? ""
        : ` This chat belongs to the folder \`${scope}\`.${itsLink(linkTo, scope, true)} ` +
          (libraryChat && !mayChange(scope)
            ? "Its library lets you read its files but not change them. "
            : "You can create and change files inside it. ") +
          allowedWords +
          "You may read the whole space." +
          (allowed.includes("")
            ? ""
            : ` A change anywhere else in the space waits for the user${editing ? ", in Editing too" : ""}: ` +
              "propose it all the same, rather than asking first, and say in your reply that it waits. The user " +
              "may accept it, and may let this chat change that scope from now on.") +
          (changesSkills ? " Any chat may propose a new skill, or a change to one of yours." : ""));

  const systemSearch =
    " Use search_space_files for exact wording. To find earlier decisions, give search_space_passages " +
    "the question or passage and, when useful, the project folder. Check the relevant notes before " +
    "concluding an idea is new.";

  // Names no link syntax: the links given are the format's only source.
  const systemLinks =
    " When your reply names a file or folder in the space, write its link so the user can open it " +
    "from the chat: copy it exactly as a tool result gives it after `link`, or as this prompt gives it, " +
    "and never write a link yourself. Name anything you have no link for by its path in backticks.";

  // The mode the user picked, stated once so a refusal or an applied change
  // doesn't surprise them.
  const systemMode =
    mode === "viewing"
      ? " The user has you in Viewing mode: you can read and answer, but nothing you can call " +
        "changes a file. If they ask for a change, write it out in your reply and tell them that " +
        "switching the composer to Suggesting or Editing lets you make it."
      : editing
        ? " The user has you in Editing mode: your changes land without a confirm step, so make " +
          "only the ones they asked for, and say what you changed."
        : "";

  // External (MCP) tools are connected per turn and closed after it, on
  // every path — see mcpTools.ts. A server that can't be reached is dropped
  // for the turn with a note in the prompt, never a failed chat.
  const mcp = await collectMcpTools(external.servers, external.connect, { readOnly: !changes });
  const systemExternal = describeExternalTools(mcp.described, mcp.failures, !changes);

  // Offered in every mode: a page read is kept with the chat, never in the
  // space.
  const web = pages && readWebpageTool(pages);
  const systemWeb = web
    ? " When the user's message holds a web link and your answer depends on that page, read it with " +
      "read_webpage before answering about it."
    : "";

  const systemNamed = namedReads.length > 0 ? `\n\n${namedSkillsSection(namedReads)}` : "";
  const instructions = `${systemForView}${systemSearch}${systemLinks}${systemCreation}${systemMode}${systemSpec}${systemWeb}${systemExternal}\n\n${spaceContext}${systemNamed}`;
  const result = await (async () => {
    try {
      return await streamReply(
        instructions,
        {
          ...documentTools,
          ...imageTools,
          ...toolSet([...readerTools, generationsTool(spaceRoot, reader, { chats: true, answer: CHAT_ANSWER_LIMIT })]),
          ...specTools,
          ...skillTools,
          ...(web && { read_webpage: web.read_webpage }),
          ...(changes && {
            propose_create_document: proposeCreateDocumentTool,
            propose_edit_file: proposeEditFileTool,
            propose_image: proposeImageTool,
          }),
          ...mcp.tools,
        },
        messages,
      );
    } catch (error) {
      const images = [...lookedAt, ...lookedAtChatImages];
      if ((images.length > 0 || lookedAtGallery) && refusedRequest(error)) {
        const named = [
          ...images.map((looked) => `"${looked}"`),
          ...(lookedAtGallery ? [`the thumbnails in "${lookedAtGallery.folder || "."}"`] : []),
        ].join(" and ");
        const which = images.length === 1 && !lookedAtGallery ? "the image" : images.length > 0 ? "the images" : "";
        throw new Error(`This model couldn't take ${which ? `${which} ` : ""}${named}: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    } finally {
      await mcp.close();
    }
  })();

  const proposed = staged.ordered();
  return {
    ...result,
    changes: proposed.length > 0 ? proposed : undefined,
    proposedImage,
    lookedAt: lookedAt.length > 0 ? lookedAt : undefined,
    lookedAtGallery,
    lookedAtChatImages: lookedAtChatImages.length > 0 ? lookedAtChatImages : undefined,
    usedSkills: usedSkills.length > 0 ? usedSkills : undefined,
    readPages: web?.readPages.length ? web.readPages : undefined,
    askedToRead: web?.askedToRead.length ? web.askedToRead : undefined,
  };

  async function streamReply(
    instructions: string,
    tools: ToolSet,
    messages: ModelMessage[],
    signal?: AbortSignal,
  ): Promise<ChatResponse> {
    const systemLastStep =
      " This is the turn's last step, so no tool can run now. Answer the user: say what you did " +
      "this turn and what's left to do.";

    // A long unstreamed response can hit the host's idle timeout and cause
    // the SDK to repeat a call. Drain the stream even for a single reply.
    const turn = streamText({
      model: languageModel,
      maxOutputTokens: outputTokens,
      reasoning: effort,
      instructions,
      tools,
      abortSignal: signal,
      stopWhen: isStepCount(MAX_CHAT_STEPS),
      messages,
      // An override carries forward, so each image is added once.
      prepareStep: ({ messages: stepMessages, stepNumber }) => {
        const lastStep =
          stepNumber === MAX_CHAT_STEPS - 1
            ? { toolChoice: "none" as const, instructions: `${instructions}${systemLastStep}` }
            : undefined;
        if (imagesForNextStep.length === 0) return lastStep;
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
        return { ...lastStep, messages: [...stepMessages, { role: "user", content }] };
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
    try {
      for await (const part of turn.fullStream) {
        if (part.type === "error") failure ??= { error: part.error };
      }
    } catch (error) {
      failure ??= { error };
    }
    if (failure) throw failure.error;
    signal?.throwIfAborted();
    const result = { text: await turn.text, steps: await turn.steps };
    // A turn that ends without a reply says why, rather than landing as an
    // empty message.
    const reply = result.text.trim() === "" ? "" : result.text;
    const finalStep = result.steps.at(-1);
    counted?.({
      steps: result.steps.length,
      input: result.steps.reduce((sum, step) => sum + (step.usage.inputTokens ?? 0), 0),
      output: result.steps.reduce((sum, step) => sum + (step.usage.outputTokens ?? 0), 0),
      ...(finalStep?.finishReason ? { finish: finalStep.finishReason } : {}),
    });
    const unanswered: ChatUnanswered | undefined = reply
      ? undefined
      : finalStep?.finishReason === "length"
        ? cutShort(finalStep, outputTokens, reasons)
        : result.steps.length >= MAX_CHAT_STEPS
          ? { reason: "stepLimit", steps: MAX_CHAT_STEPS }
          : { reason: "empty" };

    return { reply, unanswered };
  }
}

// The longest side of the copy a picture's regions are drawn on: about as
// much of a picture as a model takes in, so the copy costs no more than the
// picture would.
const MARKED_LONGEST = 1568;

// A picture with its regions drawn and named on a copy, and each region cut
// from it whole. Rejects when the picture can't be worked on.
async function markedRegions(picture: Picture, named: readonly NamedBox[]) {
  const processor = imageProcessor();
  const copy = await processor.markBoxes(picture, named, MARKED_LONGEST);
  const crops = await Promise.all(named.map((region) => processor.crop(picture, region.box)));
  return { copy, crops };
}
