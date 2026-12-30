// Where a dragged wire may land: on a pin that takes it, or on the "+" of a
// slotted node, which adds the pin first. And what landing changes in the
// graph.
import type { Connection, ConnectionState, HandleType as XYHandleType } from "@xyflow/system";
import { wireId } from "../../src/protocol/flowIds.ts";
import { FLOW_NODE_REGISTRY, nodePorts, refusesWire } from "../../src/protocol/flowNodes.ts";
import { MEDIA_KIND_KEY, MEDIA_PORT } from "../../src/protocol/mediaPins.ts";
import {
  type FlowEdgeInstance,
  type FlowGraph,
  type FlowNodeInstance,
  type FlowPortType,
  flowPortTypesCompatible,
} from "../../src/protocol/types.ts";
import type { AddPin } from "./nodeCard.ts";

export interface WireDropDeps {
  graph(): FlowGraph;
  portTypeOf(nodeId: string, handleId: string | null, type: XYHandleType): FlowPortType | null;
  // The "+" a wire's target end names, if it names one.
  addPin(nodeId: string, handleId: string | null): AddPin | undefined;
}

export interface WireDrop {
  takes(connection: Connection): boolean;
  // Hands `connect` the wire to make: at once, or after a pick when a "+"
  // could add several pins for it. Never, if the menu closes without one.
  land(connection: Connection, connect: (connection: Connection) => void): void;
  // Lights the "+" a drag would land on, and none once the drag ends.
  light(state: ConnectionState): void;
}

// The node whose `media` pins a wire turns to its other end's kind. They take
// any kind the type has until a wire holds them to one, and the wire this one
// replaces doesn't.
function turnedBy(
  { nodes, edges }: FlowGraph,
  { source, sourceHandle, target, targetHandle }: Connection,
): { node: FlowNodeInstance; kind: FlowPortType } | undefined {
  const [from, to] = [source, target].map((end) => nodes.find(({ id }) => id === end));
  const gives = from && nodePorts(from).outputs.find(({ id }) => id === sourceHandle)?.type;
  const takes = to && nodePorts(to).inputs.find(({ id }) => id === targetHandle)?.type;
  if (!gives || !takes || flowPortTypesCompatible(gives, takes)) return undefined;
  const others = edges.filter((edge) => edge.target !== target || edge.targetPort !== targetHandle);
  const turns = ({ id, type }: FlowNodeInstance, kind: FlowPortType): boolean => {
    const { mediaKinds, unlistedKeys } = FLOW_NODE_REGISTRY[type];
    if (!mediaKinds?.some((each) => each === kind) || unlistedKeys?.includes(MEDIA_KIND_KEY)) return false;
    return !others.some(
      (edge) =>
        (edge.source === id && edge.sourcePort === MEDIA_PORT) ||
        (edge.target === id && edge.targetPort === MEDIA_PORT),
    );
  };
  if (targetHandle === MEDIA_PORT && turns(to, gives)) return { node: to, kind: gives };
  if (sourceHandle === MEDIA_PORT && turns(from, takes)) return { node: from, kind: takes };
  return undefined;
}

export interface JoinedWire {
  edge: FlowEdgeInstance;
  /** What the input had before: it takes one wire, so a new one goes in its
   * place, as a drop on a filled field overwrites it. */
  replaced: FlowEdgeInstance[];
  /** The node whose pins it changed the type of. */
  turned?: string;
}

/** Puts a connection's wire in the graph, or nothing when it is there already. */
export function joinWire(graph: FlowGraph, connection: Connection): JoinedWire | undefined {
  // xyflow calls a pin a handle; the saved graph keeps Pragma's own names (docs/flow.md, Graph shape).
  const { source, sourceHandle: sourcePort, target, targetHandle: targetPort } = connection;
  if (!sourcePort || !targetPort) return undefined;
  const ends = { source, sourcePort, target, targetPort };
  const edge: FlowEdgeInstance = { id: wireId(ends), ...ends };
  if (graph.edges.some(({ id }) => id === edge.id)) return undefined;
  const turn = turnedBy(graph, connection);
  if (turn) turn.node.config[MEDIA_KIND_KEY] = turn.kind;
  const replaced = graph.edges.filter((each) => each.target === target && each.targetPort === targetPort);
  graph.edges = [...graph.edges.filter((each) => !replaced.includes(each)), edge];
  return { edge, replaced, turned: turn?.node.id };
}

export function createWireDrop(deps: WireDropDeps): WireDrop {
  let lit: AddPin | undefined;

  function pinTakes(connection: Connection): boolean {
    const { source, sourceHandle, target, targetHandle } = connection;
    if (!targetHandle || refusesWire(deps.graph(), source, target, targetHandle)) return false;
    const sourceType = deps.portTypeOf(source, sourceHandle, "source");
    const targetType = deps.portTypeOf(target, targetHandle, "target");
    if (sourceType === null || targetType === null) return false;
    return flowPortTypesCompatible(sourceType, targetType) || turnedBy(deps.graph(), connection) !== undefined;
  }

  // A pin the "+" could add is judged as one already on the card.
  const wouldTake = (connection: Connection) => (portId: string) => pinTakes({ ...connection, targetHandle: portId });

  return {
    takes(connection) {
      const plus = deps.addPin(connection.target, connection.targetHandle);
      return plus ? plus.offers(wouldTake(connection)) : pinTakes(connection);
    },
    land(connection, connect) {
      const plus = deps.addPin(connection.target, connection.targetHandle);
      if (!plus) return connect(connection);
      plus.add(wouldTake(connection), (portId) => connect({ ...connection, targetHandle: portId }));
    },
    light(state) {
      const end = state.isValid ? state.toHandle : null;
      const over = end?.type === "target" ? deps.addPin(end.nodeId, end.id ?? null) : undefined;
      if (over === lit) return;
      lit?.light(false);
      over?.light(true);
      lit = over;
    },
  };
}
