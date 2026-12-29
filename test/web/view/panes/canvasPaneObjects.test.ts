// @vitest-environment jsdom
// 3D objects on an open canvas: added, turned, lit, redrawn and converted. How
// a change waits for its pictures is canvasObjectEdits.test.ts's, and what
// draws them objectStage.spec.ts's.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasFileResponse, CanvasLayerModel } from "../../../../src/protocol/api.ts";
import {
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasObjectLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../../../src/protocol/canvasFile.ts";
import { DEFAULT_LIGHT, type ObjectLight, snapshotMark } from "../../../../src/protocol/canvasObject.ts";
import { BRUSH_DEFAULTS, ERASER_DEFAULTS } from "../../../../web/lib/brushSettings.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import { PEN_DEFAULTS } from "../../../../web/lib/penSettings.ts";
import { SELECTION_BRUSH_DEFAULTS } from "../../../../web/lib/selectionBrushSettings.ts";
import { createPaintedImages } from "../../../../web/services/paintedImages.ts";
import { createLinksList } from "../../../../web/view/linksList.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";
import { fakeWand } from "../../../support/fakeWand.ts";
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

async function setup(
  layers: CanvasLayer[],
  { missing = [], light, reviewed = false }: { missing?: string[]; light?: ObjectLight; reviewed?: boolean } = {},
) {
  const models: Record<string, CanvasLayerModel> = {};
  for (const name of ["chair", "lamp", "vase"]) {
    models[`models/${name}.glb`] = { path: `models/${name}.glb`, version: "1", bytes: 9, digest: digest(name) };
  }
  for (const src of missing) delete models[src];
  const look = (srcs: readonly string[]) => ({
    images: Object.fromEntries(
      srcs.flatMap((src) => {
        if (missing.includes(src) || !src.endsWith(".png")) return [];
        const owned = src.startsWith("poster.canvas/") && { owned: true as const };
        return [[src, { path: src, version: "1", size: { width: 200, height: 200 }, ...owned }]];
      }),
    ),
    fonts: {},
    luts: {},
    models: Object.fromEntries(srcs.flatMap((src) => (models[src] ? [[src, models[src]]] : []))),
  });
  const content = newCanvasHtml({ ...SIZE, layers, light }, PATH);
  let html = content;
  const file: CanvasFileResponse = {
    ...{ kind: "canvas", path: PATH, revision: "r1", content },
    ...look([...content.matchAll(/data-(?:src|mask|snapshot)="([^"]+)"/g)].map(([, src]) => src)),
  };
  const contextMenu = fakeContextMenu();
  const painted = createPaintedImages({ encode: vi.fn(async () => new Blob()), send: vi.fn(async () => undefined) });
  const drawings = fakeObjectDrawings();
  const confirm = vi.fn(async (_options: { message: string }) => false);
  const deps = {
    loadFile: vi.fn(async () => file),
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(),
    mergeLayers: vi.fn<CanvasPaneDeps["mergeLayers"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async () => {}),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => look(srcs)),
    noteRevision: vi.fn(),
    settledRevision: vi.fn((): string | undefined => "r1"),
    scheduleSave: vi.fn<CanvasPaneDeps["scheduleSave"]>((_path, next) => {
      html = next;
    }),
    pendingContent: vi.fn((): string | undefined => undefined),
    flush: vi.fn(async () => true),
    flushAll: vi.fn(async () => true),
    dialog: () => ({ confirm }) as never,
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
    expectEdit: vi.fn(),
    pickFont: vi.fn(),
    fill: fakeCanvasFill().deps,
    fetchFonts: vi.fn(async () => ({ families: [] })),
    fetchTextOutlines: vi.fn<CanvasPaneDeps["fetchTextOutlines"]>(async () => null),
    fetchPicture: vi.fn(async () => new Blob()),
    readLut: vi.fn(async () => ({ problem: "none" })),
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
      penPressure: memorySetting(false),
    },
    shortcutFor: () => undefined,
  } satisfies CanvasPaneDeps;
  const announce = vi.fn();
  const fileWork = fakeFileWork();
  const pane = createCanvasPane(
    {
      ...{ element: document.createElement("div"), reportReadout: vi.fn(), announce },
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
  const press = (name: string) => {
    row(name).dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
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
    ...{ pane, deps, drawings, painted, announce, fileWork, contextMenu, confirm, models, panels },
    ...{ find, field, row, press, enter, point, edit, button, canvas, saves },
    layers: () => (canvas()?.layers ?? []) as CanvasObjectLayer[],
    ball: () => pane.element.querySelector(".canvas-object-ball") as HTMLElement,
    trouble: () => panels.querySelector(".canvas-object-trouble") as HTMLElement,
    detail: (name: string) => row(name).textContent,
    settled: (count: number) => vi.waitFor(() => expect(saves()).toBe(count)),
    menuOf: (name: string) =>
      row(name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    html: () => html,
  };
}

const image = (name: string): CanvasImageLayer => ({
  ...{ name, src: `art/${name}.png`, x: 0, y: 0, width: 50, height: 50, opacity: 1 },
});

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

  it("keeps its settings and its ball off while it is locked, and its place too", async () => {
    const { press, field, ball, find } = await setup([object("chair", { locked: true })]);
    press("chair");
    expect(ball().hidden).toBe(true);
    for (const name of ["X", "Layer width (px)", "Turn", "Lens"]) expect(field(name)?.disabled ?? true).toBe(true);
    expect((find("Global light") as HTMLButtonElement).disabled).toBe(true);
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
    const { press, trouble, field, ball, pane, deps, announce } = await setup([object("chair")], { reviewed: true });
    press("chair");
    expect(trouble().textContent).toContain(
      "Review the assistant's changes to this canvas before changing this object.",
    );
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
