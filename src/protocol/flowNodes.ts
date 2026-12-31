import { ADD_ROW_NODE_TYPE, ADD_ROW_PATH_INPUT, addRowPorts } from "./addRowNode.ts";
import { ADJUST_KEY, type AdjustmentNodeType, adjustmentProblem, LUT_PATH_KEY } from "./adjustmentNodes.ts";
import { flowAgentOf } from "./agentSetup.ts";
import type { ModelSettingValue } from "./api.ts";
import { APPLET_NODE_TYPE, appletComputes, appletNodeConfig } from "./appletNode.ts";
import { IMAGE_ASPECT_RATIOS } from "./aspectRatio.ts";
import { EXPORT_QUALITY, EXPORT_TYPES, SAVE_IMAGE_FORMATS } from "./canvasExports.ts";
import { columnIdOf } from "./columnId.ts";
import {
  type CollectSlots,
  type FieldSlots,
  forEachEndCollect,
  type InputSlots,
  type ReferenceSlots,
  type SlotSpec,
  slotKeys,
  slotNumber,
  slotNumbers,
  type TextSlots,
  type VariableSlots,
} from "./flowSlots.ts";
import { breaksZone, FOR_EACH_PAIR_KEY, flowZones } from "./flowZones.ts";
import { heldByFolder, readFolderOfKey } from "./folderGrants.ts";
import { canvasPinInputs, goneCanvasPinName, LOAD_CANVAS_NODE_TYPE } from "./loadCanvasNode.ts";
import { classQueryPins, LOAD_CLASS_NODE_TYPE } from "./loadClassNode.ts";
import { MAKE_OBJECT_NODE_TYPE, makeObjectPorts } from "./makeObjectNode.ts";
import { MATCH_DOCUMENTS_NODE_TYPE } from "./matchDocumentsNode.ts";
import { MATCH_ROWS_LIMIT, MATCH_ROWS_MIN_SCORE, MATCH_ROWS_NODE_TYPE } from "./matchRowsNode.ts";
import { MATH_VARIABLES } from "./mathExpression.ts";
import { MEDIA_KIND_KEY, MEDIA_PORT, type MediaKinds, mediaKindOf } from "./mediaPins.ts";
import { formatAddressLink, isDeclaredAddress, isHiddenPath, resolveDeclaredPath } from "./relativeReference.ts";
import { MEDIA_FORMAT, RESOLVE_REFERENCES_NODE_TYPE, referenceKind, referenceSource } from "./resolveReferencesNode.ts";
import { dirnameOf, formatDeclaredPath, parseRootedPath } from "./rootedPath.ts";
import { IF_NAME_TAKEN, SAVE_IMAGE_NODE_TYPE, saveImageSettings } from "./savedMedia.ts";
import type {
  FlowCapabilityDeclaration,
  FlowGenerateImageCapability,
  FlowGenerateVideoCapability,
  FlowGraph,
  FlowNodeInstance,
  FlowPort,
  FlowPortType,
  FlowReadClassCapability,
  FlowReadColumnCapability,
  FlowReadDocumentsCapability,
  FlowReadFileCapability,
  FlowSendContextCapability,
  FlowUseAgentCapability,
  FlowWriteColumnCapability,
  FlowWriteDocumentCapability,
} from "./types.ts";
import { flowCapabilityKey } from "./types.ts";
import { UPDATE_ROW_NODE_TYPE, UPDATE_ROW_PATH_INPUT, updateRowPorts } from "./updateRowNode.ts";
import { VOLUME_KEYS, VOLUME_NODE_TYPE, volumeSettings } from "./volume.ts";
import { TABLE_SHAPE_KEYS, WRITE_TABLE_NODE_TYPE } from "./writeTableNode.ts";

/** Whether a node reads or writes the file its path names. */
export type WiredAccess = "read" | "write";

/** A generation into the folder a path names, asked as its own grant per
 * medium: it spends credits, so a write never covers it. */
export type GenerationUse = "generateImage" | "generateVideo";

type WiredPath = WiredAccess | GenerationUse | "class" | "documents" | "context";

/** Resolve References can ask for individual media files even when the
 * Flow has no wired path pins. */
export type WiredPin = WiredPath | "referenceMedia" | "textModel";

/** What a node does with the file its path names: reads or writes it,
 * generates into it, reads the rows of the Class it is or the documents
 * under the folder it is, or only shows it to the user who started the run,
 * which asks for nothing. */
export type PathUse = WiredAccess | GenerationUse | "class" | "documents" | "show";

/** Where a node puts the text it adds: before what it adds it to, or after. */
export type AffixMode = "prepend" | "append";

/** The input a wire brings a node's path on, in place of the path its config
 * holds from a drag: `path`, or a Generate node's `folder`. */
export interface FlowNodePathInput {
  portId: string;
  configKey: string;
  access: PathUse;
  // Whether the path may name a library's file; every other node takes the
  // space's alone.
  library?: true;
}

// Config-field metadata only — enough for the editor to render a plain
// inline control per field, not a full JSON-schema
// validator. "checkbox" fields store "true"/"false" text in config, same
// convention TableColumn's checkbox type already uses for cell values; an
// "integer" field stores a whole number as text too, as `intValue` reads it.
export type FlowNodeConfigFieldType = "text" | "checkbox" | "integer" | "select";

export interface FlowNodeConfigField {
  key: string;
  label: string;
  type: FlowNodeConfigFieldType;
  // One line for what the label leaves out, shown over the field.
  description?: string;
  // A select field's values in menu order. A blank one shows the first.
  options?: readonly string[];
  // What a menu calls each of those values, with a word on what it does, for
  // a field whose values aren't the words a user reads.
  optionLabels?: Readonly<Record<string, { label: string; detail?: string }>>;
  // The numbers an integer field takes, and the one a blank holds. Without it
  // any whole number, and a blank is 0.
  range?: { min: number; max: number; blank: number };
  // Whether the node reads the field at all, given its other settings. A card
  // hides one it doesn't.
  readWhen?: (config: Record<string, unknown>) => boolean;
  // A checkbox the card draws in an output's row, named `label` there. The
  // short name reads only beside its pin, so App mode and the review keep
  // the field's own label.
  beside?: { port: string; label: string };
}

// An input port that's also editable inline when nothing's wired into it —
// see docs/flow.md's "Ports and types" section. `portId` must name one of
// the type's own `inputs`; the fallback lives in `config[portId]`. The model
// pickers' lists come from the editor's model routes, never from here: this
// file stays isomorphic, no fetch().
export type FlowNodeInputWidgetType =
  "text" | "select" | "column" | "integer" | "textModel" | "imageModel" | "videoModel" | "checkbox";

export interface FlowNodeInputWidget {
  portId: string;
  type: FlowNodeInputWidgetType;
  // Seeded into a new node's config[portId] when the editor creates it; a
  // widget without one falls back to "", like an unconnected port with no
  // widget.
  defaultValue?: string;
  // A text widget's hint for what an empty field means.
  placeholder?: string;
  multiline?: true;
  range?: FlowNodeConfigField["range"];
  suffix?: string;
  // A select widget's values in menu order, "" for the blank one. They
  // guide the pick without limiting it: a wire may bring any other value.
  options?: readonly string[];
}

/** A node's `modelSettings` as a run sends them: each named value a setting
 * can hold, a string, number or switch, and nothing else. */
export function modelSettingValues(raw: unknown): Record<string, ModelSettingValue> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      ([name, value]) =>
        /^[A-Za-z0-9_]+$/.test(name) &&
        (typeof value === "string" ||
          typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value))),
    ),
  ) as Record<string, ModelSettingValue>;
}

/** A blank integer or a select without a blank option takes the default
 * shown on the card. An explicit zero still wins. */
export function blankAsDefault(type: string, portId: string, value: string): string {
  if (value !== "") return value;
  const widget = FLOW_NODE_REGISTRY[type]?.inputWidgets?.find((each) => each.portId === portId);
  return widget?.type === "integer" || (widget?.type === "select" && !widget.options?.includes(""))
    ? (widget.defaultValue ?? "")
    : "";
}

/** Whether a widget input holds what a new node starts with: its widget's
 * value, else empty, or unchecked for a checkbox, read as a run reads it. */
export function holdsNewNodeValue(type: string, portId: string, config: Record<string, unknown>): boolean {
  const widget = FLOW_NODE_REGISTRY[type]?.inputWidgets?.find((each) => each.portId === portId);
  if (!widget) return false;
  const value = blankAsDefault(type, portId, typeof config[portId] === "string" ? (config[portId] as string) : "");
  if (widget.type === "checkbox") return (value === "true") === (widget.defaultValue === "true");
  return value === (widget.defaultValue ?? "");
}

// The add-node menu's category order: dataflow, not alphabetical — the kinds
// of value a Flow reads and shapes, then generation, then the open document,
// and the Applet container last, where node editors put groups. A list rather
// than the registry's key order, so declaring a type never moves a category.
export const FLOW_NODE_CATEGORIES = [
  "Text",
  "Image",
  "Video",
  "Audio",
  "Adjustments",
  "Data",
  "AI",
  "Editor",
  "Applets",
] as const;

export type FlowNodeCategory = (typeof FLOW_NODE_CATEGORIES)[number];

/** What only a user gives a run, including a choice from a list. */
export type UserNeed = "pickedImage" | "document" | "window" | "choice";

/** One built-in node type's metadata — pure data; running it is
 * flowExecutors.ts's job. `capabilityFor` is what lets a Flow's capability
 * set be *derived* rather than hand-authored; most node types return
 * undefined. */
export interface FlowNodeTypeDefinition {
  type: string;
  label: string;
  // One line on what the node gives, shown over its title and its add-node
  // row. It is the first line of the type's docs/flow.md entry, which
  // flowNodeDocs.test.ts holds it to.
  description: string;
  // Groups the type in the editor's add-node menu — display-only, never
  // serialized (a node instance stores only `type`).
  category: FlowNodeCategory;
  // The type works in a Flow that holds it, though no menu offers it and no
  // doc lists it: a clip or a sound it changes only plays on the cards.
  // `unlistedKeys` are config keys of a listed type that lead there too, which
  // an editor never sets.
  unlisted?: true;
  unlistedKeys?: readonly string[];
  // Shown in the inspector's Info tab; changed only when the user agrees to
  // it. No compatibility check reads it.
  version: string;
  inputs: FlowPort[];
  outputs: FlowPort[];
  // Ports the node's config shapes, so a run and the graph type edges
  // without reading a file: those a file gives, an Applet's manifest or a
  // Table's columns, from what the config keeps of it, where `inputs` and
  // `outputs` stay empty; or a type's own, retyped by a setting, where they
  // list the ports as a new node has them.
  portsFrom?: (config: Record<string, unknown>) => { inputs: FlowPort[]; outputs: FlowPort[] };
  // The kinds its `media` pins can carry, as `config.mediaKind` says. Until a
  // wire joins either, an editor lets the first one set it.
  mediaKinds?: MediaKinds;
  // The name a wire's missing pin goes by, where the config recorded one;
  // undefined shows the pin's id.
  missingPinLabel?: (config: Record<string, unknown>, portId: string) => string | undefined;
  // Every numbered pin is a real port. The group decides which rows
  // appear together without renumbering any wires.
  slotGroups?: readonly SlotSpec[];
  // Frame pins among `inputs`, by frame. An editor shows one while the picked
  // model takes that frame and the node hasn't removed it, which
  // `config.removedFrames` lists; a wired one always shows, and a run reads it.
  framePorts?: Record<FrameKind, string>;
  configFields: FlowNodeConfigField[];
  // Every key the type's config can hold but its widget inputs' fallbacks,
  // which sit under their port ids: configFields' keys, and those a picker,
  // a drag or the card writes. A key is a wire identifier, as a port id is,
  // and docs/flow.md's Config lines are checked against this list.
  configKeys: string[];
  // Why a run would fail the node over what one of those keys holds, which an
  // editor says before any run.
  settingProblem?: (config: Record<string, unknown>) => { field: string; message: string } | undefined;
  inputWidgets?: FlowNodeInputWidget[];
  // `wired` is the node's outputs that have a wire, where the caller knows
  // the graph: a type whose need depends on what it hands on reads it.
  // Without it, the most the node may need is derived. Read through
  // nodeCapabilities, since a type may declare several.
  capabilityFor?: (
    config: Record<string, unknown>,
    wired?: ReadonlySet<string>,
  ) => FlowCapabilityDeclaration | FlowCapabilityDeclaration[] | undefined;
  // What the declared path must supply before the run can start. A folder
  // picker reads its chosen child under the folder's grant.
  dependency?:
    | "table"
    | "class"
    | "folder"
    | "references"
    | "note"
    | "newNote"
    | "folderNote"
    | "picture"
    | "canvas"
    | "folderImage"
    | "video"
    | "audio"
    | "lut"
    | "prompt";
  // The node's path may also arrive on a wire: `inputs` holds the pin, and
  // a wired value wins over `config[configKey]`. The capability it asks for
  // is not derived from config but asked at run time, per resolved path.
  pathInput?: FlowNodePathInput;
  // What a run of the node needs that only a user gives, by its config and
  // the inputs that have a wire. A run with no one present fails the node,
  // so a caller can know before it starts.
  needsUser?: (config: Record<string, unknown>, wiredInputs: ReadonlySet<string>) => UserNeed | undefined;
  // An input whose wired path sends the files around it with the node's
  // model call (docs/protocol.md, Context of a path), asked for per scope at
  // run time. While it has a wire the node never reuses a result.
  contextPort?: string;
  // A Prepend/Append menu in this input's row, kept as `config.affixMode`.
  // `fallback` is what a blank or unknown one means, to a run and an editor
  // alike; `whileWired` shows the menu only while the input has a wire.
  affix?: { portId: string; fallback: AffixMode; whileWired?: true };
  // A toolkit button: each instance is one when the flow is a toolkit, and a
  // click starts there (flowActions.ts). Part of the type, never the
  // instance, so no saved graph can promote a node to a button.
  action?: boolean;
  // A Generate of a node this one feeds may hand back its earlier result;
  // a Run never does. "found": the type finds its own results by inputs and
  // take, its newest when held and a new take otherwise. "remembered": a
  // host that remembers runs keeps the last result. A host offers Generate
  // by this flag, never by type name.
  reuse?: "found" | "remembered";
  // The node only computes or reads files, so an editor may refresh it
  // unprompted, on an edit (docs/protocol.md, Execution). Never set on a type
  // that calls a service, modifies a file or acts on the editor: without it a
  // node waits for a run.
  live?: true;
  // In a For Each zone the node runs for the items in list order, though they
  // go side by side: for a type whose result depends on which ran first, as a
  // numbered file's name does.
  inOrder?: true;
  // A config value an editor moves on once a run it started has run the
  // node, to what `next` gives; undefined leaves it. A run started anywhere
  // else moves nothing (docs/protocol.md, Execution).
  afterRun?: { key: string; next: (config: Record<string, unknown>) => string | undefined };
  // Extra add-node search terms beyond the label and type string, which
  // always match — for words someone would search that the label lacks
  // (e.g. "ai"/"llm" for generateText). Display-only, like `category`.
  keywords?: string[];
  // The output that passes on the node's own `config[id]` unchanged, the
  // value a user types or picks. Exposing it makes a form field and a run
  // input, not a result: shown as a result it could only echo the form. A
  // wire into one of `fieldInputs` stands in for that value, and the output
  // is then a result.
  fieldOutput?: string;
  fieldInputs?: readonly string[];
}

// A built-in port is named once: its id, lowercase snake_case, is also the
// label its pin shows, so the two never drift apart. A description goes only
// where the pin's name, its node and its field leave out something a user
// wiring it would get wrong. A tooltip on every pin is one nobody reads.
function builtInPort(id: string, type: FlowPortType, description?: string): FlowPort {
  return { id, type, label: id, ...(description ? { description } : {}) };
}

function textPort(id: string, description?: string): FlowPort {
  return builtInPort(id, "text", description);
}

function imagePort(id: string, description?: string): FlowPort {
  return builtInPort(id, "image", description);
}

function booleanPort(id: string, description?: string): FlowPort {
  return builtInPort(id, "boolean", description);
}

function objectPort(id: string, description?: string): FlowPort {
  return builtInPort(id, "object", description);
}

// What a Generate node's call used and got, as one flat record a log can
// take whole or a field at a time (docs/flow.md). Flat, since Add Row
// refuses a list or record in a field.
function detailsPort(fields: readonly string[]): FlowPort {
  return { ...objectPort("details", "What the call used and got, such as its model."), fields };
}

const TEXT_DETAILS = ["model", "effort"] as const;
const IMAGE_DETAILS = [
  "model",
  "take",
  "seed",
  "aspect_ratio",
  "resolution",
  "reused",
  "cost",
  "cost_unit",
  "path",
] as const;
const VIDEO_DETAILS = [
  "model",
  "take",
  "aspect_ratio",
  "resolution",
  "duration",
  "reused",
  "cost",
  "cost_unit",
  "path",
] as const;

function numberPort(id: string, description?: string): FlowPort {
  return builtInPort(id, "number", description);
}

function videoPort(id: string, description?: string): FlowPort {
  return builtInPort(id, "video", description);
}

function audioPort(id: string, description?: string): FlowPort {
  return builtInPort(id, "audio", description);
}

// One media pin in and one out, of the kind the node's setting says.
function mediaPins(kinds: MediaKinds): Pick<FlowNodeTypeDefinition, "inputs" | "outputs" | "portsFrom" | "mediaKinds"> {
  const portsFrom = (config: Record<string, unknown>) => {
    const pin = builtInPort(MEDIA_PORT, mediaKindOf(kinds, config));
    return { inputs: [pin], outputs: [pin] };
  };
  return { ...portsFrom({}), portsFrom, mediaKinds: kinds };
}

function promptPort(id: string, description?: string): FlowPort {
  return builtInPort(id, "prompt", description);
}

function configString(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  return typeof value === "string" ? value : "";
}

// A path pin is optional and comes first: the node's target, ahead of the
// values it takes. It is `path`, or `folder` on a Generate node, whose
// `path` output is the result and whose `folder` output hands the pin's
// folder on: the pair beside the box share a name, as a loader's do. Match
// Documents' is `folder` too, as Parent Folder's output that feeds it is.
const PATH_PORT = "path";
const FOLDER_PORT = "folder";

function withPathInput(
  definition: FlowNodeTypeDefinition,
  configKey: string,
  access: PathUse,
  pathDescription?: string,
  library?: true,
  portId = PATH_PORT,
): FlowNodeTypeDefinition {
  return {
    ...definition,
    inputs: [{ ...textPort(portId, pathDescription), required: false }, ...definition.inputs],
    pathInput: { portId, configKey, access, ...(library ? { library } : {}) },
  };
}

function slotInput(spec: InputSlots, slot: number): FlowPort {
  const id = spec.portId(slot);
  switch (spec.kind) {
    case "variable":
      return textPort(id, "The value for each {{name}} placeholder of this row's name.");
    case "text":
    case "collect":
      return textPort(id);
    case "image":
    case "video":
      return {
        ...builtInPort(
          id,
          spec.kind,
          `The prompt can name it as @${id}, counted after any ${spec.kind}s the prompt brings.`,
        ),
        required: false,
      };
  }
}

function collectOutputs(spec: CollectSlots, config: Record<string, unknown>): FlowPort[] {
  return slotNumbers(spec).map((slot) => {
    const id = spec.outputId(slot);
    const description = `Every finished item's ${spec.portId(slot)},`;
    switch (forEachEndCollect(spec, config, slot)) {
      case "join":
        return textPort(id, `${description} end to end.`);
      case "sum":
        return numberPort(id, `${description} added up.`);
      case "last":
        return textPort(id, `The last finished item's ${spec.portId(slot)}.`);
      default:
        return objectPort(id, `${description} in item order.`);
    }
  });
}

// Expand groups in place to keep port order. Text fallbacks belong to
// widgets and must stay out of the separate list of custom config keys.
function withSlots({
  inputs,
  outputs,
  configKeys,
  inputWidgets,
  ...definition
}: Omit<FlowNodeTypeDefinition, "inputs" | "outputs" | "slotGroups" | "portsFrom"> & {
  inputs: (FlowPort | InputSlots)[];
  outputs: (FlowPort | FieldSlots)[];
}): FlowNodeTypeDefinition {
  const slotGroups: SlotSpec[] = [];
  const widgets: FlowNodeInputWidget[] = [];
  const expandedInputs = inputs.flatMap((entry) => {
    if ("id" in entry) return [entry];
    slotGroups.push(entry);
    return slotNumbers(entry).map((slot) => {
      const port = slotInput(entry, slot);
      if (entry.kind === "text") widgets.push({ portId: port.id, type: "text" });
      return port;
    });
  });
  const expandedOutputs = outputs.flatMap((entry) => {
    if ("id" in entry) return [entry];
    slotGroups.push(entry);
    return slotNumbers(entry).map((slot) => textPort(entry.portId(slot)));
  });
  const keys = slotGroups.flatMap((group) => [
    group.slotsKey,
    ...slotNumbers(group).flatMap((slot) => (group.kind === "text" ? [] : slotKeys(group, slot))),
  ]);
  const paired = slotGroups.filter((group) => group.kind === "collect");
  const portsFrom = (config: Record<string, unknown>) => ({
    inputs: expandedInputs,
    outputs: [...expandedOutputs, ...paired.flatMap((group) => collectOutputs(group, config))],
  });
  return {
    ...definition,
    ...portsFrom({}),
    ...(paired.length ? { portsFrom } : {}),
    slotGroups,
    configKeys: [...configKeys, ...keys],
    ...(widgets.length || inputWidgets ? { inputWidgets: [...widgets, ...(inputWidgets ?? [])] } : {}),
  };
}

// The frames a video model may take, first and last, by the words the
// model support file and a node's config use for them.
export const FRAME_KINDS = ["start", "end"] as const;
export type FrameKind = (typeof FRAME_KINDS)[number];

// The Generate nodes' reference images: real ports up to the most any model
// takes in the host's model support file, shown one "+" at a time and none
// at first. A port's id is also the mention a prompt names it by, `@image_2`,
// counted after the images a prompt brings.
export const IMAGE_REFERENCES_MAX = 30;

export const IMAGE_REFERENCE_SLOTS: ReferenceSlots = {
  kind: "image",
  slotsKey: "imageSlots",
  max: IMAGE_REFERENCES_MAX,
  floor: 0,
  portId: (slot) => `image_${slot}`,
};

// Generate Video's reference clips, as its reference images are: up to the
// most any model takes in the model support file, one "+" at a time and none
// at first, each named in a prompt by its id, `@video_2`.
export const VIDEO_REFERENCES_MAX = 10;
export const AUDIO_REFERENCES_MAX = 10;

export const VIDEO_REFERENCE_SLOTS: ReferenceSlots = {
  kind: "video",
  slotsKey: "videoSlots",
  max: VIDEO_REFERENCES_MAX,
  floor: 0,
  portId: (slot) => `video_${slot}`,
};

// Shared by loadRow and loadRandomRow, so a graph can swap one for the other.
const ROW_OUTPUTS: FlowPort[] = [
  textPort("selected", "The row's first-column value."),
  objectPort("row", "The whole row, keyed by column id."),
  textPort("path"),
];

/** Reads a table and exposes one selected row — outputs in
 * docs/flow.md's "loadRow" section. `tablePath` and `selectedValue`
 * are deliberately not `configFields`: the editor renders them as one picker,
 * since changing the table repopulates the row dropdown.
 *
 * The editor relabels `selected` live to the table's first-column name; only
 * the pin's text changes, never the id saved edges reference. */
const loadRow: FlowNodeTypeDefinition = {
  type: "loadRow",
  // "Load" as for every loader here: a persisted space path behind a readFile
  // grant, re-read on every Run, not a one-time read. No "Table": beside
  // "Load Random Row", "Random" is what tells the two apart.
  label: "Load Row",
  description: "One row of a Table, picked on the node.",
  category: "Data",
  keywords: ["table", "csv", "spreadsheet", "row"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: ROW_OUTPUTS,
  configFields: [],
  configKeys: ["tablePath", "selectedValue"],
  dependency: "table",
  capabilityFor: (config) => {
    const path = configString(config, "tablePath");
    return path ? { type: "readFile", path } : undefined;
  },
};

/** `loadRow` with the row picked at random every Run, weighted by an
 * optional `integer` column — weighting and the uniform fallback are in
 * docs/flow.md's "loadRandomRow" section. The weight picker lists
 * only `integer` columns. Outputs match `loadRow`'s exactly, so a graph can
 * swap one node for the other without touching anything downstream. */
const loadRandomRow = withPathInput(
  {
    type: "loadRandomRow",
    label: "Load Random Row",
    description: "A row of a Table, picked at random on every run.",
    category: "Data",
    keywords: ["table", "csv", "spreadsheet", "row", "random", "weight", "weighted", "shuffle"],
    version: "1.0",
    live: true,
    inputs: [],
    // The editor relabels "selected" live to the table's first-column name,
    // as it does for loadRow.
    outputs: ROW_OUTPUTS,
    configFields: [],
    configKeys: ["tablePath", "weightColumn"],
    dependency: "table",
    capabilityFor: (config) => {
      const path = configString(config, "tablePath");
      return path ? { type: "readFile", path } : undefined;
    },
  },
  "tablePath",
  "read",
);

/** Every row of a table as one `object` output: a list of records keyed by
 * column id, the shape Load Row's `row` has, so one Get Field reads either. */
const loadTableRows = withPathInput(
  {
    type: "loadTableRows",
    label: "Load Table",
    description: "Every row of a Table.",
    category: "Data",
    keywords: ["csv", "spreadsheet", "rows", "all", "data"],
    version: "1.0",
    live: true,
    inputs: [],
    outputs: [objectPort("rows", "Every row, each keyed by column id."), textPort("path")],
    configFields: [],
    configKeys: ["tablePath"],
    dependency: "table",
    capabilityFor: (config) => {
      const path = configString(config, "tablePath");
      return path ? { type: "readFile", path } : undefined;
    },
  },
  "tablePath",
  "read",
);

/** A Class's rows, narrowed by the node's own filter lines, sorted and cut
 * to a limit, each a record of text keyed by property (loadClassNode.ts).
 * A Class with no match hands on empties, never an error. Each line adds a
 * pin from `portsFrom`, after the ones a new node has. */
const loadClassBase = withPathInput(
  {
    type: LOAD_CLASS_NODE_TYPE,
    label: "Load Class",
    description: "A Class's rows, narrowed, sorted and cut to a limit.",
    category: "Data",
    keywords: ["query", "filter", "notes", "frontmatter", "properties", "sort", "limit", "rows"],
    version: "1.0",
    live: true,
    inputs: [],
    outputs: [
      objectPort("rows", "The rows kept, each keyed by property."),
      objectPort("row", "The first row kept."),
      textPort("path", "The first row's file."),
      numberPort("count", "How many rows matched, before the limit."),
    ],
    configFields: [],
    configKeys: ["classPath", "filters", "sortBy", "sortOrder", "limit"],
    dependency: "class",
    capabilityFor: (config) => {
      const path = configString(config, "classPath");
      return path ? { type: "readClass", path } : undefined;
    },
  },
  "classPath",
  "class",
);
const loadClass: FlowNodeTypeDefinition = {
  ...loadClassBase,
  portsFrom: (config) => ({
    inputs: [...loadClassBase.inputs, ...classQueryPins(config)],
    outputs: loadClassBase.outputs,
  }),
};

const matchRows: FlowNodeTypeDefinition = {
  type: MATCH_ROWS_NODE_TYPE,
  label: "Match Rows",
  description: "Rows ranked by how closely a column matches the text.",
  category: "Data",
  keywords: ["search", "find", "lookup", "fuzzy", "similarity", "translation memory", "score", "filter"],
  version: "1.0",
  live: true,
  inputs: [
    objectPort("rows", "A list of rows, such as Load Table's."),
    textPort("text", "The text to look for."),
    textPort("column", "The id of the column to search."),
    numberPort("min_score", "Minimum similarity, from 0 to 100. Use 100 for exact matches."),
    numberPort("limit", "Maximum number of rows to return."),
  ],
  outputs: [
    objectPort("rows", "Matching rows with match_score, highest first, up to the limit."),
    objectPort("top_row", "The best match with its match_score, or an empty object."),
    numberPort("top_score", "Score of the best match, or 0."),
    numberPort("count", "How many rows matched, before the limit."),
  ],
  configFields: [],
  configKeys: [],
  inputWidgets: [
    { portId: "text", type: "text", placeholder: "Text to match" },
    { portId: "column", type: "column", placeholder: "Column id" },
    {
      portId: "min_score",
      type: "integer",
      defaultValue: String(MATCH_ROWS_MIN_SCORE),
      range: { min: 0, max: 100, blank: MATCH_ROWS_MIN_SCORE },
      suffix: "%",
    },
    {
      portId: "limit",
      type: "integer",
      defaultValue: String(MATCH_ROWS_LIMIT),
      range: { min: 1, max: Number.MAX_SAFE_INTEGER, blank: MATCH_ROWS_LIMIT },
    },
  ],
};

/** The documents under a folder a text names (matchDocumentsNode.ts),
 * subfolders included. The grant is a read of every document there, not
 * of their names alone, so reading a document's own aliases later asks for
 * nothing new. The match runs on the host, so a name the text doesn't use
 * never reaches the run. */
const matchDocuments = withPathInput(
  {
    type: MATCH_DOCUMENTS_NODE_TYPE,
    label: "Match Documents",
    description: "The documents a text names, matched by name in a folder.",
    category: "Data",
    keywords: ["glossary", "names", "aliases", "mentions", "characters", "world", "find", "lookup", "screenplay"],
    version: "1.0",
    live: true,
    inputs: [textPort("text")],
    outputs: [
      objectPort("documents", "One entry per document, in the order the text first names them."),
      numberPort("count"),
    ],
    configFields: [],
    configKeys: ["folderPath"],
    inputWidgets: [{ portId: "text", type: "text", placeholder: "A text that names them" }],
    dependency: "folder",
    capabilityFor: (config) => {
      const path = configString(config, "folderPath");
      return path ? { type: "readDocuments", path } : undefined;
    },
  },
  "folderPath",
  "documents",
  "The folder whose documents are matched, subfolders included.",
  undefined,
  FOLDER_PORT,
);

const resolveReferences: FlowNodeTypeDefinition = {
  type: RESOLVE_REFERENCES_NODE_TYPE,
  label: "Resolve References",
  description: "The media and notes of the entities a text names, with chosen variants, in one prompt.",
  category: "Data",
  keywords: [
    "world",
    "scene",
    "characters",
    "images",
    "audio",
    "video",
    "ledger",
    "entities",
    "variants",
    "class",
    "folder",
    "match",
    "filter",
    "children",
    "path",
    "attach",
  ],
  version: "1.0",
  live: true,
  inputs: [
    textPort("text", "Match names in this text only. A media path from the root becomes its file's label."),
    {
      ...textPort(
        "template",
        "Whole prompt, including {{entities}} and {{prompt}}. Its media paths become labels too. Right-click the unwired pin for the default. Type {{ in Text for more fields.",
      ),
      required: false,
    },
    textPort(
      "format",
      "How each entity is listed in {{entities}}, on one line if this starts with {{name}}. {{## Prompt}} is its note's Prompt section, or its media if it has none. Type {{ for more fields, like {{filename}}.",
    ),
  ],
  outputs: [
    promptPort("prompt", "The filled template with its numbered images, audio and video."),
    objectPort(
      "media",
      "One record per distinct media file, in prompt order: paths in the text, then the template, then each entity's and its variants'.",
    ),
    objectPort("notes", "One record per entity with its note and its chosen variants."),
  ],
  configFields: [],
  configKeys: ["folderPath", "classPath", "includeChildren", "filters", "sortBy", "sortOrder", "limit"],
  inputWidgets: [
    { portId: "text", type: "text", placeholder: "Text to match" },
    { portId: "format", type: "text", defaultValue: MEDIA_FORMAT, placeholder: MEDIA_FORMAT },
  ],
  portsFrom(config) {
    const [text, ...templates] = resolveReferences.inputs;
    const filters = config.includeChildren === true ? classQueryPins(config) : [];
    return { inputs: [text, ...filters, ...templates], outputs: resolveReferences.outputs };
  },
  dependency: "references",
  capabilityFor: referenceSource,
};

/** Draws its rows as a chart, and passes them through as the Show nodes do.
 * Its config is a ChartSpec (types.ts); the editor renders it as pickers over
 * the wired rows' columns rather than as configFields. */
const chart: FlowNodeTypeDefinition = {
  type: "chart",
  label: "Chart",
  description: "Rows, drawn as a chart.",
  category: "Data",
  keywords: ["plot", "graph", "bar", "line", "points", "scatter", "visualize", "visualise", "display"],
  version: "1.0",
  live: true,
  inputs: [objectPort("rows", "A list of rows, such as Load Table's.")],
  outputs: [objectPort("rows")],
  configFields: [],
  configKeys: ["chartType", "x", "y", "level"],
};

/** An Applet from the space, run in a sandboxed frame in the graph. Its
 * ports are its file's, so they live in its config. It declares no
 * capability and is live, since it reaches nothing its wires don't bring:
 * it gives what it last reported, or what its function returns for its
 * inputs. A placed node shows its Applet's own description. */
const applet: FlowNodeTypeDefinition = {
  type: APPLET_NODE_TYPE,
  label: "Applet",
  description: "An Applet from the space, running in the node.",
  category: "Applets",
  keywords: ["html", "custom", "widget", "view", "3d", "stage"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [],
  portsFrom: (config) => appletNodeConfig(config).ports ?? { inputs: [], outputs: [] },
  needsUser: (config) => (appletComputes(appletNodeConfig(config).ports) ? "window" : undefined),
  configFields: [],
  configKeys: ["appletPath", "appletHash", "ports", "state", "outputs"],
};

/** A Table's columns as pins, and the object they make (makeObjectNode.ts).
 * The Table dragged in only gives the pins, so a run never reads it and
 * asks for nothing. Its pins come from `portsFrom`, since they are the
 * Table's. */
const makeObject: FlowNodeTypeDefinition = {
  type: MAKE_OBJECT_NODE_TYPE,
  label: "Make Object",
  description: "Fields, as one object.",
  category: "Data",
  keywords: ["row", "record", "fields", "columns", "table", "json", "build", "compose", "construct"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [],
  portsFrom: makeObjectPorts,
  configFields: [],
  configKeys: ["tablePath", "columns", "values"],
};

/** Adds a row to a Table (addRowNode.ts): the one dragged in, or the one a
 * wired path names. Its row comes on one object input, and the Table dragged
 * in gives a pin per column beside it, so all its pins come from
 * `portsFrom`. */
const addRow: FlowNodeTypeDefinition = {
  type: ADD_ROW_NODE_TYPE,
  label: "Add Row",
  description: "One row, added to a Table.",
  category: "Data",
  keywords: ["append", "insert", "log", "record", "save", "store", "write", "table", "csv", "spreadsheet"],
  version: "1.0",
  inputs: [],
  outputs: [],
  portsFrom: addRowPorts,
  pathInput: { portId: ADD_ROW_PATH_INPUT, configKey: "tablePath", access: "write" },
  configFields: [],
  configKeys: ["tablePath", "columns", "values"],
  dependency: "table",
  capabilityFor: (config) => {
    const path = configString(config, "tablePath");
    return path ? { type: "writeDocument", path } : undefined;
  },
};

/** Changes one row of a Table (updateRowNode.ts), the one dragged in or the
 * one a wired path names: the row wired in, by its id or its place when read
 * from that Table, else by every field. Add Row's pins, with the values on
 * `values` and the row to change on `row`. */
const updateRow: FlowNodeTypeDefinition = {
  type: UPDATE_ROW_NODE_TYPE,
  label: "Update Row",
  description: "One row of a Table, changed.",
  category: "Data",
  keywords: ["edit", "change", "set", "modify", "fill", "cell", "write", "save", "table", "csv", "spreadsheet"],
  version: "1.0",
  inputs: [],
  outputs: [],
  portsFrom: updateRowPorts,
  pathInput: { portId: UPDATE_ROW_PATH_INPUT, configKey: "tablePath", access: "write" },
  configFields: [
    {
      key: "onlyUnchanged",
      label: "Only write unchanged rows",
      type: "checkbox",
      description: "Leave a row alone if it changed after the run read it.",
    },
  ],
  configKeys: ["tablePath", "columns", "values", "onlyUnchanged"],
  dependency: "table",
  capabilityFor: (config) => {
    const path = configString(config, "tablePath");
    return path ? { type: "writeDocument", path } : undefined;
  },
};

/** Writes rows as a Table in a folder (writeTableNode.ts), shaped as the
 * Table dragged onto it was when an editor last read it: its columns, layout
 * and cards, kept in the config so a run never reads that Table. The folder
 * is dragged in or named by a wire, and its grant covers every Table written
 * directly in it, as Write Folder Note's covers its notes. */
const writeTable = withPathInput(
  {
    type: WRITE_TABLE_NODE_TYPE,
    label: "Write Table",
    description: "Rows, written as a Table in a folder.",
    category: "Data",
    keywords: ["save", "store", "new", "create", "rows", "csv", "spreadsheet", "file", "output", "folder"],
    version: "1.0",
    inputs: [
      textPort("name", "One file name, never a path, so the Table stays in the folder. .table.html is added."),
      objectPort("rows", "A list of rows, each keyed by column id, such as Generate Objects' objects."),
    ],
    outputs: [textPort("path", "The Table written. A node wired from it runs after the write.")],
    configFields: [],
    configKeys: ["folderPath", "tablePath", ...TABLE_SHAPE_KEYS],
    inputWidgets: [{ portId: "name", type: "text" }],
    dependency: "folder",
    capabilityFor: (config) => {
      const path = configString(config, "folderPath");
      return path ? { type: "writeDocument", path } : undefined;
    },
  },
  "folderPath",
  "write",
);

// Write Note's and Add to Note's: a write of the note dragged in.
function noteWriteCapability(config: Record<string, unknown>): FlowCapabilityDeclaration | undefined {
  const path = configString(config, "notePath");
  return path ? { type: "writeDocument", path } : undefined;
}

/** Writes its `text` over a Markdown note — the whole file, frontmatter
 * included, as an Applet's `writeNote` did. The note is dragged in from the
 * tree or named by a path on a wire, which is asked for per file at run
 * time (`wiredCapability`). Its `path` output is what lets a Button, or a
 * node that reads the note back, depend on the write. */
const writeNote = withPathInput(
  {
    type: "writeNote",
    label: "Write Note",
    description: "A text, written over a Markdown note.",
    category: "Text",
    keywords: ["save", "store", "markdown", "md", "file", "output"],
    version: "1.0",
    inputs: [textPort("text", "The note's whole new text, frontmatter included.")],
    outputs: [textPort("path", "A node wired from it runs after the write.")],
    configFields: [],
    configKeys: ["notePath"],
    dependency: "newNote",
    capabilityFor: noteWriteCapability,
  },
  "notePath",
  "write",
);

/** Adds its `text` to a Markdown note, at the end or where the body starts,
 * as `affixMode` says. The host finds the place and writes under one lock,
 * so the grant is the write alone: the Flow never reads the note. */
const addToNote = withPathInput(
  {
    type: "addToNote",
    label: "Add to Note",
    description: "A text, added to a Markdown note.",
    category: "Text",
    keywords: ["append", "prepend", "insert", "log", "journal", "markdown", "md", "file"],
    version: "1.0",
    inputs: [textPort("text", "Starts on a new line and is added as it is, so a list item brings its own dash.")],
    outputs: [textPort("path", "A node wired from it runs after the write.")],
    configFields: [],
    configKeys: ["notePath", "affixMode"],
    affix: { portId: "text", fallback: "append" },
    dependency: "note",
    capabilityFor: noteWriteCapability,
  },
  "notePath",
  "write",
);

/** Writes its `text` as the note `name` names in a folder: over a note of
 * that name, or a new one. The folder is dragged in or named by a wire, and
 * either way its grant is the folder, which covers every note written
 * directly in it, so a toolkit writing a note per scene is asked once. */
const writeFolderNote = withPathInput(
  {
    type: "writeFolderNote",
    label: "Write Folder Note",
    description: "A text, written as a note in a folder.",
    category: "Text",
    keywords: ["save", "store", "new", "create", "markdown", "md", "file", "output", "folder"],
    version: "1.0",
    inputs: [
      textPort("name", "One file name, never a path, so the note stays in the folder. .md is added."),
      textPort("text", "The note's whole new text, frontmatter included."),
    ],
    outputs: [textPort("path", "The note written. A node wired from it runs after the write.")],
    configFields: [],
    configKeys: ["folderPath"],
    inputWidgets: [{ portId: "name", type: "text" }],
    dependency: "folder",
    capabilityFor: (config) => {
      const path = configString(config, "folderPath");
      return path ? { type: "writeDocument", path } : undefined;
    },
  },
  "folderPath",
  "write",
);

// Shared by loadNote, loadFolderNote and currentDocument.
const NOTE_OUTPUTS: FlowPort[] = [
  textPort("title"),
  objectPort("properties", "The frontmatter, parsed: {} when it is missing or invalid."),
  textPort("body", "The text, without the frontmatter or title heading."),
  textPort("raw", "The whole file, as written."),
];

/** Reads a markdown note — outputs in docs/flow.md's "loadNote"
 * section. Scoped to `.md` although `/api/flow/read` returns any file's
 * raw text, since an applet's source is rarely what a prompt wants. The drop
 * target rejects anything else, and the executor re-checks at Run time in
 * case the path changed since. */
const loadNote = withPathInput(
  {
    type: "loadNote",
    label: "Load Note",
    description: "A Markdown note.",
    category: "Text",
    keywords: ["markdown", "md", "file"],
    version: "1.0",
    live: true,
    inputs: [],
    outputs: [...NOTE_OUTPUTS, textPort("path")],
    configFields: [],
    configKeys: ["notePath"],
    dependency: "note",
    capabilityFor: (config) => {
      const path = configString(config, "notePath");
      return path ? { type: "readFile", path } : undefined;
    },
  },
  "notePath",
  "read",
);

/** `loadNote` with the note picked from a dropped folder's dropdown. The
 * capability is the folder, deliberately not `notePath`: keying on the
 * selected note would re-prompt on every pick. One grant covers every child,
 * present or future (docs/protocol.md's "Capabilities and grants" section).
 *
 * Listing the folder needs no grant, since the tree is already visible. Has
 * its own executor: the capability checked is the folder, the file read is
 * `notePath`. */
const loadFolderNote: FlowNodeTypeDefinition = {
  type: "loadFolderNote",
  label: "Load Folder Note",
  description: "A note, picked from a folder.",
  category: "Text",
  keywords: ["markdown", "pick", "dropdown", "scene", "folder"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [...NOTE_OUTPUTS, textPort("path", "The picked note, not its folder.")],
  configFields: [],
  configKeys: ["folderPath", "notePath"],
  dependency: "folderNote",
  capabilityFor: (config) => {
    const path = configString(config, "folderPath");
    return path ? { type: "readFile", path } : undefined;
  },
};

// Shared by loadImage and loadFolderImage.
const IMAGE_OUTPUTS: FlowPort[] = [
  imagePort("image"),
  textPort("name", "The file name, without its extension."),
  numberPort("width"),
  numberPort("height"),
  textPort("aspect_ratio", "The nearest common ratio, such as 16:9 or 9:16."),
];

/** Loads one image. An OS pick or drop needs no capability and persists
 * nothing; a tree drag stores `imagePath`, read fresh every Run behind a
 * grant (docs/flow.md's "loadImage" section). That path may name a
 * library's file, read under the same `readFile` as a space path.
 *
 * Every other picker but Load Video's refuses a non-space path: what sits
 * below its read (a Table's parse, a folder listing, a note's privacy check)
 * resolves space paths only. */
const loadImage = withPathInput(
  {
    type: "loadImage",
    // Renaming a type breaks saved graphs: one naming a type the registry
    // lacks drops that node and its edges silently, and no migration step
    // exists to catch it.
    label: "Load Image",
    description: "One raster image, or a canvas's flattened image.",
    category: "Image",
    keywords: ["photo", "picture", "upload", "file"],
    version: "1.0",
    live: true,
    inputs: [],
    outputs: [...IMAGE_OUTPUTS, textPort("path", "Blank for an image picked from the computer.")],
    // Optional gives nothing at all when no image is picked, rather than
    // failing, so a Generate it feeds sends no image on that port.
    configFields: [
      {
        key: "optional",
        label: "Optional",
        type: "checkbox",
        description: "With nothing picked, gives no outputs instead of failing.",
      },
    ],
    configKeys: ["imagePath", "optional"],
    dependency: "picture",
    capabilityFor: (config) => {
      const path = configString(config, "imagePath");
      return path ? { type: "readFile", path } : undefined;
    },
    // A path, stored or wired, needs no one, and an optional node gives
    // nothing in place of a pick.
    needsUser: (config, wiredInputs) =>
      wiredInputs.has(PATH_PORT) || configString(config, "imagePath") || config.optional === "true"
        ? undefined
        : "pickedImage",
  },
  "imagePath",
  "read",
  "The image's path in the space or library.",
  true,
);

/** A canvas's flattened image with layers replaced for the run
 * (loadCanvasNode.ts): a pin per image or text layer of the canvas dragged
 * in, by the layer's id. The canvas comes from a drag only, since a wire
 * can't give pins, and the file is never changed. */
const loadCanvas: FlowNodeTypeDefinition = {
  type: LOAD_CANVAS_NODE_TYPE,
  label: "Load Canvas",
  description: "A canvas's saved properties and flattened image with layers replaced for the run.",
  category: "Image",
  keywords: ["poster", "layers", "template", "replace", "swap", "compose", "flatten", "picture"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [],
  portsFrom: (config) => ({
    inputs: canvasPinInputs(config),
    outputs: [
      ...IMAGE_OUTPUTS,
      textPort("path", "The canvas's path in the space."),
      objectPort("properties", "The canvas's saved properties, or {} when empty."),
    ],
  }),
  missingPinLabel: goneCanvasPinName,
  configFields: [],
  configKeys: ["canvasPath", "layers"],
  dependency: "canvas",
  capabilityFor: (config) => {
    const path = configString(config, "canvasPath");
    return path ? { type: "readFile", path } : undefined;
  },
};

/** `loadImage` with the image picked from a dropped folder's dropdown —
 * space-only, no OS pick, since "pick from this folder" is the point. Like
 * `loadFolderNote`, it declares the folder rather than `imagePath`, so a new
 * pick never re-prompts, and has its own executor for the same reason. The
 * server's folder-containment check is generic over any folder `readFile`. */
const loadFolderImage: FlowNodeTypeDefinition = {
  type: "loadFolderImage",
  label: "Load Folder Image",
  description: "A raster image, picked from a folder.",
  category: "Image",
  keywords: ["photo", "picture", "pick", "dropdown", "reference", "folder"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [...IMAGE_OUTPUTS, textPort("path", "The picked image, not its folder.")],
  configFields: [],
  configKeys: ["folderPath", "imagePath"],
  dependency: "folderImage",
  capabilityFor: (config) => {
    const path = configString(config, "folderPath");
    return path ? { type: "readFile", path } : undefined;
  },
};

/** Loads one clip by reference: its facts and digest, never its bytes, which
 * the host reads only when a node sends the clip on (docs/flow.md's
 * "loadVideo" section). A tree drag stores `videoPath`, which may name a
 * library's clip as Load Image's may. No pick from the computer: a run's clip
 * has to be a file the host can read. */
const loadVideo = withPathInput(
  {
    type: "loadVideo",
    label: "Load Video",
    description: "One video clip.",
    category: "Video",
    keywords: ["clip", "movie", "footage", "reference", "file"],
    version: "1.0",
    live: true,
    inputs: [],
    outputs: [
      videoPort("video", "The clip, for a node that takes one, such as a video reference."),
      textPort("name", "The file name, without its extension."),
      numberPort("width"),
      numberPort("height"),
      textPort("aspect_ratio", "The nearest common ratio, such as 16:9 or 9:16."),
      numberPort("duration", "In seconds."),
      numberPort("fps", "Frames per second; a variable rate's average."),
      textPort("path"),
    ],
    configFields: [
      {
        key: "optional",
        label: "Optional",
        type: "checkbox",
        description: "With nothing picked, gives no outputs instead of failing.",
      },
    ],
    configKeys: ["videoPath", "optional"],
    dependency: "video",
    capabilityFor: (config) => {
      const path = configString(config, "videoPath");
      return path ? { type: "readFile", path } : undefined;
    },
  },
  "videoPath",
  "read",
  "The clip's path in the space or library.",
  true,
);

/** loadVideo for a sound. */
const loadAudio = withPathInput(
  {
    type: "loadAudio",
    label: "Load Audio",
    description: "One audio file.",
    category: "Audio",
    keywords: ["sound", "music", "voice", "song", "recording", "file"],
    version: "1.0",
    live: true,
    unlisted: true,
    inputs: [],
    outputs: [
      audioPort("audio"),
      textPort("name", "The file name, without its extension."),
      numberPort("duration", "In seconds."),
      textPort("path"),
    ],
    configFields: [
      {
        key: "optional",
        label: "Optional",
        type: "checkbox",
        description: "With nothing picked, gives no outputs instead of failing.",
      },
    ],
    configKeys: ["audioPath", "optional"],
    dependency: "audio",
    capabilityFor: (config) => {
      const path = configString(config, "audioPath");
      return path ? { type: "readFile", path } : undefined;
    },
  },
  "audioPath",
  "read",
  "The file's path in the space or library.",
  true,
);

/** Plays a sound, or a clip's, louder or quieter, and fades its ends. */
const volume: FlowNodeTypeDefinition = {
  type: VOLUME_NODE_TYPE,
  label: "Volume",
  description: "A sound or a clip, made louder or quieter, with fades at its ends.",
  category: "Audio",
  keywords: ["gain", "loudness", "fade", "level", "decibel", "db", "mute", "sound", "clip"],
  version: "1.0",
  live: true,
  unlisted: true,
  ...mediaPins(["audio", "video"]),
  configFields: [],
  configKeys: [...VOLUME_KEYS, MEDIA_KIND_KEY],
  settingProblem: (config) => {
    const settings = volumeSettings(config);
    return "message" in settings ? settings : undefined;
  },
};

/** Saves an image as a new file in a folder, dragged onto the node or named by
 * a wire (docs/flow.md's "saveImage" section). Not live: only a run or
 * the node's own Save writes. */
const saveImage = withPathInput(
  {
    type: SAVE_IMAGE_NODE_TYPE,
    label: "Save Image",
    description: "An image, saved as a file in a folder.",
    category: "Image",
    keywords: ["write", "export", "store", "file", "output", "folder", "png", "jpeg", "jpg", "webp"],
    version: "1.0",
    inputs: [
      imagePort("image"),
      textPort("name", "One file name, never a path, so the image stays in the folder. Its extension is added."),
    ],
    outputs: [textPort("path", "The image saved. A node wired from it runs after the save.")],
    configFields: [
      { key: "format", label: "Format", type: "select", options: SAVE_IMAGE_FORMATS, optionLabels: EXPORT_TYPES },
      {
        key: "quality",
        label: "Quality",
        type: "integer",
        range: { min: EXPORT_QUALITY.min, max: EXPORT_QUALITY.max, blank: EXPORT_QUALITY.start },
        description: "Lower makes a smaller file and loses detail.",
        readWhen: (config) => {
          const settings = saveImageSettings({ ...config, quality: "" });
          return "type" in settings && settings.quality !== undefined;
        },
      },
      {
        key: "ifNameTaken",
        label: "If the name is taken",
        type: "select",
        options: IF_NAME_TAKEN,
        optionLabels: {
          increment: { label: "Auto-increment", detail: "saves name_001" },
          overwrite: { label: "Overwrite", detail: "replaces the file" },
          skip: { label: "Skip", detail: "keeps the file" },
          error: { label: "Error", detail: "stops" },
        },
      },
    ],
    configKeys: ["folderPath", "format", "quality", "ifNameTaken"],
    settingProblem: (config) => {
      const settings = saveImageSettings(config);
      return "message" in settings ? settings : undefined;
    },
    inputWidgets: [{ portId: "name", type: "text", defaultValue: "image" }],
    dependency: "folder",
    inOrder: true,
    capabilityFor: (config) => {
      const path = configString(config, "folderPath");
      return path ? { type: "writeDocument", path } : undefined;
    },
  },
  "folderPath",
  "write",
  undefined,
  undefined,
  FOLDER_PORT,
);

// Every adjustment is one node: a picture or a clip in, and the same with one
// more change out, its settings a canvas layer's (adjustmentNodes.ts).
function adjustmentNode(
  type: AdjustmentNodeType,
  label: string,
  description: string,
  keywords: string[],
): FlowNodeTypeDefinition {
  return {
    type,
    label,
    description,
    category: "Adjustments",
    keywords: ["adjust", "effect", "filter", "image", ...keywords],
    version: "1.0",
    live: true,
    ...mediaPins(["image", "video"]),
    configFields: [],
    configKeys: [ADJUST_KEY, MEDIA_KIND_KEY],
    unlistedKeys: [MEDIA_KIND_KEY],
    settingProblem: (config) => {
      const message = adjustmentProblem(type, config);
      return message === undefined ? undefined : { field: ADJUST_KEY, message };
    },
  };
}

/** The one adjustment that reads a file: a LUT of the space or a library,
 * dragged in as a picture is. */
const lut: FlowNodeTypeDefinition = {
  ...adjustmentNode("lut", "LUT", "An image through a LUT file, or one of Pragma's own looks.", [
    "look",
    "cube",
    "grade",
    "color",
  ]),
  configKeys: [ADJUST_KEY, LUT_PATH_KEY, MEDIA_KIND_KEY],
  dependency: "lut",
  capabilityFor: (config) => {
    const path = configString(config, LUT_PATH_KEY);
    return path ? { type: "readFile", path } : undefined;
  },
};

const ADJUSTMENTS = {
  brightnessContrast: adjustmentNode(
    "brightnessContrast",
    "Brightness/Contrast",
    "An image with its brightness and contrast changed.",
    ["exposure", "light", "dark"],
  ),
  hueSaturation: adjustmentNode(
    "hueSaturation",
    "Hue/Saturation",
    "An image with its hue, saturation and lightness changed.",
    ["color", "tint"],
  ),
  grayscale: adjustmentNode("grayscale", "Grayscale", "An image in shades of gray.", ["black and white", "monochrome"]),
  sepia: adjustmentNode("sepia", "Sepia", "An image in sepia tones.", ["brown", "vintage", "tone"]),
  invert: adjustmentNode("invert", "Invert", "An image with its colors inverted.", ["negative"]),
  levels: adjustmentNode("levels", "Levels", "An image with its black, gray and white points moved.", [
    "histogram",
    "gamma",
    "contrast",
  ]),
  curves: adjustmentNode("curves", "Curves", "An image with its tones moved along curves.", ["tone", "contrast"]),
  channelMixer: adjustmentNode(
    "channelMixer",
    "Channel Mixer",
    "An image with its red, green and blue mixed from one another.",
    ["color", "swap", "monochrome", "black and white"],
  ),
  lut,
  vignette: adjustmentNode("vignette", "Vignette", "An image with its edges tinted in a chosen color.", [
    "corners",
    "frame",
  ]),
  film: adjustmentNode("film", "Film", "An image with film's softness, grain, halation and bloom.", [
    "grain",
    "halation",
    "bloom",
    "glow",
  ]),
} satisfies Record<AdjustmentNodeType, FlowNodeTypeDefinition>;

// The pin whose wired path sends the files around it with a generation.
const CONTEXT_PORT = "context";

/** The config key of a Generate node's effort, set from its model menu. */
export const EFFORT_KEY = "effort";

const generationInputs = [
  promptPort("prompt", "It can name an image as @image_1."),
  {
    ...textPort(CONTEXT_PORT, "A path, such as a Button's: the files around it go with the prompt."),
    required: false,
  },
  IMAGE_REFERENCE_SLOTS,
  textPort("model"),
];

/** Calls the model through the host's generation call
 * (docs/flow.md's "generateText" section). Each image port's id
 * (`image_1`…), counted after the images a prompt brings, is also the
 * mention inserted before that image in the model call, so a prompt can
 * name one as `@image_2`.
 *
 * Renaming a port id orphans every saved edge naming it; the run fails such
 * a node rather than dropping the wire unseen. */
const generateText = withSlots({
  type: "generateText",
  label: "Generate Text (AI)",
  description: "A model's reply to a prompt.",
  category: "AI",
  keywords: ["ai", "llm", "model", "claude", "codex", "antigravity"],
  version: "1.0",
  reuse: "remembered",
  inputs: generationInputs,
  outputs: [
    promptPort("prompt", "The reply, and every image the node was given."),
    textPort("text"),
    detailsPort(TEXT_DETAILS),
  ],
  configFields: [],
  configKeys: [EFFORT_KEY],
  inputWidgets: [{ portId: "model", type: "textModel" }],
  capabilityFor: (config) => {
    const agent = flowAgentOf(configString(config, "model"));
    return agent ? [{ type: "generateText" }, { type: agent.grant }] : { type: "generateText" };
  },
  contextPort: CONTEXT_PORT,
});

/** The seed Generate Image's take N sends: its `seed` plus N - 1, so each
 * take differs on a model that follows a seed. A blank seed sends none and
 * the provider picks one, since most providers warn about a seed they don't
 * take. */
export function seedForTake(seed: string | undefined, take: number): number | undefined {
  return seed && /^\d+$/.test(seed) ? Number(seed) + take - 1 : undefined;
}

const RESULTS_FOLDER = "The folder for results, in the space or a library.";
const RESULTS_FOLDER_OUTPUT = textPort(
  FOLDER_PORT,
  "The folder the result went into, ending in /. A node wired from it runs after the save.",
);

// Int's randomize. Under 2^31, since many models take a seed as a signed
// 32-bit number.
function randomSeed(): string {
  return String(1 + Math.floor(Math.random() * 2_147_483_646));
}

/** Generates an image into a folder dragged onto the node or named by a wire
 * (docs/flow.md's "generateImage" section). Either way its grant is
 * the generation into that folder, never a write, which would let a Write
 * Folder Note's grant spend credits. `prefix` may arrive on a wire because
 * it only starts a file name inside that folder, never a path.
 *
 * A result's name ends in a digest of its inputs and its take, so a node a
 * Generate holds finds its result instead of paying again, and every other
 * run asks for the next take. A random id there would pay on every
 * Generate. */
const generateImage = withPathInput(
  withSlots({
    type: "generateImage",
    label: "Generate Image (AI)",
    description: "An image from an image model, saved into a folder.",
    category: "AI",
    keywords: ["ai", "image", "picture", "illustration", "higgsfield", "art"],
    version: "1.0",
    reuse: "found",
    inputs: [
      promptPort("prompt", "It can name a reference as @image_1."),
      IMAGE_REFERENCE_SLOTS,
      textPort("model"),
      textPort("aspect_ratio"),
      textPort("resolution", "A size the model lists, such as 2k. Blank for its own."),
      textPort("prefix", "The start of the result's file name. Never a path, so it stays in the folder."),
    ],
    outputs: [
      imagePort("image"),
      textPort("path"),
      textPort("file_name", "Without its extension."),
      detailsPort(IMAGE_DETAILS),
      RESULTS_FOLDER_OUTPUT,
    ],
    configFields: [
      {
        key: "seed",
        label: "Seed",
        type: "text",
        description:
          "A number the model draws from for take 1, one more for each later take. Blank lets the model pick.",
      },
    ],
    configKeys: ["outputFolderPath", "seed"],
    inputWidgets: [
      { portId: "model", type: "imageModel" },
      { portId: "aspect_ratio", type: "select", options: IMAGE_ASPECT_RATIOS, defaultValue: "1:1" },
      // Blank is the model's own size; the card offers the picked model's.
      { portId: "resolution", type: "select", options: [""], defaultValue: "" },
      { portId: "prefix", type: "text", defaultValue: "{{$date:%y%m%d}}" },
    ],
    dependency: "folder",
    capabilityFor: (config) => {
      const path = configString(config, "outputFolderPath");
      return path ? { type: "generateImage", path } : undefined;
    },
  }),
  "outputFolderPath",
  "generateImage",
  RESULTS_FOLDER,
  true,
  FOLDER_PORT,
);

// The ratios most video models take; one a model lacks is snapped and said.
const VIDEO_ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
// The sizes most models name; one a model lacks goes to the nearest it
// lists, and is said.
const VIDEO_RESOLUTIONS = ["480p", "720p", "1080p", "4K"];
// Lengths models offer, in seconds, up to the longest some take; a model
// given one it doesn't make uses the nearest it does.
const VIDEO_DURATIONS = ["3", "4", "5", "6", "8", "10", "12", "15", "20", "25", "30"];

/** Generates a clip into a folder dragged onto the node or named by a wire,
 * as generateImage does an image (docs/flow.md's "generateVideo"
 * section). The clip leaves by its `path`. No video model takes a seed, so
 * the take never reaches the model and only names each result. */
const generateVideo = withPathInput(
  withSlots({
    type: "generateVideo",
    label: "Generate Video (AI)",
    description: "A clip from a video model, saved into a folder.",
    category: "AI",
    keywords: ["ai", "video", "clip", "movie", "animation", "higgsfield"],
    version: "1.0",
    reuse: "found",
    inputs: [
      promptPort("prompt", "It can name a reference as @image_1, @video_1 or @audio_1."),
      { ...imagePort("start_frame"), required: false },
      { ...imagePort("end_frame"), required: false },
      IMAGE_REFERENCE_SLOTS,
      VIDEO_REFERENCE_SLOTS,
      textPort("model"),
      textPort("aspect_ratio"),
      textPort("resolution", "The clip's short side."),
      numberPort("duration", "In whole seconds."),
      textPort("prefix", "The start of the clip's file name. Never a path, so it stays in the folder."),
    ],
    outputs: [
      textPort("path"),
      textPort("file_name", "Without its extension."),
      detailsPort(VIDEO_DETAILS),
      RESULTS_FOLDER_OUTPUT,
    ],
    framePorts: { start: "start_frame", end: "end_frame" },
    configFields: [],
    configKeys: ["outputFolderPath", "removedFrames", "modelSettings"],
    inputWidgets: [
      { portId: "model", type: "videoModel" },
      { portId: "aspect_ratio", type: "select", options: VIDEO_ASPECT_RATIOS, defaultValue: "1:1" },
      { portId: "resolution", type: "select", options: VIDEO_RESOLUTIONS, defaultValue: "480p" },
      // A number pin's select keeps its pick as digits, as every field keeps
      // text; a run reads them as the number.
      { portId: "duration", type: "select", options: VIDEO_DURATIONS, defaultValue: "3" },
      { portId: "prefix", type: "text", defaultValue: "{{$date:%y%m%d}}" },
    ],
    dependency: "folder",
    capabilityFor: (config) => {
      const path = configString(config, "outputFolderPath");
      return path ? { type: "generateVideo", path } : undefined;
    },
  }),
  "outputFolderPath",
  "generateVideo",
  RESULTS_FOLDER,
  true,
  FOLDER_PORT,
);

// A Prompt's own images, each a path from a drag, named in its text as
// `@image_N` by its place in the list, as a Generate node's pins are.
export const PROMPT_IMAGES_KEY = "imagePaths";

export function promptImagePaths(config: Record<string, unknown>): string[] {
  const value = config[PROMPT_IMAGES_KEY];
  return Array.isArray(value) ? value.filter((path): path is string => typeof path === "string" && path !== "") : [];
}

/** Where a prompt is put together: its text typed, or brought by a wire into
 * `text` or `prompt`, and the images dropped into it after those of the
 * wired prompt (docs/flow.md's "prompt" section). `configFields` is
 * deliberately empty: `config.text` gets the editor's card-sized field, with
 * the `text` pins beside it, rather than the generic cramped textarea.
 *
 * It asks to read its images however it is wired, as Load Image does: the
 * grant a drop gives needs the graph on disk to ask for it already. */
const prompt: FlowNodeTypeDefinition = {
  type: "prompt",
  label: "Prompt",
  description: "A text, typed or wired, with the images dropped into it.",
  category: "Text",
  keywords: ["static", "text", "field", "input", "image", "reference"],
  version: "1.0",
  live: true,
  inputs: [
    { ...promptPort("prompt", "Takes the place of the typed text. Its media comes first."), required: false },
    { ...textPort("text", "Takes the place of the typed text, or the wired prompt's."), required: false },
  ],
  outputs: [promptPort("prompt", "The text and the media it names."), textPort("text")],
  configFields: [],
  configKeys: ["text", PROMPT_IMAGES_KEY],
  fieldOutput: "text",
  fieldInputs: ["prompt", "text"],
  dependency: "prompt",
  capabilityFor: (config) =>
    promptImagePaths(config).map((path): FlowReadFileCapability => ({ type: "readFile", path })),
};

/** Plain text typed on the node, in the Prompt's card-sized box. It holds no
 * images and reads no file, so it declares no capability: an entry dropped
 * on it goes in as a link, and what the link names is read, if ever, by the
 * node the text reaches. */
const textNode: FlowNodeTypeDefinition = {
  type: "text",
  label: "Text",
  description: "A fixed text, typed on the node.",
  category: "Text",
  keywords: ["static", "string", "field", "input", "words", "template"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [textPort("text")],
  configFields: [],
  configKeys: ["text"],
  fieldOutput: "text",
};

/** One of a fixed list typed into the card, a line each: what a `<select>`
 * with hand-written options gives a form. `config.text` is the pick, and an
 * empty one is the first option, as a dropdown shows with nothing chosen. */
const choice: FlowNodeTypeDefinition = {
  type: "choice",
  label: "Choice",
  description: "One pick from a fixed list.",
  category: "Text",
  keywords: ["select", "dropdown", "options", "pick", "list", "menu", "field", "input"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [textPort("text")],
  configFields: [],
  configKeys: ["options", "text"],
  fieldOutput: "text",
};

/** Int's value as a number: blank is 0. Anything but a whole number a
 * JavaScript number holds exactly is none, so a run fails on it rather than
 * rounding it. */
export function intValue(text: string): number | undefined {
  if (text === "") return 0;
  if (!/^-?\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

// Decimal, signed or not, with white space around it allowed.
const DECIMAL = /^\s*[-+]?(?:\d+(?:\.\d+)?|\.\d+)\s*$/;

/** A text as the number it writes, for a For Each End's sum and Text to
 * Number alike. Blank is none, where an Int's blank is 0. */
export function decimalValue(text: string): number | undefined {
  if (!DECIMAL.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** `value` moved by `by`, held inside the range `intValue` reads. */
export function stepInt(value: number, by: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(Number.MIN_SAFE_INTEGER, value + by));
}

// Int's `control` values, in menu order; blank or any other value is "fixed".
const INT_CONTROLS = ["fixed", "increment", "decrement", "randomize"];

function intAfterRun(config: Record<string, unknown>): string | undefined {
  const value = intValue(configString(config, "value"));
  if (value === undefined) return undefined;
  const control = configString(config, "control");
  if (control === "increment") return String(stepInt(value, 1));
  if (control === "decrement") return String(stepInt(value, -1));
  if (control === "randomize") return randomSeed();
  return undefined;
}

/** A whole number set on the node. A run gives `value` as it finds it, and
 * `afterRun` moves it on afterwards, so the card then shows the value the
 * next run gives. */
const int: FlowNodeTypeDefinition = {
  type: "int",
  label: "Int",
  description: "A whole number, set on the node.",
  category: "Data",
  keywords: ["integer", "number", "whole", "counter", "index", "seed", "random", "increment"],
  version: "1.0",
  live: true,
  inputs: [],
  outputs: [numberPort("int", "The value as the run found it, before it moves on.")],
  configFields: [
    { key: "value", label: "Value", type: "integer" },
    {
      key: "control",
      label: "Control after run",
      type: "select",
      options: INT_CONTROLS,
      description: "How a run from the graph or App mode changes the value once it has used it.",
    },
  ],
  configKeys: ["value", "control"],
  afterRun: { key: "value", next: intAfterRun },
};

// The expression is a config field, not a text widget: a widget's text could
// come by wire and would have its date placeholders filled.
const mathExpression: FlowNodeTypeDefinition = {
  type: "mathExpression",
  label: "Math Expression",
  description: "A number, worked out from a, b and c.",
  category: "Data",
  keywords: ["math", "arithmetic", "calculate", "formula", "add", "multiply", "divide", "round", "number"],
  version: "1.0",
  live: true,
  inputs: MATH_VARIABLES.map((name) => ({ ...numberPort(name), required: false })),
  outputs: [numberPort("number")],
  configFields: [
    {
      key: "expression",
      label: "Expression",
      type: "text",
      description: "Arithmetic on the numbers wired into a, b and c, such as round(a * 100 / b).",
    },
  ],
  configKeys: ["expression"],
};

/** A text's number on a number wire, so a Table's cell or a loop's last value
 * can reach a Math Expression: edges never convert a type themselves
 * (docs/flow.md, Ports and types). */
const textToNumber: FlowNodeTypeDefinition = {
  type: "textToNumber",
  label: "Text to Number",
  description: "A number, read from a text.",
  category: "Data",
  keywords: ["convert", "parse", "string", "integer", "int", "decimal", "cast"],
  version: "1.0",
  live: true,
  inputs: [textPort("text")],
  outputs: [numberPort("number")],
  configFields: [],
  configKeys: [],
};

/** The count of digits Number to Text pads a whole number to: a whole number
 * from 1 to 20, written as text. Blank or anything else pads nothing. */
export function numberToTextDigits(config: Record<string, unknown>): number {
  const text = configString(config, "digits").trim();
  const digits = /^\d+$/.test(text) ? Number(text) : 0;
  return digits >= 1 && digits <= 20 ? digits : 0;
}

/** A number on a text wire, so an Int can count inside a file name or a
 * prompt: edges never convert a type themselves (docs/flow.md, Ports and
 * types). */
const numberToText: FlowNodeTypeDefinition = {
  type: "numberToText",
  label: "Number to Text",
  description: "A number, written as text.",
  category: "Text",
  keywords: ["convert", "string", "pad", "zeros", "digits", "counter", "int"],
  version: "1.0",
  live: true,
  inputs: [numberPort("number")],
  outputs: [textPort("text")],
  configFields: [
    {
      key: "digits",
      label: "Digits",
      type: "integer",
      description: "Pads a whole number with leading zeros to at least this many digits.",
    },
  ],
  configKeys: ["digits"],
};

/** A graph annotation: `prompt`'s editable textbox (special-cased on
 * `type === "comment"`, same `config.text`) with no ports. Its executor is a
 * no-op, but it must exist — a run fails any node type without one. */
const comment: FlowNodeTypeDefinition = {
  type: "comment",
  label: "Comment",
  description: "An annotation on the graph.",
  category: "Text",
  keywords: ["note", "annotation"],
  version: "1.0",
  inputs: [],
  outputs: [],
  configFields: [],
  configKeys: ["text"],
};

/** Picks `on_true` or `on_false` by `true`, then affixes `text` to the pick
 * when it's wired: "Prepend" puts it in front, "Append" behind
 * (docs/flow.md's "toggleText" section). One node rather than a toggle
 * feeding an affix node, because the two were never used apart.
 *
 * The position select sits in `text`'s port row, shown only while `text` is
 * wired. `true` is a widget input, not a checkbox config field, so a
 * boolean-producing node can drive it. */
const toggleText: FlowNodeTypeDefinition = {
  type: "toggleText",
  label: "Toggle",
  description: "One of two texts, picked by a boolean.",
  category: "Text",
  keywords: ["boolean", "condition", "if", "switch"],
  version: "1.0",
  live: true,
  inputs: [
    booleanPort("true"),
    textPort("on_true"),
    textPort("on_false"),
    textPort("text", "Wired, it goes before or after the pick, as the menu beside it says."),
  ],
  outputs: [textPort("text")],
  configFields: [],
  configKeys: ["affixMode"],
  affix: { portId: "text", fallback: "prepend", whileWired: true },
  inputWidgets: [
    { portId: "true", type: "checkbox" },
    { portId: "on_true", type: "text" },
    { portId: "on_false", type: "text" },
  ],
};

/** Displays its input in a read-only, card-sized textarea with a Copy
 * button, rather than the small result box other nodes get, and passes it
 * through so it can sit mid-chain. */
const showText: FlowNodeTypeDefinition = {
  type: "showText",
  label: "Show Text",
  description: "A text, shown and passed on.",
  category: "Text",
  keywords: ["display", "output", "preview", "result"],
  version: "1.0",
  live: true,
  inputs: [textPort("text")],
  outputs: [textPort("text")],
  configFields: [],
  configKeys: [],
};

/** `showText`'s counterpart for an `object` port — the inspector for what
 * `loadRow`/`loadNote` emit, pretty-printed in the same read-only textbox,
 * with the same passthrough output. */
const showObject: FlowNodeTypeDefinition = {
  type: "showObject",
  label: "Show Object",
  description: "An object, shown and passed on.",
  category: "Data",
  keywords: ["display", "inspect", "debug", "json", "preview"],
  version: "1.0",
  live: true,
  inputs: [objectPort("object")],
  outputs: [objectPort("object")],
  configFields: [],
  configKeys: [],
};

export const GET_FIELD_SLOTS: FieldSlots = {
  kind: "field",
  slotsKey: "fieldSlots",
  max: 10,
  floor: 1,
  portId: (slot) => `field_${slot}`,
  configKey: (slot) => `field${slot}Key`,
};

/** Reads top-level fields of an object as text, one per slot — a Load Row's
 * columns by label, a Load Note's properties by key. Slot N's key lives in
 * `config.field{N}Key`, which is what makes numbered ports safe here:
 * renaming a column marks that slot missing and rewires nothing.
 *
 * A missing field fails the node instead of reading as `""`, or a renamed key
 * would feed a blank on unnoticed. */
const getField = withSlots({
  type: "getField",
  label: "Get Field",
  description: "An object's top-level fields, as text.",
  category: "Data",
  keywords: ["key", "column", "property", "value", "extract", "pick", "row", "record", "fields", "object"],
  version: "1.0",
  live: true,
  inputs: [objectPort("object", "A record, such as Load Row's row or Load Note's properties.")],
  outputs: [GET_FIELD_SLOTS],
  configFields: [],
  configKeys: [],
});

/** Runs the nodes between it and its End once per item of `list`
 * (docs/protocol.md, For Each zones). A run does the looping, handing the
 * zone each item and its place, so this node's own executor never runs. */
const forEach: FlowNodeTypeDefinition = {
  type: "forEach",
  label: "For Each",
  description: "The nodes up to its For Each End, run once per item of a list.",
  category: "Data",
  keywords: ["loop", "each", "every", "repeat", "iterate", "rows", "list", "zone", "map"],
  version: "1.0",
  inputs: [objectPort("list", "A list, such as Load Table's rows.")],
  outputs: [objectPort("item"), numberPort("index", "The item's place in the list, from 1.")],
  configFields: [],
  configKeys: [],
};

export const FOR_EACH_END_SLOTS: CollectSlots = {
  kind: "collect",
  slotsKey: "valueSlots",
  max: 10,
  floor: 1,
  portId: (slot) => `value_${slot}`,
  configKey: (slot) => `value${slot}Name`,
  outputId: (slot) => `list_${slot}`,
  collectKey: (slot) => `value${slot}Collect`,
};

/** Closes a For Each's zone: what each item gave on a slot, collected in
 * item order into that slot's list, or joined, summed or only the last kept
 * as `config.value{N}Collect` says. `config.forEach` names its For Each, and
 * `config.value{N}Name` labels slot N's pins, as Template Variables' names
 * do. A failed item gives nothing to any list, so the lists stay aligned. */
const forEachEnd = withSlots({
  type: "forEachEnd",
  label: "For Each End",
  description: "What each item of a For Each gave, collected into lists.",
  category: "Data",
  keywords: ["loop", "each", "collect", "gather", "list", "zone", "join", "sum", "total", "last"],
  version: "1.0",
  inputs: [FOR_EACH_END_SLOTS],
  outputs: [],
  configFields: [],
  configKeys: [FOR_EACH_PAIR_KEY],
});

export const JOIN_TEXT_SLOTS: TextSlots = {
  kind: "text",
  slotsKey: "textSlots",
  max: 10,
  floor: 2,
  portId: (slot) => `text_${slot}`,
};

/** Joins the texts an editor shows with `separator`, or a wired `list` in
 * their place. A typed text joins only when it isn't empty; a text that
 * comes down a wire joins even when empty, as an empty item of the list
 * does. Every text port is a widget input, so the node works typed-in or
 * wired. */
const joinText = withSlots({
  type: "joinText",
  label: "Join Text",
  description: "Texts, joined by a separator.",
  category: "Text",
  keywords: ["concat", "combine", "merge", "list"],
  version: "1.0",
  live: true,
  inputs: [
    {
      ...objectPort("list", "A list of texts, such as For Each End's, joined in place of the others."),
      required: false,
    },
    JOIN_TEXT_SLOTS,
    textPort("separator", "Goes between each two texts. An empty box adds none; an empty wired text does."),
  ],
  outputs: [textPort("text")],
  configFields: [],
  configKeys: [],
  inputWidgets: [{ portId: "separator", type: "text" }],
});

/** `path` read from the folder of the document `base` names, this Flow when
 * blank: from the root, so what a wire carries names one entry wherever it
 * lands, or with `as_link` as a link inside `base` would write it. It reads
 * nothing, so it declares no capability: the node the path is wired into
 * asks for the file. */
const resolvePath: FlowNodeTypeDefinition = {
  type: "resolvePath",
  label: "Resolve Path",
  description: "A path, read from one document's folder.",
  category: "Text",
  keywords: ["relative", "folder", "beside", "link", "embed", "base", "file", "location", "project"],
  version: "1.0",
  live: true,
  inputs: [
    textPort(
      "base",
      "The document whose folder the path is read from. Blank is this Flow; one ending in / is that folder.",
    ),
    textPort("path", "Read as a link in base would be: a.md beside it, ../a.md above it."),
    booleanPort("as_link", "Gives the path as a link in base would write it, not from the root."),
  ],
  outputs: [textPort("path", "The same entry, from the root, or as a link with as_link.")],
  configFields: [],
  configKeys: [],
  inputWidgets: [
    { portId: "base", type: "text", placeholder: "this Flow" },
    { portId: "path", type: "text", placeholder: "such as ../world/places.md" },
    { portId: "as_link", type: "checkbox" },
  ],
};

/** The folder holding the entry a wired `path` names, from the root and
 * ending in `/`, so it feeds a Generate node's `folder` or a Resolve Path's
 * `base` as that folder itself. Like Resolve Path it reads nothing and
 * declares no capability: the node the folder is wired into asks. */
const parentFolder: FlowNodeTypeDefinition = {
  type: "parentFolder",
  label: "Parent Folder",
  description: "The folder a file or folder sits in.",
  category: "Text",
  keywords: ["folder", "parent", "beside", "directory", "containing", "up", "path", "location"],
  version: "1.0",
  live: true,
  inputs: [textPort("path", "A file or folder, such as Load Image's path.")],
  outputs: [textPort("folder", "The folder holding it, ending in /.")],
  configFields: [],
  configKeys: [],
};

export const TEMPLATE_VARIABLE_SLOTS: VariableSlots = {
  kind: "variable",
  slotsKey: "varSlots",
  max: 10,
  floor: 1,
  portId: (slot) => `var_${slot}`,
  configKey: (slot) => `var${slot}Name`,
};

/** Splices slot values, else a wired record's fields, into `source`'s
 * `{{name}}` placeholders — rules in docs/flow.md's
 * "templateVariables" section. `source` has no fallback widget, so a
 * graph's static text is authored in one place, a Text upstream.
 *
 * A slot's `config.var{N}Name` labels its pin rather than standing in for its
 * value, so it renders unboxed, in place of the port's own `label`. Names are
 * held to `\w` while typing, the placeholder pattern's name class
 * (datePlaceholders.ts): a wider name would match no placeholder. */
const templateVariables = withSlots({
  type: "templateVariables",
  label: "Template Variables",
  description: "A text with its {{name}} placeholders filled in.",
  category: "Text",
  keywords: ["substitute", "replace", "mustache", "variable"],
  version: "1.0",
  live: true,
  inputs: [
    textPort("source"),
    {
      ...objectPort(
        "object",
        "A record, such as a Table row: each {{name}} no slot fills takes its field of that name.",
      ),
      required: false,
    },
    TEMPLATE_VARIABLE_SLOTS,
  ],
  outputs: [textPort("text")],
  configFields: [],
  configKeys: [],
});

/** The document the flow was run from, as it stood when the run began: the
 * same four outputs `loadNote` gives, plus its address and what was
 * selected. Which document is never in the graph — a toolkit button binds it
 * — so the capability carries no path, and a run with no document bound
 * fails here.
 *
 * With `requireSelection` it also fails when nothing was selected; being a
 * source, it fails before anything downstream runs, so a button that needs a
 * selection costs no model call without one. */
const currentDocument: FlowNodeTypeDefinition = {
  type: "currentDocument",
  label: "Current Document",
  description: "The document the run is bound to.",
  category: "Editor",
  keywords: ["selection", "open", "active", "editor", "toolkit"],
  version: "1.0",
  needsUser: () => "document",
  inputs: [],
  outputs: [...NOTE_OUTPUTS, textPort("path"), textPort("selection"), booleanPort("has_selection")],
  configFields: [
    {
      key: "requireSelection",
      label: "Require a selection",
      type: "checkbox",
      description: "Fail the run when nothing is selected, before anything else runs.",
      beside: { port: "selection", label: "Required" },
    },
  ],
  configKeys: ["requireSelection"],
  capabilityFor: () => ({ type: "readCurrentDocument" }),
};

/** Proposes its input in place of the selection the run started with, drawn
 * over the document for the user to accept or reject; given `options`, the
 * user steps through them and accepts one. Declares nothing: the user's
 * accept is the consent, as a pick in a host-rendered picker is. An ending:
 * where a click's text goes. */
const replaceSelection: FlowNodeTypeDefinition = {
  type: "replaceSelection",
  label: "Replace Selection",
  description: "A text, proposed in place of the selection.",
  category: "Editor",
  keywords: ["write", "edit", "rewrite", "toolkit", "button", "action", "alternatives"],
  version: "1.0",
  needsUser: () => "document",
  inputs: [
    { ...textPort("text"), required: false },
    { ...objectPort("options", "Alternatives to step through, keeping one. Wins over text."), required: false },
  ],
  outputs: [],
  configFields: [],
  configKeys: [],
};

const activeRow: FlowNodeTypeDefinition = {
  type: "activeRow",
  label: "Active Row",
  description: "Starts a toolkit branch when the active Table row changes.",
  category: "Editor",
  keywords: ["trigger", "focus", "current", "selection", "table", "toolkit"],
  version: "1.0",
  needsUser: () => "document",
  inputs: [],
  outputs: [
    objectPort("row", "The row in focus, keyed by column id, independent of the rows ticked."),
    textPort("path", "The open Table's path from the root."),
  ],
  configFields: [],
  configKeys: [],
  capabilityFor: (_config, wired) => (!wired || wired.has("row") ? { type: "readCurrentDocument" } : undefined),
};

const selectItem: FlowNodeTypeDefinition = {
  type: "selectItem",
  label: "Select Item",
  description: "Pauses the run for a choice and gives the selected list item.",
  category: "Editor",
  keywords: ["choose", "pick", "options", "match", "prompt", "list", "toolkit", "compare", "diff"],
  version: "1.0",
  needsUser: () => "choice",
  inOrder: true,
  inputs: [
    objectPort("list", "The choices in display order."),
    textPort("prompt", "Question shown above the choices."),
    textPort("template", "Use {{field}} for an item's field and {{index}} for its position."),
    booleanPort("markdown", "Format the template as Markdown. Values from the list stay literal."),
    textPort("compare_to", "Show the word changes from the chosen field to this text."),
    textPort("compare_field", "Field to compare wherever its placeholder appears in the template."),
    booleanPort("allow_skip", "Allow continuing without choosing an item."),
  ],
  outputs: [
    objectPort("item", "The original item, with all its fields. Gives nothing on a skip."),
    numberPort("index", "Position in the list, from 1. A skip gives 0."),
    booleanPort("selected", "True when an item was chosen."),
  ],
  configFields: [],
  configKeys: [],
  inputWidgets: [
    { portId: "prompt", type: "text", placeholder: "Select an item" },
    { portId: "template", type: "text", placeholder: "{{name}}", multiline: true },
    { portId: "markdown", type: "checkbox" },
    { portId: "compare_to", type: "text", placeholder: "Reference text" },
    { portId: "compare_field", type: "column", placeholder: "Field name" },
    { portId: "allow_skip", type: "checkbox" },
  ],
};

/** Shows its input where the run started: under the button when a toolkit
 * started it, on its card in the graph. Passes it on as `text`, so a run
 * from outside the app gets it as an exposed output. An ending. */
const showResult: FlowNodeTypeDefinition = {
  type: "showResult",
  label: "Show Result",
  description: "A text, shown where the run started.",
  category: "Editor",
  keywords: ["display", "output", "result", "summary", "toolkit", "button", "action"],
  version: "1.0",
  inputs: [
    { ...textPort("text"), required: false },
    { ...objectPort("options", "A list, shown a line each. Wins over text."), required: false },
  ],
  outputs: [textPort("text", "What it showed, its lines joined by blank lines.")],
  configFields: [],
  configKeys: [],
};

/** Where a toolkit click starts: each instance is a button, and a click runs
 * it before anything else, then what its wires reach and what those need.
 * It hands on the document the click was made in. Only `selection`, `raw`
 * and `selected_rows` read it, so a Button that passes on just its path
 * asks for nothing. */
const button: FlowNodeTypeDefinition = {
  type: "button",
  label: "Button",
  description: "Where a toolkit click starts, in the document it was clicked in.",
  category: "Editor",
  keywords: ["trigger", "run", "click", "press", "action", "toolkit", "start", "selection"],
  version: "1.0",
  needsUser: () => "document",
  inputs: [],
  outputs: [
    textPort("selection"),
    ...NOTE_OUTPUTS.filter((port) => port.id === "raw"),
    objectPort("selected_rows", "The rows selected where it was clicked in a Table, each keyed by column id."),
    textPort("path"),
  ],
  configFields: [
    {
      key: "requireSelection",
      label: "Require a selection",
      type: "checkbox",
      description: "Stop the click when nothing is selected, before anything else runs.",
      beside: { port: "selection", label: "Required" },
    },
  ],
  configKeys: ["requireSelection"],
  capabilityFor: (_config, wired) =>
    !wired || wired.has("selection") || wired.has("raw") || wired.has("selected_rows")
      ? { type: "readCurrentDocument" }
      : undefined,
  action: true,
};

/** Opens a file in the editor group beside the document the run is bound
 * to, never in its place and without taking focus, so the run goes on. It
 * only shows the file and nothing reaches the Flow, so its path, wired or
 * dragged, asks for no grant. An ending. */
const openToSide = withPathInput(
  {
    type: "openToSide",
    label: "Open to the Side",
    description: "A file, opened beside the document the run is bound to.",
    category: "Editor",
    keywords: ["open", "show", "beside", "side", "split", "group", "tab", "view"],
    version: "1.0",
    inputs: [],
    outputs: [],
    configFields: [],
    configKeys: ["documentPath"],
  },
  "documentPath",
  "show",
);

// How many alternatives Generate Options asks for. Its count field's
// description is written from these, so it can't promise other numbers.
export const GENERATE_OPTIONS_DEFAULT = 10;
export const GENERATE_OPTIONS_MAX = 20;

/** `generateText`'s list form: the host's options call, which asks the
 * model for a JSON array and parses it, so `options` is a list of text,
 * never free text split apart. `count` is how many to ask for. */
const generateOptions = withSlots({
  type: "generateOptions",
  label: "Generate Options (AI)",
  description: "A list of alternatives from a model.",
  category: "AI",
  keywords: ["ai", "llm", "model", "claude", "alternatives", "list", "choices", "variations"],
  version: "1.0",
  reuse: "remembered",
  inputs: generationInputs,
  outputs: [objectPort("options"), detailsPort(TEXT_DETAILS)],
  configFields: [
    {
      key: "count",
      label: "How many",
      type: "text",
      description: `How many to ask for: ${GENERATE_OPTIONS_DEFAULT} by default, at most ${GENERATE_OPTIONS_MAX}.`,
    },
  ],
  configKeys: ["count", EFFORT_KEY],
  inputWidgets: [{ portId: "model", type: "textModel" }],
  capabilityFor: () => ({ type: "generateText" }),
  contextPort: CONTEXT_PORT,
});

// The most objects Generate Objects asks for. Its count field's description
// is written from it, so it can't promise another number.
export const GENERATE_OBJECTS_MAX = 100;

/** `generateOptions` with records in place of candidates: the host's objects
 * call, which parses the model's JSON array of objects, each field a text, a
 * number, a boolean or null. A blank `count` leaves how many to the prompt. */
const generateObjects = withSlots({
  type: "generateObjects",
  label: "Generate Objects (AI)",
  description: "A list of objects from a model.",
  category: "AI",
  keywords: ["ai", "llm", "model", "records", "rows", "fields", "json", "structured", "list"],
  version: "1.0",
  reuse: "remembered",
  inputs: generationInputs,
  outputs: [objectPort("objects"), detailsPort(TEXT_DETAILS)],
  configFields: [
    {
      key: "count",
      label: "How many",
      type: "text",
      description: `How many to ask for: blank for as many as the prompt asks, at most ${GENERATE_OBJECTS_MAX}.`,
    },
  ],
  configKeys: ["count", EFFORT_KEY],
  inputWidgets: [{ portId: "model", type: "textModel" }],
  capabilityFor: () => ({ type: "generateText" }),
  contextPort: CONTEXT_PORT,
});

const REGISTERED = {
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
  ...ADJUSTMENTS,
  generateText,
  prompt,
  text: textNode,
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
  forEach,
  forEachEnd,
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
} satisfies Record<string, FlowNodeTypeDefinition>;

/** A node type the registry holds, each of which the executors' table names
 * once (flowExecutors.ts). */
export type FlowNodeType = keyof typeof REGISTERED;

// Looked up by any stored type, which may name none.
export const FLOW_NODE_REGISTRY: Record<string, FlowNodeTypeDefinition> = REGISTERED;

/** The definitions a graph's nodes are read against: the built-ins, or a
 * host's registry, which binds each to the executor that runs it. */
export type FlowNodeDefinitions = Readonly<Record<string, FlowNodeTypeDefinition>>;

/** A stored type's definition, if `definitions` holds one. A type may name
 * none, or a key every object inherits. */
export function definitionOf(
  type: string,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): FlowNodeTypeDefinition | undefined {
  return Object.hasOwn(definitions, type) ? definitions[type] : undefined;
}

/** Where a node with an affix menu puts its text: its stored `affixMode`, or
 * its type's fallback for a blank or unknown one. */
export function affixModeOf(node: FlowNodeInstance): AffixMode {
  const stored = node.config.affixMode;
  if (stored === "prepend" || stored === "append") return stored;
  return FLOW_NODE_REGISTRY[node.type]?.affix?.fallback ?? "prepend";
}

/** Moves a node's value on once a run an editor started has run it, as its
 * type's `afterRun` says; false when the value stays. */
export function moveOnAfterRun(node: FlowNodeInstance): boolean {
  const afterRun = FLOW_NODE_REGISTRY[node.type]?.afterRun;
  const next = afterRun?.next(node.config);
  if (!afterRun || next === undefined || next === node.config[afterRun.key]) return false;
  node.config[afterRun.key] = next;
  return true;
}

/** Whether exposing `portId` on this node makes a form field rather than a
 * result (FlowNodeTypeDefinition.fieldOutput): not once a wire stands in
 * for the value. */
export function isFieldOutput(
  node: FlowNodeInstance,
  portId: string,
  graph: Pick<FlowGraph, "edges">,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): boolean {
  const { fieldOutput, fieldInputs = [] } = definitionOf(node.type, definitions) ?? {};
  if (fieldOutput !== portId) return false;
  return !graph.edges.some((edge) => edge.target === node.id && fieldInputs.includes(edge.targetPort));
}

/** A Choice node's options: its lines, trimmed, blank and repeated ones
 * dropped, since a dropdown can't tell two equal values apart. */
export function choiceOptions(config: Record<string, unknown>): string[] {
  const lines = configString(config, "options")
    .split("\n")
    .map((line) => line.trim());
  return [...new Set(lines.filter((line) => line !== ""))];
}

/** A node's ports: its type's, or those its config keeps of the file it
 * names, as the editor last read them. */
export function nodePorts(
  node: FlowNodeInstance,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): { inputs: FlowPort[]; outputs: FlowPort[] } {
  const definition = definitionOf(node.type, definitions);
  if (definition?.portsFrom) return definition.portsFrom(node.config);
  return { inputs: definition?.inputs ?? [], outputs: definition?.outputs ?? [] };
}

/** A capability as it is granted and shown: its path, if it has one,
 * resolved from the folder of the Flow at `flowPath` to the address it
 * names, so every spelling of one path asks once. Throws, naming why, for a
 * path that names nothing. */
export function resolveFlowCapability(
  capability: FlowCapabilityDeclaration,
  flowPath: string,
): FlowCapabilityDeclaration {
  if (!("path" in capability)) return capability;
  return { ...capability, path: formatDeclaredPath(resolveDeclaredPath(dirnameOf(flowPath), capability.path)) };
}

/** A resolved capability as a run asks for it: whoever is asked resolves
 * its path again, as the paths a Flow stores are. */
export function capabilityToAsk(resolved: FlowCapabilityDeclaration): FlowCapabilityDeclaration {
  if (!("path" in resolved)) return resolved;
  return { ...resolved, path: formatAddressLink(parseRootedPath(resolved.path)) };
}

/** The nodes a run leaves out (docs/protocol.md, Execution): each disabled
 * node, and every node wired downstream of one however far, each mapped to
 * the disabled node it traces back to, a disabled node to itself. */
export function nodesLeftOut(graph: FlowGraph): Map<string, string> {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const leftOut = new Map<string, string>();
  const pending: string[] = [];
  for (const node of graph.nodes) {
    if (node.mode !== "disabled") continue;
    leftOut.set(node.id, node.id);
    pending.push(node.id);
  }
  for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
    const root = leftOut.get(id) ?? id;
    for (const edge of graph.edges) {
      if (edge.source !== id || leftOut.has(edge.target) || !nodeIds.has(edge.target)) continue;
      leftOut.set(edge.target, root);
      pending.push(edge.target);
    }
  }
  return leftOut;
}

/** Whether a wire from `source` into `target` would close a loop: `target`
 * already feeds `source`, however far, or is `source` itself. A run never
 * starts a node in a loop (docs/protocol.md, Run order and failure), so an
 * editor refuses the wire. */
export function closesLoop(graph: FlowGraph, source: string, target: string): boolean {
  const reached = new Set([target]);
  const pending = [target];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (id === source) return true;
    for (const edge of graph.edges) {
      if (edge.source !== id || reached.has(edge.target)) continue;
      reached.add(edge.target);
      pending.push(edge.target);
    }
  }
  return false;
}

/** Whether an editor refuses a wire from `source` into `target`'s input
 * `targetPort`: one that would close a loop, or leave a For Each zone
 * unrunnable. An input takes one wire, so it is judged without the wire it
 * would replace there. */
export function refusesWire(graph: FlowGraph, source: string, target: string, targetPort: string): boolean {
  const edges = graph.edges.filter((edge) => edge.target !== target || edge.targetPort !== targetPort);
  return closesLoop({ ...graph, edges }, source, target) || breaksZone({ ...graph, edges }, source, target);
}

/** The output a reusing node's result is: what its card shows as held and
 * App mode's Generate sits on. A reply's text, never the prompt beside it, which
 * hands the same reply on with its images. */
export function resultPort(node: FlowNodeInstance): FlowPort | undefined {
  return nodePorts(node).outputs.find((port) => port.type !== "prompt");
}

/** Every capability a node's config declares: none, one, or several, as a
 * Prompt asks to read each image it holds. */
export function nodeCapabilities(
  node: Pick<FlowNodeInstance, "type" | "config">,
  wired?: ReadonlySet<string>,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): FlowCapabilityDeclaration[] {
  const declared = definitionOf(node.type, definitions)?.capabilityFor?.(node.config, wired);
  if (declared === undefined) return [];
  return Array.isArray(declared) ? declared : [declared];
}

/** Derives a Flow graph's capability set from its nodes' config, resolved
 * and deduped by key — a Flow never declares one (docs/protocol.md's
 * "Capabilities and grants" section). A path that names nothing asks for
 * nothing: its node fails with why when it runs. A node a run leaves out
 * asks for nothing either. */
export function computeFlowCapabilities(
  graph: FlowGraph,
  flowPath: string,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): FlowCapabilityDeclaration[] {
  const byKey = new Map<string, FlowCapabilityDeclaration>();
  for (const { capability } of runCapabilities(graph, flowPath, undefined, undefined, definitions)) {
    byKey.set(flowCapabilityKey(capability), capability);
  }
  return Array.from(byKey.values());
}

/** Each node a run of `graph` will start that asks for a capability, with
 * it resolved: what the run asks for, all at once, before any node starts.
 * A node in `skip` is answered from what the run is given, so it asks for
 * nothing, as a node the run leaves out doesn't. */
export function runCapabilities(
  graph: FlowGraph,
  flowPath: string,
  skip?: { has(nodeId: string): boolean },
  rowsTable?: string,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): { nodeId: string; capability: FlowCapabilityDeclaration }[] {
  return runRequirements(graph, flowPath, skip, rowsTable, definitions).needs;
}

/** Keep each request's spelling for diagnostics. A grant passed along a
 * wire covers a future value, never a second read of its source. */
export function runRequirements(
  graph: FlowGraph,
  flowPath: string,
  skip: { has(nodeId: string): boolean } | undefined,
  rowsTable: string | undefined,
  definitions: FlowNodeDefinitions,
) {
  const needs: { nodeId: string; capability: FlowCapabilityDeclaration }[] = [];
  const requests: { nodeId: string; declared: string; indirect: boolean; capability: FlowCapabilityDeclaration }[] = [];
  const problems: { nodeId: string; message: string }[] = [];
  const leftOut = nodesLeftOut(graph);
  const wired = wiredOutputs(graph);
  const add = (nodeId: string, ask: FlowCapabilityDeclaration, indirect: boolean) => {
    try {
      const capability = resolveFlowCapability(ask, flowPath);
      needs.push({ nodeId, capability });
      requests.push({ nodeId, declared: "path" in ask ? ask.path : "", indirect, capability });
    } catch (error) {
      problems.push({ nodeId, message: error instanceof Error ? error.message : String(error) });
    }
  };
  for (const node of graph.nodes) {
    if (leftOut.has(node.id) || skip?.has(node.id)) continue;
    const asks = nodeCapabilities(
      withoutReplacedInput(graph, node, definitions),
      wired.get(node.id) ?? new Set(),
      definitions,
    );
    for (const capability of asks) add(node.id, capability, false);
  }
  for (const [nodeId, capability] of [
    ...pathColumns(graph, rowsTable, definitions),
    ...pathClasses(graph, definitions),
  ]) {
    if (!leftOut.has(nodeId) && !skip?.has(nodeId)) add(nodeId, capability, true);
  }
  return { needs, requests, problems, leftOut, wired };
}

/** Each node a run of `graph` will start that needs what only a user gives.
 * A node in `skip` is answered from what the run is given, and a node the
 * run leaves out never starts, so neither needs anyone. */
export function runUserNeeds(
  graph: FlowGraph,
  skip?: { has(nodeId: string): boolean },
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): { nodeId: string; need: UserNeed }[] {
  const leftOut = nodesLeftOut(graph);
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  // A wire from a node the Flow lacks brings nothing, so it leaves its pin
  // to the node's own fallback.
  const wiredInputs = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.source)) continue;
    const ports = wiredInputs.get(edge.target) ?? new Set<string>();
    ports.add(edge.targetPort);
    wiredInputs.set(edge.target, ports);
  }
  const needs: { nodeId: string; need: UserNeed }[] = [];
  for (const node of graph.nodes) {
    if (leftOut.has(node.id) || skip?.has(node.id)) continue;
    const need = definitionOf(node.type, definitions)?.needsUser?.(node.config, wiredInputs.get(node.id) ?? new Set());
    if (need) needs.push({ nodeId: node.id, need });
  }
  return needs;
}

// A wire overrides the stored path or model. Asking for the stored value
// here would grant access the run may never need.
function withoutReplacedInput(
  graph: FlowGraph,
  node: FlowNodeInstance,
  definitions: FlowNodeDefinitions,
): FlowNodeInstance {
  const definition = definitionOf(node.type, definitions);
  const spec = definition?.type === "generateText" ? { portId: "model", configKey: "model" } : definition?.pathInput;
  if (!spec || !graph.edges.some((edge) => edge.target === node.id && edge.targetPort === spec.portId)) return node;
  const { [spec.configKey]: _replaced, ...config } = node.config;
  return { ...node, config };
}

function fieldKey(node: FlowNodeInstance, portId: string, definitions: FlowNodeDefinitions): string {
  if (node.type !== "getField") return "";
  const groups = definitionOf(node.type, definitions)?.slotGroups ?? [];
  for (const spec of groups) {
    if (spec.kind !== "field") continue;
    const slot = slotNumber(spec, portId);
    if (slot !== undefined) return configString(node.config, spec.configKey(slot));
  }
  return "";
}

interface ColumnUse {
  nodeId: string;
  access: WiredAccess;
  column: string;
  // The Load Table's own Table, or none where a Button's selected rows feed
  // the zone.
  table?: string;
}

// Each node a Table column hands its wired path, and where the zone's rows
// come from: a Load Table whose Table the graph names, or a Button.
function columnUses(graph: FlowGraph, definitions: FlowNodeDefinitions): ColumnUse[] {
  const uses: ColumnUse[] = [];
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const into = (nodeId: string, portId: string) =>
    graph.edges.find((edge) => edge.target === nodeId && edge.targetPort === portId);
  for (const zone of flowZones(graph).values()) {
    const list = into(zone.forEach, "list");
    const rows = list && nodesById.get(list.source);
    const fromButton = rows?.type === "button" && list?.sourcePort === "selected_rows";
    const fromTable = rows?.type === "loadTableRows" && list?.sourcePort === "rows" && !into(rows.id, PATH_PORT);
    const table = fromTable ? configString(rows.config, "tablePath") : "";
    if (!fromButton && !table) continue;
    for (const edge of graph.edges) {
      const getter = nodesById.get(edge.source);
      const target = nodesById.get(edge.target);
      if (getter?.type !== "getField" || !target || !zone.members.has(getter.id) || !zone.members.has(target.id))
        continue;
      const object = into(getter.id, "object");
      if (object?.source !== zone.forEach || object.sourcePort !== "item") continue;
      const spec = definitionOf(target.type, definitions)?.pathInput;
      if (!spec || !isWiredAccess(spec.access) || spec.configKey === "folderPath" || edge.targetPort !== spec.portId)
        continue;
      const column = fieldKey(getter, edge.sourcePort, definitions);
      if (!column || columnIdOf(column) !== column) continue;
      uses.push({ nodeId: target.id, access: spec.access, column, ...(table ? { table } : {}) });
    }
  }
  return uses;
}

/** The columns a Button's selected rows hand a node in a zone, by the
 * access they're read or written with: the keys a host accepts for
 * whichever Table a toolkit runs in, though the graph names none. */
export function rowColumnUses(
  graph: FlowGraph,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): { access: WiredAccess; column: string }[] {
  return columnUses(graph, definitions).flatMap(({ access, column, table }) =>
    table === undefined ? [{ access, column }] : [],
  );
}

/** A column grant's key read back: `readColumn:<address>#<column id>` or
 * `writeColumn:…`, split at its first colon and its last `#`. */
export function columnCapabilityOfKey(key: string): FlowReadColumnCapability | FlowWriteColumnCapability | undefined {
  const colon = key.indexOf(":");
  const hash = key.lastIndexOf("#");
  const type = key.slice(0, colon);
  if (colon === -1 || hash <= colon || (type !== "readColumn" && type !== "writeColumn")) return undefined;
  const capability = { type, path: key.slice(colon + 1, hash), column: key.slice(hash + 1) } as const;
  return columnIdOf(capability.column) === capability.column && flowCapabilityKey(capability) === key
    ? capability
    : undefined;
}

/** Each node a Table column hands its wired path, with the column grant it
 * asks for in place of each file's (docs/protocol.md, For Each zones): a Get
 * Field on a zone's item wires the column straight in, and the zone's rows
 * come from a Load Table whose Table the graph names, or from a Button
 * clicked in `rowsTable`. A key that isn't a column id names no column. */
export function pathColumns(
  graph: FlowGraph,
  rowsTable?: string,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): Map<string, FlowReadColumnCapability | FlowWriteColumnCapability> {
  const columns = new Map<string, FlowReadColumnCapability | FlowWriteColumnCapability>();
  for (const { nodeId, access, column, table } of columnUses(graph, definitions)) {
    const path = table ?? rowsTable;
    if (path) columns.set(nodeId, { type: access === "read" ? "readColumn" : "writeColumn", path, column });
  }
  return columns;
}

/** Each node a configured Load Class hands its wired path to, with that
 * Class's grant in place of each note's (docs/protocol.md, Wired paths):
 * wired from its `path`, or from a Get Field reading `file.path` on its
 * `row`, or on a For Each item whose list is its `rows`, the Get Field and
 * the node both in that zone. Only a read: the grant writes nothing. */
export function pathClasses(
  graph: FlowGraph,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): Map<string, FlowReadClassCapability> {
  const classes = new Map<string, FlowReadClassCapability>();
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const zones = flowZones(graph);
  const into = (nodeId: string, portId: string) =>
    graph.edges.find((edge) => edge.target === nodeId && edge.targetPort === portId);
  // The Class a Load Class names, while no wire replaces it.
  const classOf = (nodeId: string, port: string, sourcePort: string): string | undefined => {
    const loader = nodesById.get(nodeId);
    if (loader?.type !== LOAD_CLASS_NODE_TYPE || sourcePort !== port || into(loader.id, PATH_PORT)) return undefined;
    return configString(loader.config, "classPath") || undefined;
  };
  for (const node of graph.nodes) {
    const spec = definitionOf(node.type, definitions)?.pathInput;
    const edge = spec?.access === "read" ? into(node.id, spec.portId) : undefined;
    const source = edge && nodesById.get(edge.source);
    if (!edge || !source) continue;
    let path = classOf(source.id, "path", edge.sourcePort);
    const object =
      fieldKey(source, edge.sourcePort, definitions) === "file.path" ? into(source.id, "object") : undefined;
    if (object) {
      path = classOf(object.source, "row", object.sourcePort);
      const zone = object.sourcePort === "item" ? zones.get(object.source) : undefined;
      const list = zone && into(zone.forEach, "list");
      if (list && zone.members.has(source.id) && zone.members.has(node.id)) {
        path = classOf(list.source, "rows", list.sourcePort);
      }
    }
    if (path) classes.set(node.id, { type: "readClass", path });
  }
  return classes;
}

/** Only an active wire or a Resolve References, whose text can name any
 * media file, can ask for a computed path. Neither lets the run skip the
 * grant for that path. */
export function wiredPathAccess(
  graph: FlowGraph,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): Set<WiredPin> {
  const access = new Set<WiredPin>();
  const leftOut = nodesLeftOut(graph);
  const wiredInto = (nodeId: string, portId: string) =>
    graph.edges.some((edge) => edge.target === nodeId && edge.targetPort === portId);
  for (const node of graph.nodes) {
    if (leftOut.has(node.id)) continue;
    const definition = definitionOf(node.type, definitions);
    const spec = definition?.pathInput;
    if (spec && spec.access !== "show" && wiredInto(node.id, spec.portId)) access.add(spec.access);
    if (definition?.contextPort && wiredInto(node.id, definition.contextPort)) access.add("context");
    if (definition?.type === "generateText" && (wiredInto(node.id, "model") || !configString(node.config, "model")))
      access.add("textModel");
    if (definition?.type === RESOLVE_REFERENCES_NODE_TYPE) access.add("referenceMedia");
  }
  return access;
}

/** Each node's outputs that have a wire, by node id. */
export function wiredOutputs(graph: FlowGraph): Map<string, Set<string>> {
  const wired = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    const ports = wired.get(edge.source) ?? new Set<string>();
    ports.add(edge.sourcePort);
    wired.set(edge.source, ports);
  }
  return wired;
}

type WiredCapability =
  | FlowReadFileCapability
  | FlowWriteDocumentCapability
  | FlowGenerateImageCapability
  | FlowGenerateVideoCapability
  | FlowReadClassCapability
  | FlowReadDocumentsCapability
  | FlowSendContextCapability;

const WIRED_KEY_TYPES: Record<string, WiredPath> = {
  readFile: "read",
  writeDocument: "write",
  generateImage: "generateImage",
  generateVideo: "generateVideo",
  readClass: "class",
  readDocuments: "documents",
  sendContext: "context",
};

// A file's read or write, which a Table column may hand a node; a folder a
// generation goes into is asked for on its own.
function isWiredAccess(use: PathUse): use is WiredAccess {
  return use === "read" || use === "write";
}

/** The capability a wire's path asks for, or undefined when a wire may not
 * ask for it: the graph wires no such pin, or the path isn't an address in
 * its one spelling (a run resolves a wire's text before it asks), or it
 * names a hidden entry. Each path is its own key, so a grant for one file
 * says nothing about another.
 *
 * A context's path is a scope's folder, the space's or a library's. */
export function wiredCapability(
  access: ReadonlySet<WiredPin>,
  kind: WiredPath,
  path: string,
): WiredCapability | undefined {
  if (!isDeclaredAddress(path)) return undefined;
  const rooted = parseRootedPath(path);
  const media = kind === "read" && access.has("referenceMedia") && referenceKind(rooted.path);
  if (!access.has(kind) && !media) return undefined;
  if (isHiddenPath(rooted.path)) return undefined;
  if (kind === "context") return { type: "sendContext", path };
  if (kind === "write") return { type: "writeDocument", path };
  if (kind === "read") return { type: "readFile", path };
  if (kind === "class") return { type: "readClass", path };
  if (kind === "documents") return { type: "readDocuments", path };
  return { type: kind, path };
}

/** A wire or the host default can change the agent without editing the Flow. */
export function wiredCapabilityOfKey(
  access: ReadonlySet<WiredPin>,
  key: string,
): WiredCapability | FlowUseAgentCapability | undefined {
  if ((key === "useClaudeCode" || key === "useCodex" || key === "useAntigravity") && access.has("textModel"))
    return { type: key };
  const colon = key.indexOf(":");
  if (colon === -1) return undefined;
  const type = key.slice(0, colon);
  const kind = Object.hasOwn(WIRED_KEY_TYPES, type) ? WIRED_KEY_TYPES[type] : undefined;
  const capability = kind && wiredCapability(access, kind, key.slice(colon + 1));
  return capability && flowCapabilityKey(capability) === key ? capability : undefined;
}

/** Keep dynamic grants in Permissions while the graph can use them.
 * Otherwise the user could neither see nor revoke them. A folder's stays
 * whatever the graph holds, and its row stands for each read under it. */
export function flowPermissionRows(
  graph: FlowGraph,
  granted: Iterable<string>,
  flowPath: string,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): FlowCapabilityDeclaration[] {
  const rows = computeFlowCapabilities(graph, flowPath, definitions);
  const listed = new Set(rows.map(flowCapabilityKey));
  const access = wiredPathAccess(graph, definitions);
  const held = new Set(granted);
  for (const key of held) {
    if (listed.has(key)) continue;
    const capability = wiredCapabilityOfKey(access, key);
    if (capability) {
      const fromWire =
        "path" in capability &&
        capability.type !== "sendContext" &&
        (capability.type !== "readFile" || access.has("read"));
      rows.push(fromWire ? { ...capability, wired: true } : capability);
    } else if (key.startsWith(LAYERS_KEY)) rows.push({ type: "readLayers", path: key.slice(LAYERS_KEY.length) });
    else {
      const folder = readFolderOfKey(key);
      if (folder) rows.push(folder);
    }
  }
  return rows.filter((row) => !heldByFolder(held, flowCapabilityKey(row)));
}

const LAYERS_KEY = "readLayers:";
