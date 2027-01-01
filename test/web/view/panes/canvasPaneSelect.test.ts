// @vitest-environment jsdom
// Areas selected on an open canvas: what Undo takes back, what the Magic wand
// reads and takes, and its settings in the Controls tab.
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasFileResponse } from "../../../../src/protocol/api.ts";
import { coveredRows } from "../../../../src/protocol/canvasArea.ts";
import {
  type CanvasImageLayer,
  type CanvasLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../../../src/protocol/canvasFile.ts";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS } from "../../../../web/lib/brushSettings.ts";
import type { contentFill } from "../../../../web/lib/contentFill.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import { type PaintedImage, paintedImage } from "../../../../web/lib/paint.ts";
import { PEN_DEFAULTS } from "../../../../web/lib/penSettings.ts";
import { SELECTION_BRUSH_DEFAULTS } from "../../../../web/lib/selectionBrushSettings.ts";
import { createPaintedImages } from "../../../../web/services/paintedImages.ts";
import { createLinksList } from "../../../../web/view/linksList.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";
import { fakeWand } from "../../../support/fakeWand.ts";
import { fakeLayerSolids } from "../../../support/layerSolids.ts";
import { fakeObjectDrawings } from "../../../support/objectDrawings.ts";
import { fakeCanvasFill } from "../../support/canvasFill.ts";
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
const image = (name: string, over: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  ...{ name, src: `art/${name}.png`, x: 0, y: 0, width: 400, height: 300, opacity: 1 },
  ...over,
});
const page = (layers: CanvasLayer[], infinite = false) =>
  newCanvasHtml({ width: 400, height: 300, layers, ...(infinite && { infinite: true as const }) }, PATH);
const SHIFT = { shiftKey: true };

async function setup(content = page([image("grade"), image("sky")])) {
  const look = (srcs: readonly string[]) => ({
    images: Object.fromEntries(
      srcs.map((src) => [src, { path: src, version: "1", size: { width: 400, height: 300 } }] as const),
    ),
    fonts: {},
    luts: {},
    models: {},
  });
  const file: CanvasFileResponse = {
    ...{ kind: "canvas", path: PATH, revision: "r1", content },
    ...look([...content.matchAll(/data-src="([^"]+)"/g)].map(([, src]) => src)),
  };
  const wand = fakeWand();
  const { deps: fill, request, answer } = fakeCanvasFill();
  const repair = vi.fn<typeof contentFill>();
  let saved = content;
  let revision = 1;
  const deps = {
    loadFile: vi.fn(async () => file),
    embedFile: vi.fn<CanvasPaneDeps["embedFile"]>(),
    fetchDigests: vi.fn<CanvasPaneDeps["fetchDigests"]>(async () => ({})),
    importImage: vi.fn(),
    mergeLayers: vi.fn(),
    writeImport: vi.fn(),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => look(srcs)),
    reportProblems: vi.fn(),
    noteRevision: vi.fn(),
    settledRevision: vi.fn((): string | undefined => `r${revision}`),
    scheduleSave: vi.fn<CanvasPaneDeps["scheduleSave"]>((_path, html) => {
      saved = html;
      revision++;
    }),
    pendingContent: vi.fn((): string | undefined => undefined),
    flush: vi.fn(async () => true),
    flushAll: vi.fn(async () => true),
    dialog: () => ({}) as never,
    reviews: { owner: () => undefined, thread: () => undefined, subscribe: () => () => {} } as never,
    contextMenu: fakeContextMenu(),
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
    fill: { ...fill, contentFill: repair },
    fetchFonts: vi.fn(async () => ({ families: [] })),
    fetchTextOutlines: vi.fn<CanvasPaneDeps["fetchTextOutlines"]>(async () => null),
    fetchPicture: vi.fn(async (_path: string, _revision?: string) => new Blob()),
    putTile: vi.fn<CanvasPaneDeps["putTile"]>(),
    readLut: vi.fn(async () => ({ problem: "none" })),
    copyLut: vi.fn<CanvasPaneDeps["copyLut"]>(),
    upload: vi.fn(async () => undefined),
    download: vi.fn(),
    lastSize: { get: () => ({ width: 400, height: 300 }), set: vi.fn() },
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
    painted: createPaintedImages({ encode: vi.fn(async () => new Blob()), send: vi.fn(async () => undefined) }),
    wand,
    lastLine: memorySetting(""),
    lastPath: memorySetting(""),
    brushes: {
      brush: memorySetting({ ...BRUSH_DEFAULTS }),
      eraser: memorySetting({ ...ERASER_DEFAULTS }),
      cloneStamp: memorySetting(CLONE_STAMP_DEFAULTS),
      penPressure: memorySetting(false),
    },
    showStats: memorySetting(false),
    drags: createEntryDrag(),
    shortcutFor: () => undefined,
  } satisfies CanvasPaneDeps;
  const group = {
    element: document.createElement("div"),
    reportReadout: vi.fn(),
    announce: vi.fn(),
    rendered: vi.fn(),
    showControls: vi.fn(),
    fileWork: fakeFileWork(),
  };
  const pane = createCanvasPane(group, deps);
  onTestFinished(() => pane.dispose());
  document.body.replaceChildren(pane.element, pane.controls as HTMLElement);
  await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true });

  const find = <T extends Element>(selector: string) => document.querySelector<T>(selector);
  const stage = find<HTMLElement>(".canvas-stage") as HTMLElement;
  // The canvas lies at the window's corner at 100%, so its pixels are the
  // pointer's.
  const at = (type: string, x: number, y: number, more: PointerEventInit = {}) =>
    new PointerEvent(type, { button: 0, bubbles: true, clientX: x, clientY: y, ...more });
  const press = (x: number, y: number, more?: PointerEventInit) => {
    stage.dispatchEvent(at("pointerdown", x, y, more));
    stage.focus();
  };
  const move = (x: number, y: number, more?: PointerEventInit) => window.dispatchEvent(at("pointermove", x, y, more));
  const lift = (x: number, y: number, more?: PointerEventInit) => window.dispatchEvent(at("pointerup", x, y, more));
  const marquee = (from: [number, number], to: [number, number], more?: PointerEventInit) => {
    pane.pickTool("marquee");
    press(...from, more);
    move(...to, more);
    lift(...to, more);
  };
  const said = () => group.reportReadout.mock.calls.at(-1)?.[0] as string;
  // What the status bar says is selected.
  const size = () => {
    pane.pickTool("move");
    return pane.hasArea() ? said().split(" · ")[0] : undefined;
  };
  // A click of the wand, until it has its answer.
  const click = async (x: number, y: number, more?: PointerEventInit) => {
    pane.pickTool("wand");
    const { length } = wand.taken;
    press(x, y, more);
    lift(x, y, more);
    await vi.waitFor(() => expect(wand.taken).toHaveLength(length + 1));
    await Promise.resolve();
  };
  const box = () => {
    const path = find(".canvas-area-ants")?.getAttribute("d") ?? "";
    const numbers = [...path.matchAll(/([\d.-]+) ([\d.-]+)/g)].map(([, x, y]) => [Number(x) - 0.5, Number(y) - 0.5]);
    const [xs, ys] = [numbers.map(([x]) => x), numbers.map(([, y]) => y)];
    return numbers.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : undefined;
  };
  const opacity = (value: number) => {
    const field = find<HTMLInputElement>(".canvas-strip-opacity input") as HTMLInputElement;
    field.value = String(value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    stage.focus();
  };
  // A press on a layer's row in the list, by its name.
  const select = (name: string) => {
    const rows = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    const row = rows.find((each) => each.querySelector(".canvas-layer-name")?.textContent === name);
    if (!row) throw new Error(`no row ${name}`);
    row.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
  };
  const askForFill = async () => {
    find<HTMLElement>(".canvas-fill-button")?.click();
    const prompt = find<HTMLTextAreaElement>(".canvas-fill-prompt") as HTMLTextAreaElement;
    prompt.value = "A caravan";
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
    find<HTMLElement>(".canvas-fill-ask")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    find<HTMLElement>(".canvas-fill-ask")?.click();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    return request.mock.calls[0][0].area;
  };
  return {
    askForFill,
    repair,
    ...{ pane, deps, group, wand, request, answer, find, stage, press, move, lift, marquee, said, size, click, box },
    ...{ opacity, select, layers: () => parseCanvasFile(saved)?.layers ?? [] },
  };
}

afterEach(() => vi.useRealTimers());

describe("Content-Aware Fill", () => {
  const patch = () => paintedImage(new Uint32Array(12).fill(0xffffffff), 4, 3);

  it("cycles fill methods on the same selection and saves just the accepted patch", async () => {
    const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    onTestFinished(() => contexts.mockRestore());
    const { select, marquee, find, stage, pane, repair, wand, deps, layers, request } = await setup();
    select("sky");
    marquee([0, 0], [4, 3]);
    const button = (selector: string) => find<HTMLButtonElement>(selector) as HTMLButtonElement;
    const apply = button(".canvas-repair .primary");
    const preview = button(".canvas-repair-preview");
    repair.mockResolvedValue(patch());
    button(".canvas-area-repair").click();
    await vi.waitFor(() => expect(apply.disabled).toBe(false));
    expect(wand.layers).toEqual([[PATH, "r1", [1]]]);
    const [first] = repair.mock.calls[0];
    expect(first).toMatchObject({
      area: { kind: "rectangle", x: 0, y: 0, width: 4, height: 3 },
      width: 400,
      height: 300,
      method: "full",
    });
    const shown = () => [...stage.querySelectorAll<HTMLElement>(".canvas-box > li")].map((each) => each.dataset.name);
    expect(shown()).toEqual(["grade", "Content-Aware Fill", "sky"]);
    preview.click();
    expect(shown()).toEqual(["grade", "sky"]);
    expect(stage.classList.contains("previewing-repair")).toBe(true);
    preview.click();
    for (const [index, method] of ["texture", "classic", "full"].entries()) {
      button(".canvas-repair-retry").click();
      await vi.waitFor(() => expect(apply.disabled).toBe(false));
      expect(repair.mock.calls[index + 1][0]).toMatchObject({ area: first.area, method, seed: first.seed + index + 1 });
      expect(wand.layers[index + 1]).toEqual([PATH, "r1", [1]]);
    }
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    apply.click();
    expect(request).not.toHaveBeenCalled();
    expect(deps.scheduleSave).toHaveBeenCalledOnce();
    expect(layers()[1]).toMatchObject({ name: "Content-Aware Fill", width: 4, height: 3 });
    expect(layers()[2]).toMatchObject({ name: "sky", src: "art/sky.png" });
    expect(pane.hasArea()).toBe(false);
    expect(document.activeElement).toBe(stage);
    pane.keyEdit("undo");
    expect(pane.hasArea()).toBe(true);
    expect(layers()).toHaveLength(2);
  });

  it("is offered beside Add mask while an effect of the layer is in use, and goes on as another is", async () => {
    const shadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };
    const blur = { radius: 4, edges: "soft" } as const;
    const { pane, repair, select, marquee, find } = await setup(page([image("sky", { shadow, blur })]));
    const held = Promise.withResolvers<PaintedImage>();
    repair.mockReturnValue(held.promise);
    const use = (label: string) => {
      find(`input[aria-label="${label}"]`)?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      window.dispatchEvent(new PointerEvent("pointerup"));
    };
    const picked = () =>
      pane.layers.element.querySelector('.canvas-layer-part[aria-selected="true"] .canvas-layer-part-name')
        ?.textContent;
    select("sky");
    use("Shadow distance");
    marquee([40, 50], [60, 80]);
    expect(picked()).toBe("Shadow");
    expect(find<HTMLElement>(".canvas-area-mask")?.hidden).toBe(false);
    find<HTMLElement>(".canvas-area-repair")?.click();
    await vi.waitFor(() => expect(repair).toHaveBeenCalledOnce());
    use("Blur radius");
    expect(picked()).toBe("Blur");
    expect(repair.mock.calls[0][1].aborted).toBe(false);
  });

  it("aborts a pending fill when another source is selected and ignores a late result", async () => {
    const { repair, select, marquee, find, deps, pane } = await setup();
    const held = Promise.withResolvers<PaintedImage>();
    repair.mockReturnValue(held.promise);
    marquee([40, 50], [60, 80]);
    find<HTMLButtonElement>(".canvas-area-repair")?.click();
    await vi.waitFor(() => expect(repair).toHaveBeenCalledOnce());
    const [, signal, progress] = repair.mock.calls[0];
    progress(0.5);
    expect(find(".canvas-repair")?.textContent).toContain("50%");
    select("sky");
    expect(signal.aborted).toBe(true);
    held.resolve(patch());
    await held.promise;
    expect(find<HTMLElement>(".canvas-repair")?.hidden).toBe(true);
    expect(find(".canvas-painting")).toBeNull();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    expect(pane.hasArea()).toBe(true);
  });

  it("keeps the selection after a failed retry and restarts the cycle after Escape", async () => {
    const { repair, marquee, find, deps, pane } = await setup();
    repair.mockRejectedValue(new Error("Leave more pixels to sample."));
    marquee([20, 20], [110, 150]);
    find<HTMLButtonElement>(".canvas-area-repair")?.click();
    await vi.waitFor(() => expect(find(".canvas-repair [role=alert]")?.textContent).toContain("Leave more pixels"));
    find<HTMLButtonElement>(".canvas-repair-retry")?.click();
    await vi.waitFor(() => expect(repair).toHaveBeenCalledTimes(2));
    expect(repair.mock.calls[1][0].method).toBe("texture");
    expect(find<HTMLButtonElement>(".canvas-repair .primary")?.disabled).toBe(true);
    pane.dismissTransient?.();
    expect(find(".canvas-repair [role=alert]")).toBeNull();
    expect(pane.hasArea()).toBe(true);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    find<HTMLButtonElement>(".canvas-area-repair")?.click();
    await vi.waitFor(() => expect(repair).toHaveBeenCalledTimes(3));
    expect(repair.mock.calls[2][0].method).toBe("full");
  });
});

describe("Undo over selections", () => {
  it("takes back each area in turn with the layers' own changes, and Redo brings them back", async () => {
    const { pane, marquee, size, opacity, layers, deps } = await setup();
    marquee([10, 10], [60, 50]);
    opacity(40);
    expect(layers()[0]).toMatchObject({ opacity: 0.4 });
    marquee([60, 10], [100, 50], SHIFT);
    expect(size()).toBe("Selection 90 × 40");
    const saves = deps.scheduleSave.mock.calls.length;

    pane.keyEdit("undo");
    expect(size()).toBe("Selection 50 × 40");
    // An area is no part of the file.
    expect(deps.scheduleSave).toHaveBeenCalledTimes(saves);
    pane.keyEdit("undo");
    expect(size()).toBe("Selection 50 × 40");
    expect(layers()[0]).toMatchObject({ opacity: 1 });
    pane.keyEdit("undo");
    expect(size()).toBeUndefined();
    expect(pane.canKeyEdit("undo")).toBe(false);

    for (let step = 0; step < 3; step++) pane.keyEdit("redo");
    expect(size()).toBe("Selection 90 × 40");
    expect(layers()[0]).toMatchObject({ opacity: 0.4 });
  });

  it("brings back an area cleared by a click, by Deselect or by Escape", async () => {
    const { pane, marquee, press, lift, size } = await setup();
    marquee([10, 10], [60, 50]);
    const clears = [
      () => {
        pane.pickTool("marquee");
        press(200, 200);
        lift(200, 200);
      },
      () => pane.clearArea(),
      () => pane.dismissTransient?.(),
    ];
    for (const clear of clears) {
      clear();
      expect(pane.hasArea()).toBe(false);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z" }));
      pane.keyEdit("undo");
      expect(size()).toBe("Selection 50 × 40");
    }
  });

  it("drops what is being drawn first, the area before it kept", async () => {
    const { pane, marquee, press, move, lift, size } = await setup();
    marquee([10, 10], [60, 50]);
    pane.pickTool("lasso", "polygon");
    press(100, 100);
    move(150, 100);
    lift(150, 100);
    expect(pane.canKeyEdit("undo")).toBe(true);
    pane.keyEdit("undo");
    expect(size()).toBe("Selection 50 × 40");
    pane.keyEdit("undo");
    expect(size()).toBeUndefined();
  });

  it("brings a fill's area back, and counts one given back by a failed fill once", async () => {
    const { pane, marquee, stage, size, askForFill, answer } = await setup();
    marquee([80, 60], [170, 130]);
    await askForFill();
    expect(pane.hasArea()).toBe(false);
    stage.focus();
    answer().reject(new Error("No."));
    await vi.waitFor(() => expect(pane.hasArea()).toBe(true));
    expect(size()).toBe("Selection 90 × 70");
    pane.keyEdit("undo");
    expect(pane.hasArea()).toBe(false);
  });

  it("hands Fill the brushed selection with its hole, independent of the overlay opacity", async () => {
    const { pane, deps, find, press, lift, askForFill } = await setup();
    pane.pickTool("selectionBrush");
    press(60, 80);
    lift(140, 80);
    deps.selectionBrush.set({ ...deps.selectionBrush.get(), mode: "subtract", size: 10 });
    press(100, 80);
    lift(100, 80);
    deps.selectionBrush.set({ ...deps.selectionBrush.get(), opacity: 5 });
    expect(find<SVGElement>(".canvas-area-overlay")?.style.opacity).toBe("0.05");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    const shape = await askForFill();
    const box = { x: 0, y: 80, width: 200, height: 1 };
    const shares: number[] = [];
    coveredRows(shape, box, box, (_, row) => {
      for (const x of [10, 60, 100, 140, 180]) shares.push(row[x]);
    });
    expect(shares).toEqual([0, 1, 0, 1, 0]);
  });

  it("keeps an area over the layers as an infinite canvas moves them all", async () => {
    const { pane, marquee, press, move, lift, box, layers, stage } = await setup(
      page([image("dot", { width: 40, height: 40 }), image("sky", { x: 100, y: 100, width: 200, height: 100 })], true),
    );
    expect(layers()[0]).toMatchObject({ x: 0, y: 0 });
    marquee([110, 120], [160, 150]);
    expect(box()).toEqual([110, 120, 160, 150]);
    pane.pickTool("move");
    stage
      .querySelector("li")
      ?.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true, clientX: 10, clientY: 10 }));
    move(-20, -10);
    lift(-20, -10);
    // Every layer moved by 30 and 20, the dot back to the corner.
    expect(layers()).toMatchObject([
      { x: 0, y: 0 },
      { x: 130, y: 120 },
    ]);
    expect(box()).toEqual([140, 140, 190, 170]);
    pane.pickTool("marquee");
    press(300, 40, SHIFT);
    pane.keyEdit("undo");
    expect(pane.hasArea()).toBe(true);
    pane.keyEdit("undo");
    expect(layers()[1]).toMatchObject({ x: 100, y: 100 });
    expect(box()).toEqual([110, 120, 160, 150]);
  });
});

describe("the Magic wand", () => {
  it("reads the selected layer as saved, once for each version, and selects what it finds", async () => {
    const { click, wand, size, box, opacity } = await setup();
    await click(100, 80);
    expect(box()).toEqual([80, 60, 120, 100]);
    await click(200, 80);
    expect(size()).toBe("Selection 40 × 40");
    expect(wand.reads).toEqual([`${PATH}\nr1\n0`]);
    expect(wand.layers).toEqual([[PATH, "r1", [0]]]);

    opacity(50);
    await click(200, 80);
    expect(wand.layers.at(-1)).toEqual([PATH, "r2", [0]]);
  });

  it("reads another layer once it is selected, the selection kept for Shift to add to", async () => {
    const group: CanvasLayer = {
      ...{ kind: "group", name: "People", opacity: 1, isolation: "pass-through" },
      layers: [image("face"), image("hair")],
    };
    const { click, select, wand, box, said, pane } = await setup(page([image("grade"), group]));
    await click(100, 80);
    select("hair");
    expect(said()).toMatch(/^Selection 40 × 40/);
    // Ahead of the press.
    await vi.waitFor(() => expect(wand.layers.at(-1)).toEqual([PATH, "r1", [1, 1]]));
    await click(130, 80, SHIFT);
    expect(box()).toEqual([80, 60, 150, 100]);
    expect(wand.layers).toHaveLength(2);
    select("People");
    await click(100, 80);
    expect(wand.layers.at(-1)).toEqual([PATH, "r1", [1]]);
    pane.clearArea();
    expect(said()).toBe("Click to select on “People” · drag sideways for tolerance");
  });

  it("reads the layer selected at each press, however long the one before takes", async () => {
    const { pane, press, lift, wand, select } = await setup();
    const release = wand.hold();
    pane.pickTool("wand");
    press(100, 80);
    lift(100, 80);
    press(130, 80, SHIFT);
    lift(130, 80, SHIFT);
    select("sky");
    release();
    await vi.waitFor(() => expect(wand.taken).toHaveLength(2));
    expect(wand.presses.map(({ at }) => at.layer.at)).toEqual([[0], [0]]);
  });

  it("reads the layer pressed, wherever a change has put it by the time it is saved", async () => {
    const { pane, press, lift, wand, deps, stage, select, layers } = await setup(
      page([image("grade", { id: "a1" }), image("sky", { id: "b2" })]),
    );
    select("sky");
    pane.pickTool("wand");
    let written = () => {};
    deps.flush.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          written = () => resolve(true);
        }),
    );
    press(100, 80);
    lift(100, 80);
    await vi.waitFor(() => expect(deps.flush).toHaveBeenCalled());
    select("grade");
    stage.focus();
    pane.pickTool("move");
    pane.keyEdit("delete");
    expect(layers()).toMatchObject([{ name: "sky" }]);
    written();
    await vi.waitFor(() => expect(wand.layers).toEqual([[PATH, "r2", [0]]]));
  });

  it("selects nothing where the selected layer shows nothing of its own, and says so", async () => {
    const grade: CanvasLayer = { kind: "adjustment", name: "Light", filter: "invert", amount: 100, opacity: 1 };
    const holding = (name: string, layers: CanvasLayer[], hidden?: true): CanvasLayer => ({
      ...{ kind: "group", name, opacity: 1, isolation: "pass-through", layers },
      ...(hidden && { hidden }),
    });
    const { pane, press, lift, marquee, select, wand, group, said, size } = await setup(
      page([
        grade,
        image("off", { hidden: true }),
        holding("Grades", [{ ...grade, name: "Dark" }, image("spare", { hidden: true })]),
        holding("Closed", [image("inside")], true),
      ]),
    );
    marquee([10, 10], [60, 50]);
    pane.pickTool("wand");
    for (const name of ["Light", "off", "Grades", "Closed", "inside"]) {
      select(name);
      group.announce.mockClear();
      press(100, 80);
      lift(100, 80);
      await vi.waitFor(() => expect(group.announce, name).toHaveBeenCalledWith("Select a layer that shows something."));
    }
    expect(size()).toBe("Selection 50 × 40");
    pane.clearArea();
    pane.pickTool("wand");
    expect(said()).toBe("Select a layer that shows something");
    expect([wand.reads, wand.presses]).toEqual([[], []]);
  });

  it("joins what the other tools selected, and they join it", async () => {
    const { click, marquee, wand, box, pane } = await setup();
    marquee([80, 60], [100, 100]);
    await click(120, 80, SHIFT);
    expect(wand.presses.at(-1)).toMatchObject({ at: { x: 120, y: 80 }, takes: false, parts: [{}] });
    expect(box()).toEqual([80, 60, 140, 100]);
    marquee([80, 60], [110, 100], { altKey: true });
    expect(box()).toEqual([110, 60, 140, 100]);
    pane.keyEdit("undo");
    pane.keyEdit("undo");
    expect(box()).toEqual([80, 60, 100, 100]);
  });

  it("follows a drag sideways with the tolerance, said beside the pointer", async () => {
    const { pane, press, move, lift, wand, box, find, size } = await setup();
    pane.pickTool("wand");
    const tip = find<HTMLElement>(".canvas-wand-tip") as HTMLElement;
    press(100, 80);
    move(102, 80);
    expect(tip.hidden).toBe(true);
    move(120, 90);
    expect([tip.hidden, tip.textContent]).toEqual([false, "Tolerance 50"]);
    await vi.waitFor(() => expect(box()).toEqual([75, 55, 125, 105]));
    expect(wand.settings.get().tolerance).toBe(50);
    lift(120, 90);
    expect(tip.hidden).toBe(true);
    await vi.waitFor(() => expect(wand.taken).toEqual([{ tolerance: 50, connected: true }]));
    expect(size()).toBe("Selection 50 × 50");
    pane.keyEdit("undo");
    expect(size()).toBeUndefined();
  });

  it("drops a press on Escape or Undo, the selection and the tolerance as they were", async () => {
    const { pane, marquee, press, move, lift, wand, box, size } = await setup();
    marquee([10, 10], [60, 50]);
    for (const drop of [() => pane.dismissTransient?.(), () => pane.keyEdit("undo")]) {
      pane.pickTool("wand");
      press(100, 80);
      move(140, 80);
      await vi.waitFor(() => expect(box()).toEqual([70, 50, 130, 110]));
      drop();
      lift(140, 80);
      await vi.waitFor(() => expect(wand.settings.get().tolerance).toBe(40));
      expect(size()).toBe("Selection 50 × 40");
    }
    expect(wand.taken).toEqual([]);
  });

  it("lets each press join what the one before it left, however fast they come", async () => {
    const { pane, press, lift, wand, box } = await setup();
    const release = wand.hold();
    pane.pickTool("wand");
    press(100, 80);
    lift(100, 80);
    press(130, 80, SHIFT);
    lift(130, 80, SHIFT);
    expect(pane.hasArea()).toBe(false);
    release();
    await vi.waitFor(() => expect(wand.taken).toHaveLength(2));
    await vi.waitFor(() => expect(box()).toEqual([80, 60, 150, 100]));
    pane.keyEdit("undo");
    expect(box()).toEqual([80, 60, 120, 100]);
  });

  it("takes what was pressed, where an infinite canvas has moved its layers since", async () => {
    const corner = image("corner", { width: 100, height: 100 });
    const { pane, wand, stage, press, lift, box, layers } = await setup(
      page([corner, image("sky", { x: 100, y: 50, width: 200, height: 100 })], true),
    );
    pane.pickTool("wand");
    const release = wand.hold();
    press(200, 120);
    lift(200, 120);
    await vi.waitFor(() => expect(wand.reads).toHaveLength(1));
    stage.focus();
    // The canvas now starts at the sky, 100 right and 50 down of before.
    pane.keyEdit("delete");
    expect(layers()).toMatchObject([{ name: "sky", x: 0, y: 0 }]);
    release();
    await vi.waitFor(() => expect(wand.taken).toHaveLength(1));
    await vi.waitFor(() => expect(box()).toEqual([80, 50, 120, 90]));
  });

  it("takes the last press again as its settings change, with no Undo step", async () => {
    const { click, wand, box, find, pane, size, marquee } = await setup();
    marquee([10, 10], [60, 50]);
    await click(200, 80, SHIFT);
    const slider = find<HTMLInputElement>(".canvas-wand input[type=range]") as HTMLInputElement;
    slider.value = "60";
    slider.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(box()).toEqual([10, 10, 230, 110]));
    slider.dispatchEvent(new Event("change"));
    find<HTMLElement>('.canvas-wand [role="switch"]')?.click();
    await vi.waitFor(() => expect(wand.taken.at(-1)).toEqual({ tolerance: 60, connected: false }));
    expect(wand.presses.at(-1)).toMatchObject({ at: { x: 200, y: 80 }, parts: [{}] });
    await Promise.resolve();
    expect(size()).toBe("Selection 220 × 100");
    pane.keyEdit("undo");
    expect(size()).toBe("Selection 50 × 40");
  });

  it("leaves the last press alone as its settings change, once another layer is selected", async () => {
    const { click, select, wand, box, find } = await setup(
      page([image("grade", { id: "a1" }), image("sky", { id: "b2" })]),
    );
    const slide = (to: string) => {
      const slider = find<HTMLInputElement>(".canvas-wand input[type=range]") as HTMLInputElement;
      slider.value = to;
      slider.dispatchEvent(new Event("input"));
      slider.dispatchEvent(new Event("change"));
    };
    await click(100, 80);
    select("sky");
    slide("60");
    expect(wand.settings.get().tolerance).toBe(60);
    // Past the time the settings rest before a press is taken again.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(box()).toEqual([80, 60, 120, 100]);
    expect(wand.presses).toHaveLength(1);
    select("grade");
    slide("80");
    await vi.waitFor(() => expect(box()).toEqual([60, 40, 140, 120]));
    expect(wand.layers.at(-1)).toEqual([PATH, "r1", [0]]);
  });

  it("selects nothing on a canvas with no layers", async () => {
    const { pane, press, lift, wand, group } = await setup(page([]));
    pane.pickTool("wand");
    press(100, 80);
    lift(100, 80);
    await vi.waitFor(() => expect(group.announce).toHaveBeenCalledWith("Select a layer that shows something."));
    expect(pane.hasArea()).toBe(false);
    expect(wand.reads).toEqual([]);
  });

  it("deselects past the canvas's edge, unless the press would join", async () => {
    const { pane, press, lift, marquee, wand } = await setup();
    marquee([10, 10], [60, 50]);
    pane.pickTool("wand");
    press(500, 80, SHIFT);
    lift(500, 80, SHIFT);
    press(500, 80);
    expect(pane.hasArea()).toBe(true);
    lift(500, 80);
    await vi.waitFor(() => expect(pane.hasArea()).toBe(false));
    expect(wand.presses).toEqual([]);
  });

  it("reads ahead as it is picked and once an edit rests", async () => {
    const { pane, wand, opacity } = await setup();
    pane.pickTool("wand");
    await vi.waitFor(() => expect(wand.reads).toEqual([`${PATH}\nr1\n0`]));
    opacity(50);
    expect(wand.reads).toHaveLength(1);
    await vi.waitFor(() => expect(wand.reads).toHaveLength(2), { timeout: 2000 });
  });

  it("says so while it waits for the layer, and when it can't be read", async () => {
    const { pane, press, lift, said, group, deps, wand } = await setup();
    pane.pickTool("wand");
    expect(said()).toBe("Click to select on “grade” · drag sideways for tolerance");
    await vi.waitFor(() => expect(wand.reads).toHaveLength(1));
    const release = wand.hold();
    press(100, 80);
    lift(100, 80);
    await vi.waitFor(() => expect(said()).toBe("Reading the layer…"));
    release();
    await vi.waitFor(() => expect(pane.hasArea()).toBe(true));
    expect(said()).toMatch(/^Selection/);

    deps.flush.mockResolvedValue(false);
    press(200, 80);
    lift(200, 80);
    await vi.waitFor(() => expect(group.announce).toHaveBeenCalledWith("The wand couldn't read the layer. Try again."));
    expect(pane.hasArea()).toBe(true);
  });

  it("has its settings in the Controls tab only while it is picked", async () => {
    const { pane, find } = await setup();
    expect(find(".canvas-wand-section")).toBeNull();
    pane.pickTool("wand");
    const section = find(".canvas-wand-section");
    expect(section?.nextElementSibling?.className).toBe("canvas-layer-settings");
    expect(section?.querySelector(".section-label")?.textContent).toBe("Magic wand");
    pane.pickTool("move");
    expect(find(".canvas-wand-section")).toBeNull();
  });
});
