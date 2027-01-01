// A node's card in the graph — everything inside the card element. The
// view (xyflowAdapter.ts) positions, drags, measures, and connects the
// cards, and supplies through deps the few things a card needs from it.
// The per-node registrations a run and an edge change consult live here
// too, keyed by node id (and port id where a node has several).
import { Compartment, EditorState, type Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, placeholder, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { HandleType as XYHandleType } from "@xyflow/system";
import { minimalSetup } from "codemirror";
import { ADD_ROW_NODE_TYPE, addRowColumns } from "../../src/protocol/addRowNode.ts";
import { isAdjustmentNode } from "../../src/protocol/adjustmentNodes.ts";
import { APPLET_NODE_TYPE } from "../../src/protocol/appletNode.ts";
import { columnPinsConfig, recordColumns } from "../../src/protocol/columnPins.ts";
import { type ClockReading, placeholderPattern } from "../../src/protocol/datePlaceholders.ts";
import { isMediaValue, type PortValue, type PromptValue, promptOf } from "../../src/protocol/flowExecutors.ts";
import {
  affixModeOf,
  blankAsDefault,
  choiceOptions,
  EFFORT_KEY,
  FLOW_NODE_REGISTRY,
  type FlowNodeConfigField,
  type FlowNodeInputWidget,
  FRAME_KINDS,
  type FrameKind,
  holdsNewNodeValue,
  intValue,
  isFieldOutput,
  nodePorts,
} from "../../src/protocol/flowNodes.ts";
import {
  type FlowProblem,
  type FlowProblemCode,
  flowProblems,
  missingPortIds,
} from "../../src/protocol/flowProblems.ts";
import {
  type CollectSlots,
  type FieldSlots,
  type ForEachEndCollect,
  forEachEndCollect,
  graphSlots,
  type InputSlots,
  type ReferenceSlots,
  type SlotSpec,
  slotKeys,
  slotNumbers,
  slotPins,
  type TextSlots,
  type VariableSlots,
} from "../../src/protocol/flowSlots.ts";
import { perItemNodes } from "../../src/protocol/flowZones.ts";
import {
  canvasPinLabel,
  canvasPinLayers,
  describePinlessLayers,
  LOAD_CANVAS_NODE_TYPE,
  loadCanvasConfig,
  pinlessLayers,
  recordCanvasLayers,
} from "../../src/protocol/loadCanvasNode.ts";
import {
  type ClassQuery,
  type ClassQueryFields,
  type ClassQueryResult,
  LOAD_CLASS_NODE_TYPE,
} from "../../src/protocol/loadClassNode.ts";
import { MAKE_OBJECT_NODE_TYPE } from "../../src/protocol/makeObjectNode.ts";
import { MATCH_DOCUMENTS_NODE_TYPE } from "../../src/protocol/matchDocumentsNode.ts";
import { MATCH_ROWS_NODE_TYPE } from "../../src/protocol/matchRowsNode.ts";
import { MEDIA_PORT } from "../../src/protocol/mediaPins.ts";
import type { Media } from "../../src/protocol/mediaValue.ts";
import { referenceMentions } from "../../src/protocol/referenceMentions.ts";
import {
  REFERENCE_TEMPLATE,
  RESOLVE_REFERENCES_NODE_TYPE,
  SECTION_PLACEHOLDER,
} from "../../src/protocol/resolveReferencesNode.ts";
import { SAVE_IMAGE_NODE_TYPE } from "../../src/protocol/savedMedia.ts";
import type { SetupNeed } from "../../src/protocol/setupNeed.ts";
import {
  type AppletManifest,
  chartSpecFrom,
  type FlowCapabilityDeclaration,
  type FlowEdgeInstance,
  type FlowGraph,
  type FlowNodeInstance,
  type FlowPort,
  type FlowPortType,
  flowPortTypesCompatible,
  noFileAt,
  type TableColumn,
} from "../../src/protocol/types.ts";
import { UPDATE_ROW_NODE_TYPE, updateRowColumns } from "../../src/protocol/updateRowNode.ts";
import type { WiredInputs } from "../../src/protocol/videoModes.ts";
import { offeredResolutions, sentResolution } from "../../src/protocol/videoResolution.ts";
import { VOLUME_NODE_TYPE } from "../../src/protocol/volume.ts";
import { TABLE_SHAPE_KEYS, tableShapeOf, WRITE_TABLE_NODE_TYPE } from "../../src/protocol/writeTableNode.ts";
import { type ChartView, createChartView } from "../chart/chartView.ts";
import type {
  AppletFileResponse,
  AppletImportSource,
  FileResponse,
  FlowReadResult,
  SpaceTreeNode,
} from "../core/apiClient.ts";
import { openColorPicker } from "../lib/colorPicker.ts";
import { type Disposable, toDisposable } from "../lib/disposable.ts";
import type { GradingPresets } from "../lib/gradingPresetPicker.ts";
import { createInlineError } from "../lib/inlineError.ts";
import type { ModelKind } from "../lib/modelPicker.ts";
import { createScoreControl } from "../lib/scoreControl.ts";
import { selectedTextMark } from "../lib/selection.ts";
import { checkSpelling } from "../lib/spellcheck.ts";
import { createWrappingField } from "../lib/wrappingField.ts";
import type { ContextMenuService, MenuItem } from "../services/menus.ts";
import { spellcheck } from "../services/settings.ts";
import { createAdjustmentCard } from "./adjustmentCard.ts";
import { type AppletFrame, type AppletFrameDeps, createAppletFrame, runInputs } from "./appletFrame.ts";
import { placeExposedNode } from "./appMode.ts";
import { createButtonEditor } from "./buttonEditor.ts";
import { cardPreview, createPictureBox, type MediaCard, type PictureBox } from "./cardMedia.ts";
import {
  appendSelectOptions,
  applyNodeColor,
  createCollectPicker,
  createConfigRow,
  createCopyHeader,
  createGenerateButton,
  createIntStepper,
  createNodeConfig,
  createSelectControl,
  createSelectPicker,
  createTextWidget,
  createTrashButton,
  defaultNodeColor,
  formLabel,
  lockFieldControls,
  nodeColor,
  setGenerating,
  skippedText,
} from "./controls.ts";
import type { FlowMenus, PinMenu } from "./flowMenus.ts";
import { describeSettings } from "./jobRows.ts";
import { type JoinedPin, joinedPins } from "./joinedPins.ts";
import { createLoadClassCard, type LoadClassCard, type QueryControlDeps } from "./loadClassCard.ts";
import { createMatchRowsCard } from "./matchRowsCard.ts";
import { bindMatchOutputs } from "./matchRowsOutput.ts";
import { createNodeModelField, type ModelFields, modelKindOf } from "./modelOptions.ts";
import { createModelSettings, type ModelSettingsView } from "./modelSettings.ts";
import { NODE_WIDTH } from "./newNodes.ts";
import {
  type AddRowPicker,
  type ClipPicker,
  COLUMN_ROUTES,
  type CompareFieldPicker,
  createPickers,
  type FieldPicker,
  folderPickKey,
  type GenerationView,
  type LoadCanvasPicker,
  type MakeObjectPicker,
  type PathPicker,
  type PickerDeps,
  sourceIn,
  sourceValueName,
} from "./pickers.ts";
import {
  attachPlaceholderSuggestions,
  dateChoices,
  fieldChoices,
  promptChoices,
  promptPins,
  promptSuggestions,
} from "./placeholderSuggestions.ts";
import { createPromptImages, heldImageCount, type PromptImages } from "./promptImages.ts";
import { createPromptSection, type PromptSection } from "./promptSection.ts";
import { createReceivedPrompt, type ReceivedPrompt } from "./receivedPrompt.ts";
import { createReferenceCard } from "./resolveReferencesCard.ts";
import { textDrop } from "./textDrop.ts";
import { createVolumeCard } from "./volumeCard.ts";

// An Applet brings its own interface, which needs the room.
const APPLET_NODE_WIDTH = 720;

// The problems a card's foot leaves to another mark: a missing pin has its
// red row, and a wire naming a missing node its loose end.
const DRAWN_ELSEWHERE: ReadonlySet<FlowProblemCode> = new Set(["missingInput", "missingOutput", "missingNode"]);

// A Generate Video's model inputs, set once per Flow, which its settings
// group folds together with the model's own settings.
const SET_ONCE_PORTS = ["model", "aspect_ratio", "resolution", "duration"];

function defaultWidth(flowNode: FlowNodeInstance): number {
  if (flowNode.type === MATCH_ROWS_NODE_TYPE || flowNode.type === "selectItem") return 312;
  return flowNode.type === APPLET_NODE_TYPE ? APPLET_NODE_WIDTH : NODE_WIDTH;
}

// The output that hands on what a node's box shows, by node type, placed
// beside the box: a loader's `path`, the file it read, and a Generate node's
// `folder`. A writer's `path`, the file it made, stays among its outputs.
const BOX_OUTPUTS: Record<string, string> = {
  loadRow: "path",
  loadRandomRow: "path",
  loadTableRows: "path",
  loadNote: "path",
  loadFolderNote: "path",
  loadImage: "path",
  loadCanvas: "path",
  loadFolderImage: "path",
  loadVideo: "path",
  loadAudio: "path",
  generateImage: "folder",
  generateVideo: "folder",
};

// A field App mode can show: `labelEl` carries its exposed mark.
interface ExposeBinding {
  node: FlowNodeInstance;
  id: string;
  portType: FlowPortType;
  labelEl: HTMLElement;
  actions: () => MenuItem[];
}

// A pin's row, built among the ports, and its port, for moving it beside
// the file the node names.
interface PlacedPin {
  port: FlowPort;
  row: HTMLDivElement;
}

type SlotView<T extends SlotSpec = SlotSpec> = T & { noun: string };

interface SlotRows {
  view: SlotView;
  build(index: number): HTMLDivElement;
  label?: string;
  limit?(): number | undefined;
}

// One thing a slotted node's "+" can add, as its menu would name it.
interface AddChoice {
  label: string;
  // The pin it adds.
  port: string;
  frame?: boolean;
  add(): void;
}

// A "+" that adds inputs, as an end for a dragged wire.
export interface AddPin {
  // Whether it can add a pin that `takes` the wire.
  offers(takes: (portId: string) => boolean): boolean;
  // Adds one, asking in the "+"'s own menu when several fit, and hands it over.
  add(takes: (portId: string) => boolean, added: (portId: string) => void): void;
  light(on: boolean): void;
}

const FRAME_LABELS: Record<FrameKind, string> = { start: "Start frame", end: "End frame" };

const WRITE_FOLDER_HINT = "Drag the folder to write into here";
const SAVE_FOLDER_HINT = "Drag the folder to save into here";

// The pin a Save Image takes its picture at.
const SAVED_PORT = "image";

// The longest a pin's value shows on hover: a long text is cut short.
const PIN_VALUE_MAX = 50;

/** A pin's value as its dot shows it: one line, at most PIN_VALUE_MAX
 * characters. */
function pinValueText(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > PIN_VALUE_MAX ? `${line.slice(0, PIN_VALUE_MAX - 1)}…` : line;
}

// The values a Prompt, a Text, a Choice or an Int keeps in its config, by
// output port, as a run hands them on; undefined for a node that keeps none.
function configPinValues(node: FlowNodeInstance): Record<string, string | undefined> | undefined {
  const text = (key: string) => (typeof node.config[key] === "string" ? (node.config[key] as string) : "");
  if (node.type === "prompt" || node.type === "text") return { text: text("text") };
  if (node.type === "choice") return { text: text("text") || choiceOptions(node.config)[0] };
  if (node.type !== "int") return undefined;
  const value = intValue(text("value"));
  return { int: value === undefined ? undefined : String(value) };
}

// The columns an Add Row or Update Row gives pins, as its config records
// them; undefined for a node that writes no row.
function writerColumns(node: Pick<FlowNodeInstance, "type" | "config">): TableColumn[] | undefined {
  if (node.type === ADD_ROW_NODE_TYPE) return addRowColumns(node.config);
  if (node.type === UPDATE_ROW_NODE_TYPE) return updateRowColumns(node.config);
  return undefined;
}

// A For Each End list's label: its slot's name in the plural, or the pin's
// own id while the slot has no name.
function listLabel(name: string, portId: string): string {
  if (!name) return portId;
  return name.endsWith("s") ? name : `${name}s`;
}
const MIN_NODE_WIDTH = 160;

// The `.collapsed` class does the hiding in CSS; this handles what CSS
// can't. An explicit inline width/height would keep a collapsed card at its
// full footprint with nothing inside, so collapsing clears both (the card
// shrinks to a pill of its title bar) and expanding restores the persisted
// size, mirroring how the card is sized at build.
//
// The open width stays on as a property for the caption (nodes.css).
function applyCollapsedState(flowNode: FlowNodeInstance, el: HTMLDivElement, toggleEl: HTMLElement): void {
  el.classList.toggle("collapsed", !!flowNode.collapsed);
  toggleEl.dataset.tooltip = flowNode.collapsed ? "Expand" : "Collapse";
  if (flowNode.collapsed) {
    el.style.setProperty("--flow-node-open-width", `${flowNode.size?.width ?? defaultWidth(flowNode)}px`);
    el.style.width = "";
    setCardHeight(el, undefined);
  } else {
    el.style.removeProperty("--flow-node-open-width");
    el.style.width = `${flowNode.size?.width ?? defaultWidth(flowNode)}px`;
    if (flowNode.size) setCardHeight(el, flowNode.size.height);
  }
}

// A card's own height is a floor, not its exact height. Set exactly, a card
// shorter than its content (dragged there, or saved before its type gained a
// pin) spills its pin rows out below its border.
//
// is-sized says the card has one: the image picker fits its picture inside
// it, where a card hugging its content grows to the picture instead.
function setCardHeight(el: HTMLDivElement, height: number | undefined): void {
  el.style.minHeight = height === undefined ? "" : `${height}px`;
  el.classList.toggle("is-sized", height !== undefined);
}

// Two mention vocabularies a Prompt's or Comment's text can reference, each
// highlighted as a live chip. A mention, `@image_2`, takes the scan a run
// reads it with (referenceMentions.ts), so a chip marks exactly the pins a
// Generate node would read.
//
// A placeholder, `{{name}}` or `{{$date:%B %-d}}`, takes the pattern that
// fills it (datePlaceholders.ts), so a chip marks exactly what a run or a
// Template Variables could fill and never less. `{{## Look}}` has its own.
const VARIABLE_PATTERNS = [placeholderPattern(), SECTION_PLACEHOLDER];

function buildMentionDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    // Two independent scans over the same range, merged and sorted before
    // adding — RangeSetBuilder requires strictly increasing positions, which
    // one matchAll pass gets for free but combining two doesn't.
    const matches: { start: number; end: number; className: string }[] = [];
    // A Prompt's own images are drawn as their pictures (promptImages.ts).
    const held = heldImageCount(view.state);
    for (const kind of ["image", "video", "audio"] as const) {
      for (const mention of referenceMentions(text, kind)) {
        if (kind === "image" && mention.pin <= held) continue;
        const className = `cm-${kind}-mention`;
        matches.push({ start: from + mention.start, end: from + mention.end, className });
      }
    }
    for (const match of VARIABLE_PATTERNS.flatMap((pattern) => [...text.matchAll(pattern)])) {
      const start = from + match.index;
      matches.push({ start, end: start + match[0].length, className: "cm-variable-mention" });
    }
    matches.sort((a, b) => a.start - b.start);
    // A mention or a variable names something, so the spellchecker skips it.
    for (const { start, end, className } of matches) {
      builder.add(start, end, Decoration.mark({ class: className, attributes: { spellcheck: "false" } }));
    }
  }
  return builder.finish();
}

const mentionHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildMentionDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildMentionDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export interface NodeCardDeps {
  // The live graph — read fresh, since the view replaces it on clear.
  graph(): FlowGraph;
  persistGraph(): void;
  saveGraphNow(): Promise<boolean>;
  ensureCapability(capability: FlowCapabilityDeclaration, consented?: boolean): Promise<boolean>;
  ensureCapabilities: PickerDeps["ensureCapabilities"];
  read(targetPath: string): Promise<FlowReadResult | undefined>;
  // A Class's rows as a Load Class's query keeps them, read as the run does.
  classRows(targetPath: string, query: ClassQuery): Promise<ClassQueryResult | undefined>;
  referenceFields(node: string): Promise<ClassQueryFields | undefined>;
  pickedImages: Map<string, { mediaType: string; data: string; name: string }>;
  imagePicked(): void;
  directoryChildren(dirPath: string): SpaceTreeNode[] | undefined;
  // The open Flow's path, which every path a node stores is read from.
  flowPath(): string;
  modelFields: ModelFields;
  // The menu a select widget's picker opens.
  contextMenu: ContextMenuService;
  gradingPresets: GradingPresets;
  // A Generate node's Generate, a Button's Run or a Save Image's Save, or the
  // Stop of what it started.
  generate(nodeId: string): void;
  zoom(): number;
  // A left-drag from a pin starts drawing a connection in the graph.
  startConnection(event: MouseEvent, nodeId: string, handleId: string, type: XYHandleType, el: HTMLElement): void;
  // A box that shows a result was added, holding none yet, so a refresh
  // fills it even where nothing it comes from changed.
  resultBoxAdded(nodeId: string): void;
  // The card's size changed (collapse, resize, a row added or removed):
  // re-measure it and redraw its edges.
  onLayoutChange(nodeId: string): void;
  // A card's right-click menus: its title bar, a pin, a field, a Load chip.
  // And the node menu's Hide or Show unused pins, which the title's count runs.
  menus: Pick<FlowMenus, "openNodeMenu" | "openPinMenu" | "openChipMenu" | "toggleUnusedPins">;
  fileLocked(): boolean;
  // A locked Flow takes no edits, so a missing pin offers none.
  locked(): boolean;
  // A file a node names, read from the Flow's folder: a Make Object's or an
  // Add Row's Table.
  loadFile(stored: string): Promise<FileResponse>;
  // An Applet node's file as kept, whatever change to it waits for review,
  // and its frame's markup with the node client.
  loadApplet(stored: string): Promise<FileResponse>;
  injectAppletRuntime(
    html: string,
    manifest: AppletManifest,
    imports: readonly AppletImportSource[],
    state: unknown,
  ): string;
  // The values wired into an Applet, each image as its bytes.
  wholeInputs: AppletFrameDeps["wholeInputs"];
  // Rebuilds a node's card, as when its ports change.
  remount(nodeId: string): void;
  // A file the node names that its card found gone, in the run's words, or
  // found again: counted with the Flow's problems.
  fileMissing(nodeId: string, message: string | undefined): void;
  previewResult: PickerDeps["previewResult"];
  // The context the Flow's tab is seen in.
  viewContext(): string;
}

/** Marks each card with what a run does with it (nodesLeftOut): a disabled
 * one greyed with its tag, one a disabled node feeds dimmed (left-out.css),
 * and neither's Generate pressable, since it would run nothing. */
export function markLeftOut(cards: ReadonlyMap<string, HTMLElement>, leftOut: ReadonlyMap<string, string>): void {
  for (const [id, el] of cards) {
    const disabledBy = leftOut.get(id);
    el.classList.toggle("disabled", disabledBy === id);
    el.classList.toggle("skipped", disabledBy !== undefined && disabledBy !== id);
    const generate = el.querySelector<HTMLButtonElement>(".flow-generate");
    if (generate) generate.disabled = disabledBy !== undefined;
  }
}

export interface NodeRunOutcome {
  outputs: Map<string, Record<string, PortValue | undefined>>;
  errors: Map<string, string>;
  // A preview comparing a result with a typed date needs the run's reading.
  clock?: ClockReading;
  // What a failed node needs set up (RunResult.needs).
  needs?: Map<string, SetupNeed>;
  // Nodes left out for a disabled node, by that node (RunResult.skipped).
  skipped?: Map<string, string>;
  // What a node reported that isn't an output (NodeExecutionContext.report).
  reports?: Map<string, string[]>;
  // Why a node gave some outputs but not all (RunResult.outputFailures).
  outputFailures?: Map<string, string>;
}

export interface NodeCards {
  // The card for a node, sized and collapsed as persisted, not yet placed.
  build(flowNode: FlowNodeInstance): HTMLDivElement;
  // A card is built as if unwired — every widget input showing, every
  // source-dependent field hidden — so a node with edges needs this once
  // mounted.
  syncWiring(flowNode: FlowNodeInstance): void;
  syncButtonIcons(): void;
  updateInputWidgetVisibility(nodeId: string, portId: string): void;
  updateOutputHandleVisibility(nodeId: string, portId: string): void;
  updateSourceDependents(nodeId: string): void;
  // Hides or shows the card's unused pins as its node's unusedPinsHidden
  // now says, and measures the card again.
  syncUnusedPins(nodeId: string): void;
  // Before a run: every result box hidden, every result textbox emptied.
  // Every node's run state, or only these nodes'. An adjustment and a Save
  // Image keep their picture until the run gives another, so the card keeps
  // its height.
  clearRunState(only?: readonly string[]): void;
  // Each result textbox from its one output, each chart from its rows, each
  // error box from its node's failure. Every node's, or only these nodes'.
  showRunResult(outcome: NodeRunOutcome, only?: readonly string[]): void;
  // Whether the card shows a value an editor's refresh keeps up to date.
  // Resolve References' preview waits for a run: a refresh would read every
  // picture it attaches again on each edit.
  refreshes(nodeId: string): boolean;
  // Whether the card shows what its node's wires bring, an open Prompt
  // section or a Save Image's picture, so a refresh works out what feeds the
  // node. Never a reason to run the node itself.
  showsBrought(nodeId: string): boolean;
  // That section or picture, from the outputs of the nodes wired into it, or
  // none while they have given nothing. A run's results go to it as they go to
  // the card, and stay while the next run starts.
  showBrought(nodeId: string, outputs: NodeRunOutcome["outputs"] | undefined): void;
  // The pictures these outputs bring to the cards named, for cards that
  // neither a run nor a refresh reaches.
  handOn(outputs: NodeRunOutcome["outputs"], to: readonly string[]): void;
  // The Applets among these nodes, each handed what a refresh now brings to
  // its inputs, or nothing where no wire brings any. A run's inputs reach
  // them with its results.
  followInputs(outputs: NodeRunOutcome["outputs"], nodeIds: readonly string[]): void;
  // These cards showing no result, their foot left as it is.
  emptyResults(nodeIds: readonly string[]): void;
  // What a refresh says of a node on its card's foot, muted since nobody ran
  // it, or nothing, which also clears what an earlier run said there.
  showNote(nodeId: string, message: string | undefined): void;
  // What the live graph gets wrong (flowProblems.ts), each on its node's card
  // until a run's failure there says more. Read again wherever the wires are
  // drawn, the two marks of one graph; the cards whose foot changed are handed
  // back to be measured again, as a zone's frame goes by a card's height.
  showProblems(): string[];
  // A card's own button reads Stop while what it started goes.
  showGenerating(nodeId: string, going: boolean): void;
  // The "+" a handle id names on a card, for a wire dropped on it.
  addPin(nodeId: string, handleId: string | null): AddPin | undefined;
  // Drops a removed node's registrations.
  forget(nodeId: string): void;
  clear(): void;
}

export function createNodeCards(deps: NodeCardDeps): NodeCards {
  const resultEls = new Map<string, HTMLDivElement>();
  // The dedicated textbox area on a prompt (editable) or showText
  // (read-only) card, keyed by node id — populated on Run for showText
  // (run()'s result loop writes into it instead of the generic resultEl
  // above), populated at mount time from config.text for prompt.
  const textboxEls = new Map<string, HTMLTextAreaElement>();
  // Widget inputs' fallback controls (see FlowNodeInputWidget in
  // flowNodes.ts), keyed by `${nodeId}:${portId}` — a node can have more
  // than one (toggleText has two), so nodeId alone isn't enough. Hidden
  // once something is wired into the port it backs.
  const inputWidgetEls = new Map<string, HTMLElement>();
  // What a pin's wire stands in for, a picker holding a path pin or a
  // Prompt's field, keyed as inputWidgetEls, marked `wired` while the wire
  // brings the value, when it shows only the pins. A class, not [hidden]:
  // the picker hides and shows its own parts, and a wire must not undo that.
  const pathPickerEls = new Map<string, HTMLElement>();
  // The pin for each *optional* input — a widget input (same keying as
  // inputWidgetEls) or a plain port marked `required: false` (e.g.
  // generate's image_1-image_5; see FlowPort in types.ts). Faded while
  // unconnected, in step with inputWidgetEls' hidden state; a required plain
  // port has no entry and never fades. Hover un-fades it in CSS alone.
  const optionalHandleEls = new Map<string, HTMLElement>();
  // The pin for each output port, keyed by `${nodeId}:${portId}`. Not
  // folded into optionalHandleEls: a node can have an input and an output
  // with the same port id (toggleText's "text"/"text"), which would collide.
  // Faded while no edge leaves the port; every output gets an entry, since
  // outputs have no `required` flag.
  const outputHandleEls = new Map<string, HTMLElement>();
  // A `whileWired` affix menu (Toggle's) and the input it places, keyed by
  // node id: the opposite polarity from inputWidgetEls above, shown only once
  // something IS wired into that input, since with nothing wired there is
  // nothing to place.
  const sourceDependentEls = new Map<string, { el: HTMLElement; portId: string }>();
  // Field and column lists that follow the wires into their node.
  const sourceRefreshers = new Map<string, () => void>();
  // Each Select Item's compared field, which also knows what its template can fill.
  const comparePickers = new Map<string, CompareFieldPicker>();
  // What names a node's filter chips again when a value wired into it is
  // renamed. Kept apart from the refreshers above, which read files, since a
  // name changes on every key typed.
  const chipRelabelers = new Map<string, () => void>();
  // The name an output shows in place of its port's label, keyed as
  // outputHandleEls.
  const outputNames = new Map<string, string>();
  // Per node, what sets its title's tooltip to its Applet's description.
  const titleDescribers = new Map<string, (appletDescription: string | undefined) => void>();
  const chartViews = new Map<string, ChartView>();
  const matchCards = new Map<string, ReturnType<typeof bindMatchOutputs>>();
  const outputPreviews = new Map<string, (outputs: Record<string, PortValue | undefined> | undefined) => void>();
  // The Load Canvas cards, whose picture a refresh draws again.
  const canvasCards = new Set<string>();
  // The cards of the nodes that change media.
  const mediaCards = new Map<string, MediaCard>();
  // Each Save Image's picture.
  const saveBoxes = new Map<string, PictureBox>();
  const appletFrames = new Map<string, AppletFrame>();
  // Prompt's and Note's editors, each ended with its card, which also ends
  // its hold on the Spellcheck setting.
  const textEditors = new Map<string, Disposable>();
  const generationViews = new Map<string, GenerationView>();
  const generateButtons = new Map<string, { button: HTMLButtonElement; type: string }>();
  const buttonEditors = new Map<string, () => void>();
  let buttonEdges: FlowEdgeInstance[] | undefined;
  const modelSettingsViews = new Map<string, ModelSettingsView>();
  const titleEls = new Map<string, { title: HTMLElement; node: FlowNodeInstance }>();
  const resolutionRefreshers = new Map<string, () => void>();
  // A dot beside its file, whose label is hidden, with the name it shows
  // while it has no value of its own to show.
  const unnamedDots = new WeakMap<HTMLElement, string>();
  // A field App mode can show, keyed by what its right-click opens on: for a
  // pin, its row, where the pin's dot finds it, so the dot's menu and its
  // name's are one.
  const exposeBindings = new WeakMap<HTMLElement, ExposeBinding>();
  // Each Load Video's clip, by node id, so its player goes with the card.
  const clipPickers = new Map<string, ClipPicker>();
  // Each Prompt's images.
  const promptImageViews = new Map<string, PromptImages>();
  // The box each Prompt with a prompt wired into it shows for its own.
  const receivedPrompts = new Map<string, ReceivedPrompt>();
  const promptSections = new Map<string, PromptSection>();
  // Each Add Row's Table chip, by node id, read again when a wire into its
  // path comes or goes: its stat line says what the Table still gives.
  const tablePickers = new Map<string, AddRowPicker>();
  // Per slotted node, what shows or hides its "+" for what's revealed and
  // what the picked model takes.
  const slotAddRefreshers = new Map<string, () => void>();
  // Each "+" a wire can be dropped on, keyed `${nodeId}:${handleId}`.
  const addPins = new Map<string, AddPin>();
  // Per Generate Video node, its frame rows, and what shows each one for the
  // picked model, the node's removals and its wires.
  const frameRows = new Map<string, Map<FrameKind, HTMLDivElement>>();
  const frameSyncers = new Map<string, () => void>();
  // Under a generation with a `context` pin, what its last run sent.
  const contextReports = new Map<string, HTMLParagraphElement>();
  // Pins drawn for wires naming a port their node lacks, keyed
  // `${nodeId}:${type}:${portId}`.
  const missingPinEls = new Map<string, HTMLElement>();
  // A field's row, and whether the field holds what a new node starts with.
  const fieldDefaults = new WeakMap<HTMLElement, () => boolean>();
  // Per node, what shows or hides each field it reads only with some of its
  // other settings.
  const fieldSyncers = new Map<string, (() => void)[]>();
  // Per node, what marks its card's unused pins again; `measure` lets one
  // that changed what shows tell the view.
  const unusedSyncers = new Map<string, (measure: boolean) => void>();

  // Every edit a card makes. An edit can put a field back to its new-node
  // value or take it off, so every card's unused pins are marked again.
  function persistGraph(): void {
    deps.persistGraph();
    for (const sync of unusedSyncers.values()) sync(true);
  }

  // Marks the pins nothing flows through (docs/flow.md, Graph shape),
  // and each group of rows they leave empty, whether or not the node hides
  // them, so hiding is one class on the card. Answers how many pins it
  // marked, and whether any mark changed.
  function markUnused(node: FlowNodeInstance, el: HTMLElement): { count: number; changed: boolean } {
    const { edges } = deps.graph();
    const inputs = nodePorts(node).inputs;
    const exposed = new Set(node.exposed ?? []);
    let count = 0;
    let changed = false;
    const mark = (target: Element, unused: boolean): void => {
      if (target.classList.contains("unused") !== unused) changed = true;
      target.classList.toggle("unused", unused);
    };
    for (const handle of el.querySelectorAll<HTMLElement>(".handle.connectable")) {
      const row = handle.closest<HTMLElement>(".flow-port-row");
      if (!row) continue;
      const portId = handle.dataset.handleid ?? "";
      const output = handle.classList.contains("source");
      const wired = edges.some((e) =>
        output ? e.source === node.id && e.sourcePort === portId : e.target === node.id && e.targetPort === portId,
      );
      const atDefault = fieldDefaults.get(row);
      const unused =
        !wired &&
        !exposed.has(portId) &&
        (atDefault ? atDefault() : output || inputs.find((port) => port.id === portId)?.required === false);
      // A pin beside its file goes alone: the file is the node's own.
      const target = row.classList.contains("flow-path-row") ? handle : row;
      mark(target, unused);
      if (unused && !target.closest("[hidden]")) count++;
    }
    for (const group of el.querySelectorAll<HTMLElement>(".flow-node-body, .flow-model-settings")) {
      const rows = [
        ...group.querySelectorAll<HTMLElement>(
          ":scope > .flow-node-inputs > *, :scope > .flow-node-outputs > *, :scope > .flow-model-settings-body > *",
        ),
      ];
      const emptied = rows.length > 0 && rows.every((row) => row.hidden || row.classList.contains("unused"));
      mark(group, emptied && !group.classList.contains("folded"));
    }
    return { count, changed };
  }

  const pickers = createPickers({
    persistGraph,
    saveGraphNow: deps.saveGraphNow,
    ensureCapability: deps.ensureCapability,
    ensureCapabilities: deps.ensureCapabilities,
    read: deps.read,
    pickedImages: deps.pickedImages,
    imagePicked: deps.imagePicked,
    directoryChildren: deps.directoryChildren,
    flowPath: deps.flowPath,
    bindExposeToggle,
    sourceOf: (nodeId, portId) => sourceIn(deps.graph(), nodeId, portId),
    sourceLoaded: refreshSources,
    nameOutput: (nodeId, portId, name) => {
      outputNames.set(`${nodeId}:${portId}`, name);
      outputRenamed(nodeId);
    },
    openChipMenu: deps.menus.openChipMenu,
    remount: deps.remount,
    // Shown where the run's failure would be, and counted where it can't be missed.
    fileMissing: (nodeId, message) => {
      showError(nodeId, message);
      deps.fileMissing(nodeId, message);
    },
    layoutChanged: deps.onLayoutChange,
    previewResult: deps.previewResult,
    contextMenu: deps.contextMenu,
    viewContext: deps.viewContext,
    showPinValues,
  });

  // A node's foot box: a run's failure or a loader's missing file, red; why
  // a disabled node left it out, `skipped`, which is no failure; or, with
  // neither, what the Flow's graph gets wrong there, amber. One writer, so
  // the three never look different.
  const footFailures = new Map<string, { message: string; skipped: boolean; need?: SetupNeed }>();
  const footProblems = new Map<string, string>();

  function paintFoot(nodeId: string): void {
    const el = resultEls.get(nodeId);
    if (!el) return;
    const failure = footFailures.get(nodeId);
    const problem = footProblems.get(nodeId);
    el.hidden = failure === undefined && problem === undefined;
    if (failure) {
      el.className = failure.skipped ? "flow-node-skipped nodrag" : "flow-node-error nodrag";
      el.replaceChildren(
        failure.skipped ? failure.message : createInlineError({ message: failure.message, need: failure.need }),
      );
    } else if (problem !== undefined) {
      el.className = "flow-node-problem nodrag";
      const box = document.createElement("div");
      box.className = "inline-warning";
      box.textContent = problem;
      el.replaceChildren(box);
    } else {
      el.className = "flow-node-result";
      el.replaceChildren();
    }
  }

  function emptyResults(included: (id: string) => boolean): void {
    for (const [id, textbox] of textboxEls) if (included(id)) textbox.value = "";
    for (const [id, view] of chartViews) if (included(id)) view.show(undefined);
    for (const [id, card] of matchCards) if (included(id)) card.show(undefined);
    for (const [id, show] of outputPreviews) if (included(id)) show(undefined);
    for (const [id, view] of generationViews) if (included(id)) view.show(undefined, []);
    for (const id of receivedPrompts.keys()) if (included(id)) showReceived(id, undefined);
  }

  // What a card gives now, handed to the cards after it, so a drag shows down
  // the whole chain. One with no picture is left alone: a refresh or a run
  // says whether it has one, as a disabled node's never does.
  function passOn(nodeId: string, seen = new Set([nodeId])): void {
    const media = mediaCards.get(nodeId)?.gives();
    if (!media) return;
    for (const { target, targetPort } of wiresAt(nodeId, MEDIA_PORT, "source")) {
      if (targetPort === SAVED_PORT && saveBoxes.get(target)?.received()) bringToSave(target, media);
      const next = mediaCards.get(target);
      if (targetPort !== MEDIA_PORT || !next?.received() || seen.has(target)) continue;
      seen.add(target);
      next.receive(media);
      passOn(target, seen);
    }
  }

  function createMediaContent(node: FlowNodeInstance, title: HTMLElement): HTMLElement {
    const before = mediaCards.get(node.id);
    const common = {
      editable: !deps.fileLocked(),
      persistGraph,
      redrawn: () => passOn(node.id),
      layoutChanged: () => deps.onLayoutChange(node.id),
    };
    const card = isAdjustmentNode(node.type)
      ? createAdjustmentCard(node, node.type, {
          ...common,
          title,
          previewResult: deps.previewResult,
          contextMenu: deps.contextMenu,
          gradingPresets: deps.gradingPresets,
          lutFile: (found) => pickers.createLutFilePicker(node, found),
        })
      : createVolumeCard(node, common);
    mediaCards.set(node.id, card);
    if (before && wiresAt(node.id, MEDIA_PORT, "target").length > 0) card.goOnFrom(before);
    // Once the new one has taken over what it plays, so that goes on.
    before?.dispose();
    // The cards after it follow its settings at once.
    passOn(node.id);
    return card.el;
  }

  // What a Save Image's wire brings now. What the last save said was of the
  // picture it saved, so it goes with that picture.
  function bringToSave(nodeId: string, media: Media | undefined): void {
    const box = saveBoxes.get(nodeId);
    if (box?.received()?.id !== media?.id && footFailures.get(nodeId)?.skipped) showError(nodeId, undefined);
    box?.receive(media);
  }

  function createSaveBox(node: FlowNodeInstance): HTMLElement {
    const before = saveBoxes.get(node.id);
    before?.dispose();
    const box = createPictureBox(() => deps.onLayoutChange(node.id), cardPreview(node, deps.previewResult));
    saveBoxes.set(node.id, box);
    if (before && wiresAt(node.id, SAVED_PORT, "target").length > 0) box.goOnFrom(before);
    return box.el;
  }

  // The media a node's wire brought, given what every node before it gave.
  function mediaAt(nodeId: string, port: string, outputs: NodeRunOutcome["outputs"]): Media | undefined {
    const came = runInputs(deps.graph(), { outputs }, nodeId)[port];
    return isMediaValue(came) ? came : undefined;
  }

  // One of these among the cards named hands on what it makes of its media as
  // set now, which `outputs` can't say: its node didn't run.
  function handOn(outputs: NodeRunOutcome["outputs"], to: readonly string[]): void {
    const left = new Set(to);
    const bring = (id: string): void => {
      if (!left.delete(id)) return;
      const port = mediaCards.has(id) ? MEDIA_PORT : saveBoxes.has(id) ? SAVED_PORT : undefined;
      const [wire] = port ? wiresAt(id, port, "target") : [];
      if (!port || !wire) return;
      bring(wire.source);
      const before = to.includes(wire.source) ? mediaCards.get(wire.source) : undefined;
      const media = before ? before.gives() : mediaAt(id, port, outputs);
      if (port === SAVED_PORT) bringToSave(id, media);
      else mediaCards.get(id)?.receive(media);
    };
    for (const id of to) bring(id);
  }

  // Whether the node is an Applet that hears what its wires bring.
  function takesInputs(nodeId: string): boolean {
    const node = appletFrames.has(nodeId) && deps.graph().nodes.find((each) => each.id === nodeId);
    return node ? nodePorts(node).inputs.length > 0 : false;
  }

  function showReceived(nodeId: string, prompt: PromptValue | undefined): void {
    receivedPrompts.get(nodeId)?.show(prompt);
    promptImageViews.get(nodeId)?.showReceived(prompt);
  }

  function disposePrompt(nodeId: string): void {
    promptImageViews.get(nodeId)?.dispose();
    promptImageViews.delete(nodeId);
    receivedPrompts.get(nodeId)?.dispose();
    receivedPrompts.delete(nodeId);
  }

  function showError(nodeId: string, message: string | undefined, skipped = false, need?: SetupNeed): void {
    if (message === undefined) footFailures.delete(nodeId);
    else footFailures.set(nodeId, { message, skipped, ...(need ? { need } : {}) });
    paintFoot(nodeId);
  }

  // What a card's foot says of a problem on its node, if anything.
  function footLine(problem: FlowProblem, node: FlowNodeInstance): string | undefined {
    if (problem.code === "unknownType") {
      return `This version of Pragma doesn't have a ${node.type} node. A run fails it and what it feeds.`;
    }
    return DRAWN_ELSEWHERE.has(problem.code) ? undefined : problem.message;
  }

  function showProblems(): string[] {
    const graph = deps.graph();
    const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
    const lines = new Map<string, string[]>();
    const changed: string[] = [];
    for (const problem of flowProblems(graph)) {
      const node = problem.node === undefined ? undefined : nodesById.get(problem.node);
      const line = node && footLine(problem, node);
      if (node && line !== undefined) lines.set(node.id, [...(lines.get(node.id) ?? []), line]);
    }
    for (const id of new Set([...footProblems.keys(), ...lines.keys()])) {
      const line = lines.get(id)?.join("\n");
      if (footProblems.get(id) === line) continue;
      if (line === undefined) footProblems.delete(id);
      else footProblems.set(id, line);
      paintFoot(id);
      changed.push(id);
    }
    return changed;
  }

  // isValidHandle (called during the connection drag) hit-tests via
  // doc.elementFromPoint and requires the element under the pointer to
  // carry the `${lib}-flow__handle` class plus `connectable`/
  // `connectableend` — only discoverable by reading the compiled bundle
  // (dist/index.js), not the public types.
  function markWireEnd(el: HTMLElement, nodeId: string, handleId: string, type: XYHandleType): void {
    el.classList.add("connectable", "connectableend", "system-flow__handle", type);
    el.dataset.handleid = handleId;
    el.dataset.handlepos = type === "source" ? "right" : "left";
    el.dataset.nodeid = nodeId;
    el.dataset.id = `null-${nodeId}-${handleId}-${type}`;
  }

  function createHandleEl(
    nodeId: string,
    handleId: string,
    type: XYHandleType,
    portType: FlowPortType,
    menu?: { row: HTMLElement; template: PinMenu["template"] },
  ): HTMLDivElement {
    const el = document.createElement("div");
    el.className = `handle nodrag type-${portType}`;
    markWireEnd(el, nodeId, handleId, type);
    // Left-click-drag always draws a connection, even from an already-
    // connected handle: Disconnect lives on right-click instead, below.
    el.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      deps.startConnection(event, nodeId, handleId, type, el);
    });
    const menuTarget = menu?.row ?? el;
    menuTarget.addEventListener("contextmenu", (event) => {
      const field = el.parentElement ? exposeBindings.get(el.parentElement) : undefined;
      const binding = field?.id === handleId ? field : undefined;
      openPinMenu(event, portType, wiresAt(nodeId, handleId, type), binding, menu?.template);
    });
    return el;
  }

  function wiresAt(nodeId: string, portId: string, type: XYHandleType): FlowEdgeInstance[] {
    return deps
      .graph()
      .edges.filter((e) =>
        type === "target"
          ? e.target === nodeId && e.targetPort === portId
          : e.source === nodeId && e.sourcePort === portId,
      );
  }

  // A wire naming a port its node lacks, as after a port is renamed, fails
  // the run, so the card draws it a pin to be seen and disconnected from.
  // Nothing may connect to that pin: it isn't `connectable`, and a drag
  // never starts from it.
  // `named`: the label says the pin is missing, which a stand-in's every pin is.
  function createMissingPinRows(node: FlowNodeInstance, type: XYHandleType, named = true): HTMLDivElement[] {
    for (const key of Array.from(missingPinEls.keys())) {
      if (key.startsWith(`${node.id}:${type}:`)) missingPinEls.delete(key);
    }
    const recorded = FLOW_NODE_REGISTRY[node.type]?.missingPinLabel;
    return missingPortIds(node, deps.graph().edges, type).map((portId) => {
      const name = (type === "target" && recorded?.(node.config, portId)) || portId;
      const pin = name === portId ? `"${portId}"` : `"${name}" (${portId})`;
      const row = document.createElement("div");
      row.className = `flow-port-row ${type === "target" ? "input" : "output"} missing`;
      row.dataset.tooltip = deps.locked()
        ? `This node has no ${pin} pin.`
        : `This node has no ${pin} pin. Right-click the pin to disconnect its wire.`;
      const label = document.createElement("span");
      label.className = "flow-port-label";
      // A recorded name is a layer's, cut as its pin's label was.
      const shown = name === portId ? name : canvasPinLabel(name);
      label.textContent = named ? `${shown} (missing)` : shown;
      const handle = document.createElement("div");
      handle.className = `handle nodrag missing ${type}`;
      handle.dataset.handleid = portId;
      handle.dataset.handlepos = type === "source" ? "right" : "left";
      handle.dataset.nodeid = node.id;
      handle.addEventListener("contextmenu", (event) => {
        const wires = wiresAt(node.id, portId, type);
        openPinMenu(event, wireType(wires[0], type), wires, undefined);
      });
      if (type === "target") row.append(handle, label);
      else row.append(label, handle);
      missingPinEls.set(`${node.id}:${type}:${portId}`, row);
      return row;
    });
  }

  // A missing pin's type is the one its wire's other end declares, if any.
  function wireType(edge: FlowEdgeInstance | undefined, type: XYHandleType): FlowPortType | null {
    if (!edge) return null;
    const graph = deps.graph();
    if (type === "target") {
      const source = graph.nodes.find((n) => n.id === edge.source);
      return (source && nodePorts(source).outputs.find((p) => p.id === edge.sourcePort)?.type) ?? null;
    }
    const target = graph.nodes.find((n) => n.id === edge.target);
    return (target && nodePorts(target).inputs.find((p) => p.id === edge.targetPort)?.type) ?? null;
  }

  function dropMissingPin(nodeId: string, portId: string, type: XYHandleType): void {
    const key = `${nodeId}:${type}:${portId}`;
    const row = missingPinEls.get(key);
    if (!row || wiresAt(nodeId, portId, type).length > 0) return;
    row.remove();
    missingPinEls.delete(key);
    deps.onLayoutChange(nodeId);
  }

  // A pin's description is the tooltip of its name and its field, never of
  // its dot, which shows the value a node holds itself, nor of its row: a
  // path pin's row also holds the drop target, and a model field keeps its
  // own tooltip, the model's full name.
  function describePin(port: FlowPort | undefined, ...els: HTMLElement[]): void {
    if (!port?.description) return;
    for (const el of els) el.dataset.tooltip = port.description;
  }

  // What a node's output dots show on hover: the values it holds itself, a
  // loaded file's facts or what is typed or picked on it, on one line. Every
  // dot the call doesn't name shows nothing; a node that holds none has no
  // dot tooltips at all.
  function showPinValues(node: FlowNodeInstance, values: Record<string, string | undefined>): void {
    for (const port of nodePorts(node).outputs) {
      const handle = outputHandleEls.get(`${node.id}:${port.id}`);
      const value = values[port.id];
      if (!handle) continue;
      const name = unnamedDots.get(handle);
      if (value) handle.dataset.tooltip = pinValueText(value);
      else if (name) handle.dataset.tooltip = name;
      else delete handle.dataset.tooltip;
    }
  }

  // The values Prompt, Choice and Int keep in their config, shown again on
  // each edit that changes them. None while a wire stands in for the value.
  function showConfigPinValues(node: FlowNodeInstance): void {
    const values = configPinValues(node);
    const field = FLOW_NODE_REGISTRY[node.type]?.fieldOutput;
    if (values) showPinValues(node, field && !isFieldOutput(node, field, deps.graph()) ? {} : values);
  }

  function createPortRow(node: FlowNodeInstance, port: FlowPort, type: XYHandleType): HTMLDivElement {
    const nodeId = node.id;
    const row = document.createElement("div");
    row.className = `flow-port-row ${type === "target" ? "input" : "output"}`;
    const inspect = type === "source" && node.type === MATCH_ROWS_NODE_TYPE;
    const label = document.createElement(inspect ? "button" : "span");
    label.className = "flow-port-label";
    label.textContent = port.label;
    let template: PinMenu["template"];
    if (type === "target" && node.type === RESOLVE_REFERENCES_NODE_TYPE && port.id === "template") {
      template = { node, port: port.id, text: REFERENCE_TEMPLATE };
    }
    const handle = createHandleEl(nodeId, port.id, type, port.type, template && { row, template });
    describePin(port, label);
    // A plain input marked optional (FlowPort.required === false, e.g.
    // generate's image_1-image_5) fades like a widget input's unconnected pin.
    // Always starts unconnected: the view's correction pass and live edge
    // events sync it from there.
    if (type === "target" && port.required === false) {
      handle.classList.add("unconnected");
      optionalHandleEls.set(`${nodeId}:${port.id}`, handle);
    }
    // Every output starts faded too, safe for the same reason as the
    // optional-input case above.
    if (type === "source") {
      handle.classList.add("unconnected");
      outputHandleEls.set(`${nodeId}:${port.id}`, handle);
      // Outputs are always meaningfully exposable (a produced value an
      // app-mode form could display) — unlike a plain input socket, which
      // deliberately gets no toggle.
      bindExposeToggle(node, port.id, port.type, label, row);
    }
    if (type === "target") row.append(handle, label);
    else row.append(label, handle);
    return row;
  }

  // A pin beside the file or the text box it stands in for goes unnamed while
  // that shows, so its tooltip carries its name, ahead of any description that
  // doesn't already say it.
  function nameInTooltip({ port, row }: PlacedPin): void {
    const handle = row.querySelector<HTMLElement>(":scope > .handle");
    if (!handle) return;
    const { label, description } = port;
    const named = description && new RegExp(`\\b${label}\\b`, "i").test(description);
    handle.dataset.tooltip = !description ? label : named ? description : `${label}\n${description}`;
    unnamedDots.set(handle, handle.dataset.tooltip);
  }

  // A path pin's row, moved from the inputs to the left of the drop target
  // its wire stands in for. Its name shows only while wired, with the target
  // gone: unwired, the target already says what the pin takes.
  function placePathPin(nodeId: string, pin: PlacedPin, picker: PathPicker): void {
    pin.row.classList.add("flow-path-row");
    picker.target.replaceWith(pin.row);
    pin.row.appendChild(picker.target);
    picker.el.classList.add("flow-path-picker");
    pathPickerEls.set(`${nodeId}:${pin.port.id}`, picker.el);
    nameInTooltip(pin);
  }

  // The output row handing on what the box shows, moved from the outputs to
  // the right of the box, into the path pin's row where there is one. It is
  // named only while that pin's wire stands in for the box.
  function placeOutputBeside(pin: PlacedPin, box: HTMLElement): void {
    let fileRow = box.parentElement;
    if (!fileRow?.classList.contains("flow-path-row")) {
      fileRow = document.createElement("div");
      fileRow.className = "flow-port-row flow-path-row";
      box.replaceWith(fileRow);
      fileRow.appendChild(box);
    }
    fileRow.appendChild(pin.row);
    nameInTooltip(pin);
  }

  // A Prompt's or Text's `text` pins, moved beside the field they stand for:
  // on its first line and unnamed while it shows the text, named on a row of
  // their own once a wire into a Prompt's `text` hides it.
  function placeTextPins(node: FlowNodeInstance, field: HTMLElement, output: PlacedPin, pin?: PlacedPin): void {
    field.classList.add("flow-text-field");
    if (pin) {
      field.prepend(pin.row);
      pathPickerEls.set(`${node.id}:${pin.port.id}`, field);
      nameInTooltip(pin);
    }
    field.append(output.row);
    nameInTooltip(output);
    showConfigPinValues(node);
  }

  // A wired prompt stands in for the typed text, as any wire does for its
  // field, but what it brings is long and worth reading: its own read-only
  // box takes the field's place. The typed text is kept for when the wire goes.
  function syncReceivedPrompt(nodeId: string, wired: boolean): void {
    const field = pathPickerEls.get(`${nodeId}:text`);
    if (!field || !promptImageViews.has(nodeId) || receivedPrompts.has(nodeId) === wired) return;
    if (wired) {
      const box = createReceivedPrompt(deps.previewResult);
      receivedPrompts.set(nodeId, box);
      field.append(...box.parts);
      deps.resultBoxAdded(nodeId);
    } else {
      showReceived(nodeId, undefined);
      receivedPrompts.get(nodeId)?.dispose();
      receivedPrompts.delete(nodeId);
    }
    field.classList.toggle("receives", wired);
    const node = deps.graph().nodes.find((each) => each.id === nodeId);
    if (node) showConfigPinValues(node);
    deps.onLayoutChange(nodeId);
  }

  // A checkbox drawn in its output's row, left of the pin's name. While it is
  // on or exposed the row counts as used: a card hiding its unused pins would
  // otherwise hide a field that still acts.
  function placeFieldBeside(node: FlowNodeInstance, field: FlowNodeConfigField, row: HTMLDivElement): void {
    const { label } = field.beside ?? field;
    row.prepend(createConfigField(node, field, label));
    fieldDefaults.set(row, () => node.config[field.key] !== "true" && !(node.exposed ?? []).includes(field.key));
  }

  // What a node's other settings show or hide, after one of them changed.
  function syncFields(nodeId: string): void {
    const syncers = fieldSyncers.get(nodeId);
    if (!syncers) return;
    for (const sync of syncers) sync();
    deps.onLayoutChange(nodeId);
  }

  function createConfigField(
    node: FlowNodeInstance,
    field: FlowNodeConfigField,
    labelText = field.label,
  ): HTMLDivElement {
    const currentValue = typeof node.config[field.key] === "string" ? (node.config[field.key] as string) : "";
    const { wrap, label } = createConfigRow(labelText, field.description);
    wrap.dataset.configKey = field.key;
    const { readWhen } = field;
    if (readWhen) {
      const sync = () => {
        wrap.hidden = !readWhen(node.config);
      };
      sync();
      fieldSyncers.set(node.id, [...(fieldSyncers.get(node.id) ?? []), sync]);
    }

    if (field.type === "checkbox") {
      wrap.classList.add("checkbox");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "nodrag";
      input.checked = currentValue === "true";
      input.addEventListener("change", () => {
        node.config[field.key] = input.checked ? "true" : "false";
        persistGraph();
      });
      wrap.prepend(input);
      bindExposeToggle(node, field.key, "boolean", label, wrap);
      return wrap;
    }

    const save = (value: string) => {
      node.config[field.key] = value;
      persistGraph();
      showConfigPinValues(node);
      syncFields(node.id);
    };

    if (field.type === "integer") {
      const stored = () => (typeof node.config[field.key] === "string" ? (node.config[field.key] as string) : "");
      wrap.appendChild(createIntStepper(field, stored, save).el);
      bindExposeToggle(node, field.key, "number", label, wrap);
      return wrap;
    }
    if (field.type === "select") {
      wrap.appendChild(createSelectPicker(deps.contextMenu, field, currentValue, save));
      bindExposeToggle(node, field.key, "text", label, wrap);
      return wrap;
    }

    const control = document.createElement("input");
    control.className = "form-input nodrag";
    control.type = "text";
    control.value = currentValue;
    control.addEventListener("input", () => save(control.value));
    wrap.appendChild(control);
    bindExposeToggle(node, field.key, "text", label, wrap);
    return wrap;
  }

  // Hides a widget input's fallback control and un-fades any optional pin
  // once something is wired into the port; rerun on every edge change
  // touching it. Each lookup is a no-op for a port not in that map (a
  // required plain port is in neither; image_1-image_5 have a pin but no
  // fallback), so it's safe to call on any port.
  //
  // A wired path pin leaves its picker showing only itself, so the pin moves
  // and the card is measured again, or its wire would end where it was.
  function updateInputWidgetVisibility(nodeId: string, portId: string): void {
    dropMissingPin(nodeId, portId, "target");
    const key = `${nodeId}:${portId}`;
    const connected = deps.graph().edges.some((e) => e.target === nodeId && e.targetPort === portId);
    const control = inputWidgetEls.get(key);
    if (control && control.hidden !== connected) {
      control.hidden = connected;
      if (control instanceof HTMLTextAreaElement || control.matches('input[type="checkbox"]')) {
        deps.onLayoutChange(nodeId);
      }
    }
    optionalHandleEls.get(key)?.classList.toggle("unconnected", !connected);
    const picker = pathPickerEls.get(key);
    if (picker && picker.classList.contains("wired") !== connected) {
      picker.classList.toggle("wired", connected);
      deps.onLayoutChange(nodeId);
      const node = deps.graph().nodes.find((each) => each.id === nodeId);
      const table = tablePickers.get(nodeId);
      if (table && node) void syncTableColumns(node, table);
      if (node) showConfigPinValues(node);
    }
    if (portId === "prompt") {
      syncReceivedPrompt(nodeId, connected);
      promptSections.get(nodeId)?.setWired(connected);
    }
    // A wired model is unknown until the run, so the "+" stops at the ceiling,
    // and a frame wired or unwired shows or hides with it.
    if (portId === "model" || frameRows.get(nodeId)) followModel(nodeId);
    else if (SET_ONCE_PORTS.includes(portId)) modelSettingsViews.get(nodeId)?.refresh();
    unusedSyncers.get(nodeId)?.(true);
    syncJoinedPins(nodeId);
  }

  // What on a card follows its model: its frame pins, then its "+", and its
  // model settings.
  function followModel(nodeId: string): void {
    const sync = frameSyncers.get(nodeId) ?? slotAddRefreshers.get(nodeId);
    sync?.();
    resolutionRefreshers.get(nodeId)?.();
    modelSettingsViews.get(nodeId)?.refresh();
  }

  // Output-pin counterpart to the input version above — an output fades
  // once no outgoing edge is left; a source can fan out, so "connected"
  // means at least one. Same call sites as the input version.
  function updateOutputHandleVisibility(nodeId: string, portId: string): void {
    dropMissingPin(nodeId, portId, "source");
    const key = `${nodeId}:${portId}`;
    const connected = deps.graph().edges.some((e) => e.source === nodeId && e.sourcePort === portId);
    outputHandleEls.get(key)?.classList.toggle("unconnected", !connected);
    unusedSyncers.get(nodeId)?.(true);
    syncJoinedPins(nodeId);
  }

  // The ports wired on one side of a card, each once, in its port order: the
  // pins its wires end on while its own are hidden (joinedPins.ts).
  function joinsOf(node: FlowNodeInstance, side: "target" | "source", only?: readonly string[]): JoinedPin[] {
    const ports = side === "target" ? nodePorts(node).inputs : nodePorts(node).outputs;
    const wired = (portId: string) =>
      deps
        .graph()
        .edges.some((e) =>
          side === "target"
            ? e.target === node.id && e.targetPort === portId
            : e.source === node.id && e.sourcePort === portId,
        );
    return ports
      .filter((port) => (!only || only.includes(port.id)) && wired(port.id))
      .map((port) => ({ id: port.id, type: port.type }));
  }

  // A collapsed card's title stacks a pin for each wire on each side. An open
  // card has none: a hidden one would still measure, as a box at the corner,
  // and be taken for its port's pin.
  function syncJoinedPins(nodeId: string, measure = true): void {
    const card = titleEls.get(nodeId);
    if (!card) return;
    const { title, node } = card;
    for (const pin of title.querySelectorAll(".flow-joined-pin")) pin.remove();
    if (!node.collapsed) return;
    title.append(...joinedPins(joinsOf(node, "target"), "target"), ...joinedPins(joinsOf(node, "source"), "source"));
    if (measure) deps.onLayoutChange(nodeId);
  }

  // Whether a wire goes into the node's `context` pin.
  function contextWired(node: FlowNodeInstance): boolean {
    const port = FLOW_NODE_REGISTRY[node.type]?.contextPort;
    return port !== undefined && deps.graph().edges.some((e) => e.target === node.id && e.targetPort === port);
  }

  // A new wire into Match Rows changes the choices on its card and on a
  // Get Field reading the top row, even though that wire didn't move.
  function refreshSources(nodeId: string): void {
    const changed = new Set([nodeId]);
    for (const id of changed) {
      sourceRefreshers.get(id)?.();
      const node = titleEls.get(id)?.node;
      const route = node && COLUMN_ROUTES[node.type];
      if (!route) continue;
      for (const edge of deps.graph().edges) {
        if (edge.source === id && route.outputs.includes(edge.sourcePort)) changed.add(edge.target);
      }
    }
  }

  // What changes with what's wired into a node: getField's field list, and
  // a `whileWired` affix menu, shown only once its input has an edge, the
  // inverse of a widget fallback (hidden once its port connects). A no-op
  // for any node without either registered, so safe to call unconditionally.
  function updateSourceDependents(nodeId: string): void {
    refreshSources(nodeId);
    const dependent = sourceDependentEls.get(nodeId);
    if (!dependent) return;
    dependent.el.hidden = !deps.graph().edges.some((e) => e.target === nodeId && e.targetPort === dependent.portId);
  }

  function isExposed(node: FlowNodeInstance, id: string): boolean {
    return (node.exposed ?? []).includes(id);
  }

  // Applies/removes the exposed tint on whatever element represents a field
  // (a `.flow-port-label`/`.flow-config-label` span, or the control itself
  // for a label-less one like a dropzone): the type-<port type> class its pin
  // carries (web/styles/value-types.css) plus a bare `exposed` flag, so the
  // two stay visually consistent. Idempotent in both directions.
  function setExposedClass(el: HTMLElement, portType: FlowPortType, exposed: boolean): void {
    el.classList.toggle("exposed", exposed);
    el.classList.toggle(`type-${portType}`, exposed);
  }

  // Right-click a widget fallback, an output, a config field, a bespoke
  // picker, or the dot of a pin it belongs to, to mark it exposed for Flow's
  // App mode form (docs/flow.md's App mode section). Callers may pass the
  // whole row as `contextTarget` so right-clicking anywhere on it works, and
  // `actions` for what the field itself offers there, read as the menu opens.
  //
  // Deliberately never bound on a connect-only socket (a plain input,
  // toggleText's text row, a template-variable row) — it has no value of
  // its own to show in a form.
  function bindExposeToggle(
    node: FlowNodeInstance,
    id: string,
    portType: FlowPortType,
    labelEl: HTMLElement,
    contextTarget: HTMLElement = labelEl,
    actions: () => MenuItem[] = () => [],
  ): void {
    setExposedClass(labelEl, portType, isExposed(node, id));
    const field = { node, id, portType, labelEl, actions };
    exposeBindings.set(contextTarget, field);
    contextTarget.addEventListener("contextmenu", (event) => {
      const dot = contextTarget.querySelector<HTMLElement>(":scope > .handle");
      const pin = dot?.dataset.handleid === id ? dot : undefined;
      const edges = pin && wiresAt(node.id, id, pin.classList.contains("source") ? "source" : "target");
      openPinMenu(event, portType, edges, field);
    });
  }

  // A pin's menu, from its dot or its name, or a field's with no pin.
  function openPinMenu(
    event: MouseEvent,
    portType: FlowPortType | null,
    edges: FlowEdgeInstance[] | undefined,
    field: ExposeBinding | undefined,
    template?: PinMenu["template"],
  ): void {
    event.preventDefault();
    event.stopPropagation(); // the pane's own contextmenu handler already no-ops inside a .flow-node; this just skips the redundant work
    deps.menus.openPinMenu(event.clientX, event.clientY, {
      portType,
      edges,
      template,
      field: field && {
        exposed: isExposed(field.node, field.id),
        onToggle: exposeToggle(field),
        actions: field.actions(),
      },
    });
  }

  // What Expose runs, or undefined where it isn't offered: an output a For
  // Each zone gives per item is no result, so it is offered only to take
  // back an exposure made before it joined one.
  function exposeToggle({ node, id, portType, labelEl }: ExposeBinding): (() => void) | undefined {
    if (deps.locked()) return undefined;
    const perItem =
      nodePorts(node).outputs.some((port) => port.id === id) &&
      !isFieldOutput(node, id, deps.graph()) &&
      perItemNodes(deps.graph()).has(node.id);
    if (perItem && !isExposed(node, id)) return undefined;
    return () => {
      const exposed = new Set(node.exposed ?? []);
      const firstExposed = exposed.size === 0;
      if (exposed.has(id)) exposed.delete(id);
      else exposed.add(id);
      node.exposed = exposed.size > 0 ? Array.from(exposed) : undefined;
      if (firstExposed) placeExposedNode(deps.graph(), node);
      setExposedClass(labelEl, portType, isExposed(node, id));
      persistGraph();
    };
  }

  // A widget input's port row (see FlowNodeInputWidget in flowNodes.ts):
  // pin and label, plus an inline fallback control that hides once an edge
  // lands on the port. The fallback's value stays in `config[port.id]`
  // either way, so it's remembered if the edge is later removed. A model
  // input's control is the model picker, over the lists the view shares.
  //
  // `unlabeled` leaves the pin's name off, so the box itself takes the
  // exposed tint, and a wired row is its pin alone.
  function createWidgetPortRow(
    node: FlowNodeInstance,
    port: FlowPort,
    widget: FlowNodeInputWidget,
    unlabeled = false,
  ): HTMLDivElement {
    const row = document.createElement("div");
    row.className = `flow-port-row input has-widget${unlabeled ? " unlabeled" : ""}`;
    row.dataset.configKey = port.id;
    const handle = createHandleEl(node.id, port.id, "target", port.type);
    const label = document.createElement("span");
    label.className = "flow-port-label";
    label.textContent = port.label;

    // A key the config lacks reads as a run reads it: a new node's value is
    // written when the node is made, never shown to an older one.
    const currentValue = () =>
      blankAsDefault(
        node.type,
        port.id,
        typeof node.config[port.id] === "string" ? (node.config[port.id] as string) : "",
      );

    const save = (value: string) => {
      node.config[port.id] = value;
      persistGraph();
      syncFields(node.id);
    };
    let control: HTMLElement;
    const modelField = createNodeModelField(deps.modelFields, node, widget, currentValue, persistGraph, () =>
      followModel(node.id),
    );
    if (modelField) {
      control = modelField;
    } else if (widget.type === "column") {
      const picker = pickers.createColumnPicker(node, widget);
      sourceRefreshers.set(node.id, picker.refresh);
      control = picker.el;
    } else if (widget.type === "integer") {
      control = createIntStepper(widget, currentValue, save).el;
    } else if (
      widget.type === "select" &&
      port.id === "resolution" &&
      FLOW_NODE_REGISTRY[node.type]?.inputWidgets?.some(
        (each) => each.type === "videoModel" || each.type === "imageModel",
      )
    ) {
      control = createResolutionControl(node, widget, currentValue);
    } else if (widget.type === "select") {
      control = createSelectPicker(deps.contextMenu, widget, currentValue(), save);
    } else if (widget.type === "checkbox") {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = currentValue() === "true";
      input.addEventListener("change", () => save(input.checked ? "true" : "false"));
      control = input;
    } else {
      const input = createTextWidget(widget, currentValue(), save);
      attachPlaceholderSuggestions(input, () =>
        fieldChoices(node.type, port.id, new Date(), comparePickers.get(node.id)?.fields()),
      );
      control = input;
    }
    control.classList.add("nodrag");
    describePin(port, ...(unlabeled ? [] : [label]), ...(modelField ? [] : [control]));
    const key = `${node.id}:${port.id}`;
    inputWidgetEls.set(key, control);
    optionalHandleEls.set(key, handle);
    // Always starts unconnected — safe at creation time for the same reason
    // as the plain optional-port case above.
    handle.classList.add("unconnected");
    // A widget's own fallback control holds a real value by itself
    // (unlike a plain socket), so it's always exposable — e.g. toggleText's
    // "true" checkbox, the example this feature was built around.
    bindExposeToggle(node, port.id, port.type, unlabeled ? control : label, row);
    // A model's effort is picked in its row, so it counts with the model.
    fieldDefaults.set(
      row,
      () => holdsNewNodeValue(node.type, port.id, node.config) && !(modelField && node.config[EFFORT_KEY]),
    );

    row.append(handle, ...(unlabeled ? [] : [label]), control);
    if (widget.multiline) nameInTooltip({ port, row });
    return row;
  }

  // One of a column input of a Make Object or an Add Row node: pin and the
  // column's label, plus what the field gets when nothing is wired, hidden
  // once something is.
  //
  // No Expose: App mode and a run's inputs set a field by its config key,
  // and these values live under `values`, apart from the node's own keys.
  function createColumnPortRow(node: FlowNodeInstance, column: TableColumn, port: FlowPort): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "flow-port-row input";
    const handle = createHandleEl(node.id, port.id, "target", port.type);
    // Always starts unconnected, as every optional pin does at creation.
    handle.classList.add("unconnected");
    const label = document.createElement("span");
    label.className = "flow-port-label";
    label.textContent = port.label;
    // The column's id, the key a row object gives it. Set on the card, not as
    // the pin's description, which App mode shows to whoever fills the form.
    label.dataset.tooltip = column.id;
    row.append(handle, label);
    const key = `${node.id}:${port.id}`;
    optionalHandleEls.set(key, handle);

    const control = createColumnControl(node, column);
    if (control) {
      row.classList.add("has-widget");
      inputWidgetEls.set(key, control);
      row.appendChild(control);
    }
    // A new node holds no column values, and a run leaves an empty one out.
    fieldDefaults.set(row, () => !columnPinsConfig(node.config).values[column.id]);
    return row;
  }

  // The control for a column's unwired value, by its type. A media or path
  // column has none: it takes a path from a wire. A date and time filled in
  // on a new row says so, which is the Table's to decide, not the node's.
  //
  // On an Update Row a blank keeps the cell as it is, so every control can
  // show "Unchanged": a select or checkbox showing a value it wouldn't write
  // would claim a change the run never makes.
  function createColumnControl(node: FlowNodeInstance, column: TableColumn): HTMLElement | undefined {
    const stored = columnPinsConfig(node.config).values[column.id];
    const save = (value: string) => {
      node.config.values = { ...columnPinsConfig(node.config).values, [column.id]: value };
      persistGraph();
    };
    const keeps = node.type === UPDATE_ROW_NODE_TYPE;
    const unchanged = { value: "", label: "Unchanged" };

    switch (column.type) {
      case "media":
      case "path":
        return undefined;
      case "datetime": {
        if (keeps || column.default !== "now") return textControl();
        const hint = document.createElement("span");
        hint.className = "flow-port-hint";
        hint.textContent = "time added";
        return hint;
      }
      case "checkbox": {
        if (keeps) {
          const states = [
            { value: "true", label: "Checked" },
            { value: "false", label: "Unchecked" },
          ];
          return createSelectControl(stored ?? "", [unchanged, ...states], save);
        }
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "nodrag";
        input.checked = stored === "true";
        input.addEventListener("change", () => save(input.checked ? "true" : "false"));
        return input;
      }
      case "select": {
        const options = (column.options ?? []).map((option) => ({ value: option, label: option }));
        if (keeps) return createSelectControl(stored ?? "", [unchanged, ...options], save);
        return createSelectControl(stored ?? options[0]?.value ?? "", options, save);
      }
      case "score": {
        const marks = createScoreControl({ field: column, value: stored ?? "", label: column.label, onChange: save });
        marks.classList.add("nodrag");
        return marks;
      }
      case "color":
      case "date":
      case "integer":
      case "list":
      case "number":
      case "text":
        return textControl();
      default:
        return column.type satisfies never;
    }

    function textControl(): HTMLInputElement {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "form-input nodrag";
      if (column.type === "integer") input.inputMode = "numeric";
      if (column.type === "number") input.inputMode = "decimal";
      if (keeps) input.placeholder = unchanged.label;
      input.value = stored ?? "";
      input.addEventListener("input", () => save(input.value));
      if (column.type === "text") attachPlaceholderSuggestions(input, () => dateChoices(new Date()));
      return input;
    }
  }

  // A Make Object node's Table. Read again on every build, so the pins follow
  // the Table's columns as they are now — one added, renamed or deleted.
  function createMakeObjectContent(node: FlowNodeInstance): HTMLDivElement {
    const picker = pickers.createMakeObjectPicker(node, () => deps.remount(node.id));
    void syncTableColumns(node, picker);
    return picker.el;
  }

  // A Write Table's template, read again on every build, so a run writes
  // the shape it has now.
  function createWriteTableContent(node: FlowNodeInstance): HTMLDivElement {
    const picker: MakeObjectPicker = pickers.createTableShapePicker(node, () => void syncTableShape(node, picker));
    void syncTableShape(node, picker);
    return picker.el;
  }

  // Records the template's shape, as a Make Object records columns. A gone
  // template keeps the shape recorded: the run never reads it, so it fails
  // nothing.
  async function syncTableShape(node: FlowNodeInstance, picker: MakeObjectPicker): Promise<void> {
    const tablePath = typeof node.config.tablePath === "string" ? node.config.tablePath : "";
    if (!tablePath) return;
    const file = await readTableFor(tablePath, picker);
    if (!file) return;
    if (file.missing) {
      picker.setDetail(`${noFileAt(file.path)}. Its columns are kept.`);
      return;
    }
    picker.describe(file.columns.length, file.rows.length);
    const shape = tableShapeOf(file);
    if (TABLE_SHAPE_KEYS.every((key) => JSON.stringify(shape[key]) === JSON.stringify(node.config[key]))) return;
    for (const key of TABLE_SHAPE_KEYS) {
      if (shape[key] === undefined) delete node.config[key];
      else node.config[key] = shape[key];
    }
    persistGraph();
  }

  // An Add Row's or Update Row's Table: the one it writes, and, read again
  // on every build, the columns its pins follow. While it gives pins it shows
  // through a wired path too (`gives-columns`), since the pins are still its.
  function createRowWriterContent(node: FlowNodeInstance): AddRowPicker {
    const remount = () => deps.remount(node.id);
    const picker =
      node.type === UPDATE_ROW_NODE_TYPE
        ? pickers.createUpdateRowPicker(node, remount)
        : pickers.createAddRowPicker(node, remount);
    picker.el.classList.toggle("gives-columns", (writerColumns(node) ?? []).length > 0);
    tablePickers.set(node.id, picker);
    void syncTableColumns(node, picker);
    return picker;
  }

  // Records the Table's columns, and rebuilds the card when they changed;
  // the rebuild's own read then finds nothing to change. A deleted column
  // takes its wires with it: a column's id survives a rename, so its wires
  // could only ever be disconnected from a missing pin.
  //
  // A gone Table reads as an empty one, which would pass for a Table whose
  // columns all went and take the node's wires: the node keeps both. Make
  // Object's run never reads the Table, so it fails nothing; Add Row's does
  // unless a wire names another Table, and its chip says so as the run will.
  async function syncTableColumns(node: FlowNodeInstance, picker: MakeObjectPicker | AddRowPicker): Promise<void> {
    const { tablePath, columns: saved } = columnPinsConfig(node.config);
    if (!tablePath) return;
    const file = await readTableFor(tablePath, picker);
    if (!file) return;
    const pathPort = FLOW_NODE_REGISTRY[node.type]?.pathInput?.portId;
    const wired =
      writerColumns(node) !== undefined &&
      deps.graph().edges.some((edge) => edge.target === node.id && edge.targetPort === pathPort);
    if (file.missing) {
      if (node.type === MAKE_OBJECT_NODE_TYPE) picker.setDetail(`${noFileAt(file.path)}. Its columns are kept.`);
      else if (!wired && "setMissing" in picker) picker.setMissing(noFileAt(file.path));
      return;
    }
    const columns = recordColumns(file.columns);
    const pinned = writerColumns({ ...node, config: { columns } }) ?? [];
    if (wired && pinned.length > 0) picker.setDetail("Sets the columns. The wire picks the Table.");
    else picker.describe(file.columns.length, file.rows.length);
    if (JSON.stringify(columns) === JSON.stringify(saved)) return;
    node.config.columns = columns;
    redrawPins(node);
  }

  // Records the canvas's layers as pins, and rebuilds the card when they
  // changed; the rebuild's own read then finds nothing to change. Unlike a
  // Table's column, a gone layer keeps its wire, on a missing pin named as
  // the node recorded it: a rename keeps a layer's id, so a pin goes only
  // with its layer, and its wire fails the run rather than vanishing.
  //
  // Read as the user reads the space, as a Table's columns are: what the
  // pins are isn't the Flow's to be granted.
  async function syncCanvasLayers(node: FlowNodeInstance, picker: LoadCanvasPicker): Promise<void> {
    const { canvasPath, layers: saved } = loadCanvasConfig(node.config);
    if (!canvasPath) return;
    let file: FileResponse;
    try {
      file = await deps.loadFile(canvasPath);
    } catch {
      // A gone canvas keeps its pins: its chip says it's gone.
      return;
    }
    const format = await import("../../src/protocol/canvasFile.ts");
    const canvas = file.kind === "canvas" ? format.parseCanvasFile(file.content) : undefined;
    if (!canvas) {
      picker.setDetail("Not a canvas Pragma can read");
      return;
    }
    picker.setDetail(describePinlessLayers(pinlessLayers(canvas.layers)));
    const wired = new Set(deps.graph().edges.flatMap((edge) => (edge.target === node.id ? [edge.targetPort] : [])));
    const layers = recordCanvasLayers(canvasPinLayers(canvas.layers), saved, wired);
    if (JSON.stringify(layers) === JSON.stringify(saved)) return;
    node.config.layers = layers;
    persistGraph();
    deps.remount(node.id);
  }

  // The card drawn again for the pins its config gives now, with the wires
  // into a missing or retyped pin dropped.
  function redrawPins(node: FlowNodeInstance, previous?: ReadonlyMap<string, PlacedPin>): void {
    const kept = new Set<string>();
    for (const port of nodePorts(node).inputs) {
      const before = previous?.get(port.id);
      if (!before || before.port.type === port.type) kept.add(port.id);
    }
    const graph = deps.graph();
    const dropped = graph.edges.filter((edge) => edge.target === node.id && !kept.has(edge.targetPort));
    graph.edges = graph.edges.filter((edge) => !dropped.includes(edge));
    persistGraph();
    deps.remount(node.id);
    for (const edge of dropped) updateOutputHandleVisibility(edge.source, edge.sourcePort);
  }

  function outputRenamed(nodeId: string): void {
    for (const edge of deps.graph().edges) if (edge.source === nodeId) chipRelabelers.get(edge.target)?.();
  }

  function queryControlDeps(node: FlowNodeInstance, pins: ReadonlyMap<string, PlacedPin>): QueryControlDeps {
    sourceRefreshers.delete(node.id);
    chipRelabelers.delete(node.id);
    return {
      persistGraph,
      pinsChanged: () => redrawPins(node, pins),
      sourceName: (portId) => {
        const source = sourceIn(deps.graph(), node.id, portId);
        return source && sourceValueName(source, outputNames.get(`${source.node.id}:${source.portId}`));
      },
      attachChips: (chips, relabel) => {
        sourceRefreshers.set(node.id, relabel);
        chipRelabelers.set(node.id, relabel);
        for (const [portId, chip] of chips) {
          const pin = pins.get(portId);
          if (!pin) continue;
          pin.row.classList.add("flow-path-row");
          chip.replaceWith(pin.row);
          pin.row.appendChild(chip);
          nameInTooltip(pin);
        }
      },
      layoutChanged: () => {
        unusedSyncers.get(node.id)?.(false);
        deps.onLayoutChange(node.id);
      },
    };
  }

  // A Load Class's Class, then its filter chips, each beside its pin, Sort,
  // Limit and the line saying what the query keeps. The query sits outside
  // the Class's picker, so a wired Class hides only the dragged one.
  function createLoadClassContent(
    node: FlowNodeInstance,
    pins: ReadonlyMap<string, PlacedPin>,
  ): { picker: PathPicker; query: HTMLElement } {
    let card: LoadClassCard | undefined;
    const pathPort = FLOW_NODE_REGISTRY[node.type]?.pathInput?.portId;
    const picker = pickers.createClassPicker(node, () => void card?.refresh());
    card = createLoadClassCard(node, {
      ...queryControlDeps(node, pins),
      ensureCapability: deps.ensureCapability,
      classRows: deps.classRows,
      pathWired: () => deps.graph().edges.some((edge) => edge.target === node.id && edge.targetPort === pathPort),
      setDetail: picker.setDetail,
      setMissing: picker.setMissing,
    });
    card.el.appendChild(picker.detail);
    void card.refresh();
    return { picker, query: card.el };
  }

  // A Table a node names, or nothing, with why on its stat line.
  async function readTableFor(
    tablePath: string,
    picker: { setDetail(text: string): void },
  ): Promise<Extract<FileResponse, { kind: "table" }> | undefined> {
    let file: FileResponse;
    try {
      file = await deps.loadFile(tablePath);
    } catch {
      picker.setDetail("Can't read this Table");
      return undefined;
    }
    if (file.kind !== "table" || file.locked === "unreadable") {
      picker.setDetail("Not a Table Pragma can read");
      return undefined;
    }
    return file;
  }

  // The row of the input a type's `affix` names: pin and label, plus the
  // Prepend/Append menu placing that input's text, around Toggle's pick or
  // in Add to Note's note. Not a labeled config field, since the port label
  // already says what is placed, and not a widget fallback: a `whileWired`
  // menu shows once connected rather than hiding.
  function createAffixPortRow(node: FlowNodeInstance, port: FlowPort, whileWired: boolean): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "flow-port-row input has-widget";
    row.dataset.configKey = "affixMode";
    const handle = createHandleEl(node.id, port.id, "target", port.type);
    const label = document.createElement("span");
    label.className = "flow-port-label";
    label.textContent = port.label;
    describePin(port, label);

    const select = createSelectControl(
      affixModeOf(node),
      [
        { value: "prepend", label: "Prepend" },
        { value: "append", label: "Append" },
      ],
      (value) => {
        node.config.affixMode = value;
        persistGraph();
      },
    );
    if (whileWired) sourceDependentEls.set(node.id, { el: select, portId: port.id });

    row.append(handle, label, select);
    return row;
  }

  // Select Item's `compare_to`: the pin, and beside it the field compared with
  // the wired text. On a row of its own the menu would offer a choice that does
  // nothing until something is wired.
  function createComparePortRow(node: FlowNodeInstance, port: FlowPort): HTMLDivElement {
    const row = createPortRow(node, port, "target");
    row.classList.add("has-widget");
    row.dataset.configKey = "compareField";
    const picker = pickers.createCompareFieldPicker(node);
    comparePickers.set(node.id, picker);
    sourceRefreshers.set(node.id, picker.refresh);
    fieldSyncers.set(node.id, [...(fieldSyncers.get(node.id) ?? []), picker.show]);
    row.append(picker.el);
    return row;
  }

  function drawnRows(container: HTMLElement, spec: SlotSpec): HTMLElement[] {
    return [...container.children].filter(
      (child): child is HTMLElement => child instanceof HTMLElement && child.dataset.slotGroup === spec.slotsKey,
    );
  }

  // Keep a drawn row available after its wire goes away, so adding
  // another row can't give two controls the same pin.
  function shownSlots(node: FlowNodeInstance, spec: SlotSpec, container: HTMLElement): number[] {
    const drawn = drawnRows(container, spec).map((row) => Number(row.dataset.slot));
    return [...new Set([...graphSlots(spec, node, deps.graph().edges), ...drawn])].sort((a, b) => a - b);
  }

  // Template Variables' per-slot row: a plain pin (no fallback — the value
  // comes from upstream) plus an editable name, written as the {{name}}
  // placeholder it fills in `source`, so a named pin reads apart from a
  // built-in one.
  //
  // Styled unboxed (.has-label, see web/styles/flow/ports.css), not
  // .has-widget's boxed fallback: the name describes the pin, never a value
  // that could stand in for it.
  function createVariablePortRow(
    node: FlowNodeInstance,
    spec: SlotView<VariableSlots>,
    index: number,
    inputsEl: HTMLDivElement,
  ): HTMLDivElement {
    const portId = spec.portId(index);
    const row = document.createElement("div");
    row.className = "flow-port-row input has-label";
    const handle = createHandleEl(node.id, portId, "target", "text");
    const nameKey = spec.configKey(index);
    const input = document.createElement("input");
    input.type = "text";
    input.className = "flow-variable-name-input";
    input.placeholder = "name";
    input.value = typeof node.config[nameKey] === "string" ? (node.config[nameKey] as string) : "";
    // The field is as wide as data-text (ports.css), so it follows every
    // change to the name, or the closing braces stop following the name.
    const field = document.createElement("span");
    field.className = "flow-variable-name-field";
    const sizeToName = () => {
      field.dataset.text = input.value || input.placeholder;
    };
    sizeToName();
    field.append(input);
    const brace = (text: string) => {
      const span = document.createElement("span");
      span.className = "flow-variable-name-brace";
      span.setAttribute("aria-hidden", "true");
      span.textContent = text;
      return span;
    };
    const name = document.createElement("label");
    name.className = "flow-variable-name nodrag";
    name.append(brace("{{"), field, brace("}}"));
    input.addEventListener("input", () => {
      // Constrained to \w, exactly the placeholder pattern's name class — a
      // wider allowance (e.g. hyphen) would name a slot no placeholder can
      // reach. Stripped in place rather than rejected so a paste still
      // lands usably, with the cursor shifted back by the characters removed
      // before it instead of jumping to the end.
      const cursor = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, cursor);
      const sanitized = input.value.replace(/[^\w]/g, "");
      if (sanitized !== input.value) {
        const removedBeforeCursor = before.length - before.replace(/[^\w]/g, "").length;
        input.value = sanitized;
        const newCursor = cursor - removedBeforeCursor;
        input.setSelectionRange(newCursor, newCursor);
      }
      sizeToName();
      node.config[nameKey] = input.value;
      persistGraph();
    });
    describePin(
      nodePorts(node).inputs.find((port) => port.id === portId),
      input,
    );
    row.append(handle, name);

    if (index > spec.floor) row.appendChild(createRemoveSlotButton(node, spec, index, row, inputsEl));

    return row;
  }

  // For Each End's slot, on one row: its pin, named as a Template Variables
  // slot is, how the slot is handed on, and the output that hands it on, its
  // own row unnamed at the end with its name in its dot's tooltip, a list's
  // in the plural. Removing the slot takes the output's wires too.
  function createCollectRow(
    node: FlowNodeInstance,
    spec: SlotView<CollectSlots>,
    index: number,
    inputsEl: HTMLDivElement,
  ): HTMLDivElement {
    const portId = spec.portId(index);
    const listId = spec.outputId(index);
    const nameKey = spec.configKey(index);
    const row = document.createElement("div");
    row.className = "flow-port-row input has-label flow-collect-row";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "flow-variable-name-input";
    input.placeholder = "name";
    input.value = typeof node.config[nameKey] === "string" ? (node.config[nameKey] as string) : "";
    const field = document.createElement("span");
    field.className = "flow-variable-name-field";
    field.append(input);
    const name = document.createElement("label");
    name.className = "flow-variable-name nodrag";
    name.append(field);
    const collect = forEachEndCollect(spec, node.config, index);
    const listPort = nodePorts(node).outputs.find((port) => port.id === listId) ?? {
      id: listId,
      type: "object",
      label: listId,
    };
    const list = createPortRow(node, listPort, "source");
    const dot = list.querySelector<HTMLElement>(":scope > .handle");
    const named = () => {
      field.dataset.text = input.value || input.placeholder;
      if (!dot) return;
      const title = collect === "list" ? listLabel(input.value, listId) : input.value || listId;
      dot.dataset.tooltip = listPort.description ? `${title}\n${listPort.description}` : title;
      unnamedDots.set(dot, dot.dataset.tooltip);
    };
    named();
    input.addEventListener("input", () => {
      named();
      node.config[nameKey] = input.value;
      persistGraph();
      outputRenamed(node.id);
    });
    describePin(
      nodePorts(node).inputs.find((port) => port.id === portId),
      input,
    );
    const picker = createCollectPicker(deps.contextMenu, collect, (value) => setCollect(node, spec, index, value));
    row.append(createHandleEl(node.id, portId, "target", "text"), name, picker);
    if (index > spec.floor) {
      row.appendChild(createRemoveSlotButton(node, spec, index, row, inputsEl));
    } else {
      const spacer = document.createElement("span");
      spacer.className = "flow-collect-spacer";
      row.appendChild(spacer);
    }
    row.appendChild(list);
    return row;
  }

  // A slot's new way retypes its output: the output's wires into pins of
  // another type go, and the card is drawn again with the new pin.
  function setCollect(node: FlowNodeInstance, spec: CollectSlots, index: number, value: ForEachEndCollect): void {
    if (value === forEachEndCollect(spec, node.config, index)) return;
    const key = spec.collectKey(index);
    if (value === "list") delete node.config[key];
    else node.config[key] = value;
    const listId = spec.outputId(index);
    const type = nodePorts(node).outputs.find((port) => port.id === listId)?.type;
    const graph = deps.graph();
    const refused = (edge: FlowEdgeInstance) => {
      if (edge.source !== node.id || edge.sourcePort !== listId || !type) return false;
      const target = graph.nodes.find((each) => each.id === edge.target);
      const takes = target ? nodePorts(target).inputs.find((port) => port.id === edge.targetPort)?.type : undefined;
      return takes !== undefined && !flowPortTypesCompatible(type, takes);
    };
    const dropped = graph.edges.filter(refused);
    graph.edges = graph.edges.filter((edge) => !dropped.includes(edge));
    persistGraph();
    deps.remount(node.id);
    for (const edge of dropped) {
      updateInputWidgetVisibility(edge.target, edge.targetPort);
      updateSourceDependents(edge.target);
    }
  }

  // Every slot past the floor gets one, so a card never shrinks below it.
  // Removing a slot drops its edges, in or out, its config value and its
  // exposure, or App Mode would keep a field for a pin the card hides.
  function createRemoveSlotButton(
    node: FlowNodeInstance,
    spec: SlotView,
    index: number,
    row: HTMLDivElement,
    container: HTMLDivElement,
    onRemove?: () => void,
  ): HTMLButtonElement {
    const { input, output } = slotPins(spec, index);
    const button = createTrashButton(`Remove ${spec.noun}`);
    button.addEventListener("click", () => {
      const graph = deps.graph();
      const touches = (e: FlowEdgeInstance) =>
        (e.target === node.id && e.targetPort === input) || (e.source === node.id && e.sourcePort === output);
      const removedEdges = graph.edges.filter(touches);
      graph.edges = graph.edges.filter((e) => !touches(e));
      for (const key of slotKeys(spec, index)) delete node.config[key];
      if (input) {
        inputWidgetEls.delete(`${node.id}:${input}`);
        optionalHandleEls.delete(`${node.id}:${input}`);
      }
      if (output) outputHandleEls.delete(`${node.id}:${output}`);
      if (node.exposed) {
        const kept = node.exposed.filter((id) => id !== input && id !== output);
        node.exposed = kept.length ? kept : undefined;
      }
      node.config[spec.slotsKey] = shownSlots(node, spec, container).filter((n) => n > spec.floor && n !== index);
      row.remove();
      onRemove?.();
      slotAddRefreshers.get(node.id)?.();
      deps.onLayoutChange(node.id);
      persistGraph();
      for (const edge of removedEdges) {
        if (edge.target === node.id) {
          updateOutputHandleVisibility(edge.source, edge.sourcePort);
        } else {
          updateInputWidgetVisibility(edge.target, edge.targetPort);
          updateSourceDependents(edge.target);
        }
      }
    });
    return button;
  }

  function appendSlotRows(
    node: FlowNodeInstance,
    container: HTMLDivElement,
    groups: SlotRows[],
    menu?: {
      label: string;
      word: (options: AddChoice[]) => string;
      others?: () => AddChoice[];
    },
  ): void {
    const buildRow = (group: SlotRows, slot: number) => {
      const element = group.build(slot);
      element.dataset.slotGroup = group.view.slotsKey;
      element.dataset.slot = String(slot);
      return element;
    };
    for (const group of groups) {
      for (const slot of graphSlots(group.view, node, deps.graph().edges)) {
        container.appendChild(buildRow(group, slot));
      }
    }
    const spec = groups[0].view;
    const row = document.createElement("div");
    row.className = "flow-add-variable-row";
    // A card hiding its unused pins would hide the pin this adds at once, an
    // output, an optional input or a field that starts empty, so the "+" goes
    // with them.
    const first = spec.portId(1);
    const ports = nodePorts(node);
    if (
      ports.outputs.some((port) => port.id === first) ||
      ports.inputs.find((port) => port.id === first)?.required === false ||
      FLOW_NODE_REGISTRY[node.type]?.inputWidgets?.some((widget) => widget.portId === first)
    ) {
      row.classList.add("unused");
    }
    const button = document.createElement("button");
    button.type = "button";
    const icon = document.createElement("span");
    // The "+" reads as one more pin, its name where a pin's goes.
    const word = document.createElement("span");
    button.className = "flow-add-reference nodrag";
    icon.className = "flow-add-reference-icon";
    word.className = "flow-add-reference-label";
    button.append(icon, word);
    // Fill the lowest gap within this group. The next group's first
    // row bounds insertion when several kinds share the same button.
    const choice = (group: SlotRows, index: number): AddChoice[] => {
      const { view, label, limit } = group;
      const slots = shownSlots(node, view, container);
      const next = slotNumbers(view).find((slot) => !slots.includes(slot));
      const most = limit?.();
      if (next === undefined || (most !== undefined && slots.length >= most)) return [];
      const add = () => {
        node.config[view.slotsKey] = [...slots.filter((n) => n > view.floor), next].sort((a, b) => a - b);
        const after =
          drawnRows(container, view).find((child) => Number(child.dataset.slot) > next) ??
          groups.slice(index + 1).flatMap((other) => drawnRows(container, other.view))[0];
        container.insertBefore(buildRow(group, next), after ?? row);
        refresh();
        deps.onLayoutChange(node.id);
        persistGraph();
      };
      return [{ label: label ?? view.noun, port: view.portId(next), add }];
    };
    const available = (): AddChoice[] => [...(menu?.others?.() ?? []), ...groups.flatMap(choice)];
    const label = (options: AddChoice[]) =>
      options.length === 1 ? `Add ${options[0].label.toLowerCase()}` : (menu?.label ?? `Add ${spec.noun}`);
    const refresh = () => {
      const options = available();
      button.setAttribute("aria-label", label(options));
      word.textContent = menu ? menu.word(options) : `New ${spec.noun}`;
      const hidden = options.length === 0;
      if (row.hidden === hidden) return;
      row.hidden = hidden;
      if (row.parentElement) deps.onLayoutChange(node.id);
    };
    const offer = (options: AddChoice[], pick: (option: AddChoice) => void) => {
      if (options.length === 1) pick(options[0]);
      if (options.length < 2) return;
      deps.contextMenu.open({
        items: options.map((option) => ({ label: option.label, run: () => pick(option) })),
        anchor: button,
        ariaLabel: label(options),
      });
    };
    button.addEventListener("click", () => offer(available(), (option) => option.add()));
    if (slotPins(spec, 1).input) {
      // The whole row takes a drop, and the wire ends on the disc.
      const handleId = `+${spec.slotsKey}`;
      for (const el of [button, icon]) markWireEnd(el, node.id, handleId, "target");
      const key = `${node.id}:${handleId}`;
      const fitting = (takes: (portId: string) => boolean) => available().filter((option) => takes(option.port));
      const addPin: AddPin = {
        offers: (takes) => fitting(takes).length > 0,
        add: (takes, added) =>
          offer(fitting(takes), (option) => {
            // An outside change can redraw this card or take the wire's
            // source while the menu is open.
            if (addPins.get(key) !== addPin || !takes(option.port)) return;
            option.add();
            added(option.port);
          }),
        light: (on) => button.classList.toggle("drag-over", on),
      };
      addPins.set(key, addPin);
    }
    row.appendChild(button);
    refresh();
    container.appendChild(row);
    const other = slotAddRefreshers.get(node.id);
    slotAddRefreshers.set(node.id, () => {
      other?.();
      refresh();
    });
  }

  // A Generate node's resolution, drawn again as the model or its list
  // changes. A video's: the node's sizes and the picked model's own, each
  // one the model doesn't list named with the size it sends instead. An
  // image's: blank for the model's own, then the names it lists, which
  // don't compare as a clip's do, so one it lacks is said to be left out.
  function createResolutionControl(
    node: FlowNodeInstance,
    widget: FlowNodeInputWidget,
    current: () => string,
  ): HTMLButtonElement {
    const image = FLOW_NODE_REGISTRY[node.type]?.inputWidgets?.some((each) => each.type === "imageModel");
    const build = () => {
      const picked = pickedModel(node);
      const listed = picked && deps.modelFields.resolutions(picked.kind, picked.ref);
      const pick = (value: string) => {
        node.config.resolution = value;
        persistGraph();
      };
      if (image) {
        const lacks = (value: string) => (value && listed && !listed.includes(value) ? "left out" : undefined);
        return createSelectPicker(
          deps.contextMenu,
          { ...widget, options: ["", ...(listed ?? [])] },
          current(),
          pick,
          lacks,
        );
      }
      const options = offeredResolutions(widget.options ?? [], listed);
      const sends = (value: string) => {
        const sent = listed && sentResolution(value, listed);
        return sent === undefined ? undefined : sent ? `sends ${sent}` : "takes no size";
      };
      return createSelectPicker(deps.contextMenu, { ...widget, options }, current(), pick, sends);
    };
    let button = build();
    resolutionRefreshers.set(node.id, () => {
      const next = build();
      next.className = button.className;
      next.hidden = button.hidden;
      if (button.dataset.tooltip) next.dataset.tooltip = button.dataset.tooltip;
      button.replaceWith(next);
      inputWidgetEls.set(`${node.id}:resolution`, next);
      button = next;
    });
    return button;
  }

  // A folded Generate card's line: its model and settings as a job row names
  // them, then each one a wire brings, by name, as its value is the run's.
  function settingsSummary(node: FlowNodeInstance): string {
    const wired = SET_ONCE_PORTS.filter((portId) =>
      deps.graph().edges.some((e) => e.target === node.id && e.targetPort === portId),
    );
    const typed = (portId: string) => {
      if (wired.includes(portId)) return undefined;
      const stored = typeof node.config[portId] === "string" ? (node.config[portId] as string) : "";
      return blankAsDefault(node.type, portId, stored) || undefined;
    };
    const picked = pickedModel(node);
    const duration = typed("duration");
    const set = describeSettings(picked && deps.modelFields.name(picked.kind, picked.ref), {
      resolution: typed("resolution"),
      duration: duration && /^\d+$/.test(duration) ? Number(duration) : undefined,
      aspectRatio: typed("aspect_ratio"),
    });
    return [set, ...wired.map((portId) => `${formLabel(portId)} wired`)].filter(Boolean).join(" · ");
  }

  // What a Generate node has wired, which its task mode follows on Auto.
  function wiredInputs(node: FlowNodeInstance): WiredInputs {
    const definition = FLOW_NODE_REGISTRY[node.type];
    const slots = (kind: ReferenceSlots["kind"]) =>
      definition?.slotGroups
        ?.filter((spec) => spec.kind === kind)
        .flatMap((spec) => slotNumbers(spec).map(spec.portId)) ?? [];
    const wired = (portIds: readonly (string | undefined)[]) =>
      deps.graph().edges.some((e) => e.target === node.id && portIds.includes(e.targetPort));
    const clips = wired(slots("video"));
    return {
      references: clips || wired(slots("image")),
      clips,
      frames: wired([definition?.framePorts?.start, definition?.framePorts?.end]),
    };
  }

  // A line per set-once input for the folded heading's tooltip: its value, or
  // "wired" while a wire brings it.
  function settingsDetails(node: FlowNodeInstance): string[] {
    const picked = pickedModel(node);
    return SET_ONCE_PORTS.map((portId) => {
      const wired = deps.graph().edges.some((e) => e.target === node.id && e.targetPort === portId);
      const stored = typeof node.config[portId] === "string" ? (node.config[portId] as string) : "";
      const typed = blankAsDefault(node.type, portId, stored);
      const value = wired
        ? "wired"
        : portId === "model"
          ? (picked && deps.modelFields.name(picked.kind, picked.ref)) || "none"
          : portId === "duration" && /^\d+$/.test(typed)
            ? `${typed} s`
            : typed;
      return `${formLabel(portId)}: ${value}`;
    });
  }

  // The model a card's "+" and frames follow: the one picked on the node, or
  // the default it falls back to. Undefined while the model comes on a wire,
  // which no card can know before the run.
  function pickedModel(node: FlowNodeInstance): { kind: ModelKind; ref: string } | undefined {
    const widget = FLOW_NODE_REGISTRY[node.type]?.inputWidgets?.find((candidate) => candidate.portId === "model");
    const kind = widget ? modelKindOf(widget.type) : undefined;
    if (!kind || deps.graph().edges.some((e) => e.target === node.id && e.targetPort === "model")) return undefined;
    return { kind, ref: typeof node.config.model === "string" ? node.config.model : "" };
  }

  function createTextRow(
    node: FlowNodeInstance,
    spec: SlotView<TextSlots>,
    slot: number,
    container: HTMLDivElement,
  ): HTMLDivElement {
    const portId = spec.portId(slot);
    const port = nodePorts(node).inputs.find((candidate) => candidate.id === portId);
    const widget = FLOW_NODE_REGISTRY[node.type]?.inputWidgets?.find((candidate) => candidate.portId === portId);
    if (!port || !widget) throw new Error(`Missing text widget for ${node.type}.${portId}`);
    const row = createWidgetPortRow(node, port, widget, true);
    if (slot > spec.floor) row.appendChild(createRemoveSlotButton(node, spec, slot, row, container));
    return row;
  }

  // A Generate node shares one add menu across its reference groups
  // and frames. Each group keeps its own numbering and model limit.
  function appendReferenceRows(node: FlowNodeInstance, specs: ReferenceSlots[], container: HTMLDivElement): void {
    const ports = nodePorts(node).inputs;
    const groups = specs.map((spec) => {
      const video = spec.kind === "video";
      const view = { ...spec, noun: video ? "video reference" : "reference" };
      const build = (slot: number) => {
        const port = ports.find((candidate) => candidate.id === spec.portId(slot));
        if (!port) throw new Error(`Missing ${spec.kind} port for ${node.type}`);
        const row = createPortRow(node, port, "target");
        row.classList.add("flow-reference-row");
        if (slot > spec.floor) row.appendChild(createRemoveSlotButton(node, view, slot, row, container));
        return row;
      };
      const limit = () => {
        const picked = pickedModel(node);
        if (!picked) return undefined;
        return video
          ? deps.modelFields.videoReferences(picked.kind, picked.ref)
          : deps.modelFields.imageReferences(picked.kind, picked.ref);
      };
      return { view, build, limit, label: video ? "Video reference" : "Image reference" };
    });
    appendSlotRows(node, container, groups, {
      label: "Add frame or reference",
      word: (options) => (options.some((option) => option.frame) ? "Frame or reference" : "Reference"),
      others: () => frameChoices(node),
    });
  }

  function appendInputGroup(node: FlowNodeInstance, group: InputSlots, container: HTMLDivElement): void {
    switch (group.kind) {
      case "variable": {
        const view = { ...group, noun: "variable" };
        appendSlotRows(node, container, [
          { view, build: (index) => createVariablePortRow(node, view, index, container) },
        ]);
        break;
      }
      case "collect": {
        const view = { ...group, noun: "value" };
        appendSlotRows(node, container, [{ view, build: (index) => createCollectRow(node, view, index, container) }]);
        break;
      }
      case "text": {
        const view = { ...group, noun: "text" };
        appendSlotRows(node, container, [{ view, build: (index) => createTextRow(node, view, index, container) }]);
        break;
      }
      case "image":
      case "video": {
        const references =
          FLOW_NODE_REGISTRY[node.type].slotGroups?.filter(
            (spec): spec is ReferenceSlots => spec.kind === "image" || spec.kind === "video",
          ) ?? [];
        if (group === references[0]) appendReferenceRows(node, references, container);
      }
    }
  }

  function takenFrames(node: FlowNodeInstance): readonly FrameKind[] {
    const picked = pickedModel(node);
    return (picked && deps.modelFields.frames(picked.kind, picked.ref)) ?? FRAME_KINDS;
  }

  function removedFrames(node: FlowNodeInstance): FrameKind[] {
    const raw = node.config.removedFrames;
    return Array.isArray(raw) ? raw.filter((kind): kind is FrameKind => FRAME_KINDS.includes(kind)) : [];
  }

  // The frames a Generate Video's card shows: each the model takes and the
  // node hasn't removed, and any with a wire, whatever the rest says.
  function shownFrames(node: FlowNodeInstance): FrameKind[] {
    const ports = FLOW_NODE_REGISTRY[node.type]?.framePorts;
    if (!ports) return [];
    const taken = takenFrames(node);
    const removed = removedFrames(node);
    const edges = deps.graph().edges;
    return FRAME_KINDS.filter(
      (kind) =>
        edges.some((e) => e.target === node.id && e.targetPort === ports[kind]) ||
        (taken.includes(kind) && !removed.includes(kind)),
    );
  }

  // What the "+" can bring back: a frame the model takes that isn't showing.
  function frameChoices(node: FlowNodeInstance): AddChoice[] {
    const ports = FLOW_NODE_REGISTRY[node.type]?.framePorts;
    if (!ports) return [];
    const shown = shownFrames(node);
    return takenFrames(node)
      .filter((kind) => !shown.includes(kind))
      .map((kind) => ({
        label: FRAME_LABELS[kind],
        port: ports[kind],
        frame: true,
        add: () => {
          const removed = removedFrames(node).filter((other) => other !== kind);
          if (removed.length) node.config.removedFrames = removed;
          else delete node.config.removedFrames;
          frameSyncers.get(node.id)?.();
          persistGraph();
        },
      }));
  }

  // A Generate Video's frame pin: a plain optional image pin with its Remove,
  // which takes its wire with it and leaves the frame out until the "+"
  // brings it back. Hidden, not dropped, so a model change can show it again.
  function createFrameRow(node: FlowNodeInstance, kind: FrameKind, port: FlowPort): HTMLDivElement {
    const row = createPortRow(node, port, "target");
    row.classList.add("flow-reference-row");
    const remove = createTrashButton(`Remove ${FRAME_LABELS[kind].toLowerCase()}`);
    remove.addEventListener("click", () => {
      const graph = deps.graph();
      const cut = graph.edges.filter((e) => e.target === node.id && e.targetPort === port.id);
      graph.edges = graph.edges.filter((e) => !cut.includes(e));
      node.config.removedFrames = [...new Set([...removedFrames(node), kind])];
      frameSyncers.get(node.id)?.();
      for (const edge of cut) updateOutputHandleVisibility(edge.source, edge.sourcePort);
      persistGraph();
    });
    row.appendChild(remove);
    row.hidden = !shownFrames(node).includes(kind);
    const rows = frameRows.get(node.id) ?? new Map<FrameKind, HTMLDivElement>();
    rows.set(kind, row);
    frameRows.set(node.id, rows);
    frameSyncers.set(node.id, () => {
      const shown = shownFrames(node);
      let moved = false;
      for (const [each, eachRow] of frameRows.get(node.id) ?? []) {
        const hidden = !shown.includes(each);
        if (eachRow.hidden !== hidden) {
          eachRow.hidden = hidden;
          moved = true;
        }
      }
      if (moved) deps.onLayoutChange(node.id);
      slotAddRefreshers.get(node.id)?.();
    });
    return row;
  }

  // Get Field's per-slot row: that slot's field control with its output pin
  // beside it. No Expose: the control is the pin's only label.
  function createFieldPortRow(
    node: FlowNodeInstance,
    spec: SlotView<FieldSlots>,
    index: number,
    picker: FieldPicker,
    outputsEl: HTMLDivElement,
  ): HTMLDivElement {
    const portId = spec.portId(index);
    const key = `${node.id}:${portId}`;
    const row = document.createElement("div");
    row.className = "flow-port-row output has-widget";
    const handle = createHandleEl(node.id, portId, "source", "text");
    handle.classList.add("unconnected");
    outputHandleEls.set(key, handle);
    if (index > spec.floor) {
      row.appendChild(createRemoveSlotButton(node, spec, index, row, outputsEl, () => picker.forget(index)));
    }
    const control = picker.control(index);
    describePin(
      nodePorts(node).outputs.find((port) => port.id === portId),
      control,
    );
    row.append(control, handle);
    return row;
  }

  // A Prompt's images: thumbnails in the input column, which a Prompt
  // otherwise leaves empty, so they sit beside its output rows.
  function createCardPromptImages(node: FlowNodeInstance): PromptImages {
    disposePrompt(node.id);
    const images = createPromptImages(node, {
      flowPath: deps.flowPath,
      persistGraph,
      saveGraphNow: deps.saveGraphNow,
      ensureCapability: deps.ensureCapability,
      read: deps.read,
      openChipMenu: deps.menus.openChipMenu,
      previewResult: deps.previewResult,
      changed: () => deps.onLayoutChange(node.id),
      refuse: (message) => showError(node.id, message),
      fileMissing: (message) => {
        showError(node.id, message);
        deps.fileMissing(node.id, message);
      },
    });
    promptImageViews.set(node.id, images);
    return images;
  }

  // Prompt's and Note's whole config: one flex:1 CodeMirror editor on the
  // "text" key, growing with a resized card. CodeMirror rather than a
  // <textarea> so the mention chips are real editable text — a colored
  // overlay on an invisible textarea drifts out of sync once a chip's
  // padding makes it wider than the characters beneath.
  function createEditableTextbox(node: FlowNodeInstance, extra: Extension = []): HTMLDivElement {
    const wrap = document.createElement("div");
    wrap.className = "flow-node-textbox";
    wrap.dataset.configKey = "text";

    const initialText = typeof node.config.text === "string" ? node.config.text : "";
    const spelling = new Compartment();
    const view = new EditorView({
      parent: wrap,
      state: EditorState.create({
        doc: initialText,
        extensions: [
          minimalSetup,
          EditorView.lineWrapping,
          placeholder("Text"),
          mentionHighlighter,
          selectedTextMark,
          spelling.of([]),
          extra,
          node.type === "prompt" || node.type === "text"
            ? promptSuggestions(
                () => promptChoices(deps.graph(), node.id, new Date()),
                () => promptPins(deps.graph(), node.id),
              )
            : [],
          // Not view.dom.classList.add after construction — CM6 recomputes
          // .cm-editor's class attribute wholesale on its own update cycle
          // (the one that toggles cm-focused), wiping an imperatively added
          // class on the field's first click. editorAttributes merges with
          // CM6's managed classes instead, as web/formats/screenplay/language.ts does.
          EditorView.editorAttributes.of({ class: "form-input flow-node-textbox-area nodrag" }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            node.config.text = update.state.doc.toString();
            persistGraph();
            showConfigPinValues(node);
          }),
        ],
      }),
    });
    const unsubscribe = spellcheck.subscribe((on) =>
      view.dispatch({ effects: spelling.reconfigure(on ? checkSpelling : []) }),
    );
    textEditors.get(node.id)?.dispose();
    textEditors.set(
      node.id,
      toDisposable(() => {
        unsubscribe();
        view.destroy();
      }),
    );

    return wrap;
  }

  // Choice's pick over its options, and the options, a line each. Editing
  // the list drops a pick it no longer holds, so the dropdown and a run never
  // disagree about what is chosen. The pick shares the output pin's label,
  // as Chart's drawing does: exposing either tints the one label.
  function createChoiceContent(node: FlowNodeInstance, textLabelEl: HTMLElement): HTMLDivElement {
    const { wrap: pickField } = createConfigRow("Pick");
    const select = createSelectControl("", [], (value) => {
      node.config.text = value;
      persistGraph();
      showConfigPinValues(node);
    });
    pickField.append(select);

    const { wrap: optionsField } = createConfigRow("Options, one per line");
    optionsField.dataset.configKey = "options";
    const textarea = document.createElement("textarea");
    textarea.className = "form-input nodrag";
    textarea.rows = 4;
    textarea.value = typeof node.config.options === "string" ? node.config.options : "";
    optionsField.append(textarea);

    const picked = () => (typeof node.config.text === "string" ? node.config.text : "");
    function renderPick(): void {
      const options = choiceOptions(node.config);
      select.replaceChildren();
      appendSelectOptions(
        select,
        options.map((option) => ({ value: option, label: option })),
      );
      select.value = options.includes(picked()) ? picked() : (options[0] ?? "");
      select.disabled = options.length === 0;
    }

    textarea.addEventListener("input", () => {
      node.config.options = textarea.value;
      if (picked() && !choiceOptions(node.config).includes(picked())) delete node.config.text;
      renderPick();
      persistGraph();
      showConfigPinValues(node);
    });
    attachPlaceholderSuggestions(textarea, () => dateChoices(new Date()));

    renderPick();
    bindExposeToggle(node, "text", "text", textLabelEl, pickField);
    return createNodeConfig(pickField, optionsField);
  }

  // An Applet node: its frame, then its file below it, so the Applet sits
  // right under the pins it drives. Exposing the node puts the Applet itself
  // in App mode; the field it holds a value in by itself is its state, so that
  // is the id Expose marks.
  function createAppletContent(node: FlowNodeInstance): HTMLDivElement {
    const wrap = document.createElement("div");
    wrap.className = "flow-applet-content";
    const picker = pickers.createAppletPicker(node, () => deps.remount(node.id));
    bindExposeToggle(node, "state", "object", picker.target, picker.el);
    const frame = createAppletFrame(node, {
      loadFile: deps.loadApplet,
      injectRuntime: deps.injectAppletRuntime,
      wholeInputs: deps.wholeInputs,
      persist: persistGraph,
      onLoaded: (file) => syncAppletNode(node, file),
    });
    appletFrames.get(node.id)?.dispose();
    appletFrames.set(node.id, frame);
    wrap.append(frame.el, picker.el);
    return wrap;
  }

  // Records what the file is now: its hash (which the save rule compares),
  // its ports, and its name for an untitled node. New ports or a new title
  // rebuild the card; the second load finds nothing to change.
  function syncAppletNode(node: FlowNodeInstance, file: AppletFileResponse): void {
    titleDescribers.get(node.id)?.(file.manifest.meta?.description?.trim() || undefined);
    const ports = file.manifest.ports ?? { inputs: [], outputs: [] };
    const portsChanged = JSON.stringify(ports) !== JSON.stringify(node.config.ports);
    const title = !node.label ? file.manifest.meta?.name?.trim() : undefined;
    if (node.config.appletHash === file.contentHash && !portsChanged && !title) return;
    node.config.appletHash = file.contentHash;
    node.config.ports = ports;
    if (title) node.label = title;
    persistGraph();
    if (portsChanged || title) deps.remount(node.id);
  }

  // The drawing exposes the node's `rows` output, so it shares that pin's
  // label: exposing from either place tints the one label, and App mode and
  // a caller outside the app both read the same exposed output.
  function createChartDrawing(node: FlowNodeInstance, rowsLabelEl: HTMLElement): HTMLDivElement {
    const view = createChartView("flow-chart", () => chartSpecFrom(node.config), "Run the flow to draw the chart", {
      names: () => pickers.columnNames(node.id, "rows"),
    });
    chartViews.get(node.id)?.dispose();
    chartViews.set(node.id, view);
    bindExposeToggle(node, "rows", "object", rowsLabelEl, view.el);
    return view.el;
  }

  // showText's display — a read-only flex:1 textarea (so a resized card
  // gives more room to actually read a long reply, not just more empty
  // padding) plus a Copy button reading straight off the textarea's own
  // value at click time. Populated on Run (run()'s result loop writes into
  // textboxEls, not this function) — starts empty, nothing to copy yet.
  function createReadOnlyTextbox(node: FlowNodeInstance): HTMLDivElement {
    const wrap = document.createElement("div");
    wrap.className = "flow-node-textbox";

    const header = createCopyHeader(() => textarea.value);
    const textarea = document.createElement("textarea");
    textarea.className = "form-input flow-node-textbox-area nodrag";
    textarea.readOnly = true;
    textboxEls.set(node.id, textarea);

    wrap.append(header, textarea);
    return wrap;
  }

  // What the model couldn't have through the node's `context` pin, shown
  // while the pin is wired.
  function createContextReport(node: FlowNodeInstance): HTMLParagraphElement {
    const report = document.createElement("p");
    report.className = "flow-node-report nodrag";
    report.hidden = true;
    contextReports.set(node.id, report);
    sourceRefreshers.set(node.id, () => {
      if (!contextWired(node)) report.hidden = true;
      deps.onLayoutChange(node.id);
    });
    return report;
  }

  // A corner grip that sets the card's width and its height's floor (see
  // FlowNodeInstance.size in types.ts). Plain mouse events, not XYDrag: this
  // drags the card's dimensions, not its position. Carries `nodrag` so XYDrag
  // doesn't take the mousedown as a node move.
  //
  // Release saves the height the card shows, not the pointer's: dragged past
  // its content the card stops there, and a lower saved floor would let it
  // shrink on its own once the content does.
  function createResizeHandle(flowNode: FlowNodeInstance, el: HTMLDivElement): HTMLDivElement {
    const handle = document.createElement("div");
    handle.className = "corner-grip flow-node-resize-handle nodrag";
    handle.addEventListener("mousedown", (event: MouseEvent) => {
      event.stopPropagation();
      const startX = event.clientX;
      const startY = event.clientY;
      const zoom = deps.zoom();
      const startRect = el.getBoundingClientRect();
      let width = startRect.width / zoom;

      function onMove(moveEvent: MouseEvent): void {
        width = Math.max(MIN_NODE_WIDTH, startRect.width / zoom + (moveEvent.clientX - startX) / zoom);
        el.style.width = `${width}px`;
        setCardHeight(el, Math.max(0, startRect.height / zoom + (moveEvent.clientY - startY) / zoom));
        deps.onLayoutChange(flowNode.id);
      }

      function onUp(): void {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        flowNode.size = { width, height: el.offsetHeight };
        persistGraph();
      }

      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
    return handle;
  }

  // A node of a type this version doesn't have: a stand-in under its id, its
  // wires each ending on a pin of their own, so the node and its wires can be
  // seen, moved, disconnected and removed. Nothing else of it is drawn, and
  // nothing of it changes: a save writes it back as it was read.
  function buildStandIn(flowNode: FlowNodeInstance): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "flow-node flow-node-stand-in nopan";
    el.classList.toggle("disabled", flowNode.mode === "disabled");
    el.dataset.nodeId = flowNode.id;
    el.style.width = `${NODE_WIDTH}px`;
    const titleEl = document.createElement("div");
    titleEl.className = "flow-node-title";
    titleEl.dataset.tooltip = `A ${flowNode.type} node`;
    const dotEl = document.createElement("span");
    dotEl.className = "flow-node-dot";
    const nameEl = document.createElement("span");
    nameEl.className = "ellipsis flow-node-name";
    nameEl.textContent = flowNode.id;
    const disabledTag = document.createElement("span");
    disabledTag.className = "flow-node-disabled-tag";
    disabledTag.textContent = "Disabled";
    titleEl.append(dotEl, nameEl, disabledTag);
    titleEl.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const none = () => {};
      deps.menus.openNodeMenu(event.clientX, event.clientY, flowNode.id, none, none, none);
    });
    const bodyEl = document.createElement("div");
    bodyEl.className = "flow-node-body";
    const inputsEl = document.createElement("div");
    inputsEl.className = "flow-node-inputs";
    inputsEl.append(...createMissingPinRows(flowNode, "target", false));
    const outputsEl = document.createElement("div");
    outputsEl.className = "flow-node-outputs";
    outputsEl.append(...createMissingPinRows(flowNode, "source", false));
    bodyEl.append(inputsEl, outputsEl);
    const contentEl = document.createElement("div");
    contentEl.className = "flow-node-content";
    const resultEl = document.createElement("div");
    resultEl.className = "flow-node-result";
    resultEl.hidden = true;
    contentEl.appendChild(resultEl);
    resultEls.set(flowNode.id, resultEl);
    paintFoot(flowNode.id);
    el.append(titleEl, bodyEl, contentEl);
    return el;
  }

  // Builds the DOM card from the built-in registry's port/config metadata.
  function build(flowNode: FlowNodeInstance): HTMLDivElement {
    // A rebuilt card checks its files again, and a run's failure was the old card's.
    footFailures.delete(flowNode.id);
    const definition = FLOW_NODE_REGISTRY[flowNode.type];
    if (!definition) return buildStandIn(flowNode);

    const el = document.createElement("div");
    el.className = "flow-node nopan";
    el.classList.toggle("disabled", flowNode.mode === "disabled");
    el.dataset.nodeId = flowNode.id;
    el.dataset.nodeType = flowNode.type;
    if (flowNode.size) {
      el.style.width = `${flowNode.size.width}px`;
      setCardHeight(el, flowNode.size.height);
    } else {
      el.style.width = `${defaultWidth(flowNode)}px`;
    }

    const titleEl = document.createElement("div");
    titleEl.className = "flow-node-title";
    const collapseEl = document.createElement("span");
    collapseEl.className = "flow-node-collapse nodrag";
    const dotEl = document.createElement("span");
    dotEl.className = "flow-node-dot";
    collapseEl.appendChild(dotEl);
    collapseEl.addEventListener("click", (event) => {
      event.stopPropagation();
      flowNode.collapsed = !flowNode.collapsed;
      applyCollapsedState(flowNode, el, collapseEl);
      syncJoinedPins(flowNode.id, false);
      deps.onLayoutChange(flowNode.id);
      persistGraph();
    });
    const nameEl = document.createElement("span");
    nameEl.className = "ellipsis flow-node-name";
    nameEl.textContent = flowNode.label || definition.label;
    // Shown only on a disabled card (left-out.css), so Disable and Enable need
    // no rebuild.
    const disabledTag = document.createElement("span");
    disabledTag.className = "flow-node-disabled-tag";
    disabledTag.textContent = "Disabled";
    // How many pins the card hides, which a click shows again.
    const unusedCountEl = document.createElement("button");
    unusedCountEl.type = "button";
    unusedCountEl.className = "flow-node-unused-count nodrag";
    unusedCountEl.hidden = true;
    unusedCountEl.addEventListener("click", () => deps.menus.toggleUnusedPins(flowNode.id));
    titleEl.append(collapseEl, nameEl, disabledTag, unusedCountEl);
    titleEls.set(flowNode.id, { title: titleEl, node: flowNode });
    applyNodeColor(el, nodeColor(flowNode));

    // The title's tooltip says what the node gives: its type's description,
    // or its Applet's once the file is read. A renamed title no longer names
    // the type, so the tooltip leads with it.
    let appletDescription: string | undefined;
    const describeTitle = () => {
      const description = appletDescription ?? definition.description;
      const renamed = !!flowNode.label && flowNode.label !== definition.label;
      titleEl.dataset.tooltip = renamed ? `${definition.label}\n${description}` : description;
    };
    describeTitle();
    titleDescribers.set(flowNode.id, (description) => {
      appletDescription = description;
      describeTitle();
    });

    // A collapsed card is as wide as its name, and a problem on another card
    // may name this node: both are read again with the wires.
    function commitRename(rawValue: string): void {
      const trimmed = rawValue.trim();
      flowNode.label = trimmed && trimmed !== definition.label ? trimmed : undefined;
      nameEl.textContent = flowNode.label || definition.label;
      describeTitle();
      persistGraph();
      outputRenamed(flowNode.id);
      deps.onLayoutChange(flowNode.id);
    }

    function startRename(): void {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "form-input flow-node-name-input nodrag";
      input.value = flowNode.label || definition.label;
      nameEl.replaceWith(input);
      input.focus();
      input.select();

      let settled = false;
      const finish = (commit: boolean): void => {
        if (settled) return;
        settled = true;
        if (commit) commitRename(input.value);
        input.replaceWith(nameEl);
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
    }

    function startColor(): void {
      openColorPicker({
        anchor: titleEl,
        value: flowNode.color ?? "",
        fallback: defaultNodeColor(flowNode.type),
        onPick: (hex) => {
          flowNode.color = hex || undefined;
          applyNodeColor(el, nodeColor(flowNode));
          buttonEditors.get(flowNode.id)?.();
          persistGraph();
        },
      });
    }

    // The description is a caption under the card (nodes.css). Its editor takes
    // the caption's place until the edit ends.
    const descriptionEl = document.createElement("div");
    descriptionEl.className = "flow-node-description";
    const refreshDescription = () => {
      descriptionEl.textContent = flowNode.description ?? "";
      descriptionEl.hidden = !flowNode.description;
    };
    refreshDescription();

    function startDescription(): void {
      const field = createWrappingField({
        value: flowNode.description ?? "",
        label: "Description",
        placeholder: "Say what this node is for",
        saves: "end",
        save: (text) => {
          flowNode.description = text || undefined;
          persistGraph();
        },
      });
      field.classList.add("flow-node-description-field", "nodrag");
      const input = field.querySelector("textarea") as HTMLTextAreaElement;
      // Added after the field's own blur listener, which saves the edit.
      input.addEventListener("blur", () => {
        field.remove();
        refreshDescription();
      });
      descriptionEl.hidden = true;
      el.append(field);
      input.focus();
      input.select();
    }

    // The node menu opens from the title only, not the whole card:
    // right-clicking a pin already means Disconnect, and the rest of the
    // card is reserved.
    titleEl.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation(); // the pane's own contextmenu handler already no-ops inside a .flow-node; this just skips the redundant work
      deps.menus.openNodeMenu(event.clientX, event.clientY, flowNode.id, startRename, startColor, startDescription);
    });

    // Port rows stay outside the scrollable region below: each handle
    // deliberately bleeds a few px past its row's edge (`.handle.target`/
    // `.handle.source`, web/styles/flow/ports.css) so the connector dot sits
    // half on the card's border, and an `overflow` container would clip it.
    // Only config/result content, which never bleeds, scrolls.
    //
    // Setting only `overflow-y` doesn't escape this: it forces `overflow-x`
    // to `auto`, which also grows a spurious horizontal scrollbar.
    const bodyEl = document.createElement("div");
    bodyEl.className = "flow-node-body";
    const inputsEl = document.createElement("div");
    inputsEl.className = "flow-node-inputs";
    const promptImages = flowNode.type === "prompt" ? createCardPromptImages(flowNode) : undefined;
    const ports = nodePorts(flowNode);
    const columns =
      flowNode.type === MAKE_OBJECT_NODE_TYPE
        ? columnPinsConfig(flowNode.config).columns
        : (writerColumns(flowNode) ?? []);
    slotAddRefreshers.delete(flowNode.id);
    fieldSyncers.delete(flowNode.id);
    const inputGroups = new Map<string, InputSlots>();
    const outputGroups = new Map<string, FieldSlots | CollectSlots>();
    for (const group of definition.slotGroups ?? []) {
      for (const slot of slotNumbers(group)) {
        if (group.kind === "field") outputGroups.set(group.portId(slot), group);
        else inputGroups.set(group.portId(slot), group);
        if (group.kind === "collect") outputGroups.set(group.outputId(slot), group);
      }
    }
    let pathPin: PlacedPin | undefined;
    const queryPins = new Map<string, PlacedPin>();
    let promptTextPin: PlacedPin | undefined;
    let fileNameRow: HTMLDivElement | undefined;
    const setOnceRows: HTMLDivElement[] = [];
    for (const port of ports.inputs) {
      const column = columns.find((candidate) => candidate.id === port.id);
      if (column) {
        inputsEl.appendChild(createColumnPortRow(flowNode, column, port));
        continue;
      }
      if (definition.affix?.portId === port.id) {
        inputsEl.appendChild(createAffixPortRow(flowNode, port, definition.affix.whileWired === true));
        continue;
      }
      if (flowNode.type === "selectItem" && port.id === "compare_to") {
        inputsEl.appendChild(createComparePortRow(flowNode, port));
        continue;
      }
      const frame = FRAME_KINDS.find((kind) => definition.framePorts?.[kind] === port.id);
      if (frame) {
        inputsEl.appendChild(createFrameRow(flowNode, frame, port));
        continue;
      }
      const group = inputGroups.get(port.id);
      if (group) {
        if (port.id === group.portId(1)) appendInputGroup(flowNode, group, inputsEl);
        continue;
      }
      const widget = definition.inputWidgets?.find((w) => w.portId === port.id);
      const row = widget ? createWidgetPortRow(flowNode, port, widget) : createPortRow(flowNode, port, "target");
      // A layer's pin is labeled with its name, cut to fit; the whole name
      // and its id, what a wire names, show over the label, since the
      // column's width can cut a name the length limit kept.
      const pinLabel = row.querySelector<HTMLElement>(".flow-port-label");
      if (flowNode.type === LOAD_CANVAS_NODE_TYPE && pinLabel) {
        pinLabel.textContent = canvasPinLabel(port.label);
        pinLabel.dataset.tooltip = `"${port.label}" (${port.id})`;
      }
      if (port.id === definition.pathInput?.portId) pathPin = { port, row };
      if (flowNode.type === LOAD_CLASS_NODE_TYPE || flowNode.type === RESOLVE_REFERENCES_NODE_TYPE) {
        queryPins.set(port.id, { port, row });
      }
      if (flowNode.type === "prompt" && port.id === "text") promptTextPin = { port, row };
      if (port.id === "prefix" || (flowNode.type === SAVE_IMAGE_NODE_TYPE && port.id === "name")) fileNameRow = row;
      if (SET_ONCE_PORTS.includes(port.id)) setOnceRows.push(row);
      inputsEl.appendChild(row);
    }
    if (promptImages) inputsEl.appendChild(promptImages.strip);
    inputsEl.append(...createMissingPinRows(flowNode, "target"));
    const outputsEl = document.createElement("div");
    outputsEl.className = "flow-node-outputs";
    // loadRow/loadRandomRow's "selected" port label, handed to their
    // pickers below so a refresh can replace the registry's generic
    // "Selected" with the loaded table's real first-column name.
    let selectedPortLabelEl: HTMLElement | undefined;
    let rowsPortLabelEl: HTMLElement | undefined;
    let textPortLabelEl: HTMLElement | undefined;
    let pathOutput: PlacedPin | undefined;
    let pickOutput: PlacedPin | undefined;
    let textOutput: PlacedPin | undefined;
    for (const port of ports.outputs) {
      const group = outputGroups.get(port.id);
      if (group) {
        if (group.kind === "field" && port.id === group.portId(1)) {
          const view = { ...group, noun: "field" };
          const picker = pickers.createGetFieldPicker(flowNode, group);
          sourceRefreshers.set(flowNode.id, picker.refresh);
          appendSlotRows(flowNode, outputsEl, [
            { view, build: (index) => createFieldPortRow(flowNode, view, index, picker, outputsEl) },
          ]);
        }
        continue;
      }
      const row = createPortRow(flowNode, port, "source");
      if (port.id === "selected") selectedPortLabelEl = row.querySelector(".flow-port-label") as HTMLElement;
      if (port.id === "rows") rowsPortLabelEl = row.querySelector(".flow-port-label") as HTMLElement;
      if (port.id === "text") textPortLabelEl = row.querySelector(".flow-port-label") as HTMLElement;
      if (Object.hasOwn(BOX_OUTPUTS, flowNode.type) && port.id === BOX_OUTPUTS[flowNode.type])
        pathOutput = { port, row };
      if (flowNode.type === "loadRow" && port.id === "row") pickOutput = { port, row };
      if ((flowNode.type === "prompt" || flowNode.type === "text") && port.id === "text") textOutput = { port, row };
      const besideField = definition.configFields.find((field) => field.beside?.port === port.id);
      if (besideField) placeFieldBeside(flowNode, besideField, row);
      outputsEl.appendChild(row);
    }
    outputsEl.append(...createMissingPinRows(flowNode, "source"));
    bodyEl.append(inputsEl, outputsEl);
    showConfigPinValues(flowNode);

    const contentEl = document.createElement("div");
    contentEl.className = "flow-node-content";
    const boxFields = definition.configFields.filter((field) => !field.beside);

    // The name of the file a node makes sits just above the folder it goes in,
    // below whatever else the card shows.
    const placeFileName = (row: HTMLElement): void => {
      const trailing = document.createElement("div");
      trailing.className = "flow-node-body";
      const column = document.createElement("div");
      column.className = "flow-node-inputs";
      column.appendChild(row);
      trailing.appendChild(column);
      contentEl.appendChild(trailing);
    };

    // The file a node names, which its path pin moves beside, and a loader's
    // `path` output.
    let pathPicker: PathPicker | undefined;
    if (flowNode.type === "loadImage") {
      pathPicker = pickers.createDropzone(flowNode);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === LOAD_CANVAS_NODE_TYPE) {
      const picker = pickers.createLoadCanvasPicker(
        flowNode,
        deps.graph,
        () => void syncCanvasLayers(flowNode, picker),
      );
      outputPreviews.set(flowNode.id, picker.show);
      canvasCards.add(flowNode.id);
      void syncCanvasLayers(flowNode, picker);
      pathPicker = picker;
      contentEl.appendChild(picker.el);
    } else if (flowNode.type === "loadVideo" || flowNode.type === "loadAudio") {
      // A remount builds the card again without forgetting the node first.
      clipPickers.get(flowNode.id)?.dispose();
      const clipPicker =
        flowNode.type === "loadVideo" ? pickers.createVideoPicker(flowNode) : pickers.createAudioPicker(flowNode);
      clipPickers.set(flowNode.id, clipPicker);
      pathPicker = clipPicker;
      contentEl.appendChild(clipPicker.el);
    }

    if (definition.category === "AI" && ports.inputs.some((port) => port.type === "prompt")) {
      const section = createPromptSection(flowNode, {
        graph: deps.graph,
        flowPath: deps.flowPath,
        openChipMenu: deps.menus.openChipMenu,
        previewResult: deps.previewResult,
        opened: () => deps.resultBoxAdded(flowNode.id),
        layoutChanged: () => deps.onLayoutChange(flowNode.id),
      });
      promptSections.set(flowNode.id, section);
      contentEl.appendChild(section.el);
    }

    if (flowNode.type === "loadRow" && selectedPortLabelEl) {
      const picker = pickers.createLoadTablePicker(flowNode, selectedPortLabelEl);
      pathPicker = picker;
      contentEl.appendChild(picker.el);
      // The row the dropdown picks, handed on right of it.
      if (pickOutput) placeOutputBeside(pickOutput, picker.pick);
    } else if (flowNode.type === "loadRandomRow" && selectedPortLabelEl) {
      pathPicker = pickers.createLoadRandomRowPicker(flowNode, selectedPortLabelEl);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === "loadNote") {
      pathPicker = pickers.createLoadNotePicker(flowNode);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === "writeNote" || flowNode.type === "addToNote") {
      pathPicker = pickers.createWriteNotePicker(flowNode);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === "writeFolderNote") {
      pathPicker = pickers.createFolderDropPicker(flowNode, WRITE_FOLDER_HINT);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === SAVE_IMAGE_NODE_TYPE) {
      contentEl.appendChild(createSaveBox(flowNode));
      if (fileNameRow) placeFileName(fileNameRow);
      pathPicker = pickers.createFolderDropPicker(flowNode, SAVE_FOLDER_HINT);
      const fields = boxFields.map((field) => createConfigField(flowNode, field));
      contentEl.append(pathPicker.el, createNodeConfig(...fields));
    } else if (flowNode.type === MATCH_DOCUMENTS_NODE_TYPE) {
      pathPicker = pickers.createFolderDropPicker(flowNode, "Drag the folder to match in here");
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === RESOLVE_REFERENCES_NODE_TYPE) {
      const picker = pickers.createReferencePicker(flowNode);
      const card = createReferenceCard(flowNode, picker, {
        ...queryControlDeps(flowNode, queryPins),
        pins: queryPins,
        previewResult: deps.previewResult,
        ensureCapability: deps.ensureCapability,
        fields: deps.referenceFields,
      });
      if (deps.fileLocked()) lockFieldControls(card.el);
      outputPreviews.set(flowNode.id, card.show);
      contentEl.appendChild(card.el);
    } else if (flowNode.type === WRITE_TABLE_NODE_TYPE) {
      pathPicker = pickers.createFolderDropPicker(flowNode, WRITE_FOLDER_HINT);
      contentEl.append(pathPicker.el, createWriteTableContent(flowNode));
    } else if (flowNode.type === "openToSide") {
      pathPicker = pickers.createOpenToSidePicker(flowNode);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === "generateImage" || flowNode.type === "generateVideo") {
      if (definition.configKeys.includes("modelSettings")) {
        const settings = createModelSettings(flowNode, {
          contextMenu: deps.contextMenu,
          rows: setOnceRows,
          offered: () => {
            const picked = pickedModel(flowNode);
            return picked && deps.modelFields.settings(picked.kind, picked.ref);
          },
          summary: () => settingsSummary(flowNode),
          details: () => settingsDetails(flowNode),
          inputs: () => wiredInputs(flowNode),
          joined: () => joinsOf(flowNode, "target", SET_ONCE_PORTS),
          persist: persistGraph,
          // Drawn again, folded or not, so its rows are marked again first.
          layoutChanged: () => {
            unusedSyncers.get(flowNode.id)?.(false);
            deps.onLayoutChange(flowNode.id);
          },
        });
        modelSettingsViews.set(flowNode.id, settings);
        contentEl.appendChild(settings.el);
        if (fileNameRow) placeFileName(fileNameRow);
      }
      const view = pickers.createGenerationPicker(flowNode);
      generationViews.set(flowNode.id, view);
      pathPicker = view;
      contentEl.appendChild(view.el);
    } else if (flowNode.type === "choice" && textPortLabelEl) {
      contentEl.appendChild(createChoiceContent(flowNode, textPortLabelEl));
    } else if (folderPickKey(flowNode.type) !== undefined) {
      pathPicker = pickers.createFolderPicker(flowNode);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === "loadTableRows") {
      pathPicker = pickers.createLoadTableRowsPicker(flowNode);
      contentEl.appendChild(pathPicker.el);
    } else if (flowNode.type === LOAD_CLASS_NODE_TYPE) {
      const { picker, query } = createLoadClassContent(flowNode, queryPins);
      pathPicker = picker;
      contentEl.append(picker.el, query);
    } else if (flowNode.type === MAKE_OBJECT_NODE_TYPE) {
      contentEl.appendChild(createMakeObjectContent(flowNode));
    } else if (writerColumns(flowNode) !== undefined) {
      pathPicker = createRowWriterContent(flowNode);
      contentEl.appendChild(pathPicker.el);
      if (boxFields.length > 0) {
        contentEl.append(createNodeConfig(...boxFields.map((field) => createConfigField(flowNode, field))));
      }
    } else if (isAdjustmentNode(flowNode.type) || flowNode.type === VOLUME_NODE_TYPE) {
      contentEl.appendChild(createMediaContent(flowNode, titleEl));
    } else if (flowNode.type === APPLET_NODE_TYPE) {
      contentEl.appendChild(createAppletContent(flowNode));
    } else if (flowNode.type === "chart") {
      const picker = pickers.createChartPicker(flowNode);
      sourceRefreshers.set(flowNode.id, picker.refresh);
      contentEl.appendChild(picker.el);
    } else if (flowNode.type === "prompt" || flowNode.type === "comment") {
      const field = contentEl.appendChild(createEditableTextbox(flowNode, promptImages?.editor));
      if (textOutput) placeTextPins(flowNode, field, textOutput, promptTextPin);
    } else if (flowNode.type === "text") {
      const field = contentEl.appendChild(createEditableTextbox(flowNode, textDrop()));
      if (textOutput) placeTextPins(flowNode, field, textOutput);
    } else if (definition.action || boxFields.length > 0 || definition.contextPort) {
      const configEl = createNodeConfig();
      if (definition.action) {
        const editor = createButtonEditor(flowNode, {
          graph: deps.graph,
          locked: deps.locked,
          persistGraph,
        });
        buttonEditors.set(flowNode.id, editor.sync);
        configEl.append(editor.element);
      }
      for (const field of boxFields) configEl.appendChild(createConfigField(flowNode, field));
      if (definition.contextPort) configEl.appendChild(createContextReport(flowNode));
      contentEl.appendChild(configEl);
    }

    if (pathPicker && pathPin) placePathPin(flowNode.id, pathPin, pathPicker);
    if (pathPicker && pathOutput) placeOutputBeside(pathOutput, pathPicker.target);

    if (flowNode.type === "showText" || flowNode.type === "showObject" || flowNode.type === "showResult") {
      contentEl.appendChild(createReadOnlyTextbox(flowNode));
    }
    if (flowNode.type === "chart" && rowsPortLabelEl)
      contentEl.appendChild(createChartDrawing(flowNode, rowsPortLabelEl));
    if (flowNode.type === MATCH_ROWS_NODE_TYPE) {
      const card = createMatchRowsCard(flowNode, () => deps.onLayoutChange(flowNode.id));
      matchCards.get(flowNode.id)?.dispose();
      matchCards.set(flowNode.id, bindMatchOutputs(card, outputsEl));
      contentEl.appendChild(card.el);
    }

    // A Generate, a Button's Run or a Save, above any failure: an error
    // appearing or clearing under it never moves the button from under the
    // pointer.
    if (definition.reuse || definition.action || flowNode.type === SAVE_IMAGE_NODE_TYPE) {
      const row = document.createElement("div");
      row.className = "flow-node-generate";
      const button = createGenerateButton(flowNode.type, () => deps.generate(flowNode.id));
      generateButtons.set(flowNode.id, { button, type: flowNode.type });
      row.appendChild(button);
      contentEl.appendChild(row);
    }
    // Error display only: the show nodes' results live in the
    // read-only textbox above. Text and Comment get no result box at all:
    // neither has inputs to inherit an upstream failure from, and neither
    // executor throws, so there is no error it could ever show.
    if (flowNode.type !== "comment" && flowNode.type !== "text") {
      const resultEl = document.createElement("div");
      resultEl.className = "flow-node-result";
      resultEl.hidden = true;
      contentEl.appendChild(resultEl);
      resultEls.set(flowNode.id, resultEl);
      paintFoot(flowNode.id);
    }

    el.append(titleEl, bodyEl, contentEl, createResizeHandle(flowNode, el), descriptionEl);
    if (deps.fileLocked()) {
      for (const row of el.querySelectorAll<HTMLElement>(
        ".flow-port-row, .flow-add-variable-row, .flow-config-field",
      )) {
        if (flowNode.type === MATCH_ROWS_NODE_TYPE && row.parentElement === outputsEl) continue;
        lockFieldControls(row);
      }
    }
    applyCollapsedState(flowNode, el, collapseEl);
    syncJoinedPins(flowNode.id, false);

    const syncUnused = (measure: boolean): void => {
      const hides = flowNode.unusedPinsHidden === true;
      const toggled = el.classList.contains("unused-pins-hidden") !== hides;
      el.classList.toggle("unused-pins-hidden", hides);
      const { count, changed } = markUnused(flowNode, el);
      const pins = `${count} unused pin${count === 1 ? "" : "s"}`;
      const locked = deps.locked();
      unusedCountEl.hidden = !hides || count === 0;
      unusedCountEl.textContent = String(count);
      unusedCountEl.setAttribute("aria-label", locked ? `${pins} hidden` : `Show ${pins}`);
      unusedCountEl.dataset.tooltip = locked
        ? `${pins} hidden.`
        : `${pins} hidden. Click to show ${count === 1 ? "it" : "them"}.`;
      if (measure && (toggled || (hides && changed))) deps.onLayoutChange(flowNode.id);
    };
    unusedSyncers.set(flowNode.id, syncUnused);
    // A field being edited stays shown (ports.css) until focus leaves it, so
    // the card is measured once focus has settled, with whatever went.
    el.addEventListener("focusout", () => {
      if (!flowNode.unusedPinsHidden) return;
      window.setTimeout(() => {
        syncUnused(false);
        deps.onLayoutChange(flowNode.id);
      });
    });
    syncUnused(false);
    return el;
  }

  return {
    build,
    syncWiring(flowNode) {
      for (const port of nodePorts(flowNode).inputs) updateInputWidgetVisibility(flowNode.id, port.id);
      for (const port of nodePorts(flowNode).outputs) updateOutputHandleVisibility(flowNode.id, port.id);
      updateSourceDependents(flowNode.id);
      outputRenamed(flowNode.id);
    },
    syncButtonIcons() {
      // A wire anywhere downstream can change a Button's automatic icon.
      // Moving a card also redraws the wires but leaves their list alone.
      const { edges } = deps.graph();
      if (buttonEdges === edges) return;
      buttonEdges = edges;
      for (const sync of buttonEditors.values()) sync();
    },
    updateInputWidgetVisibility,
    updateOutputHandleVisibility,
    updateSourceDependents,
    syncUnusedPins(nodeId) {
      unusedSyncers.get(nodeId)?.(true);
    },
    clearRunState(only) {
      const included = (id: string) => !only || only.includes(id);
      for (const id of resultEls.keys()) if (included(id)) showError(id, undefined);
      emptyResults(included);
    },
    // By the graph, not by the box shown: a card drawn again is asked about
    // before its wires are synced.
    refreshes: (nodeId) =>
      textboxEls.has(nodeId) ||
      chartViews.has(nodeId) ||
      matchCards.has(nodeId) ||
      canvasCards.has(nodeId) ||
      mediaCards.has(nodeId) ||
      takesInputs(nodeId) ||
      (promptImageViews.has(nodeId) && wiresAt(nodeId, "prompt", "target").length > 0),
    showsBrought: (nodeId) => saveBoxes.has(nodeId) || (promptSections.get(nodeId)?.showing() ?? false),
    showBrought(nodeId, outputs) {
      if (saveBoxes.has(nodeId)) bringToSave(nodeId, outputs && mediaAt(nodeId, SAVED_PORT, outputs));
      else promptSections.get(nodeId)?.show(outputs);
    },
    handOn,
    followInputs(outputs, nodeIds) {
      for (const id of nodeIds) appletFrames.get(id)?.followInputs(runInputs(deps.graph(), { outputs }, id));
    },
    emptyResults(nodeIds) {
      emptyResults((id) => nodeIds.includes(id));
      for (const id of nodeIds) mediaCards.get(id)?.receive(undefined);
    },
    showNote(nodeId, message) {
      // Said already: in red by a loader whose file is gone, or in amber as a
      // problem of the graph.
      const said = [footFailures.get(nodeId)?.message, footProblems.get(nodeId)];
      if (message !== undefined && said.includes(message)) return;
      if (message !== undefined || footFailures.has(nodeId)) showError(nodeId, message, true);
    },
    showRunResult(outcome, only) {
      const included = (id: string) => !only || only.includes(id);
      // Each read-only textbox shows its node's one output, by port name:
      // showText's `text` verbatim, showObject's `object` pretty-printed.
      // The indentation is the whole reason showObject exists — an object
      // wired into showText arrives as the runtime's single-line
      // JSON.stringify coercion.
      for (const [id, outputs] of outcome.outputs) {
        const textbox = textboxEls.get(id);
        if (!textbox || !included(id)) continue;
        const text = outputs.text;
        const object = outputs.object;
        if (text?.type === "text") textbox.value = text.value;
        else if (object?.type === "object") textbox.value = JSON.stringify(object.value, null, 2);
        else textbox.value = "";
      }
      for (const [id, view] of chartViews) {
        if (!included(id)) continue;
        const rows = outcome.outputs.get(id)?.rows;
        if (rows?.type === "object" && Array.isArray(rows.value)) view.show(rows.value);
      }
      for (const [id, show] of outputPreviews) {
        if (included(id) && (outcome.outputs.has(id) || outcome.errors.has(id))) show(outcome.outputs.get(id));
      }
      for (const [id, card] of matchCards) {
        if (!included(id)) continue;
        if (outcome.errors.has(id) || outcome.skipped?.has(id)) card.show(undefined);
        else if (outcome.outputs.has(id))
          card.show(outcome.outputs.get(id), runInputs(deps.graph(), outcome, id), outcome.clock);
      }
      const adjusted = [...mediaCards].filter(
        ([id]) => included(id) && (outcome.outputs.has(id) || outcome.errors.has(id) || outcome.skipped?.has(id)),
      );
      const moved = adjusted.filter(([id, card]) => {
        const gave = outcome.outputs.get(id)?.[MEDIA_PORT];
        const made = isMediaValue(gave) ? gave : undefined;
        card.receive(made && mediaAt(id, MEDIA_PORT, outcome.outputs), made);
        return card.gives()?.id !== made?.id;
      });
      for (const id of saveBoxes.keys()) {
        if (!included(id)) continue;
        // A run refused before the node it comes from brings nothing new.
        const from = wiresAt(id, SAVED_PORT, "target")[0]?.source ?? "";
        const reached = outcome.outputs.has(from) || outcome.errors.has(from) || outcome.skipped?.has(from);
        if (reached) bringToSave(id, mediaAt(id, SAVED_PORT, outcome.outputs));
        const lines = outcome.outputs.has(id) ? (outcome.reports?.get(id) ?? []) : [];
        if (lines.length > 0) showError(id, lines.join("\n"), true);
      }
      // The settings of these changed since this was asked for. No other passes
      // its picture on: the cards after it are given their own, which in a For
      // Each zone can be another item's.
      for (const [id] of moved) passOn(id);
      for (const [id, view] of generationViews) {
        if (!included(id) || (!outcome.outputs.has(id) && !outcome.errors.has(id))) continue;
        view.show(outcome.outputs.get(id), outcome.reports?.get(id) ?? []);
      }
      for (const [id, report] of contextReports) {
        if (!included(id) || (!outcome.outputs.has(id) && !outcome.errors.has(id))) continue;
        const node = deps.graph().nodes.find((each) => each.id === id);
        const lines = node && contextWired(node) ? (outcome.reports?.get(id) ?? []) : [];
        report.hidden = lines.length === 0;
        report.textContent = lines.join("\n");
        deps.onLayoutChange(id);
      }
      for (const id of receivedPrompts.keys()) {
        if (!included(id) || (!outcome.outputs.has(id) && !outcome.errors.has(id))) continue;
        const { prompt } = runInputs(deps.graph(), outcome, id);
        showReceived(id, prompt && promptOf(prompt));
      }
      for (const [id, section] of promptSections) {
        if (included(id) && (outcome.outputs.has(id) || outcome.errors.has(id))) section.show(outcome.outputs);
      }
      for (const [id, frame] of appletFrames) {
        if (!included(id)) continue;
        const inputs = runInputs(deps.graph(), outcome, id);
        if (Object.keys(inputs).length > 0) frame.deliverInputs(inputs);
      }
      for (const [id, message] of outcome.outputFailures ?? []) if (included(id)) showError(id, message);
      for (const [id, message] of outcome.errors)
        if (included(id)) showError(id, message, false, outcome.needs?.get(id));
      for (const [id, disabled] of outcome.skipped ?? []) {
        if (included(id)) showError(id, skippedText(deps.graph(), disabled), true);
      }
    },
    showProblems,
    showGenerating(nodeId, going) {
      const entry = generateButtons.get(nodeId);
      if (entry) setGenerating(entry.button, entry.type, going);
    },
    addPin: (nodeId, handleId) => addPins.get(`${nodeId}:${handleId}`),
    forget(nodeId) {
      chartViews.get(nodeId)?.dispose();
      chartViews.delete(nodeId);
      matchCards.get(nodeId)?.dispose();
      matchCards.delete(nodeId);
      outputPreviews.delete(nodeId);
      canvasCards.delete(nodeId);
      mediaCards.get(nodeId)?.dispose();
      mediaCards.delete(nodeId);
      saveBoxes.get(nodeId)?.dispose();
      saveBoxes.delete(nodeId);
      appletFrames.get(nodeId)?.dispose();
      appletFrames.delete(nodeId);
      textEditors.get(nodeId)?.dispose();
      textEditors.delete(nodeId);
      generationViews.get(nodeId)?.dispose();
      generationViews.delete(nodeId);
      generateButtons.delete(nodeId);
      buttonEditors.delete(nodeId);
      modelSettingsViews.delete(nodeId);
      resolutionRefreshers.delete(nodeId);
      titleEls.delete(nodeId);
      clipPickers.get(nodeId)?.dispose();
      clipPickers.delete(nodeId);
      disposePrompt(nodeId);
      promptSections.get(nodeId)?.dispose();
      promptSections.delete(nodeId);
      tablePickers.delete(nodeId);
      contextReports.delete(nodeId);
      resultEls.delete(nodeId);
      footFailures.delete(nodeId);
      footProblems.delete(nodeId);
      textboxEls.delete(nodeId);
      sourceDependentEls.delete(nodeId);
      sourceRefreshers.delete(nodeId);
      comparePickers.delete(nodeId);
      chipRelabelers.delete(nodeId);
      slotAddRefreshers.delete(nodeId);
      fieldSyncers.delete(nodeId);
      frameRows.delete(nodeId);
      frameSyncers.delete(nodeId);
      titleDescribers.delete(nodeId);
      unusedSyncers.delete(nodeId);
      for (const map of [
        inputWidgetEls,
        pathPickerEls,
        optionalHandleEls,
        outputHandleEls,
        outputNames,
        missingPinEls,
        addPins,
      ]) {
        for (const key of Array.from(map.keys())) {
          if (key.startsWith(`${nodeId}:`)) map.delete(key);
        }
      }
    },
    clear() {
      buttonEdges = undefined;
      for (const view of chartViews.values()) view.dispose();
      chartViews.clear();
      for (const view of matchCards.values()) view.dispose();
      matchCards.clear();
      outputPreviews.clear();
      canvasCards.clear();
      for (const card of mediaCards.values()) card.dispose();
      mediaCards.clear();
      for (const box of saveBoxes.values()) box.dispose();
      saveBoxes.clear();
      for (const picker of clipPickers.values()) picker.dispose();
      clipPickers.clear();
      for (const frame of appletFrames.values()) frame.dispose();
      appletFrames.clear();
      for (const editor of textEditors.values()) editor.dispose();
      textEditors.clear();
      for (const nodeId of [...promptImageViews.keys()]) disposePrompt(nodeId);
      for (const section of promptSections.values()) section.dispose();
      promptSections.clear();
      for (const map of [
        resultEls,
        textboxEls,
        inputWidgetEls,
        pathPickerEls,
        optionalHandleEls,
        outputHandleEls,
        outputNames,
        missingPinEls,
        addPins,
        sourceDependentEls,
        sourceRefreshers,
        comparePickers,
        chipRelabelers,
        slotAddRefreshers,
        fieldSyncers,
        frameRows,
        frameSyncers,
        titleDescribers,
        contextReports,
        unusedSyncers,
        generateButtons,
        buttonEditors,
        footFailures,
        footProblems,
      ]) {
        map.clear();
      }
    },
  };
}
