import type { Connection, HandleType } from "@xyflow/system";
import { describe, expect, it } from "vitest";
import { ADJUSTMENT_NODES } from "../../../src/protocol/adjustmentNodes.ts";
import { nodePorts } from "../../../src/protocol/flowNodes.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { createWireDrop, joinWire } from "../../../web/flow/wireDrop.ts";

const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
  id,
  type,
  position: { x: 0, y: 0 },
  config,
});
const to = (source: string, sourceHandle: string, target: string, targetHandle = "media"): Connection => ({
  source,
  sourceHandle,
  target,
  targetHandle,
});

/** A graph with a clip, a sound and `nodes`, and what a drag over it may do. */
function graphOf(...nodes: FlowNodeInstance[]) {
  const graph: FlowGraph = { nodes: [node("clip", "loadVideo"), node("song", "loadAudio"), ...nodes], edges: [] };
  const portTypeOf = (nodeId: string, handleId: string | null, side: HandleType) => {
    const found = graph.nodes.find(({ id }) => id === nodeId);
    const ports = found && nodePorts(found)[side === "target" ? "inputs" : "outputs"];
    return ports?.find(({ id }) => id === handleId)?.type ?? null;
  };
  const drop = createWireDrop({ graph: () => graph, portTypeOf, addPin: () => undefined });
  const kindOf = (id: string) => [portTypeOf(id, "media", "target"), portTypeOf(id, "media", "source")];
  return { graph, takes: drop.takes, join: (connection: Connection) => joinWire(graph, connection), kindOf };
}

describe("a wire put in the graph", () => {
  it("takes the place of the one its input had", () => {
    const { graph, join } = graphOf(node("other", "loadVideo"), node("sepia", "sepia", { mediaKind: "video" }));
    const first = join(to("clip", "video", "sepia"))?.edge as FlowEdgeInstance;
    expect(first).toMatchObject({ source: "clip", sourcePort: "video", target: "sepia", targetPort: "media" });
    const joined = join(to("other", "video", "sepia"));
    expect(joined?.replaced).toEqual([first]);
    expect(graph.edges).toEqual([joined?.edge]);
  });

  it("changes nothing when it is there already, or has an end at no pin", () => {
    const { graph, join } = graphOf(node("volume", "volume"));
    join(to("song", "audio", "volume"));
    const { edges } = graph;
    expect(join(to("song", "audio", "volume"))).toBeUndefined();
    expect(join({ ...to("song", "audio", "volume"), targetHandle: null })).toBeUndefined();
    expect(graph.edges).toBe(edges);
  });
});

describe("the first wire of a node that takes media", () => {
  it("sets the kind both its pins carry", () => {
    const { graph, takes, join, kindOf } = graphOf(node("volume", "volume"));
    expect(kindOf("volume")).toEqual(["audio", "audio"]);
    const clip = to("clip", "video", "volume");
    expect(takes(clip)).toBe(true);
    // Only a drop sets it: a wire held over the pin changes nothing.
    expect(graph.nodes[2].config).toEqual({});
    expect(join(clip)?.turned).toBe("volume");
    expect(graph.nodes[2].config).toEqual({ mediaKind: "video" });
    expect(kindOf("volume")).toEqual(["video", "video"]);
    // One of the kind it has sets nothing.
    const same = graphOf(node("volume", "volume"));
    expect(same.join(to("song", "audio", "volume"))?.turned).toBeUndefined();
    expect(same.graph.nodes[2].config).toEqual({});
  });

  it("may be the one replaced, and any other holds the kind", () => {
    const { graph, takes, join, kindOf } = graphOf(node("volume", "volume"), node("after", "volume"));
    join(to("song", "audio", "volume"));
    expect(takes(to("clip", "video", "volume"))).toBe(true);
    join(to("volume", "media", "after"));
    expect(takes(to("clip", "video", "volume"))).toBe(false);

    graph.edges = graph.edges.filter(({ target }) => target !== "after");
    join(to("clip", "video", "volume"));
    expect(kindOf("volume")).toEqual(["video", "video"]);
  });

  it("may leave its output, for a node already set", () => {
    const { takes, join, kindOf } = graphOf(node("volume", "volume"), node("sepia", "sepia", { mediaKind: "video" }));
    const wire = to("volume", "media", "sepia");
    expect(takes(wire)).toBe(true);
    expect(join(wire)?.turned).toBe("volume");
    expect(kindOf("volume")).toEqual(["video", "video"]);
  });

  it("is refused where the type never takes its kind", () => {
    const { takes } = graphOf(node("photo", "loadImage"), node("volume", "volume"));
    expect(takes(to("photo", "image", "volume"))).toBe(false);
    expect(takes(to("photo", "path", "volume"))).toBe(false);
  });

  it.each(Object.keys(ADJUSTMENT_NODES))("lets %s take a video or image, but no sound", (type) => {
    const { takes, join, kindOf } = graphOf(node("adjust", type), node("photo", "loadImage"));
    expect(takes(to("song", "audio", "adjust"))).toBe(false);
    const video = to("clip", "video", "adjust");
    expect(takes(video)).toBe(true);
    expect(kindOf("adjust")).toEqual(["image", "image"]);
    join(video);
    expect(kindOf("adjust")).toEqual(["video", "video"]);
    const image = to("photo", "image", "adjust");
    expect(takes(image)).toBe(true);
    join(image);
    expect(kindOf("adjust")).toEqual(["image", "image"]);
  });

  it("keeps Curves and LUT video pins when an image wire would break the chain", () => {
    const { takes, join, kindOf } = graphOf(
      node("curves", "curves"),
      node("lut", "lut"),
      node("photo", "loadImage"),
      node("save", "saveImage"),
    );
    join(to("clip", "video", "curves"));
    const next = to("curves", "media", "lut");
    expect(takes(next)).toBe(true);
    join(next);
    expect(kindOf("lut")).toEqual(["video", "video"]);
    expect(takes(to("photo", "image", "curves"))).toBe(false);
    expect(takes(to("lut", "media", "save", "image"))).toBe(false);
  });
});
