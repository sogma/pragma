// @vitest-environment jsdom
import type { InternalNodeBase } from "@xyflow/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { createFlowReader } from "../../../web/flow/flowReader.ts";

const node = { id: "a", type: "text", position: { x: 10, y: 20 }, config: { text: "Hello" } } as FlowNodeInstance;
const graph: FlowGraph = { nodes: [node], edges: [] };

function setup() {
  const open = { path: "a.flow.html", appMode: false };
  const nodeLookup = new Map<string, InternalNodeBase>();
  const selection = { id: null as string | null, select: vi.fn() };
  const zoom = { reveal: vi.fn() };
  const reader = createFlowReader(
    { problems: { byNode: () => new Map([["a", ["Broken"]]]) } },
    {
      graph: () => graph,
      flowPath: () => open.path,
      modelFields: { name: (_kind, ref) => ref },
      nodeLookup,
      viewport: { onView: () => () => {}, centerOn: vi.fn(), wheelAt: vi.fn() },
      zoom,
      selection,
      appMode: { isActive: () => open.appMode },
      flowRun: { running: () => new Set(["a"]) },
    },
  );
  return { reader, open, nodeLookup, selection, zoom };
}

describe("the Flow on screen as a view beside it reads it", () => {
  let frames: (() => void)[] = [];
  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("has no graph to read with no Flow open or in App mode", () => {
    const { reader, open } = setup();
    expect(reader.graph()).toBe(graph);
    open.appMode = true;
    expect(reader.graph()).toBeUndefined();
    expect(reader.isAppMode()).toBe(true);
    Object.assign(open, { path: "", appMode: false });
    expect(reader.graph()).toBeUndefined();
  });

  it("places a card where it is drawn, and one not drawn at its position", () => {
    const { reader, nodeLookup } = setup();
    expect(reader.placeOf(node)).toMatchObject({ x: 10, y: 20 });
    expect(reader.placeOf(node).width).toBeGreaterThan(0);
    nodeLookup.set("a", {
      ...node,
      measured: { width: 300, height: 90 },
      internals: { positionAbsolute: { x: 40, y: 50 }, z: 0, userNode: node },
    } as unknown as InternalNodeBase);
    expect(reader.placeOf(node)).toEqual({ x: 40, y: 50, width: 300, height: 90 });
  });

  it("selects a node before it brings it into view", () => {
    const { reader, selection, zoom } = setup();
    reader.select("a");
    expect(selection.select).toHaveBeenCalledWith("a");
    expect(zoom.reveal).toHaveBeenCalledWith("a");
    expect(selection.select.mock.invocationCallOrder[0]).toBeLessThan(zoom.reveal.mock.invocationCallOrder[0]);
  });

  it("tells of any number of changes once a frame, and asks for no frame while no one listens", () => {
    const { reader } = setup();
    const heard = vi.fn();
    reader.changed();
    expect(frames).toHaveLength(0);
    const stop = reader.onChange(heard);
    reader.changed();
    reader.changed();
    expect(heard).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    frames.pop()?.();
    expect(heard).toHaveBeenCalledTimes(1);
    reader.changed();
    stop();
    frames.pop()?.();
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
