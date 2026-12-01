// A Flow, Table, Class or Applet the copilot proposes, checked before the
// writer sees it: a problem goes back to the model, which can fix it within
// the turn, so what reaches the writer opens as it says. What the host
// derives from the space, it fills in as a Flow's editor would on opening the
// file. Anything else passes as written.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { type HTMLElement, parse } from "node-html-parser";
import { ADD_ROW_NODE_TYPE } from "../protocol/addRowNode.ts";
import { contentHashFor, parseAppletFile, readAppletFile } from "../protocol/appletFile.ts";
import { APPLET_NODE_TYPE, appletNodeConfig, appletNodeProblem } from "../protocol/appletNode.ts";
import { parseClassFile } from "../protocol/classFile.ts";
import { columnPinsConfig, recordColumns } from "../protocol/columnPins.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { serializeFlowFile } from "../protocol/flowHtml.ts";
import {
  FLOW_NODE_REGISTRY,
  FOR_EACH_END_SLOTS,
  GET_FIELD_SLOTS,
  nodeCapabilities,
  type SlotSpec,
  TEMPLATE_VARIABLE_SLOTS,
} from "../protocol/flowNodes.ts";
import { flowAuthoringProblems, nodeName } from "../protocol/flowProblems.ts";
import { MAKE_OBJECT_NODE_TYPE } from "../protocol/makeObjectNode.ts";
import { resolveDeclaredPath } from "../protocol/relativeReference.ts";
import { dirnameOf, formatRootedPath } from "../protocol/rootedPath.ts";
import { parseTableFile } from "../protocol/tableFile.ts";
import { serializeTableFile } from "../protocol/tableHtml.ts";
import {
  FIELD_VALUE_TYPES,
  type FlowGraph,
  type FlowNodeInstance,
  isAppletFile,
  isClassFile,
  isFlowFile,
  isTableFile,
  newTableRow,
  type TableFile,
  type TableRow,
} from "../protocol/types.ts";
import { UPDATE_ROW_NODE_TYPE } from "../protocol/updateRowNode.ts";
import { readAppletImports } from "./appletImports.ts";
import { type Access, isSpaceTarget, type ResolvedRootedPath, resolveHeldPath } from "./rootedFiles.ts";
import { isPrivateFile } from "./tree.ts";

export interface CheckedProposal {
  /** The file as the writer will see it. */
  content: string;
  /** Why it can't be proposed; empty when it can. */
  problems: string[];
}

/** `before` is the file a proposal replaces, when it replaces one. An edit
 * answers only for the problems it adds: what the file already had is the
 * writer's to fix, and no reason to refuse the change they asked for. */
export async function checkProposal(
  spaceRoot: string,
  relativePath: string,
  content: string,
  before?: string,
): Promise<CheckedProposal> {
  const checked = await checkKind(spaceRoot, relativePath, content, before);
  if (before === undefined || checked.problems.length === 0) return checked;
  const had = new Set((await checkKind(spaceRoot, relativePath, before)).problems);
  return { ...checked, problems: checked.problems.filter((problem) => !had.has(problem)) };
}

// A blank file is a new, empty document of any kind, and passes.
async function checkKind(
  spaceRoot: string,
  relativePath: string,
  content: string,
  before?: string,
): Promise<CheckedProposal> {
  if (!content.trim()) return { content, problems: [] };
  if (isFlowFile(relativePath)) return checkFlow(spaceRoot, relativePath, content);
  if (isTableFile(relativePath)) return checkTable(content, before);
  if (isClassFile(relativePath)) return { content, problems: classProblems(content) };
  if (isAppletFile(relativePath)) return { content, problems: await appletProblems(spaceRoot, relativePath, content) };
  return { content, problems: [] };
}

// A Flow the host fills in is written as its editor writes one. One it fills
// nothing into is shown as the model wrote it, since writing it again would
// only reorder its keys and put that noise in an edit's diff.
async function checkFlow(spaceRoot: string, relativePath: string, content: string): Promise<CheckedProposal> {
  const file = parseFlowFile(content);
  if (!file) {
    return {
      content,
      problems: ['It isn\'t a Flow Pragma can read: it needs <html data-format="flow">, and a graph block of JSON.'],
    };
  }
  const flowDir = dirnameOf(relativePath);
  const graph = structuredClone(file.graph);
  const problems: string[] = [];
  for (const node of graph.nodes) {
    if (node.type === APPLET_NODE_TYPE) problems.push(...(await fillAppletNode(spaceRoot, flowDir, node)));
    if (node.type === MAKE_OBJECT_NODE_TYPE) problems.push(...(await fillMakeObjectNode(spaceRoot, flowDir, node)));
    if (Object.hasOwn(WRITES_TO, node.type)) problems.push(...(await fillRowWriter(spaceRoot, flowDir, node, graph)));
    fillSlots(node, graph);
  }
  problems.push(...(await pathProblems(spaceRoot, flowDir, graph)), ...flowAuthoringProblems(graph));

  const filled = JSON.stringify(graph) !== JSON.stringify(file.graph);
  const { version, name, metadata } = file;
  return {
    content: filled ? serializeFlowFile({ version, name, metadata, graph }) : content,
    problems: [...new Set(problems)],
  };
}

interface FoundEntry extends ResolvedRootedPath {
  isDirectory: boolean;
}

// Where a path a Flow names leads, resolved from the Flow's folder as a run
// resolves it, or why it leads nowhere. A private document reads as absent,
// as in every listing the copilot gets, so a check never tells the model one
// is there; no path names a hidden entry. `folderOnly` is for a file a run
// may create.
async function findEntry(
  spaceRoot: string,
  flowDir: string,
  declared: string,
  access: Access,
  folderOnly = false,
): Promise<FoundEntry | string> {
  let resolved: ResolvedRootedPath;
  try {
    resolved = resolveHeldPath(spaceRoot, formatRootedPath(resolveDeclaredPath(flowDir, declared)), access);
  } catch (error) {
    return `"${declared}" can't be used: ${error instanceof Error ? error.message : String(error)}`;
  }
  const absent = folderOnly ? `"${declared}" is in a folder that isn't there.` : `"${declared}" isn't there.`;
  const target = folderOnly ? path.dirname(resolved.filePath) : resolved.filePath;
  if (!folderOnly && (await isPrivateFile(target))) return absent;
  try {
    const entry = await stat(target);
    if (folderOnly && !entry.isDirectory()) return absent;
    return { ...resolved, isDirectory: entry.isDirectory() };
  } catch {
    return absent;
  }
}

// What an Applet node records of its Applet: its hash and ports, and its name
// for an untitled node.
async function fillAppletNode(spaceRoot: string, flowDir: string, node: FlowNodeInstance): Promise<string[]> {
  const name = nodeName(node, FLOW_NODE_REGISTRY[APPLET_NODE_TYPE]);
  const { appletPath } = appletNodeConfig(node.config);
  if (!appletPath) return [`${name}: it names no Applet; "appletPath" is the Applet it shows.`];
  const found = await findEntry(spaceRoot, flowDir, appletPath, "read");
  if (typeof found === "string") return [`${name}: ${found}`];
  if (found.isDirectory || !isAppletFile(found.filePath)) return [`${name}: "${appletPath}" isn't an Applet.`];
  const { manifest, html } = await readAppletFile(found.filePath);
  const appletDir = dirnameOf(isSpaceTarget(found) ? found.rooted.path : appletPath);
  const { imports, error } = await readAppletImports(spaceRoot, appletDir, manifest);
  node.config.appletHash = contentHashFor(
    html,
    imports.map((entry) => entry.source),
  );
  node.config.ports = manifest.ports ?? { inputs: [], outputs: [] };
  const title = manifest.meta?.name?.trim();
  if (!node.label && title) node.label = title;
  return [error, appletNodeProblem(manifest)].filter((problem) => problem !== undefined).map((p) => `${name}: ${p}`);
}

// A Make Object node's columns, from its Table as it is.
async function fillMakeObjectNode(spaceRoot: string, flowDir: string, node: FlowNodeInstance): Promise<string[]> {
  const name = nodeName(node, FLOW_NODE_REGISTRY[MAKE_OBJECT_NODE_TYPE]);
  const { tablePath } = columnPinsConfig(node.config);
  if (!tablePath) return [`${name}: it names no Table; "tablePath" is the Table whose columns it takes.`];
  const table = await readTable(spaceRoot, flowDir, tablePath, "read");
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
  spaceRoot: string,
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
  const table = await readTable(spaceRoot, flowDir, tablePath, "write");
  if (typeof table === "string") return [`${name}: ${table}`];
  node.config.columns = recordColumns(table.columns);
  return [];
}

async function readTable(
  spaceRoot: string,
  flowDir: string,
  tablePath: string,
  use: Access,
): Promise<TableFile | string> {
  const found = await findEntry(spaceRoot, flowDir, tablePath, use);
  if (typeof found === "string") return found;
  const table =
    !found.isDirectory && isTableFile(found.filePath)
      ? parseTableFile(await readFile(found.filePath, "utf8"))
      : undefined;
  return table ?? `"${tablePath}" isn't a Table Pragma can read.`;
}

const SLOTTED: Record<string, SlotSpec> = {
  templateVariables: TEMPLATE_VARIABLE_SLOTS,
  getField: GET_FIELD_SLOTS,
  forEachEnd: FOR_EACH_END_SLOTS,
};

// The slots past the floor an editor shows: every one named, keyed or wired,
// and any the Flow already lists. A run reads every slot either way.
function fillSlots(node: FlowNodeInstance, graph: FlowGraph): void {
  const definition = FLOW_NODE_REGISTRY[node.type];
  for (const spec of [SLOTTED[node.type] ?? definition?.referenceSlots, definition?.videoReferenceSlots]) {
    if (spec) fillSlotsOf(node, graph, spec);
  }
}

function fillSlotsOf(node: FlowNodeInstance, graph: FlowGraph, spec: SlotSpec): void {
  const first = (spec.floor ?? 1) + 1;
  const listed = node.config[spec.slotsKey];
  const slots = new Set(
    (Array.isArray(listed) ? listed : []).filter(
      (slot): slot is number => Number.isInteger(slot) && slot >= first && slot <= spec.max,
    ),
  );
  for (let slot = first; slot <= spec.max; slot++) {
    const value = spec.configKey ? node.config[spec.configKey(slot)] : undefined;
    const port = spec.portId(slot);
    const wired = graph.edges.some(
      (edge) =>
        (edge.target === node.id && edge.targetPort === port) || (edge.source === node.id && edge.sourcePort === port),
    );
    if ((typeof value === "string" && value.trim()) || wired) slots.add(slot);
  }
  if (slots.size > 0) node.config[spec.slotsKey] = [...slots].sort((a, b) => a - b);
}

// A path a node's capability names has to lead somewhere when it first runs.
// A file a node writes may be new, but not the folder it goes in.
async function pathProblems(spaceRoot: string, flowDir: string, graph: FlowGraph): Promise<string[]> {
  const problems: string[] = [];
  for (const node of graph.nodes) {
    const definition = FLOW_NODE_REGISTRY[node.type];
    // An Add Row's or Update Row's Table was read to fill the node in.
    if (Object.hasOwn(WRITES_TO, node.type)) continue;
    for (const capability of nodeCapabilities(node)) {
      if (!("path" in capability)) continue;
      const generates = capability.type === "generateImage" || capability.type === "generateVideo";
      const writes = capability.type === "writeDocument" || generates;
      const found = await findEntry(
        spaceRoot,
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
function checkTable(content: string, before: string | undefined): CheckedProposal {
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
  const types: readonly string[] = FIELD_VALUE_TYPES;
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
async function appletProblems(spaceRoot: string, relativePath: string, content: string): Promise<string[]> {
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
  const nodeProblem = appletNodeProblem(manifest);
  if (nodeProblem) problems.push(nodeProblem);
  const { error } = await readAppletImports(spaceRoot, dirnameOf(relativePath), manifest);
  if (error) problems.push(error);
  return problems;
}
