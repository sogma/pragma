// The behavioural half of a built-in node — the registry in flowNodes.ts is
// pure metadata. Isomorphic: every environment-specific call goes through the
// context's ports, never a browser API client imported directly.
//
// Built-in nodes run trusted (docs/protocol.md's "Execution" section), so a
// port is a transport seam, not a permission boundary: server-side
// enforcement is what gates a capability.

import { ADD_ROW_INPUT, addRowColumns, cellText, cellTexts } from "./addRowNode.ts";
import { adjustmentLook, adjustmentProblem, isAdjustmentNode, lutPathOf } from "./adjustmentNodes.ts";
import { AGENT_FLOW_NODE_ONLY, AGENT_FLOW_UNSUPPORTED_SETTINGS, flowAgentOf, isAgentModelRef } from "./agentSetup.ts";
import type {
  AccessKind,
  AddRowResponse,
  CanvasLayerRead,
  CanvasReplacement,
  ClipFacts,
  EffortLevel,
  FlowMatchDocumentsResponse,
  FlowReadResult,
  FlowSaveImageRequestBody,
  FlowSaveImageResponse,
  FlowUpdateRowRequestBody,
  GenerateImageRequestBody,
  GenerateImageResponse,
  GenerateObjectsRequestBody,
  GenerateObjectsResponse,
  GenerateOptionsRequestBody,
  GenerateOptionsResponse,
  GenerateRequestBody,
  GenerateResponse,
  GenerateVideoRequestBody,
  GenerateVideoResponse,
  GenerationCost,
  PickedImagePayload,
  ReferenceImagePayload,
  SoundFacts,
  TakeAsked,
  UpdateRowResponse,
  VideoReferencePayload,
  WriteTableResponse,
} from "./api.ts";
import {
  type AppletCall,
  type AppletValue,
  appletComputes,
  appletNodeConfig,
  appletResultFrom,
  isAppletPortType,
} from "./appletNode.ts";
import { formatAspectRatio, isAspectRatio } from "./aspectRatio.ts";
import { measureOf } from "./class.ts";
import { columnPinsConfig, typedFieldValue, wiredFieldValue } from "./columnPins.ts";
import { type ClockReading, dateFill, fillDates, fillPlaceholders, placeholderPattern } from "./datePlaceholders.ts";
import { entryNameKey, fileStemFor } from "./entryName.ts";
import type { FlowDependency, FlowDependencyProblem } from "./flowDependencies.ts";
import { nodeLabel } from "./flowInputs.ts";
import {
  type AffixMode,
  affixModeOf,
  blankAsDefault,
  choiceOptions,
  decimalValue,
  EFFORT_KEY,
  FLOW_NODE_REGISTRY,
  type FlowNodeType,
  GENERATE_OBJECTS_MAX,
  GENERATE_OPTIONS_DEFAULT,
  GENERATE_OPTIONS_MAX,
  GET_FIELD_SLOTS,
  IMAGE_REFERENCE_SLOTS,
  IMAGE_REFERENCES_MAX,
  intValue,
  JOIN_TEXT_SLOTS,
  modelSettingValues,
  numberToTextDigits,
  promptImagePaths,
  seedForTake,
  TEMPLATE_VARIABLE_SLOTS,
  VIDEO_REFERENCE_SLOTS,
} from "./flowNodes.ts";
import { activeSlots, type SlotSpec, slotNumbers } from "./flowSlots.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { isImageResolution } from "./imageResolution.ts";
import { canvasReadsForRun, loadCanvasConfig, readCanvasPinId } from "./loadCanvasNode.ts";
import { type ClassQuery, type ClassQueryResult, classQueryLines, classQueryOf, linePortId } from "./loadClassNode.ts";
import { splitNoteTitle } from "./markdownTitle.ts";
import { matchedDocument } from "./matchDocumentsNode.ts";
import { MATCH_ROWS_LIMIT, MATCH_ROWS_MIN_SCORE, rankedRows } from "./matchRowsNode.ts";
import { evaluateMathExpression } from "./mathExpression.ts";
import { MEDIA_PORT, type MediaKind } from "./mediaPins.ts";
import { adjustMedia, stepsOf, throughLutFile } from "./mediaSteps.ts";
import {
  fileMedia,
  inlineMedia,
  type Media,
  type MediaGraph,
  type MediaSource,
  madeFrom,
  mediaGraph,
  ownBytes,
  ownFile,
  sizeAndLength,
} from "./mediaValue.ts";
import { metadataProperties } from "./metadata.ts";
import { linkPromptMedia } from "./promptImages.ts";
import { type MentionKind, mentionedPins, REFERENCE_LIMITS, renumberMentions } from "./referenceMentions.ts";
import {
  formatAddressLink,
  formatRootPath,
  formatWrittenPath,
  readWrittenPath,
  resolveDeclaredPath,
  resolveWiredPath,
} from "./relativeReference.ts";
import {
  collectNoteMedia,
  createMediaList,
  DEFAULT_CHILD_LIMIT,
  MEDIA_FORMAT,
  REFERENCE_TEMPLATE,
  type ReferenceQuery,
  type ReferenceSelection,
  referenceProse,
  referenceSource,
  referenceValues,
  sectionsIn,
} from "./resolveReferencesNode.ts";
import {
  basenameOf,
  dirnameOf,
  formatDeclaredPath,
  formatRootedPath,
  isLibraryRoot,
  parseRootedPath,
  type RootedPath,
} from "./rootedPath.ts";
import { placeRow, type RowPlace, rowPlace } from "./rowPlaces.ts";
import { nothingToSave, savedImageName, saveImageSettings } from "./savedMedia.ts";
import { type ScopeFolders, scopeOf } from "./scopes.ts";
import { prepareTable, type TableData } from "./tableCompile.ts";
import {
  audioMediaTypeForPath,
  aValueOf,
  type ContextPicture,
  type ContextSent,
  chartSpecFrom,
  type FieldValueType,
  type FlowCapabilityDeclaration,
  type FlowNodeInstance,
  type FlowReadClassCapability,
  type FlowReadColumnCapability,
  type FlowWriteColumnCapability,
  holdsPath,
  isCanvasFile,
  isComparisonTest,
  isInlineImage,
  isMarkdownFile,
  isPictureFile,
  isTableFile,
  type MetadataEntry,
  notALut,
  notARasterImage,
  notAudio,
  notAVideo,
  rasterImageMediaTypeForPath,
  splitDocumentName,
  TABLE_EXTENSION,
  type TableColumn,
  type TableRow,
  type TableShape,
  videoMediaTypeForPath,
} from "./types.ts";
import { matchTexts, UPDATE_ROW_INPUT, UPDATE_ROW_VALUES_INPUT, updateRowColumns } from "./updateRowNode.ts";
import { modeConflict } from "./videoModes.ts";
import { resolutionShortSide } from "./videoResolution.ts";
import { changeVolume, volumeSettings } from "./volume.ts";
import { imageBytes, wholeValues } from "./wholeValue.ts";
import { recordedShape } from "./writeTableNode.ts";
import { labelWrittenMedia } from "./writtenMedia.ts";

/** The capability calls an executor makes, as a port rather than an import.
 * The editor backs these with HTTP to /api/flow/*; a headless runner
 * backs them with a direct in-process call to the same handlers. */
export interface FlowAccess {
  read(kind: AccessKind, path: string, targetPath: string): Promise<FlowReadResult>;
  // The bytes of an image that names files or has steps to draw. The host
  // checks each file's grant and digest again on every call. Absent where
  // every read hands over the bytes themselves.
  image?(kind: AccessKind, path: string, image: MediaGraph): Promise<PickedImagePayload>;
  // An interactive host lists images, fonts and LUTs to ask for each scope
  // before drawing. Without a prompt the read still enforces every grant.
  canvasLayers?(kind: AccessKind, path: string, targetPath: string): Promise<readonly CanvasLayerRead[]>;
  // A canvas's picture with layers drawn in place of its own, for the run
  // alone: never kept, the file unchanged.
  canvasPicture?(
    kind: AccessKind,
    path: string,
    targetPath: string,
    replacements: readonly CanvasReplacement<MediaGraph>[],
  ): Promise<FlowReadResult>;
  // A Class's rows as `query` keeps them, each as text.
  classRows(kind: AccessKind, path: string, targetPath: string, query: ClassQuery): Promise<ClassQueryResult>;
  // The documents under a folder, subfolders included, that `text` names.
  matchDocuments(kind: AccessKind, path: string, targetPath: string, text: string): Promise<FlowMatchDocumentsResponse>;
  referenceNotes?(kind: AccessKind, path: string, node: string, query: ReferenceQuery): Promise<ReferenceSelection>;
  write(kind: AccessKind, path: string, targetPath: string, content: string): Promise<void>;
  // One row onto a Table, its cells by column id; a column left out gets what
  // a new row gets.
  addRow(kind: AccessKind, path: string, targetPath: string, values: Record<string, string>): Promise<AddRowResponse>;
  // The one row holding every field of `match`, at `place` when that row
  // does, given `values` by column id; a column left out keeps its value.
  updateRow(
    kind: AccessKind,
    path: string,
    targetPath: string,
    request: Pick<FlowUpdateRowRequestBody, "match" | "place" | "id" | "onlyUnchanged" | "values">,
  ): Promise<UpdateRowResponse>;
  // A whole Table: `shape`'s columns and layouts, and `rows` by column id. One
  // already at the path keeps its title, metadata and links.
  writeTable(
    kind: AccessKind,
    path: string,
    targetPath: string,
    shape: TableShape,
    rows: Record<string, string>[],
  ): Promise<WriteTableResponse>;
  // A text onto a note, at its end or where its body starts.
  addToNote(kind: AccessKind, path: string, targetPath: string, text: string, mode: AffixMode): Promise<void>;
  // An image as a file of its own, at the path asked for or, when that is
  // taken, wherever `ifNameTaken` says.
  saveImage(
    kind: AccessKind,
    path: string,
    request: Pick<FlowSaveImageRequestBody, "targetPath" | "image" | "type" | "quality" | "ifNameTaken">,
  ): Promise<FlowSaveImageResponse>;
  generate(kind: AccessKind, path: string, body: GenerateRequestBody, signal?: AbortSignal): Promise<GenerateResponse>;
  generateOptions(
    kind: AccessKind,
    path: string,
    body: GenerateOptionsRequestBody,
    signal?: AbortSignal,
  ): Promise<GenerateOptionsResponse>;
  generateObjects(
    kind: AccessKind,
    path: string,
    body: GenerateObjectsRequestBody,
    signal?: AbortSignal,
  ): Promise<GenerateObjectsResponse>;
  generateImage(
    kind: AccessKind,
    path: string,
    body: GenerateImageRequestBody,
    signal?: AbortSignal,
  ): Promise<GenerateImageResponse>;
  generateVideo(
    kind: AccessKind,
    path: string,
    body: GenerateVideoRequestBody,
    signal?: AbortSignal,
  ): Promise<GenerateVideoResponse>;
  // The newest result already made of these inputs, or nothing where there is
  // none or the Flow may not generate into the folder. Never a model call, and
  // never a copy under another prefix. Absent where nothing saves alone.
  findImage?(kind: AccessKind, path: string, body: GenerateImageRequestBody): Promise<GenerateImageResponse | null>;
  findVideo?(kind: AccessKind, path: string, body: GenerateVideoRequestBody): Promise<GenerateVideoResponse | null>;
}

/** The document a user started the run from, fixed at the moment they did:
 * a later edit neither changes what a node reads nor moves where a
 * replacement lands. */
export interface DocumentPort {
  readonly path: string;
  /** Whether anything was selected — known without reading the document. */
  readonly hasSelection: boolean;
  /** The whole file, unsaved edits included, and what was selected ("" when
   * nothing was). Refuses a document that has since closed or is private. */
  read(): { content: string; selection: string };
  /** Proposes a replacement for that selection, for the user to accept or
   * reject; with several, the user steps through them and accepts one.
   * Nothing is written by the run itself. */
  replaceSelection(alternatives: readonly string[]): void;
  /** Shows lines under the button the run was started from. */
  showResult(lines: readonly string[]): void;
  /** The rows selected where the click was made, when that is a Table, as
   * they stood at the click, with each one's place in it from 0. Absent for
   * any other document. */
  readonly rows?: { columns: readonly TableColumn[]; rows: readonly TableRow[]; places?: readonly number[] };
  /** The focused row and its place from 0, independent of any ticked rows. */
  readonly activeRow?: { row: TableRow; place: number };
}

/** The host sees labels only. The executor keeps the original objects so
 * two choices with identical labels can still give different rows. */
export interface SelectItemRequest {
  prompt: string;
  options: string[];
  /** Ranges in each filled label, in option order. Equal text outside
   * the chosen placeholder must stay plain. */
  comparison?: { text: string; ranges: { from: number; to: number }[][] };
  /** Only the template may supply formatting. Values include just the
   * placeholders the template uses, never the rest of a row. */
  markdown?: {
    template: string;
    values: Record<string, string>[];
    compare?: { field: string; text: string };
  };
  allowSkip: boolean;
}

/** The Table a run's Button rows come from, as a Flow would declare it: the
 * document the click was made in, when that is a Table. */
export function rowsTableOf(document: DocumentPort | undefined): string | undefined {
  return document?.rows ? formatAddressLink(parseRootedPath(document.path)) : undefined;
}

export type PortValue =
  | { type: "text"; value: string }
  | { type: "boolean"; value: boolean }
  | { type: "object"; value: unknown }
  | { type: "number"; value: number }
  | MediaValue
  | ({ type: "prompt" } & PromptValue);

/** An image, a clip or a sound: where it comes from and what was done to it.
 * Whoever needs its bytes asks the host, which reads them under the Flow's
 * grants. A clip or a sound is always a file's. */
export type MediaValue = { [Kind in MediaKind]: { type: Kind } & Media }[MediaKind];

export function isMediaValue(value: PortValue | undefined): value is MediaValue {
  return value?.type === "image" || value?.type === "video" || value?.type === "audio";
}

// Each kind has its own numbering. A clip stays on the host until a
// generator checks its grant and the digest against the bytes it sends.
export interface PromptValue {
  text: string;
  images: PromptImage[];
  videos?: PromptClip[];
  audio?: PromptClip[];
}

export interface PromptClip {
  path: string;
  // The note that showed it, when one did.
  note?: string;
  mediaType: string;
  digest: string;
}

// Where a prompt's image came from, for a surface to show beside it, never
// sent to a model: the file it was read from, by its path from the root, or
// the image pin a Generate Text was given it on, and for a picture its
// context sent, the file that showed it.
export interface PromptImageSource {
  path?: string;
  pin?: number;
  note?: string;
}

export interface PromptImage extends Media, PromptImageSource {}

export function promptOf(value: PortValue | undefined): PromptValue {
  if (value?.type === "prompt") {
    const { type: _type, ...prompt } = value;
    return prompt;
  }
  return { text: value?.type === "text" ? value.value : "", images: [] };
}

/** A prompt with each file at the number its mentions count to, and a gap at
 * a reference pin that brings none. A clip's `pin` is the one it is wired
 * into, as an image's is. */
export interface PreviewedPrompt {
  text: string;
  images: readonly (PromptImage | undefined)[];
  videos?: readonly ((PromptClip & { pin?: number }) | undefined)[];
  audio?: readonly PromptClip[];
}

export function promptMediaSummary(prompt: {
  images: readonly unknown[];
  videos?: readonly unknown[];
  audio?: readonly unknown[];
}): string {
  const counts: string[] = [];
  const include = (count: number, noun: string) => {
    if (count) counts.push(`${count} ${noun}${count === 1 ? "" : "s"}`);
  };
  include(prompt.images.length, "image");
  include(prompt.audio?.length ?? 0, "audio clip");
  include(prompt.videos?.length ?? 0, "video");
  return counts.join(", ");
}

/** Runtime-only state a node executor needs beyond the graph itself. */
export interface NodeExecutionContext {
  /** Which flow's grants apply — the `path` every /api/flow/* request
   * carries. */
  flowPath: string;
  access: FlowAccess;
  /** The run's default determines agent consent and reuse before dispatch.
   * A failed lookup (null) cannot stand in for a known empty choice (""). */
  defaultTextModel?: string | null;
  headless?: boolean;
  /** Inspects granted dependencies without executing nodes. Every
   * request is still checked at the time of use. `clock` is the run's, for a
   * date in the name of a file that must be new. */
  checkDependencies?: (
    checks: readonly FlowDependency[],
    clock: ClockReading,
  ) => Promise<readonly FlowDependencyProblem[]>;
  /** Pixel dimensions read from the image bytes themselves, never from OS or
   * space file metadata, which could lack or lie about them. An environment
   * that can't decode an image refuses rather than guessing: a made-up size
   * would silently differ from the same graph's result elsewhere. */
  decodeImageDimensions(mediaType: string, data: string): Promise<{ width: number; height: number }>;
  /** A `loadImage` node's OS-picked bytes and file name, keyed by node id —
   * ephemeral, never persisted into `.flow.html`, and only the fallback for
   * a node with no `config.imagePath`. */
  pickedImages: Map<string, { mediaType: string; data: string; name: string }>;
  /** The first-use grant prompt, called before touching anything
   * capability-gated. Only UX: server-side enforcement is what gates. */
  ensureCapability: (capability: FlowCapabilityDeclaration) => Promise<boolean>;
  ensureCapabilities?: (needs: readonly FlowCapabilityDeclaration[]) => Promise<boolean>;
  /** Asks once, in one prompt, for every scope a generation's context at
   * `address` would send from that the Flow may not yet: true once all are
   * allowed. Absent where no one is present, and then the host sends only
   * from scopes allowed already. */
  ensureContext?: (address: string) => Promise<boolean>;
  /** The grant a node's wired path is covered by, which a run sets for that
   * node alone, asked for in place of the file's: a Table column's, covering
   * every file the column names, or a Class's, covering every note it holds. */
  pathGrant?: FlowReadColumnCapability | FlowWriteColumnCapability | FlowReadClassCapability;
  /** The node's inputs that have a wire, which a run sets for that node alone:
   * a wire may bring nothing, as from an optional Load Image. */
  wiredInputs?: ReadonlySet<string>;
  /** Asked once a For Each zone holding a Generate node has generated for an
   * item, before any other item starts (docs/protocol.md, For Each zones),
   * with the paths the item's Generate nodes handed on: true runs the rest.
   * Absent where no one is present, and the rest run. */
  confirmRest?: (ask: {
    forEach: string;
    done: number;
    rest: number;
    word: "Row" | "Item";
    files: readonly string[];
  }) => Promise<boolean>;
  /** The status-bar model indicator. The generate executor wraps just its
   * own request, not the whole run, so it tracks only the in-flight call. */
  beginLlmActivity: (model: string) => void;
  endLlmActivity: (model: string) => void;
  /** Stops the run: no further node starts, and a model call in flight is
   * aborted rather than left to finish and bill. */
  signal?: AbortSignal;
  document?: DocumentPort;
  /** Returns a position from 1, or 0 to skip. */
  selectItem?: (request: SelectItemRequest) => Promise<number>;
  /** Lines worth showing under a node after its run that are not outputs:
   * a result found again rather than paid for, a setting the provider
   * changed. Absent where no one reads them. */
  report?: (nodeId: string, lines: string[]) => void;
  /** Each image or video generation as it settles, reused or paid for, for
   * the record a user reads afterwards: the editor's Console, a headless
   * run's activity entry. */
  spent?: (nodeId: string, spend: GenerationSpend) => void;
  /** Each text generation as it settles, answered or failed, for the
   * user who started the run: its Console entry, and its warnings on the
   * node's card or under the button. A stopped run's is never reported. */
  generated?: (nodeId: string, generation: TextGeneration) => void;
  /** A document a node changed on disk, by its path from the space root, so
   * whatever shows it can read it again. Absent where nothing shows one. */
  wrote?: (path: string) => void;
  /** Opens a file, by its path from the space root, in the editor group
   * beside the one the run came from, without moving focus; rejects, naming
   * why, when there is nothing there to open. Absent where no one is looking. */
  openToSide?: (path: string) => Promise<void>;
  /** The folders a scope opens over in the root holding the rooted folder
   * `dir`, which decide how a path is written as a link from it. Asked for
   * only by a node that writes one. */
  scopes: (dir: string) => Promise<ScopeFolders>;
  /** The run's one clock reading, taken as it starts, which every date
   * placeholder it fills reads: a run across midnight names one day. */
  clock: ClockReading;
  /** The node a Generate runs for, which a run sets from its prepared
   * target. Only a Generate holds a node (see `isHeld`); with none, every
   * node runs anew. A type that finds its own results asks for a new take
   * unless held, and for its newest when held. */
  regenerating?: string;
  /** Whether this is an editor's refresh after an edit, which a run sets from
   * its prepared target as well. */
  refreshing?: boolean;
  /** A refresh may draw a smaller picture when only cards will see its pixels.
   * Its size pins still describe the canvas. */
  canvasPreview?(
    nodeId: string,
    path: string,
    replacements: readonly CanvasReplacement<MediaGraph>[],
  ): Promise<{ picture: Media; metadata?: MetadataEntry[] }> | undefined;
  /** Whether this is a node's own Save, which a run sets from its prepared
   * target too: a Generate node then only finds what it made before. */
  saving?: boolean;
  /** Where the row a node handed on in its last run was read, from the
   * host's memory: what a Generate's run, a refresh and a Save keep a random
   * pick to. */
  lastRow?: (nodeId: string) => RowPlace | undefined;
  /** Calls the function of an Applet with inputs and outputs, answering with
   * what it returned, unchecked. Absent where no window can run one, and then
   * a run holding such a node is refused before anything starts. */
  computeApplet?: (call: AppletCall) => Promise<unknown>;
}

/** A text generation as it settled: the host's answer, or what it failed
 * with. */
export type TextGeneration =
  | { failed: false; result: GenerateResponse | GenerateOptionsResponse | GenerateObjectsResponse }
  | { failed: true; error: unknown };

/** One generation as it settles. A video's `cost` is the provider's quote,
 * which the charge can differ from; an image's is what its adapter reports.
 * `notes` is every note the provider gave, the node's warnings first. */
export interface GenerationSpend {
  media: "image" | "video";
  model: string;
  path: string;
  reused: boolean;
  cost?: GenerationCost;
  notes?: string[];
}

/** "0.12 credits", "1 credit". */
export function describeCost(cost: GenerationCost): string {
  const amount = Number(cost.amount.toFixed(4));
  return `${amount} ${amount === 1 ? cost.unit.replace(/s$/, "") : cost.unit}`;
}

/** One generation as the Console records it. */
export function describeSpend(spend: GenerationSpend): string {
  if (spend.reused) return `Reused, nothing spent · ${spend.path}`;
  const verb = spend.media === "video" ? "Quoted" : "Spent";
  return `${spend.cost ? `${verb} ${describeCost(spend.cost)}` : "The provider named no price"} · ${spend.path}`;
}

/** What a generation's `context` pin sent, as lines for a user: each file
 * from the root in the order it went, what the model searched for, then its
 * messages in the order they happened. */
export function describeContextSent(sent: ContextSent): string[] {
  const head = sent.files.length > 0 ? "Sent as context:" : `Nothing around ${sent.path} to send as context.`;
  const searched = sent.searches.map((query) => `"${query}"`).join(", ");
  const said = sent.messages.map((message) => message.text);
  const pictures = sent.pictures ?? [];
  return [
    head,
    ...sent.files,
    ...(pictures.length ? ["With the pictures they show:", ...pictures] : []),
    ...(searched ? [`Searched for ${searched}.`] : []),
    ...said,
  ];
}

/** A generation's Console entry: its kind, its title, what it spent, and
 * its notes, the ones its node leaves out too. */
export function spendEntry(spend: GenerationSpend): [kind: string, label: string, content: string] {
  const node = spend.media === "video" ? "Generate Video" : "Generate Image";
  const content = [describeSpend(spend), ...(spend.notes ?? [])].join("\n");
  return [spend.media.toUpperCase(), `${node} · ${spend.model}`, content];
}

// `wired` is the node's outputs a wire leaves, for a node that skips work no
// wire takes; without it, a node gives every output.
export type NodeExecutor = (
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
  wired?: ReadonlySet<string>,
) => Promise<Record<string, PortValue>>;

function configString(node: FlowNodeInstance, key: string): string {
  const value = node.config[key];
  return typeof value === "string" ? value : "";
}

/** The path a path-taking node works on: what is wired into its path pin,
 * else the one its config holds from a drag. A wire's text is read as
 * written, from the Flow's folder, into an address the host and the grant
 * read once more, as a link. A connected "" is no path, not a fall back to
 * the config's, as a connected widget input's "" is no value. */
function nodePath(
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
): { path: string; wired: boolean } {
  const spec = FLOW_NODE_REGISTRY[node.type]?.pathInput;
  if (!spec) throw new Error(`A ${node.type} node takes no path`);
  const wire = inputs[spec.portId];
  if (wire?.type !== "text") return { path: configString(node, spec.configKey), wired: false };
  const text = wire.value.trim();
  if (!text) return { path: "", wired: true };
  const rooted = resolveWiredPath(dirnameOf(context.flowPath), text);
  if (isLibraryRoot(rooted.root) && !spec.library)
    throw new Error(`"${text}" is in a library, which this node can't reach`);
  return { path: formatAddressLink(rooted), wired: true };
}

// What a node hands on names its entry from the root, so the path means one
// entry wherever it is wired or written.
/** The path a node hands on for one its Flow stores: from the root, `/…`, or
 * `lib:<id>/…` in a library. */
export function rootPathOf(flowPath: string, declared: string): string {
  return formatRootPath(resolveDeclaredPath(dirnameOf(flowPath), declared));
}

const fileIn = (folder: RootedPath, name: string): RootedPath => ({
  root: folder.root,
  path: folder.path ? `${folder.path}/${name}` : name,
});

// The file a generation saved in the folder its node names. The host answers
// with that folder as the node spells it, then the file's name as it is.
function resultFile(context: NodeExecutionContext, folder: string, path: string): RootedPath {
  return fileIn(resolveDeclaredPath(dirnameOf(context.flowPath), folder), basenameOf(path));
}

function outputPath(context: NodeExecutionContext, declared: string): PortValue {
  return { type: "text", value: rootPathOf(context.flowPath, declared) };
}

// A loader's `path`, the file it read; "" when it read none.
function readPath(context: NodeExecutionContext, declared: string): PortValue {
  return declared ? outputPath(context, declared) : { type: "text", value: "" };
}

// A file's address, one spelling for every way a Flow names it, so a row's
// place (rowPlaces.ts) is known for the Table it was read from.
function addressOf(context: Pick<NodeExecutionContext, "flowPath">, declared: string): string {
  return formatDeclaredPath(resolveDeclaredPath(dirnameOf(context.flowPath), declared));
}

/** How a loader hands on the values of the document it read at `declared`:
 * a media or path value, written from that document's folder, from the root
 * as every path a node hands on is; one that names nothing as written. */
function documentValues(flowPath: string, declared: string): (type: FieldValueType, value: string) => string {
  const docDir = dirnameOf(formatRootedPath(resolveDeclaredPath(dirnameOf(flowPath), declared)));
  return (type, value) => {
    const read = holdsPath(type) && value.trim() ? readWrittenPath(docDir, value.trim(), "markdown") : undefined;
    return read ? formatRootPath(read.target, read.folder) : value;
  };
}

/** Every address a run can hand a node's wired path from one column of the
 * Table at `table`, as a Load Table hands the column on and the node reads
 * it from the Flow's folder: what that column's grant reaches, checked
 * against the Table as it is when the node asks. */
export function columnAddresses(
  flowPath: string,
  table: string,
  file: { columns: readonly TableColumn[]; rows: readonly TableRow[] },
  columnId: string,
): Set<string> {
  const addresses = new Set<string>();
  const column = file.columns.find((candidate) => candidate.id === columnId);
  if (!column) return addresses;
  const handOn = documentValues(flowPath, table);
  for (const row of file.rows) {
    const text = handOn(column.type, row.values[columnId] ?? "").trim();
    if (!text) continue;
    try {
      addresses.add(formatDeclaredPath(resolveWiredPath(dirnameOf(flowPath), text)));
    } catch {
      // A value that names nothing reaches nothing.
    }
  }
  return addresses;
}

// A wired path a Table column or a Load Class handed on asks for that grant,
// which covers every file the column names or the Class holds; any other
// asks for its own file.
function readCapability(context: NodeExecutionContext, path: string, wired: boolean): FlowCapabilityDeclaration {
  const grant = context.pathGrant;
  if (wired && (grant?.type === "readColumn" || grant?.type === "readClass")) return grant;
  return { type: "readFile", path, ...(wired ? { wired: true as const } : {}) };
}

function writeCapability(context: NodeExecutionContext, path: string, wired: boolean): FlowCapabilityDeclaration {
  if (wired && context.pathGrant?.type === "writeColumn") return context.pathGrant;
  return { type: "writeDocument", path, ...(wired ? { wired: true as const } : {}) };
}

// A Generate node's results folder, dragged in or wired.
function resultsFolder(
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
): { folder: string; wired: boolean } {
  const { path: folder, wired } = nodePath(node, inputs, context);
  if (!folder) throw new Error(wired ? "Nothing reached its path input" : "Drag the folder for results onto this node");
  return { folder, wired };
}

// A Generate node's `folder`, ending in `/` so a Resolve Path given it as
// `base` reads from inside it, not from beside it.
function folderOutput(context: NodeExecutionContext, folder: string): PortValue {
  return { type: "text", value: formatRootPath(resolveDeclaredPath(dirnameOf(context.flowPath), folder), true) };
}

// A Generate node's prefix as typed, placeholders and all, which the host
// matches a result already made against; none when a wire brings the prefix.
function typedPrefix(node: FlowNodeInstance, inputs: Record<string, PortValue>): string | undefined {
  if (inputs.prefix) return undefined;
  return configString(node, "prefix").trim() || undefined;
}

// The images wired into a Generate node's reference pins, in pin order, each
// with its pin. The host spells the prompt's mentions of them for the model.
function wiredReferences(inputs: Record<string, PortValue>): ReferenceImagePayload[] {
  const references: ReferenceImagePayload[] = [];
  for (const pin of slotNumbers(IMAGE_REFERENCE_SLOTS)) {
    const port = inputs[IMAGE_REFERENCE_SLOTS.portId(pin)];
    if (port?.type === "image") references.push({ pin, image: mediaGraph(port) });
  }
  return references;
}

// The records show literal filenames. A granted read takes a Markdown path,
// where an unescaped # or ? would cut the name short.
function referenceReadPath(path: string): string {
  return formatRootPath(parseRootedPath(path.replace(/^\//, "")), false, "markdown");
}

function clipPayload({ path, digest }: Pick<PromptClip, "path" | "digest">, pin: number): VideoReferencePayload {
  return { pin, path: referenceReadPath(path), digest };
}

/** A clip or a sound as whoever takes a file is given it, or undefined where
 * steps changed it: no file holds that. Named from the root, as every path a
 * node hands on is. */
export function clipFile(media: MediaGraph): PromptClip | undefined {
  const file = ownFile(media);
  return file && { ...file, path: formatRootPath(parseRootedPath(file.path)) };
}

// The clip a pin brings, as its source has it: what a card shows of one a
// run would refuse to send.
function shownClip(media: Media): PromptClip {
  const { source } = stepsOf(media);
  const file = media.files.find(({ id }) => id === source);
  const { mediaType } = media.parts[source] as MediaSource;
  return { path: file ? formatRootPath(parseRootedPath(file.path)) : "", mediaType, digest: media.id };
}

function videoReferencesFor(inputs: Record<string, PortValue>, videos: readonly PromptClip[]): VideoReferencePayload[] {
  const references = videos.map((clip, i) => clipPayload(clip, i + 1));
  const { max } = VIDEO_REFERENCE_SLOTS;
  for (const pin of slotNumbers(VIDEO_REFERENCE_SLOTS)) {
    const id = VIDEO_REFERENCE_SLOTS.portId(pin);
    const port = inputs[id];
    if (port?.type !== "video") continue;
    if (videos.length + pin > max) {
      throw new Error(
        `The prompt brings ${videos.length} videos. Connecting ${id} exceeds the limit of ${max} video references`,
      );
    }
    const clip = clipFile(port);
    if (!clip) {
      throw new Error(
        `The clip on ${id} was changed by nodes, and only a clip as its file has it can be sent to a model. Connect it from before those nodes`,
      );
    }
    references.push(clipPayload(clip, videos.length + pin));
  }
  return references;
}

function imageOnlyPrompt(input: PortValue | undefined, node: string): string {
  const prompt = promptOf(input);
  if (prompt.videos?.length || prompt.audio?.length) {
    throw new Error(
      `${node} accepts only image references. Use Generate Video for a prompt with ${promptMediaSummary(prompt)}`,
    );
  }
  return prompt.text;
}

// The images a Generate node sends: the prompt's own first, as if wired into
// its first pins, then those wired into its pins, counted on from them, so a
// prompt bringing two names `image_1`'s as `@image_3`. Mentions, spelling
// and caps treat them all alike.
function imageReferences(inputs: Record<string, PortValue>): {
  references: ReferenceImagePayload[];
  brought: number;
} {
  const carried = promptOf(inputs.prompt).images;
  const brought = carried.length;
  const { max } = IMAGE_REFERENCE_SLOTS;
  if (brought > max) {
    throw new Error(`The prompt brings ${brought} images, more than the ${max} a node takes`);
  }
  const wired = wiredReferences(inputs).map((reference) => ({ ...reference, pin: brought + reference.pin }));
  if (brought + wired.length > max) {
    throw new Error(
      `The prompt brings ${brought} images and ${wired.length} more ${wired.length === 1 ? "is" : "are"} wired in, more than the ${max} a node takes`,
    );
  }
  const own = carried.map((image, index) => ({ pin: index + 1, image: mediaGraph(image) }));
  return { references: [...own, ...wired], brought };
}

// After the prompt's own images or videos, mentions count from the first
// wired pin of that kind. Audio only travels inside the prompt.
function checkMentions(text: string, kind: MentionKind, references: readonly { pin: number }[], brought = 0): void {
  const noun = kind === "image" ? "image" : "clip";
  for (const pin of mentionedPins(text, kind)) {
    if (references.some((reference) => reference.pin === pin)) continue;
    if (kind === "audio") throw new Error(`The prompt names @audio_${pin}, but it has no matching audio reference`);
    if (brought) {
      const media = `${brought} ${kind}${brought === 1 ? "" : "s"}`;
      throw new Error(
        `The prompt names @${kind}_${pin}, but it brings ${media} and no ${noun} is connected to ${kind}_${pin - brought}`,
      );
    }
    throw new Error(`The prompt names @${kind}_${pin}, but no ${noun} is connected to ${kind}_${pin}`);
  }
}

// The images a call sends, refused where the prompt names one that isn't there.
function checkedImages(prompt: string, inputs: Record<string, PortValue>): ReferenceImagePayload[] {
  const { references, brought } = imageReferences(inputs);
  checkMentions(prompt, "image", references, brought);
  return references;
}

// What a video call sends beside its words, refused where a run would fail
// on it: a mention with no file, or frames beside references.
function checkedVideoFiles(inputs: Record<string, PortValue>) {
  const { text: prompt, videos = [], audio = [] } = promptOf(inputs.prompt);
  const frame = (portId: string) => {
    const port = inputs[portId];
    return port?.type === "image" ? mediaGraph(port) : undefined;
  };
  const startFrame = frame("start_frame");
  const endFrame = frame("end_frame");
  const { references, brought } = imageReferences(inputs);
  const videoReferences = videoReferencesFor(inputs, videos);
  const audioReferences = audio.map((clip, i) => clipPayload(clip, i + 1));
  // A video model's call takes frames or references, never both, as a model
  // maker's docs split a first-frame task from a reference task.
  if ((startFrame || endFrame) && references.length + videoReferences.length + audioReferences.length > 0) {
    const instead = brought ? "Put the frame in the prompt instead" : "Connect the frame to a reference pin instead";
    throw new Error(
      `Generate Video sends frames or references, not both. ${instead}, and say what it is in the prompt, such as "@image_1 is the first frame"`,
    );
  }
  checkMentions(prompt, "image", references, brought);
  checkMentions(prompt, "video", videoReferences, videos.length);
  checkMentions(prompt, "audio", audioReferences);
  return { startFrame, endFrame, references, videoReferences, audioReferences };
}

// The files a prompt carries, then each pin's, up to the last pin that
// brings one.
function numbered<T>(
  carried: readonly T[],
  slots: SlotSpec,
  wired: (portId: string, pin: number) => T | undefined,
): (T | undefined)[] {
  const pins = slotNumbers(slots).map((pin) => wired(slots.portId(pin), pin));
  return [...carried, ...pins.slice(0, pins.findLastIndex((each) => each !== undefined) + 1)];
}

/** What the wires into a Generate node bring, as its call would send it, and
 * why its run would refuse that, if it would. It calls nothing, so an editor
 * may show it between runs. A blank prompt is no problem here: it shows. */
export function previewPrompt(
  type: string,
  inputs: Record<string, PortValue>,
): { prompt: PreviewedPrompt; problem?: string } {
  const { text, images, videos = [], audio = [] } = promptOf(inputs.prompt);
  const prompt: PreviewedPrompt = {
    text,
    images: numbered<PromptImage>(images, IMAGE_REFERENCE_SLOTS, (portId, pin) => {
      const port = inputs[portId];
      return port?.type === "image" ? { ...mediaGraph(port), pin } : undefined;
    }),
    videos: numbered<PromptClip & { pin?: number }>(videos, VIDEO_REFERENCE_SLOTS, (portId, pin) => {
      const port = inputs[portId];
      return port?.type === "video" ? { ...shownClip(port), pin } : undefined;
    }),
    audio,
  };
  if (!text.trim()) return { prompt };
  try {
    if (type === "generateVideo") checkedVideoFiles(inputs);
    else checkedImages(imageOnlyPrompt(inputs.prompt, FLOW_NODE_REGISTRY[type].label), inputs);
    return { prompt };
  } catch (error) {
    return { prompt, problem: error instanceof Error ? error.message : String(error) };
  }
}

// A Generate node's `details`: its fields as its port lists them, each a
// text, a number, a boolean or null, so Add Row takes the record whole.
type Details = Record<string, string | number | boolean | null>;
const detailsOf = (record: Details): PortValue => ({ type: "object", value: record });

const generateImage: NodeExecutor = async (node, inputs, context) => {
  const { folder, wired } = resultsFolder(node, inputs, context);
  const prompt = imageOnlyPrompt(inputs.prompt, "Generate Image");
  if (!prompt.trim()) throw new Error("Generate Image has no prompt connected");
  const aspectRatio = resolveTextInput(inputs, node, "aspect_ratio", context).trim();
  if (aspectRatio && !isAspectRatio(aspectRatio)) {
    throw new Error(`Aspect ratio "${aspectRatio}" isn't width:height, such as 16:9`);
  }
  const resolution = resolveTextInput(inputs, node, "resolution", context).trim();
  if (resolution && !isImageResolution(resolution)) {
    throw new Error(`Resolution "${resolution}" isn't a size name, such as 2k`);
  }
  const references = checkedImages(prompt, inputs);
  const model = resolveTextInput(inputs, node, "model", context).trim() || undefined;
  const request: GenerateImageRequestBody = {
    node: node.id,
    folder,
    prompt,
    references,
    model,
    aspectRatio: aspectRatio || undefined,
    resolution: resolution || undefined,
    seed: configString(node, "seed").trim() || undefined,
    take: takeAsked(node, context),
    prefix: resolveTextInput(inputs, node, "prefix", context).trim() || undefined,
    prefixTyped: typedPrefix(node, inputs),
  };
  const outputs = (result: GenerateImageResponse): Record<string, PortValue> => {
    const file = resultFile(context, folder, result.path);
    const path = formatRootPath(file);
    const from = [formatDeclaredPath(file), ...broughtFrom(inputs)];
    return {
      image: { type: "image", ...inlineMedia(result.image.mediaType, result.image.data, { from }) },
      path: { type: "text", value: path },
      file_name: { type: "text", value: stripExtension(basenameOf(file.path)) },
      details: detailsOf({
        model: result.model,
        take: result.take,
        seed: seedForTake(request.seed, result.take) ?? null,
        aspect_ratio: aspectRatio || null,
        resolution: resolution || null,
        reused: result.reused,
        cost: result.cost?.amount ?? null,
        cost_unit: result.cost?.unit ?? null,
        path,
      }),
      folder: folderOutput(context, folder),
    };
  };
  if (context.saving) {
    return outputs(await madeBefore(node, context.access.findImage?.("flow", context.flowPath, request)));
  }

  const granted = await context.ensureCapability({
    type: "generateImage",
    path: folder,
    ...(wired ? { wired: true as const } : {}),
  });
  if (!granted) throw new Error(`Permission denied to generate images into "${folder}"`);

  context.beginLlmActivity(model ?? "");
  try {
    const result = await context.access.generateImage("flow", context.flowPath, request, context.signal);
    const notes = [...result.warnings, ...(result.notes ?? [])];
    context.spent?.(node.id, {
      media: "image",
      model: result.model,
      path: result.path,
      reused: result.reused,
      cost: result.cost,
      ...(notes.length ? { notes } : {}),
    });
    const lines = [
      ...(result.reused ? [`Reused ${result.path}: these inputs were generated before.`] : []),
      ...(result.cost ? [`Spent ${describeCost(result.cost)}.`] : []),
      ...result.warnings,
    ];
    if (lines.length) context.report?.(node.id, lines);
    return outputs(result);
  } finally {
    context.endLlmActivity(model ?? "");
  }
};

// What a Generate node made before, for a node's own Save. It never makes a
// result it lacks: a Save costs nothing.
async function madeBefore<T>(node: FlowNodeInstance, finding: Promise<T | null> | undefined): Promise<T> {
  const found = await finding;
  if (!found) throw new Error(nothingToSave(nodeLabel(node), true));
  return found;
}

// The files behind the pictures on a node's inputs, for a picture made of
// them, which Save Image must not save over any of.
function broughtFrom(inputs: Record<string, PortValue>): string[] {
  return Object.values(inputs).flatMap((value) => {
    if (value.type === "image") return madeFrom(value);
    return value.type === "prompt" ? value.images.flatMap(madeFrom) : [];
  });
}

// Whole seconds; a model snaps a length it doesn't make to the nearest it does.
const WHOLE_NUMBER = /^\d+$/;

// A clip's length as digits: the wired number, or the select's pick, kept as
// text. The host is sent the digits and a result's digest takes them, so a
// clip made from a pick is found again from the same number on a wire.
function videoDuration(inputs: Record<string, PortValue>, node: FlowNodeInstance): string {
  const input = inputs.duration;
  const duration =
    input?.type === "number"
      ? String(input.value)
      : blankAsDefault(node.type, "duration", configString(node, "duration")).trim();
  if (duration && !(WHOLE_NUMBER.test(duration) && Number(duration) > 0)) {
    throw new Error(`Duration "${duration}" isn't a whole number of seconds, such as 5`);
  }
  return duration;
}

/** Whether a node hands back a result it already has rather than running
 * anew: only in a Generate, and never the node it makes anew. A Run holds
 * nothing, so a repeated Run pays again (docs/protocol.md, Run result
 * reuse). */
export function isHeld(node: FlowNodeInstance, context: Pick<NodeExecutionContext, "regenerating">): boolean {
  return context.regenerating !== undefined && context.regenerating !== node.id;
}

// The take a node that finds its own results asks for: its newest while a
// Generate holds it, so each For Each item finds the take its own inputs
// last made, else a new one. Never a number kept on the node, which one
// node's items, each counting its own takes, would share.
function takeAsked(node: FlowNodeInstance, context: NodeExecutionContext): TakeAsked {
  return isHeld(node, context) ? "newest" : "new";
}

const generateVideo: NodeExecutor = async (node, inputs, context) => {
  const { folder, wired } = resultsFolder(node, inputs, context);
  const { text: prompt } = promptOf(inputs.prompt);
  if (!prompt.trim()) throw new Error("Generate Video has no prompt connected");
  const aspectRatio = resolveTextInput(inputs, node, "aspect_ratio", context).trim();
  if (aspectRatio && !isAspectRatio(aspectRatio)) {
    throw new Error(`Aspect ratio "${aspectRatio}" isn't width:height, such as 16:9`);
  }
  const resolution = resolveTextInput(inputs, node, "resolution", context).trim();
  if (resolution && resolutionShortSide(resolution) === undefined) {
    throw new Error(`Resolution "${resolution}" isn't a video size, such as 720p`);
  }
  const duration = videoDuration(inputs, node);

  const { startFrame, endFrame, references, videoReferences, audioReferences } = checkedVideoFiles(inputs);
  const modelSettings = modelSettingValues(node.config.modelSettings);
  const conflict = modeConflict(typeof modelSettings.mode === "string" ? modelSettings.mode : undefined, {
    references: references.length + videoReferences.length + audioReferences.length > 0,
    clips: videoReferences.length > 0,
    frames: startFrame !== undefined || endFrame !== undefined,
  });
  if (conflict) throw new Error(conflict.message);

  const model = resolveTextInput(inputs, node, "model", context).trim() || undefined;
  const request: GenerateVideoRequestBody = {
    node: node.id,
    folder,
    prompt,
    startFrame,
    endFrame,
    ...(references.length ? { references } : {}),
    ...(videoReferences.length ? { videoReferences } : {}),
    ...(audioReferences.length ? { audioReferences } : {}),
    model,
    aspectRatio: aspectRatio || undefined,
    resolution: resolution || undefined,
    duration: duration || undefined,
    take: takeAsked(node, context),
    prefix: resolveTextInput(inputs, node, "prefix", context).trim() || undefined,
    prefixTyped: typedPrefix(node, inputs),
  };
  if (Object.keys(modelSettings).length) request.modelSettings = modelSettings;
  const outputs = (result: GenerateVideoResponse): Record<string, PortValue> => {
    const file = resultFile(context, folder, result.path);
    const path = formatRootPath(file);
    return {
      path: { type: "text", value: path },
      file_name: { type: "text", value: stripExtension(basenameOf(file.path)) },
      details: detailsOf({
        model: result.model,
        take: result.take,
        aspect_ratio: aspectRatio || null,
        resolution: resolution || null,
        duration: duration ? Number(duration) : null,
        reused: result.reused,
        cost: result.quote?.amount ?? null,
        cost_unit: result.quote?.unit ?? null,
        path,
      }),
      folder: folderOutput(context, folder),
    };
  };
  if (context.saving) {
    return outputs(await madeBefore(node, context.access.findVideo?.("flow", context.flowPath, request)));
  }

  const granted = await context.ensureCapability({
    type: "generateVideo",
    path: folder,
    ...(wired ? { wired: true as const } : {}),
  });
  if (!granted) throw new Error(`Permission denied to generate videos into "${folder}"`);

  context.beginLlmActivity(model ?? "");
  try {
    const result = await context.access.generateVideo("flow", context.flowPath, request, context.signal);
    const notes = [...result.warnings, ...(result.notes ?? [])];
    context.spent?.(node.id, {
      media: "video",
      model: result.model,
      path: result.path,
      reused: result.reused,
      cost: result.quote,
      ...(notes.length ? { notes } : {}),
    });
    const lines = [
      ...(result.reused ? [`Reused ${result.path}: these inputs were generated before.`] : []),
      ...(result.resumed ? ["Collected the clip an earlier run started."] : []),
      ...(result.quote ? [`Quoted ${describeCost(result.quote)}.`] : []),
      ...result.warnings,
    ];
    if (lines.length) context.report?.(node.id, lines);
    return outputs(result);
  } finally {
    context.endLlmActivity(model ?? "");
  }
};

function configBoolean(node: FlowNodeInstance, key: string): boolean {
  return node.config[key] === "true";
}

// A widget input (FlowNodeInputWidget in flowNodes.ts): a connected value
// wins even when it's "", a meaningful result for a text field, not "nothing
// here." Only an unconnected port, absent from `inputs`, falls back to the
// widget's stored value. A select with no blank option reads either blank
// as its new-node value.
function resolveTextInput(
  inputs: Record<string, PortValue>,
  node: FlowNodeInstance,
  key: string,
  context: NodeExecutionContext,
): string {
  const input = inputs[key];
  if (input?.type === "text") return blankAsDefault(node.type, key, input.value);
  const typed = blankAsDefault(node.type, key, configString(node, key));
  return isTextBox(node, key) ? fillDates(typed, context.clock) : typed;
}

// Typed into a text box: a select's or a model picker's value is a pick, and
// a value that arrives on a wire is used as it arrives (docs/flow.md, Ports
// and types).
function isTextBox(node: FlowNodeInstance, key: string): boolean {
  return FLOW_NODE_REGISTRY[node.type]?.inputWidgets?.some((w) => w.portId === key && w.type === "text") ?? false;
}

// The same resolution for a "checkbox"-widget boolean port — the connected
// value wins whenever the port has an edge, even a connected `false`; only a
// genuinely unconnected port falls back to the checkbox's own stored state.
function resolveBooleanInput(inputs: Record<string, PortValue>, node: FlowNodeInstance, key: string): boolean {
  const input = inputs[key];
  return input?.type === "boolean" ? input.value : configBoolean(node, key);
}

function rowReader(context: NodeExecutionContext, path: string, columns: readonly TableColumn[]) {
  const address = addressOf(context, path);
  const value = documentValues(context.flowPath, path);
  function record({ values }: TableRow, index?: number, rowId?: string): Record<string, string> {
    const row = Object.fromEntries(columns.map(({ id, type }) => [id, value(type, values[id] ?? "")]));
    if (index !== undefined && index >= 0) placeRow(row, address, index, rowId);
    return row;
  }
  return { address, value, record };
}

function tableRecords(context: NodeExecutionContext, path: string, file: TableData) {
  const prepared = prepareTable(file);
  const { address, value, record } = rowReader(context, path, file.columns);
  const rowAt = (index: number) => record(file.rows[index], index, prepared.rowIdAt(index));
  return { address, value, rowAt };
}

// Both outputs describe the same author-picked row: `selected` is its
// first-column value, `row` the whole row keyed by column id.
// No table configured, or no row picked, gives `row` as `{}`: empty, not an
// error. A picked row the table no longer has fails the node instead.
const loadRow: NodeExecutor = async (node, _inputs, context) => {
  const tablePath = configString(node, "tablePath");
  const selectedValue = configString(node, "selectedValue");
  let selected = selectedValue;
  let row: Record<string, string> = {};
  if (tablePath) {
    const granted = await context.ensureCapability({ type: "readFile", path: tablePath });
    if (!granted) throw new Error(`Permission denied to read "${tablePath}"`);
    const result = await context.access.read("flow", context.flowPath, tablePath);
    const file: TableData = result.kind === "table" ? result : { columns: [], rows: [] };
    const firstColumnId = file.columns[0]?.id;
    const index =
      firstColumnId === undefined
        ? -1
        : file.rows.findIndex((candidate) => (candidate.values[firstColumnId] ?? "") === selectedValue);
    if (index >= 0) {
      const { rowAt, value } = tableRecords(context, tablePath, file);
      row = rowAt(index);
      selected = value(file.columns[0].type, selectedValue);
    } else if (selectedValue) {
      throw new Error(`"${tablePath}" no longer has a row "${selectedValue}"`);
    }
  }
  return {
    selected: { type: "text", value: selected },
    row: { type: "object", value: row },
    path: readPath(context, tablePath),
  };
};

// Every row, keyed by column id as loadRow's `row` is. No table
// configured gives `[]`: empty, not an error, as loadRow's `{}` is.
const loadTableRows: NodeExecutor = async (node, inputs, context) => {
  const { path: tablePath, wired } = nodePath(node, inputs, context);
  let rows: Record<string, string>[] = [];
  if (tablePath) {
    const granted = await context.ensureCapability(readCapability(context, tablePath, wired));
    if (!granted) throw new Error(`Permission denied to read "${tablePath}"`);
    const result = await context.access.read("flow", context.flowPath, tablePath);
    if (result.kind !== "table") throw new Error(`"${tablePath}" isn't a table`);
    const { rowAt } = tableRecords(context, tablePath, result);
    rows = result.rows.map((_, index) => rowAt(index));
  }
  return { rows: { type: "object", value: rows }, path: readPath(context, tablePath) };
};

// A wired text as its line's values, split at commas as a typed value is. A
// comparison takes it whole, and fails on one that is no number or date: a
// blank would leave the line out and let every row pass.
function wiredLineValues(config: Record<string, unknown>, inputs: Record<string, PortValue>): Record<string, string[]> {
  const wired: Record<string, string[]> = {};
  for (const line of classQueryLines(config)) {
    const portId = linePortId(line);
    const input = inputs[portId];
    if (input?.type !== "text") continue;
    const text = input.value.trim();
    const property = line.property.trim();
    if (property && isComparisonTest(line.test)) {
      if (!measureOf(text)) {
        throw new Error(
          `The "${property}" filter needs one number or date, not ${text ? quotedText(text) : "blank text"}`,
        );
      }
      wired[portId] = [text];
      continue;
    }
    wired[portId] = text
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value !== "");
  }
  return wired;
}

const loadClass: NodeExecutor = async (node, inputs, context) => {
  const { path: classPath, wired } = nodePath(node, inputs, context);
  let found: Pick<ClassQueryResult, "rows" | "matched"> = { rows: [], matched: 0 };
  if (classPath) {
    const asked: FlowCapabilityDeclaration = { type: "readClass", path: classPath, ...(wired ? { wired: true } : {}) };
    if (!(await context.ensureCapability(asked))) throw new Error(`Permission denied to read "${classPath}"`);
    const query = classQueryOf(node.config, wiredLineValues(node.config, inputs));
    found = await context.access.classRows("flow", context.flowPath, classPath, query);
  }
  const first = found.rows[0];
  return {
    rows: { type: "object", value: found.rows },
    row: { type: "object", value: first ?? {} },
    path: { type: "text", value: first?.["file.path"] ?? "" },
    count: { type: "number", value: found.matched },
  };
};

const matchRows: NodeExecutor = async (node, inputs, context) => {
  const whole = (key: string, fallback: number) => {
    const input = inputs[key];
    if (input) return input.type === "number" && Number.isSafeInteger(input.value) ? input.value : undefined;
    const stored = node.config[key];
    if (stored === undefined || stored === "") return fallback;
    return typeof stored === "string" ? intValue(stored) : undefined;
  };
  const minimum = whole("min_score", MATCH_ROWS_MIN_SCORE);
  const limit = whole("limit", MATCH_ROWS_LIMIT);
  if (minimum === undefined || minimum < 0 || minimum > 100) {
    throw new Error("min_score must be a whole number from 0 to 100");
  }
  if (limit === undefined || limit < 1) throw new Error("limit must be a whole number of at least 1");
  const input = inputs.rows;
  const records = input?.type === "object" ? input.value : undefined;
  const query = resolveTextInput(inputs, node, "text", context).trim();
  const column = resolveTextInput(inputs, node, "column", context);
  const { rows, count } = rankedRows(records, query, minimum, limit, (row) => {
    if (!column.trim()) throw new Error("Choose the column to match");
    if (!Object.hasOwn(row, column)) throw new Error(`No column "${column}" (it has ${Object.keys(row).join(", ")})`);
    return fieldText(row, column);
  });
  return {
    rows: { type: "object", value: rows },
    top_row: { type: "object", value: rows[0] ?? {} },
    top_score: { type: "number", value: rows[0]?.match_score ?? 0 },
    count: { type: "number", value: count },
  };
};

// The folder is matched on the host, behind its grant: only the documents
// the text names come back.
const matchDocuments: NodeExecutor = async (node, inputs, context) => {
  const { path: folderPath, wired } = nodePath(node, inputs, context);
  if (!folderPath) {
    throw new Error(wired ? "Nothing reached its folder input" : "Drag the folder to match in onto this node");
  }
  const text = resolveTextInput(inputs, node, "text", context);
  const asked: FlowCapabilityDeclaration = {
    type: "readDocuments",
    path: folderPath,
    ...(wired ? { wired: true } : {}),
  };
  if (!(await context.ensureCapability(asked))) {
    throw new Error(`Permission denied to read the documents under "${folderPath}"`);
  }
  const { documents } = await context.access.matchDocuments("flow", context.flowPath, folderPath, text);
  return {
    documents: { type: "object", value: documents.map(matchedDocument) },
    count: { type: "number", value: documents.length },
  };
};

const resolveReferences: NodeExecutor = async (node, inputs, context) => {
  const listed = createMediaList();
  // Labeled before any note is matched: a folder or file name inside a path
  // would otherwise name an entity, and a path's number would hang on how
  // many pictures the matched notes show.
  const query: ReferenceQuery = {
    text: labelWrittenMedia(resolveTextInput(inputs, node, "text", context), listed),
  };
  const template = inputs.template?.type === "text" ? labelWrittenMedia(inputs.template.value, listed) : undefined;
  const source = referenceSource(node.config);
  let notes: ReferenceSelection["notes"] = [];
  if (source) {
    if (!context.access.referenceNotes) throw new Error("This host can't resolve references");
    if (node.config.includeChildren === true) {
      query.children = classQueryOf(
        { limit: DEFAULT_CHILD_LIMIT, ...node.config },
        wiredLineValues(node.config, inputs),
      );
    }
    if (!(await context.ensureCapability(source))) throw new Error(`Permission denied to read "${source.path}"`);
    ({ notes } = await context.access.referenceNotes("flow", context.flowPath, node.id, query));
  }
  // An emptied field runs the default its placeholder shows. A wire is used
  // as it arrives, even empty.
  const mediaFormat =
    inputs.format || configString(node, "format") ? resolveTextInput(inputs, node, "format", context) : MEDIA_FORMAT;
  const { prose, sections } = collectNoteMedia(notes, listed, sectionsIn(mediaFormat));
  const references = listed.references();
  for (const { type, index } of references) {
    if (index > REFERENCE_LIMITS[type])
      throw new Error(`A prompt takes at most ${REFERENCE_LIMITS[type]} ${type} references.`);
  }
  const needs = references.map(({ path }) => ({ type: "readFile" as const, path: referenceReadPath(path) }));
  if (needs.length && context.ensureCapabilities) {
    if (!(await context.ensureCapabilities(needs))) throw new Error("Permission denied to read reference media");
  } else {
    for (const read of needs) {
      if (!(await context.ensureCapability(read))) throw new Error(`Permission denied to read "${read.path}"`);
    }
  }
  const media: Omit<PromptValue, "text"> = { images: [] };
  for (const [index, { path, note, type }] of references.entries()) {
    context.signal?.throwIfAborted();
    const file = await context.access.read("flow", context.flowPath, needs[index].path);
    if (file.kind !== type) throw new Error(`"${path}" isn't a ${type} reference`);
    const from = note && note !== path ? { path, note } : { path };
    if (file.kind === "image") media.images.push({ ...from, ...imageRead(context, needs[index].path, file) });
    else {
      const key = file.kind === "video" ? "videos" : "audio";
      media[key] ??= [];
      media[key].push({ ...from, mediaType: file.mediaType, digest: file.digest });
    }
  }
  const values = referenceValues(query, notes, references, mediaFormat, sections);
  const dates = dateFill(context.clock);
  // The default heads nothing with "Entities" when there are none to list.
  const written = template ?? (values.entities.trim() ? REFERENCE_TEMPLATE : "{{prompt}}");
  const text = fillPlaceholders(written, (name, format) => {
    if (name === "notes" && format) return referenceProse(query, prose, format);
    return format === undefined && Object.hasOwn(values, name) ? values[name] : dates(name, format);
  });
  return {
    prompt: { type: "prompt", text: text.trim(), ...media },
    media: { type: "object", value: references },
    notes: { type: "object", value: notes },
  };
};

// Drawing is the editor's; what can be checked without drawing fails here,
// so a run with no editor fails the same way one with an editor does. A column
// the rows lack names the ones they have, as Get Field does.
const chart: NodeExecutor = async (node, inputs) => {
  const input = inputs.rows;
  const rows = input?.type === "object" ? input.value : undefined;
  const isRecord = (row: unknown) => typeof row === "object" && row !== null && !Array.isArray(row);
  if (!Array.isArray(rows) || !rows.every(isRecord)) {
    throw new Error("Chart needs a list of rows. Wire a Load Table into it.");
  }
  const spec = chartSpecFrom(node.config);
  if (!spec.x || !spec.y) throw new Error("Choose the columns to chart");
  const first = rows[0] as Record<string, unknown> | undefined;
  for (const column of [spec.x, spec.y]) {
    if (first && !Object.hasOwn(first, column)) {
      throw new Error(`No column "${column}" (it has ${Object.keys(first).join(", ")})`);
    }
  }
  return { rows: { type: "object", value: rows } };
};

/** Why a run with no window stops at an Applet it would have to call. */
export const APPLET_NEEDS_WINDOW =
  "This Applet works its outputs out from its inputs, which needs an open Pragma window. Run this Flow there.";

const appletValue = (value: AppletValue, from?: readonly string[]): PortValue =>
  value.type === "image" ? { type: "image", ...inlineMedia(value.mediaType, value.data, { from }) } : value;

// An Applet with no inputs gives what it last reported, saved in the node's
// config: a run never executes it, so one with no window gives the same
// values. One with inputs and outputs is called, since what it reported
// before answers another run's inputs.
const applet: NodeExecutor = async (node, inputs, context) => {
  const config = appletNodeConfig(node.config);
  if (!config.appletPath) throw new Error("Drag an Applet from your space onto this node");
  if (config.ports && appletComputes(config.ports)) {
    if (!context.computeApplet) throw new NeedsUserError(APPLET_NEEDS_WINDOW);
    const { appletPath, appletHash, state } = config;
    const whole = await wholeValues(context, inputs);
    const returned = await context.computeApplet({ nodeId: node.id, appletPath, appletHash, inputs: whole, state });
    const result = appletResultFrom(config.ports, returned);
    if ("error" in result) throw new Error(result.error);
    const from = broughtFrom(inputs);
    return Object.fromEntries(Object.entries(result.outputs).map(([id, value]) => [id, appletValue(value, from)]));
  }
  const declared = config.ports?.outputs ?? [];
  const outputs: Record<string, PortValue> = {};
  for (const port of declared) {
    const value = config.outputs?.[port.id];
    // A saved image meets the check a reported one does: the Flow file is
    // anyone's to write, and what it holds here goes on to a model.
    if (value?.type !== port.type || !isAppletPortType(port.type)) continue;
    if (value.type !== "image" || isInlineImage(value.mediaType, value.data)) outputs[port.id] = appletValue(value);
  }
  if (declared.length > 0 && Object.keys(outputs).length === 0) {
    throw new Error("This Applet hasn't reported its outputs yet: open the Flow so it can");
  }
  return outputs;
};

// loadRow with a weighted-random pick. A row's weight is its integer cell
// in `weightColumn`; blank, non-numeric, or <= 0 opts the row out rather than
// counting as 1, as the picker's dropdown documents. If that excludes every
// row, or no weightColumn is set, the pick is uniform across all rows.
const loadRandomRow: NodeExecutor = async (node, inputs, context) => {
  const { path: tablePath, wired } = nodePath(node, inputs, context);
  const weightColumn = configString(node, "weightColumn");
  let row: Record<string, string> = {};
  let selected = "";
  if (tablePath) {
    const granted = await context.ensureCapability(readCapability(context, tablePath, wired));
    if (!granted) throw new Error(`Permission denied to read "${tablePath}"`);
    const result = await context.access.read("flow", context.flowPath, tablePath);
    if (result.kind !== "table") throw new Error(`"${tablePath}" isn't a table`);
    if (result.columns.length > 0 && result.rows.length > 0) {
      const weighted = weightColumn
        ? result.rows
            .map((candidate, index) => ({ index, weight: Number.parseInt(candidate.values[weightColumn] ?? "", 10) }))
            .filter(({ weight }) => Number.isFinite(weight) && weight > 0)
        : [];
      const pool = weighted.length > 0 ? weighted : result.rows.map((_, index) => ({ index, weight: 1 }));
      const { address, rowAt, value } = tableRecords(context, tablePath, result);
      // A Generate's run, a refresh and a Save keep the row picked last, read
      // afresh, while it is still one this pick could give: a new image keeps
      // the prompt it had, and an edit elsewhere never changes the row.
      const keeps = context.regenerating !== undefined || context.refreshing || context.saving;
      const last = keeps ? context.lastRow?.(node.id) : undefined;
      let match =
        last?.table === address
          ? pool.find(({ index }) => (last.id ? result.rows[index].id === last.id : index === last.index))
          : undefined;
      if (!match) {
        let pick = Math.random() * pool.reduce((sum, { weight }) => sum + weight, 0);
        match = pool[pool.length - 1];
        for (const entry of pool) {
          if (pick < entry.weight) {
            match = entry;
            break;
          }
          pick -= entry.weight;
        }
      }
      const [first] = result.columns;
      row = rowAt(match.index);
      selected = value(first.type, result.rows[match.index].values[first.id] ?? "");
    }
  }
  return {
    selected: { type: "text", value: selected },
    row: { type: "object", value: row },
    path: readPath(context, tablePath),
  };
};

// The four outputs a note read produces, titled `name` where it has no title
// of its own. Malformed YAML gives an empty `properties` rather than failing
// the node: a graph that only reads `raw` must not start failing over a block
// it never uses.
function noteOutputs(name: string, content: string): Record<string, PortValue> {
  let properties: Record<string, unknown> = {};
  try {
    properties = parseFrontmatter(content).data;
  } catch {}
  const { title, body } = splitNoteTitle(content);
  return {
    title: { type: "text", value: title ?? name },
    properties: { type: "object", value: properties },
    body: { type: "text", value: body },
    raw: { type: "text", value: content },
  };
}

const EMPTY_NOTE_OUTPUTS: Record<string, PortValue> = {
  title: { type: "text", value: "" },
  properties: { type: "object", value: {} },
  body: { type: "text", value: "" },
  raw: { type: "text", value: "" },
  path: { type: "text", value: "" },
};

// Reads the configured markdown note through the run's access port — see
// FLOW_NODE_REGISTRY's loadNote entry. The markdown check repeats the drop
// target's, in case the file at this path was renamed or replaced since it
// was dropped in.
const loadNote: NodeExecutor = async (node, inputs, context) => {
  const { path: notePath, wired } = nodePath(node, inputs, context);
  if (!notePath) return EMPTY_NOTE_OUTPUTS;
  if (!isMarkdownFile(notePath)) throw new Error(`"${notePath}" is no longer a markdown note`);
  const granted = await context.ensureCapability(readCapability(context, notePath, wired));
  if (!granted) throw new Error(`Permission denied to read "${notePath}"`);
  const result = await context.access.read("flow", context.flowPath, notePath);
  if (result.kind !== "text") throw new Error(`"${notePath}" is no longer readable as text`);
  return { ...noteOutputs(loadedName(context, notePath), result.content), path: outputPath(context, notePath) };
};

// loadNote's read, but the capability checked is the *folder*, not the
// selected note, so one grant covers every note in it (see the registry
// entry). What's read and what's granted differ, which is why this can't
// reuse loadNote's executor.
const loadFolderNote: NodeExecutor = async (node, _inputs, context) => {
  const folderPath = configString(node, "folderPath");
  const notePath = configString(node, "notePath");
  if (!folderPath || !notePath) return EMPTY_NOTE_OUTPUTS;
  if (!isMarkdownFile(notePath)) throw new Error(`"${notePath}" is no longer a markdown note`);
  const granted = await context.ensureCapability({ type: "readFile", path: folderPath });
  if (!granted) throw new Error(`Permission denied to read notes in "${folderPath}"`);
  const result = await context.access.read("flow", context.flowPath, notePath);
  if (result.kind !== "text") throw new Error(`"${notePath}" is no longer readable as text`);
  return { ...noteOutputs(loadedName(context, notePath), result.content), path: outputPath(context, notePath) };
};

// A loader's "name" and a Generate node's "file_name": the file's name
// without its extension, a canvas's whole `.canvas.html`, so a text chain
// built off it (e.g. feeding a prompt) doesn't carry a stray ".png" along.
// Not a claim the file actually has an extension; a dot-less name passes
// through unchanged.
function stripExtension(filename: string): string {
  return splitDocumentName(filename).stem;
}

// Read from the resolved path, as the loader's `path` is: a Flow stores
// "rain one.jpg" as `rain%20one.jpg`.
function loadedName(context: NodeExecutionContext, declared: string): string {
  return stripExtension(basenameOf(resolveDeclaredPath(dirnameOf(context.flowPath), declared).path));
}

// A tree drag persists `imagePath`, re-read on every Run. Its declaration
// comes from the shared helper in flowNodes.ts, never spelled out here:
// `imagePath` may name a library, and the pickers and this executor must ask
// for the identical key.
//
// An OS browse/drop persists no path, so it falls back to
// `context.pickedImages` — that session's pick, gone once the flow reopens.
//
// An optional node with nothing picked gives no outputs at all, so every
// port it feeds goes without, as an unwired one would.
const loadImage: NodeExecutor = async (node, inputs, context) => {
  const { path: imagePath, wired } = nodePath(node, inputs, context);
  // A wire speaks for the node: a computer's pick doesn't stand in for it.
  const picked = wired ? undefined : context.pickedImages.get(node.id);
  if (!imagePath && !picked && configBoolean(node, "optional")) return {};
  let image: Media;
  let name: string;
  if (imagePath) {
    // Before anything is asked: a grant to read what the node refuses is no use.
    const target = resolveDeclaredPath(dirnameOf(context.flowPath), imagePath);
    if (!isPictureFile(target)) throw new Error(notARasterImage(imagePath));
    const granted = await context.ensureCapability(readCapability(context, imagePath, wired));
    if (!granted) throw new Error(`Permission denied to read "${imagePath}"`);
    if (isCanvasFile(target.path)) await ensureCanvasLayers(context, imagePath);
    const result = await context.access.read("flow", context.flowPath, imagePath);
    if (result.kind !== "image") throw new Error(`"${imagePath}" is no longer an image`);
    image = imageRead(context, imagePath, result);
    name = loadedName(context, imagePath);
  } else {
    if (wired) throw new Error("Nothing reached its path input");
    if (!picked) throw new NeedsUserError(`No image picked for node "${node.id}"`);
    image = pickedMedia(picked);
    name = stripExtension(picked.name);
  }
  return { ...(await imageOutputs(context, image, name)), path: readPath(context, imagePath) };
};

// A pick stays one object while it stands, and every refresh asks for it
// again: megabytes to hash each time.
const pickedOnce = new WeakMap<object, Media>();

function pickedMedia(picked: PickedImagePayload): Media {
  const media = pickedOnce.get(picked) ?? inlineMedia(picked.mediaType, picked.data);
  pickedOnce.set(picked, media);
  return media;
}

// An image as a granted read found it: a file by its address and digest, or
// the bytes of one no file holds.
function imageRead(
  context: NodeExecutionContext,
  declared: string,
  read: Extract<FlowReadResult, { kind: "image" }>,
): Media {
  if ("data" in read) return inlineMedia(read.mediaType, read.data, { from: read.from });
  return fileMedia(addressOf(context, declared), read.digest, read.mediaType, sizeAndLength(read));
}

// What every loader of a picture gives. The host says a file's size as it
// reads it, and measures bytes.
async function imageOutputs(
  context: NodeExecutionContext,
  image: Media,
  name: string,
): Promise<Record<string, PortValue>> {
  const own = ownBytes(image);
  const { width, height } =
    own && !(image.width && image.height) ? await context.decodeImageDimensions(own.mediaType, own.data) : image;
  if (width === undefined || height === undefined) throw new Error("Could not read the image's dimensions");
  return {
    image: { type: "image", ...image, width, height },
    name: { type: "text", value: name },
    width: { type: "number", value: width },
    height: { type: "number", value: height },
    aspect_ratio: { type: "text", value: formatAspectRatio(width, height) },
  };
}

// A node that changes media: the same media with one more step, drawn or
// played by whoever needs it.
const changesMedia =
  (
    change: (node: FlowNodeInstance, media: MediaValue, context: NodeExecutionContext) => Media | Promise<Media>,
  ): NodeExecutor =>
  async (node, inputs, context): Promise<Record<string, PortValue>> => {
    const { media } = inputs;
    if (!isMediaValue(media)) {
      // Handing nothing on here would let a forgotten wire reach a paid
      // generation, which then runs without its picture.
      if (!context.wiredInputs?.has(MEDIA_PORT)) throw new Error("Nothing is connected to its media input");
      return {};
    }
    return { media: { ...(await change(node, media, context)), type: media.type } };
  };

const adjustment = changesMedia(async ({ type, config }, media, context) => {
  if (!isAdjustmentNode(type)) throw new Error(`A ${type} node makes no adjustment`);
  const lutPath = lutPathOf(type, config);
  if (lutPath) return throughLutFile(media, await lutFile(context, lutPath));
  const look = adjustmentLook(type, config);
  if (!look) throw new Error(adjustmentProblem(type, config));
  return adjustMedia(media, look);
});

const volume = changesMedia(({ config }, media) => {
  const settings = volumeSettings(config);
  if ("message" in settings) throw new Error(settings.message);
  return changeVolume(media, settings);
});

async function lutFile(context: NodeExecutionContext, declared: string): Promise<Media> {
  const granted = await context.ensureCapability(readCapability(context, declared, false));
  if (!granted) throw new Error(`Permission denied to read "${declared}"`);
  const read = await context.access.read("flow", context.flowPath, declared);
  if (read.kind !== "lut") throw new Error(notALut(declared));
  return fileMedia(addressOf(context, declared), read.digest, "text/plain");
}

// loadCanvas: the canvas's picture with each wired pin's value drawn in
// place of its layer, for this run alone, the file never written. With no
// pin given a value it reads the picture as loadImage does, from the cache.
const loadCanvas: NodeExecutor = async (node, inputs, context) => {
  const { canvasPath, layers } = loadCanvasConfig(node.config);
  if (!canvasPath) throw new Error("Drag a canvas from the tree onto this node");
  const target = resolveDeclaredPath(dirnameOf(context.flowPath), canvasPath);
  if (!isCanvasFile(target.path)) throw new Error(`"${canvasPath}" isn't a canvas`);
  const replacements = canvasReplacements(inputs, layers);
  if (!(await context.ensureCapability({ type: "readFile", path: canvasPath }))) {
    throw new Error(`Permission denied to read "${canvasPath}"`);
  }
  const replaced = new Set(replacements.map(({ id }) => id));
  await ensureCanvasLayers(context, canvasPath, replaced);
  const preview =
    context.refreshing && replacements.length > 0
      ? context.canvasPreview?.(node.id, canvasPath, replacements)
      : undefined;
  const { picture, metadata } = await (preview ?? canvasOutput(context, canvasPath, replacements));
  const brought = broughtFrom(inputs);
  const image = brought.length ? { ...picture, from: [...(picture.from ?? []), ...brought] } : picture;
  return {
    ...(await imageOutputs(context, image, loadedName(context, canvasPath))),
    path: readPath(context, canvasPath),
    properties: { type: "object", value: metadataProperties(metadata) },
  };
};

async function canvasOutput(
  context: NodeExecutionContext,
  canvasPath: string,
  replacements: readonly CanvasReplacement<MediaGraph>[],
) {
  let result: FlowReadResult;
  if (replacements.length === 0) result = await context.access.read("flow", context.flowPath, canvasPath);
  else if (context.access.canvasPicture) {
    result = await context.access.canvasPicture("flow", context.flowPath, canvasPath, replacements);
  } else throw new Error("This host can't draw a canvas with its layers replaced");
  if (result.kind !== "image" || !("data" in result)) throw new Error(`"${canvasPath}" is no longer a canvas`);
  return { picture: inlineMedia(result.mediaType, result.data, { from: result.from }), metadata: result.metadata };
}

// What the values on a Load Canvas's pins replace, by layer id. A pin whose
// setting this version doesn't know fails the node rather than drawing the
// layer as the file has it, which would pass for the replacement.
function canvasReplacements(
  inputs: Record<string, PortValue>,
  layers: ReturnType<typeof loadCanvasConfig>["layers"],
): CanvasReplacement<MediaGraph>[] {
  return Object.entries(inputs).map(([portId, value]) => {
    const pin = readCanvasPinId(portId);
    const name = layers.find((layer) => pin && layer.id === pin.id)?.name ?? portId;
    if (pin?.setting === "image") {
      if (value.type !== "image") throw new Error(`"${name}" takes an image, not ${aValueOf(value.type)}`);
      return { id: pin.id, name, image: mediaGraph(value) };
    }
    if (pin?.setting === "text") {
      if (value.type !== "text" && value.type !== "number" && value.type !== "boolean") {
        throw new Error(`"${name}" takes text, not ${aValueOf(value.type)}`);
      }
      return { id: pin.id, name, text: String(value.value) };
    }
    throw new Error(`This version of Pragma has no "${portId}" pin on a Load Canvas`);
  });
}

/** Ask once per scope the picture reads from. Stop at the first refusal
 * and name the layers that need it. */
async function ensureCanvasLayers(
  context: Pick<NodeExecutionContext, "access" | "ensureCapability" | "flowPath">,
  canvasPath: string,
  replaced?: ReadonlySet<string>,
): Promise<void> {
  const read = (await context.access.canvasLayers?.("flow", context.flowPath, canvasPath)) ?? [];
  const layers = canvasReadsForRun(read, replaced);
  const layerOf = formatAddressLink(resolveDeclaredPath(dirnameOf(context.flowPath), canvasPath));
  for (const scope of new Set(layers.map((layer) => layer.scope))) {
    const path = formatAddressLink(parseRootedPath(scope));
    if (!(await context.ensureCapability({ type: "readLayers", path, layerOf }))) {
      const names = layers.filter((layer) => layer.scope === scope).map((layer) => `"${layer.name}"`);
      throw new Error(`Permission denied to draw the layers ${names.join(", ")} of "${canvasPath}" from "${scope}"`);
    }
  }
}

const timedMedia = (context: NodeExecutionContext, declared: string, read: ClipFacts | SoundFacts): Media =>
  fileMedia(addressOf(context, declared), read.digest, read.mediaType, sizeAndLength(read));

// loadImage's read for a clip or a sound, which the run holds by reference: a
// node that sends it on has the host read the bytes then, under the Flow's
// grants. Undefined for an optional node with nothing picked.
async function timedRead<Kind extends "video" | "audio">(
  kind: Kind,
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
): Promise<{ declared: string; read: Extract<FlowReadResult, { kind: Kind }> } | undefined> {
  const video = kind === "video";
  const { path: declared, wired } = nodePath(node, inputs, context);
  if (!declared) {
    if (configBoolean(node, "optional")) return undefined;
    if (wired) throw new Error("Nothing reached its path input");
    throw new Error(`Drag ${video ? "a clip" : "an audio file"} from the tree onto this node`);
  }
  // Before anything is asked: a grant to read what the node refuses is no use.
  if (video && !videoMediaTypeForPath(declared)) throw new Error(notAVideo(declared));
  if (!video && !audioMediaTypeForPath(declared)) throw new Error(notAudio(declared));
  const granted = await context.ensureCapability(readCapability(context, declared, wired));
  if (!granted) throw new Error(`Permission denied to read "${declared}"`);
  const read = await context.access.read("flow", context.flowPath, declared);
  if (read.kind !== kind) throw new Error(`"${declared}" is no longer ${video ? "a video clip" : "an audio file"}`);
  return { declared, read: read as Extract<FlowReadResult, { kind: Kind }> };
}

// A fact a file's header doesn't give leaves its output out, as an unwired one.
const numberOutputs = (facts: Record<string, number | null>): Record<string, PortValue> =>
  Object.fromEntries(
    Object.entries(facts).flatMap(([port, value]) => (value === null ? [] : [[port, { type: "number", value }]])),
  );

const loadVideo: NodeExecutor = async (node, inputs, context): Promise<Record<string, PortValue>> => {
  const loaded = await timedRead("video", node, inputs, context);
  if (!loaded) return {};
  const { declared, read } = loaded;
  const { width, height, duration, frameRate } = read;
  return {
    video: { type: "video", ...timedMedia(context, declared, read) },
    name: { type: "text", value: loadedName(context, declared) },
    ...numberOutputs({ width, height, duration, fps: frameRate }),
    ...(width !== null && height !== null
      ? { aspect_ratio: { type: "text", value: formatAspectRatio(width, height) } }
      : {}),
    path: outputPath(context, declared),
  };
};

const loadAudio: NodeExecutor = async (node, inputs, context): Promise<Record<string, PortValue>> => {
  const loaded = await timedRead("audio", node, inputs, context);
  if (!loaded) return {};
  const { declared, read } = loaded;
  return {
    audio: { type: "audio", ...timedMedia(context, declared, read) },
    name: { type: "text", value: loadedName(context, declared) },
    ...numberOutputs({ duration: read.duration }),
    path: outputPath(context, declared),
  };
};

// loadImage's read with the *folder* as the capability, as in loadFolderNote.
// No OS-pick fallback: this node is always space-sourced, so an unset
// selection is an error, not an ephemeral-pick lookup.
const loadFolderImage: NodeExecutor = async (node, _inputs, context) => {
  const folderPath = configString(node, "folderPath");
  const imagePath = configString(node, "imagePath");
  if (!folderPath || !imagePath) throw new Error(`No image selected for node "${node.id}"`);
  if (!rasterImageMediaTypeForPath(imagePath)) throw new Error(notARasterImage(imagePath));
  const granted = await context.ensureCapability({ type: "readFile", path: folderPath });
  if (!granted) throw new Error(`Permission denied to read images in "${folderPath}"`);
  const result = await context.access.read("flow", context.flowPath, imagePath);
  if (result.kind !== "image") throw new Error(`"${imagePath}" is no longer an image`);
  const image = imageRead(context, imagePath, result);
  return {
    ...(await imageOutputs(context, image, loadedName(context, imagePath))),
    path: outputPath(context, imagePath),
  };
};

export function generationModel(
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
) {
  const model = resolveTextInput(inputs, node, "model", context) || undefined;
  return { model, effective: model ?? context.defaultTextModel };
}

async function generationRequest(
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
): Promise<GenerateRequestBody> {
  const prompt = imageOnlyPrompt(inputs.prompt, FLOW_NODE_REGISTRY[node.type].label);
  if (!prompt.trim()) throw new Error(`${node.type} node has no prompt connected`);
  const references = checkedImages(prompt, inputs);

  const { model, effective } = generationModel(node, inputs, context);
  const effort = configString(node, EFFORT_KEY) as EffortLevel;
  if (effective === null) throw new Error("Couldn't load the default text model. Try again or choose a model.");
  const agent = flowAgentOf(effective);
  if (isAgentModelRef(effective) && !agent) throw new Error("Choose a supported model for this Flow.");
  if (agent) {
    if (node.type !== "generateText") throw new Error(AGENT_FLOW_NODE_ONLY);
    if (inputs.context || effort) throw new Error(AGENT_FLOW_UNSUPPORTED_SETTINGS);
    if (context.headless) throw new Error(`Run this Flow in the local editor to use ${agent.name}.`);
    if (references.some(({ pin }) => pin > IMAGE_REFERENCE_SLOTS.max)) {
      throw new Error(
        `The prompt's images push a reference past @image_${IMAGE_REFERENCE_SLOTS.max}. Move the wired images to earlier pins.`,
      );
    }
  }
  const granted = await context.ensureCapability({ type: "generateText" });
  if (!granted) throw new Error("Permission denied to run an AI generation");
  if (agent && !(await context.ensureCapability({ type: agent.grant }))) {
    throw new Error(`Permission denied to use ${agent.name}`);
  }

  // Keyed by port id: textGeneration.ts inserts the key as the `@image_1`
  // mention right before the image, the name a prompt types.
  const images = Object.fromEntries(
    await Promise.all(
      references.map(async ({ pin, image }) => [IMAGE_REFERENCE_SLOTS.portId(pin), await imageBytes(context, image)]),
    ),
  );

  const contextAddress = await wiredContext(node, inputs, context);
  return {
    instruction: prompt,
    values: {},
    images,
    model,
    ...(!model && effective !== undefined && { expectedDefault: effective }),
    ...(contextAddress ? { context: contextAddress } : {}),
    ...(effort ? { effort } : {}),
    node: node.id,
  };
}

/** The address a generation's `context` pin brings, once the scopes it
 * sends from are granted; undefined while nothing is wired into it. A
 * connected "" is no path, and a library's file has no context to send.
 * With no one present to ask, only the path's own scope must be granted. */
async function wiredContext(
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
): Promise<string | undefined> {
  const port = FLOW_NODE_REGISTRY[node.type]?.contextPort;
  const wire = port ? inputs[port] : undefined;
  if (wire?.type !== "text") return undefined;
  const text = wire.value.trim();
  if (!text) throw new Error(`${node.type} node has a context wired that carries no path`);
  const rooted = resolveWiredPath(dirnameOf(context.flowPath), text);
  if (isLibraryRoot(rooted.root)) throw new Error(`"${text}" is in a library, which has no context to send`);
  const address = formatAddressLink(rooted);
  if (context.ensureContext) {
    if (!(await context.ensureContext(address))) {
      throw new Error(`Permission denied to send the context of "${formatRootPath(rooted)}"`);
    }
    return address;
  }
  const scope = { root: "space" as const, path: scopeOf(await context.scopes(""), rooted.path) };
  const granted = await context.ensureCapability({ type: "sendContext", path: formatAddressLink(scope) });
  if (!granted) throw new Error(`Permission denied to send files from "${formatRootPath(scope, true)}"`);
  return address;
}

// The indicator is lit for the call alone. A call the run stopped isn't
// reported: the user stopped it, so it failed no one.
async function reported<T extends GenerateResponse | GenerateOptionsResponse | GenerateObjectsResponse>(
  node: FlowNodeInstance,
  context: NodeExecutionContext,
  request: GenerateRequestBody,
  call: () => Promise<T>,
): Promise<T> {
  const model = request.model ?? request.expectedDefault ?? "";
  context.beginLlmActivity(model);
  try {
    const result = await call();
    context.generated?.(node.id, { failed: false, result });
    return result;
  } catch (error) {
    if (!context.signal?.aborted) context.generated?.(node.id, { failed: true, error });
    throw error;
  } finally {
    context.endLlmActivity(model);
  }
}

// What Generate Text hands on by prompt: its reply and every image it was
// given, whether or not the reply names it, since what was wired in was the
// user's choice, then each picture its context sent that the reply names,
// the model's choice. The prompt's images go first, then its pins' in pin
// order, every mention renumbered to its image's place.
function handedOn(reply: string, inputs: Record<string, PortValue>, named: readonly ContextPicture[]): PortValue {
  const carried = promptOf(inputs.prompt).images;
  const given = [
    ...carried.map((image, index) => ({ image, pin: index + 1 })),
    ...wiredReferences(inputs).map(({ pin, image }) => ({ image: { ...image, pin }, pin: carried.length + pin })),
  ];
  const pictures = named.map(({ pin, path, note, mediaType, data }) => ({
    image: { ...inlineMedia(mediaType, data), path, note },
    pin,
  }));
  const all = [...given, ...pictures];
  const text = renumberMentions(
    reply,
    "image",
    all.map((each) => each.pin),
  );
  return { type: "prompt", text, images: all.map((each) => each.image) };
}

const generateText: NodeExecutor = async (node, inputs, context) => {
  const request = await generationRequest(node, inputs, context);
  const result = await reported(node, context, request, () =>
    context.access.generate("flow", context.flowPath, request, context.signal),
  );
  return {
    prompt: handedOn(result.reply, inputs, result.pictures ?? []),
    text: { type: "text", value: result.reply },
    details: detailsOf({ model: result.model, effort: result.effort ?? null }),
  };
};

// A count the config can't read as a whole number falls back to the
// default rather than failing: the node still does what it says.
function optionCount(node: FlowNodeInstance): number {
  const count = Number.parseInt(configString(node, "count"), 10);
  if (!Number.isFinite(count) || count < 1) return GENERATE_OPTIONS_DEFAULT;
  return Math.min(count, GENERATE_OPTIONS_MAX);
}

// The host's options call: the list comes back parsed, never split out of
// free text here.
const generateOptions: NodeExecutor = async (node, inputs, context) => {
  const request = await generationRequest(node, inputs, context);
  const body = { ...request, numOptions: optionCount(node) };
  const result = await reported(node, context, request, () =>
    context.access.generateOptions("flow", context.flowPath, body, context.signal),
  );
  return {
    options: { type: "object", value: result.options },
    details: detailsOf({ model: result.model, effort: result.effort ?? null }),
  };
};

// Unlike Options' count, one that isn't a whole number asks for none: how
// many is then the prompt's to say.
function objectCount(node: FlowNodeInstance): number | undefined {
  const count = Number.parseInt(configString(node, "count"), 10);
  if (!Number.isFinite(count) || count < 1) return undefined;
  return Math.min(count, GENERATE_OBJECTS_MAX);
}

// The host's objects call: the records come back parsed, as Options' list
// does.
const generateObjects: NodeExecutor = async (node, inputs, context) => {
  const request = await generationRequest(node, inputs, context);
  const count = objectCount(node);
  const body = { ...request, ...(count === undefined ? {} : { numObjects: count }) };
  const result = await reported(node, context, request, () =>
    context.access.generateObjects("flow", context.flowPath, body, context.signal),
  );
  return {
    objects: { type: "object", value: result.objects },
    details: detailsOf({ model: result.model, effort: result.effort ?? null }),
  };
};

// Where a prompt is put together (docs/flow.md, prompt). A wire stands
// in for the typed text, even one that brings an empty prompt. No text needs
// renumbering: the wired prompt's images come first, where its own text and
// a wired one name them, and typed text is read only with no prompt wired in.
const prompt: NodeExecutor = async (node, inputs, context, wired) => {
  const brought = inputs.prompt ? promptOf(inputs.prompt) : undefined;
  const broughtImages = brought?.images ?? [];
  const paths = promptImagePaths(node.config);
  if (paths.length > IMAGE_REFERENCES_MAX) {
    throw new Error(`A Prompt holds at most ${IMAGE_REFERENCES_MAX} images, and this one names ${paths.length}`);
  }
  if (paths.length + broughtImages.length > IMAGE_REFERENCES_MAX) {
    throw new Error(
      `The prompt wired in brings ${broughtImages.length} images and this Prompt holds ${paths.length}, past the ${IMAGE_REFERENCES_MAX} a prompt can carry`,
    );
  }
  const text = inputs.text
    ? promptOf(inputs.text).text
    : (brought?.text ?? fillDates(configString(node, "text"), context.clock));
  const images: PromptImage[] = [...broughtImages];
  // Its own images go only by `prompt`: a Prompt wired by its text reads none.
  if (!wired || wired.has("prompt")) {
    for (const path of paths) {
      // Before anything is asked: a grant to read what the node refuses is no use.
      if (!rasterImageMediaTypeForPath(path)) throw new Error(notARasterImage(path));
      if (!(await context.ensureCapability({ type: "readFile", path }))) {
        throw new Error(`Permission denied to read "${path}"`);
      }
      const result = await context.access.read("flow", context.flowPath, path);
      if (result.kind !== "image") throw new Error(`"${path}" is no longer an image`);
      images.push({ ...imageRead(context, path, result), path: rootPathOf(context.flowPath, path) });
    }
  }
  const folder = dirnameOf(context.flowPath);
  const located = ({ path }: { path?: string }): RootedPath | undefined => {
    try {
      return path ? parseRootedPath(path.replace(/^\//, "")) : undefined;
    } catch {
      return undefined;
    }
  };
  const files = {
    image: [...broughtImages.map(located), ...paths.map((path) => readWrittenPath(folder, path, "markdown")?.target)],
    video: brought?.videos?.map(located),
    audio: brought?.audio?.map(located),
  };
  return {
    prompt: { type: "prompt", ...brought, text, images },
    text: { type: "text", value: linkPromptMedia(text, files) },
  };
};

// A static source with no inputs: the typed-in text, its dates filled.
const textSource: NodeExecutor = async (node, _inputs, context) => ({
  text: { type: "text", value: fillDates(configString(node, "text"), context.clock) },
});

// The card and App mode only ever store one of the options, so a pick that
// isn't one came from a caller outside the app, or a hand edit. Refused
// rather than passed on: it's a value the form could never have given.
//
// Dates are filled after that check, which compares the text as typed.
const choice: NodeExecutor = async (node, _inputs, context) => {
  const options = choiceOptions(node.config);
  const picked = configString(node, "text");
  if (picked && !options.includes(picked)) {
    throw new Error(`"${picked}" isn't one of this Choice's options: ${options.join(", ") || "it has none"}`);
  }
  return { text: { type: "text", value: fillDates(picked || (options[0] ?? ""), context.clock) } };
};

// The value as stored, never stepped here: an editor moves it on after the
// run, so the run gives the value the card showed when it began.
const int: NodeExecutor = async (node) => {
  const text = configString(node, "value");
  const value = intValue(text);
  if (value === undefined) {
    throw new Error(`"${text}" isn't a whole number from ${Number.MIN_SAFE_INTEGER} to ${Number.MAX_SAFE_INTEGER}`);
  }
  return { int: { type: "number", value } };
};

// Only the variables the expression names need a wire, so one using a and
// b leaves c free.
const mathExpression: NodeExecutor = async (node, inputs) => {
  const value = evaluateMathExpression(configString(node, "expression"), (name) => {
    const input = inputs[name];
    if (input?.type !== "number") throw new Error(`The expression uses ${name}, and nothing is wired into it`);
    return input.value;
  });
  return { number: { type: "number", value } };
};

/** A text as an error quotes it: its first 40 characters. */
export function quotedText(text: string): string {
  return `"${text.length > 40 ? `${text.slice(0, 40)}…` : text}"`;
}

// A text that is no number fails rather than reading as 0, which a Math
// Expression would take for a real one.
const textToNumber: NodeExecutor = async (_node, inputs) => {
  const input = inputs.text;
  if (input?.type !== "text") throw new Error("Text to Number has no text connected");
  const value = decimalValue(input.value);
  if (value === undefined) throw new Error(`${quotedText(input.value)} isn't a number`);
  return { number: { type: "number", value } };
};

// The sign stays in front of the zeros, so -7 at three digits is -007. Only a
// whole number pads: a fraction's digits have no count to pad to.
const numberToText: NodeExecutor = async (node, inputs) => {
  const input = inputs.number;
  if (input?.type !== "number") throw new Error("Number to Text has no number connected");
  const digits = numberToTextDigits(node.config);
  if (!Number.isInteger(input.value) || digits === 0) return { text: { type: "text", value: String(input.value) } };
  const sign = input.value < 0 ? "-" : "";
  return { text: { type: "text", value: sign + String(Math.abs(input.value)).padStart(digits, "0") } };
};

// What Write Note and Add to Note check before writing: the note, its text,
// the grant. The markdown check repeats the drop target's, in case the file
// at this path was renamed or replaced since it was dropped in.
async function noteToWrite(
  node: FlowNodeInstance,
  inputs: Record<string, PortValue>,
  context: NodeExecutionContext,
): Promise<{ notePath: string; text: string }> {
  const { path: notePath, wired } = nodePath(node, inputs, context);
  if (!notePath)
    throw new Error(wired ? "Nothing reached its path input" : "Drag the note to write into onto this node");
  if (!isMarkdownFile(notePath)) throw new Error(`"${notePath}" is no longer a markdown note`);
  const text = inputs.text?.type === "text" ? inputs.text.value : undefined;
  if (text === undefined) throw new Error(`${FLOW_NODE_REGISTRY[node.type]?.label} has no text connected`);
  const granted = await context.ensureCapability(writeCapability(context, notePath, wired));
  if (!granted) throw new Error(`Permission denied to write "${notePath}"`);
  return { notePath, text };
}

const writeNote: NodeExecutor = async (node, inputs, context) => {
  const { notePath, text } = await noteToWrite(node, inputs, context);
  await context.access.write("flow", context.flowPath, notePath, text);
  return { path: outputPath(context, notePath) };
};

// Write Note's write, into a folder under a name. The grant asked is the
// folder's, which covers every note written directly in it; the name is
// repaired into one file name, so a wired one never reaches outside it.
const writeFolderNote: NodeExecutor = async (node, inputs, context) => {
  const { path: folderPath, wired } = nodePath(node, inputs, context);
  if (!folderPath)
    throw new Error(wired ? "Nothing reached its path input" : "Drag the folder to write into onto this node");
  const typed = resolveTextInput(inputs, node, "name", context);
  if (!typed.trim()) throw new Error("Write Folder Note has no name for the note");
  const stem = fileStemFor(typed, /\.md$/i);
  if (!stem) throw new Error(`"${typed}" can't name a note`);
  const text = inputs.text?.type === "text" ? inputs.text.value : undefined;
  if (text === undefined) throw new Error("Write Folder Note has no text connected");
  const granted = await context.ensureCapability(writeCapability(context, folderPath, wired));
  if (!granted) throw new Error(`Permission denied to write in "${folderPath}"`);
  const folder = resolveDeclaredPath(dirnameOf(context.flowPath), folderPath);
  const name = `${stem}.md`;
  const notePath = formatAddressLink(fileIn(folder, name));
  await context.access.write("flow", context.flowPath, notePath, text);
  return { path: outputPath(context, notePath) };
};

// Write Folder Note's write for a picture, which the host draws at full size.
// The grant is the folder's; what happens to a name already there is the
// node's setting, settled by the host as it writes.
const saveImage: NodeExecutor = async (node, inputs, context): Promise<Record<string, PortValue>> => {
  const { path: folderPath, wired } = nodePath(node, inputs, context);
  if (!folderPath)
    throw new Error(wired ? "Nothing reached its folder input" : "Drag the folder to save into onto this node");
  const { image } = inputs;
  if (image?.type !== "image") {
    if (!context.wiredInputs?.has("image")) throw new Error("Save Image has no image connected");
    context.report?.(node.id, ["Nothing to save: its image input brought no image."]);
    return {};
  }
  const settings = saveImageSettings(node.config);
  if ("message" in settings) throw new Error(settings.message);
  const typed = resolveTextInput(inputs, node, "name", context);
  if (!typed.trim()) throw new Error("Save Image has no name for the image");
  const name = savedImageName(typed, settings.type);
  if (!name) throw new Error(`"${typed}" can't name an image`);
  const folder = resolveDeclaredPath(dirnameOf(context.flowPath), folderPath);
  const target = fileIn(folder, name);
  if (settings.ifNameTaken === "overwrite") {
    const key = entryNameKey(formatDeclaredPath(target));
    if (madeFrom(image).some((path) => entryNameKey(path) === key)) {
      throw new Error(`Can't overwrite "${formatRootPath(target)}": the picture was made from it`);
    }
  }
  const granted = await context.ensureCapability(writeCapability(context, folderPath, wired));
  if (!granted) throw new Error(`Permission denied to write in "${folderPath}"`);
  const request = { ...settings, targetPath: formatAddressLink(target), image: mediaGraph(image) };
  const { path, kept } = await context.access.saveImage("flow", context.flowPath, request);
  const saved = parseRootedPath(path);
  const shown = basenameOf(saved.path);
  context.report?.(node.id, [kept ? `Kept ${shown}, which was already there.` : `Saved as ${shown}.`]);
  if (!kept) context.wrote?.(path);
  return { path: { type: "text", value: formatRootPath(saved) } };
};

const addToNote: NodeExecutor = async (node, inputs, context) => {
  const { notePath, text } = await noteToWrite(node, inputs, context);
  await context.access.addToNote("flow", context.flowPath, notePath, text, affixModeOf(node));
  return { path: outputPath(context, notePath) };
};

// A wired input wins, then what the card's own control holds; a column given
// neither is left out of the object, so the Table fills in what a new row
// gets, from the Table as it is on disk when the row is added.
const makeObject: NodeExecutor = async (node, inputs, context) => {
  const { columns, values } = columnPinsConfig(node.config);
  const object: Record<string, string | number | boolean> = {};
  for (const column of columns) {
    const input = inputs[column.id];
    if (input) object[column.id] = wiredFieldValue(column, input);
    else if (values[column.id])
      object[column.id] = typedFieldValue(column, fillDates(values[column.id], context.clock));
  }
  return { object: { type: "object", value: object } };
};

// A column takes its pin's wire, else the row's field for it, else what the
// card holds: everything wired over everything typed. Given none, it is left
// to the Table, which fills in a new row's value from itself.
const addRow: NodeExecutor = async (node, inputs, context) => {
  const { path: tablePath, wired } = nodePath(node, inputs, context);
  if (!tablePath)
    throw new Error(wired ? "Nothing reached its path input" : "Drag the Table to add rows to onto this node");
  if (!isTableFile(tablePath)) throw new Error(`"${tablePath}" is no longer a table`);
  const { values } = columnPinsConfig(node.config);
  const columns = addRowColumns(node.config);
  const row: Record<string, string> = {};
  for (const column of columns) if (values[column.id]) row[column.id] = fillDates(values[column.id], context.clock);
  const input = inputs[ADD_ROW_INPUT];
  if (input?.type === "object") Object.assign(row, cellTexts(input.value));
  for (const column of columns) {
    const pinned = inputs[column.id];
    if (pinned) row[column.id] = cellText(pinned);
  }
  const granted = await context.ensureCapability(writeCapability(context, tablePath, wired));
  if (!granted) throw new Error(`Permission denied to write "${tablePath}"`);
  const { path } = await context.access.addRow("flow", context.flowPath, tablePath, row);
  context.wrote?.(path);
  return { path: outputPath(context, tablePath) };
};

// The row is found where the Table is written: by its id alone when it was
// read from this Table with one, so it is found wherever it moved and however
// it changed, unless `onlyUnchanged` refuses a changed one; else by every field
// of `row`, at the place it was read first. A column takes what Add Row's
// would; one given nothing keeps what the row holds.
const updateRow: NodeExecutor = async (node, inputs, context) => {
  const { path: tablePath, wired } = nodePath(node, inputs, context);
  if (!tablePath) throw new Error(wired ? "Nothing reached its path input" : "Drag the Table to update onto this node");
  if (!isTableFile(tablePath)) throw new Error(`"${tablePath}" is no longer a table`);
  const found = inputs[UPDATE_ROW_INPUT];
  if (!found) throw new Error("No row to change: wire one into its row input");
  if (found.type !== "object") throw new Error("Its row input isn't a record of fields");
  const match = matchTexts(found.value);
  const { values } = columnPinsConfig(node.config);
  const columns = updateRowColumns(node.config);
  const row: Record<string, string> = {};
  for (const column of columns) if (values[column.id]) row[column.id] = fillDates(values[column.id], context.clock);
  const input = inputs[UPDATE_ROW_VALUES_INPUT];
  if (input?.type === "object") Object.assign(row, cellTexts(input.value));
  for (const column of columns) {
    const pinned = inputs[column.id];
    if (pinned) row[column.id] = cellText(pinned);
  }
  if (Object.keys(row).length === 0) throw new Error("Nothing to set: give a column a value, wired or typed");
  const granted = await context.ensureCapability(writeCapability(context, tablePath, wired));
  if (!granted) throw new Error(`Permission denied to write "${tablePath}"`);
  const read = rowPlace(found.value);
  const ours = read && read.table === addressOf(context, tablePath) ? read : undefined;
  const request = {
    match,
    values: row,
    ...(ours ? { place: ours.index } : {}),
    ...(ours?.id ? { id: ours.id } : {}),
    ...(configBoolean(node, "onlyUnchanged") ? { onlyUnchanged: true } : {}),
  };
  const { path } = await context.access.updateRow("flow", context.flowPath, tablePath, request);
  context.wrote?.(path);
  return { path: outputPath(context, tablePath) };
};

// Each row as the cells a Table stores, by column id, as Add Row makes its
// one row's.
function rowCells(input: PortValue | undefined): Record<string, string>[] {
  if (!input) throw new Error("Write Table has no rows connected");
  if (input.type !== "object" || !Array.isArray(input.value)) throw new Error("Its rows input isn't a list of rows");
  return input.value.map((row, index) => {
    try {
      return cellTexts(row);
    } catch (error) {
      throw new Error(`Row ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

// Write Folder Note's write for a Table, shaped as the node recorded the
// Table dragged onto it, so the run never reads that one. The grant is the
// folder's, covering every Table written directly in it.
const writeTable: NodeExecutor = async (node, inputs, context) => {
  const { path: folderPath, wired } = nodePath(node, inputs, context);
  if (!folderPath)
    throw new Error(wired ? "Nothing reached its path input" : "Drag the folder to write into onto this node");
  const typed = resolveTextInput(inputs, node, "name", context);
  if (!typed.trim()) throw new Error("Write Table has no name for the Table");
  const stem = fileStemFor(typed, /\.table\.html$/i);
  if (!stem) throw new Error(`"${typed}" can't name a Table`);
  if (!configString(node, "tablePath")) throw new Error("Drag a Table onto this node for its columns");
  const shape: TableShape = recordedShape(node.config);
  const rows = rowCells(inputs.rows);
  const granted = await context.ensureCapability(writeCapability(context, folderPath, wired));
  if (!granted) throw new Error(`Permission denied to write in "${folderPath}"`);
  const folder = resolveDeclaredPath(dirnameOf(context.flowPath), folderPath);
  const name = `${stem}${TABLE_EXTENSION}`;
  const tablePath = formatAddressLink(fileIn(folder, name));
  const { path } = await context.access.writeTable("flow", context.flowPath, tablePath, shape, rows);
  context.wrote?.(path);
  return { path: outputPath(context, tablePath) };
};

// A graph annotation, not a computation — no ports, so nothing to read and
// nowhere for a result to go. Still needs an entry here (the runner errors
// on any node type missing one), just one that does nothing. See
// FLOW_NODE_REGISTRY's comment entry.
const comment: NodeExecutor = async () => {
  return {};
};

// `true` resolves connected-or-fallback like the text widgets. Only a wired
// `text` (a plain port, no widget fallback) is affixed to the pick: "Prepend"
// gives text + pick, "Append" pick + text — the position describes what
// happens to `text`, not to the pick.
const toggleText: NodeExecutor = async (node, inputs, context) => {
  const condition = resolveBooleanInput(inputs, node, "true");
  const picked = resolveTextInput(inputs, node, condition ? "on_true" : "on_false", context);
  const source = inputs.text;
  if (source?.type !== "text") return { text: { type: "text", value: picked } };
  const value = affixModeOf(node) === "append" ? picked + source.value : source.value + picked;
  return { text: { type: "text", value } };
};

// Pure passthrough — see FLOW_NODE_REGISTRY's showText entry for why it
// still has an output instead of being a dead-end sink.
const showText: NodeExecutor = async (_node, inputs) => {
  return { text: inputs.text ?? { type: "text", value: "" } };
};

// Same pure passthrough as showText above, for an object port. An
// unconnected input shows `{}` rather than nothing, so the node reads as
// "an empty record" instead of looking like it failed.
const showObject: NodeExecutor = async (_node, inputs) => {
  return { object: inputs.object ?? { type: "object", value: {} } };
};

// A record's field as one text: a number in figures, a boolean as true or
// false, nothing as "". A list or a group of fields is no one text, so it
// fails, naming the field, rather than reading as "[object Object]".
function fieldText(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (Array.isArray(value)) throw new Error(`Field "${key}" is a list, not a single value`);
  if (typeof value === "object" && value !== null) {
    throw new Error(`Field "${key}" is a group of fields, not a single value`);
  }
  return value == null ? "" : String(value);
}

// Top-level fields only, and a nested one fails rather than being written
// out as JSON: that dump is the object-to-text conversion FlowPortType's
// exact-match rule keeps out of the graph. A missing key names the ones the
// record does have, so a typo takes one read to fix. A slot with no key
// outputs nothing, so a freshly added row can't fail the rest.
const getField: NodeExecutor = async (node, inputs, _context, wired) => {
  const input = inputs.object;
  if (input?.type !== "object") throw new Error("Nothing is connected to its object input");
  const record = input.value;
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw new Error("Its object input isn't a record of fields");
  }
  const outputs: Record<string, PortValue> = {};
  for (const slot of activeSlots(GET_FIELD_SLOTS, node, (port) => wired?.has(port) ?? false)) {
    const key = configString(node, GET_FIELD_SLOTS.configKey(slot));
    if (!key.trim()) continue;
    if (!Object.hasOwn(record, key)) {
      const keys = Object.keys(record);
      throw new Error(
        keys.length > 0 ? `No field "${key}" (it has ${keys.join(", ")})` : `No field "${key}" (its input is empty)`,
      );
    }
    outputs[GET_FIELD_SLOTS.portId(slot)] = { type: "text", value: fieldText(record as Record<string, unknown>, key) };
  }
  if (Object.keys(outputs).length === 0) throw new Error("Choose a field to read");
  return outputs;
};

// An empty box adds no separator. A wired text or a list item keeps its
// place even when empty.
//
// A wired list wins over the texts, as Replace Selection's list wins over
// its text. Only texts join: a row or a number in it fails the node rather
// than reading as "[object Object]".
const joinText: NodeExecutor = async (node, inputs, context) => {
  const separator = resolveTextInput(inputs, node, "separator", context);
  const list = inputs.list;
  if (list?.type === "object") {
    if (!Array.isArray(list.value)) throw new Error("Join Text's list isn't a list. Wire For Each End's list into it.");
    const odd = list.value.findIndex((entry) => typeof entry !== "string");
    if (odd !== -1) throw new Error(`Join Text joins texts, and item ${odd + 1} of its list isn't one.`);
    return { text: { type: "text", value: list.value.join(separator) } };
  }
  const texts = activeSlots(JOIN_TEXT_SLOTS, node, (port) => inputs[port] !== undefined).flatMap((slot) => {
    const port = JOIN_TEXT_SLOTS.portId(slot);
    if (inputs[port]?.type !== "text" && configString(node, port) === "") return [];
    return [resolveTextInput(inputs, node, port, context)];
  });
  return { text: { type: "text", value: texts.join(separator) } };
};

/** A node's failure for want of what only a user gives, a picked image or
 * the document a toolkit button was clicked in: a run reports it apart from
 * the node's own failures. */
export class NeedsUserError extends Error {}

/** The items a For Each runs its zone over: the list wired into it, which
 * must be one. */
export function forEachItems(input: PortValue | undefined): unknown[] {
  if (input === undefined) throw new Error("For Each needs a list. Wire one into it, such as Load Table's rows.");
  if (input.type !== "object" || !Array.isArray(input.value)) {
    throw new Error("For Each's input isn't a list. Wire a list into it, such as Load Table's rows.");
  }
  return input.value;
}

// A run hands a For Each's zone its items and collects into its End
// (flowRuntime.ts), so a node of either type reaching its executor is one no
// zone holds.
const zoneOnly: NodeExecutor = async (node) => {
  throw new Error(`${FLOW_NODE_REGISTRY[node.type]?.label ?? node.type} runs only as part of a For Each zone.`);
};

// One pass over `source`, so a slot's value is never read for placeholders:
// a wired note that mentions `{{$date}}` keeps it. A slot fills only with a
// name of word characters and a connected value, the first of a repeated
// name winning, so no slot can take a value the host fills.
//
// A named, wired slot wins over the record's field of that name, so one
// value can be overridden while the rest come from the record.
const templateVariables: NodeExecutor = async (node, inputs, context) => {
  const source = inputs.source?.type === "text" ? inputs.source.value : "";
  const slots = new Map<string, string>();
  for (const slot of activeSlots(TEMPLATE_VARIABLE_SLOTS, node, (port) => inputs[port] !== undefined)) {
    const name = configString(node, TEMPLATE_VARIABLE_SLOTS.configKey(slot)).trim();
    const value = inputs[TEMPLATE_VARIABLE_SLOTS.portId(slot)];
    if (/^\w+$/.test(name) && value?.type === "text" && !slots.has(name)) slots.set(name, value.value);
  }
  let record: Record<string, unknown> | undefined;
  if (inputs.object) {
    const value = inputs.object.type === "object" ? inputs.object.value : undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Its object input isn't a record of fields");
    }
    record = value as Record<string, unknown>;
  }
  const dates = dateFill(context.clock);
  const fill = (name: string, format: string | undefined) => {
    if (format !== undefined) return dates(name, format);
    const slot = slots.get(name);
    if (slot !== undefined) return slot;
    if (record && Object.hasOwn(record, name)) return fieldText(record, name);
    return dates(name, format);
  };
  return { text: { type: "text", value: fillPlaceholders(source, fill) } };
};

// Path math, so it reads nothing and asks for nothing. `base` names a
// document whose folder the path is read from, or with a trailing `/` that
// folder itself. The node turns a link into a path, or with `as_link` a path
// into a link, so what it reads `path` as follows from what it gives.
const resolvePath: NodeExecutor = async (node, inputs, context) => {
  const reference = resolveTextInput(inputs, node, "path", context).trim();
  if (!reference) throw new Error("Resolve Path has no path to resolve");
  const baseText = resolveTextInput(inputs, node, "base", context).trim();
  const base = baseText ? formatRootedPath(resolveWiredPath(dirnameOf(context.flowPath), baseText)) : context.flowPath;
  const baseDir = baseText.endsWith("/") ? base : dirnameOf(base);
  const asLink = resolveBooleanInput(inputs, node, "as_link");
  const target = asLink ? resolveWiredPath(baseDir, reference) : resolveDeclaredPath(baseDir, reference);
  const folder = reference.endsWith("/");
  if (!asLink) {
    return { path: { type: "text", value: formatRootPath(target, folder) } };
  }
  const link = formatWrittenPath(baseDir, target, { form: "markdown", scopes: await context.scopes(baseDir), folder });
  if (link === undefined) throw new Error(`A document in a library can only link inside it, not to "${reference}"`);
  return { path: { type: "text", value: link } };
};

// A folder's own `/` is dropped as the path is read, so a folder gives the
// one above it, never itself.
const parentFolder: NodeExecutor = async (_node, inputs, context) => {
  const text = inputs.path?.type === "text" ? inputs.path.value.trim() : "";
  if (!text) throw new Error("Parent Folder has no path connected");
  const target = resolveWiredPath(dirnameOf(context.flowPath), text);
  if (target.path === "") throw new Error(`"${text}" is a top folder, with none above it`);
  return { folder: { type: "text", value: formatRootPath({ root: target.root, path: dirnameOf(target.path) }, true) } };
};

// Named rather than an empty read: a graph run without its document would
// otherwise compute from nothing and look like it worked.
function boundDocument(context: NodeExecutionContext): DocumentPort {
  if (!context.document) {
    throw new NeedsUserError("No document to act on. Run this flow from a document's Tools tab.");
  }
  return context.document;
}

const currentDocument: NodeExecutor = async (node, _inputs, context) => {
  const document = boundDocument(context);
  // Before the grant: a run about to fail shouldn't ask for anything.
  if (configBoolean(node, "requireSelection") && !document.hasSelection) throw new Error("Select some text first");
  if (!(await context.ensureCapability({ type: "readCurrentDocument" }))) {
    throw new Error("Permission denied to read the open document");
  }
  const { content, selection } = document.read();
  const file = parseRootedPath(document.path);
  return {
    ...noteOutputs(stripExtension(basenameOf(file.path)), content),
    path: { type: "text", value: formatRootPath(file) },
    selection: { type: "text", value: selection },
    has_selection: { type: "boolean", value: selection !== "" },
  };
};

// A list wins over a single text when both are wired. Nothing wired is
// refused rather than read as "": replacing with nothing would propose
// deleting the user's selection.
function replacementsFrom(inputs: Record<string, PortValue>): string[] {
  const options = inputs.options;
  if (options?.type === "object") {
    const list = options.value;
    if (!Array.isArray(list) || !list.length || !list.every((entry) => typeof entry === "string")) {
      throw new Error("Its options input isn't a list of text");
    }
    return list;
  }
  if (inputs.text?.type === "text") return [inputs.text.value];
  throw new Error("Nothing is connected to its text or options input");
}

const replaceSelection: NodeExecutor = async (_node, inputs, context) => {
  const document = boundDocument(context);
  document.replaceSelection(replacementsFrom(inputs));
  return {};
};

const activeRow: NodeExecutor = async (_node, _inputs, context, wired) => {
  const document = boundDocument(context);
  const table = rowsTableOf(document);
  const active = document.activeRow;
  if (!table || !document.rows || !active) throw new NeedsUserError("Focus a row in a Table first");
  const outputs: Record<string, PortValue> = { path: outputPath(context, table) };
  if (wired && !wired.has("row")) return outputs;
  if (!(await context.ensureCapability({ type: "readCurrentDocument" }))) {
    throw new Error("Permission denied to read the open document");
  }
  document.read();
  const { record } = rowReader(context, table, document.rows.columns);
  outputs.row = { type: "object", value: record(active.row, active.place, active.row.id) };
  return outputs;
};

function itemLabel(item: unknown, index: number, template: string, compareField: string, markdown: boolean) {
  const object = typeof item === "object" && item !== null;
  const ranges: { from: number; to: number }[] = [];
  const values: Record<string, string> = Object.create(null);
  if (!template.trim()) return { label: object ? JSON.stringify(item) : String(item), ranges, values };
  let label = "";
  let at = 0;
  for (const match of template.matchAll(placeholderPattern())) {
    const [whole, key, format] = match;
    if (format !== undefined) continue;
    let value: string;
    if (key === "index") value = String(index + 1);
    else if (!object && key === "item") value = String(item);
    else if (object && !Array.isArray(item) && Object.hasOwn(item, key)) {
      value = fieldText(item as Record<string, unknown>, key);
    } else continue;
    label += template.slice(at, match.index);
    if (markdown) values[key] = value;
    else if (key === compareField && key !== "index")
      ranges.push({ from: label.length, to: label.length + value.length });
    label += value;
    at = match.index + whole.length;
  }
  return { label: label + template.slice(at), ranges, values };
}

const selectItem: NodeExecutor = async (node, inputs, context) => {
  const items = inputs.list?.type === "object" ? inputs.list.value : undefined;
  if (!Array.isArray(items)) throw new Error("Select Item needs a list");
  let index = 0;
  if (items.length) {
    if (!context.selectItem) throw new NeedsUserError("Select Item needs a user to choose an item");
    const template = resolveTextInput(inputs, node, "template", context);
    const compareTo = resolveTextInput(inputs, node, "compare_to", context).trim();
    const field = resolveTextInput(inputs, node, "compare_field", context).trim();
    const markdown = resolveBooleanInput(inputs, node, "markdown") && !!template.trim();
    const labels = items.map((item, i) => itemLabel(item, i, template, field, markdown));
    const allowSkip = resolveBooleanInput(inputs, node, "allow_skip");
    const request: SelectItemRequest = {
      prompt: resolveTextInput(inputs, node, "prompt", context).trim() || "Select an item",
      options: labels.map(({ label }) => label),
      allowSkip,
    };
    if (markdown) {
      request.markdown = { template, values: labels.map(({ values }) => values) };
      if (compareTo && field !== "index" && labels.some(({ values }) => Object.hasOwn(values, field))) {
        request.markdown.compare = { field, text: compareTo };
      }
    } else if (compareTo && labels.some(({ ranges }) => ranges.length)) {
      request.comparison = { text: compareTo, ranges: labels.map(({ ranges }) => ranges) };
    }
    index = await context.selectItem(request);
    context.signal?.throwIfAborted();
    if (!Number.isSafeInteger(index) || index < (allowSkip ? 0 : 1) || index > items.length) {
      throw new Error("Select an item from the list");
    }
  }
  const outputs: Record<string, PortValue> = {
    index: { type: "number", value: index },
    selected: { type: "boolean", value: index !== 0 },
  };
  if (index) outputs.item = { type: "object", value: items[index - 1] };
  return outputs;
};

// A list shows a line per entry, as Replace Selection steps through one. With
// no button behind the run, the text it passes on is all there is to show.
const showResult: NodeExecutor = async (_node, inputs, context) => {
  const lines = replacementsFrom(inputs);
  context.document?.showResult(lines);
  return { text: { type: "text", value: lines.join("\n\n") } };
};

/** Why a Button's click stops before it asks for anything, or undefined. The
 * Button checks it first, and a click checks it before asking for its run's
 * grants: a click about to stop shouldn't ask. Nothing wired is refused, not
 * run as a no-op, which would look as if it had worked. */
export function buttonStop(
  node: FlowNodeInstance,
  document: DocumentPort,
  wired: ReadonlySet<string> | undefined,
): string | undefined {
  if (wired?.size === 0) return "Nothing is wired from it, so a click would run nothing";
  if (wired?.has("selected_rows") && !document.rows) {
    return "Its selected rows come from a Table: click it in one, with rows selected";
  }
  if (wired?.has("selected_rows") && document.rows?.rows.length === 0) return "Select some rows first";
  if (configBoolean(node, "requireSelection") && !document.hasSelection) return "Select some text first";
  return undefined;
}

// The document is read only when a wire takes its selection, text or
// selected rows, so a Button that hands on just its path asks for nothing.
// Rows pass the same read, which refuses a private document. A Table's
// selected rows go on as Load Table hands on its rows: keyed by column id,
// a `media` or `path` value from the root.
const button: NodeExecutor = async (node, _inputs, context, wired) => {
  const document = boundDocument(context);
  const stop = buttonStop(node, document, wired);
  if (stop) throw new Error(stop);
  const outputs: Record<string, PortValue> = {
    path: { type: "text", value: formatRootPath(parseRootedPath(document.path)) },
  };
  const reads = (port: string) => !wired || wired.has(port);
  if (!reads("selection") && !reads("raw") && !reads("selected_rows")) return outputs;
  if (!(await context.ensureCapability({ type: "readCurrentDocument" }))) {
    throw new Error("Permission denied to read the open document");
  }
  const { content, selection } = document.read();
  const ticked = document.rows;
  const table = rowsTableOf(document);
  if (ticked && table && reads("selected_rows")) {
    const { record } = rowReader(context, table, ticked.columns);
    const handed = ticked.rows.map((row, index) => record(row, ticked.places?.[index], row.id));
    outputs.selected_rows = { type: "object", value: handed };
  }
  if (reads("selection") || reads("raw")) {
    outputs.selection = { type: "text", value: selection };
    outputs.raw = { type: "text", value: content };
  }
  return outputs;
};

// With no one looking, as in a run from outside the app, it opens nothing
// and fails nothing: there is nowhere to show the file.
const openToSide: NodeExecutor = async (node, inputs, context) => {
  if (!context.openToSide) return {};
  const { path } = nodePath(node, inputs, context);
  if (!path) throw new Error("Nothing to open: wire a path into it, or drag a file onto it");
  const rooted = resolveDeclaredPath(dirnameOf(context.flowPath), path);
  if (isLibraryRoot(rooted.root)) throw new Error(`"${path}" is in a library, which this node can't reach`);
  await context.openToSide(formatRootedPath(rooted));
  return {};
};

// Every registered type and only those, so a type the registry gains without
// an executor fails to compile here rather than at its first run.
export const NODE_EXECUTORS: Record<string, NodeExecutor> = {
  forEach: zoneOnly,
  forEachEnd: zoneOnly,
  loadRow,
  loadRandomRow,
  loadTableRows,
  loadClass,
  matchRows,
  matchDocuments,
  resolveReferences,
  makeObject,
  addRow,
  updateRow,
  writeTable,
  chart,
  loadNote,
  loadFolderNote,
  loadImage,
  loadCanvas,
  loadFolderImage,
  saveImage,
  loadVideo,
  loadAudio,
  volume,
  brightnessContrast: adjustment,
  hueSaturation: adjustment,
  grayscale: adjustment,
  sepia: adjustment,
  invert: adjustment,
  levels: adjustment,
  curves: adjustment,
  channelMixer: adjustment,
  lut: adjustment,
  vignette: adjustment,
  film: adjustment,
  generateText,
  prompt,
  text: textSource,
  choice,
  int,
  mathExpression,
  textToNumber,
  numberToText,
  comment,
  writeNote,
  addToNote,
  writeFolderNote,
  toggleText,
  showText,
  showObject,
  getField,
  joinText,
  resolvePath,
  parentFolder,
  templateVariables,
  currentDocument,
  replaceSelection,
  activeRow,
  selectItem,
  showResult,
  button,
  openToSide,
  generateOptions,
  generateObjects,
  generateImage,
  generateVideo,
  applet,
} satisfies Record<FlowNodeType, NodeExecutor>;
