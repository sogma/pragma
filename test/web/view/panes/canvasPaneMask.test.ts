// @vitest-environment jsdom
// Layer masks on an open canvas: added, painted, moved with their layer or
// alone, and their controls. The pictures themselves are canvasMasks.test.ts's.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasFileResponse } from "../../../../src/protocol/api.ts";
import {
  type CanvasImageLayer,
  type CanvasLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../../../src/protocol/canvasFile.ts";
import type { LayerMask } from "../../../../src/protocol/canvasMask.ts";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS } from "../../../../web/lib/brushSettings.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import type { LiveMask, LiveMaskOptions } from "../../../../web/lib/liveMask.ts";
import type { PaintedImage } from "../../../../web/lib/paint.ts";
import { PEN_DEFAULTS } from "../../../../web/lib/penSettings.ts";
import { SELECTION_BRUSH_DEFAULTS } from "../../../../web/lib/selectionBrushSettings.ts";
import { createPaintedImages } from "../../../../web/services/paintedImages.ts";
import { createLinksList } from "../../../../web/view/linksList.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";
import { fakeWand } from "../../../support/fakeWand.ts";
import { fakeLayerSolids } from "../../../support/layerSolids.ts";
import { fakeObjectDrawings } from "../../../support/objectDrawings.ts";
import { fakeCanvasFill } from "../../support/canvasFill.ts";
import { canvasLoaded } from "../../support/canvasLoaded.ts";
import { memorySetting, memoryViews } from "../../support/editorLayout.ts";
import { fakeContextMenu } from "../../support/fakeContextMenu.ts";
import { fakeFileWork } from "../../support/fakeFileWork.ts";
import { testMetadataProperties } from "../../support/metadataProperties.ts";

vi.mock("../../../../web/lib/panZoom.ts", () => ({
  createPanZoom: () => ({
    setViewport: vi.fn(async () => true),
    scaleTo: vi.fn(async () => true),
    panAnywhere: vi.fn(),
    destroy: vi.fn(),
  }),
}));

// jsdom has no 2D context to draw a mask live with: a test says what one does.
const liveMasks = vi.hoisted(() => ({ start: undefined as ((options: LiveMaskOptions) => LiveMask) | undefined }));
vi.mock("../../../../web/lib/liveMask.ts", async (original) => {
  const actual = await original<typeof import("../../../../web/lib/liveMask.ts")>();
  return { ...actual, startLiveMask: (options: LiveMaskOptions) => liveMasks.start?.(options) };
});

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const PATH = "poster.canvas.html";
const SIZE = { width: 400, height: 300 };
const MASK: LayerMask = { src: "poster.canvas/mask.png", x: 0, y: 0, ...SIZE };
const image = (name: string, over: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  ...{ name, src: `art/${name}.png`, x: 20, y: 10, width: 200, height: 100, opacity: 1 },
  ...over,
});
const LOOK = { kind: "adjustment", name: "Look", filter: "sepia", amount: 1, opacity: 1 } as CanvasLayer;
const shape = (over: object = {}) =>
  ({
    ...{ kind: "shape", shape: "rectangle", name: "Box", x: 50, y: 50, width: 100, height: 100 },
    ...{ color: "#ff0000", opacity: 1 },
    ...over,
  }) as CanvasLayer;
const group = (over: object, ...layers: CanvasLayer[]) =>
  ({ kind: "group", name: "Things", opacity: 1, isolation: "pass-through", layers, ...over }) as CanvasLayer;

beforeEach(() => {
  // jsdom has no 2D context and no object URLs; the pixels are the engine's own.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  let urls = 0;
  URL.createObjectURL = () => `blob:mask-${++urls}`;
  URL.revokeObjectURL = () => undefined;
});

afterEach(() => vi.restoreAllMocks());

async function setup(layers: CanvasLayer[], { missing = [] as string[] } = {}) {
  const look = (srcs: readonly string[]) => ({
    images: Object.fromEntries(
      srcs.flatMap((src) => {
        if (missing.includes(src)) return [];
        const owned = src.startsWith("poster.canvas/") && { owned: true as const };
        return [[src, { path: src, version: "1", size: SIZE, ...owned }]];
      }),
    ),
    fonts: {},
    luts: {},
    models: {},
  });
  const content = newCanvasHtml({ ...SIZE, layers }, PATH);
  let html = content;
  const file: CanvasFileResponse = {
    ...{ kind: "canvas", path: PATH, revision: "r1", content },
    ...look([...content.matchAll(/data-(?:src|mask)="([^"]+)"/g)].map(([, src]) => src)),
  };
  const contextMenu = fakeContextMenu();
  const painted = createPaintedImages({ encode: vi.fn(async () => new Blob()), send: vi.fn(async () => undefined) });
  const deps = {
    loadFile: vi.fn(async () => file),
    embedFile: vi.fn<CanvasPaneDeps["embedFile"]>(),
    fetchDigests: vi.fn<CanvasPaneDeps["fetchDigests"]>(async () => ({})),
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(),
    mergeLayers: vi.fn<CanvasPaneDeps["mergeLayers"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async () => {}),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => look(srcs)),
    reportProblems: vi.fn(),
    noteRevision: vi.fn(),
    settledRevision: vi.fn((): string | undefined => "r1"),
    scheduleSave: vi.fn<CanvasPaneDeps["scheduleSave"]>((_path, next) => {
      html = next;
    }),
    pendingContent: vi.fn((): string | undefined => undefined),
    flush: vi.fn(async () => true),
    flushAll: vi.fn(async () => true),
    dialog: () => ({}) as never,
    reviews: { owner: () => undefined, thread: () => undefined, subscribe: () => () => {} } as never,
    contextMenu,
    openPath: vi.fn(),
    createLinksList,
    describe: vi.fn(async () => undefined),
    treeOrder: (paths: readonly string[]) => [...paths],
    readBacklinks: vi.fn<CanvasPaneDeps["readBacklinks"]>(async () => []),
    pickImage: vi.fn(),
    pickModel: vi.fn(),
    drawings: fakeObjectDrawings(),
    solids: fakeLayerSolids(),
    expedite: vi.fn(async () => undefined),
    expectEdit: vi.fn(),
    pickFont: vi.fn(),
    fill: fakeCanvasFill().deps,
    fetchFonts: vi.fn(async () => ({ families: [] })),
    fetchTextOutlines: vi.fn<CanvasPaneDeps["fetchTextOutlines"]>(async () => null),
    fetchPicture: vi.fn(async () => new Blob()),
    putTile: vi.fn<CanvasPaneDeps["putTile"]>(),
    readLut: vi.fn(async () => ({ problem: "none" })),
    copyLut: vi.fn<CanvasPaneDeps["copyLut"]>(),
    upload: vi.fn(async () => undefined),
    download: vi.fn(),
    lastSize: { get: () => SIZE, set: vi.fn() },
    canvasMode: () => ({
      mode: { get: () => undefined, set: vi.fn(), subscribe: () => () => undefined },
      read: Promise.resolve(),
    }),
    views: memoryViews().views,
    managePresets: vi.fn(),
    metadataProperties: testMetadataProperties(),
    toolsColumn: memorySetting(false),
    pen: memorySetting(PEN_DEFAULTS),
    selectionBrush: memorySetting(SELECTION_BRUSH_DEFAULTS),
    showStats: memorySetting(false),
    drags: createEntryDrag(),
    painted,
    wand: fakeWand(),
    lastLine: memorySetting(""),
    lastPath: memorySetting(""),
    brushes: {
      brush: memorySetting({ ...BRUSH_DEFAULTS, hardness: 100, opacity: 100, size: 20 }),
      eraser: memorySetting({ ...ERASER_DEFAULTS, hardness: 100, size: 20 }),
      cloneStamp: memorySetting(CLONE_STAMP_DEFAULTS),
      penPressure: memorySetting(false),
    },
    shortcutFor: () => undefined,
  } satisfies CanvasPaneDeps;
  const announce = vi.fn();
  const reportReadout = vi.fn();
  const pane = createCanvasPane(
    {
      ...{ element: document.createElement("div"), reportReadout, announce },
      ...{ rendered: vi.fn(), showControls: vi.fn(), fileWork: fakeFileWork() },
    },
    deps,
  );
  onTestFinished(() => pane.dispose());
  // The list of layers and the selected one's settings, in the two sidebars.
  const panels = document.createElement("div");
  panels.append(pane.layers.element, pane.layers.actions, pane.controls as HTMLElement);
  document.body.replaceChildren(pane.element, panels);
  await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true });
  // jsdom loads no picture, so a mask's never says it is there.
  for (const picture of pane.element.querySelectorAll("image")) picture.dispatchEvent(new Event("load"));
  await canvasLoaded(pane);

  const find = <T extends HTMLElement>(selector: string) => panels.querySelector<T>(selector) as T;
  const stage = pane.element.querySelector(".canvas-stage") as HTMLElement;
  const row = (name: string) =>
    [...panels.querySelectorAll<HTMLElement>(".canvas-layer-row")].find(
      (each) => each.querySelector(".canvas-layer-name")?.textContent === name,
    ) as HTMLElement;
  // The canvas lies at the window's corner at 100%, so its pixels are the pointer's.
  const point = (type: string, [clientX, clientY]: readonly [number, number]) =>
    new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX, clientY });
  const dragOn = (target: Element, ...points: [number, number][]) => {
    target.dispatchEvent(point("pointerdown", points[0]));
    for (const each of points.slice(1)) window.dispatchEvent(point("pointermove", each));
    window.dispatchEvent(point("pointerup", points.at(-1) ?? points[0]));
  };
  const drag = (...points: [number, number][]) => dragOn(stage, ...points);
  const item = () => pane.element.querySelector(".canvas-box > li:last-child") as HTMLElement;
  const edit = (step: "undo" | "redo") => {
    stage.focus();
    pane.keyEdit(step);
  };
  const press = (name: string) => {
    row(name).dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
  };
  // A button beside the selected area. The press begins an action of its own.
  const offer = (name: string) => {
    const button = [...pane.element.querySelectorAll<HTMLButtonElement>(".canvas-area-buttons button")].find(
      ({ textContent }) => textContent === name,
    );
    button?.dispatchEvent(point("pointerdown", [0, 0]));
    window.dispatchEvent(point("pointerup", [0, 0]));
    button?.click();
  };
  const menuOf = (target: Element) =>
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const pickMask = (name: string) => row(name).querySelector<HTMLElement>(".canvas-layer-mask")?.click();
  const layersNow = () => parseCanvasFile(html)?.layers ?? [];
  const layer = (index = 0) => layersNow()[index] as CanvasImageLayer;
  const mask = (index = 0) => layer(index).mask;
  // What the first layer's mask shows at a point of the canvas.
  const shows = (x: number, y: number, index = 0) => {
    const held = mask(index);
    const { tiles, frame } = painted.of(held?.src ?? "") as PaintedImage;
    const [column, line] = [frame.left + x - (held?.x ?? 0), frame.top + y - (held?.y ?? 0)];
    const entries = [...tiles.keys()].sort((a, b) => a - b);
    const across = Math.ceil(frame.right / 64) - Math.floor(frame.left / 64);
    const at = Math.floor(column / 64) - Math.floor(frame.left / 64);
    const key = entries[(Math.floor(line / 64) - Math.floor(frame.top / 64)) * across + at];
    return ((tiles.get(key) as Uint32Array)[(((line % 64) + 64) % 64) * 64 + (((column % 64) + 64) % 64)] ?? 0) & 255;
  };
  const picked = () =>
    [...panels.querySelectorAll(".canvas-layer-thumb.picked")].map((each) => each.getAttribute("aria-label"));
  return {
    ...{ pane, deps, stage, find, row, drag, press, menuOf, pickMask, contextMenu, announce, reportReadout },
    ...{ dragOn, offer, item, edit, layersNow, layer, mask, shows, picked, panels, painted, content },
  };
}

describe("adding a mask", () => {
  it("shows all of its layer, picks it and the Eraser, and takes back in one Undo", async () => {
    const { menuOf, row, contextMenu, mask, shows, picked, edit, layer, reportReadout } = await setup([image("sky")]);
    menuOf(row("sky"));
    const labels = contextMenu.labels();
    expect(labels.indexOf("Add Mask")).toBeLessThan(labels.indexOf("Add Adjustment"));
    contextMenu.pick("Add Mask");
    expect(mask()).toMatchObject({ x: 0, y: 0, ...SIZE });
    expect(mask()?.src).toMatch(/^poster\.canvas\/[0-9a-f]{32}\.png$/);
    expect([shows(0, 0), shows(399, 299)]).toEqual([255, 255]);
    expect(picked()).toEqual(["Mask of sky"]);
    expect(reportReadout).toHaveBeenLastCalledWith("Drag to hide parts of “sky”");
    edit("undo");
    expect(layer().mask).toBeUndefined();
  });

  it("is offered on every kind of layer without one, and on none that is locked", async () => {
    const layers = [LOOK, shape(), group({}, image("in")), image("masked", { mask: MASK }), image("held")];
    const { menuOf, row, contextMenu } = await setup([...layers.slice(0, 4), image("held", { locked: true })]);
    const offered = (name: string) => {
      menuOf(row(name));
      const item = contextMenu.rows().find(({ label }) => label === "Add Mask");
      return item !== undefined && !item.disabled?.({} as never, undefined);
    };
    expect(["Look", "Box", "Things", "masked", "held"].map(offered)).toEqual([true, true, true, false, false]);
  });

  it("keeps a selected area alone, and one Undo brings back the layer whole and the area", async () => {
    const { pane, press, drag, mask, shows, picked, edit, offer } = await setup([image("sky")]);
    press("sky");
    pane.pickTool("marquee");
    drag([40, 30], [100, 90]);
    offer("Add mask");
    expect(mask()).toMatchObject({ x: 0, y: 0, ...SIZE });
    expect([shows(40, 30), shows(99, 89), shows(39, 30), shows(101, 89)]).toEqual([255, 255, 0, 0]);
    expect(picked()).toEqual(["Mask of sky"]);
    expect(pane.hasArea()).toBe(false);
    edit("undo");
    expect([mask(), pane.hasArea()]).toEqual([undefined, true]);
    edit("redo");
    expect([shows(40, 30), shows(39, 30), pane.hasArea()]).toEqual([255, 0, false]);
  });

  it("shows or hides a selected area of the mask that is picked, in one Undo step too", async () => {
    const { pane, drag, pickMask, mask, shows, edit, offer, menuOf, row, contextMenu } = await setup([image("sky")]);
    menuOf(row("sky"));
    contextMenu.pick("Add Mask");
    const whole = mask()?.src;
    pickMask("sky");
    pane.pickTool("marquee");
    drag([40, 30], [100, 90]);
    offer("Hide");
    expect([shows(40, 30), shows(39, 30), pane.hasArea()]).toEqual([0, 255, false]);
    edit("undo");
    expect([mask()?.src, pane.hasArea()]).toEqual([whole, true]);
  });
});

describe("painting a mask", () => {
  const added = async () => {
    const all = await setup([image("sky")]);
    all.menuOf(all.row("sky"));
    all.contextMenu.pick("Add Mask");
    return all;
  };

  it("hides with the Eraser and shows again with the Brush, one Undo step a stroke", async () => {
    const { drag, shows, pane, mask, edit } = await added();
    drag([50, 50], [100, 50]);
    const erased = mask()?.src;
    expect([shows(50, 50), shows(100, 50), shows(75, 80)]).toEqual([0, 0, 255]);
    pane.pickTool("brush");
    drag([50, 50]);
    expect([shows(50, 50), shows(100, 50)]).toEqual([255, 0]);
    edit("undo");
    expect(mask()?.src).toBe(erased);
    edit("redo");
    expect(shows(50, 50)).toBe(255);
  });

  it("leaves the layer's own pixels alone, and offers no color", async () => {
    const { drag, layersNow, find, pane } = await added();
    pane.pickTool("brush");
    expect(find(".canvas-brush-look .canvas-text-swatch").hidden).toBe(true);
    drag([50, 50]);
    expect(layersNow()).toHaveLength(1);
    expect(layersNow()[0]).toMatchObject({ src: "art/sky.png" });
  });

  it("keeps Clone Stamp off a selected mask", async () => {
    const { drag, mask, pane, announce } = await added();
    const before = mask()?.src;
    pane.pickTool("cloneStamp");
    drag([50, 50], [100, 50]);
    expect(announce).toHaveBeenLastCalledWith("Select the image instead of its mask to clone.");
    expect(mask()?.src).toBe(before);
  });

  it("says why it can't, and changes nothing", async () => {
    for (const [over, says] of [
      [{ locked: true }, "Unlock “sky” to change its mask."],
      [{ hidden: true }, "Show “sky” to change its mask."],
      [{ mask: { ...MASK, hidden: true } }, "Turn on “Use the mask” to change the mask of “sky”."],
    ] as const) {
      const { pickMask, pane, drag, announce, deps } = await setup([image("sky", { mask: MASK, ...over })]);
      pickMask("sky");
      pane.pickTool("eraser");
      drag([50, 50]);
      expect(announce).toHaveBeenLastCalledWith(says);
      expect(deps.scheduleSave).not.toHaveBeenCalled();
    }
  });

  it("inverts, and removes with its layer picked after", async () => {
    const { find, shows, layer, picked, drag } = await added();
    drag([50, 50]);
    const buttons = () => [...find(".canvas-layer-settings").querySelectorAll<HTMLButtonElement>("button")];
    buttons()
      .find(({ textContent }) => textContent === "Invert")
      ?.click();
    expect([shows(50, 50), shows(200, 200)]).toEqual([255, 0]);
    find("[aria-label='Remove the mask']").click();
    expect(layer().mask).toBeUndefined();
    expect(picked()).not.toContain("Mask of sky");
  });

  it("keeps the keyboard as Remove goes with the mask, for Undo to bring it back", async () => {
    const { find, mask, pane, pickMask } = await setup([image("sky", { mask: MASK })]);
    pickMask("sky");
    const remove = find("[aria-label='Remove the mask']");
    // Nothing is laid out here for a browser's own answer.
    remove.checkVisibility = () => !remove.hidden;
    remove.focus();
    remove.click();
    expect(mask()).toBeUndefined();
    expect(document.activeElement).toBe(pane.controls);
    pane.keyEdit("undo");
    expect(mask()).toMatchObject(MASK);
  });
});

describe("moving a mask and its layer", () => {
  it("moves both while linked, and the one that is picked once unlinked", async () => {
    const { press, pickMask, dragOn, item, layer, mask, find, pane } = await setup([image("sky", { mask: MASK })]);
    press("sky");
    dragOn(item(), [60, 60], [90, 70]);
    expect([layer(), mask()]).toMatchObject([
      { x: 50, y: 20 },
      { x: 30, y: 10 },
    ]);
    find(".canvas-mask-chain").click();
    expect(mask()?.unlinked).toBe(true);
    press("sky");
    dragOn(item(), [60, 60], [70, 60]);
    expect([layer(), mask()]).toMatchObject([
      { x: 60, y: 20 },
      { x: 30, y: 10 },
    ]);
    pickMask("sky");
    dragOn(pane.element.querySelector(".canvas-selection") as HTMLElement, [60, 60], [100, 60]);
    expect([layer(), mask()]).toMatchObject([
      { x: 60, y: 20 },
      { x: 70, y: 10 },
    ]);
  });

  it("takes the masks in a moved group along, linked or not alike", async () => {
    const inner = shape({ mask: { ...MASK, x: 5 } });
    const { press, dragOn, item, layersNow } = await setup([group({ mask: MASK }, inner)]);
    press("Things");
    dragOn(item().querySelector("li") as HTMLElement, [60, 60], [70, 65]);
    const [things] = layersNow() as Extract<CanvasLayer, { kind: "group" }>[];
    expect([things.mask, things.layers[0], things.layers[0].mask]).toMatchObject([
      { x: 10, y: 5 },
      { x: 60, y: 55 },
      { x: 15, y: 5 },
    ]);
  });

  it("has no chain on a layer that covers the canvas", async () => {
    const { row } = await setup([{ ...LOOK, mask: MASK } as CanvasLayer]);
    expect(row("Look").querySelector(".canvas-layer-mask")).not.toBeNull();
    expect(row("Look").querySelector(".canvas-mask-chain")).toBeNull();
  });
});

describe("a mask's controls", () => {
  it("shows its settings while it is picked, and writes only what isn't as it starts", async () => {
    const { pickMask, press, find, panels, mask } = await setup([image("sky", { mask: MASK })]);
    pickMask("sky");
    expect(find(".canvas-settings-type").textContent).toBe("Mask");
    expect(find(".canvas-layer-settings-head > .canvas-layer-eye").hidden).toBe(true);
    const enter = (label: string, value: string) => {
      const input = panels.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event("input"));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    };
    enter("Softness", "12");
    enter("Mask opacity", "60");
    expect(mask()).toMatchObject({ softness: 12, opacity: 0.6 });
    enter("Softness", "0");
    enter("Mask opacity", "100");
    expect([mask()?.softness, mask()?.opacity]).toEqual([undefined, undefined]);
    const use = find(".canvas-mask-use [role='switch']");
    use.click();
    expect(mask()?.hidden).toBe(true);
    expect(panels.querySelector(".canvas-mask-off")).not.toBeNull();
    press("sky");
    expect(find(".canvas-settings-type").textContent).not.toBe("Mask");
  });

  it("has the tab to itself: its layer's effects have sections only while the layer is picked", async () => {
    const shadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };
    const { pickMask, press, panels } = await setup([image("sky", { mask: MASK, shadow })]);
    const sections = () => panels.querySelectorAll(".canvas-part-section").length;
    press("sky");
    expect(sections()).toBe(1);
    pickMask("sky");
    expect(sections()).toBe(0);
    press("sky");
    expect(sections()).toBe(1);
  });

  it("deletes from the mask's own menu", async () => {
    const { row, menuOf, contextMenu, layer } = await setup([image("sky", { mask: MASK })]);
    menuOf(row("sky").querySelector(".canvas-layer-mask") as Element);
    expect(contextMenu.labels()).toEqual(["Delete"]);
    contextMenu.pick("Delete");
    expect(layer().mask).toBeUndefined();
    expect(row("sky").getAttribute("aria-selected")).toBe("true");
  });

  it("tints from the Layers header, only where the canvas has a mask, and saves nothing", async () => {
    const without = await setup([image("sky")]);
    expect(without.find(".canvas-layers-tint").hidden).toBe(true);
    const { find, pickMask, pane, deps } = await setup([image("sky", { mask: MASK })]);
    const tint = () => pane.element.querySelector(".canvas-mask-tint")?.childElementCount;
    pickMask("sky");
    expect([find(".canvas-layers-tint").hidden, tint()]).toEqual([false, 0]);
    find(".canvas-layers-tint").click();
    expect(tint()).toBe(1);
    find(".canvas-layers-tint").click();
    expect(tint()).toBe(0);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("says when a mask's picture is missing", async () => {
    const { row, pickMask, pane, drag, announce } = await setup([image("sky", { mask: MASK })], {
      missing: [MASK.src],
    });
    expect(row("sky").querySelector(".canvas-layer-detail")?.textContent).toBe("Missing mask");
    expect(row("sky").querySelector(".canvas-layer-mask")?.classList).toContain("missing");
    pickMask("sky");
    pane.pickTool("eraser");
    drag([50, 50]);
    expect(announce).toHaveBeenLastCalledWith("The mask of “sky” couldn't be read.");
  });
});

describe("a mask drawn live", () => {
  const point = (type: string, [clientX, clientY]: readonly [number, number]) =>
    new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX, clientY });

  async function live() {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(SIZE.width);
    const started: (LiveMask & { options: LiveMaskOptions })[] = [];
    liveMasks.start = (options) => {
      started.push({ options, paint: vi.fn(), follow: vi.fn(), moved: vi.fn(), remove: vi.fn() });
      return started[started.length - 1];
    };
    onTestFinished(() => {
      liveMasks.start = undefined;
    });
    const all = await setup([image("sky")]);
    all.menuOf(all.row("sky"));
    all.contextMenu.pick("Add Mask");
    // The pictures of the masks held now, there at last.
    async function arrive() {
      for (const picture of all.pane.element.querySelectorAll("image")) picture.dispatchEvent(new Event("load"));
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    }
    await arrive();
    const press = (at: [number, number]) => all.stage.dispatchEvent(point("pointerdown", at));
    // A stroke draws once a frame.
    async function move(at: [number, number]) {
      window.dispatchEvent(point("pointermove", at));
      await new Promise(requestAnimationFrame);
    }
    const release = (at: [number, number]) => window.dispatchEvent(point("pointerup", at));
    return { ...all, started, arrive, press, move, release };
  }

  it("shows each step of a stroke, and stays till the layer's own drawing has the mask it made", async () => {
    const { started, press, move, release, arrive, item, shows } = await live();
    press([50, 50]);
    await move([80, 50]);
    expect(started).toHaveLength(1);
    const [{ options, paint, remove, follow }] = started;
    expect(options.item).toBe(item());
    expect(vi.mocked(paint).mock.calls.length).toBeGreaterThan(1);
    release([80, 50]);
    expect(shows(80, 50)).toBe(0);
    expect(follow).toHaveBeenLastCalledWith(item());
    expect(remove).not.toHaveBeenCalled();
    await arrive();
    expect(remove).toHaveBeenCalledOnce();
  });

  it("goes on with a stroke that starts before then, and gives way to the last one's mask alone", async () => {
    const { started, press, move, release, arrive, drag, shows } = await live();
    drag([50, 50], [80, 50]);
    press([50, 90]);
    await move([80, 90]);
    expect(started).toHaveLength(1);
    const [{ remove, paint }] = started;
    const painted = vi.mocked(paint).mock.calls.length;
    await arrive();
    expect(remove).not.toHaveBeenCalled();
    await move([100, 90]);
    expect(vi.mocked(paint).mock.calls.length).toBeGreaterThan(painted);
    release([100, 90]);
    expect(remove).not.toHaveBeenCalled();
    await arrive();
    expect(remove).toHaveBeenCalledOnce();
    expect([shows(80, 50), shows(100, 90)]).toEqual([0, 0]);
  });

  it("goes with an Undo, and with a stroke that Escape ends", async () => {
    const { started, press, move, drag, edit, pane, shows } = await live();
    drag([50, 50], [80, 50]);
    edit("undo");
    expect(started[0].remove).toHaveBeenCalledOnce();
    press([50, 50]);
    await move([80, 50]);
    pane.dismissTransient?.();
    expect(started).toHaveLength(2);
    expect(started[1].remove).toHaveBeenCalledOnce();
    expect(shows(50, 50)).toBe(255);
  });

  it("stays gone when it fails after a stroke's last step", async () => {
    const { started, press, release, shows, deps } = await live();
    // One press covers all there is, so the release draws no step of its own.
    const { eraser } = deps.brushes;
    eraser.set({ ...eraser.get(), size: 2000 });
    press([50, 50]);
    const [{ options, follow, remove }] = started;
    options.failed();
    const followed = vi.mocked(follow).mock.calls.length;
    release([50, 50]);
    expect(vi.mocked(follow).mock.calls).toHaveLength(followed);
    expect(remove).toHaveBeenCalledOnce();
    expect(shows(50, 50)).toBe(0);
  });

  it("leaves the stroke to the mask's own pictures where it can't be drawn after all", async () => {
    const { started, press, move, release, shows } = await live();
    press([50, 50]);
    await move([60, 50]);
    const [{ options, paint, remove }] = started;
    options.failed();
    expect(remove).toHaveBeenCalledOnce();
    const painted = vi.mocked(paint).mock.calls.length;
    await move([80, 50]);
    release([80, 50]);
    expect(vi.mocked(paint).mock.calls).toHaveLength(painted);
    expect(started).toHaveLength(1);
    expect([shows(50, 50), shows(80, 50)]).toEqual([0, 0]);
  });
});
