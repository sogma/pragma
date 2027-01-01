// @vitest-environment jsdom
// What an open canvas draws in 3D: objects added, turned, lit, redrawn and
// converted, and layers given depth. How a change waits for its
// pictures is canvasObjectEdits.test.ts's, and what draws them
// objectStage.spec.ts's.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasFileResponse, CanvasLayerModel } from "../../../../src/protocol/api.ts";
import {
  type ExtrudedLayer,
  extrudedPaths,
  extrusionMark,
  type LayerExtrusion,
  type SolidLayer,
} from "../../../../src/protocol/canvasExtrusion.ts";
import {
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasObjectLayer,
  type CanvasShapeLayer,
  type CanvasTextLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../../../src/protocol/canvasFile.ts";
import { DEFAULT_LIGHT, type ObjectLight, snapshotMark } from "../../../../src/protocol/canvasObject.ts";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS } from "../../../../web/lib/brushSettings.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import { LOGO_COLORS } from "../../../../web/lib/logoColors.ts";
import { UnreadableModel } from "../../../../web/lib/modelFile.ts";
import { PEN_DEFAULTS } from "../../../../web/lib/penSettings.ts";
import { SELECTION_BRUSH_DEFAULTS } from "../../../../web/lib/selectionBrushSettings.ts";
import { createDialogService } from "../../../../web/services/dialog.ts";
import { createPaintedImages } from "../../../../web/services/paintedImages.ts";
import { createLinksList } from "../../../../web/view/linksList.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";
import { EXTRUSION } from "../../../support/extrusion.ts";
import { fakeWand } from "../../../support/fakeWand.ts";
import { fakeLayerSolids } from "../../../support/layerSolids.ts";
import { fakeObjectDrawings, SOLID_ROOM } from "../../../support/objectDrawings.ts";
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

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const PATH = "poster.canvas.html";
const SIZE = { width: 400, height: 300 };
const VIEW = { turn: -32, tilt: 14, lens: 50 };
const NEON: ObjectLight = { setup: "neon", right: 10, up: 20, key: 80, fill: 60 };

const digest = (name: string, version = "1") => `${name}-${version}`;
function object(name: string, over: Partial<CanvasObjectLayer> = {}, lit = DEFAULT_LIGHT): CanvasObjectLayer {
  const layer: CanvasObjectLayer = {
    ...{ kind: "object", name, model: `models/${name}.glb`, snapshot: `poster.canvas/${name}.png` },
    ...{ x: 20, y: 10, width: 200, height: 200, view: VIEW, opacity: 1 },
    ...over,
  };
  return { ...layer, mark: over.mark ?? snapshotMark(layer, lit, digest(name)) };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  let urls = 0;
  URL.createObjectURL = () => `blob:${++urls}`;
  URL.revokeObjectURL = () => undefined;
});

afterEach(() => vi.restoreAllMocks());

// A snapshot matches its layer unless `over` says otherwise.
const FONT = "fonts/Anton.woff2";
function solid<Layer extends SolidLayer>(layer: Layer, over: Partial<LayerExtrusion> = {}, lit = DEFAULT_LIGHT) {
  const extrusion = { ...EXTRUSION, snapshot: `poster.canvas/${layer.name}.png`, ...over };
  const extruded = { ...layer, extrusion } as Layer & ExtrudedLayer;
  extrusion.mark = over.mark ?? markOf(extruded, lit);
  return extruded;
}
const markOf = (layer: ExtrudedLayer, lit = DEFAULT_LIGHT, version = "1"): string =>
  layer.kind === "text"
    ? extrusionMark(layer, undefined, lit, digest(FONT, version))
    : layer.kind === "shape"
      ? extrusionMark(layer, layer, lit, "")
      : extrusionMark(layer, { width: layer.width ?? 0, height: layer.height ?? 0 }, lit, digest(layer.src, version));
const text = (name: string, over: Partial<CanvasTextLayer> = {}): CanvasTextLayer => ({
  ...{ kind: "text", name, text: name, font: FONT, x: 20, y: 10, size: 40, lineHeight: 1.2 },
  ...{ color: "#f6e3c2", align: "left", opacity: 1 },
  ...over,
});
const image = (name: string, over: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  ...{ name, src: `art/${name}.png`, x: 0, y: 0, width: 50, height: 50, opacity: 1 },
  ...over,
});
const shape = (name: string, over: Partial<CanvasShapeLayer> = {}): CanvasShapeLayer => ({
  kind: "shape",
  shape: "rectangle",
  name,
  color: "#ff0000",
  opacity: 1,
  x: 0,
  y: 0,
  width: 100,
  height: 80,
  ...over,
});

async function setup(
  layers: CanvasLayer[],
  {
    missing = [],
    light,
    reviewed = false,
    infinite,
  }: { missing?: string[]; light?: ObjectLight; reviewed?: boolean; infinite?: boolean } = {},
) {
  const models: Record<string, CanvasLayerModel> = {};
  for (const name of ["chair", "lamp", "vase"]) {
    models[`models/${name}.glb`] = { path: `models/${name}.glb`, version: "1", bytes: 9, digest: digest(name) };
  }
  for (const src of missing) delete models[src];
  // The version of each file, one changed since the canvas was drawn a later
  // one.
  const versions: Record<string, string> = {};
  const found = (srcs: readonly string[], extruded: readonly string[], ending: string) =>
    srcs.flatMap((src) => {
      if (missing.includes(src) || !src.endsWith(ending)) return [];
      const version = versions[src] ?? "1";
      return [[src, { path: src, version, ...(extruded.includes(src) && { digest: digest(src, version) }) }] as const];
    });
  const look = (srcs: readonly string[], extruded: readonly string[] = []) => ({
    images: Object.fromEntries(
      found(srcs, extruded, ".png").map(([src, file]) => {
        const owned = src.startsWith("poster.canvas/") && { owned: true as const };
        return [src, { ...file, size: { width: 200, height: 200 }, ...owned }];
      }),
    ),
    fonts: Object.fromEntries(found(srcs, extruded, ".woff2")),
    luts: {},
    models: Object.fromEntries(srcs.flatMap((src) => (models[src] ? [[src, models[src]]] : []))),
  });
  const content = newCanvasHtml({ ...SIZE, layers, light, infinite }, PATH);
  let html = content;
  const file: CanvasFileResponse = {
    ...{ kind: "canvas", path: PATH, revision: "r1", content },
    ...look(
      [...content.matchAll(/data-(?:src|mask|snapshot|font)="([^"]+)"/g)].map(([, src]) => src),
      extrudedPaths(layers),
    ),
  };
  const contextMenu = fakeContextMenu();
  const painted = createPaintedImages({ encode: vi.fn(async () => new Blob()), send: vi.fn(async () => undefined) });
  const drawings = fakeObjectDrawings();
  const confirm = vi.fn(async (_options: { message: string }) => false);
  const deps = {
    loadFile: vi.fn(async () => file),
    embedFile: vi.fn<CanvasPaneDeps["embedFile"]>(),
    fetchDigests: vi.fn<CanvasPaneDeps["fetchDigests"]>(async () => ({})),
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(),
    mergeLayers: vi.fn<CanvasPaneDeps["mergeLayers"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async () => {}),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[], extruded?: readonly string[]) =>
      look(srcs, extruded),
    ),
    reportProblems: vi.fn(),
    noteRevision: vi.fn(),
    settledRevision: vi.fn((): string | undefined => "r1"),
    scheduleSave: vi.fn<CanvasPaneDeps["scheduleSave"]>((_path, next) => {
      html = next;
    }),
    pendingContent: vi.fn((): string | undefined => undefined),
    flush: vi.fn(async () => true),
    flushAll: vi.fn(async () => true),
    dialog: () => ({ ...createDialogService(document.body), confirm }) as never,
    reviews: {
      owner: () => (reviewed ? "thread" : undefined),
      thread: () => undefined,
      subscribe: () => () => {},
    } as never,
    contextMenu,
    openPath: vi.fn(),
    createLinksList,
    describe: vi.fn(async () => undefined),
    treeOrder: (paths: readonly string[]) => [...paths],
    readBacklinks: vi.fn<CanvasPaneDeps["readBacklinks"]>(async () => []),
    pickImage: vi.fn(),
    pickModel: vi.fn<CanvasPaneDeps["pickModel"]>(),
    drawings,
    solids: fakeLayerSolids(),
    expedite: vi.fn<CanvasPaneDeps["expedite"]>(async () => undefined),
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
      brush: memorySetting(BRUSH_DEFAULTS),
      eraser: memorySetting(ERASER_DEFAULTS),
      cloneStamp: memorySetting(CLONE_STAMP_DEFAULTS),
      penPressure: memorySetting(false),
    },
    shortcutFor: () => undefined,
  } satisfies CanvasPaneDeps;
  const announce = vi.fn();
  const fileWork = fakeFileWork();
  const group = document.createElement("div");
  const pane = createCanvasPane(
    {
      ...{ element: group, reportReadout: vi.fn(), announce },
      ...{ rendered: vi.fn(), showControls: vi.fn(), fileWork },
    },
    deps,
  );
  onTestFinished(() => pane.dispose());
  const panels = document.createElement("div");
  panels.append(pane.layers.element, pane.layers.actions, pane.controls as HTMLElement);
  document.body.replaceChildren(pane.element, panels);
  await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true });
  await canvasLoaded(pane);

  const find = <T extends HTMLElement>(name: string) => panels.querySelector<T>(`[aria-label="${name}"]`) as T;
  const field = (name: string) => panels.querySelector(`input[aria-label="${name}"]`) as HTMLInputElement;
  const row = (name: string) =>
    [...panels.querySelectorAll<HTMLElement>(".canvas-layer-row")].find(
      (each) => each.querySelector(".canvas-layer-name")?.textContent === name,
    ) as HTMLElement;
  const press = (name: string, keys: PointerEventInit = {}) => {
    row(name).dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true, ...keys }));
    window.dispatchEvent(new PointerEvent("pointerup", keys));
  };
  const enter = (name: string, value: string) => {
    const input = field(name);
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  };
  const point = (type: string, [clientX, clientY]: readonly [number, number]) =>
    new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX, clientY });
  const edit = (step: "undo" | "redo") => {
    (pane.element.querySelector(".canvas-stage") as HTMLElement).focus();
    pane.keyEdit(step);
  };
  const button = (text: string) =>
    [...panels.querySelectorAll<HTMLButtonElement>("button")].find((each) => each.textContent === text);
  const canvas = () => parseCanvasFile(html);
  const saves = () => deps.scheduleSave.mock.calls.length;
  return {
    ...{ pane, deps, drawings, painted, announce, fileWork, contextMenu, confirm, models, versions, panels },
    ...{ find, field, row, press, enter, point, edit, button, canvas, saves },
    layers: () => (canvas()?.layers ?? []) as CanvasObjectLayer[],
    solids: () => (canvas()?.layers ?? []) as ExtrudedLayer[],
    ball: () => pane.element.querySelector(".canvas-object-ball") as HTMLElement,
    trouble: () => panels.querySelector(".canvas-object-trouble") as HTMLElement,
    detail: (name: string) => row(name).textContent,
    settled: (count: number) => vi.waitFor(() => expect(saves()).toBe(count)),
    menuOf: (name: string) =>
      row(name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    html: () => html,
    stage: () => [...pane.element.querySelectorAll<HTMLElement>(".canvas-box > li")],
    live: () => pane.element.querySelector("canvas.canvas-object-live"),
    // Canvas Size, its new width typed and applied.
    widen(width: string) {
      pane.changeSize();
      const input = group.querySelector('.size-dialog-panel input[aria-label="Width"]') as HTMLInputElement;
      input.value = width;
      input.dispatchEvent(new Event("input"));
      [...group.querySelectorAll("button")].find((each) => each.textContent === "Resize")?.click();
    },
  };
}

describe("adding an object", () => {
  it("lands it with its first picture, selected, in the middle and three quarters of the shorter side", async () => {
    const { deps, pane, contextMenu, layers, settled, drawings, panels, ball } = await setup([image("sky")]);
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    drawings.held = true;
    contextMenu.pick("3D object…");
    deps.pickModel.mock.calls[0][3]("models/chair.glb");
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    drawings.pending[0].done();
    await settled(1);
    const [chair, sky] = layers();
    expect(chair).toMatchObject({
      ...{ kind: "object", name: "chair", model: "models/chair.glb", view: VIEW, x: 88, y: 38, width: 225 },
      ...{ groundShadow: { amount: 45, softness: 40 }, mark: snapshotMark(chair, DEFAULT_LIGHT, digest("chair")) },
    });
    expect(chair.light).toBeUndefined();
    expect(sky.name).toBe("sky");
    expect(panels.querySelector('.canvas-layer-row[aria-selected="true"]')?.textContent).toContain("chair");
    expect(ball().hidden).toBe(false);
  });

  it("adds nothing for a file that isn't there, and says so", async () => {
    const { deps, pane, announce } = await setup([image("sky")]);
    pane.addObject();
    deps.pickModel.mock.calls[0][3]("models/gone.glb");
    await vi.waitFor(() => expect(announce).toHaveBeenCalledWith("gone.glb isn't a 3D object Pragma can read."));
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });
});

describe("turning an object", () => {
  it("keeps the other layer sharp and gives the new snapshot's save priority over refinement", async () => {
    const { pane, press, enter, stage, deps, drawings, settled } = await setup([object("chair"), object("lamp")]);
    vi.stubGlobal("devicePixelRatio", 2);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(200);
    const area = pane.element.querySelector(".canvas-stage") as HTMLElement;
    vi.spyOn(area, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const frame = (index: number) => stage()[index].querySelector(".canvas-object-detail");
    press("chair");
    await vi.waitFor(() => expect(drawings.detail).toHaveBeenCalledTimes(2));
    const lamp = frame(1);
    expect(lamp).not.toBeNull();
    const save = Promise.withResolvers<void>();
    deps.expedite.mockReturnValueOnce(save.promise);
    drawings.held = true;
    enter("Turn", "45");
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    expect(frame(1)).toBe(lamp);
    expect(deps.expedite).not.toHaveBeenCalled();
    drawings.pending[0].done();
    await settled(1);
    expect(deps.expedite).toHaveBeenCalledWith(PATH);
    expect(frame(1)).toBe(lamp);
    expect(frame(0)).toBeNull();
    expect(drawings.detail).toHaveBeenCalledTimes(2);
    save.resolve();
    await vi.waitFor(() => expect(frame(0)).not.toBeNull());
    expect(frame(1)).toBe(lamp);
    expect(drawings.detail).toHaveBeenCalledTimes(3);
  });

  it("draws it live under the pointer and lands one edit on release, which one Undo takes back", async () => {
    const was = object("chair");
    const { ball, point, press, drawings, layers, settled, edit, pane, saves } = await setup([was]);
    press("chair");
    ball().dispatchEvent(point("pointerdown", [100, 100]));
    window.dispatchEvent(point("pointermove", [140, 100]));
    await vi.waitFor(() => expect(pane.element.querySelector("canvas.canvas-object-live")).not.toBeNull());
    expect(drawings.draw.mock.calls.at(-1)?.[2].view).toEqual({ ...VIEW, turn: -12 });
    expect(saves()).toBe(0);
    window.dispatchEvent(point("pointerup", [140, 100]));
    await settled(1);
    expect(layers()[0]).toMatchObject({ view: { ...VIEW, turn: -12 } });
    expect(pane.element.querySelector("canvas.canvas-object-live")).toBeNull();
    edit("undo");
    expect(layers()[0]).toMatchObject({ view: VIEW, snapshot: was.snapshot, mark: was.mark });
    edit("redo");
    expect(layers()[0].snapshot).not.toBe(was.snapshot);
  });

  it("takes back a change still being drawn once it has landed", async () => {
    const { enter, press, drawings, layers, settled, edit, pane, fileWork } = await setup([object("chair")]);
    press("chair");
    drawings.held = true;
    enter("Turn", "45");
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    expect(fileWork.going).toEqual([`Drawing ${PATH} on ${PATH}`]);
    edit("undo");
    expect(pane.canKeyEdit("undo")).toBe(true);
    drawings.pending[0].done();
    await settled(2);
    expect(fileWork.going).toEqual([]);
    expect(layers()[0].view).toEqual(VIEW);
  });

  it("waits for a pending 3D edit before jumping to the History step picked", async () => {
    const was = object("chair");
    const { enter, press, pane, drawings, layers, settled, saves } = await setup([was]);
    const { element } = pane.history;
    document.body.append(element);
    pane.history.setInSight(true);
    press("chair");
    enter("X", "90");
    await settled(1);
    drawings.held = true;
    enter("Turn", "45");
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    const steps = () => [...element.querySelectorAll("button")];
    expect(steps().map((step) => step.textContent)).toEqual(["Open", "Move Layer"]);
    steps()[0].click();
    expect(saves()).toBe(1);
    drawings.pending[0].done();
    await settled(3);
    expect(steps()[0].getAttribute("aria-current")).toBe("step");
    expect(layers()[0]).toMatchObject({ x: was.x, view: VIEW });
    expect(steps()[2].textContent).toBe("Change View");
    steps()[2].click();
    expect(layers()[0]).toMatchObject({ x: 90, view: { turn: 45 } });
  });

  it("keeps its settings and its ball off while it is locked, and its place too", async () => {
    const { press, field, ball, find } = await setup([object("chair", { locked: true })]);
    press("chair");
    expect(ball().hidden).toBe(true);
    for (const name of ["X", "Layer width (px)", "Turn", "Lens"]) expect(field(name)?.disabled ?? true).toBe(true);
    expect((find("Global light") as HTMLButtonElement).disabled).toBe(true);
    expect(find<HTMLButtonElement>("Light enabled").disabled).toBe(true);
    expect(field("Shine").disabled).toBe(true);
  });

  it("redraws for a new size and rotation, and never for its place, opacity or name", async () => {
    const { press, enter, layers, settled, drawings } = await setup([object("chair")]);
    press("chair");
    enter("X", "90");
    await settled(1);
    expect(layers()[0]).toMatchObject({ x: 90, snapshot: "poster.canvas/chair.png" });
    expect(drawings.picture).not.toHaveBeenCalled();
    enter("Layer width (px)", "120");
    await settled(2);
    expect(layers()[0]).toMatchObject({ width: 120, height: 120 });
    expect(drawings.picture).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 120);
  });
});

describe("the light", () => {
  const three = () => [object("chair"), object("lamp", { locked: true }), object("vase", { hidden: true })];

  it("sets shine on one model using Global light, and resets it to the model's own materials", async () => {
    const { press, find, field, enter, layers, canvas, drawings, settled, edit } = await setup([
      object("chair"),
      object("lamp"),
    ]);
    const before = layers();
    press("chair");
    const light = find("Light enabled").closest(".canvas-section")?.querySelector(".canvas-section-body");
    expect(light?.lastElementChild?.contains(field("Shine"))).toBe(true);
    expect(field("Shine").value).toBe("0%");
    enter("Shine", "-55");
    await settled(1);
    const [matte] = layers();
    expect(matte).toMatchObject({ shine: -55, mark: snapshotMark(matte, DEFAULT_LIGHT, digest("chair")) });
    expect(matte.snapshot).not.toBe(before[0].snapshot);
    expect(drawings.picture.mock.calls[0][1]).toMatchObject({ shine: -55 });
    expect(layers()[1]).toEqual(before[1]);
    expect(canvas()?.light).toBeUndefined();
    edit("undo");
    expect(layers()).toEqual(before);
    edit("redo");
    expect(layers()[0]).toEqual(matte);
    press("chair");
    const track = field("Shine").closest(".slider-row")?.querySelector("input[type=range]");
    track?.dispatchEvent(new MouseEvent("dblclick"));
    await settled(4);
    expect(layers()[0].shine).toBeUndefined();
    expect(layers()[0].mark).toBe(before[0].mark);
  });

  it("switches off lighting on one model and restores its saved light", async () => {
    const own = { ...NEON, hidden: true };
    const { press, find, field, layers, canvas, drawings, settled, edit } = await setup([
      object("chair", { light: own, shine: 68 }),
      object("lamp"),
    ]);
    const before = layers();
    press("chair");
    expect(field("Shine").value).toBe("68%");
    find("Light enabled").click();
    await settled(1);
    const [unlit] = layers();
    expect(unlit).toMatchObject({ unlit: true, light: own, mark: snapshotMark(unlit, DEFAULT_LIGHT, digest("chair")) });
    expect(unlit.snapshot).not.toBe(before[0].snapshot);
    expect(unlit.shine).toBe(68);
    expect(field("Shine").disabled).toBe(true);
    expect(drawings.picture.mock.calls[0][1]).toMatchObject({ unlit: true });
    expect(layers()[1]).toEqual(before[1]);
    expect(canvas()?.light).toBeUndefined();
    expect(find<HTMLButtonElement>("Global light").disabled).toBe(true);
    expect(find<HTMLButtonElement>("Ground shadow enabled").disabled).toBe(false);
    edit("undo");
    expect(layers()).toEqual(before);
    edit("redo");
    expect(layers()[0]).toEqual(unlit);
    press("chair");
    find("Light enabled").click();
    await settled(4);
    expect(layers()[0].unlit).toBeUndefined();
    expect(layers()[0]).toMatchObject({ light: own, mark: before[0].mark });
    expect(field("Shine").disabled).toBe(false);
    expect(field("Shine").value).toBe("68%");
    expect(find("Global light").getAttribute("aria-checked")).toBe("true");
  });

  it("lights every object from one place, and one Undo takes all of it back", async () => {
    const { press, enter, canvas, settled, edit, layers } = await setup(three());
    const before = layers();
    press("chair");
    enter("Key light", "150");
    await settled(1);
    const light = { ...DEFAULT_LIGHT, key: 150 };
    expect(canvas()?.light).toEqual(light);
    for (const each of layers()) expect(each.mark).toBe(snapshotMark(each, light, digest(each.name)));
    edit("undo");
    expect(canvas()?.light).toBeUndefined();
    expect(layers()).toEqual(before);
  });

  it("starts an object's own light as a copy of the canvas's, and keeps it while the switch is back on", async () => {
    const { press, find, enter, canvas, layers, settled, drawings } = await setup(
      [object("chair", {}, NEON), object("lamp", {}, NEON)],
      { light: NEON },
    );
    press("chair");
    find("Global light").click();
    await settled(1);
    expect(layers()[0].light).toEqual(NEON);
    expect(drawings.picture).not.toHaveBeenCalled();
    enter("Fill light", "10");
    await settled(2);
    expect(layers()[0].light).toEqual({ ...NEON, fill: 10 });
    expect(canvas()?.light).toEqual(NEON);
    expect(drawings.picture).toHaveBeenCalledTimes(1);
    find("Global light").click();
    await settled(3);
    expect(layers()[0].light).toEqual({ ...NEON, fill: 10, hidden: true });
    find("Global light").click();
    await settled(4);
    expect(layers()[0].light).toEqual({ ...NEON, fill: 10 });
  });
});

describe("an object whose files are not as they were", () => {
  it("shows its saved picture and says it is out of date until Redraw, which covers every one", async () => {
    const stale = { mark: "0123456789abcdef" };
    const { press, detail, trouble, button, layers, settled, pane, edit, drawings, deps } = await setup([
      object("chair", stale),
      object("lamp", { ...stale, locked: true }),
      object("vase"),
    ]);
    expect(detail("chair")).toContain("Out of date");
    expect(detail("vase")).not.toContain("Out of date");
    press("chair");
    expect(trouble().textContent).toContain("This picture is out of date.");
    expect(pane.element.querySelector("canvas.canvas-object-live")).toBeNull();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    button("Redraw")?.click();
    await settled(1);
    expect(drawings.picture).toHaveBeenCalledTimes(2);
    for (const each of layers()) expect(each.mark).toBe(snapshotMark(each, undefined, digest(each.name)));
    expect(trouble().textContent).toBe("");
    edit("undo");
    expect(layers()[0]).toMatchObject({ ...stale, snapshot: "poster.canvas/chair.png" });
    expect(detail("chair")).toContain("Out of date");
  });

  it("keeps the picture of one whose model is missing, moves it, and links another in its place", async () => {
    const { press, detail, trouble, enter, field, button, layers, settled, deps, ball } = await setup(
      [object("chair")],
      { missing: ["models/chair.glb"] },
    );
    expect(detail("chair")).toContain("Missing");
    press("chair");
    expect(trouble().textContent).toContain("“chair.glb” is missing. The canvas keeps its last picture");
    expect([field("Layer width (px)").disabled, field("Turn").disabled, ball().hidden]).toEqual([true, true, true]);
    enter("X", "70");
    await settled(1);
    expect(layers()[0]).toMatchObject({ x: 70, snapshot: "poster.canvas/chair.png" });
    button("Choose another file…")?.click();
    deps.pickModel.mock.calls[0][3]("models/lamp.glb");
    await settled(2);
    expect(layers()[0]).toMatchObject({ model: "models/lamp.glb", view: VIEW, x: 70 });
    expect(layers()[0].mark).toBe(snapshotMark(layers()[0], undefined, digest("lamp")));
  });

  it("makes a picture that isn't there anew", async () => {
    const { press, detail, button, settled, layers } = await setup([object("chair")], {
      missing: ["poster.canvas/chair.png"],
    });
    expect(detail("chair")).toContain("Missing picture");
    press("chair");
    button("Redraw")?.click();
    await settled(1);
    expect(layers()[0].snapshot).not.toBe("poster.canvas/chair.png");
  });

  it("names those out of date before an export, once what is being drawn has landed", async () => {
    const { pane, press, enter, drawings, confirm, deps } = await setup([
      object("chair", { mark: "0123456789abcdef" }),
      object("lamp"),
    ]);
    press("lamp");
    drawings.held = true;
    enter("Turn", "45");
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    const exported = pane.exportImage();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deps.flush).not.toHaveBeenCalled();
    drawings.pending[0].done();
    await exported;
    expect(confirm.mock.calls[0][0].message).toBe(
      'The picture of "chair" is out of date, and the export shows it as it is.',
    );
  });

  it("names just the object being exported, once its picture has landed, and says when it has none", async () => {
    const was = { mark: "0123456789abcdef" };
    const gone = object("chair", { name: "gone", snapshot: "poster.canvas/gone.png" });
    const { menuOf, contextMenu, press, enter, drawings, confirm, deps } = await setup(
      [object("chair", was), object("lamp", was), object("vase"), gone],
      { missing: ["poster.canvas/gone.png"] },
    );
    press("vase");
    drawings.held = true;
    enter("Turn", "45");
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    menuOf("lamp");
    contextMenu.pick("Export…");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deps.flush).not.toHaveBeenCalled();
    drawings.pending[0].done();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0].message).toBe(
      'The picture of "lamp" is out of date, and the export shows it as it is.',
    );
    menuOf("gone");
    expect(contextMenu.rows().find((item) => item.label === "Export…")?.tooltip).toBe("Its picture isn't in the space");
    expect(() => contextMenu.pick("Export…")).toThrow("no row");
  });
});

describe("where an object can't be drawn", () => {
  it("says to review the assistant's changes first, with every 3D setting off and its place too", async () => {
    const { press, trouble, find, field, ball, pane, deps, announce } = await setup([object("chair")], {
      reviewed: true,
    });
    press("chair");
    expect(trouble().textContent).toContain(
      "Review the assistant's changes to this canvas before changing this object.",
    );
    expect(find<HTMLButtonElement>("Light enabled").disabled).toBe(true);
    expect(field("Shine").disabled).toBe(true);
    expect(field("Turn").disabled).toBe(true);
    expect(ball().hidden).toBe(true);
    pane.addObject();
    expect(deps.pickModel).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith("Review the assistant's changes to this canvas before adding a 3D object.");
  });

  it("says a browser has no 3D", async () => {
    const { press, trouble, drawings, field } = await setup([object("chair"), object("lamp")]);
    drawings.unavailable.mockReturnValue(true);
    press("chair");
    expect(trouble().textContent).toBe("3D isn't available in this browser.");
    expect(field("Turn").disabled).toBe(true);
    expect(field("X").disabled).toBe(false);
  });
});

describe("Convert to image", () => {
  it("leaves the picture as an image layer, with all else the object had", async () => {
    const { menuOf, contextMenu, layers, settled, edit, canvas } = await setup(
      [object("chair", { rotation: 30, blend: "multiply" } as Partial<CanvasObjectLayer>, NEON)],
      { light: NEON },
    );
    const [was] = layers();
    menuOf("chair");
    contextMenu.pick("Convert to image");
    await settled(1);
    const [now] = layers() as unknown as CanvasImageLayer[];
    expect(now).toMatchObject({ id: was.id, name: "chair", src: was.snapshot, rotation: 30, blend: "multiply" });
    expect(now).not.toHaveProperty("view");
    expect(canvas()?.light).toBeUndefined();
    edit("undo");
    expect(layers()).toEqual([was]);
  });

  it("is off for a locked object and one whose picture is missing", async () => {
    const { menuOf, contextMenu } = await setup([object("chair", { locked: true }), object("lamp")], {
      missing: ["poster.canvas/lamp.png"],
    });
    for (const name of ["chair", "lamp"]) {
      menuOf(name);
      expect(() => contextMenu.pick("Convert to image")).toThrow("no row");
    }
  });
});

describe("3D on text, images and shapes", () => {
  type Pane = Awaited<ReturnType<typeof setup>>;

  // jsdom sets no text: an element is as wide as its style says, else half its
  // size a character, and one line tall.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      const size = Number.parseFloat(this.style.fontSize) || 0;
      return Number.parseFloat(this.style.width) || (this.textContent?.length ?? 0) * size * 0.5;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return Math.round(Number.parseFloat(this.style.fontSize) * Number.parseFloat(this.style.lineHeight)) || 0;
    });
  });

  const extrudeRow = ({ menuOf, contextMenu }: Pane, name: string) => {
    menuOf(name);
    const { submenu } = contextMenu.rows().find((item) => item.label === "Add Effect") ?? {};
    const row = (Array.isArray(submenu) ? submenu : []).find((item) => item.label === "3D");
    const [disabled, run] = [row?.disabled, row?.run].map((each) => each as (() => unknown) | undefined);
    return row && { tooltip: row.tooltip, disabled: disabled?.() === true, run: () => run?.() };
  };
  const section = ({ panels }: Pane) => panels.querySelector<HTMLElement>('.canvas-part-section[aria-label="3D"]');
  const openSectionMenu = (pane: Pane) => {
    const header = section(pane)?.querySelector(".canvas-part-head");
    expect.assert(header);
    header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(pane.contextMenu.labels()).toEqual(["Delete"]);
  };
  const { blue: BLUE, yellow: YELLOW } = LOGO_COLORS;
  const color = (pane: Pane, part: "Depth" | "Bevel", name: string) => {
    pane.panels.querySelector<HTMLButtonElement>(`[aria-label^="${part} color: "]`)?.click();
    document.querySelector<HTMLButtonElement>(`.color-picker-swatch[aria-label="${name}"]`)?.click();
  };
  const choose = (pane: Pane, group: string, label: string) =>
    [...pane.find(group).querySelectorAll("button")].find((each) => each.textContent === label)?.click();
  const words = ({ panels }: Pane) => panels.querySelector('textarea[aria-label="Text"]') as HTMLTextAreaElement;
  const retype = (pane: Pane, value: string) => {
    words(pane).value = value;
    words(pane).dispatchEvent(new Event("change", { bubbles: true }));
  };

  describe("adding it", () => {
    it("draws it live, then lands it with its first picture as one edit, its settings open", async () => {
      const pane = await setup([image("sky", { width: 200, height: 100 })]);
      const { press, drawings, settled, solids, live, saves, ball, edit, find } = pane;
      press("sky");
      expect(section(pane)).toBeNull();
      drawings.held = true;
      extrudeRow(pane, "sky")?.run();
      await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
      expect([live() !== null, saves()]).toEqual([true, 0]);
      drawings.pending[0].done();
      await settled(1);
      const [sky] = solids();
      const room = SOLID_ROOM * 2;
      expect(sky).toMatchObject({ src: "art/sky.png", x: 0, y: 0, width: 200, height: 100 });
      expect(sky.extrusion).toEqual({
        ...{ depth: 25, bevel: 2, edge: "round", shine: 40, view: VIEW },
        ...{ groundShadow: { amount: 45, softness: 40 }, mark: markOf(sky) },
        snapshot: expect.stringMatching(/^poster\.canvas\/.+\.png$/),
        box: { left: -SOLID_ROOM, top: -SOLID_ROOM, width: 200 + room, height: 100 + room },
      });
      expect(live()).toBeNull();
      expect(section(pane)?.classList.contains("folded")).toBe(false);
      expect(find("Depth").closest(".canvas-part-section")).toBe(section(pane));
      expect(ball().hidden).toBe(false);
      edit("undo");
      expect(solids()[0].extrusion).toBeUndefined();
      expect([section(pane), ball().hidden]).toEqual([null, true]);
    });

    it("grows an infinite canvas to hold all of the solid, and gives that back when it goes", async () => {
      const pane = await setup([image("sky", { width: 200, height: 100 })], { infinite: true });
      const before = pane.canvas();
      extrudeRow(pane, "sky")?.run();
      await pane.settled(1);
      expect(pane.canvas()).toMatchObject({ width: 200 + 2 * SOLID_ROOM, height: 100 + 2 * SOLID_ROOM });
      expect(pane.solids()[0]).toMatchObject({ x: SOLID_ROOM, y: SOLID_ROOM, width: 200, height: 100 });
      pane.edit("undo");
      expect(pane.canvas()).toEqual(before);
    });

    it("keeps a text a text, set in its font, its depth a share of its height", async () => {
      const pane = await setup([text("Harbor", { size: 100 })]);
      extrudeRow(pane, "Harbor")?.run();
      await pane.settled(1);
      const [harbor] = pane.solids();
      expect(harbor).toMatchObject({ kind: "text", text: "Harbor", font: FONT, size: 100 });
      expect(harbor.extrusion).toMatchObject({ depth: 30, bevel: 2, mark: markOf(harbor) });
      expect(pane.stage()[0].querySelector("img")).not.toBeNull();
    });

    it("is offered once, and only for what can be drawn", async () => {
      const pane = await setup(
        [solid(image("sky")), solid(text("Off"), { hidden: true }), image("gone"), text("Harbor"), shape("box")],
        { missing: ["art/gone.png"] },
      );
      expect(["sky", "Off", "gone", "Harbor"].map((name) => extrudeRow(pane, name)?.disabled)).toEqual([
        ...[true, true, true, false],
      ]);
      expect(extrudeRow(pane, "box")?.disabled).toBe(false);
      pane.drawings.unavailable.mockReturnValue(true);
      expect(extrudeRow(pane, "Harbor")).toMatchObject({
        disabled: true,
        tooltip: "3D isn't available in this browser.",
      });
    });

    it("keeps a shape editable and redraws its visible stroke once, without a source file", async () => {
      const stroke = { position: "outside" as const, width: 4, color: "#112233" };
      const pane = await setup([shape("Star", { shape: "star", points: 7, stroke })]);
      const { press, enter, settled, solids, drawings, stage, deps } = pane;
      press("Star");
      extrudeRow(pane, "Star")?.run();
      await settled(1);
      const [star] = solids();
      expect(star).toMatchObject({
        kind: "shape",
        shape: "star",
        points: 7,
        stroke,
        extrusion: { mark: markOf(star) },
      });
      expect(deps.solids.shape).toHaveBeenCalledWith(expect.objectContaining({ shape: "star", stroke }), 2);
      expect(deps.fetchImages).not.toHaveBeenCalled();
      expect(stage()[0].querySelector("img")).not.toBeNull();
      expect(stage()[0].querySelector("svg")).toBeNull();
      expect(stage()[0].style.filter).toBe("");
      press("Star");
      enter("Stroke width", "8");
      await settled(2);
      const [wider] = solids();
      expect(wider.extrusion.snapshot).not.toBe(star.extrusion.snapshot);
      expect(wider).toMatchObject({ stroke: { width: 8 }, extrusion: { mark: markOf(wider) } });
      enter("X", "27");
      await settled(3);
      expect(solids()[0]).toMatchObject({ x: 27, extrusion: wider.extrusion });
      expect(drawings.pictureSolid).toHaveBeenCalledTimes(2);
      expect(extrudeRow(pane, "Star")?.disabled).toBe(true);
    });

    it("turns a line in 3D and redraws it when an endpoint moves", async () => {
      const pane = await setup([shape("Arrow", { shape: "line", height: 1, thickness: 5 })]);
      pane.press("Arrow");
      extrudeRow(pane, "Arrow")?.run();
      await pane.settled(1);
      expect(pane.ball().hidden).toBe(false);
      pane.press("Arrow");
      pane.enter("End X", "160");
      await pane.settled(2);
      const [arrow] = pane.solids();
      expect(arrow).toMatchObject({ width: 160, height: 1, extrusion: { mark: markOf(arrow) } });
      expect(pane.drawings.pictureSolid).toHaveBeenCalledTimes(2);
    });

    it("waits for a text's font when that was never asked for, and changes nothing it can't draw", async () => {
      const pane = await setup([text("Harbor")]);
      pane.drawings.pictureSolid.mockRejectedValueOnce(new UnreadableModel("“Harbor” has too much detail for 3D."));
      extrudeRow(pane, "Harbor")?.run();
      await vi.waitFor(() => expect(pane.announce).toHaveBeenCalledWith("“Harbor” has too much detail for 3D."));
      expect(pane.deps.fetchImages.mock.calls.at(-1)?.slice(1)).toEqual([[FONT], [FONT]]);
      expect([pane.saves(), pane.live(), section(pane)]).toEqual([0, null, null]);
      expect(pane.stage()[0].textContent).toBe("Harbor");
    });
  });

  describe("its settings", () => {
    it("lands a new picture for what the picture shows, and keeps it for a place, an opacity or a name", async () => {
      const pane = await setup([solid(image("sky", { width: 200, height: 100 }))]);
      const { press, enter, settled, solids, drawings } = pane;
      press("sky");
      enter("X", "90");
      await settled(1);
      enter("Opacity", "50");
      await settled(2);
      expect(solids()[0]).toMatchObject({ x: 90, opacity: 0.5, extrusion: { snapshot: "poster.canvas/sky.png" } });
      expect(drawings.pictureSolid).not.toHaveBeenCalled();
      const shapes = [...pane.find("Bevel's shape").querySelectorAll<HTMLElement>("button")];
      expect(shapes.map((each) => [each.getAttribute("aria-label"), each.dataset.tooltip])).toEqual([
        ["Round", "Round"],
        ["Flat", "Flat"],
      ]);
      const steps = [
        () => enter("Depth", "80"),
        () => enter("Bevel", "0"),
        () => choose(pane, "Bevel's shape", "Flat"),
        () => enter("Shine", "100"),
        () => color(pane, "Depth", "Blue"),
        () => color(pane, "Bevel", "Yellow"),
        () => enter("Layer width (%)", "50"),
        () => enter("Rotation", "30"),
      ];
      for (const [index, step] of steps.entries()) {
        step();
        await settled(3 + index);
        expect(drawings.pictureSolid).toHaveBeenCalledTimes(index + 1);
        expect(solids()[0].extrusion.mark).toBe(markOf(solids()[0]));
      }
      expect(solids()[0]).toMatchObject({
        ...{ width: 100, height: 50, rotation: 30 },
        extrusion: { depth: 80, bevel: 0, edge: "flat", shine: 100, depthColor: BLUE, bevelColor: YELLOW },
      });
      color(pane, "Depth", "No color");
      await settled(3 + steps.length);
      expect(solids()[0].extrusion).not.toHaveProperty("depthColor");
      expect(solids()[0].extrusion.bevelColor).toBe(YELLOW);
      expect(pane.find("Depth color: none").querySelector(".is-empty")).not.toBeNull();
      color(pane, "Bevel", "No color");
      await settled(4 + steps.length);
      expect(solids()[0].extrusion).not.toHaveProperty("bevelColor");
    });

    it("turns under the pointer, its fields going along, and lands one edit on release", async () => {
      const was = solid(text("Harbor"));
      const pane = await setup([was]);
      const { ball, point, press, field, drawings, solids, settled, edit, live, saves } = pane;
      press("Harbor");
      ball().dispatchEvent(point("pointerdown", [100, 100]));
      window.dispatchEvent(point("pointermove", [140, 100]));
      await vi.waitFor(() => expect(live()).not.toBeNull());
      expect(drawings.drawSolid.mock.calls.at(-1)?.[2].view).toEqual({ ...VIEW, turn: -12 });
      expect([field("Turn").value, saves()]).toEqual(["-12°", 0]);
      window.dispatchEvent(point("pointerup", [140, 100]));
      await settled(1);
      expect(solids()[0].extrusion.view).toEqual({ ...VIEW, turn: -12 });
      edit("undo");
      expect(solids()[0].extrusion).toEqual(was.extrusion);
    });

    it("picks its row as the ball turns it, and the layer's as a handle turns that", async () => {
      const { pane, ball, point, press, panels } = await setup([solid(text("Harbor"))]);
      const picked = () => panels.querySelector('[aria-selected="true"]')?.className;
      const drag = (handle: Element | null) => {
        handle?.dispatchEvent(point("pointerdown", [100, 100]));
        window.dispatchEvent(point("pointermove", [140, 100]));
        window.dispatchEvent(point("pointerup", [140, 100]));
      };
      press("Harbor");
      expect(picked()).toContain("canvas-layer-row");
      drag(ball());
      expect(picked()).toContain("canvas-layer-part");
      drag(pane.element.querySelector(".canvas-handle.rotate"));
      expect(picked()).toContain("canvas-layer-row");
    });

    it("keeps shine absolute with a matte zero and resets it to 40 percent", async () => {
      const { press, field, enter, solids, settled } = await setup([solid(text("Harbor"))]);
      press("Harbor");
      const track = field("Shine").closest(".slider-row")?.querySelector<HTMLInputElement>("input[type=range]");
      expect([track?.min, track?.max]).toEqual(["0", "100"]);
      enter("Shine", "-50");
      await settled(1);
      expect(solids()[0].extrusion.shine).toBe(0);
      track?.dispatchEvent(new MouseEvent("dblclick"));
      await settled(2);
      expect(solids()[0].extrusion.shine).toBe(40);
    });

    it("are off while the layer is locked, the ball gone", async () => {
      const pane = await setup([solid(image("sky", { locked: true }))]);
      pane.press("sky");
      expect(pane.ball().hidden).toBe(true);
      for (const name of ["Depth", "Bevel", "Shine", "Turn"]) expect(pane.field(name).disabled).toBe(true);
      expect(pane.find<HTMLButtonElement>("Light enabled").disabled).toBe(true);
      openSectionMenu(pane);
      expect(() => pane.contextMenu.pick("Delete")).toThrow("no row");
    });

    it.each([true, false])(
      "switches lighting off on one layer and restores it with Global light %s",
      async (global) => {
        const own = global ? { ...NEON, hidden: true } : NEON;
        const was = solid(text("Harbor"), { light: own, shine: 67 });
        const { press, find, field, settled, solids, layers, canvas, drawings, edit } = await setup([
          was,
          object("chair"),
        ]);
        const before = layers();
        press("Harbor");
        const light = find("Light enabled").closest(".canvas-section")?.querySelector(".canvas-section-body");
        expect(light?.lastElementChild?.contains(field("Shine"))).toBe(true);
        find("Light enabled").click();
        await settled(1);
        const [unlit] = solids();
        expect(unlit.extrusion).toMatchObject({ unlit: true, light: own, shine: 67, mark: markOf(unlit) });
        expect(unlit.extrusion.snapshot).not.toBe(was.extrusion.snapshot);
        expect(drawings.pictureSolid.mock.calls[0][1]).toMatchObject({ unlit: true });
        expect(layers()[1]).toEqual(before[1]);
        expect(canvas()?.light).toBeUndefined();
        expect(find("Global light").getAttribute("aria-checked")).toBe(String(global));
        expect(field("Shine").disabled).toBe(true);
        for (const name of ["Depth", "Bevel", "Turn", "Ground shadow amount"]) expect(field(name).disabled).toBe(false);
        edit("undo");
        expect(layers()).toEqual(before);
        edit("redo");
        expect(solids()[0]).toEqual(unlit);
        press("Harbor");
        find("Light enabled").click();
        await settled(4);
        expect(solids()[0].extrusion.unlit).toBeUndefined();
        expect(solids()[0].extrusion).toMatchObject({ light: own, shine: 67, mark: was.extrusion.mark });
        expect(field("Shine").disabled).toBe(false);
      },
    );

    it("light everything 3D from one place, and one Undo takes all of it back", async () => {
      const pane = await setup([solid(text("Harbor")), solid(image("sky"), { hidden: true }), object("chair")]);
      const before = pane.layers();
      pane.press("Harbor");
      pane.enter("Key light", "150");
      await pane.settled(1);
      const light = { ...DEFAULT_LIGHT, key: 150 };
      const [harbor, sky] = pane.solids();
      expect(pane.canvas()?.light).toEqual(light);
      expect(harbor.extrusion.mark).toBe(markOf(harbor, light));
      expect(pane.layers()[2].mark).toBe(snapshotMark(pane.layers()[2], light, digest("chair")));
      // Switched off, it keeps the picture it had.
      expect(sky.extrusion).toEqual(pane.solids()[1].extrusion);
      expect(sky.extrusion.snapshot).toBe("poster.canvas/sky.png");
      pane.edit("undo");
      expect(pane.layers()).toEqual(before);
    });
  });

  describe("a text's words", () => {
    it("change in its settings, a new picture landing with them", async () => {
      const pane = await setup([solid(text("Harbor"))]);
      pane.press("Harbor");
      retype(pane, "Harbour");
      await pane.settled(1);
      const [harbor] = pane.solids();
      expect(harbor).toMatchObject({ name: "Harbour", text: "Harbour" });
      expect(harbor.extrusion.mark).toBe(markOf(harbor));
      expect(pane.html()).toContain(`url('${harbor.extrusion.snapshot}')`);
      expect(pane.html()).toContain(">Harbour</li>");
    });

    it("are typed on the stage as letters, which stay till they are solid", async () => {
      const pane = await setup([solid(text("Harbor"))]);
      const { press, stage, drawings, settled, solids } = pane;
      const letters = () => [stage()[0].textContent, stage()[0].querySelector("img, canvas") !== null];
      press("Harbor");
      expect(letters()).toEqual(["", true]);
      stage()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 30, clientY: 20 }));
      expect(stage()[0].getAttribute("contenteditable")).toBe("plaintext-only");
      expect(letters()).toEqual(["Harbor", false]);
      const opened = Promise.withResolvers<void>();
      drawings.openSolid.mockImplementationOnce(() => opened.promise);
      stage()[0].textContent = "Quay";
      stage()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(letters()).toEqual(["Quay", false]);
      opened.resolve();
      await settled(1);
      expect(letters()).toEqual(["", true]);
      expect(solids()[0]).toMatchObject({ text: "Quay", extrusion: { mark: markOf(solids()[0]) } });
    });

    it("are kept when they can't be made solid, the 3D hidden", async () => {
      const pane = await setup([solid(text("Harbor"))]);
      const { press, drawings, announce, settled, solids, stage, edit } = pane;
      press("Harbor");
      drawings.pictureSolid.mockRejectedValueOnce(new UnreadableModel("“Harbor” has too much detail for 3D."));
      retype(pane, "Many words");
      await settled(1);
      expect(announce).toHaveBeenCalledWith("“Harbor” has too much detail for 3D. Its 3D is hidden.");
      expect(solids()[0]).toMatchObject({ text: "Many words", extrusion: { hidden: true, depth: 60 } });
      expect(stage()[0].textContent).toBe("Many words");
      edit("undo");
      expect(solids()[0]).toMatchObject({ text: "Harbor" });
      expect(solids()[0].extrusion.hidden).toBeUndefined();
    });
  });

  describe("hidden and removed", () => {
    it("goes flat with its values kept, and comes back by the picture it had", async () => {
      const was = solid(text("Harbor"));
      const pane = await setup([was]);
      const { press, find, settled, solids, ball, drawings, stage, field } = pane;
      press("Harbor");
      find("Hide 3D").click();
      await settled(1);
      expect(solids()[0].extrusion).toEqual({ ...was.extrusion, hidden: true });
      expect([ball().hidden, stage()[0].textContent, field("Depth").value]).toEqual([true, "Harbor", "60 px"]);
      find("Show 3D").click();
      await settled(2);
      expect(solids()[0].extrusion).toEqual(was.extrusion);
      expect([ball().hidden, stage()[0].textContent]).toEqual([false, ""]);
      expect(drawings.pictureSolid).not.toHaveBeenCalled();
    });

    it("is drawn anew when shown again, for what changed while it was hidden", async () => {
      const pane = await setup([solid(text("Harbor"), { hidden: true })]);
      const { press, find, enter, settled, solids, drawings } = pane;
      press("Harbor");
      enter("Depth", "90");
      await settled(1);
      retype(pane, "Quay");
      await settled(2);
      expect(solids()[0].extrusion).toMatchObject({ hidden: true, depth: 90, snapshot: "poster.canvas/Harbor.png" });
      expect(drawings.pictureSolid).not.toHaveBeenCalled();
      find("Show 3D").click();
      await settled(3);
      expect(drawings.pictureSolid).toHaveBeenCalledTimes(1);
      expect(solids()[0].extrusion.mark).toBe(markOf(solids()[0]));
    });

    it("leaves the flat layer once removed", async () => {
      const pane = await setup([solid(image("sky"))]);
      pane.press("sky");
      openSectionMenu(pane);
      pane.contextMenu.pick("Delete");
      await pane.settled(1);
      expect(pane.solids()[0]).toMatchObject({ src: "art/sky.png" });
      expect(pane.solids()[0].extrusion).toBeUndefined();
      expect(section(pane)).toBeNull();
    });
  });

  describe("with files that are not as they were", () => {
    it("says a font or an image that changed puts it out of date, till Redraw", async () => {
      const pane = await setup([solid(text("Harbor")), solid(image("sky"))]);
      const { press, detail, trouble, button, versions, settled, solids, pane: open } = pane;
      expect(detail("Harbor")).not.toContain("Out of date");
      versions[FONT] = versions["art/sky.png"] = "2";
      open.spaceChanged?.();
      await vi.waitFor(() => expect(detail("Harbor")).toContain("Out of date"));
      expect(detail("sky")).toContain("Out of date");
      press("Harbor");
      const stale = "This 3D picture is out of date.";
      expect(trouble().textContent).toContain(`${stale} The text, its font or its settings have changed since.`);
      press("sky");
      expect(trouble().textContent).toContain(`${stale} The image or its settings have changed since.`);
      button("Redraw")?.click();
      await settled(1);
      for (const each of solids()) expect(each.extrusion.mark).toBe(markOf(each, DEFAULT_LIGHT, "2"));
      expect([detail("Harbor"), detail("sky"), trouble().textContent]).not.toContain("Out of date");
    });

    it("exports a layer alone by its picture, and says when that is out of date or missing", async () => {
      const [gone, flat] = ["gone", "flat"].map((name) => image(name));
      const layers = [solid(text("Harbor"), { mark: "0123456789abcdef" }), solid(image("sky"), { mark: "old" })];
      const missing = ["poster.canvas/gone.png", "art/flat.png"];
      const pane = await setup([...layers, solid(gone), solid(flat, { hidden: true })], { missing });
      const exportRow = (name: string) => {
        pane.menuOf(name);
        return pane.contextMenu.rows().find((item) => item.label === "Export…");
      };
      expect(exportRow("gone")?.tooltip).toBe("Its picture isn't in the space");
      expect(exportRow("flat")?.tooltip).toBe("Its image isn't in the space");
      expect(exportRow("Harbor")?.tooltip).toBeUndefined();
      pane.contextMenu.pick("Export…");
      await vi.waitFor(() => expect(pane.confirm).toHaveBeenCalledTimes(1));
      expect(pane.confirm.mock.calls[0][0].message).toBe(
        'The picture of "Harbor" is out of date, and the export shows it as it is.',
      );
    });

    it("draws a picture that isn't there anew, and takes no press till then", async () => {
      const size = { width: 200, height: 100 };
      const pane = await setup([solid(image("sky", size)), image("sea", size)], {
        missing: ["poster.canvas/sky.png"],
      });
      const { press, detail, trouble, button, settled, solids, stage, panels } = pane;
      const picked = () => panels.querySelector('.canvas-layer-row[aria-selected="true"]');
      expect(detail("sky")).toContain("Missing picture");
      stage()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 50, clientY: 50 }));
      expect(picked()?.textContent).toContain("sea");
      press("sky");
      expect(trouble().textContent).toContain("The 3D picture of this layer is missing. The canvas draws without it.");
      button("Redraw")?.click();
      await settled(1);
      expect(solids()[0].extrusion.snapshot).not.toBe("poster.canvas/sky.png");
      expect(trouble().textContent).toBe("");
    });

    it("says what the canvas shows of an image that is gone, in 3D and flat", async () => {
      const pane = await setup([solid(image("sky", { width: 200, height: 100 }))], { missing: ["art/sky.png"] });
      const { press, panels, find, edit, settled } = pane;
      press("sky");
      const warning = () => panels.querySelector(".inline-warning")?.textContent;
      expect(warning()).toContain("The canvas keeps its last picture in 3D.");
      find("Hide 3D").click();
      await settled(1);
      expect(warning()).toContain("The canvas draws without it.");
      edit("undo");
      expect(warning()).toContain("The canvas keeps its last picture in 3D.");
    });

    it("keeps the last picture of an image that is gone, which only moves till it is linked again", async () => {
      const pane = await setup([solid(image("sky", { width: 200, height: 100 }))], { missing: ["art/sky.png"] });
      const { press, detail, panels, field, enter, settled, solids, stage, ball, deps, button } = pane;
      expect(detail("sky")).toContain("Missing");
      expect(stage()[0].querySelector("img")).not.toBeNull();
      press("sky");
      expect(panels.querySelector(".inline-warning")?.textContent).toBe(
        "art/sky.png isn't in the space. The canvas keeps its last picture in 3D.",
      );
      expect([field("Depth").disabled, ball().hidden]).toEqual([true, true]);
      button("Relink…")?.click();
      deps.pickImage.mock.calls[0][3]("art/sea.png");
      await settled(1);
      expect(solids()[0]).toMatchObject({ src: "art/sea.png", extrusion: { mark: markOf(solids()[0]) } });
      press("sky");
      enter("Depth", "9");
      await settled(2);
    });
  });

  describe("where nothing can be drawn", () => {
    it("says to review the assistant's changes first, and lets no one type", async () => {
      const pane = await setup([solid(text("Harbor"))], { reviewed: true });
      const { press, trouble, field, ball, stage, find } = pane;
      const first = "Review the assistant's changes to this canvas before";
      press("Harbor");
      expect(trouble().textContent).toBe(`${first} changing this layer.`);
      expect(find<HTMLButtonElement>("Light enabled").disabled).toBe(true);
      expect(field("Shine").disabled).toBe(true);
      expect([field("Depth").disabled, field("Turn").disabled, ball().hidden]).toEqual([true, true, true]);
      expect(find("Bevel's shape").querySelector("button")?.disabled).toBe(true);
      stage()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 30, clientY: 20 }));
      expect(stage()[0].hasAttribute("contenteditable")).toBe(false);
      expect(extrudeRow(pane, "Harbor")?.disabled).toBe(true);
    });

    it("moves, hides and shows again without 3D in the browser, by the picture it has", async () => {
      const was = solid(text("Harbor"));
      const pane = await setup([was]);
      const { press, trouble, field, enter, find, settled, solids, drawings, stage, announce } = pane;
      drawings.unavailable.mockReturnValue(true);
      press("Harbor");
      expect(trouble().textContent).toBe("3D isn't available in this browser.");
      expect([field("Depth").disabled, field("X").disabled]).toEqual([true, false]);
      enter("X", "70");
      await settled(1);
      find("Hide 3D").click();
      await settled(2);
      find("Show 3D").click();
      await settled(3);
      expect(solids()[0]).toMatchObject({ x: 70, extrusion: was.extrusion });
      stage()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 80, clientY: 20 }));
      expect(announce).toHaveBeenLastCalledWith("3D isn't available in this browser.");
      expect(stage()[0].hasAttribute("contenteditable")).toBe(false);
    });
  });

  describe("on a canvas resized", () => {
    // Fitted to the width of a canvas of 400 × 300.
    const fitted = (over: Partial<LayerExtrusion> = {}) =>
      solid(image("sky", { width: 200, height: 200, replacementFit: "fit" }), {
        ...over,
        mark: over.mark ?? markOf({ ...image("sky", { width: 300, height: 300 }), extrusion: EXTRUSION }),
      });

    it("lands with a new picture of an image that is fitted to it, in one step", async () => {
      const pane = await setup([fitted(), solid(text("Harbor"))]);
      const { widen, canvas, settled, drawings, solids, detail, edit, deps } = pane;
      expect(detail("sky")).not.toContain("Out of date");
      widen("200");
      await settled(1);
      expect(canvas()).toMatchObject({ width: 200, height: 300 });
      expect(drawings.pictureSolid).toHaveBeenCalledTimes(1);
      expect(drawings.pictureSolid.mock.calls[0][0].flat).toEqual({ width: 200, height: 200 });
      expect(solids()[1].extrusion.snapshot).toBe("poster.canvas/Harbor.png");
      expect(detail("sky")).not.toContain("Out of date");
      expect(deps.lastSize.set).toHaveBeenCalledWith({ width: 200, height: 300 });
      edit("undo");
      expect(canvas()?.width).toBe(400);
      expect(solids()[0].extrusion.snapshot).toBe("poster.canvas/sky.png");
    });

    it("is resized all the same when that can't be drawn, and says the picture is out of date", async () => {
      const { widen, canvas, settled, drawings, announce, detail } = await setup([fitted()]);
      drawings.pictureSolid.mockRejectedValueOnce(new Error("out of memory"));
      widen("200");
      await settled(1);
      expect(canvas()?.width).toBe(200);
      expect(announce).toHaveBeenCalledWith("“sky” couldn't be drawn. Its picture in 3D is out of date.");
      expect(detail("sky")).toContain("Out of date");
    });
  });

  it("is merged only once its picture is right", async () => {
    const pane = await setup([solid(text("Harbor"), { mark: "0123456789abcdef" }), image("sea")]);
    const { press, menuOf, contextMenu, button, settled } = pane;
    const merge = () => {
      press("Harbor");
      press("sea", { shiftKey: true });
      menuOf("sea");
      return contextMenu.rows().find((item) => item.label === "Merge layers")?.tooltip;
    };
    expect(merge()).toBe("Update the picture of “Harbor” before merging.");
    press("Harbor");
    button("Redraw")?.click();
    await settled(1);
    expect(merge()).toBeUndefined();
  });

  it("takes no eraser, which would reach only the image it is drawn from", async () => {
    const own = solid(image("sky", { src: "poster.canvas/own.png", width: 200, height: 200 }));
    const { pane, press, announce, saves } = await setup([own]);
    press("sky");
    pane.pickTool("eraser");
    pane.element
      .querySelector(".canvas-stage")
      ?.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: 50, clientY: 50 }),
      );
    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(announce).toHaveBeenLastCalledWith("Hide the 3D of “sky” to erase on it.");
    expect(saves()).toBe(0);
  });

  it("is duplicated with its picture, each copy keeping its own from there", async () => {
    const was = solid(image("sky", { width: 200, height: 100 }));
    const { menuOf, contextMenu, settled, solids, enter, press } = await setup([was]);
    menuOf("sky");
    contextMenu.pick("Duplicate");
    await settled(1);
    const [copy, sky] = solids();
    expect(copy.extrusion).toEqual(sky.extrusion);
    press(copy.name);
    enter("Depth", "90");
    await settled(2);
    expect(solids().map(({ extrusion: { depth } }) => depth)).toEqual([90, 60]);
    expect(solids()[1].extrusion).toEqual(was.extrusion);
  });
});
