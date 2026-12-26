// A Flow, Table, Class, Applet or canvas the assistant proposes, checked
// before the user sees it: a problem goes back to the model, which can fix it
// within the turn, so what reaches the user opens as it says. What the host
// derives, from the space or the file itself, it fills in as the file's own
// editor would. Anything else passes as written.

import path from "node:path";
import { type HTMLElement, parse } from "node-html-parser";
import { ADD_ROW_NODE_TYPE } from "../protocol/addRowNode.ts";
import { contentHashFor, parseAppletFile } from "../protocol/appletFile.ts";
import { APPLET_NODE_TYPE, appletComputes, appletNodeConfig } from "../protocol/appletNode.ts";
import { parseCanvasFile } from "../protocol/canvasFile.ts";
import { parseClassFile } from "../protocol/classFile.ts";
import { columnPinsConfig, recordColumns } from "../protocol/columnPins.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { serializeFlowFile } from "../protocol/flowHtml.ts";
import { definitionOf, FLOW_NODE_REGISTRY, nodeCapabilities } from "../protocol/flowNodes.ts";
import { flowAuthoringProblems, nodeName, problemKey, problemLine } from "../protocol/flowProblems.ts";
import { graphSlots } from "../protocol/flowSlots.ts";
import {
  canvasPinLayers,
  LOAD_CANVAS_NODE_TYPE,
  loadCanvasConfig,
  recordCanvasLayers,
} from "../protocol/loadCanvasNode.ts";
import { MAKE_OBJECT_NODE_TYPE } from "../protocol/makeObjectNode.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import { resolveDeclaredPath } from "../protocol/relativeReference.ts";
import { dirnameOf, formatRootedPath } from "../protocol/rootedPath.ts";
import { parseTableFile } from "../protocol/tableFile.ts";
import { serializeTableFile } from "../protocol/tableHtml.ts";
import {
  type AppletManifest,
  appletRefusal,
  FIELD_VALUE_TYPES,
  type FlowFile,
  type FlowGraph,
  type FlowNodeInstance,
  isAppletFile,
  isCanvasFile,
  isClassFile,
  isColumnType,
  isFlowFile,
  isTableFile,
  newTableRow,
  type TableFile,
  type TableRow,
  vectorImageMediaTypeForPath,
} from "../protocol/types.ts";
import { UPDATE_ROW_NODE_TYPE } from "../protocol/updateRowNode.ts";
import { TABLE_SHAPE_KEYS, tableShapeOf, WRITE_TABLE_NODE_TYPE } from "../protocol/writeTableNode.ts";
import { gatherAppletImports, type ImportReader, readAppletImports } from "./appletImports.ts";
import { checkCanvas } from "./canvasChange.ts";
import { contentFiles } from "./contentFiles.ts";
import { readAppletFile } from "./readAppletFile.ts";
import { type Access, isSpaceTarget, type ResolvedRootedPath, resolveHeldPath } from "./rootedFiles.ts";
import { isPrivateFile } from "./tree.ts";

/** The files and folders proposed along with a proposal, by address, which
 * its paths find before the space's: a file by its text. */
export interface ProposedEntries {
  at(address: string): { text: string } | "folder" | undefined;
}

export interface CheckedProposal {
  /** The file as the user will see it. */
  content: string;
  /** Why it can't be proposed; empty when it can. */
  problems: string[];
  /** The proposed entries its paths found, by address: the ones to write
   * before it. */
  needs: string[];
}

// A problem as the model reads it, and what it is: an edit that renames a
// node keeps the problem that node already had, which a comparison of the
// words would count as new.
interface Found {
  line: string;
  key: string;
}

interface Checked {
  content: string;
  problems: Found[];
}

// A problem that is its words, as every one outside a Flow's graph is.
const said = (lines: readonly string[]): Found[] => lines.map((line) => ({ line, key: line }));
const lines = (found: readonly Found[]): string[] => [...new Set(found.map((problem) => problem.line))];

// Where a proposal's paths lead: to an entry proposed with it first, then
// to the space. Each proposed entry found is one it needs.
interface Lookup {
  spaceRoot: string;
  proposed?: ProposedEntries;
  needs: Set<string>;
}

// A restricted view resolves every dependency itself. A miss must never
// fall through to a physical file.
export interface FlowReferences {
  at(address: string, access: Access): "folder" | { text: string } | undefined;
  /** A file an Applet imports. */
  readonly imported: ImportReader;
}
type FlowLookup = Lookup | FlowReferences;

/** What the model is told of the settings below: writing one changes nothing. */
export const RECORDED_GUIDE =
  "Some of a Flow node's settings are Pragma's to write, and what you put there is replaced: what the node records " +
  "of the Applet, Table or canvas it names, such as `ports`, `outputs`, `columns` and `layers`. Where a wire doesn't " +
  "fit a pin, convert its value with a node between them.";

// What a node records of the file it names, by the setting that names it.
// The user has no control for any of it, so what a proposal writes there
// never counts: each is as the Flow had it, then as the file gives it now.
const RECORDED: Record<string, { source: string; keys: readonly string[] }> = {
  [APPLET_NODE_TYPE]: { source: "appletPath", keys: ["appletHash", "ports", "outputs"] },
  [MAKE_OBJECT_NODE_TYPE]: { source: "tablePath", keys: ["columns"] },
  [ADD_ROW_NODE_TYPE]: { source: "tablePath", keys: ["columns"] },
  [UPDATE_ROW_NODE_TYPE]: { source: "tablePath", keys: ["columns"] },
  [WRITE_TABLE_NODE_TYPE]: { source: "tablePath", keys: TABLE_SHAPE_KEYS },
  [LOAD_CANVAS_NODE_TYPE]: { source: "canvasPath", keys: ["layers"] },
};

/** `before` is the file a proposal replaces, when it replaces one. An edit
 * answers only for the problems it adds: what the file already had is the
 * user's to fix, and no reason to refuse the change they asked for. */
export async function checkProposal(
  spaceRoot: string,
  relativePath: string,
  content: string,
  before?: string,
  proposed?: ProposedEntries,
): Promise<CheckedProposal> {
  const lookup: Lookup = { spaceRoot, proposed, needs: new Set() };
  const checked = await checkKind(lookup, relativePath, content, before);
  const needs = [...lookup.needs];
  if (before === undefined || checked.problems.length === 0) {
    return { content: checked.content, problems: lines(checked.problems), needs };
  }
  // A Flow is its own past here, or what it records would read as proposed.
  const past = isFlowFile(relativePath) ? before : undefined;
  const was = await checkKind({ ...lookup, needs: new Set() }, relativePath, before, past);
  return { content: checked.content, problems: lines(addedProblems(checked.problems, was.problems)), needs };
}

// What an edit is to answer for.
function addedProblems(found: readonly Found[], had: readonly Found[]): Found[] {
  const old = new Set(had.map((problem) => problem.key));
  return found.filter(({ key }) => !old.has(key));
}

// A blank file is a new, empty document of any kind, and passes. Over a canvas
// it would take the locked layers with the rest.
async function checkKind(lookup: Lookup, relativePath: string, content: string, before?: string): Promise<Checked> {
  if (!content.trim() && !(isCanvasFile(relativePath) && before?.trim())) return { content, problems: [] };
  if (isFlowFile(relativePath)) {
    const prior = before === undefined ? undefined : parseFlowFile(before);
    return checkFlow(lookup, relativePath, content, parseFlowFile(content), prior?.graph);
  }
  if (isTableFile(relativePath)) {
    const table = checkTable(content, before);
    return { content: table.content, problems: said(table.problems) };
  }
  if (isCanvasFile(relativePath)) {
    const canvas = await checkCanvas(content, relativePath, before, async (address) => {
      const found = await findEntry(lookup, "", address, "read");
      return typeof found === "string" ? found : found.isDirectory ? `"${address}" is a folder.` : undefined;
    });
    return { content: canvas.content, problems: said(canvas.problems) };
  }
  const read = (dir: string, manifest: AppletManifest) =>
    readAppletImports(lookup.spaceRoot, dir, manifest, proposedSource(lookup));
  return { content, problems: said(await sourceProblems(relativePath, content, read)) };
}

type Imports = (appletDir: string, manifest: AppletManifest) => ReturnType<typeof gatherAppletImports>;

// What is wrong with a kind that passes as written.
async function sourceProblems(relativePath: string, content: string, imports: Imports): Promise<string[]> {
  if (isClassFile(relativePath)) return classProblems(content);
  if (isAppletFile(relativePath)) return appletProblems(imports, relativePath, content);
  return vectorImageMediaTypeForPath(relativePath) ? vectorProblems(content) : [];
}

/** The problems a change adds to a Class, an Applet or a vector image, read
 * through a view that supplies what an Applet imports. */
export async function checkSourceInView(
  imported: ImportReader,
  target: string,
  content: string,
  before?: string,
): Promise<string[]> {
  const imports: Imports = (dir, manifest) => gatherAppletImports(imported, dir, manifest);
  const problems = await sourceProblems(target, content, imports);
  if (!problems.length || before === undefined) return problems;
  return lines(addedProblems(said(problems), said(await sourceProblems(target, before, imports))));
}

// A Flow is written as its editor writes one, filled in or not: a model's own
// layout would show an edit of one setting as a rewrite of the whole graph,
// and the editor's next save would rewrite it again. `prior` is the graph the
// Flow had, for one that changes.
async function checkFlow(
  lookup: FlowLookup,
  relativePath: string,
  content: string,
  file: FlowFile | undefined,
  prior?: FlowGraph,
): Promise<Checked> {
  if (!file) {
    return {
      content,
      problems: said([
        'It isn\'t a Flow Pragma can read: it needs <html data-format="flow">, and a graph block of JSON.',
      ]),
    };
  }
  const flowDir = dirnameOf(relativePath);
  const graph = structuredClone(file.graph);
  const problems: string[] = [];
  const priorNodes = new Map(prior?.nodes.map((node) => [node.id, node]));
  for (const node of graph.nodes) {
    const named = priorNodes.get(node.id);
    const had = named?.type === node.type ? named.config : {};
    keepRecorded(node, had);
    if (node.type === APPLET_NODE_TYPE) problems.push(...(await fillAppletNode(lookup, flowDir, node)));
    if (node.type === MAKE_OBJECT_NODE_TYPE) problems.push(...(await fillMakeObjectNode(lookup, flowDir, node)));
    if (Object.hasOwn(WRITES_TO, node.type)) problems.push(...(await fillRowWriter(lookup, flowDir, node, graph)));
    if (node.type === WRITE_TABLE_NODE_TYPE) problems.push(...(await fillWriteTable(lookup, flowDir, node)));
    if (node.type === LOAD_CANVAS_NODE_TYPE) problems.push(...(await fillLoadCanvas(lookup, flowDir, node, graph)));
    fillSlots(node, graph);
  }
  problems.push(...(await pathProblems(lookup, flowDir, graph)));
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const found = flowAuthoringProblems(graph).map((problem) => ({
    line: problemLine(problem, nodesById),
    key: problemKey(problem),
  }));

  const { version, name, metadata } = file;
  return {
    content: serializeFlowFile({ version, name, metadata, graph }),
    problems: [...said(problems), ...found],
  };
}

/** A Flow as a restricted view has it. `priorFiles` reads for `before` alone, so
 * what only the old text named is never taken for a need of the new one. */
export async function checkFlowInView(
  files: FlowReferences,
  target: string,
  content: string,
  before?: string,
  priorFiles = files,
) {
  const prior = before === undefined ? undefined : parseFlowFile(before);
  const file = parseFlowFile(content);
  const refuse = (reason: string) => ({ content, problems: [reason] });
  if (file?.version !== "1.0" || (before !== undefined && prior?.version !== file.version))
    return refuse("Expected a readable version 1.0 Flow.");
  if (
    prior &&
    (prior.name !== file.name || JSON.stringify(prior.metadata ?? []) !== JSON.stringify(file.metadata ?? []))
  )
    return refuse("Preserve the Flow's name and metadata.");
  const graph = parse(content).querySelector('script[data-role="graph"]')?.textContent;
  if (!graph?.trim()) return refuse("Include the complete Flow graph.");
  const raw = JSON.parse(graph);
  if (
    !Array.isArray(raw?.nodes) ||
    !Array.isArray(raw?.edges) ||
    raw.nodes.length !== file.graph.nodes.length ||
    raw.edges.length !== file.graph.edges.length
  )
    return refuse("Include every node and wire with its required fields.");
  const checked = await checkFlow(files, target, content, file, prior?.graph);
  if (!checked.problems.length || !prior || before === undefined)
    return { content: checked.content, problems: lines(checked.problems) };
  const was = await checkFlow(priorFiles, target, before, prior, prior.graph);
  return { content: checked.content, problems: lines(addedProblems(checked.problems, was.problems)) };
}

interface FoundEntry extends ResolvedRootedPath {
  isDirectory: boolean;
  /** A proposed file's text, which isn't on disk yet. */
  text?: string;
}

// Where a path a Flow names leads, resolved from the Flow's folder as a run
// resolves it, or why it leads nowhere. A private document reads as absent,
// as in every listing the assistant gets, so a check never tells the model one
// is there; no path names a hidden entry. `folderOnly` is for a file a run
// may create.
async function findEntry(
  lookup: Lookup,
  flowDir: string,
  declared: string,
  access: Access,
  folderOnly = false,
): Promise<FoundEntry | string> {
  let resolved: ResolvedRootedPath;
  try {
    resolved = resolveHeldPath(lookup.spaceRoot, formatRootedPath(resolveDeclaredPath(flowDir, declared)), access);
  } catch (error) {
    return `"${declared}" can't be used: ${error instanceof Error ? error.message : String(error)}`;
  }
  const absent = folderOnly ? `"${declared}" is in a folder that isn't there.` : `"${declared}" isn't there.`;
  const proposed = proposedEntry(lookup, resolved, folderOnly);
  if (proposed === "absent") return absent;
  if (proposed) return proposed;
  const target = folderOnly ? path.dirname(resolved.filePath) : resolved.filePath;
  if (!folderOnly && (await isPrivateFile(target))) return absent;
  try {
    const entry = await contentFiles.stat(target);
    if (folderOnly && !entry.isDirectory()) return absent;
    return { ...resolved, isDirectory: entry.isDirectory() };
  } catch {
    return absent;
  }
}

// The proposed entry a resolved path names, or the folder it goes in with
// `folderOnly`, found as the space's would be: a private document is absent.
function proposedEntry(
  lookup: Lookup,
  resolved: ResolvedRootedPath,
  folderOnly: boolean,
): FoundEntry | "absent" | undefined {
  const { root, path: inside } = resolved.rooted;
  const address = formatRootedPath({ root, path: folderOnly ? dirnameOf(inside) : inside });
  const entry = lookup.proposed?.at(address);
  if (entry === undefined) return undefined;
  if (entry !== "folder" && (folderOnly || isPrivateContent(address, entry.text))) return "absent";
  lookup.needs.add(address);
  return entry === "folder"
    ? { ...resolved, isDirectory: true }
    : { ...resolved, isDirectory: false, text: entry.text };
}

// An Applet's import proposed along with it, by its space path.
const proposedSource =
  (lookup: Lookup) =>
  (spacePath: string): string | undefined => {
    const entry = lookup.proposed?.at(spacePath);
    if (entry === undefined || entry === "folder") return undefined;
    lookup.needs.add(spacePath);
    return entry.text;
  };

function keepRecorded(node: FlowNodeInstance, had: Record<string, unknown>): void {
  if (!Object.hasOwn(RECORDED, node.type)) return;
  const { source, keys } = RECORDED[node.type];
  for (const key of keys) {
    const kept = had[source] === node.config[source] ? had[key] : undefined;
    if (kept === undefined) delete node.config[key];
    else node.config[key] = kept;
  }
}

// What an Applet node records of its Applet: its hash and ports, and its name
// for an untitled node. One it can't read whole leaves the node as it is, or
// the hash of part of its code would stand for it.
async function fillAppletNode(lookup: FlowLookup, flowDir: string, node: FlowNodeInstance): Promise<string[]> {
  const name = nodeName(node, FLOW_NODE_REGISTRY[APPLET_NODE_TYPE]);
  const { appletPath } = appletNodeConfig(node.config);
  if (!appletPath) return [`${name}: it names no Applet; "appletPath" is the Applet it shows.`];
  const found = await flowEntry(lookup, flowDir, appletPath, "read");
  if (typeof found === "string") return [`${name}: ${found}`];
  if (found.isDirectory || !isAppletFile(found.filePath)) return [`${name}: "${appletPath}" isn't an Applet.`];
  const { manifest, html } =
    found.text === undefined ? await readAppletFile(found.filePath) : parseAppletFile(found.text);
  const at = "rooted" in found ? (isSpaceTarget(found) ? found.rooted.path : appletPath) : found.filePath;
  const { imports, error } =
    "spaceRoot" in lookup
      ? await readAppletImports(lookup.spaceRoot, dirnameOf(at), manifest, proposedSource(lookup))
      : await gatherAppletImports(lookup.imported, dirnameOf(at), manifest);
  const problems = [error, appletRefusal(manifest)].filter((problem) => problem !== undefined);
  if (problems.length) return problems.map((problem) => `${name}: ${problem}`);
  node.config.appletHash = contentHashFor(
    html,
    imports.map((entry) => entry.source),
  );
  node.config.ports = manifest.ports ?? { inputs: [], outputs: [] };
  const title = manifest.meta?.name?.trim();
  if (!node.label && title) node.label = title;
  return [];
}

// A Make Object node's columns, from its Table as it is.
async function fillMakeObjectNode(lookup: FlowLookup, flowDir: string, node: FlowNodeInstance): Promise<string[]> {
  const name = nodeName(node, FLOW_NODE_REGISTRY[MAKE_OBJECT_NODE_TYPE]);
  const { tablePath } = columnPinsConfig(node.config);
  if (!tablePath) return [`${name}: it names no Table; "tablePath" is the Table whose columns it takes.`];
  const table = await readTable(lookup, flowDir, tablePath, "read");
  if (typeof table === "string") return [`${name}: ${table}`];
  node.config.columns = recordColumns(table.columns);
  return [];
}

// What an Add Row's or Update Row's Table is to it, in a problem's words.
const WRITES_TO: Record<string, string> = { [ADD_ROW_NODE_TYPE]: "adds to", [UPDATE_ROW_NODE_TYPE]: "updates" };

// An Add Row or Update Row node writes a Table that is already there, the
// one dragged in or one a wire names. The one dragged in gives its column
// pins.
async function fillRowWriter(
  lookup: FlowLookup,
  flowDir: string,
  node: FlowNodeInstance,
  graph: FlowGraph,
): Promise<string[]> {
  const definition = FLOW_NODE_REGISTRY[node.type];
  const name = nodeName(node, definition);
  const { tablePath } = columnPinsConfig(node.config);
  if (!tablePath) {
    const port = definition?.pathInput?.portId;
    const wired = graph.edges.some((edge) => edge.target === node.id && edge.targetPort === port);
    const writes = WRITES_TO[node.type];
    return wired
      ? []
      : [`${name}: it names no Table; "tablePath" is the Table it ${writes}, unless a wire brings one.`];
  }
  const table = await readTable(lookup, flowDir, tablePath, "write");
  if (typeof table === "string") return [`${name}: ${table}`];
  node.config.columns = recordColumns(table.columns);
  return [];
}

// A Write Table node's columns and layout, from the Table it is shaped by.
async function fillWriteTable(lookup: FlowLookup, flowDir: string, node: FlowNodeInstance): Promise<string[]> {
  const { tablePath } = columnPinsConfig(node.config);
  if (!tablePath) return [];
  const table = await readTable(lookup, flowDir, tablePath, "read");
  if (typeof table === "string") return [`${nodeName(node, FLOW_NODE_REGISTRY[WRITE_TABLE_NODE_TYPE])}: ${table}`];
  const shape = tableShapeOf(table);
  for (const key of TABLE_SHAPE_KEYS) {
    if (shape[key] === undefined) delete node.config[key];
    else node.config[key] = shape[key];
  }
  return [];
}

// A Load Canvas node's pins, from its canvas. A layer gone from it keeps its
// name while a wire still goes there, as on the node's card.
async function fillLoadCanvas(
  lookup: FlowLookup,
  flowDir: string,
  node: FlowNodeInstance,
  graph: FlowGraph,
): Promise<string[]> {
  const { canvasPath, layers: saved } = loadCanvasConfig(node.config);
  if (!canvasPath) return [];
  const found = await flowEntry(lookup, flowDir, canvasPath, "read");
  // Reported with every other path that leads nowhere (pathProblems).
  if (typeof found === "string") return [];
  const canvas =
    !found.isDirectory && isCanvasFile(found.filePath) ? parseCanvasFile(await entryText(found)) : undefined;
  if (!canvas) {
    const name = nodeName(node, FLOW_NODE_REGISTRY[LOAD_CANVAS_NODE_TYPE]);
    return [`${name}: "${canvasPath}" isn't a canvas Pragma can read.`];
  }
  const wired = new Set(graph.edges.filter((edge) => edge.target === node.id).map((edge) => edge.targetPort));
  const layers = recordCanvasLayers(canvasPinLayers(canvas.layers), saved, wired);
  if (JSON.stringify(layers) !== JSON.stringify(saved)) node.config.layers = layers;
  return [];
}

type FlowEntry = FoundEntry | { isDirectory: boolean; filePath: string; text: string };

async function entryText(found: FlowEntry): Promise<string> {
  return "rooted" in found ? (found.text ?? (await contentFiles.readText(found.filePath))) : found.text;
}

async function flowEntry(
  lookup: FlowLookup,
  flowDir: string,
  declared: string,
  access: Access,
  folderOnly = false,
): Promise<FlowEntry | string> {
  if ("spaceRoot" in lookup) return findEntry(lookup, flowDir, declared, access, folderOnly);
  try {
    const address = formatRootedPath(resolveDeclaredPath(flowDir, declared));
    const entry = lookup.at(folderOnly ? dirnameOf(address) : address, access);
    if (entry === "folder") return { isDirectory: true, filePath: address, text: "" };
    if (!folderOnly && entry) return { isDirectory: false, filePath: address, text: entry.text };
  } catch {
    // Invalid and inaccessible references disclose the same information.
  }
  return `"${declared}" is unavailable in this thread.`;
}

async function readTable(
  lookup: FlowLookup,
  flowDir: string,
  tablePath: string,
  use: Access,
): Promise<TableFile | string> {
  const found = await flowEntry(lookup, flowDir, tablePath, use);
  if (typeof found === "string") return found;
  if (!found.isDirectory && isTableFile(found.filePath)) {
    const table = parseTableFile(await entryText(found));
    if (table) return table;
  }
  return `"${tablePath}" isn't a Table Pragma can read.`;
}

function fillSlots(node: FlowNodeInstance, graph: FlowGraph): void {
  for (const spec of definitionOf(node.type)?.slotGroups ?? []) {
    const slots = graphSlots(spec, node, graph.edges).filter((slot) => slot > spec.floor);
    if (slots.length || Array.isArray(node.config[spec.slotsKey])) node.config[spec.slotsKey] = slots;
  }
}

// A path a node's capability names has to lead somewhere when it first runs.
// A file a node writes may be new, but not the folder it goes in.
async function pathProblems(lookup: FlowLookup, flowDir: string, graph: FlowGraph): Promise<string[]> {
  const problems: string[] = [];
  for (const node of graph.nodes) {
    const definition = FLOW_NODE_REGISTRY[node.type];
    // An Add Row's or Update Row's Table was read to fill the node in.
    if (Object.hasOwn(WRITES_TO, node.type)) continue;
    for (const capability of nodeCapabilities(node)) {
      if (!("path" in capability)) continue;
      const generates = capability.type === "generateImage" || capability.type === "generateVideo";
      const writes = capability.type === "writeDocument" || generates;
      const found = await flowEntry(
        lookup,
        flowDir,
        capability.path,
        writes ? "write" : "read",
        capability.type === "writeDocument",
      );
      if (typeof found === "string") problems.push(`${nodeName(node, definition)}: ${found}`);
      else if (generates && !found.isDirectory) {
        problems.push(`${nodeName(node, definition)}: "${capability.path}" isn't a folder.`);
      }
    }
  }
  return problems;
}

// A row the proposal adds gets an id, as every row a host makes does; a row
// the file already had stays as written, with an id or without: one whose id
// it carries, or one with the same cells as a row of the file that has none.
// A proposal given ids is written as the Table's editor writes one; one given
// none is shown as the model wrote it.
function checkTable(content: string, before: string | undefined): { content: string; problems: string[] } {
  const problems = tableProblems(content);
  const proposed = parseTableFile(content);
  if (problems.length > 0 || !proposed) return { content, problems };
  const old = before?.trim() ? (parseTableFile(before)?.rows ?? []) : [];
  const unnamed = old.filter((row) => !row.id);
  const same = (a: TableRow, b: TableRow) =>
    proposed.columns.every(({ id }) => (a.values[id] ?? "") === (b.values[id] ?? ""));
  const now = new Date();
  const rows: TableRow[] = [];
  let added = false;
  for (const row of proposed.rows) {
    const had = row.id ? -1 : unnamed.findIndex((candidate) => same(candidate, row));
    if (had !== -1) unnamed.splice(had, 1);
    if (row.id || had !== -1) {
      rows.push(row);
      continue;
    }
    rows.push(newTableRow({ columns: proposed.columns, rows: [...rows, ...proposed.rows, ...old] }, row.values, now));
    added = true;
  }
  return added ? { content: serializeTableFile({ ...proposed, rows }), problems } : { content, problems };
}

function tableProblems(content: string): string[] {
  if (!parseTableFile(content)) return ['It isn\'t a Table Pragma can read: it needs <html data-format="table">.'];
  return fieldProblems("column", [parse(content).querySelectorAll("table[data-role=data] thead th")]);
}

// A view lists the fields it shows by key, comma-separated.
function classProblems(content: string): string[] {
  if (!parseClassFile(content)) {
    return ['It isn\'t a Class Pragma can read: it needs <html data-format="class">.'];
  }
  const fields = parse(content).querySelectorAll("table[data-role=fields] thead th");
  const commas = fields
    .map((field) => field.getAttribute("data-field") ?? "")
    .filter((key) => key.includes(","))
    .map((key) => `The field "${key}" has a comma in its key, which a view's data-fields can't list.`);
  return [...fieldProblems("field", [fields]), ...commas];
}

// A column or field the reader would type as text whatever it says, or that
// a Flow couldn't name.
function fieldProblems(noun: "column" | "field", groups: HTMLElement[][]): string[] {
  const types: readonly string[] = FIELD_VALUE_TYPES.filter((type) => noun === "field" || isColumnType(type));
  const problems: string[] = [];
  for (const elements of groups) {
    const ids = new Set<string>();
    for (const element of elements) {
      const id = element.getAttribute("data-field") ?? "";
      const type = element.getAttribute("data-type");
      const label = element.textContent.trim();
      if (!id) problems.push(`The ${noun} "${label}" has no data-field id.`);
      else if (ids.has(id)) problems.push(`Two ${noun}s are "${id}"; an id names one ${noun}.`);
      ids.add(id);
      if (type !== undefined && !types.includes(type)) {
        problems.push(`The ${noun} "${id || label}" is a "${type}", a type Pragma doesn't have: ${types.join(", ")}.`);
      }
    }
  }
  return problems;
}

// What an Applet's reader would quietly drop, and what a Flow would refuse.
async function appletProblems(imports: Imports, relativePath: string, content: string): Promise<string[]> {
  const script = parse(content).querySelector('script[data-role="manifest"]');
  if (!script) return [];
  let declared: { ports?: Record<string, unknown> };
  try {
    declared = JSON.parse(script.textContent) ?? {};
  } catch {
    return ["Its manifest isn't JSON, so the Applet would open with none."];
  }
  const { manifest } = parseAppletFile(content);
  const problems: string[] = [];
  for (const direction of ["inputs", "outputs"] as const) {
    const listed = declared.ports?.[direction];
    const dropped = (Array.isArray(listed) ? listed.length : 0) - (manifest.ports?.[direction].length ?? 0);
    if (dropped > 0) {
      problems.push(
        `${dropped} of its ${direction} would be dropped: a port needs an id of its own and a Flow port type.`,
      );
    }
  }
  const refusal = appletRefusal(manifest);
  if (refusal) problems.push(refusal);
  // An import may be what calls it, and none is read here.
  if (appletComputes(manifest.ports) && !manifest.imports?.length && !content.includes("compute")) {
    problems.push(
      "It has inputs and outputs, so its script must call pragma.compute with the function that works them out.",
    );
  }
  const { error } = await imports(dirnameOf(relativePath), manifest);
  if (error) problems.push(error);
  return problems;
}

// A browser draws nothing at all of an SVG file without its namespace.
function vectorProblems(content: string): string[] {
  const svg = parse(content).querySelector("svg");
  if (!svg) return ["It isn't an SVG: it needs an <svg> element."];
  if (svg.getAttribute("xmlns") === "http://www.w3.org/2000/svg") return [];
  return ['Its <svg> needs xmlns="http://www.w3.org/2000/svg", or no picture shows.'];
}
