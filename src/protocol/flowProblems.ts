// What a Flow's file says that a run can't do as written, found before any
// run: an editor reports each (docs/architecture.md, Feedback and
// interaction), and the assistant's proposal check refuses what an edit adds.
// A problem keeps its code and the node, wire, pin or setting it is on, so a
// check tells one it saw before from a new one however either is worded.
import { EDGE_FIELDS, GRAPH_FIELDS, NODE_FIELDS, unknownFields } from "./flowGraph.ts";
import {
  definitionOf,
  FLOW_NODE_REGISTRY,
  type FlowNodeDefinitions,
  type FlowNodeTypeDefinition,
  intValue,
  nodePorts,
} from "./flowNodes.ts";
import { flowZones, zoneProblems } from "./flowZones.ts";
import {
  type FlowEdgeInstance,
  type FlowGraph,
  type FlowNodeInstance,
  flowPortTypesCompatible,
  mismatchHint,
} from "./types.ts";

export type FlowProblemCode =
  // What stops a run's node, which an editor reports.
  | "unknownType"
  | "missingInput"
  | "missingOutput"
  | "missingNode"
  | "typeMismatch"
  | "zone"
  | "loop"
  | "setting"
  // What only a Flow written as text holds, which the proposal check adds.
  | "duplicateId"
  | "twoWires"
  | "unknownKey"
  | "unknownField"
  | "checkbox"
  | "integer";

/** The pins a wire joins, which name it whatever its id says. */
export type WireEnds = Pick<FlowEdgeInstance, "source" | "sourcePort" | "target" | "targetPort">;

export interface FlowProblem {
  code: FlowProblemCode;
  // The node it is on, whose name a listing puts before the message.
  node?: string;
  wire?: WireEnds;
  pin?: string;
  field?: string;
  message: string;
}

/** The ids wires name on `node` that it has no port for, as after a port is
 * renamed: inputs for "target", outputs for "source". */
export function missingPortIds(
  node: FlowNodeInstance,
  edges: readonly FlowEdgeInstance[],
  type: "target" | "source",
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): string[] {
  const { inputs, outputs } = nodePorts(node, definitions);
  const ports = type === "target" ? inputs : outputs;
  const ids = new Set<string>();
  for (const edge of edges) {
    const [nodeId, portId] = type === "target" ? [edge.target, edge.targetPort] : [edge.source, edge.sourcePort];
    if (nodeId === node.id && !ports.some((port) => port.id === portId)) ids.add(portId);
  }
  return [...ids];
}

export function nodeName(node: FlowNodeInstance, definition: FlowNodeTypeDefinition): string {
  return `${node.label || definition.label} "${node.id}"`;
}

/** A problem as a listing shows it: after its node's name, when it is on a
 * node of a type this version has. */
export function problemLine(
  problem: FlowProblem,
  nodesById: ReadonlyMap<string, FlowNodeInstance>,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): string {
  const node = problem.node === undefined ? undefined : nodesById.get(problem.node);
  const definition = node && definitionOf(node.type, definitions);
  return node && definition ? `${nodeName(node, definition)}: ${problem.message}` : problem.message;
}

/** What a problem is, as against how it is worded. */
export function problemKey({ code, node, wire, pin, field }: FlowProblem): string {
  const ends = wire ? [wire.source, wire.sourcePort, wire.target, wire.targetPort].join("\0") : "";
  return [code, node ?? "", ends, pin ?? "", field ?? ""].join("\x01");
}

const endsOf = ({ source, sourcePort, target, targetPort }: FlowEdgeInstance): WireEnds => ({
  source,
  sourcePort,
  target,
  targetPort,
});

/** What stops a run's node, by node in the graph's order, then each wire
 * naming a node the Flow doesn't have. A node of an unknown type has no pins
 * to check its wires against: the type is its problem. */
export function flowProblems(graph: FlowGraph, definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY): FlowProblem[] {
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const zones = zoneProblems(graph, flowZones(graph));
  const looped = nodesInLoops(graph, nodesById);
  const problems: FlowProblem[] = [];
  for (const node of graph.nodes) {
    if (!definitionOf(node.type, definitions)) {
      problems.push({
        code: "unknownType",
        node: node.id,
        message: `"${node.id}" is a ${node.type} node, a type this version of Pragma doesn't have.`,
      });
      continue;
    }
    // One per wire, not per pin: a proposal's new wire from a pin already
    // missing is a problem of its own, which a per-pin one would hide.
    const { inputs, outputs } = nodePorts(node, definitions);
    const recorded = definitionOf(node.type, definitions)?.missingPinLabel;
    for (const edge of graph.edges) {
      if (edge.target === node.id && !inputs.some((port) => port.id === edge.targetPort)) {
        const name = recorded?.(node.config, edge.targetPort);
        const pin = name ? `"${name}" (${edge.targetPort})` : `"${edge.targetPort}"`;
        problems.push({
          code: "missingInput",
          node: node.id,
          wire: endsOf(edge),
          pin: edge.targetPort,
          message: `a wire goes into ${pin}, a pin it doesn't have.`,
        });
      }
    }
    for (const edge of graph.edges) {
      if (edge.source === node.id && !outputs.some((port) => port.id === edge.sourcePort)) {
        problems.push({
          code: "missingOutput",
          node: node.id,
          wire: endsOf(edge),
          pin: edge.sourcePort,
          message: `a wire comes out of "${edge.sourcePort}", a pin it doesn't have.`,
        });
      }
    }
    for (const edge of graph.edges) {
      if (edge.target === node.id) problems.push(...mismatch(edge, nodesById, definitions));
    }
    const zone = zones.get(node.id);
    if (zone !== undefined) problems.push({ code: "zone", node: node.id, message: zone });
    if (looped.has(node.id)) {
      problems.push({ code: "loop", node: node.id, message: "Its wires lead back into it, so a run never starts it." });
    }
    const setting = definitionOf(node.type, definitions)?.settingProblem?.(node.config);
    if (setting) problems.push({ code: "setting", node: node.id, ...setting });
  }
  for (const edge of graph.edges) {
    for (const id of new Set([edge.source, edge.target])) {
      if (!nodesById.has(id)) {
        problems.push({
          code: "missingNode",
          wire: endsOf(edge),
          message: `A wire names "${id}", a node this Flow doesn't have.`,
        });
      }
    }
  }
  return problems;
}

// A wire between pins of two types: a run fails its node once a value of the
// other type arrives on it.
function mismatch(
  edge: FlowEdgeInstance,
  nodesById: ReadonlyMap<string, FlowNodeInstance>,
  definitions: FlowNodeDefinitions,
): FlowProblem[] {
  const source = nodesById.get(edge.source);
  const target = nodesById.get(edge.target);
  const from = source && nodePorts(source, definitions).outputs.find((port) => port.id === edge.sourcePort);
  const into = target && nodePorts(target, definitions).inputs.find((port) => port.id === edge.targetPort);
  if (!source || !from || !into || flowPortTypesCompatible(from.type, into.type)) return [];
  const sourceName = source.label || definitionOf(source.type, definitions)?.label;
  return [
    {
      code: "typeMismatch",
      node: edge.target,
      wire: endsOf(edge),
      pin: edge.targetPort,
      message: `${sourceName}'s ${from.label} is wired into ${into.label}, a pin of another type.${mismatchHint(from.type, into.type)}`,
    },
  ];
}

// Every node that feeds itself, however far: a run never starts one. Each
// strongly connected part of the wires is found in two passes, the second
// over the wires reversed, in the order the first finished its nodes.
function nodesInLoops(graph: FlowGraph, nodesById: ReadonlyMap<string, FlowNodeInstance>): Set<string> {
  const ahead = new Map<string, string[]>();
  const behind = new Map<string, string[]>();
  const feedsItself = new Set<string>();
  for (const { source, target } of graph.edges) {
    if (!nodesById.has(source) || !nodesById.has(target)) continue;
    if (source === target) feedsItself.add(source);
    ahead.set(source, [...(ahead.get(source) ?? []), target]);
    behind.set(target, [...(behind.get(target) ?? []), source]);
  }
  const finished: string[] = [];
  const seen = new Set<string>();
  for (const start of nodesById.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack: { id: string; next: number }[] = [{ id: start, next: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const child = (ahead.get(top.id) ?? [])[top.next++];
      if (child === undefined) {
        finished.push(top.id);
        stack.pop();
      } else if (!seen.has(child)) {
        seen.add(child);
        stack.push({ id: child, next: 0 });
      }
    }
  }
  const looped = new Set<string>();
  const placed = new Set<string>();
  for (const root of finished.reverse()) {
    if (placed.has(root)) continue;
    placed.add(root);
    const part = [root];
    for (let index = 0; index < part.length; index++) {
      for (const id of behind.get(part[index]) ?? []) {
        if (placed.has(id)) continue;
        placed.add(id);
        part.push(id);
      }
    }
    if (part.length > 1 || feedsItself.has(root)) for (const id of part) looped.add(id);
  }
  return looped;
}

/** The config keys `node` holds that its type doesn't have: every one, for a
 * type this version doesn't have. */
export function unknownKeys(node: FlowNodeInstance, definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY): string[] {
  const definition = definitionOf(node.type, definitions);
  const widgets = definition?.inputWidgets ?? [];
  return Object.keys(node.config).filter(
    (key) => !definition?.configKeys.includes(key) && !widgets.some((widget) => widget.portId === key),
  );
}

/** What a Flow written as text, rather than drawn, can get wrong besides what
 * stops a run's node. An editor never draws these, and a run reads each as
 * something other than was meant: an unknown field or config key, or a
 * checkbox holding anything but text, reads as unset.
 *
 * A whole-number field holding anything but one written as text reads as
 * unset too, or fails its node. */
export function flowAuthoringProblems(
  graph: FlowGraph,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): FlowProblem[] {
  const problems = flowProblems(graph, definitions);
  const unknown = (record: object, known: readonly string[], on: Partial<FlowProblem>, holder: string) => {
    for (const field of Object.keys(unknownFields(record, known))) {
      const message = `${holder} has "${field}", a field this version of Pragma doesn't read.`;
      problems.push({ code: "unknownField", ...on, field, message });
    }
  };
  unknown(graph, GRAPH_FIELDS, {}, "The graph");
  const nodesById = new Map<string, FlowNodeInstance>();
  for (const node of graph.nodes) {
    if (nodesById.has(node.id)) {
      problems.push({
        code: "duplicateId",
        node: node.id,
        message: `another node is "${node.id}" too; a node's id names one node.`,
      });
    }
    nodesById.set(node.id, node);
  }

  const wired = new Set<string>();
  for (const edge of graph.edges) {
    const target = nodesById.get(edge.target);
    if (!nodesById.has(edge.source) || !target || !definitionOf(target.type, definitions)) continue;
    const input = `${edge.target}\0${edge.targetPort}`;
    if (wired.has(input)) {
      problems.push({
        code: "twoWires",
        node: edge.target,
        pin: edge.targetPort,
        message: `two wires go into "${edge.targetPort}"; an input takes one.`,
      });
    }
    wired.add(input);
    const on = { node: edge.target, wire: endsOf(edge), pin: edge.targetPort };
    unknown(edge, EDGE_FIELDS, on, `the wire into "${edge.targetPort}"`);
  }

  for (const node of graph.nodes) {
    const definition = definitionOf(node.type, definitions);
    if (!definition) continue;
    unknown(node, NODE_FIELDS, { node: node.id }, "it");
    const widgets = definition.inputWidgets ?? [];
    for (const key of unknownKeys(node, definitions)) {
      problems.push({
        code: "unknownKey",
        node: node.id,
        field: key,
        message: `its config has "${key}", which a ${definition.label} node doesn't.`,
      });
    }
    const checkboxes = [
      ...widgets.filter((widget) => widget.type === "checkbox").map((widget) => widget.portId),
      ...definition.configFields.filter((field) => field.type === "checkbox").map((field) => field.key),
    ];
    for (const key of checkboxes) {
      const value = node.config[key];
      if (value !== undefined && value !== "true" && value !== "false") {
        problems.push({
          code: "checkbox",
          node: node.id,
          field: key,
          message: `"${key}" holds ${JSON.stringify(value)}; a checkbox holds the text "true" or "false".`,
        });
      }
    }
    const integers = [
      ...widgets.filter((widget) => widget.type === "integer").map((widget) => widget.portId),
      ...definition.configFields.filter((field) => field.type === "integer").map((field) => field.key),
    ];
    for (const key of integers) {
      const value = node.config[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || intValue(value) === undefined) {
        problems.push({
          code: "integer",
          node: node.id,
          field: key,
          message: `"${key}" holds ${JSON.stringify(value)}; it holds a whole number written as text, such as "42".`,
        });
      }
    }
  }
  return problems;
}
