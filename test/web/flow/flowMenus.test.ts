// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { createFlowMenus, type FlowMenuDeps } from "../../../web/flow/flowMenus.ts";
import { FILE_CHIP_MENU } from "../../../web/lib/fileChip.ts";
import type { MenuItem, MenuOpenOptions } from "../../../web/services/menus.ts";

function edge(source: string, sourcePort: string, target: string, targetPort: string): FlowEdgeInstance {
  return { id: `e-${source}-${sourcePort}-${target}-${targetPort}`, source, sourcePort, target, targetPort };
}

function setup(overrides: Partial<FlowMenuDeps> = {}) {
  const opened: MenuOpenOptions[] = [];
  const graph: FlowGraph = { nodes: [], edges: [] };
  const flowNodeById = new Map<string, FlowNodeInstance>();
  const cards = {
    updateInputWidgetVisibility: vi.fn(),
    updateOutputHandleVisibility: vi.fn(),
    updateSourceDependents: vi.fn(),
    syncUnusedPins: vi.fn(),
  };
  const deps: FlowMenuDeps = {
    contextMenu: {
      open: (options) => {
        opened.push(options);
      },
      close: vi.fn(),
      isOpen: () => false,
    },
    pane: document.createElement("div"),
    transform: () => [0, 0, 1],
    locked: () => false,
    graph: () => graph,
    cards: () => cards,
    flowNodeById,
    renderEdges: vi.fn(),
    persistGraph: vi.fn(),
    createNode: vi.fn(async () => {}),
    createTextInput: vi.fn(),
    cloneNode: vi.fn(),
    removeNode: vi.fn(),
    select: vi.fn(),
    showNodeInfo: vi.fn(),
    ...overrides,
  };
  return { menus: createFlowMenus(deps), deps, cards, graph, flowNodeById, opened };
}

describe("flowMenus: the pane's own right-click", () => {
  it("opens Add Node where empty pane is clicked, and leaves a card's parts and text fields alone", () => {
    const { deps, opened } = setup();
    const card = document.createElement("div");
    card.className = "flow-node";
    const field = document.createElement("input");
    // Its text selects, though it takes no typing.
    const received = document.createElement("div");
    received.className = "flow-prompt-received";
    card.append(received);
    deps.pane.append(card, field);
    const click = (target: Element) =>
      target.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }),
      );
    expect([click(field), click(received)]).toEqual([true, true]);
    expect(click(card)).toBe(false);
    expect(opened).toHaveLength(0);
    expect(click(deps.pane)).toBe(false);
    expect(opened).toHaveLength(1);
  });
});

const labels = (items: MenuItem[] = []): (string | undefined)[] =>
  items.map((item) => (typeof item.label === "string" ? item.label : undefined));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("flowMenus: node menu", () => {
  it("leads with the type's own name, not a custom label, and offers the node actions in order", () => {
    const { menus, flowNodeById, opened } = setup();
    flowNodeById.set("toggleText-1", {
      id: "toggleText-1",
      type: "toggleText",
      position: { x: 0, y: 0 },
      config: {},
      label: "My Renamed Node",
    } as FlowNodeInstance);

    menus.openNodeMenu(5, 6, "toggleText-1", vi.fn(), vi.fn(), vi.fn());

    expect(opened).toHaveLength(1);
    expect(opened[0].ariaLabel).toBe("Node");
    expect(labels(opened[0].items)).toEqual([
      "TOGGLE",
      "Color…",
      "Rename…",
      "Description…",
      "Hide unused pins",
      "Show info",
      "Disable",
      "Clone",
      "Remove",
    ]);
    expect(opened[0].items?.[0].data).toEqual({ nodeType: "toggleText" });
  });

  // Named for where it goes, and an edit like any other: saved, and the
  // wires redrawn, which mark the cards a run leaves out.
  it("disables a node from Disable and enables it again from Enable", () => {
    const { menus, deps, flowNodeById, opened } = setup();
    const node = { id: "showText-1", type: "showText", position: { x: 0, y: 0 }, config: {} } as FlowNodeInstance;
    flowNodeById.set(node.id, node);
    const pick = (label: string) =>
      opened
        .at(-1)
        ?.items?.find((item) => item.label === label)
        ?.run?.({} as never, undefined);

    menus.openNodeMenu(0, 0, node.id, vi.fn(), vi.fn(), vi.fn());
    pick("Disable");
    expect(node.mode).toBe("disabled");
    menus.openNodeMenu(0, 0, node.id, vi.fn(), vi.fn(), vi.fn());
    expect(labels(opened.at(-1)?.items)).toContain("Enable");
    pick("Enable");
    expect(node).not.toHaveProperty("mode");
    expect(deps.renderEdges).toHaveBeenCalledTimes(2);
    expect(deps.persistGraph).toHaveBeenCalledTimes(2);
  });

  it("disables nothing in a locked Flow", () => {
    const { menus, deps, flowNodeById } = setup({ locked: () => true });
    const node = { id: "showText-1", type: "showText", position: { x: 0, y: 0 }, config: {} } as FlowNodeInstance;
    flowNodeById.set(node.id, node);
    menus.toggleDisabled(node.id);
    expect(node.mode).toBeUndefined();
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });

  // Display only, so the card is told and the Flow saved, and no wire is redrawn.
  it("hides a node's unused pins from Hide unused pins and shows them again from Show unused pins", () => {
    const { menus, deps, cards, flowNodeById, opened } = setup();
    const node = { id: "loadImage-1", type: "loadImage", position: { x: 0, y: 0 }, config: {} } as FlowNodeInstance;
    flowNodeById.set(node.id, node);
    const pick = (label: string) =>
      opened
        .at(-1)
        ?.items?.find((item) => item.label === label)
        ?.run?.({} as never, undefined);

    menus.openNodeMenu(0, 0, node.id, vi.fn(), vi.fn(), vi.fn());
    pick("Hide unused pins");
    expect(node.unusedPinsHidden).toBe(true);
    menus.openNodeMenu(0, 0, node.id, vi.fn(), vi.fn(), vi.fn());
    pick("Show unused pins");
    expect(node).not.toHaveProperty("unusedPinsHidden");
    expect(cards.syncUnusedPins).toHaveBeenCalledTimes(2);
    expect(cards.syncUnusedPins).toHaveBeenCalledWith(node.id);
    expect(deps.persistGraph).toHaveBeenCalledTimes(2);
    expect(deps.renderEdges).not.toHaveBeenCalled();
  });

  it("hides no pins in a locked Flow", () => {
    const { menus, deps, cards, flowNodeById } = setup({ locked: () => true });
    const node = { id: "showText-1", type: "showText", position: { x: 0, y: 0 }, config: {} } as FlowNodeInstance;
    flowNodeById.set(node.id, node);
    menus.toggleUnusedPins(node.id);
    expect(node.unusedPinsHidden).toBeUndefined();
    expect(cards.syncUnusedPins).not.toHaveBeenCalled();
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });

  it("starts the card's comment edit from Description…", () => {
    const { menus, flowNodeById, opened } = setup();
    flowNodeById.set("toggleText-1", {
      id: "toggleText-1",
      type: "toggleText",
      position: { x: 0, y: 0 },
      config: {},
    } as FlowNodeInstance);
    const onDescription = vi.fn();

    menus.openNodeMenu(0, 0, "toggleText-1", vi.fn(), vi.fn(), onDescription);
    opened[0].items?.find((item) => item.label === "Description…")?.run?.({} as never, undefined);

    expect(onDescription).toHaveBeenCalledTimes(1);
  });

  // contextMenu.ts draws a separator wherever the group changes.
  it("sets Show info apart from the edits above it and from Disable, Clone and Remove below it", () => {
    const { menus, flowNodeById, opened } = setup();
    flowNodeById.set("toggleText-1", {
      id: "toggleText-1",
      type: "toggleText",
      position: { x: 0, y: 0 },
      config: {},
    } as FlowNodeInstance);

    menus.openNodeMenu(0, 0, "toggleText-1", vi.fn(), vi.fn(), vi.fn());

    expect(opened[0].items?.map((item) => [item.label, item.group])).toEqual([
      ["TOGGLE", undefined],
      ["Color…", undefined],
      ["Rename…", undefined],
      ["Description…", undefined],
      ["Hide unused pins", undefined],
      ["Show info", "info"],
      ["Disable", "graph"],
      ["Clone", "graph"],
      ["Remove", "graph"],
    ]);
    // The header row draws the node's own icon; every action wears a glyph.
    expect(opened[0].items?.slice(1).filter((item) => item.glyph === undefined)).toEqual([]);
  });

  // A menu opened with no press first, as a long press may, still shows
  // its own node, not whichever was selected.
  it("selects its node on Show info, then shows it in the Info tab, listing no facts of its own", () => {
    const { menus, deps, flowNodeById, opened } = setup();
    flowNodeById.set("toggleText-1", {
      id: "toggleText-1",
      type: "toggleText",
      position: { x: 0, y: 0 },
      config: {},
    } as FlowNodeInstance);

    menus.openNodeMenu(0, 0, "toggleText-1", vi.fn(), vi.fn(), vi.fn());
    const showInfo = opened[0].items?.find((item) => item.label === "Show info");
    expect(showInfo?.submenu).toBeUndefined();
    showInfo?.run?.({} as never, undefined);

    expect(deps.select).toHaveBeenCalledWith("toggleText-1");
    const [selected] = vi.mocked(deps.select).mock.invocationCallOrder;
    const [shown] = vi.mocked(deps.showNodeInfo).mock.invocationCallOrder;
    expect(selected).toBeLessThan(shown);
  });

  // No confirmation: Undo brings the node back.
  it("removes the node on the click", () => {
    const { menus, deps, flowNodeById, opened } = setup();
    flowNodeById.set("n1", { id: "n1", type: "toggleText", position: { x: 0, y: 0 }, config: {} } as FlowNodeInstance);

    menus.openNodeMenu(0, 0, "n1", vi.fn(), vi.fn(), vi.fn());
    const remove = opened[0].items?.find((item) => item.label === "Remove");
    expect(remove?.danger).toBe(true);

    remove?.run?.({} as never, undefined);
    expect(deps.removeNode).toHaveBeenCalledWith("n1");
  });
});

describe("flowMenus: pin menu", () => {
  it("offers only the type row when the handle has no edges", () => {
    const { menus, opened } = setup();

    menus.openPinMenu(1, 2, { portType: "text", edges: [] });

    expect(opened[0].ariaLabel).toBe("Pin");
    expect(labels(opened[0].items)).toEqual(["TEXT"]);
    expect(opened[0].items?.[0].className).toBe("pin-type-label type-text");
  });

  it("leaves the type row out for a pin whose type isn't known", () => {
    const { menus, opened } = setup();
    menus.openPinMenu(0, 0, { portType: null, edges: [edge("showText-1", "renamed", "gone-1", "text")] });
    expect(labels(opened[0].items)).toEqual(["Disconnect"]);
  });

  it("drops every edge on the clicked handle and corrects both ends' visibility", async () => {
    const { menus, deps, cards, graph, opened } = setup();
    const a = edge("src", "out", "dst", "in");
    const b = edge("src", "out", "other", "in");
    const unrelated = edge("x", "out", "y", "in");
    graph.edges = [a, b, unrelated];

    menus.openPinMenu(1, 2, { portType: "image", edges: [a, b] });
    expect(labels(opened[0].items)).toEqual(["IMAGE", "Disconnect"]);
    expect(opened[0].items?.[1].glyph).toBe("var(--icon-unlink)");

    await opened[0].items?.[1].run?.({} as never, undefined);

    expect(graph.edges).toEqual([unrelated]);
    expect(deps.renderEdges).toHaveBeenCalledOnce();
    expect(deps.persistGraph).toHaveBeenCalledOnce();
    // A source fanning out loses one connection per edge; each edge's target
    // gets its fallback widget back.
    expect(cards.updateInputWidgetVisibility.mock.calls).toEqual([
      ["dst", "in"],
      ["other", "in"],
    ]);
    expect(cards.updateOutputHandleVisibility.mock.calls).toEqual([
      ["src", "out"],
      ["src", "out"],
    ]);
  });
});

describe("flowMenus: a field's menu", () => {
  it("names the direction the toggle is about to go", () => {
    const { menus, opened } = setup();

    menus.openPinMenu(0, 0, { portType: "text", field: { exposed: false, onToggle: vi.fn() } });
    menus.openPinMenu(0, 0, { portType: "text", field: { exposed: true, onToggle: vi.fn() } });

    expect(opened[0].ariaLabel).toBe("Field");
    expect(labels(opened[0].items)).toEqual(["TEXT", "Expose"]);
    expect(labels(opened[1].items)).toEqual(["TEXT", "Unexpose"]);
    expect(opened.map((menu) => menu.items?.[1].glyph)).toEqual(["var(--icon-tiles)", "var(--icon-tiles)"]);
  });

  it("puts what the field itself offers after Expose", () => {
    const { menus, opened } = setup();
    const clear = { label: "Clear", run: vi.fn() };

    menus.openPinMenu(0, 0, { portType: "image", field: { exposed: false, onToggle: vi.fn(), actions: [clear] } });
    menus.openPinMenu(0, 0, { portType: "text", field: { exposed: false, actions: [clear] } });

    expect(labels(opened[0].items)).toEqual(["IMAGE", "Expose", "Clear"]);
    expect(labels(opened[1].items)).toEqual(["TEXT", "Clear"]);
  });

  it("is one menu with its pin's: Expose, then Disconnect", () => {
    const { menus, opened } = setup();

    menus.openPinMenu(0, 0, {
      portType: "text",
      edges: [edge("a", "text", "b", "text_1")],
      field: { exposed: false, onToggle: vi.fn() },
    });

    expect(opened[0].ariaLabel).toBe("Pin");
    expect(labels(opened[0].items)).toEqual(["TEXT", "Expose", "Disconnect"]);
  });
});

// A flow whose format this build can't write must not offer an edit it
// would then refuse to save (docs/protocol.md's Versioning rule).
describe("flowMenus: chip menu", () => {
  it("opens the registered chip menu on the chip's path, even in a locked flow", () => {
    const { menus, opened } = setup({ locked: () => true });
    menus.openChipMenu(3, 4, { file: "notes/a.md" });
    menus.openChipMenu(3, 4, { folder: "notes" });

    expect(opened.map(({ menu, arg, at, ariaLabel }) => ({ menu, arg, at, ariaLabel }))).toEqual([
      { menu: FILE_CHIP_MENU, arg: { file: "notes/a.md" }, at: { x: 3, y: 4 }, ariaLabel: "File" },
      { menu: FILE_CHIP_MENU, arg: { folder: "notes" }, at: { x: 3, y: 4 }, ariaLabel: "Folder" },
    ]);
  });

  // Clear and Remove edit the Flow, so a locked one's chip doesn't hand them over.
  it("hands the menu the chip's Clear or Remove, but not in a locked flow", () => {
    const clear = vi.fn();
    const remove = vi.fn();
    const open = setup();
    open.menus.openChipMenu(3, 4, { file: "notes/a.md", clear });
    open.menus.openChipMenu(3, 4, { file: "art/keeper.png", remove });
    expect(open.opened.map(({ arg }) => arg)).toEqual([
      { file: "notes/a.md", clear },
      { file: "art/keeper.png", remove },
    ]);

    const locked = setup({ locked: () => true });
    locked.menus.openChipMenu(3, 4, { file: "notes/a.md", clear });
    locked.menus.openChipMenu(3, 4, { folder: "art", remove });
    expect(locked.opened.map(({ arg }) => arg)).toEqual([{ file: "notes/a.md" }, { folder: "art" }]);
  });
});

describe("flowMenus: a locked flow", () => {
  it("opens no menu that would start an edit", () => {
    const { menus, deps, opened } = setup({ locked: () => true });

    deps.pane.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    menus.openNodeMenu(0, 0, "n1", vi.fn(), vi.fn(), vi.fn());
    menus.openPinMenu(0, 0, { portType: "text", edges: [edge("a", "out", "b", "in")] });

    expect(opened).toEqual([]);
    expect(deps.createNode).not.toHaveBeenCalled();
  });

  it("still offers Expose, whose toggle the caller has already gated, but no Disconnect", () => {
    const { menus, opened } = setup({ locked: () => true });

    menus.openPinMenu(0, 0, {
      portType: "text",
      edges: [edge("a", "out", "b", "in")],
      field: { exposed: false, onToggle: vi.fn() },
    });

    expect(labels(opened[0].items)).toEqual(["TEXT", "Expose"]);
  });
});
