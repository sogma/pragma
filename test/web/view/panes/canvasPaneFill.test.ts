// @vitest-environment jsdom
// Generative fill on an open canvas: an area selected, a prompt asked, and
// the layer that lands, with what the Tools tab lists meanwhile.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasFileResponse, CanvasFillResponse, ImageModelsResponse } from "../../../../src/protocol/api.ts";
import {
  type CanvasGroup,
  type CanvasImageLayer,
  type CanvasLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../../../src/protocol/canvasFile.ts";
import { fillName } from "../../../../web/canvasFill.ts";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS } from "../../../../web/lib/brushSettings.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import { paintedImage, readPixels } from "../../../../web/lib/paint.ts";
import { PEN_DEFAULTS } from "../../../../web/lib/penSettings.ts";
import { SELECTION_BRUSH_DEFAULTS } from "../../../../web/lib/selectionBrushSettings.ts";
import { createPaintedImages } from "../../../../web/services/paintedImages.ts";
import { createLinksList } from "../../../../web/view/linksList.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";
import { fakeWand } from "../../../support/fakeWand.ts";
import { fakeLayerSolids } from "../../../support/layerSolids.ts";
import { fakeObjectDrawings } from "../../../support/objectDrawings.ts";
import { FILL_MODELS, fakeCanvasFill } from "../../support/canvasFill.ts";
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

// jsdom decodes no picture: a mask's file reads as white but for its corner.
const readPictureFile = vi.hoisted(() => vi.fn());
vi.mock("../../../../web/lib/paintedCanvas.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../web/lib/paintedCanvas.ts")>()),
  readPictureFile,
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const PATH = "poster.canvas.html";
const PROMPT = "A small vintage caravan";
const image = (name: string, over: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  name,
  src: `art/${name}.png`,
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  opacity: 1,
  ...over,
});
const page = (layers: CanvasLayer[], infinite = false) =>
  newCanvasHtml({ width: 400, height: 300, layers, ...(infinite && { infinite: true as const }) }, PATH);
const TWO = page([image("grade"), image("sky")]);
// Where the host says the picture goes: the area and its soft edge.
const PLACE = { x: 60, y: 40, width: 130, height: 110 };
const MADE = { data: btoa("picture"), place: PLACE, warnings: [] };

async function setup(content = TWO, { models = FILL_MODELS as ImageModelsResponse | undefined, open = true } = {}) {
  const known = (src: string) => ({
    path: src,
    version: "1",
    size: { width: 400, height: 300 },
    ...(src.startsWith("poster.canvas/") && { owned: true as const }),
  });
  const look = (srcs: readonly string[]) => ({
    images: Object.fromEntries(srcs.map((src) => [src, known(src)])),
    fonts: {},
    luts: {},
    models: {},
  });
  const file = (path: string, html: string): CanvasFileResponse => ({
    kind: "canvas",
    path,
    revision: "r1",
    content: html,
    ...look([...html.matchAll(/data-src="([^"]+)"/g)].map(([, src]) => src)),
  });
  const { deps: fill, request, answer } = fakeCanvasFill(models);
  const contextMenu = fakeContextMenu();
  const files = new Map([[PATH, content]]);
  let imports = 0;
  const deps = {
    loadFile: vi.fn(async (path: string) => file(path, files.get(path) ?? "")),
    embedFile: vi.fn<CanvasPaneDeps["embedFile"]>(),
    fetchDigests: vi.fn<CanvasPaneDeps["fetchDigests"]>(async () => ({})),
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(async () => {
      const name = `${++imports}.png`;
      return { name, src: `poster.canvas/${name}`, size: { width: 512, height: 512 }, token: name };
    }),
    mergeLayers: vi.fn<CanvasPaneDeps["mergeLayers"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async (path, html) => void files.set(path, html)),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => look(srcs)),
    reportProblems: vi.fn(),
    noteRevision: vi.fn(),
    settledRevision: vi.fn((): string | undefined => "r1"),
    scheduleSave: vi.fn<CanvasPaneDeps["scheduleSave"]>((path, html) => void files.set(path, html)),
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
    fill,
    fetchFonts: vi.fn(async () => ({ families: [] })),
    fetchTextOutlines: vi.fn<CanvasPaneDeps["fetchTextOutlines"]>(async () => null),
    fetchPicture: vi.fn(async () => new Blob()),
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
    showStats: memorySetting(false),
    drags: createEntryDrag(),
    painted: createPaintedImages({ encode: vi.fn(async () => new Blob()), send: vi.fn(async () => undefined) }),
    wand: fakeWand(),
    lastLine: memorySetting(""),
    lastPath: memorySetting(""),
    brushes: {
      brush: memorySetting({ ...BRUSH_DEFAULTS }),
      eraser: memorySetting({ ...ERASER_DEFAULTS }),
      cloneStamp: memorySetting(CLONE_STAMP_DEFAULTS),
      penPressure: memorySetting(false),
    },
    shortcutFor: () => undefined,
  } satisfies CanvasPaneDeps;
  const fileWork = fakeFileWork();
  const group = {
    element: document.createElement("div"),
    reportReadout: vi.fn(),
    announce: vi.fn(),
    rendered: vi.fn(),
    showControls: vi.fn(),
    fileWork,
  };
  const pane = createCanvasPane(group, deps);
  onTestFinished(() => pane.dispose());
  const tools = pane.tools as HTMLElement;
  document.body.replaceChildren(pane.element, pane.layers.element, pane.controls as HTMLElement, tools);
  const show = (path = PATH) => pane.setInput({ kind: "canvas", path }, { isCurrent: () => true });
  if (open) await show();

  const find = <T extends HTMLElement>(selector: string) => pane.element.querySelector<T>(selector) as T;
  const card = () => find(".canvas-fill-card");
  const prompt = () => find<HTMLTextAreaElement>(".canvas-fill-prompt");
  const ask = () => find<HTMLButtonElement>(".canvas-fill-ask");
  const type = (text: string) => {
    prompt().value = text;
    prompt().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const drag = (from: [number, number], to: [number, number], release = true) => {
    pane.pickTool("marquee");
    const at = ([clientX, clientY]: [number, number]) => ({ clientX, clientY, button: 0, bubbles: true });
    find(".canvas-stage").dispatchEvent(new PointerEvent("pointerdown", at(from)));
    window.dispatchEvent(new PointerEvent("pointermove", at(to)));
    if (release) window.dispatchEvent(new PointerEvent("pointerup", at(to)));
  };
  const select = () => drag([80, 60], [170, 130]);
  const start = async (text = PROMPT) => {
    select();
    find(".canvas-fill-button").click();
    type(text);
    ask().click();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
  };
  const names = () => [...pane.layers.element.querySelectorAll(".canvas-layer-name")].map((each) => each.textContent);
  const rows = () =>
    [...tools.querySelectorAll(".flow-jobs-section")].map((section) => [
      section.querySelector(".flow-jobs-heading")?.textContent,
      ...[...section.querySelectorAll(".flow-jobs-row")].map((row) =>
        [...row.querySelectorAll(".flow-jobs-text > span")].map((each) => each.textContent),
      ),
    ]);
  const lands = async (made: CanvasFillResponse = MADE) => {
    answer().resolve(made);
    await vi.waitFor(() => expect(tools.querySelector(".is-saved")).not.toBeNull());
  };
  // The layers as last written, whichever way it was.
  const layers = (path = PATH) => parseCanvasFile(files.get(path) ?? "")?.layers ?? [];
  return {
    ...{ pane, deps, group, fileWork, contextMenu, tools, request, answer, files },
    ...{ show, find, card, prompt, ask, type, drag, select, start, names, rows, lands, layers },
  };
}

const shown = (element: HTMLElement) => !element.hidden;

beforeEach(() => {
  // jsdom has no 2D context and no object URLs, which a mask's picture asks for.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  let urls = 0;
  URL.createObjectURL = () => `blob:fill-${++urls}`;
  URL.revokeObjectURL = () => undefined;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("asking for a fill", () => {
  it("offers its button once a selection is finished, and never opens by itself", async () => {
    const { find, drag, card, pane } = await setup();
    const button = find(".canvas-fill-button");
    expect(shown(button)).toBe(false);
    drag([80, 60], [170, 130], false);
    expect(shown(button)).toBe(false);
    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(shown(button)).toBe(true);
    expect(shown(card())).toBe(false);

    pane.clearArea();
    expect(shown(button)).toBe(false);
  });

  it("opens the card with the prompt focused, Generate waiting for words", async () => {
    const { find, select, card, prompt, ask, type } = await setup();
    select();
    find(".canvas-fill-button").click();
    expect(shown(card())).toBe(true);
    expect(shown(find(".canvas-fill-button"))).toBe(false);
    expect(document.activeElement).toBe(prompt());
    expect(ask().disabled).toBe(true);
    type("  ");
    expect(ask().disabled).toBe(true);
    type(PROMPT);
    expect(ask().disabled).toBe(false);
    expect(ask().textContent).toBe("Generate");
  });

  it("closes first the card, then the selection, on Escape, keeping the words", async () => {
    const { pane, find, select, card, prompt, type } = await setup();
    select();
    find(".canvas-fill-button").click();
    type(PROMPT);
    expect(pane.hasTransient?.()).toBe(true);
    pane.dismissTransient?.();
    expect(shown(card())).toBe(false);
    expect(pane.hasArea()).toBe(true);
    expect(document.activeElement).toBe(find(".canvas-stage"));
    find(".canvas-fill-button").click();
    expect(prompt().value).toBe(PROMPT);
    pane.dismissTransient?.();
    pane.dismissTransient?.();
    expect(pane.hasArea()).toBe(false);
    expect(pane.hasTransient?.()).toBe(false);
  });

  it("offers the models that fill, starting on the first, and keeps the pick", async () => {
    const { find, select, contextMenu, deps } = await setup();
    select();
    find(".canvas-fill-button").click();
    const chip = find(".canvas-fill-model");
    expect(chip.getAttribute("aria-label")).toBe("Model: Painter");
    chip.click();
    expect(contextMenu.labels()).toEqual(["Studio", "Painter", "Go to AI Models settings"]);
    contextMenu.pick("Painter");
    expect(deps.fill.model.get()).toBe("studio/painter");
  });

  it("says so and links to the setting when no model fills", async () => {
    const [plain] = FILL_MODELS.models;
    const { find, select, card, type, ask } = await setup(TWO, { models: { ...FILL_MODELS, models: [plain] } });
    select();
    find(".canvas-fill-button").click();
    type(PROMPT);
    expect(card().querySelector(".inline-error-message")?.textContent).toBe(
      "None of your models can fill part of a picture.",
    );
    expect(card().querySelector(".setting-link")?.textContent).toBe("Go to AI Models settings");
    expect(find(".canvas-fill-model").getAttribute("aria-label")).toBe("Model: No model");
    expect(ask().disabled).toBe(true);
  });

  it("sends the area, what it goes above, the prompt, the model and the references", async () => {
    const { find, select, deps, type, ask, request } = await setup();
    select();
    find(".canvas-fill-button").click();
    const add = find<HTMLButtonElement>(".canvas-fill-add");
    for (const path of ["art/one.png", "art/two.png"]) {
      add.click();
      const [anchor, , reveal, pick] = deps.fill.pickImage.mock.calls.at(-1) ?? [];
      expect([anchor, reveal]).toEqual([add, ""]);
      pick?.(path);
    }
    // The canvas and the mask take two of the four images the model reads.
    expect(add.disabled).toBe(true);
    find(".canvas-fill-reference-remove").click();
    expect(add.disabled).toBe(false);
    type(PROMPT);
    ask().click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(request.mock.calls[0][0]).toEqual({
      path: PATH,
      revision: "r1",
      area: { kind: "rectangle", x: 80, y: 60, width: 90, height: 70 },
      above: [0],
      prompt: PROMPT,
      model: "studio/painter",
      references: ["art/two.png"],
    });
  });

  it("writes a blank canvas's size before it is sent, with no Undo step", async () => {
    const { start, files, pane } = await setup("");
    await start();
    expect(parseCanvasFile(files.get(PATH) ?? "")).toMatchObject({ width: 400, height: 300, layers: [] });
    expect(pane.canKeyEdit("undo")).toBe(false);
  });
});

describe("a fill under way", () => {
  it("takes the selection, draws its area and says how long it has gone", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { start, pane, find, card, prompt, rows, tools, fileWork } = await setup();
    await start();
    expect(pane.hasArea()).toBe(false);
    expect(prompt().readOnly).toBe(true);
    expect(shown(find(".canvas-fill-stop"))).toBe(true);
    expect(find(".canvas-fill-line > path").getAttribute("d")).toBe(
      "M80.5 60.5 L170.5 60.5 L170.5 130.5 L80.5 130.5 Z",
    );
    expect(fileWork.going).toEqual([`Filling ${PATH} on ${PATH}`]);
    expect(tools.dataset.running).toBe("1");
    const row = tools.querySelector(".flow-jobs-row");
    vi.advanceTimersByTime(8000);
    expect(card().querySelector(".canvas-fill-status")?.textContent).toBe("Filling… 8 s");
    expect(rows()).toEqual([
      ["Running", [expect.stringMatching(/^Generative fill · started /), PROMPT, "Painter", "Filling · 0:08"]],
    ]);
    // Counted in place, so a selection in the row outlives the second.
    expect(tools.querySelector(".flow-jobs-row")).toBe(row);
  });

  it("goes on when its card is closed, and adds its layer without touching the selection", async () => {
    const { start, find, card, pane, lands, names, layers, request } = await setup();
    await start();
    find(".canvas-fill-close").click();
    expect(shown(card())).toBe(false);
    expect(request.mock.calls[0][1].aborted).toBe(false);
    await lands();
    expect(names()).toEqual([PROMPT, "grade", "sky"]);
    expect(layers()[0]).toMatchObject({ name: PROMPT, src: "poster.canvas/1.png", ...PLACE, opacity: 1 });
    expect(shown(card())).toBe(false);
    expect(pane.layers.element.querySelector('[aria-selected="true"] .canvas-layer-name')?.textContent).toBe("grade");
  });

  it("stops from the card, giving the selection and the prompt back", async () => {
    const { start, find, pane, ask, prompt, rows, request, fileWork, layers } = await setup();
    await start();
    find(".canvas-fill-stop").click();
    expect(request.mock.calls[0][1].aborted).toBe(true);
    expect(pane.hasArea()).toBe(true);
    expect(prompt().value).toBe(PROMPT);
    expect(prompt().readOnly).toBe(false);
    expect(ask().textContent).toBe("Generate");
    expect(rows()).toEqual([["Finished", [expect.any(String), "Painter", "Cancelled"]]]);
    await vi.waitFor(() => expect(fileWork.going).toEqual([]));
    expect(layers()).toHaveLength(2);
  });

  it("isn't stopped by the second press of a double click on Generate", async () => {
    const { start, find, request } = await setup();
    await start();
    find(".canvas-fill-stop").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    expect(request.mock.calls[0][1].aborted).toBe(false);
  });

  it("runs beside another, each cancelled from its own row", async () => {
    const { start, drag, find, type, ask, tools, request, rows, card } = await setup();
    await start();
    drag([200, 100], [300, 200]);
    expect(shown(card())).toBe(false);
    find(".canvas-fill-button").click();
    type("A lamp");
    ask().click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(tools.dataset.running).toBe("2");
    tools.querySelectorAll<HTMLElement>(".flow-jobs-cancel")[1].click();
    expect(request.mock.calls.map(([, signal]) => signal.aborted)).toEqual([true, false]);
    expect(rows().map(([heading, ...each]) => [heading, each.length])).toEqual([
      ["Running", 1],
      ["Finished", 1],
    ]);
  });

  it("keeps the words and the selection of one that failed, and says why", async () => {
    const { start, answer, card, ask, prompt, pane, rows } = await setup();
    await start();
    answer().reject(new Error("The model refused this prompt."));
    await vi.waitFor(() =>
      expect(card().querySelector(".inline-error-message")?.textContent).toBe(
        "The model refused this prompt. Your picture hasn't changed.",
      ),
    );
    expect(ask().textContent).toBe("Try again");
    expect(prompt().value).toBe(PROMPT);
    expect(pane.hasArea()).toBe(true);
    expect(rows()).toEqual([["Finished", [expect.any(String), "Painter", "The model refused this prompt."]]]);
  });
});

describe("a finished fill", () => {
  it("adds its layer above the selected one, selects it and offers another try", async () => {
    const { pane, start, lands, names, card, ask, prompt, find, rows } = await setup();
    const row = pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")[1];
    row?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    await start();
    await lands();
    expect(names()).toEqual(["grade", PROMPT, "sky"]);
    expect(pane.layers.element.querySelector('[aria-selected="true"] .canvas-layer-name')?.textContent).toBe(PROMPT);
    expect(shown(card())).toBe(true);
    expect(ask().textContent).toBe("Try again");
    expect(prompt().readOnly).toBe(false);
    expect(find(".canvas-fill-mark")).toBeNull();
    expect(rows()).toEqual([["Finished", [PROMPT, "Painter", expect.stringMatching(/^Added at /)]]]);
  });

  it("hides the last try under the next, drawn from what lies beneath both, in one Undo step", async () => {
    const { pane, start, lands, ask, type, request, answer, layers, tools } = await setup();
    await start();
    await lands();
    type("A red caravan");
    ask().click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request.mock.calls[1][0]).toMatchObject({
      above: [1],
      prompt: "A red caravan",
      area: request.mock.calls[0][0].area,
    });
    answer().resolve(MADE);
    await vi.waitFor(() => expect(tools.querySelectorAll(".is-saved")).toHaveLength(2));
    const state = () => layers().map(({ name, hidden }) => [name, hidden === true]);
    expect(state()).toEqual([
      ["A red caravan", false],
      [PROMPT, true],
      ["grade", false],
      ["sky", false],
    ]);
    pane.element.querySelector<HTMLElement>(".canvas-stage")?.focus();
    pane.keyEdit("undo");
    expect(state()).toEqual([
      [PROMPT, false],
      ["grade", false],
      ["sky", false],
    ]);
  });

  it("lands with its mask over its own box, both in one save and one Undo step", async () => {
    const { width, height } = PLACE;
    const pixels = new Uint32Array(width * height).fill(0xffffffff);
    pixels[0] = 0xff000000;
    readPictureFile.mockResolvedValueOnce(paintedImage(pixels, width, height));
    const { pane, deps, start, lands, layers, find } = await setup();
    await start();
    await lands({ ...MADE, mask: btoa("mask") });
    const [layer] = layers();
    expect(layer).toMatchObject({ name: PROMPT, src: "poster.canvas/1.png", mask: PLACE });
    expect(layer.mask?.src).toMatch(/^poster\.canvas\/[0-9a-f]{32}\.png$/);
    expect(deps.writeImport).toHaveBeenCalledOnce();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    const held = deps.painted.of(layer.mask?.src ?? "");
    expect(held && [...readPixels(held, { left: 0, top: 0, right: 2, bottom: 1 })]).toEqual([0xff000000, 0xffffffff]);
    // The layer is what is picked, and its mask is beside it in the row.
    const row = pane.layers.element.querySelector('[aria-selected="true"]');
    expect(row?.querySelector(".canvas-layer-name")?.textContent).toBe(PROMPT);
    expect(row?.querySelector(".canvas-layer-mask")?.getAttribute("aria-pressed")).toBe("false");
    find(".canvas-stage").focus();
    pane.keyEdit("undo");
    expect(layers().map(({ name }) => name)).toEqual(["grade", "sky"]);
  });

  it("lands whole when its mask can't be read", async () => {
    readPictureFile.mockRejectedValueOnce(new Error("no"));
    const { start, lands, layers } = await setup();
    await start();
    await lands({ ...MADE, mask: btoa("mask") });
    expect(layers()[0]).toMatchObject({ name: PROMPT, src: "poster.canvas/1.png" });
    expect(layers()[0].mask).toBeUndefined();
  });

  it("leaves a mask picked elsewhere picked", async () => {
    const mask = { src: "poster.canvas/shown.png", x: 0, y: 0, width: 400, height: 300 };
    const { pane, start, find, lands, names } = await setup(page([image("grade", { mask }), image("sky")]));
    await start();
    find(".canvas-fill-close").click();
    pane.layers.element.querySelector<HTMLElement>(".canvas-layer-mask")?.click();
    await lands();
    expect(names()).toEqual([PROMPT, "grade", "sky"]);
    const picked = pane.layers.element.querySelector('.canvas-layer-mask[aria-pressed="true"]');
    expect(picked?.closest(".canvas-layer-row")?.querySelector(".canvas-layer-name")?.textContent).toBe("grade");
  });

  it("pictures its row and names it as its layer, though the save is announced meanwhile", async () => {
    const { pane, deps, start, lands, ask, answer, request, tools } = await setup();
    await start();
    // The first look-up after the save is overtaken by a slower one.
    const look = deps.fetchImages.getMockImplementation() as typeof deps.fetchImages;
    deps.fetchImages.mockImplementationOnce(async (path, srcs) => {
      deps.fetchImages.mockImplementationOnce(async (...asked) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return look(...asked);
      });
      pane.spaceChanged?.();
      return look(path, srcs);
    });
    await lands();
    expect(deps.fill.pictures.load).toHaveBeenCalledWith("poster.canvas/1.png");
    ask().click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    answer().resolve(MADE);
    await vi.waitFor(() => expect(tools.querySelectorAll(".is-saved")).toHaveLength(2));
    const titles = [...tools.querySelectorAll(".flow-jobs-title")].map((each) => each.textContent);
    expect(titles).toEqual([`${PROMPT} 2`, PROMPT]);
  });

  it("gives the last try's layer back when the next one is stopped", async () => {
    const { start, lands, ask, find, request, card, pane } = await setup();
    await start();
    await lands();
    ask().click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    find(".canvas-fill-stop").click();
    expect(shown(card())).toBe(true);
    expect(ask().textContent).toBe("Try again");
    expect(pane.hasArea()).toBe(false);
  });

  it("takes its own Undo step, apart from the user's last edit", async () => {
    const { pane, start, lands, names, find } = await setup();
    await start();
    find(".canvas-fill-close").click();
    find(".canvas-stage").focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    pane.keyEdit("delete");
    expect(names()).toEqual(["sky"]);
    await lands();
    expect(names()).toEqual([PROMPT, "sky"]);
    pane.keyEdit("undo");
    expect(names()).toEqual(["sky"]);
  });

  it("gives back the area it was asked for with one Undo, which the next one clears", async () => {
    const { pane, start, lands, names, find } = await setup();
    const line = () => find(".canvas-area-ants").getAttribute("d");
    await start();
    expect(pane.hasArea()).toBe(false);
    await lands();
    find(".canvas-stage").focus();
    pane.keyEdit("undo");
    expect([names(), line()]).toEqual([["grade", "sky"], "M80.5 60.5 L170.5 60.5 L170.5 130.5 L80.5 130.5 Z"]);
    pane.keyEdit("redo");
    expect([names(), pane.hasArea()]).toEqual([[PROMPT, "grade", "sky"], false]);
    pane.keyEdit("undo");
    pane.keyEdit("undo");
    expect([names(), pane.hasArea()]).toEqual([["grade", "sky"], false]);
    expect(pane.canKeyEdit("undo")).toBe(false);
  });

  it("lets its card go with the layer: another one picked, or its own undone", async () => {
    const { pane, start, lands, card, find } = await setup();
    await start();
    await lands();
    find(".canvas-stage").focus();
    pane.keyEdit("undo");
    expect(shown(card())).toBe(false);
    pane.keyEdit("redo");
    expect(shown(card())).toBe(false);
  });

  it("selects its layer from the Tools tab, and says when it's gone", async () => {
    const { pane, start, lands, tools, group, find } = await setup();
    await start();
    find(".canvas-fill-close").click();
    await lands();
    const row = () => tools.querySelector<HTMLElement>(".flow-jobs-row");
    expect(row()?.dataset.tooltip).toBe("Select its layer");
    row()?.click();
    expect(pane.layers.element.querySelector('[aria-selected="true"] .canvas-layer-name')?.textContent).toBe(PROMPT);
    find(".canvas-stage").focus();
    pane.keyEdit("undo");
    row()?.click();
    expect(group.announce).toHaveBeenCalledWith("That layer isn't on the canvas any more.");
  });
});

describe("a fill whose canvas can't take it yet", () => {
  it("waits for its canvas to be shown again", async () => {
    const { start, show, answer, files, deps, names, tools, pane } = await setup();
    files.set("other.canvas.html", page([image("lamp")]));
    await start();
    await show("other.canvas.html");
    expect(tools.hasAttribute("data-empty")).toBe(true);
    expect(pane.element.querySelector(".canvas-fill-mark")).toBeNull();
    answer().resolve(MADE);
    await new Promise((resolve) => setTimeout(resolve));
    expect(deps.importImage).not.toHaveBeenCalled();
    expect(names()).toEqual(["lamp"]);
    await show();
    await vi.waitFor(() => expect(names()).toEqual([PROMPT, "grade", "sky"]));
  });

  it("follows its canvas to a new name", async () => {
    const { start, show, answer, files, deps, names } = await setup();
    await start();
    files.set("title.canvas.html", TWO);
    deps.fill.fills.move(PATH, "title.canvas.html");
    await show("title.canvas.html");
    answer().resolve(MADE);
    await vi.waitFor(() => expect(names()).toEqual([PROMPT, "grade", "sky"]));
    expect(deps.writeImport.mock.calls[0][0]).toBe("title.canvas.html");
  });

  it("is asked again after a save that failed, and gives up on the third", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { start, answer, deps, card, layers } = await setup();
    deps.writeImport.mockRejectedValue(new Error("No space left."));
    await start();
    answer().resolve(MADE);
    for (const calls of [1, 2, 3]) {
      await vi.waitFor(() => expect(deps.writeImport).toHaveBeenCalledTimes(calls));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(card().querySelector(".inline-error-message")?.textContent).toBe(
      "No space left. Your picture hasn't changed.",
    );
    expect(deps.writeImport).toHaveBeenCalledTimes(3);
    expect(layers()).toHaveLength(2);
  });

  // Reading an image the canvas owns can outlast the press, and the layer
  // landing meanwhile would move the one the stroke is for.
  it("waits for a brush stroke whose image is still being read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const painted = image("paint", { src: "poster.canvas/paint.png" });
    const { pane, start, answer, deps, find, names } = await setup(page([painted, image("sky")]));
    // jsdom has no decode of its own. Held once the canvas is open, which
    // waits for its pictures before it takes a stroke.
    const picture = HTMLImageElement.prototype;
    picture.decode = () => new Promise(() => {});
    onTestFinished(() => void Reflect.deleteProperty(picture, "decode"));
    await start();
    find(".canvas-fill-close").click();
    const row = pane.layers.element.querySelector<HTMLElement>(".canvas-layer-row");
    row?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    pane.pickTool("brush");
    const at = { pointerId: 1, clientX: 100, clientY: 100, button: 0, bubbles: true };
    find(".canvas-stage").dispatchEvent(new PointerEvent("pointerdown", at));
    answer().resolve(MADE);
    await vi.advanceTimersByTimeAsync(3000);
    expect(deps.importImage).not.toHaveBeenCalled();
    expect(names()).toEqual(["paint", "sky"]);

    window.dispatchEvent(new PointerEvent("pointercancel", at));
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(names()).toEqual([PROMPT, "paint", "sky"]));
  });

  it("goes back above the layer it was made for, wherever that has moved", async () => {
    const group: CanvasGroup = { kind: "group", name: "set", opacity: 1, isolation: "pass-through", layers: [] };
    const { pane, start, answer, layers, find, tools } = await setup(page([image("grade"), image("sky"), group]));
    const press = (index: number) => {
      const row = pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")[index];
      row?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
      window.dispatchEvent(new PointerEvent("pointerup"));
    };
    press(1);
    await start();
    find(".canvas-fill-close").click();
    press(0);
    find(".canvas-stage").focus();
    pane.keyEdit("delete");
    answer().resolve(MADE);
    await vi.waitFor(() => expect(tools.querySelector(".is-saved")).not.toBeNull());
    expect(layers().map(({ name }) => name)).toEqual([PROMPT, "sky", "set"]);
  });
});

describe("a fill on an infinite canvas", () => {
  it("lands where its area went when the canvas moved its layers meanwhile", async () => {
    const corner = image("corner", { width: 100, height: 100 });
    const valley = image("valley", { x: 100, y: 50 });
    const { pane, start, find, lands, layers } = await setup(page([corner, valley], true));
    await start();
    find(".canvas-fill-close").click();
    find(".canvas-stage").focus();
    // The canvas now starts at the valley, 100 right and 50 down of before.
    pane.keyEdit("delete");
    expect(layers()).toMatchObject([{ name: "valley", x: 0, y: 0 }]);
    expect(find(".canvas-fill-line > path").getAttribute("d")).toMatch(/^M-19\.5 10\.5 /);
    await lands();
    expect(layers()).toMatchObject([
      { name: PROMPT, x: 0, y: 0, width: PLACE.width, height: PLACE.height },
      { name: "valley", x: 40, y: 10 },
    ]);
  });
});

describe("a fill's layer name", () => {
  it("is the prompt's first words that fit", () => {
    expect(fillName("  A small\nvintage   caravan ")).toBe("A small vintage caravan");
    expect(fillName("A small vintage caravan with one warm lit window and a soft shadow")).toBe(
      "A small vintage caravan with one warm",
    );
    expect(fillName("x".repeat(60))).toBe("x".repeat(40));
  });
});
