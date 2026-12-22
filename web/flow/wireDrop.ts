// Where a dragged wire may land: on a pin that takes it, or on the "+" of a
// slotted node, which adds the pin first.
import type { Connection, ConnectionState, HandleType as XYHandleType } from "@xyflow/system";
import { refusesWire } from "../../src/protocol/flowNodes.ts";
import { type FlowGraph, type FlowPortType, flowPortTypesCompatible } from "../../src/protocol/types.ts";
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

export function createWireDrop(deps: WireDropDeps): WireDrop {
  let lit: AddPin | undefined;

  function pinTakes({ source, sourceHandle, target, targetHandle }: Connection): boolean {
    if (!targetHandle || refusesWire(deps.graph(), source, target, targetHandle)) return false;
    const sourceType = deps.portTypeOf(source, sourceHandle, "source");
    const targetType = deps.portTypeOf(target, targetHandle, "target");
    return sourceType !== null && targetType !== null && flowPortTypesCompatible(sourceType, targetType);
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
