import { vi } from "vitest";
import type { FlowAccess } from "../../../src/protocol/flowExecutors.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { wholeValues } from "../../../src/protocol/wholeValue.ts";
import { createNodeCards, type NodeCardDeps } from "../../../web/flow/nodeCard.ts";
import type { MenuOpenOptions } from "../../../web/services/menus.ts";
import { polyfillRangeRects } from "./codemirrorJsdom.ts";
import { fakeModelFields } from "./fakeModelFields.ts";

polyfillRangeRects();
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

/** A node as a Flow holds it, its id its type and a number. */
export function node(
  type: string,
  config: Record<string, unknown> = {},
  extra: Partial<FlowNodeInstance> = {},
): FlowNodeInstance {
  return { id: `${type}-1`, type, position: { x: 10, y: 20 }, config, ...extra } as FlowNodeInstance;
}

/** The node cards over a graph of `edges`, and every dependency as a spy. */
export function setup(edges: FlowEdgeInstance[] = []) {
  const graph: FlowGraph = { nodes: [], edges };
  const modelFields = fakeModelFields();
  const opened: MenuOpenOptions[] = [];
  const deps: NodeCardDeps = {
    graph: () => graph,
    persistGraph: vi.fn(),
    saveGraphNow: vi.fn(async () => true),
    ensureCapability: vi.fn(async () => true),
    ensureCapabilities: vi.fn(async () => ({ allowed: true, asked: [] })),
    read: vi.fn(async () => undefined),
    classRows: vi.fn(async () => undefined),
    referenceFields: vi.fn(async () => undefined),
    pickedImages: new Map(),
    imagePicked: () => {},
    directoryChildren: vi.fn(() => undefined),
    flowPath: () => "story.flow.html",
    modelFields,
    contextMenu: { open: (options) => void opened.push(options), close() {}, isOpen: () => false },
    gradingPresets: { list: () => [], save: vi.fn() },
    generate: vi.fn(),
    zoom: () => 1,
    startConnection: vi.fn(),
    onLayoutChange: vi.fn(),
    resultBoxAdded: vi.fn(),
    menus: {
      openNodeMenu: vi.fn(),
      openPinMenu: vi.fn(),
      openChipMenu: vi.fn(),
      toggleUnusedPins: vi.fn(),
    },
    fileLocked: () => false,
    locked: () => false,
    loadFile: vi.fn(async () => {
      throw new Error("no files in this test");
    }),
    loadApplet: vi.fn(async () => {
      throw new Error("no Applets in this test");
    }),
    injectAppletRuntime: vi.fn(() => "<p>applet</p>"),
    wholeInputs: (inputs) => wholeValues({ access: {} as FlowAccess, flowPath: "story.flow.html" }, inputs),
    remount: vi.fn(),
    fileMissing: vi.fn(),
    previewResult: vi.fn(),
    viewContext: () => "projects/film",
  };
  return { cards: createNodeCards(deps), deps, graph, modelFields, opened };
}
