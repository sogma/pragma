// The space pickers a node card's config renders: loadImage's dropzone and
// the drop target of every node that loads or writes a space path, each
// with the live dropdown its node needs, plus getField's field dropdown and
// chart's column dropdowns, read from their source's document.
//
// A picker edits its node's config and asks the view, through deps, to
// persist, to read a space document (the same capability-gated read the
// executor makes at Run time), and to wire a field's Expose toggle;
// everything else is its own DOM.

import { ADJUST_KEY, LUT_PATH_KEY, lutPathOf } from "../../src/protocol/adjustmentNodes.ts";
import type { ClipFacts, PickedImagePayload } from "../../src/protocol/api.ts";
import { formatAspectRatio } from "../../src/protocol/aspectRatio.ts";
import { columnIdOf } from "../../src/protocol/columnId.ts";
import { placeholderNames } from "../../src/protocol/datePlaceholders.ts";
import { type PortValue, rootPathOf } from "../../src/protocol/flowExecutors.ts";
import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import { FLOW_NODE_REGISTRY, type FlowNodeInputWidget, nodePorts } from "../../src/protocol/flowNodes.ts";
import { type FieldSlots, slotNumbers, slotPins } from "../../src/protocol/flowSlots.ts";
import { replacedCanvasLayers } from "../../src/protocol/loadCanvasNode.ts";
import { MATCH_ROWS_NODE_TYPE } from "../../src/protocol/matchRowsNode.ts";
import { fileMedia, type Media, ownBytes, sizeAndLength } from "../../src/protocol/mediaValue.ts";
import { isPragmaLut } from "../../src/protocol/presets.ts";
import { resolveDeclaredPath } from "../../src/protocol/relativeReference.ts";
import { referenceSource } from "../../src/protocol/resolveReferencesNode.ts";
import {
  basenameOf,
  dirnameOf,
  formatDeclaredPath,
  formatRootedPath,
  isLibraryRoot,
  parseRootedPath,
  type RootedPath,
} from "../../src/protocol/rootedPath.ts";
import {
  audioMediaTypeForPath,
  CHART_TYPES,
  type ChartType,
  chartSpecFrom,
  type FlowCapabilityDeclaration,
  type FlowGraph,
  type FlowNodeInstance,
  type FlowPortType,
  type FlowReadFileCapability,
  isAppletFile,
  isCanvasFile,
  isClassFile,
  isLutFile,
  isMarkdownFile,
  isPictureFile,
  isTableFile,
  notALut,
  notARasterImage,
  notAudio,
  notAVideo,
  RASTER_IMAGE_MEDIA_TYPES,
  rasterImageMediaTypeForPath,
  videoMediaTypeForPath,
} from "../../src/protocol/types.ts";
import { TABLE_SHAPE_KEYS } from "../../src/protocol/writeTableNode.ts";
import { ApiError, type FlowReadResult, postCopyLut, type SpaceTreeNode } from "../core/apiClient.ts";
import {
  desktopFiles,
  isEntryDrop,
  readDraggedPath,
  readDraggedSpacePath,
  stripExtension,
  tableContentsLabel,
} from "../core/paths.ts";
import { pathNames } from "../core/spaceTree.ts";
import type { PreviewFile } from "../filePreview.ts";
import { countText, el, formatFrameRate } from "../lib/dom.ts";
import type { ChipTarget } from "../lib/fileChip.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import type { ContextMenuService, MenuItem } from "../services/menus.ts";
import type { RunAsk } from "../services/permissions.ts";
import type { LocalPicture } from "../services/stagePreview.ts";
import { moreOptionsMenu } from "../services/videoMenu.ts";
import { canvasOriginal } from "./canvasPreviews.ts";
import { createCardMedia, type MediaResult } from "./cardMedia.ts";
import {
  appendSelectOptions,
  createConfigRow,
  createNodeConfig,
  createSelectControl,
  fillPickSelect,
} from "./controls.ts";
import { flowPickPath, flowStoredPath, flowTreePath, resultTreePath } from "./flowPaths.ts";
import { canvasLayerPlan } from "./flowPermissions.ts";
import { dataUrlOf, imageUrl, readUrl } from "./imageUrl.ts";
import { inlineImageFile } from "./modelImages.ts";
import { createPickedPicture, type PickedFile, storedFile } from "./pickerHud.ts";
import { createResultClip } from "./resultClip.ts";

export interface PickerDeps {
  persistGraph(): void;
  // A checked, immediate save — needed before a read whose grant the
  // server checks against the graph as it is on disk.
  saveGraphNow(): Promise<boolean>;
  // `consented` skips the prompt for a path the user just dragged in or picked
  // from a menu of the space's presets — the act is the consent
  // (docs/protocol.md, Permission model). Never pass it for a path that came
  // from the saved file rather than a live gesture.
  ensureCapability(capability: FlowCapabilityDeclaration, consented?: boolean): Promise<boolean>;
  // Several grants asked for in one prompt, as a run asks for its own.
  ensureCapabilities(capabilities: readonly FlowCapabilityDeclaration[]): Promise<RunAsk>;
  // Reads a space document for the mounted flow; undefined when none is.
  // Rejects with the server's ApiError, a 404 when nothing is at the path.
  read(targetPath: string): Promise<FlowReadResult | undefined>;
  // loadImage's picked bytes plus the File's own name, keyed by node id —
  // ephemeral, shared with the executor.
  pickedImages: Map<string, { mediaType: string; data: string; name: string }>;
  // An image was picked from the computer or cleared, which edits no graph.
  imagePicked(): void;
  // The space tree's direct children of a folder, or undefined for a path
  // that isn't a folder.
  directoryChildren(dirPath: string): SpaceTreeNode[] | undefined;
  // The open Flow's path: every path a node stores is read from its folder,
  // and a dropped one written from it by the scope rule.
  flowPath(): string;
  bindExposeToggle(
    node: FlowNodeInstance,
    id: string,
    portType: FlowPortType,
    labelEl: HTMLElement,
    contextTarget?: HTMLElement,
    actions?: () => MenuItem[],
  ): void;
  // The node and output port wired into one of a node's inputs.
  sourceOf(nodeId: string, portId: string): { node: FlowNodeInstance; portId: string } | undefined;
  // A loader read its document, so the nodes it feeds re-read their field
  // lists — after a first grant, or a drop of a new table.
  sourceLoaded(nodeId: string): void;
  // The name an output shows in place of its port's label, such as the
  // column it reads.
  nameOutput(nodeId: string, portId: string, name: string): void;
  // A loaded chip's right-click, its target carrying what its Clear does.
  openChipMenu(clientX: number, clientY: number, target: ChipTarget): void;
  // The card drawn again from its node's config, as after a Clear.
  remount(nodeId: string): void;
  // A loader's file found gone, with the read's message, which is the run's,
  // or found again (undefined). The card shows it before any run.
  fileMissing(nodeId: string, message: string | undefined): void;
  // A loader's chip or stat line changed height, moving the pins beside and
  // below it: the card is measured again, or a wire ends where its pin was.
  layoutChanged(nodeId: string): void;
  // A file by tree path, a rendered still or a node's unsaved media.
  previewResult(result: string | FlowPicture | MediaResult): void;
  // Where a result clip's More options menu opens, and the context the
  // Flow's tab is seen in, which Save frame there offers its folder for.
  contextMenu: ContextMenuService;
  viewContext(): string;
  // What a loader's output dots show on hover: the facts of the file it read,
  // by output port; a port left out shows nothing.
  showPinValues(node: FlowNodeInstance, values: Record<string, string | undefined>): void;
}

const CHART_LABELS: Record<ChartType, string> = { bar: "Bar", line: "Line", points: "Points" };

// What a folder loader picks from its folder: the key it stores the pick
// under, the noun the pick goes by, its output's type, and the files it takes.
const FOLDER_PICKS: Record<
  string,
  { key: string; noun: string; portType: FlowPortType; takes(path: string): boolean }
> = {
  loadFolderNote: { key: "notePath", noun: "note", portType: "text", takes: isMarkdownFile },
  loadFolderImage: {
    key: "imagePath",
    noun: "image",
    portType: "image",
    takes: (path) => rasterImageMediaTypeForPath(path) !== undefined,
  },
};

/** The key a folder loader of `type` stores its pick under, the one Expose
 * shows; undefined for any other node type. */
export function folderPickKey(type: string): string | undefined {
  return Object.hasOwn(FOLDER_PICKS, type) ? FOLDER_PICKS[type].key : undefined;
}

/** A loader's dropdown of what it picks, and its refresh for when what it
 * picks from changes. */
export interface LoaderSelect extends PathPicker {
  refresh(consented?: boolean): void | Promise<void>;
}

/** The node and output port wired into `nodeId`'s input `portId`, as every
 * surface that builds pickers answers PickerDeps' `sourceOf`. */
export function sourceIn(
  graph: FlowGraph,
  nodeId: string,
  portId: string,
): { node: FlowNodeInstance; portId: string } | undefined {
  const edge = graph.edges.find((e) => e.target === nodeId && e.targetPort === portId);
  const node = edge && graph.nodes.find((n) => n.id === edge.source);
  return edge && node ? { node, portId: edge.sourcePort } : undefined;
}

/** What a wire's value is called where it lands: the name the user gave its
 * pin, else the pin's own when its node has several, else the node's. A lone
 * pin, or one called `text`, names only its type. `shown` is the name its
 * card shows in place of the port's label, if any. */
export function sourceValueName({ node, portId }: { node: FlowNodeInstance; portId: string }, shown?: string): string {
  for (const group of FLOW_NODE_REGISTRY[node.type]?.slotGroups ?? []) {
    if (!("configKey" in group)) continue;
    const slot = slotNumbers(group).find((each) => slotPins(group, each).output === portId);
    if (slot === undefined) continue;
    const name = node.config[group.configKey(slot)];
    return shown || (typeof name === "string" && name.trim()) || nodeLabel(node);
  }
  const { outputs } = nodePorts(node);
  const port = outputs.length > 1 ? outputs.find((each) => each.id === portId) : undefined;
  return port && port.label !== "text" ? shown || port.label : nodeLabel(node);
}

export interface Pickers {
  createDropzone(node: FlowNodeInstance): PathPicker;
  // A Load Canvas's canvas; `chosen` runs once a drag changed it.
  createLoadCanvasPicker(node: FlowNodeInstance, graph: () => FlowGraph, chosen: () => void): LoadCanvasPicker;
  createVideoPicker(node: FlowNodeInstance): ClipPicker;
  createAudioPicker(node: FlowNodeInstance): ClipPicker;
  // A LUT node's file. `found` hears the file once it has been read, and
  // nothing for one just dropped, which is still to be read.
  createLutFilePicker(node: FlowNodeInstance, found: (file: Media | undefined) => void): LutFilePicker;
  createLoadTablePicker(node: FlowNodeInstance, selectedLabelEl: HTMLElement): LoadRowPicker;
  createLoadRandomRowPicker(node: FlowNodeInstance, selectedLabelEl: HTMLElement): PathPicker;
  createLoadNotePicker(node: FlowNodeInstance): PathPicker;
  createWriteNotePicker(node: FlowNodeInstance): PathPicker;
  // A folder by a drag, with `hint` saying what the node does with it.
  createFolderDropPicker(node: FlowNodeInstance, hint: string): PathPicker;
  createOpenToSidePicker(node: FlowNodeInstance): PathPicker;
  createLoadTableRowsPicker(node: FlowNodeInstance): PathPicker;
  createClassPicker(node: FlowNodeInstance, chosen: () => void): ClassPicker;
  createReferencePicker(node: FlowNodeInstance): ClassPicker;
  createMakeObjectPicker(node: FlowNodeInstance, onChosen: () => void): MakeObjectPicker;
  createTableShapePicker(node: FlowNodeInstance, onChosen: () => void): MakeObjectPicker;
  createAddRowPicker(node: FlowNodeInstance, onChosen: () => void): AddRowPicker;
  createUpdateRowPicker(node: FlowNodeInstance, onChosen: () => void): AddRowPicker;
  createFolderPicker(node: FlowNodeInstance): PathPicker;
  // The dropdown alone of the value a Load Row or a folder loader exposes,
  // as App mode shows it, with no chip naming the table or folder.
  createRowSelect(node: FlowNodeInstance): LoaderSelect;
  createFolderSelect(node: FlowNodeInstance): LoaderSelect;
  createGenerationPicker(node: FlowNodeInstance): GenerationView;
  createGetFieldPicker(node: FlowNodeInstance, spec: FieldSlots): FieldPicker;
  createColumnPicker(node: FlowNodeInstance, widget: FlowNodeInputWidget): ColumnPicker;
  createCompareFieldPicker(node: FlowNodeInstance): CompareFieldPicker;
  createChartPicker(node: FlowNodeInstance): ColumnPicker;
  // The names of the columns of the rows wired into a node's input, by key,
  // from the Table they're read from: what a chart titles its axes with.
  columnNames(nodeId: string, portId: string): Promise<ReadonlyMap<string, string>>;
  createAppletPicker(node: FlowNodeInstance, onChosen: () => void): AppletPicker;
}

/** A Generate Image or Generate Video node's results folder and its last
 * result. */
export interface GenerationView extends PathPicker {
  // A run's outputs, or none, and the lines the run reported under them.
  show(outputs: Record<string, PortValue | undefined> | undefined, lines: readonly string[]): void;
  dispose(): void;
}

/** A Load Video's clip or a Load Audio's sound: the file it names, and the
 * player it plays in, which `dispose` lets go of when the card goes. */
export interface ClipPicker extends PathPicker {
  dispose(): void;
}

/** What such a node takes, and where it keeps it. */
interface PlayedFile {
  key: string;
  portType: FlowPortType;
  noun: string;
  hint: string;
  takes(path: string): unknown;
  refused(path: string): string;
}

const CLIP_FILE: PlayedFile = {
  key: "videoPath",
  portType: "video",
  noun: "clip",
  hint: "Drag a clip from your space here",
  takes: videoMediaTypeForPath,
  refused: notAVideo,
};
const SOUND_FILE: PlayedFile = {
  key: "audioPath",
  portType: "audio",
  noun: "audio file",
  hint: "Drag an audio file from your space here",
  takes: audioMediaTypeForPath,
  refused: notAudio,
};

/** What plays the file under its chip. */
interface PlayedView {
  /** What plays it, then what stands beside that. */
  elements: [HTMLElement, ...HTMLElement[]];
  /** The file at a stored path, still to be read, or none. */
  show(path: string): void;
  /** The file once read. Answers what the node's dots show of it. */
  read(result: FlowReadResult, path: string): Record<string, string | undefined> | undefined;
  dispose(): void;
}

/** A LUT node's file: its chip, and the card's own ways to give it one and to
 * take it off. */
export interface LutFilePicker {
  chip: HTMLElement;
  /** Where the file is, or nothing where the node names none. */
  file(): RootedPath | undefined;
  /** Whether nothing was there when it was last read. */
  missing(): boolean;
  /** Reads the file again, as when a permission may have come since. */
  check(): void;
  addDropArea(area: HTMLElement): void;
  /** The file at a rooted path a menu lists, or one Pragma ships by its
   * address, for this page to draw while its row is pointed at. */
  pointed(path: string): Media;
  /** Takes that file, as a drag of it would: one Pragma ships as the space's
   * copy of it. */
  pick(path: string): void;
  clear(): void;
}

/** The file a node names: the wrapper to mount, and the element showing the
 * file, its drop target or a folder loader's pick. A path pin sits left of
 * it, its wire standing in for the target, and a loader's `path` output
 * right of it. */
export interface PathPicker {
  el: HTMLDivElement;
  target: HTMLElement;
}

/** A Load Canvas's canvas, and the line under its chip naming the layers
 * that give no pin, which the card fills once it has read the canvas. */
export interface LoadCanvasPicker extends PathPicker {
  setDetail(text: string): void;
  show(outputs: Record<string, PortValue | undefined> | undefined): void;
}

/** A Load Class's Class, and the line under the card saying what its query
 * keeps, which the card places after its own controls. */
export interface ClassPicker extends PathPicker {
  detail: HTMLElement;
  setDetail(text: string): void;
  setMissing(message: string): void;
}

/** A Load Row's Table, and the dropdown picking its row, which the `row`
 * output sits right of. */
export interface LoadRowPicker extends PathPicker {
  pick: HTMLElement;
}

/** A Make Object's or a Write Table's Table: the drop target, and the stat
 * line beneath it that the card fills once it has read the Table. */
export interface MakeObjectPicker {
  el: HTMLDivElement;
  describe(columns: number, rows: number): void;
  setDetail(text: string): void;
}

/** An Add Row node's Table, which its path pin sits beside, and the stat
 * line beneath it that the card fills once it has read the Table. */
export interface AddRowPicker extends PathPicker {
  describe(columns: number, rows: number): void;
  setDetail(text: string): void;
  // A Table with nothing at its path, as a loader's chip shows one.
  setMissing(message: string): void;
}

/** An Applet node's file: the wrapper to mount, and the drop target itself,
 * the element Expose tints. */
export interface AppletPicker {
  el: HTMLDivElement;
  target: HTMLElement;
}

/** getField's per-slot key controls over one shared field list. */
export interface FieldPicker {
  // Slot N's control, filled from the last-read list at once.
  control(slot: number): HTMLElement;
  forget(slot: number): void;
  // Re-reads the list; the card calls it whenever an edge into the node changes.
  refresh(): void;
}

/** A node's controls over the columns of its incoming rows. */
export interface ColumnPicker {
  el: HTMLElement;
  // Re-reads the columns; the card calls it whenever an edge into the node changes.
  refresh(): void;
}

/** Select Item's menu of the field to compare, hidden while there is nothing
 * to compare or nothing to choose. */
export interface CompareFieldPicker extends ColumnPicker {
  // The list's fields as last read; undefined while they aren't known.
  fields(): readonly SourceKey[] | undefined;
  // Follows an edit to the template, reading nothing again.
  show(): void;
}

/** One key picked from a source's keys: a dropdown when they're known, a text
 * box when they aren't. A stored key the source no longer has stays selected
 * and marked, never repointed, since another key would read a wrong value
 * silently. */
interface KeyControl {
  el: HTMLElement;
  render(value: string, keys: readonly SourceKey[] | undefined): void;
}

// The same routes lead upstream to the Table's column names and downstream
// to the pickers that need them again after a Table or a wire changes.
export const COLUMN_ROUTES: Readonly<Record<string, { input?: string; outputs: string[] }>> = {
  loadRow: { outputs: ["row"] },
  loadRandomRow: { outputs: ["row"] },
  loadTableRows: { outputs: ["rows"] },
  showObject: { input: "object", outputs: ["object"] },
  chart: { input: "rows", outputs: ["rows"] },
  forEach: { input: "list", outputs: ["item"] },
  selectItem: { input: "list", outputs: ["item"] },
  [MATCH_ROWS_NODE_TYPE]: { input: "rows", outputs: ["rows", "top_row"] },
};
// A chain longer than this is a loop, which a graph can't hold, or not worth
// following.
const MAX_PASSES = 16;

/** A key a source's records hold, and the name it shows: a Table's column
 * id, shown as the column's name. */
export interface SourceKey {
  key: string;
  name: string;
}

function columnOption(id: string, name: string) {
  if (!name || name === id) return { value: id, label: id };
  const slug = columnIdOf(name);
  return { value: id, label: slug && slug === columnIdOf(id) ? name : `${name} (${id})` };
}

function bindColumnIdTooltip(select: HTMLSelectElement) {
  function refresh() {
    if (select.value) select.dataset.tooltip = select.value;
    else delete select.dataset.tooltip;
  }
  select.addEventListener("change", refresh);
  return refresh;
}

function createKeyControl(save: (value: string) => void, placeholder: string, emptyLabel: string): KeyControl {
  const el = document.createElement("span");
  el.className = "flow-field-key";
  const select = createSelectControl("", [], save);
  const refreshId = bindColumnIdTooltip(select);
  const input = document.createElement("input");
  input.type = "text";
  input.className = "form-input nodrag";
  input.placeholder = placeholder;
  input.addEventListener("input", () => save(input.value));
  el.append(select, input);
  // What the select was last filled with: rebuilding an open dropdown's
  // options closes it, so an unchanged list is left alone.
  let shownOptions = "";
  return {
    el,
    render(value, keys) {
      select.hidden = keys === undefined;
      input.hidden = keys !== undefined;
      if (keys === undefined) {
        input.value = value;
        return;
      }
      const options = keys.map(({ key, name }) => columnOption(key, name));
      if (value === "") options.unshift({ value: "", label: emptyLabel });
      else if (!keys.some(({ key }) => key === value)) options.unshift({ value, label: `${value} (missing)` });
      const signature = JSON.stringify(options);
      if (signature !== shownOptions) {
        shownOptions = signature;
        select.replaceChildren();
        appendSelectOptions(select, options);
      }
      select.value = value;
      refreshId();
    },
  };
}

/** The one muted stat line a picker shows under its drop zone to say what it
 * actually loaded — a table's rows and columns, a note's word/character count.
 * One element and one class (`.flow-node-detail`, web/styles/flow/widgets.css)
 * so pickers never drift into per-picker type scales.
 *
 * Starts hidden and re-hides on `clear()`: every failure path (no path yet,
 * grant refused, unreadable file, a fresh drop replacing an old preview)
 * goes through it, so a stale number can't outlive what it described. */
function createDetailLine(): { el: HTMLDivElement; set: (text: string) => void; clear: () => void } {
  const el = document.createElement("div");
  el.className = "flow-node-detail";
  el.hidden = true;
  return {
    el,
    set: (text) => {
      el.textContent = text;
      el.hidden = text === "";
    },
    clear: () => {
      el.hidden = true;
    },
  };
}

type DropTargetKind = "markdown" | "table" | "folder" | "applet" | "image" | "file";

interface SpaceDropTarget {
  // The drop target, then the stat line beneath it.
  elements: HTMLElement[];
  // Shows the chip for `path`; an empty path goes back to the empty prompt.
  setPath(path: string): void;
  // Shows the chip for a file picked from outside the space, by its name.
  setUnstored(name: string): void;
  setDetail(text: string): void;
  // Marks the chip red and hands on `message`, the read's own, until a new
  // path or stat line takes both back.
  setMissing(message: string): void;
  // A refusal or error, shown in place of the chip for a few seconds.
  showMessage(message: string): void;
  onDrop(handler: (event: DragEvent) => void): void;
  // Lets `area` take the chip's drops too: a drag over it marks it and has
  // the chip say what a drop does, and a drop runs the chip's handler.
  addDropArea(area: HTMLElement): void;
  // The chip menu's Clear: what the node forgets with its path.
  onClear(handler: () => void): void;
}

function pathPicker(target: SpaceDropTarget, ...fields: HTMLElement[]): PathPicker {
  return { el: createNodeConfig(...fields, ...target.elements), target: target.elements[0] };
}

function classPicker(target: SpaceDropTarget): ClassPicker {
  const [chip, detail] = target.elements;
  return {
    el: createNodeConfig(chip),
    target: chip,
    detail,
    setDetail: target.setDetail,
    setMissing: target.setMissing,
  };
}

const MESSAGE_MS = 4000;

/** The drop target of every node that loads one space path: an empty prompt
 * until a path is set, then a solid chip showing that path, so a loaded node
 * doesn't read as empty. Dropping onto the chip replaces it, and the chip
 * itself says so while a drag is over it.
 *
 * The path, never the document's own title or name: two documents can share
 * one, and the path is what the node stores and Run reads. It is drawn as
 * every path in running text is, the whole of it in the chip's tooltip.
 *
 * A loader's target is told where to hand on a path it reads and finds
 * nothing at, and when it changes height. */
function createSpaceDropTarget(
  kind: DropTargetKind,
  emptyText: string,
  deps: Pick<PickerDeps, "openChipMenu" | "flowPath">,
  loader?: { fileMissing(message: string | undefined): void; layoutChanged(): void },
): SpaceDropTarget {
  const el = document.createElement("div");
  el.className = "flow-dropzone flow-space-drop nodrag";

  // A card is measured once it is placed, so only a placed one is told.
  function relayout(): void {
    if (el.isConnected) loader?.layoutChanged();
  }

  let pathEl = document.createElement("span");
  const unstoredNote = document.createElement("span");
  unstoredNote.className = "flow-space-drop-note";
  unstoredNote.textContent = "not stored";

  const detail = createDetailLine();

  let path = "";
  let unstored = "";
  let missing = false;
  let messageTimer: ReturnType<typeof setTimeout> | undefined;

  function render(): void {
    clearTimeout(messageTimer);
    el.classList.toggle("loaded", path !== "" || unstored !== "");
    if (path !== "") {
      el.dataset.tooltip = flowTreePath(deps.flowPath(), path);
      el.replaceChildren(pathEl);
    } else if (unstored !== "") {
      el.dataset.tooltip = "Picked from this computer, not stored in the space";
      el.replaceChildren(pathEl, unstoredNote);
    } else {
      delete el.dataset.tooltip;
      el.replaceChildren(emptyText);
    }
    relayout();
  }

  // Takes back only a message it handed on: the card shows that message in
  // the line a run's failure takes, and a run's own failure stays there until
  // the next run, as it does on any card.
  function markMissing(message: string | undefined): void {
    if (message === undefined && !missing) return;
    missing = message !== undefined;
    el.classList.toggle("missing", missing);
    loader?.fileMissing(message);
  }

  // An area keeps its children's pointer events, as a player's controls
  // need, so a drag crossing one fires dragleave on the area: only leaving
  // the area ends its drag-over state.
  let dropHandler: ((event: DragEvent) => void) | undefined;
  function takeDrops(area: HTMLElement): void {
    const mark = (over: boolean) => {
      el.classList.toggle("drag-over", over);
      area.classList.toggle("drag-over", over);
    };
    area.addEventListener("dragover", (event) => {
      event.preventDefault();
      mark(true);
    });
    area.addEventListener("dragleave", (event) => {
      if (!area.contains(event.relatedTarget as Node | null)) mark(false);
    });
    area.addEventListener("drop", (event) => {
      event.preventDefault();
      mark(false);
      dropHandler?.(event);
    });
  }
  takeDrops(el);
  // The empty prompt and a file picked from the computer name nothing in
  // the space to open, so they get no menu.
  let clear: (() => void) | undefined;
  el.addEventListener("contextmenu", (event) => {
    if (path === "") return;
    event.preventDefault();
    event.stopPropagation();
    const shown = flowTreePath(deps.flowPath(), path);
    const entry = kind === "folder" ? { folder: shown } : { file: shown };
    deps.openChipMenu(event.clientX, event.clientY, clear ? { ...entry, clear } : entry);
  });

  return {
    elements: [el, detail.el],
    setPath: (next) => {
      path = next;
      unstored = "";
      const type = kind === "folder" ? "directory" : "file";
      pathEl = createPathLabel(flowTreePath(deps.flowPath(), next), pathNames, { type });
      markMissing(undefined);
      detail.clear();
      render();
    },
    setUnstored: (fileName) => {
      path = "";
      unstored = fileName;
      pathEl = createPathLabel(fileName, pathNames, { type: "file" });
      markMissing(undefined);
      detail.clear();
      render();
    },
    setDetail: (text) => {
      markMissing(undefined);
      detail.set(text);
      relayout();
    },
    setMissing: (message) => {
      detail.clear();
      markMissing(message);
      relayout();
    },
    showMessage: (message) => {
      clearTimeout(messageTimer);
      el.classList.remove("loaded");
      el.replaceChildren(message);
      relayout();
      messageTimer = setTimeout(render, MESSAGE_MS);
    },
    onDrop: (handler) => {
      dropHandler = handler;
    },
    addDropArea: takeDrops,
    onClear: (handler) => {
      clear = handler;
    },
  };
}

// A read's 404: nothing at the path, as after its file moved or went. Its
// message is the one a run reports for the same path.
// A length in seconds, or a size in pixels, to at most three decimals.
const measure = (value: number | null, unit: string): string | undefined =>
  value === null ? undefined : `${Number(value.toFixed(3))} ${unit}`;

/** What a Load Video's output dots show for the clip it read, by port. The
 * `video` dot shows nothing: it hands on a clip, never text. */
function clipPinValues(clip: ClipFacts, name: string, path: string): Record<string, string | undefined> {
  const { width, height, duration, frameRate, variableFrameRate } = clip;
  return {
    name,
    width: measure(width, "px"),
    height: measure(height, "px"),
    aspect_ratio: width !== null && height !== null ? formatAspectRatio(width, height) : undefined,
    duration: measure(duration, "s"),
    fps: formatFrameRate({ codec: null, frameRate, variableFrameRate }),
    path,
  };
}

/** What a Load Image's output dots show for the picture it read, by port;
 * `path` is blank for a picture picked from the computer. The `image` dot
 * shows nothing: it hands on a picture, never text. */
function picturePinValues(
  picture: { width: number; height: number },
  name: string,
  path: string,
): Record<string, string | undefined> {
  const { width, height } = picture;
  return {
    name,
    width: `${width} px`,
    height: `${height} px`,
    aspect_ratio: formatAspectRatio(width, height),
    path: path || undefined,
  };
}

export function isMissingFile(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 404;
}

/** "1,972 words · 14,042 chars" for a note's raw content — raw on purpose,
 * frontmatter included, because that is exactly the string loadNote's `raw`
 * output sends downstream. "chars" rather than "characters" so the line
 * fits a default-width node card without wrapping. */
function describeNoteContent(content: string): string {
  const trimmed = content.trim();
  const words = trimmed === "" ? 0 : trimmed.split(/\s+/).length;
  return `${countText(words, "word")} · ${content.length.toLocaleString()} chars`;
}

export type FlowPicture = LocalPicture & Pick<PreviewFile, "original">;

// A Load Canvas's path names the source. Its output can have different
// pixels, so a click must open the picture the run returned.
export function canvasResult(file: string, url: string): FlowPicture {
  return { name: `${stripExtension(basenameOf(file))}.png`, url };
}

// A rerun leaves the last picture in place, including its click target.
// Decodes can finish out of order or after a different canvas was picked.
export function createCanvasPreview() {
  let generation = 0;
  let shown = false;
  return {
    get shown() {
      return shown;
    },
    reset() {
      ++generation;
      shown = false;
    },
    show(img: HTMLImageElement, replace: () => void) {
      const request = ++generation;
      img.decode().then(
        () => {
          if (request !== generation) return;
          shown = true;
          replace();
        },
        () => {},
      );
    },
  };
}

export function createPickers(deps: PickerDeps): Pickers {
  // While a wire brings the node's path, the dragged one goes unused, so a
  // picker doesn't read it to describe it: that read would ask for a file
  // no run touches.
  function pathWired(node: FlowNodeInstance): boolean {
    const portId = FLOW_NODE_REGISTRY[node.type]?.pathInput?.portId;
    return portId !== undefined && deps.sourceOf(node.id, portId) !== undefined;
  }

  // A stored path as the tree spells it, read from the Flow's folder.
  const shown = (stored: string): string => flowTreePath(deps.flowPath(), stored);
  // Whether a node's stored path names the entry `next` does, however each
  // is written.
  const samePath = (stored: unknown, next: string): boolean =>
    typeof stored === "string" && shown(stored) === shown(next);

  // An entry dropped on a node as the node stores it: written from the
  // Flow's folder by the scope rule.
  function dropPath(target: RootedPath, folder = false): string {
    return flowStoredPath(deps.flowPath(), target, folder);
  }

  // Where a path a node stores leads, read from the Flow's folder; undefined
  // for one that names nothing.
  function locate(stored: string): RootedPath | undefined {
    try {
      return resolveDeclaredPath(dirnameOf(deps.flowPath()), stored);
    } catch {
      return undefined;
    }
  }

  // A space entry dropped on a node, as it stores it; undefined after
  // refusing a library's.
  function readDrop(event: DragEvent, refuse: (message: string) => void, folder = false): string | undefined {
    const path = readDraggedSpacePath(event, refuse);
    return path === undefined ? undefined : dropPath({ root: "space", path }, folder);
  }

  // A dropped folder, as the node stores it; undefined after refusing a
  // file, or a library's folder where the node takes only the space's. With
  // `library`, a library folder is let through unchecked: the tree the
  // check reads holds the space alone, so the server checks one at run time.
  function readFolderDrop(event: DragEvent, target: SpaceDropTarget, library = false): string | undefined {
    const dragged = library ? readDraggedPath(event) : undefined;
    if (dragged && isLibraryRoot(dragged.root)) return dropPath(dragged, true);
    const path = readDrop(event, target.showMessage, true);
    if (path === undefined) return undefined;
    if (!deps.directoryChildren(shown(path))) {
      target.showMessage(`Not a folder: ${shown(path)}`);
      return undefined;
    }
    return path;
  }

  function loaderTarget(node: FlowNodeInstance, kind: DropTargetKind, emptyText: string): SpaceDropTarget {
    return createSpaceDropTarget(kind, emptyText, deps, {
      fileMissing: (message) => deps.fileMissing(node.id, message),
      layoutChanged: () => deps.layoutChanged(node.id),
    });
  }

  // A chip's Clear: the chip goes back to its prompt, which takes back a
  // missing file's report, and the node forgets its path and what came with
  // it. Drawing the card again resets whatever was read from that file.
  function clearsTo(node: FlowNodeInstance, target: SpaceDropTarget, forget: () => void, redraw = true): void {
    target.onClear(() => {
      target.setPath("");
      forget();
      deps.persistGraph();
      if (redraw) deps.remount(node.id);
    });
  }

  // loadImage's card. Only a tree drag fills the path box and persists
  // `config.imagePath`, fetched through a granted read for the preview and
  // again at Run; an OS pick or drop stays ephemeral and clears any stored
  // path, or the card would preview the new image while Run read the old.
  //
  // The tree can be a library's too — the only picker that takes a library
  // path (see flowNodes.ts's loadImage entry), declaring the same read for
  // either root.
  function createDropzone(node: FlowNodeInstance): PathPicker {
    const wrap = document.createElement("div");
    wrap.className = "flow-node-image-picker";

    const zone = document.createElement("div");
    zone.className = "flow-dropzone nodrag";
    zone.textContent = "Click or drop an image";

    const input = document.createElement("input");
    input.type = "file";
    input.accept = RASTER_IMAGE_MEDIA_TYPES.join(",");
    input.hidden = true;
    zone.appendChild(input);

    // The file the node holds, named by every Load node's chip. Hidden while
    // nothing is picked: the zone under it says so already.
    //
    // The path pins sit on the chip's row, so it shows or hides before it
    // renders: rendering is what has the card measure the pins again.
    const location = loaderTarget(node, "image", "");
    const [chip] = location.elements;
    function showLocation(storedPath: string, unstoredName = ""): void {
      chip.hidden = !storedPath && !unstoredName;
      if (unstoredName) location.setUnstored(unstoredName);
      else location.setPath(storedPath);
    }

    // Offered while a picture shows: an optional image left set would
    // otherwise go with every run.
    function clear(): void {
      deps.pickedImages.delete(node.id);
      deps.imagePicked();
      zone.replaceChildren("Click or drop an image", input);
      deps.showPinValues(node, {});
      showLocation("");
      if (node.config.imagePath !== undefined) {
        node.config.imagePath = undefined;
        deps.persistGraph();
      }
    }

    // A picture from the computer has no file to preview, so it says so to
    // the pointer (widgets.css). The output dots take its size once decoded.
    function showPreview(src: string, file: PickedFile, pins: { name: string; path: string }, stored = true): void {
      const { el, img } = createPickedPicture(src, file);
      el.classList.toggle("unstored", !stored);
      zone.replaceChildren(el, input);
      deps.showPinValues(node, {});
      img.addEventListener("load", () => {
        const { naturalWidth: width, naturalHeight: height } = img;
        if (!width || !height) return;
        deps.showPinValues(node, picturePinValues({ width, height }, pins.name, pins.path));
      });
    }

    // The zone and the chip take the same drops, and the chip says why one is
    // refused while it names a file: in the zone the message would take the
    // place of a picture the node still holds and Run still reads. With
    // nothing picked the chip is hidden, so the zone's prompt says it.
    function refuse(message: string): void {
      if (chip.hidden) zone.replaceChildren(message, input);
      else location.showMessage(message);
    }

    function handleFile(file: File): void {
      if (!(RASTER_IMAGE_MEDIA_TYPES as readonly string[]).includes(file.type)) {
        refuse(`Unsupported type: ${file.type || "unknown"}`);
        return;
      }
      inlineImageFile(file).then(
        (inline) => showPicked(file, inline),
        () => refuse(`Couldn't read ${file.name}`),
      );
    }

    // `inline` is the file's picture as a run carries it.
    function showPicked(file: File, inline: Blob): void {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === "string" ? reader.result : "";
        const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
        deps.pickedImages.set(node.id, { mediaType: inline.type, data: base64, name: file.name });
        deps.imagePicked();
        const pins = { name: stripExtension(file.name), path: "" };
        showPreview(dataUrl, { name: file.name, size: file.size }, pins, false);
        showLocation("", file.name);
        if (node.config.imagePath !== undefined) {
          node.config.imagePath = undefined;
          deps.persistGraph();
        }
      };
      reader.readAsDataURL(inline);
    }

    // Reads a persisted or freshly dragged path through the granted read the
    // executor uses. The declaration comes from the shared flowNodes.ts
    // helper so the key requested here is the one the saved graph derives;
    // deriving it locally would let the two disagree, which reads as an
    // Allow that changes nothing.
    async function loadFromPath(storedPath: string, consented = false): Promise<void> {
      // Shown before any run, in the words the run fails with.
      const target = locate(storedPath);
      if (!target || !isPictureFile(target)) {
        zone.textContent = notARasterImage(storedPath);
        return;
      }
      // A canvas's picture holds its layers' pixels, so the scopes they sit
      // in are asked for with it, in one prompt. A drag of the canvas
      // consents to its own read, never to theirs.
      const read: FlowReadFileCapability = { type: "readFile", path: storedPath };
      const scopes = isCanvasFile(target.path) ? (await canvasLayerPlan(read, deps.flowPath())).scopes : [];
      if (consented || scopes.length === 0) {
        if (!(await deps.ensureCapability(read, consented))) return;
        if (scopes.length > 0 && !(await deps.ensureCapabilities(scopes)).allowed) return;
      } else if (!(await deps.ensureCapabilities([read, ...scopes])).allowed) return;
      try {
        const result = await deps.read(storedPath);
        if (result?.kind !== "image") return;
        deps.pickedImages.delete(node.id);
        const pins = { name: stripExtension(basenameOf(storedPath)), path: rootPathOf(deps.flowPath(), storedPath) };
        const path = shown(storedPath);
        showPreview(readUrl(path, result), storedFile(path, result), pins);
      } catch (error) {
        if (isMissingFile(error)) {
          // An earlier picture would stand for a file Run can't read.
          zone.replaceChildren("Click or drop an image", input);
          deps.showPinValues(node, {});
          location.setMissing(error.message);
        } else {
          zone.textContent = error instanceof Error ? error.message : "Couldn't load that image.";
        }
      }
    }

    function pickStoredPath(storedPath: string, consented: boolean): void {
      node.config.imagePath = storedPath;
      showLocation(storedPath);
      deps.persistGraph();
      void (async () => {
        // Recording the grant right after this edit needs the on-disk
        // graph to already declare it.
        if (!(await deps.saveGraphNow())) {
          zone.textContent = "Couldn't save before requesting permission.";
          return;
        }
        // A drag from Pragma's own tree named this exact file; any other
        // drop asks first.
        await loadFromPath(storedPath, consented);
      })();
    }

    function takeDrop(event: DragEvent): void {
      const [file] = desktopFiles(event);
      if (file) {
        handleFile(file);
        return;
      }
      // The whole rooted string, not just its path half: `config.imagePath`
      // has to keep naming the root it came from, or the same filename in a
      // library and in the space would store identically and read back as
      // whichever one the resolver happened to find.
      const dragged = readDraggedPath(event);
      if (!dragged) return;
      if (!isPictureFile(dragged)) {
        refuse(`Not a raster image: ${formatRootedPath(dragged)}`);
        return;
      }
      pickStoredPath(dropPath(dragged), isEntryDrop(event));
    }

    // A click on the picture previews the file the chip names, and one on
    // the prompt opens the computer's picker, which the picture's right-click
    // offers too. The picker's own click bubbles here and is no one's.
    zone.addEventListener("click", (event) => {
      if (event.target === input) return;
      if (!zone.querySelector(".flow-picture")) {
        input.click();
        return;
      }
      const storedPath = typeof node.config.imagePath === "string" ? node.config.imagePath : "";
      if (storedPath) deps.previewResult(shown(storedPath));
    });
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (file) handleFile(file);
    });
    location.onDrop(takeDrop);
    location.addDropArea(zone);

    const storedPath = typeof node.config.imagePath === "string" ? node.config.imagePath : "";
    showLocation(storedPath);
    if (storedPath && !pathWired(node)) void loadFromPath(storedPath);

    // No separate label here (unlike the pickers above) — the dropzone box
    // itself is the field, so the exposed tint lands on its own border
    // instead of a label's text color (`.flow-dropzone.exposed.*`,
    // web/styles/flow/config.css). The "Load Image drop" case this feature was built around.
    location.onClear(clear);
    deps.bindExposeToggle(node, "imagePath", "image", zone, zone, () =>
      zone.querySelector(".flow-picture")
        ? [
            { label: "Choose image…", glyph: "var(--icon-image)", run: () => input.click() },
            { label: "Clear", glyph: "var(--icon-x)", run: clear },
          ]
        : [],
    );

    wrap.append(chip, zone);
    return { el: wrap, target: chip };
  }

  function createLoadCanvasPicker(
    node: FlowNodeInstance,
    graph: () => FlowGraph,
    chosen: () => void,
  ): LoadCanvasPicker {
    const wrap = document.createElement("div");
    wrap.className = "flow-node-image-picker";
    const EMPTY = "Drag a canvas from the tree";
    const zone = document.createElement("div");
    zone.className = "flow-dropzone nodrag";
    zone.textContent = EMPTY;

    // Hidden while nothing is picked, as Load Image's chip is.
    const location = loaderTarget(node, "file", "");
    const [chip, detail] = location.elements;
    const storedPath = () => (typeof node.config.canvasPath === "string" ? node.config.canvasPath : "");
    function showLocation(path: string): void {
      chip.hidden = !path;
      location.setPath(path);
    }

    function refuse(message: string): void {
      if (chip.hidden) zone.textContent = message;
      else location.showMessage(message);
    }

    const result = createCanvasPreview();
    function paint(path: string, picture: PickedImagePayload, rendered?: Media): void {
      const file = shown(path);
      const url = dataUrlOf(picture);
      const preview = rendered ? canvasResult(file, url) : undefined;
      const original = rendered && canvasOriginal(rendered);
      const { el, img } = createPickedPicture(url, storedFile(preview?.name ?? file, picture), original);
      if (preview && original) {
        const { width, height, load } = original;
        preview.original = { width, height, load: () => load().then(dataUrlOf) };
      }
      el.addEventListener("click", () => deps.previewResult(preview ?? file));
      const pins = () => {
        const { width, height } = original ?? { width: img.naturalWidth, height: img.naturalHeight };
        if (!width || !height || !zone.contains(img)) return;
        const name = stripExtension(basenameOf(path));
        deps.showPinValues(node, picturePinValues({ width, height }, name, rootPathOf(deps.flowPath(), path)));
      };
      if (rendered) {
        result.show(img, () => {
          zone.replaceChildren(el);
          pins();
        });
      } else {
        zone.replaceChildren(el);
        img.addEventListener("load", pins);
      }
    }

    function show(outputs: Record<string, PortValue | undefined> | undefined): void {
      const path = storedPath();
      const image = outputs?.image;
      if (!path || image?.type !== "image") return;
      const drawn = ownBytes(image);
      if (!drawn) return;
      if (outputs?.path?.type === "text" && rootPathOf(deps.flowPath(), path) !== outputs.path.value) return;
      paint(path, drawn, image);
    }

    // The saved picture may need a file the wire replaces. Wait for the live
    // result in that case, or the card asks for an unnecessary grant.
    async function loadPicture(path: string, consented = false): Promise<void> {
      const read: FlowReadFileCapability = { type: "readFile", path };
      const replaced = replacedCanvasLayers(graph(), node.id, deps.pickedImages);
      const { scopes, replacesPicture } = await canvasLayerPlan(read, deps.flowPath(), replaced);
      if (replacesPicture && !result.shown && storedPath() === path) zone.textContent = "Waiting for inputs";
      if (consented || scopes.length === 0) {
        if (!(await deps.ensureCapability(read, consented))) return;
        if (scopes.length > 0 && !(await deps.ensureCapabilities(scopes)).allowed) return;
      } else if (!(await deps.ensureCapabilities([read, ...scopes])).allowed) return;
      if (replacesPicture) return;
      try {
        const saved = await deps.read(path);
        if (saved?.kind !== "image" || !("data" in saved) || storedPath() !== path || result.shown) return;
        paint(path, saved);
      } catch (error) {
        if (storedPath() !== path || result.shown) return;
        if (isMissingFile(error)) location.setMissing(error.message);
        else zone.textContent = error instanceof Error ? error.message : "Couldn't draw that canvas.";
      }
    }

    location.onDrop((event) => {
      if (desktopFiles(event).length > 0) {
        refuse(EMPTY);
        return;
      }
      const path = readDrop(event, refuse);
      if (path === undefined) return;
      if (!isCanvasFile(path)) {
        refuse(`Not a canvas: ${shown(path)}`);
        return;
      }
      node.config.canvasPath = path;
      result.reset();
      zone.textContent = EMPTY;
      deps.showPinValues(node, {});
      showLocation(path);
      deps.persistGraph();
      const consented = isEntryDrop(event);
      void (async () => {
        // The grant is checked against the graph on disk, so the path has to
        // land there first.
        if (!(await deps.saveGraphNow())) {
          zone.textContent = "Couldn't save before requesting permission.";
          return;
        }
        chosen();
        await loadPicture(path, consented);
      })();
    });
    location.addDropArea(zone);
    clearsTo(node, location, () => {
      result.reset();
      node.config.canvasPath = undefined;
      node.config.layers = undefined;
    });

    const path = storedPath();
    showLocation(path);
    if (path) void loadPicture(path);
    wrap.append(chip, detail, zone);
    return { el: wrap, target: chip, setDetail: location.setDetail, show };
  }

  // The card of a loader whose file plays on it: a drag from the tree, the
  // space's or a library's, stores the file, and `view` plays it under the
  // chip. Nothing from the computer: a run hands a clip or a sound on by
  // reference, so it has to be a file the host can read.
  function createPlayedPicker(node: FlowNodeInstance, file: PlayedFile, view: PlayedView): ClipPicker {
    const target = loaderTarget(node, "file", file.hint);
    const stored = () => {
      const path = node.config[file.key];
      return typeof path === "string" ? path : "";
    };
    target.setPath(stored());
    clearsTo(node, target, () => delete node.config[file.key]);

    // Reads the file's facts only to describe it, or to say it's gone, under
    // the capability the run checks. A drag from the tree is its own consent,
    // so only a file named by the saved Flow, or one whose grant was revoked,
    // prompts.
    async function refresh(consented = false): Promise<void> {
      const path = stored();
      view.show(path);
      deps.showPinValues(node, {});
      if (!path || pathWired(node)) return;
      if (!(await deps.ensureCapability({ type: "readFile", path }, consented))) return;
      try {
        const result = await deps.read(path);
        const values = result && stored() === path && view.read(result, path);
        if (values) deps.showPinValues(node, values);
      } catch (error) {
        if (!isMissingFile(error)) {
          target.showMessage(error instanceof Error ? error.message : `Couldn't read that ${file.noun}.`);
          return;
        }
        view.show("");
        target.setMissing(error.message);
      }
    }

    target.onDrop((event) => {
      if (desktopFiles(event).length > 0) {
        target.showMessage(`Add the ${file.noun} to your space first, then drag it from the tree`);
        return;
      }
      // The whole rooted string, so a library's file keeps naming its library.
      const dragged = readDraggedPath(event);
      if (!dragged) return;
      if (!file.takes(dragged.path)) {
        target.showMessage(file.refused(formatRootedPath(dragged)));
        return;
      }
      const consented = isEntryDrop(event);
      const path = dropPath(dragged);
      node.config[file.key] = path;
      target.setPath(path);
      deps.persistGraph();
      void (async () => {
        // The grant is checked against the graph on disk, so this edit has to
        // land there first.
        if (await deps.saveGraphNow()) await refresh(consented);
      })();
    });
    // What plays is most of the card, so it takes the chip's drops too. Here
    // and not in the shared player: a Generate Video result plays in that
    // player, and a result is never a pick.
    target.addDropArea(view.elements[0]);
    const [chip] = target.elements;
    deps.bindExposeToggle(node, file.key, file.portType, chip, chip);
    void refresh();
    return { el: createNodeConfig(chip, ...view.elements), target: chip, dispose: view.dispose };
  }

  // The clip's facts are on its hover bar, so the chip takes no stat line.
  function createVideoPicker(node: FlowNodeInstance): ClipPicker {
    const clip = createResultClip("flow-node-video-result", deps.previewResult, deps.contextMenu, deps.viewContext);
    return createPlayedPicker(node, CLIP_FILE, {
      elements: [clip.el],
      show(path) {
        clip.show(path ? shown(path) : undefined);
        clip.showFacts(undefined);
      },
      read(result, path) {
        if (result.kind !== "video") return undefined;
        clip.showFacts(result);
        clip.share(result.digest);
        return clipPinValues(result, stripExtension(basenameOf(path)), rootPathOf(deps.flowPath(), path));
      },
      dispose: clip.dispose,
    });
  }

  function createAudioPicker(node: FlowNodeInstance): ClipPicker {
    const sound = createCardMedia({
      fileMenu: (path) =>
        moreOptionsMenu(deps.contextMenu, path, { looks: false, guides: false, context: deps.viewContext }),
    });
    return createPlayedPicker(node, SOUND_FILE, {
      elements: [sound.el, sound.problem],
      show: () => sound.show(undefined),
      read(result, path) {
        const at = locate(path);
        if (result.kind !== "audio" || !at) return undefined;
        const { digest, mediaType, duration } = result;
        sound.show(fileMedia(formatDeclaredPath(at), digest, mediaType, sizeAndLength({ duration })));
        return {
          name: stripExtension(basenameOf(path)),
          duration: measure(duration, "s"),
          path: rootPathOf(deps.flowPath(), path),
        };
      },
      dispose: sound.dispose,
    });
  }

  // A LUT node's file, the space's or a library's: a drag from the tree, or a
  // pick from a menu of the preset folders.
  function createLutFilePicker(node: FlowNodeInstance, found: (file: Media | undefined) => void): LutFilePicker {
    const target = loaderTarget(node, "file", "Drag a LUT file here");
    const [chip] = target.elements;
    const stored = () => lutPathOf("lut", node.config);
    const forget = () => delete node.config[LUT_PATH_KEY];
    let missing = false;
    target.setPath(stored());
    clearsTo(node, target, forget);

    const file = () => (stored() ? locate(stored()) : undefined);

    // A drag from the tree or a pick is its own consent, so only a file named
    // by the saved Flow, or one whose grant was revoked, prompts: once, as the
    // card is built. Refused, each refresh reads again without asking.
    async function ask(path: string, consented: boolean): Promise<void> {
      if (locate(path) && (await deps.ensureCapability({ type: "readFile", path }, consented))) await refresh();
    }

    async function refresh(): Promise<void> {
      const path = stored();
      const at = file();
      if (!at) return;
      try {
        const read = await deps.read(path);
        if (read?.kind !== "lut" || stored() !== path) return;
        missing = false;
        found(fileMedia(formatDeclaredPath(at), read.digest, "text/plain"));
      } catch (error) {
        if (stored() !== path || (error instanceof ApiError && error.status === 403)) return;
        missing = isMissingFile(error);
        target.setMissing(error instanceof Error ? error.message : "Couldn't read that LUT.");
      }
    }

    // `drawn` stands in for the file until it has been read.
    function take(named: RootedPath, consented: boolean, drawn?: Media): void {
      const path = dropPath(named);
      node.config[LUT_PATH_KEY] = path;
      delete node.config[ADJUST_KEY];
      missing = false;
      target.setPath(path);
      deps.persistGraph();
      found(drawn);
      void (async () => {
        // The grant is checked against the graph on disk, so this edit has to
        // land there first.
        if (await deps.saveGraphNow()) await ask(path, consented);
      })();
    }

    // The Flow may not be allowed to read a file that is only pointed at, so
    // its path stands in for the digest a read gives.
    const pointed = (path: string): Media =>
      fileMedia(isPragmaLut(path) ? path : formatDeclaredPath(parseRootedPath(path)), path, "text/plain");

    const picked = (path: string) => take(parseRootedPath(path), true, pointed(path));

    // A copy takes a while on a slow disk. It lands only as the last one asked
    // for, on the node as it was, or it would take back what the user picked
    // meanwhile.
    let asked = 0;
    async function pickCopy(address: string): Promise<void> {
      const mine = ++asked;
      const state = () => [deps.flowPath(), node.config[LUT_PATH_KEY], node.config[ADJUST_KEY]].join("\0");
      const was = state();
      const stands = () => mine === asked && state() === was;
      try {
        const copy = await postCopyLut(address);
        if (stands()) picked(copy.path);
      } catch (error) {
        if (stands()) target.showMessage(error instanceof Error ? error.message : "Couldn't copy that LUT.");
      }
    }

    target.onDrop((event) => {
      if (desktopFiles(event).length > 0) {
        target.showMessage("Add the LUT to your space first, then drag it from the tree");
        return;
      }
      const dragged = readDraggedPath(event);
      if (!dragged) return;
      if (!isLutFile(dragged.path)) {
        target.showMessage(notALut(formatRootedPath(dragged)));
        return;
      }
      take(dragged, isEntryDrop(event));
    });
    if (stored()) void ask(stored(), false);
    return {
      chip,
      file,
      missing: () => missing,
      check: () => void refresh(),
      addDropArea: target.addDropArea,
      pointed,
      pick: (path) => (isPragmaLut(path) ? void pickCopy(path) : picked(path)),
      clear() {
        missing = false;
        forget();
        target.setPath("");
      },
    };
  }

  function loaderSelect(node: FlowNodeInstance, key: string, title: string) {
    const { wrap, label } = createConfigRow(title);
    const select = createSelectControl("", [], (value) => {
      node.config[key] = value;
      deps.persistGraph();
    });
    wrap.append(select);
    return { wrap, label, select };
  }

  // A Load Row's "Select <column>" dropdown over its table's first column,
  // the value Expose shows: App mode builds it alone, the card over the chip
  // naming the table. Neither `tablePath` nor `selectedValue` is in
  // configFields, and editing one refreshes the other.
  //
  // `card` hears what the read found: the chip says what the table holds or
  // that it's gone, and `renamed` hands the first column's label to the
  // "selected" output port. Only the label changes, the port id stays
  // "selected", so no edge's `sourcePort` breaks.
  function createRowSelect(
    node: FlowNodeInstance,
    card?: { chip: SpaceDropTarget; renamed(label: string): void },
  ): LoaderSelect {
    const { wrap, label, select } = loaderSelect(node, "selectedValue", "Select");
    select.disabled = true;
    // The picked row's own display value is a real value by itself, unlike
    // tablePath, just a pointer to which table to read.
    deps.bindExposeToggle(node, "selectedValue", "text", label, wrap);

    // Re-reads the table at tablePath and refills the dropdown from its
    // first column. The editor's own read goes through the capability the
    // executor checks at Run (the server can't tell an editing read from a
    // running one), so picking a table can prompt right away.
    async function refresh(consented = false): Promise<void> {
      const path = typeof node.config.tablePath === "string" ? node.config.tablePath : "";
      select.replaceChildren();
      select.disabled = true;
      // Every early return below leaves both labels at their generic
      // fallback rather than a stale column name from an earlier table.
      card?.renamed("selected");
      label.textContent = "Select";
      if (!path) return;
      const granted = await deps.ensureCapability({ type: "readFile", path }, consented);
      if (!granted) return;
      try {
        const result = await deps.read(path);
        if (result?.kind !== "table") return;
        card?.chip.setDetail(tableContentsLabel(result.columns.length, result.rows.length));
        deps.sourceLoaded(node.id);
        if (result.columns.length === 0 || result.rows.length === 0) return;
        const columnId = result.columns[0].id;
        card?.renamed(result.columns[0].label || "selected");
        label.textContent = `Select ${result.columns[0].label || "row"}`;
        const stored = typeof node.config.selectedValue === "string" ? node.config.selectedValue : "";
        const options = result.rows.map((row) => {
          const value = row.values[columnId] ?? "";
          return { value, label: value || "(empty)" };
        });
        const picked = fillPickSelect(select, options, stored, stored);
        select.disabled = false;
        if (picked !== undefined) {
          node.config.selectedValue = picked;
          deps.persistGraph();
        }
      } catch (error) {
        // Unreadable, malformed, or not actually a table: left disabled with
        // no options; dragging a different table in is the only fix.
        if (isMissingFile(error)) card?.chip.setMissing(error.message);
      }
    }

    void refresh();
    return { el: wrap, target: select, refresh };
  }

  // loadRow's card: its "Select <column>" dropdown, over a drag-only drop
  // target naming the table. `selectedLabelEl` is the "selected" output
  // port's label, already built by the caller.
  function createLoadTablePicker(node: FlowNodeInstance, selectedLabelEl: HTMLElement): LoadRowPicker {
    const target = loaderTarget(node, "table", "Drag a Table from your space here");
    target.setPath(typeof node.config.tablePath === "string" ? node.config.tablePath : "");
    clearsTo(node, target, () => {
      delete node.config.tablePath;
      delete node.config.selectedValue;
    });
    const rows = createRowSelect(node, {
      chip: target,
      renamed: (label) => {
        selectedLabelEl.textContent = label;
        deps.nameOutput(node.id, "selected", label);
      },
    });

    target.onDrop((event) => {
      const consented = isEntryDrop(event);
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isTableFile(path)) {
        target.showMessage(`Not a table: ${shown(path)}`);
        return;
      }
      if (!samePath(node.config.tablePath, path)) delete node.config.selectedValue;
      node.config.tablePath = path;
      target.setPath(path);
      deps.persistGraph();
      // A drag from Pragma's own tree named this exact table, so its read
      // needs no prompt, and any other drop asks; the grant is checked
      // against the graph on disk, so save first.
      void (async () => {
        if (await deps.saveGraphNow()) await rows.refresh(consented);
      })();
    });

    return { ...pathPicker(target, rows.el), pick: rows.target };
  }

  // loadRandomRow's config: the same table drop target, with an optional
  // "Weight column" dropdown in place of "Selected row" (the row is picked
  // fresh each Run). The dropdown is hidden, not disabled, when the table
  // has no `integer` column; its "None (uniform)" first option keeps
  // weighting opt-in. `selectedLabelEl` gets loadRow's first-column rename.
  function createLoadRandomRowPicker(node: FlowNodeInstance, selectedLabelEl: HTMLElement): PathPicker {
    const target = loaderTarget(node, "table", "Drag a Table from your space here");
    target.setPath(typeof node.config.tablePath === "string" ? node.config.tablePath : "");
    clearsTo(node, target, () => {
      delete node.config.tablePath;
      delete node.config.weightColumn;
    });

    // Not exposable, like tablePath: a design-time schema choice, not a
    // per-run value an App mode user would pick.
    const { wrap: weightField, select: weightSelect } = loaderSelect(node, "weightColumn", "Weight column");
    const refreshId = bindColumnIdTooltip(weightSelect);
    weightField.hidden = true;

    function renamed(label: string): void {
      selectedLabelEl.textContent = label;
      deps.nameOutput(node.id, "selected", label);
    }

    // Re-reads the table at tablePath and refills the weight dropdown from
    // its integer columns, through the same capability as loadRow's read.
    async function refresh(consented = false): Promise<void> {
      const path = typeof node.config.tablePath === "string" ? node.config.tablePath : "";
      weightField.hidden = true;
      weightSelect.replaceChildren();
      // Reset up front, so every early return below leaves the generic
      // fallback rather than a stale column name.
      renamed("selected");
      if (!path || pathWired(node)) return;
      const granted = await deps.ensureCapability({ type: "readFile", path }, consented);
      if (!granted) return;
      try {
        const result = await deps.read(path);
        if (result?.kind !== "table") return;
        target.setDetail(tableContentsLabel(result.columns.length, result.rows.length));
        deps.sourceLoaded(node.id);
        if (result.columns.length > 0) renamed(result.columns[0].label || "selected");
        const integerColumns = result.columns.filter((column) => column.type === "integer");
        if (integerColumns.length === 0) {
          if (node.config.weightColumn) {
            node.config.weightColumn = "";
            deps.persistGraph();
          }
          return;
        }
        appendSelectOptions(weightSelect, [
          { value: "", label: "None (uniform)" },
          ...integerColumns.map(({ id, label }) => columnOption(id, label)),
        ]);
        const stored = typeof node.config.weightColumn === "string" ? node.config.weightColumn : "";
        const matches = stored === "" || Array.from(weightSelect.options).some((o) => o.value === stored);
        weightSelect.value = matches ? stored : "";
        refreshId();
        if (!matches) {
          node.config.weightColumn = "";
          deps.persistGraph();
        }
        weightField.hidden = false;
      } catch (error) {
        // Unreadable, malformed, or not actually a table — left hidden;
        // dragging a different table in is the only fix.
        if (isMissingFile(error)) target.setMissing(error.message);
      }
    }

    target.onDrop((event) => {
      const consented = isEntryDrop(event);
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isTableFile(path)) {
        target.showMessage(`Not a table: ${shown(path)}`);
        return;
      }
      node.config.tablePath = path;
      target.setPath(path);
      deps.persistGraph();
      // A drag from Pragma's own tree named this exact table, so its read
      // needs no prompt, and any other drop asks; the grant is checked
      // against the graph on disk, so save first.
      void (async () => {
        if (await deps.saveGraphNow()) await refresh(consented);
      })();
    });

    void refresh();

    return pathPicker(target, weightField);
  }

  // loadNote's config: the drag-only drop target, accepting only `.md` —
  // narrower than /api/flow/read's "text" fallback, which would also
  // return an applet or flow file's source (see flowNodes.ts's loadNote
  // entry). A table or image drop is pointed at its dedicated node.
  function createLoadNotePicker(node: FlowNodeInstance): PathPicker {
    const target = loaderTarget(node, "markdown", "Drag a note from your space here");
    target.setPath(typeof node.config.notePath === "string" ? node.config.notePath : "");
    clearsTo(node, target, () => delete node.config.notePath);

    // Reads the note only to describe it, or to say it's gone: the node
    // needs no design-time read to work. Same capability the executor checks
    // at Run, since the server can't tell an editor read from a running one;
    // a drag supplies its own consent, so only a note named by the saved
    // file, or one whose grant was revoked, prompts.
    async function refresh(consented = false): Promise<void> {
      const path = typeof node.config.notePath === "string" ? node.config.notePath : "";
      if (!path || pathWired(node)) return;
      if (!(await deps.ensureCapability({ type: "readFile", path }, consented))) return;
      try {
        const result = await deps.read(path);
        if (result?.kind !== "text") return;
        target.setDetail(describeNoteContent(result.content));
      } catch (error) {
        // Unreadable, the chip still names it with no count: none is better
        // than a wrong one.
        if (isMissingFile(error)) target.setMissing(error.message);
      }
    }

    target.onDrop((event) => {
      const consented = isEntryDrop(event);
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (isTableFile(path)) {
        target.showMessage(`That's a table. Use a Load Row node instead: ${shown(path)}`);
        return;
      }
      if (rasterImageMediaTypeForPath(path)) {
        target.showMessage(`That's an image. Use a Load Image node instead: ${shown(path)}`);
        return;
      }
      if (isCanvasFile(path)) {
        target.showMessage(`That's a canvas. Use a Load Image node instead: ${shown(path)}`);
        return;
      }
      if (!isMarkdownFile(path)) {
        target.showMessage(`Not a markdown note: ${shown(path)}`);
        return;
      }
      node.config.notePath = path;
      target.setPath(path);
      deps.persistGraph();
      void (async () => {
        // The grant is checked against the graph on disk, so this edit has to
        // land there first. A drag from Pragma's own tree named this exact
        // note, so recording it needs no prompt; any other drop asks.
        if (await deps.saveGraphNow()) await refresh(consented);
      })();
    });

    void refresh();

    return pathPicker(target);
  }

  // writeNote's and addToNote's config: loadNote's drop target, without its
  // read. Writing needs no look at what's there, and the drag isn't consent
  // to write: the run asks, naming the note, the first time it would.
  function createWriteNotePicker(node: FlowNodeInstance): PathPicker {
    const target = createSpaceDropTarget("markdown", "Drag the note to write into here", deps);
    target.setPath(typeof node.config.notePath === "string" ? node.config.notePath : "");
    clearsTo(node, target, () => delete node.config.notePath);

    target.onDrop((event) => {
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isMarkdownFile(path)) {
        target.showMessage(`Not a markdown note: ${shown(path)}`);
        return;
      }
      node.config.notePath = path;
      target.setPath(path);
      deps.persistGraph();
    });

    return pathPicker(target);
  }

  // The folder a Write Folder Note's notes or a Write Table's Tables go
  // into, or the one a Match Documents reads, by a drag of a space folder.
  // The drag isn't consent: one drag can't consent to a set of files, so the
  // run asks, naming the folder, the first time it would use it.
  function createFolderDropPicker(node: FlowNodeInstance, hint: string): PathPicker {
    const target = createSpaceDropTarget("folder", hint, deps);
    target.setPath(typeof node.config.folderPath === "string" ? node.config.folderPath : "");
    clearsTo(node, target, () => delete node.config.folderPath);

    target.onDrop((event) => {
      const path = readFolderDrop(event, target);
      if (path === undefined) return;
      node.config.folderPath = path;
      target.setPath(path);
      deps.persistGraph();
    });

    return pathPicker(target);
  }

  // openToSide's config: any file in the space, by a drag. Opening one reads
  // nothing into the Flow, so the drag records no grant and there is no read
  // to describe it with.
  function createOpenToSidePicker(node: FlowNodeInstance): PathPicker {
    const target = createSpaceDropTarget("file", "Drag the file to open here", deps);
    target.setPath(typeof node.config.documentPath === "string" ? node.config.documentPath : "");
    clearsTo(node, target, () => delete node.config.documentPath);

    target.onDrop((event) => {
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (deps.directoryChildren(shown(path))) {
        target.showMessage(`That's a folder. Drag a file: ${shown(path)}`);
        return;
      }
      node.config.documentPath = path;
      target.setPath(path);
      deps.persistGraph();
    });

    return pathPicker(target);
  }

  // An Applet node's file. A different Applet brings different ports, state
  // and outputs, so nothing of the last one's config is kept and the card is
  // rebuilt rather than patched.
  function createAppletPicker(node: FlowNodeInstance, onChosen: () => void): AppletPicker {
    const target = createSpaceDropTarget("applet", "Drag an Applet from your space here", deps);
    target.setPath(typeof node.config.appletPath === "string" ? node.config.appletPath : "");
    clearsTo(node, target, () => {
      node.config = {};
    });
    target.onDrop((event) => {
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isAppletFile(path)) {
        target.showMessage(`Not an Applet: ${shown(path)}`);
        return;
      }
      node.config = { appletPath: path };
      deps.persistGraph();
      onChosen();
    });
    return pathPicker(target);
  }

  // makeObject's config: the Table whose columns it takes. A run never reads it.
  function createMakeObjectPicker(node: FlowNodeInstance, onChosen: () => void): MakeObjectPicker {
    return createTableColumnsPicker(node, "Drag a Table here for its columns", onChosen);
  }

  // writeTable's template: the Table whose shape it writes, recorded on the
  // node, so a run never reads it. Another Table takes the recorded shape
  // with it, but never the folder or name, which are the node's own.
  function createTableShapePicker(node: FlowNodeInstance, onChosen: () => void): MakeObjectPicker {
    const target = loaderTarget(node, "table", "Drag a Table here for its columns");
    target.setPath(typeof node.config.tablePath === "string" ? node.config.tablePath : "");
    const forget = () => {
      delete node.config.tablePath;
      for (const key of TABLE_SHAPE_KEYS) delete node.config[key];
    };
    clearsTo(node, target, forget);

    target.onDrop((event) => {
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isTableFile(path)) {
        target.showMessage(`Not a table: ${shown(path)}`);
        return;
      }
      if (!samePath(node.config.tablePath, path)) {
        forget();
        node.config.tablePath = path;
        target.setPath(path);
        deps.persistGraph();
      }
      onChosen();
    });

    return {
      el: createNodeConfig(...target.elements),
      describe: (columns, rows) => target.setDetail(tableContentsLabel(columns, rows)),
      setDetail: target.setDetail,
    };
  }

  // addRow's config: the Table it adds to, whose columns give its pins. The
  // drag isn't consent to write: the run asks, naming the Table, the first
  // time it would.
  function createAddRowPicker(node: FlowNodeInstance, onChosen: () => void): AddRowPicker {
    return createTableColumnsPicker(node, "Drag the Table to add rows to here", onChosen);
  }

  // updateRow's config: the Table it changes, whose columns give its pins,
  // as Add Row's.
  function createUpdateRowPicker(node: FlowNodeInstance, onChosen: () => void): AddRowPicker {
    return createTableColumnsPicker(node, "Drag the Table to update here", onChosen);
  }

  // The Table a node takes its column pins from. A different Table brings
  // different columns, so what was typed for the last one's goes with it,
  // and the card is rebuilt rather than patched.
  function createTableColumnsPicker(node: FlowNodeInstance, emptyText: string, onChosen: () => void): AddRowPicker {
    const target = loaderTarget(node, "table", emptyText);
    target.setPath(typeof node.config.tablePath === "string" ? node.config.tablePath : "");
    clearsTo(node, target, () => {
      node.config = {};
    });

    target.onDrop((event) => {
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isTableFile(path)) {
        target.showMessage(`Not a table: ${shown(path)}`);
        return;
      }
      // The same Table, dropped again, is only read again, as after it is put
      // back where it was: what was typed for its columns stays.
      if (!samePath(node.config.tablePath, path)) {
        node.config = { tablePath: path };
        deps.persistGraph();
      }
      onChosen();
    });

    return {
      ...pathPicker(target),
      describe: (columns, rows) => target.setDetail(tableContentsLabel(columns, rows)),
      setDetail: target.setDetail,
      setMissing: target.setMissing,
    };
  }

  // loadTableRows' config: the table drop target alone, its size as the stat
  // line. The whole table is the output, so there is no row to pick.
  function createLoadTableRowsPicker(node: FlowNodeInstance): PathPicker {
    const target = loaderTarget(node, "table", "Drag a Table from your space here");
    target.setPath(typeof node.config.tablePath === "string" ? node.config.tablePath : "");
    clearsTo(node, target, () => delete node.config.tablePath);

    async function refresh(consented = false): Promise<void> {
      const path = typeof node.config.tablePath === "string" ? node.config.tablePath : "";
      if (!path || pathWired(node)) return;
      if (!(await deps.ensureCapability({ type: "readFile", path }, consented))) return;
      try {
        const result = await deps.read(path);
        if (result?.kind !== "table") return;
        target.setDetail(tableContentsLabel(result.columns.length, result.rows.length));
        deps.sourceLoaded(node.id);
      } catch (error) {
        // Unreadable: the chip still names the table.
        if (isMissingFile(error)) target.setMissing(error.message);
      }
    }

    target.onDrop((event) => {
      const consented = isEntryDrop(event);
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isTableFile(path)) {
        target.showMessage(`Not a table: ${shown(path)}`);
        return;
      }
      node.config.tablePath = path;
      target.setPath(path);
      deps.persistGraph();
      void (async () => {
        // Save before the grant; only Pragma's own drag is consent, as for loadRow.
        if (await deps.saveGraphNow()) await refresh(consented);
      })();
    });

    void refresh();

    return pathPicker(target);
  }

  // loadClass's Class: the drop target alone, `chosen` once a drop is saved.
  // A drop asks for the grant rather than giving it: a Class holds an open
  // set of files, as a folder does, which one drag can't consent to.
  function createClassPicker(node: FlowNodeInstance, chosen: () => void): ClassPicker {
    const target = loaderTarget(node, "file", "Drag a Class from your space here");
    target.setPath(typeof node.config.classPath === "string" ? node.config.classPath : "");
    clearsTo(node, target, () => delete node.config.classPath);
    target.onDrop((event) => {
      const path = readDrop(event, target.showMessage);
      if (path === undefined) return;
      if (!isClassFile(path)) {
        target.showMessage(`Not a Class: ${shown(path)}`);
        return;
      }
      node.config.classPath = path;
      target.setPath(path);
      deps.persistGraph();
      void (async () => {
        if (await deps.saveGraphNow()) chosen();
      })();
    });
    return classPicker(target);
  }

  function createReferencePicker(node: FlowNodeInstance): ClassPicker {
    const source = referenceSource(node.config);
    const target = loaderTarget(
      node,
      source?.type === "readDocuments" ? "folder" : "file",
      "Drag a folder or Class here",
    );
    target.setPath(source?.path ?? "");
    const forget = () => {
      delete node.config.classPath;
      delete node.config.folderPath;
    };
    clearsTo(node, target, forget);
    target.onDrop((event) => {
      const path = readDraggedSpacePath(event, target.showMessage);
      if (path === undefined) return;
      const folder = !!deps.directoryChildren(path);
      if (!folder && !isClassFile(path)) {
        target.showMessage("Choose a folder or Class");
        return;
      }
      forget();
      node.config[folder ? "folderPath" : "classPath"] = dropPath({ root: "space", path }, folder);
      deps.persistGraph();
      void deps.saveGraphNow().then((saved) => {
        if (saved) deps.remount(node.id);
      });
    });
    return classPicker(target);
  }

  // A folder loader's "Selected …" dropdown of its folder's direct children
  // the node takes (no recursion), the value Expose shows: App mode builds it
  // alone, the card over the chip naming the folder, which hears how many
  // there are.
  //
  // Listing needs no capability check: the space tree is already visible in
  // the sidebar, ungated, so it reads synchronously, and only the picked
  // file's read needs a readFile grant. An image gets no thumbnail, which
  // would need its own gated read just to render.
  function createFolderSelect(node: FlowNodeInstance, chip?: SpaceDropTarget): LoaderSelect {
    const pick = FOLDER_PICKS[node.type];
    const { wrap, label, select } = loaderSelect(node, pick.key, `Selected ${pick.noun}`);
    select.disabled = true;
    deps.bindExposeToggle(node, pick.key, pick.portType, label, wrap);

    function refresh(): void {
      const folderPath = typeof node.config.folderPath === "string" ? node.config.folderPath : "";
      select.replaceChildren();
      select.disabled = true;
      if (!folderPath) return;
      const children = deps.directoryChildren(shown(folderPath));
      if (!children) return;
      const files = children.filter((child) => child.type === "file" && pick.takes(child.path));
      chip?.setDetail(countText(files.length, pick.noun));
      if (files.length === 0) return;
      const held = node.config[pick.key];
      const stored = typeof held === "string" ? held : "";
      const options = files.map((file) => ({
        value: flowPickPath(deps.flowPath(), file.path, stored),
        label: stripExtension(basenameOf(file.path)),
      }));
      const picked = fillPickSelect(select, options, stored, stripExtension(basenameOf(shown(stored))));
      select.disabled = false;
      if (picked !== undefined) {
        node.config[pick.key] = picked;
        deps.persistGraph();
      }
    }

    refresh();
    return { el: wrap, target: select, refresh };
  }

  // A folder loader's card: its "Selected …" dropdown, over a drop-only
  // folder.
  function createFolderPicker(node: FlowNodeInstance): PathPicker {
    const target = loaderTarget(node, "folder", "Drag a folder from your space here");
    target.setPath(typeof node.config.folderPath === "string" ? node.config.folderPath : "");
    const files = createFolderSelect(node, target);
    clearsTo(node, target, () => {
      delete node.config.folderPath;
      delete node.config[FOLDER_PICKS[node.type].key];
    });

    target.onDrop((event) => {
      const path = readFolderDrop(event, target);
      if (path === undefined) return;
      if (!samePath(node.config.folderPath, path)) delete node.config[FOLDER_PICKS[node.type].key];
      node.config.folderPath = path;
      target.setPath(path);
      deps.persistGraph();
      files.refresh();
    });

    return { el: createNodeConfig(files.el, ...target.elements), target: files.target };
  }

  // The keys a source's records will carry, read from the Table its executor
  // reads: a Load Row's or Load Table's column ids, each with its name.
  // undefined for any other source, whose keys exist only once it runs, and
  // for a Table that can't be read, where the key is typed instead.
  //
  // No ensureCapability: a grant the loader was refused isn't asked for again
  // from a node that only lists its fields.
  async function sourceKeys(
    from: { node: FlowNodeInstance; portId: string } | undefined,
    hops = 0,
  ): Promise<SourceKey[] | undefined> {
    if (!from || hops > MAX_PASSES) return undefined;
    const { node, portId } = from;
    // A record whose keys its node declares, such as a Generate node's details.
    const declared = nodePorts(node).outputs.find((port) => port.id === portId)?.fields;
    if (declared) return declared.map((key) => ({ key, name: key }));
    const route = COLUMN_ROUTES[node.type];
    if (!route?.outputs.includes(portId)) return undefined;
    if (route.input) {
      const keys = await sourceKeys(deps.sourceOf(node.id, route.input), hops + 1);
      if (node.type === MATCH_ROWS_NODE_TYPE && keys && !keys.some(({ key }) => key === "match_score")) {
        keys.push({ key: "match_score", name: "match_score" });
      }
      return keys;
    }
    const path = node.config.tablePath;
    if (typeof path !== "string" || !path || pathWired(node)) return undefined;
    try {
      const result = await deps.read(path);
      if (result?.kind === "table") {
        const keys = new Map<string, string>();
        for (const { id, label } of result.columns) if (id !== "" && !keys.has(id)) keys.set(id, label || id);
        return [...keys].map(([key, name]) => ({ key, name }));
      }
    } catch {
      // Unreadable or not granted: fall back to typing the key.
    }
    return undefined;
  }

  async function columnNames(nodeId: string, portId: string): Promise<ReadonlyMap<string, string>> {
    const keys = await sourceKeys(deps.sourceOf(nodeId, portId));
    return new Map((keys ?? []).map(({ key, name }) => [key, name]));
  }

  // getField's keys: one key control per slot, over one shared key list.
  function createGetFieldPicker(node: FlowNodeInstance, spec: FieldSlots): FieldPicker {
    const controls = new Map<number, KeyControl>();
    let keys: SourceKey[] | undefined;
    let latest = 0;

    const stored = (slot: number) => {
      const value = node.config[spec.configKey(slot)];
      return typeof value === "string" ? value : "";
    };

    function named(slot: number): void {
      const key = stored(slot);
      deps.nameOutput(node.id, spec.portId(slot), keys?.find((each) => each.key === key)?.name ?? key);
    }

    function control(slot: number): HTMLElement {
      const keyControl = createKeyControl(
        (value) => {
          node.config[spec.configKey(slot)] = value;
          deps.persistGraph();
          named(slot);
        },
        "Field name",
        "Choose a field",
      );
      controls.set(slot, keyControl);
      keyControl.render(stored(slot), keys);
      named(slot);
      return keyControl.el;
    }

    // `latest` drops a slower read a newer one overtook.
    async function refresh(): Promise<void> {
      const call = ++latest;
      const read = await sourceKeys(deps.sourceOf(node.id, "object"));
      if (call !== latest) return;
      keys = read;
      for (const [slot, keyControl] of controls) {
        keyControl.render(stored(slot), keys);
        named(slot);
      }
    }

    void refresh();
    return { control, forget: (slot) => controls.delete(slot), refresh: () => void refresh() };
  }

  // A newer wire can overtake a slow Table read. Start with editable ids
  // and only replace them with the newest list of choices.
  function followColumns(node: FlowNodeInstance, el: HTMLElement, render: (keys?: SourceKey[]) => void): ColumnPicker {
    let latest = 0;
    async function refresh(): Promise<void> {
      const call = ++latest;
      const input = COLUMN_ROUTES[node.type]?.input;
      const read = input ? await sourceKeys(deps.sourceOf(node.id, input)) : undefined;
      if (call === latest) render(read);
    }
    render();
    void refresh();
    return { el, refresh: () => void refresh() };
  }

  function createColumnPicker(node: FlowNodeInstance, widget: FlowNodeInputWidget): ColumnPicker {
    const control = createKeyControl(
      (value) => {
        node.config[widget.portId] = value;
        deps.persistGraph();
      },
      widget.placeholder ?? "Column id",
      "Choose",
    );
    for (const field of control.el.querySelectorAll("input, select")) field.setAttribute("aria-label", "Column");
    return followColumns(node, control.el, (keys) => {
      const value = node.config[widget.portId];
      control.render(typeof value === "string" ? value : "", keys);
    });
  }

  // Only the fields the template fills, since the choices show no other to
  // compare. A wired template is unknown until the run, so it offers them all.
  function createCompareFieldPicker(node: FlowNodeInstance): CompareFieldPicker {
    const control = createKeyControl(
      (value) => {
        node.config.compareField = value;
        deps.persistGraph();
      },
      "Field name",
      "Choose",
    );
    for (const field of control.el.querySelectorAll("input, select")) field.setAttribute("aria-label", "Compare field");
    const wired = (portId: string) => deps.sourceOf(node.id, portId) !== undefined;
    const stored = (key: string) => (typeof node.config[key] === "string" ? (node.config[key] as string) : "");
    let fields: SourceKey[] | undefined;

    function show(): void {
      const filled = placeholderNames(stored("template")).filter((name) => name !== "index");
      const offered = filled.flatMap((name) => fields?.filter(({ key }) => key === name) ?? [{ key: name, name }]);
      control.render(stored("compareField"), wired("template") ? fields : offered);
      const hidden = !wired("compare_to") || (!wired("template") && filled.length === 0);
      if (control.el.hidden === hidden) return;
      control.el.hidden = hidden;
      if (control.el.isConnected) deps.layoutChanged(node.id);
    }

    const columns = followColumns(node, control.el, (keys) => {
      fields = keys;
      show();
    });
    return {
      el: control.el,
      refresh() {
        show();
        columns.refresh();
      },
      fields: () => fields,
      show,
    };
  }

  // chart's config: its type, then the x and y columns, each picked the way
  // Get Field picks a key, from the columns of the rows wired into it, then
  // the level it marks.
  function createChartPicker(node: FlowNodeInstance): ColumnPicker {
    const row = el("div", "flow-chart-fields");
    const wrap = createNodeConfig(row);
    wrap.classList.add("flow-chart-config");
    const save = (key: string, value: string) => {
      node.config[key] = value;
      deps.persistGraph();
    };
    const stored = (key: string) => (typeof node.config[key] === "string" ? (node.config[key] as string) : "");
    const field = (label: string, control: HTMLElement) => {
      const { wrap } = createConfigRow(label);
      wrap.append(control);
      return wrap;
    };

    const typeSelect = createSelectControl(
      chartSpecFrom(node.config).type,
      CHART_TYPES.map((type) => ({ value: type, label: CHART_LABELS[type] })),
      (value) => save("chartType", value),
    );
    const axes = [
      {
        key: "x",
        label: "X axis",
        control: createKeyControl((value) => save("x", value), "Column", "Choose"),
      },
      {
        key: "y",
        label: "Y axis",
        control: createKeyControl((value) => save("y", value), "Column", "Choose"),
      },
    ];
    row.append(field("Chart", typeSelect), ...axes.map((axis) => field(axis.label, axis.control.el)));

    const level = el("input", "form-input nodrag");
    level.type = "text";
    level.inputMode = "decimal";
    level.placeholder = "None";
    level.setAttribute("aria-label", "Level");
    level.value = stored("level");
    level.addEventListener("change", () => {
      const typed = level.value.trim();
      if (Number.isFinite(Number(typed)) && typed !== stored("level")) save("level", typed);
      level.value = stored("level");
    });
    const levelRow = createConfigRow("Level", "Marks this value of Y with a dashed line.").wrap;
    levelRow.append(level);
    wrap.append(levelRow);

    return followColumns(node, wrap, (keys) => {
      for (const axis of axes) axis.control.render(stored(axis.key), keys);
    });
  }

  // generateImage's and generateVideo's config: the folder results go to, a
  // space folder or a library one (a read-write library keeps big binaries
  // out of a space's git history). The drag isn't consent: the first run
  // asks. Below it, the last result and what the run reported; a click on
  // the result previews its file.
  //
  // A wired folder hides only the target (`shows-result`): the result is the
  // run's, wherever it went.
  function createGenerationPicker(node: FlowNodeInstance): GenerationView {
    const target = createSpaceDropTarget("folder", "Drag the folder for results here", deps);
    target.setPath(typeof node.config.outputFolderPath === "string" ? node.config.outputFolderPath : "");
    // The card keeps its last result: only the next run reads the folder.
    clearsTo(node, target, () => delete node.config.outputFolderPath, false);
    target.onDrop((event) => {
      const path = readFolderDrop(event, target, true);
      if (path === undefined) return;
      node.config.outputFolderPath = path;
      target.setPath(path);
      deps.persistGraph();
    });

    // No port carries a video, so a clip is shown from the file its `path` names.
    const clip =
      node.type === "generateVideo"
        ? createResultClip("flow-node-video-result", deps.previewResult, deps.contextMenu, deps.viewContext)
        : undefined;
    const picture = document.createElement("img");
    picture.className = "flow-node-image-result";
    picture.alt = "The generated image";
    picture.hidden = true;
    // The picture is the run's copy; the preview shows the file it was saved
    // as. A press that drags the node is no click: the graph swallows it.
    let file: string | undefined;
    picture.addEventListener("click", () => {
      if (file) deps.previewResult(file);
    });
    const report = document.createElement("p");
    report.className = "flow-node-report nodrag";
    report.hidden = true;

    const wrap = createNodeConfig(...target.elements, clip?.el ?? picture, report);
    wrap.classList.add("shows-result");
    return {
      el: wrap,
      target: target.elements[0],
      show(outputs, lines) {
        const image = outputs?.image?.type === "image" ? imageUrl(outputs.image) : undefined;
        const path = outputs?.path?.type === "text" && outputs.path.value ? outputs.path.value : undefined;
        file = path && resultTreePath(deps.flowPath(), path);
        if (clip) clip.show(file);
        picture.hidden = !image;
        if (image) picture.src = image;
        else picture.removeAttribute("src");
        report.hidden = lines.length === 0;
        report.textContent = lines.join("\n");
      },
      dispose: () => clip?.dispose(),
    };
  }

  return {
    createDropzone,
    createLoadCanvasPicker,
    createVideoPicker,
    createAudioPicker,
    createLutFilePicker,
    createLoadTablePicker,
    createLoadRandomRowPicker,
    createLoadNotePicker,
    createWriteNotePicker,
    createOpenToSidePicker,
    createLoadTableRowsPicker,
    createClassPicker,
    createReferencePicker,
    createMakeObjectPicker,
    createTableShapePicker,
    createAddRowPicker,
    createUpdateRowPicker,
    createFolderPicker,
    createRowSelect: (node) => createRowSelect(node),
    createFolderSelect: (node) => createFolderSelect(node),
    createFolderDropPicker,
    createGenerationPicker,
    createGetFieldPicker,
    createColumnPicker,
    createCompareFieldPicker,
    createChartPicker,
    columnNames,
    createAppletPicker,
  };
}
