// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, type Mock, onTestFinished, vi } from "vitest";
import type {
  CanvasFileResponse,
  CanvasFontFamily,
  CanvasImagesResponse,
  CanvasLayerFont,
  CanvasLayerImage,
  CanvasLayerLut,
  CanvasLayerModel,
} from "../../../../src/protocol/api.ts";
import {
  type CanvasAdjustmentLayer,
  type CanvasGroup,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasShapeLayer,
  type CanvasTextLayer,
  type LayerAdjustment,
  type ParsedCanvas,
  parseCanvasFile,
  TEXT_DEFAULTS,
  newCanvasHtml as writeNewCanvas,
} from "../../../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../../../src/protocol/canvasFilm.ts";
import { DEFAULT_LIGHT } from "../../../../src/protocol/canvasObject.ts";
import { type LutRead, readLutFile } from "../../../../src/protocol/lutFile.ts";
import type { FontWeight } from "../../../../src/protocol/textWeight.ts";
import { type SpaceTreeNode, stillFileUrl } from "../../../../web/core/apiClient.ts";
import { documentLockOf, noteDocumentLock } from "../../../../web/core/documentLocks.ts";
import { setLibraryPermissions } from "../../../../web/core/libraries.ts";
import { noteDragInFlight, SELECTION_DRAG_TYPE, writeEntryDrag } from "../../../../web/core/paths.ts";
import { setPresets } from "../../../../web/core/presets.ts";
import {
  BRUSH_DEFAULTS,
  type BrushSettings,
  CLONE_STAMP_DEFAULTS,
  ERASER_DEFAULTS,
  type EraserSettings,
} from "../../../../web/lib/brushSettings.ts";
import { gradientAs } from "../../../../web/lib/canvasGradient.ts";
import { lineOf, type PathLayer } from "../../../../web/lib/canvasPath.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import { FILE_CHIP_MENU } from "../../../../web/lib/fileChip.ts";
import { LINKED_FILE_MENU, LINKED_FROM_MENU } from "../../../../web/lib/linkMenus.ts";
import { readPixels } from "../../../../web/lib/paint.ts";
import type { PanZoomSetup } from "../../../../web/lib/panZoom.ts";
import { PEN_DEFAULTS } from "../../../../web/lib/penSettings.ts";
import { SELECTION_BRUSH_DEFAULTS } from "../../../../web/lib/selectionBrushSettings.ts";
import { TOOLTIP_DELAY_MS, TOOLTIP_WARM_MS } from "../../../../web/lib/tooltip.ts";
import { NO_GUIDES } from "../../../../web/lib/videoGuides.ts";
import { createCommands } from "../../../../web/services/commands.ts";
import { createDialogService, type DialogService, type FormOptions } from "../../../../web/services/dialog.ts";
import { createKeybindings } from "../../../../web/services/keybindings.ts";
import { createMenus, type MenuItem, type MenuOpenOptions } from "../../../../web/services/menus.ts";
import { createPaintedImages } from "../../../../web/services/paintedImages.ts";
import { createThreadReviews } from "../../../../web/services/threadReviews.ts";
import { createLinksList } from "../../../../web/view/linksList.ts";
import {
  type CanvasPane,
  type CanvasPaneDeps,
  type CanvasPaneWiring,
  canvasPane,
  createCanvasPane,
} from "../../../../web/view/panes/canvasPane.ts";
import { flatTags, withoutIds } from "../../../support/canvasLayout.ts";
import { EXTRUSION } from "../../../support/extrusion.ts";
import { fakeWand } from "../../../support/fakeWand.ts";
import { fakeLayerSolids } from "../../../support/layerSolids.ts";
import { fakeObjectDrawings } from "../../../support/objectDrawings.ts";
import { fakeCanvasFill } from "../../support/canvasFill.ts";
import { canvasLoaded } from "../../support/canvasLoaded.ts";
import { fakeDrag } from "../../support/drag.ts";
import { memorySetting, memoryViews } from "../../support/editorLayout.ts";
import { fakeFileWork } from "../../support/fakeFileWork.ts";
import { testMetadataProperties } from "../../support/metadataProperties.ts";

// A canvas from before ids, so a check compares what a save wrote: the
// tests of ids read them from the file saved.
const newCanvasHtml = (...args: Parameters<typeof writeNewCanvas>) => withoutIds(writeNewCanvas(...args));

// The gestures need a page laid out, which a test has none of; the pane
// only hands them a viewport.
const panAnywhere = vi.hoisted(() => vi.fn());
// The last pane's, to say the middle button pans.
const middlePan = vi.hoisted(() => ({ report: undefined as PanZoomSetup["onMiddlePan"] }));
vi.mock("../../../../web/lib/panZoom.ts", () => ({
  createPanZoom: ({ onPanZoom, onMiddlePan, viewport }: PanZoomSetup) => {
    middlePan.report = onMiddlePan;
    return {
      setViewport: vi.fn(async () => true),
      scaleTo: vi.fn(async (zoom: number) => {
        onPanZoom({ ...viewport, zoom });
        return true;
      }),
      panAnywhere,
      destroy: vi.fn(),
    };
  },
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const PATH = "poster.canvas.html";

// Each image's size as a probe reads it, by its still's address.
const naturalSizes = new Map<string, [number, number]>();

beforeEach(() => {
  naturalSizes.clear();
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 0;
      naturalHeight = 0;
      private loaded?: () => void;
      addEventListener(type: string, listener: () => void) {
        if (type === "load") this.loaded = listener;
      }
      set src(url: string) {
        const [width, height] = naturalSizes.get(url) ?? [0, 0];
        this.naturalWidth = width;
        this.naturalHeight = height;
        queueMicrotask(() => this.loaded?.());
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const layer = (fields: Partial<CanvasImageLayer> & Pick<CanvasImageLayer, "name" | "src">): CanvasImageLayer => ({
  x: 0,
  y: 0,
  opacity: 1,
  ...fields,
});

const TOP = layer({ name: "Top", src: "art/top.png", x: 1, y: 1, opacity: 0.8 });
const UNDER = layer({ name: "Under", src: "art/under.png" });

const OVER = layer({ name: "Over", src: "art/top.png", width: 40, height: 40 });
const BENEATH = layer({ name: "Beneath", src: "art/under.png", x: 20, y: 20, width: 40, height: 40 });

const WARM: CanvasAdjustmentLayer = { kind: "adjustment", name: "Warm", filter: "sepia", amount: 50, opacity: 1 };
const SHADOW = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };

function canvasFile(
  content: string,
  images: Record<string, CanvasLayerImage>,
  fonts: Record<string, CanvasLayerFont> = {},
  luts: Record<string, CanvasLayerLut> = {},
  models: Record<string, CanvasLayerModel> = {},
): CanvasFileResponse {
  return { kind: "canvas", path: PATH, revision: "r1", content, images, fonts, luts, models };
}

function setup(
  content: string,
  images: Record<string, CanvasLayerImage> = {},
  last?: { width: number; height: number },
  {
    fonts = {},
    luts = {},
    models = {},
    families = [],
    mode,
  }: {
    fonts?: Record<string, CanvasLayerFont>;
    luts?: Record<string, CanvasLayerLut>;
    models?: Record<string, CanvasLayerModel>;
    families?: CanvasFontFamily[];
    mode?: "fixed" | "infinite";
  } = {},
) {
  let found = images;
  let contextMode = mode;
  const canvasMode = {
    mode: {
      get: () => contextMode,
      set: vi.fn((next: "fixed" | "infinite" | undefined) => {
        contextMode = next;
      }),
      subscribe: () => () => undefined,
    },
    read: Promise.resolve(),
  };
  const views = memoryViews();
  let foundFonts = fonts;
  let lastSize = last;
  const dialogs = createDialogService(document.body);
  const dialog = {
    open: (options: Parameters<DialogService["open"]>[0]) => dialogs.open(options),
    confirm: vi.fn(async () => false),
    form: vi.fn(async () => null),
  } as unknown as DialogService & { confirm: ReturnType<typeof vi.fn>; form: ReturnType<typeof vi.fn> };
  const painted = createPaintedImages({ encode: vi.fn(async () => new Blob()), send: vi.fn(async () => undefined) });
  const brushes = {
    brush: memorySetting<BrushSettings>({ ...BRUSH_DEFAULTS, hardness: 100, opacity: 100 }),
    eraser: memorySetting<EraserSettings>({ ...ERASER_DEFAULTS, hardness: 100 }),
    cloneStamp: memorySetting(CLONE_STAMP_DEFAULTS),
    penPressure: memorySetting(false),
  };
  const deps = {
    loadFile: vi.fn(async () => canvasFile(content, images, fonts, luts, models)),
    embedFile: vi.fn<CanvasPaneDeps["embedFile"]>(),
    fetchDigests: vi.fn<CanvasPaneDeps["fetchDigests"]>(async () => ({})),
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(),
    mergeLayers: vi.fn<CanvasPaneDeps["mergeLayers"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async () => {}),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => ({
      images: Object.fromEntries(srcs.flatMap((src) => (found[src] ? [[src, found[src]]] : []))),
      fonts: Object.fromEntries(srcs.flatMap((src) => (foundFonts[src] ? [[src, foundFonts[src]]] : []))),
      luts: Object.fromEntries(srcs.flatMap((src) => (luts[src] ? [[src, luts[src]]] : []))),
      models: Object.fromEntries(srcs.flatMap((src) => (models[src] ? [[src, models[src]]] : []))),
    })),
    reportProblems: vi.fn(),
    noteRevision: vi.fn(),
    settledRevision: vi.fn((): string | undefined => "r1"),
    scheduleSave: vi.fn(),
    pendingContent: vi.fn((_path: string): string | undefined => undefined),
    flush: vi.fn(async () => true),
    flushAll: vi.fn(async () => true),
    dialog: () => dialog,
    reviews: createThreadReviews(vi.fn()),
    contextMenu: { open: vi.fn(), isOpen: vi.fn(() => false), close: vi.fn() },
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
    fetchFonts: vi.fn(async () => ({ families })),
    fetchTextOutlines: vi.fn<CanvasPaneDeps["fetchTextOutlines"]>(async () => null),
    fetchPicture: vi.fn(async () => new Blob()),
    putTile: vi.fn<CanvasPaneDeps["putTile"]>(),
    readLut: vi.fn(async (): Promise<LutRead> => readLutFile(IDENTITY_CUBE)),
    copyLut: vi.fn<CanvasPaneDeps["copyLut"]>(),
    upload: vi.fn(async () => undefined),
    download: vi.fn(),
    lastSize: {
      get: vi.fn(() => lastSize),
      set: vi.fn((size: { width: number; height: number }) => {
        lastSize = size;
      }),
    },
    canvasMode: vi.fn(() => canvasMode),
    views: views.views,
    managePresets: vi.fn(),
    metadataProperties: testMetadataProperties(),
    toolsColumn: memorySetting(false),
    showStats: memorySetting(false),
    drags: createEntryDrag(),
    painted,
    brushes,
    wand: fakeWand(),
    lastLine: memorySetting(""),
    lastPath: memorySetting(""),
    pen: memorySetting(PEN_DEFAULTS),
    selectionBrush: memorySetting(SELECTION_BRUSH_DEFAULTS),
    shortcutFor: (command: string) =>
      ({
        "canvas.moveTool": "V",
        "canvas.marqueeTool": "M",
        "canvas.lassoTool": "L",
        "canvas.selectionBrushTool": "Q",
        "canvas.cloneStampTool": "S",
        "canvas.penTool": "P",
        "canvas.typeTool": "T",
        "canvas.shapeTool": "U",
        "canvas.gradientTool": "Shift+G",
        "canvas.handTool": "H",
      })[command],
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
  const { layers } = pane;
  document.body.replaceChildren(
    pane.element,
    ...[layers.actions, layers.element, pane.controls as HTMLElement, pane.inspector as HTMLElement],
  );
  const open = async () => {
    await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true });
    await canvasLoaded(pane);
  };
  const stage = () => [...pane.element.querySelectorAll<HTMLElement>(".canvas-box > li")];
  const rows = () =>
    [...pane.layers.element.querySelectorAll(".canvas-layer-row")].map((row) => [
      row.querySelector(".canvas-layer-name")?.textContent,
      row.querySelector(".canvas-layer-detail")?.textContent ?? "",
    ]);
  const marks = () =>
    [...pane.layers.element.querySelectorAll(".canvas-layer-row")].map((row) =>
      row.querySelector(".canvas-layer-opacity")?.getAttribute("aria-label"),
    );
  const info = () =>
    [...(pane.inspector?.querySelectorAll(".meta-row") ?? [])].map((row) => [
      row.querySelector(".meta-key")?.textContent,
      row.querySelector(".meta-value")?.textContent,
    ]);
  const saved = () => {
    const text = deps.scheduleSave.mock.calls.at(-1)?.[1] as string | undefined;
    return text === undefined ? undefined : flatTags(withoutIds(text));
  };
  const replaceImages = (next: Record<string, CanvasLayerImage>) => {
    found = next;
  };
  const replaceFonts = (next: Record<string, CanvasLayerFont>) => {
    foundFonts = next;
  };
  return {
    pane,
    deps,
    group,
    dialog,
    open,
    stage,
    rows,
    marks,
    info,
    saved,
    replaceImages,
    replaceFonts,
    canvasMode,
    views,
  };
}

type SetUp = ReturnType<typeof setup>;
type Pane = SetUp["pane"];

// What a registered menu holds for the canvas in `pane`: by default the ⋮'s,
// which is the open tab's too.
function toolbarMenu(pane: CanvasPane, menu = "editor.toolbar") {
  const commands = createCommands();
  const menus = createMenus(commands);
  canvasPane(commands, menus, { keybindings: createKeybindings(commands) } as unknown as CanvasPaneWiring);
  return menus.resolve(menu, { tab: { kind: "canvas", path: PATH }, pane });
}

// A 2-point cube that leaves each color as it is.
const IDENTITY_CUBE = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";

const BOTH = {
  "art/top.png": { path: "art/top.png", version: "t1" },
  "art/under.png": { path: "art/under.png", version: "u1" },
};

// The next images answer, held till the test gives it.
function heldAnswer(deps: { fetchImages: Mock }): (answer: CanvasImagesResponse) => Promise<void> {
  let give: (answer: CanvasImagesResponse) => void = () => undefined;
  deps.fetchImages.mockImplementationOnce(
    () =>
      new Promise<CanvasImagesResponse>((resolve) => {
        give = resolve;
      }),
  );
  return async (answer) => {
    give(answer);
    await new Promise((resolve) => setTimeout(resolve));
  };
}

// Another canvas opened in the same pane.
function openOther(pane: { setInput: CanvasPane["setInput"] }, content: string, images = BOTH) {
  const other = "other.canvas.html";
  return pane.setInput(
    { kind: "canvas", path: other },
    { isCurrent: () => true },
    { ...canvasFile(content, images), path: other },
  );
}

function fileDrag(pane: CanvasPane, files: File[], entry?: string, type = "drop") {
  const data = new Map<string, string>();
  const transfer = {
    files,
    get types() {
      return ["Files", ...data.keys()];
    },
    setData: (key: string, value: string) => data.set(key, value),
    getData: (key: string) => data.get(key) ?? "",
  } as unknown as DataTransfer;
  if (entry) writeEntryDrag(transfer, entry, "file");
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: transfer });
  pane.element.querySelector(".canvas-stage")?.dispatchEvent(event);
  noteDragInFlight(undefined);
  return event.defaultPrevented;
}

async function openLayers(layers: CanvasLayer[]): Promise<SetUp> {
  const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers }, PATH), BOTH);
  await setUp.open();
  return setUp;
}

const rowNamed = ({ pane }: SetUp, name: string) => {
  const row = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")].find(
    (each) => each.querySelector(".canvas-layer-name")?.textContent === name,
  );
  if (!row) throw new Error(`no row ${name}`);
  return row;
};

const selectedRow = ({ pane }: SetUp) =>
  pane.layers.element.querySelector('.canvas-layer-row[aria-selected="true"] .canvas-layer-name')?.textContent;

// A press and let go on the layer row at `index`, which selects its layer
// and gives the list the keys.
function pressRow(pane: Pick<CanvasPane, "layers">, index: number, keys: PointerEventInit = {}): void {
  pane.layers.element
    .querySelectorAll<HTMLElement>(".canvas-layer-row")
    [index]?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true, ...keys }));
  window.dispatchEvent(new PointerEvent("pointerup", keys));
}

// The open color picker's hex field: typed into, it previews a color; left,
// it picks it.
function pickerHex(): HTMLInputElement {
  const hex = [...document.querySelectorAll<HTMLInputElement>(".color-picker-hex")].at(-1);
  if (!hex) throw new Error("no color picker");
  return hex;
}

function typeHex(value: string, settle = false): void {
  const hex = pickerHex();
  hex.value = value;
  hex.dispatchEvent(new Event("input", { bubbles: true }));
  if (settle) hex.dispatchEvent(new Event("change", { bubbles: true }));
}

function escapePicker(): void {
  pickerHex().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

// The lines of `after` that differ from `before`'s, which keep their count.
function changedLines(before: string, after: string): string[] {
  const old = before.split("\n");
  return after.split("\n").filter((line, index) => line !== old[index]);
}

function enter(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}

const heading = (pane: { controls?: HTMLElement }) =>
  pane.controls?.querySelector(".canvas-settings-type")?.textContent;

// The sections under the layer's settings, one for each of its adjustments
// and effects.
const partSections = (pane: { controls?: HTMLElement }) => [
  ...(pane.controls?.querySelectorAll<HTMLElement>(".canvas-part-section") ?? []),
];
const sectionNames = (pane: { controls?: HTMLElement }) =>
  partSections(pane).map((section) => section.getAttribute("aria-label"));

function sectionOf(pane: { controls?: HTMLElement }, name: string) {
  const element = partSections(pane).find((section) => section.getAttribute("aria-label") === name);
  if (!element) throw new Error(`no ${name} section`);
  const button = (of: string) =>
    element.querySelector<HTMLButtonElement>(`.canvas-part-head ${of}`) as HTMLButtonElement;
  return {
    element,
    head: element.querySelector<HTMLElement>(".canvas-part-head") as HTMLElement,
    toggle: button(".canvas-section-toggle"),
    eye: button(".canvas-layer-eye"),
  };
}

// The files Controls says the selected layer is drawn from.
const linkedFiles = (pane: { controls?: HTMLElement }) =>
  [...(pane.controls?.querySelectorAll(".canvas-linked-row") ?? [])].map((row) => [
    row.querySelector('[role="img"]')?.getAttribute("aria-label"),
    row.querySelector<HTMLElement>(".path-label")?.dataset.path,
  ]);

const numberField = (pane: { controls?: HTMLElement }, label: string) =>
  pane.controls?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);

// Types a number into the layer setting's box of that name and applies it.
function enterNumber(pane: { controls?: HTMLElement }, label: string, value: string): void {
  const input = numberField(pane, label);
  if (!input) throw new Error(`no ${label}`);
  enter(input, value);
}

// A press on one of the settings, let go again.
function pressSetting(target: Element | null | undefined): void {
  if (!target) throw new Error("no setting to press");
  target.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
  window.dispatchEvent(new PointerEvent("pointerup"));
}

describe("an open canvas", () => {
  it("hands out its list of layers and what the list's heading holds, its controls the settings alone", async () => {
    const { open, pane, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    const none = pane.layers.element.querySelector<HTMLElement>(".section-message");
    await open();
    expect(rows()).toHaveLength(2);
    expect(none?.hidden).toBe(true);
    expect(pane.layers.actions.querySelector(".canvas-layers-add")).not.toBeNull();
    expect([...(pane.controls?.children ?? [])].map((part) => part.className)).toEqual(["canvas-layer-settings"]);
    await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [] }, PATH));
    expect([rows(), none?.hidden, none?.textContent]).toEqual([[], false, "No layers yet."]);
  });

  it("draws each layer with its own style, top first, its image as a still under its version", async () => {
    const { open, pane, stage, rows, marks, info, group, deps } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();

    expect(stage().map((item) => item.dataset.name)).toEqual(["Top", "Under"]);
    expect(stage()[0].getAttribute("style")).toBe("left: 1px; top: 1px; opacity: 0.8; z-index: 2");
    expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/top.png", "t1"));
    expect(rows()).toEqual([
      ["Top", ""],
      ["Under", ""],
    ]);
    expect(marks()).toEqual(["Opacity: 80%", undefined]);
    expect(info()).toEqual([
      ["Dimensions", "4 × 4px (1:1)"],
      ["Layers", "2 images"],
      ["Linked", "2 files"],
    ]);
    expect(group.reportReadout).toHaveBeenLastCalledWith(
      "2 layers · 4 × 4",
      expect.objectContaining({ label: "Canvas size" }),
    );
    expect(deps.noteRevision).toHaveBeenCalledWith(PATH, "r1");
    expect(pane.canEdit()).toBe(true);
  });

  it("opens on the copy still queued for it, not the fetch, and builds the next change on that", async () => {
    const { open, pane, deps, stage, saved } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    const queued = newCanvasHtml({ width: 4, height: 4, layers: [UNDER] }, PATH);
    noteDocumentLock(PATH, "unreadable");
    deps.pendingContent.mockImplementation((path) => (path === PATH ? queued : undefined));
    await open();

    expect(documentLockOf(PATH)).toBeUndefined();
    expect(stage().map((item) => item.dataset.name)).toEqual(["Under"]);
    expect(deps.noteRevision).not.toHaveBeenCalled();
    const opacity = pane.controls?.querySelector<HTMLInputElement>(
      '.canvas-layer-strip input[type="text"][aria-label="Opacity"]',
    );
    if (!opacity) throw new Error("no opacity field");
    opacity.value = "50";
    opacity.dispatchEvent(new Event("input"));
    opacity.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(saved()).toContain('data-name="Under"');
    expect(saved()).toContain('data-opacity="0.5"');
    expect(saved()).not.toContain('data-name="Top"');
  });

  it("holds a coordinate typed past the safe integers to the last of them", async () => {
    const { open, pane, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    enterNumber(pane, "X", "1e21");

    expect(saved()).toContain(`data-name="Top" data-src="art/top.png" data-x="${Number.MAX_SAFE_INTEGER}"`);
  });

  it("saves no change that would write the file unreadable", async () => {
    const { open, pane, deps, group } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    // Past the box's bound, as a field that let one through would be.
    vi.spyOn(Math, "min").mockImplementationOnce((_bound, typed) => typed);
    enterNumber(pane, "X", "1e21");

    expect(deps.scheduleSave).not.toHaveBeenCalled();
    expect(group.announce).toHaveBeenCalledWith(expect.stringMatching(/^That change can't be saved: .*data-x/));
    expect(pane.canEdit()).toBe(true);
    expect(pane.controls?.querySelector<HTMLInputElement>('input[aria-label="X"]')?.value).toBe("1");
  });

  it("finds the files a queued copy links that the fetch didn't", async () => {
    const added = layer({ name: "Added", src: "art/added.png" });
    const { open, deps, stage, replaceImages } = setup(newCanvasHtml({ width: 4, height: 4, layers: [UNDER] }, PATH), {
      "art/under.png": BOTH["art/under.png"],
    });
    replaceImages({ ...BOTH, "art/added.png": { path: "art/added.png", version: "a1" } });
    deps.pendingContent.mockReturnValue(newCanvasHtml({ width: 4, height: 4, layers: [added, UNDER] }, PATH));
    await open();

    await vi.waitFor(() =>
      expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/added.png", "a1")),
    );
  });

  it("saves an opacity change as that layer's data-opacity and style alone, and its label puts back 100%", async () => {
    const content = newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH);
    const { open, pane, saved, stage } = setup(content, BOTH);
    await open();
    const opacity = pane.controls?.querySelector<HTMLInputElement>(
      '.canvas-layer-strip input[type="text"][aria-label="Opacity"]',
    );
    if (!opacity) throw new Error("no opacity field");
    expect(opacity.value).toBe("80%");

    opacity.value = "50";
    opacity.dispatchEvent(new Event("input"));
    expect(stage()[0].getAttribute("style")).toContain("opacity: 0.8");
    expect(saved()).toBeUndefined();

    opacity.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const after = saved() ?? "";
    expect(changedLines(flatTags(content), after)).toEqual([
      '    <li data-name="Top" data-src="art/top.png" data-x="1" data-y="1" data-opacity="0.5" style="left: 1px; top: 1px; opacity: 0.5; z-index: 2"><img src="art/top.png" alt=""></li>',
    ]);

    const strip = pane.controls?.querySelector(".canvas-layer-strip");
    const track = strip?.querySelector<HTMLInputElement>('input[type="range"][aria-label="Opacity"]');
    if (!track) throw new Error("no opacity slider");
    expect(track.value).toBe("50");
    expect(strip?.querySelector(".number-box-chevron")).toBeNull();
    track.value = "30";
    track.dispatchEvent(new Event("input"));
    expect(opacity.value).toBe("30%");
    expect(stage()[0].getAttribute("style")).toContain("opacity: 0.3");
    expect(saved()).toBe(after);
    track.dispatchEvent(new Event("change"));
    expect(saved()).toContain('data-opacity="0.3"');
    strip?.querySelector(".field-mark")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(track.value).toBe("100");
    expect(opacity.value).toBe("100%");
    expect(saved()).toContain('data-opacity="1" style="left: 1px; top: 1px; z-index: 2"');
  });

  it("zooms the canvas while dragging the icon and resets on double click without editing the file", async () => {
    const { open, pane, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, PATH), BOTH);
    await open();
    const mark = pane.element.querySelector(".zoom-controls .field-mark") as HTMLElement;
    const viewport = pane.element.querySelector(".canvas-viewport") as HTMLElement;
    const scale = () => Number(viewport.style.getPropertyValue("--canvas-zoom"));
    mark.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, clientX: 100 }));
    mark.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, bubbles: true, clientX: 200 }));
    expect(scale()).toBe(2);
    mark.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true, clientX: 200 }));
    mark.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(scale()).toBe(1);
    expect(saved()).toBeUndefined();
    pane.dispose();
  });

  it("moves a dragged row, restacking the layers", async () => {
    const { open, pane, saved, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const list = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    for (const [index, row] of list.entries()) {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 200, 40));
    }
    const pointer = (type: string, target: EventTarget, clientY: number) =>
      target.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientY }));

    pointer("pointerdown", list[0], 20);
    pointer("pointermove", window, 100);
    pointer("pointerup", window, 100);

    expect(rows().map(([name]) => name)).toEqual(["Under", "Top"]);
    const after = saved() ?? "";
    expect(after.indexOf('data-name="Under"')).toBeLessThan(after.indexOf('data-name="Top"'));
    expect(after).toContain('data-name="Under" data-src="art/under.png" style="left: 0px; top: 0px; z-index: 2"');
  });

  it("drops a row dragged on one canvas nowhere once another opens", async () => {
    const { open, pane, deps, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const list = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    for (const [index, row] of list.entries()) {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 200, 40));
    }
    const pointer = (type: string, target: EventTarget, clientY: number) =>
      target.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientY }));

    pointer("pointerdown", list[0], 20);
    pointer("pointermove", window, 100);
    await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, "other.canvas.html"));
    pointer("pointerup", window, 100);

    expect(rows().map(([name]) => name)).toEqual(["Top", "Under"]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("lets a cancelled row drag go without moving or selecting", async () => {
    const { open, pane, deps, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const list = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    for (const [index, row] of list.entries()) {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 200, 40));
    }
    const pointer = (type: string, target: EventTarget, clientY: number) =>
      target.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientY }));

    pointer("pointerdown", list[0], 20);
    pointer("pointermove", window, 100);
    pointer("pointercancel", window, 100);
    pointer("pointerup", window, 100);

    expect(rows().map(([name]) => name)).toEqual(["Top", "Under"]);
    expect(pane.layers.element.querySelector(".canvas-layer-row.dragging")).toBeNull();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("reads a file that isn't a canvas as one it can't open, and edits nothing", async () => {
    const { open, pane, group, deps } = setup("<p>Not a canvas</p>");
    await open();
    expect(deps.reportProblems).toHaveBeenCalledWith(PATH, ["This file isn't a canvas Pragma can read."]);
    expect(pane.isOpen()).toBe(false);
    expect(pane.controls?.hasAttribute("data-empty")).toBe(true);
    expect(group.reportReadout).toHaveBeenLastCalledWith("");
  });
});

describe("a canvas still loading", () => {
  const content = newCanvasHtml({ width: 100, height: 80, layers: [OVER, BENEATH] }, PATH);

  // Holds each picture until the test lets it in, or fails it.
  function heldPictures() {
    const held: PromiseWithResolvers<void>[] = [];
    HTMLImageElement.prototype.decode = () => {
      const picture = Promise.withResolvers<void>();
      held.push(picture);
      return picture.promise;
    };
    onTestFinished(() => void Reflect.deleteProperty(HTMLImageElement.prototype, "decode"));
    return held;
  }

  const stageOf = (pane: CanvasPane) => pane.element.querySelector(".canvas-stage") as HTMLElement;
  const toolsOf = (pane: CanvasPane) => pane.toolbarBelow as HTMLElement;
  const listOf = (pane: CanvasPane) => pane.layers.element.querySelector(".canvas-layer-list") as HTMLElement;

  // The `index`th image on the stage arrives, `width` by `height`.
  function land({ stage }: SetUp, index: number, width: number, height: number): void {
    const img = stage()[index].querySelector("img") as HTMLImageElement;
    Object.defineProperty(img, "naturalWidth", { value: width });
    Object.defineProperty(img, "naturalHeight", { value: height });
    img.dispatchEvent(new Event("load"));
  }

  // A drag of the top layer, Delete and an image dropped in.
  function tryEdits({ pane, stage }: SetUp): void {
    const at = { pointerId: 1, button: 0, bubbles: true, clientX: 10, clientY: 10 };
    stage()[0].dispatchEvent(new PointerEvent("pointerdown", at));
    window.dispatchEvent(new PointerEvent("pointermove", { ...at, clientX: 30 }));
    window.dispatchEvent(new PointerEvent("pointerup", { ...at, clientX: 30 }));
    stageOf(pane).focus();
    pane.keyEdit("delete");
    fileDrag(pane, [], "art/under.png");
  }

  it("takes no edit on the stage until every picture is in, then takes them all", async () => {
    const pictures = heldPictures();
    const setUp = setup(content, BOTH);
    const { open, pane, deps, rows } = setUp;
    await open();
    expect([pane.isLoading(), pane.canEdit(), pane.isOpen()]).toEqual([true, false, true]);
    expect(toolsOf(pane).inert).toBe(true);
    tryEdits(setUp);
    pictures[0].resolve();
    await canvasLoaded(pane);
    tryEdits(setUp);
    expect(pane.isLoading()).toBe(true);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(2);

    pictures[1].resolve();
    await canvasLoaded(pane);
    expect([pane.isLoading(), pane.canEdit()]).toEqual([false, true]);
    expect(toolsOf(pane).inert).toBe(false);
    stageOf(pane).focus();
    pane.keyEdit("delete");
    expect(rows()).toHaveLength(1);
  });

  it("takes edits from the Layers list and the settings throughout", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    heldPictures();
    const setUp = setup(content, BOTH);
    const { open, pane, rows, saved } = setUp;
    await open();
    await vi.advanceTimersByTimeAsync(1000);
    const panels = [pane.controls as HTMLElement, pane.layers.element, pane.layers.actions];
    expect(toolsOf(pane).classList.contains("is-muted")).toBe(true);
    expect(panels.map((part) => part.inert || part.classList.contains("is-muted"))).toEqual([false, false, false]);

    pressRow(pane, 1);
    expect(selectedRow(setUp)).toBe("Beneath");
    pane.keyEdit("delete");
    expect(rows()).toHaveLength(1);
    stageOf(pane).focus();
    expect(pane.canKeyEdit("undo")).toBe(false);
    listOf(pane).focus();
    pane.keyEdit("undo");
    expect(rows()).toHaveLength(2);

    const x = numberField(pane, "X") as HTMLInputElement;
    x.focus();
    x.value = "7";
    x.dispatchEvent(new Event("input"));
    x.blur();
    expect(saved()).toContain('data-name="Beneath" data-src="art/under.png" data-x="7"');
    expect(pane.isLoading()).toBe(true);
  });

  it("adds text from the Layers list without typing on the stage", async () => {
    heldPictures();
    const setUp = setup(content, BOTH);
    const { open, pane } = setUp;
    await open();
    pane.addText();
    expect(selectedRow(setUp)).toBe("Text");
    expect(pane.element.querySelector(".editing")).toBeNull();
  });

  it("keeps a value being set in the settings as a picture lands, and redraws them once it is left", async () => {
    const pictures = heldPictures();
    const layers = [{ ...OVER, width: undefined, height: undefined }, BENEATH];
    const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers }, PATH), BOTH);
    const { open, pane, stage, deps } = setUp;
    await open();
    const x = numberField(pane, "X") as HTMLInputElement;
    x.focus();
    x.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    const [typed, drawn] = [x.value, stage()[0].style.left];
    expect(drawn).toBe(`${typed}px`);
    land(setUp, 0, 80, 40);
    for (const picture of pictures) picture.resolve();
    await canvasLoaded(pane);
    expect(pane.isLoading()).toBe(false);
    expect([numberField(pane, "X") === x, x.value, stage()[0].style.left]).toEqual([true, typed, drawn]);
    expect(numberField(pane, "Layer width (%)")?.disabled).toBe(true);

    x.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    x.blur();
    await vi.waitFor(() => expect(numberField(pane, "Layer width (%)")?.disabled).toBe(false));
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("places a fitted image where X says, its own size landing between the preview and Enter", async () => {
    const pictures = heldPictures();
    // Fitted by the size saved with it, its left edge is at 10; by its own, 0.
    const fitted = { ...OVER, x: 0, y: 0, width: 40, height: 40, replacementFit: "fit" as const };
    const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers: [fitted] }, PATH), BOTH);
    const { open, pane, stage } = setUp;
    await open();
    const x = numberField(pane, "X") as HTMLInputElement;
    x.focus();
    x.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect([x.value, stage()[0].style.left]).toEqual(["11", "11px"]);
    land(setUp, 0, 80, 40);
    pictures[0].resolve();
    await canvasLoaded(pane);
    // The preview, one pixel right of the edge the image has now.
    expect([x.value, stage()[0].style.left]).toEqual(["11", "1px"]);
    x.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect([numberField(pane, "X")?.value, stage()[0].style.left]).toEqual(["11", "11px"]);
  });

  it("keeps a layer's name being typed as a picture lands", async () => {
    const pictures = heldPictures();
    const layers = [{ ...OVER, replacementFit: "fit" as const }, BENEATH];
    const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers }, PATH), BOTH);
    const { open, pane, rows } = setUp;
    await open();
    listOf(pane).focus();
    listOf(pane).dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    const name = pane.layers.element.querySelector(".canvas-layer-rename") as HTMLInputElement;
    name.value = "Half";
    land(setUp, 0, 80, 40);
    for (const picture of pictures) picture.resolve();
    await canvasLoaded(pane);
    expect([name.isConnected, name.value]).toEqual([true, "Half"]);
    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(rows()[0][0]).toBe("Half");
  });

  it("redraws no control under a press until it is released", async () => {
    const pictures = heldPictures();
    const setUp = setup(content, BOTH);
    const { open, pane } = setUp;
    await open();
    const x = numberField(pane, "X") as HTMLInputElement;
    x.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    land(setUp, 0, 80, 40);
    for (const picture of pictures) picture.resolve();
    await canvasLoaded(pane);
    // Its size in percent waits for the image's own.
    expect(numberField(pane, "Layer width (%)")?.disabled).toBe(true);
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    await vi.waitFor(() => expect(numberField(pane, "Layer width (%)")?.disabled).toBe(false));
  });

  it("fits an infinite canvas to an early edit once it knows every size, as one step to undo", async () => {
    const pictures = heldPictures();
    const layers = [
      { ...OVER, x: 0, y: 0, width: 20, height: 10 },
      { ...BENEATH, x: 0, y: 0, width: undefined, height: undefined },
    ];
    const infinite = newCanvasHtml({ width: 100, height: 80, layers, infinite: true }, PATH);
    const setUp = setup(infinite, BOTH);
    const { open, pane, rows, saved, deps } = setUp;
    await open();
    listOf(pane).focus();
    pane.keyEdit("delete");
    expect(rows()).toHaveLength(1);
    expect(saved()).toContain('data-width="100" data-height="80"');
    // Another action, which would open a step of its own.
    pressRow(pane, 0);
    land(setUp, 0, 60, 40);
    for (const picture of pictures) picture.resolve();
    await canvasLoaded(pane);
    expect(saved()).toContain('data-width="60" data-height="40"');
    pane.keyEdit("undo");
    expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).toBe(infinite);
    expect(pane.canKeyEdit("undo")).toBe(false);
  });

  it("never fits an infinite canvas nobody edited", async () => {
    const pictures = heldPictures();
    const layers = [{ ...OVER, x: 0, y: 0, width: undefined, height: undefined }];
    const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers, infinite: true }, PATH), BOTH);
    const { open, pane, deps } = setUp;
    await open();
    land(setUp, 0, 60, 40);
    pictures[0].resolve();
    await canvasLoaded(pane);
    expect(pane.isLoading()).toBe(false);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("moves and turns no image whose linked mask can't follow until its size is in", async () => {
    const pictures = heldPictures();
    const mask = { src: "art/mask.png", x: 0, y: 0, width: 10, height: 10 };
    const unsized = { ...OVER, width: undefined, height: undefined };
    const fields = (pane: CanvasPane) => ["X", "Y", "Rotation"].map((name) => numberField(pane, name)?.disabled);
    const images = { ...BOTH, "art/mask.png": { path: "art/mask.png", version: "m1" } };
    const page = (layer: CanvasLayer) => newCanvasHtml({ width: 100, height: 80, layers: [layer] }, PATH);

    const free = setup(page({ ...unsized, mask: { ...mask, unlinked: true } }), images);
    await free.open();
    expect(fields(free.pane)).toEqual([false, false, false]);

    pictures.length = 0;
    const linked = setup(page({ ...unsized, mask }), images);
    await linked.open();
    expect(fields(linked.pane)).toEqual([true, true, true]);
    land(linked, 0, 60, 40);
    for (const picture of pictures) picture.resolve();
    for (const image of linked.pane.element.querySelectorAll("image")) image.dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(fields(linked.pane)).toEqual([false, false, false]));
  });

  it("picks no layer by a click and starts no tool", async () => {
    heldPictures();
    const setUp = setup(content, BOTH);
    const { open, pane, deps } = setUp;
    await open();
    const at = { pointerId: 1, button: 0, bubbles: true, clientX: 50, clientY: 50 };
    stageOf(pane).dispatchEvent(new MouseEvent("click", at));
    expect(selectedRow(setUp)).toBe("Over");
    // A path is a layer from its second point.
    for (const tool of ["shape", "pen", "pen"] as const) {
      pane.pickTool(tool);
      stageOf(pane).dispatchEvent(new PointerEvent("pointerdown", at));
      window.dispatchEvent(new PointerEvent("pointermove", { ...at, clientX: 90, clientY: 90 }));
      window.dispatchEvent(new PointerEvent("pointerup", { ...at, clientX: 90, clientY: 90 }));
    }
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  // A press near a line takes the line and holds the pan back.
  it("still pans from a press near a line", async () => {
    heldPictures();
    const line = { kind: "shape", shape: "line", name: "Line", x: 60, y: 60, width: 30, height: 1, opacity: 1 };
    const layers = [{ ...line, color: "#000000" } as CanvasShapeLayer, OVER];
    const { open, pane } = setup(newCanvasHtml({ width: 100, height: 80, layers }, PATH), BOTH);
    const near = () => {
      const at = { pointerId: 1, button: 0, bubbles: true, clientX: 70, clientY: 62 };
      stageOf(pane).dispatchEvent(new PointerEvent("pointerdown", at));
      window.dispatchEvent(new PointerEvent("pointerup", at));
      return stageOf(pane).classList.contains("nopan");
    };
    await open();
    expect([pane.isLoading(), near()]).toEqual([true, false]);
    pane.clearInput();
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    await open();
    expect([pane.isLoading(), near()]).toEqual([false, true]);
  });

  it("counts a picture that can't be read as in, and waits for no hidden layer's", async () => {
    const pictures = heldPictures();
    const layers = [OVER, { ...BENEATH, hidden: true }];
    const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers }, PATH), BOTH);
    const { open, pane, stage } = setUp;
    await open();
    expect(pictures).toHaveLength(1);
    expect(stage()[1].querySelector("img")).toBeNull();
    const thumb = pane.layers.element.querySelectorAll<HTMLImageElement>(".canvas-layer-thumb img")[1];
    expect([thumb.loading, thumb.fetchPriority]).toEqual(["lazy", "low"]);
    pictures[0].reject(new Error("broken"));
    await canvasLoaded(pane);
    expect(pane.canEdit()).toBe(true);
    rowNamed(setUp, "Beneath").querySelector<HTMLButtonElement>(".canvas-layer-eye")?.click();
    expect(stage()[1].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/under.png", "u1"));
  });

  it("places a burst of fitted images together before releasing the canvas", async () => {
    const pictures = heldPictures();
    const layers = [OVER, BENEATH].map((image) => ({ ...image, replacementFit: "fit" as const }));
    const { open, pane, stage } = setup(newCanvasHtml({ width: 100, height: 80, layers }, PATH), BOTH);
    await open();
    const box = stage()[0].parentElement as HTMLElement;
    const redraw = vi.spyOn(box, "replaceChildren");
    for (const item of stage()) {
      const img = item.querySelector("img") as HTMLImageElement;
      Object.defineProperty(img, "naturalWidth", { value: 80 });
      Object.defineProperty(img, "naturalHeight", { value: 40 });
      img.dispatchEvent(new Event("load"));
    }
    expect(redraw).not.toHaveBeenCalled();
    for (const picture of pictures) picture.resolve();
    await canvasLoaded(pane);
    expect(pane.canEdit()).toBe(true);
    expect(redraw).toHaveBeenCalledOnce();
    expect(stage().map((item) => item.querySelector("img")?.height)).toEqual([50, 50]);
  });

  it("learns a hidden image's native size when selected for editing", async () => {
    const { pane, stage } = await openLayers([OVER, { ...UNDER, hidden: true }]);
    expect(stage()[1].querySelector("img")).toBeNull();
    pressRow(pane, 1);
    const img = stage()[1].querySelector("img") as HTMLImageElement;
    Object.defineProperty(img, "naturalWidth", { value: 80 });
    Object.defineProperty(img, "naturalHeight", { value: 40 });
    img.dispatchEvent(new Event("load"));
    expect(numberField(pane, "Layer width (%)")?.disabled).toBe(false);
    expect(stage()[1].style.visibility).toBe("hidden");
  });

  it("is held as it opens, never by a picture that changes under it", async () => {
    const pictures = heldPictures();
    const { open, pane, stage, replaceImages } = setup(content, BOTH);
    await open();
    for (const picture of pictures) picture.resolve();
    await canvasLoaded(pane);
    replaceImages({ ...BOTH, "art/top.png": { path: "art/top.png", version: "t2" } });
    pane.spaceChanged?.();
    await vi.waitFor(() => expect(stage()[0].querySelector("img")?.src).toContain("t2"));
    expect(pane.canEdit()).toBe(true);
  });

  it("lets go of the tools when its tab goes", async () => {
    heldPictures();
    const { open, pane } = setup(content, BOTH);
    await open();
    pane.clearInput();
    expect([pane.isLoading(), toolsOf(pane).inert]).toEqual([false, false]);
  });
});

// jsdom draws no HTML in a canvas and has no GPU: these stand in for a
// browser that does both.
async function inDrawingBrowser(run: () => Promise<void>): Promise<void> {
  const prototype = HTMLCanvasElement.prototype as HTMLCanvasElement & { requestPaint?: () => void };
  const context = globalThis as { CanvasRenderingContext2D?: unknown };
  const hadContext = "CanvasRenderingContext2D" in context;
  context.CanvasRenderingContext2D ??= class {};
  const drawing = (context.CanvasRenderingContext2D as { prototype: Record<string, unknown> }).prototype;
  drawing.drawElementImage = () => undefined;
  prototype.requestPaint = vi.fn();
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return { getExtension: () => null };
      }
    },
  );
  try {
    await run();
  } finally {
    delete drawing.drawElementImage;
    delete prototype.requestPaint;
    if (!hadContext) delete context.CanvasRenderingContext2D;
  }
}

const MARK: CanvasLayer = {
  kind: "shape",
  shape: "rectangle",
  name: "Mark",
  color: "#123456",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  opacity: 1,
};

describe("Pixel view", () => {
  const content = newCanvasHtml({ width: 100, height: 80, layers: [MARK, TOP] }, PATH);
  const film: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Film",
    filter: "film",
    film: DEFAULT_FILM,
    opacity: 1,
  };
  const toggle = (pane: CanvasPane) =>
    pane.element.querySelector('.zoom-controls button[aria-label="Pixel view"]') as HTMLButtonElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("URL", { createObjectURL: () => "blob:picture", revokeObjectURL: vi.fn() });
    HTMLImageElement.prototype.decode = vi.fn(async () => {});
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    vi.useRealTimers();
  });

  it("keeps a rotated SVG and a bitmap live even when fitting the canvas zooms past 200%", async () => {
    const size = { width: 48, height: 32 };
    const logo = layer({ name: "Logo", src: "art/mark.svg", ...size, rotation: 45 });
    const { open, pane, deps } = setup(newCanvasHtml({ width: 100, height: 80, layers: [logo, UNDER] }, PATH), {
      ...BOTH,
      [logo.src]: { path: logo.src, version: "1", size },
    });
    const stage = pane.element.querySelector(".canvas-stage") as HTMLElement;
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
    await open();
    await vi.runAllTimersAsync();
    const zoom = pane.element.querySelector('input[aria-label="Zoom"]') as HTMLInputElement;
    expect(Number.parseInt(zoom.value, 10)).toBeGreaterThan(200);
    expect(toggle(pane).getAttribute("aria-pressed")).toBe("false");
    expect(deps.fetchPicture).not.toHaveBeenCalled();
    pane.dispose();
  });

  it("shows the saved pixels of a shape over an image on demand without editing it", async () => {
    const { open, pane, deps } = setup(content, BOTH);
    await open();
    const button = toggle(pane);
    expect(button.dataset.tooltip).toBe("Turn on pixel view");
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("Pixel view");
    expect(button.dataset.tooltip).toBe("Turn off pixel view");
    await vi.runAllTimersAsync();
    expect(deps.fetchPicture).toHaveBeenCalledWith(PATH, "r1");
    expect(pane.element.querySelector(".canvas-proof")).not.toBeNull();
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.dataset.tooltip).toBe("Turn on pixel view");
    expect(pane.element.querySelector(".canvas-proof")).toBeNull();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    pane.dispose();
  });

  it("keeps the saved pixels through view changes where Film reduces the picture", async () => {
    await inDrawingBrowser(async () => {
      const canvas = newCanvasHtml({ width: 8193, height: 64, layers: [film, OVER] }, PATH);
      const { open, pane, deps } = setup(canvas, BOTH);
      const proof = () => pane.element.querySelector(".canvas-proof");
      await open();
      await vi.runAllTimersAsync();
      const shown = proof();
      expect(shown).not.toBeNull();
      expect(toggle(pane).getAttribute("aria-pressed")).toBe("false");
      toggle(pane).click();
      toggle(pane).click();
      const compare = document.querySelector(".canvas-layers-compare") as HTMLButtonElement;
      compare.click();
      expect(pane.element.querySelector(".canvas-original .canvas-proof")).toBeNull();
      expect(proof()).toBe(shown);
      compare.click();
      pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-row .canvas-layer-eye")?.click();
      expect(proof()).toBeNull();
      await vi.runAllTimersAsync();
      expect(deps.fetchPicture).toHaveBeenCalledTimes(1);
      pane.dispose();
    });
  });

  const zoomTo = async (pane: CanvasPane, percent: number) => {
    const zoom = pane.element.querySelector('input[aria-label="Zoom"]') as HTMLInputElement;
    zoom.value = String(percent);
    zoom.dispatchEvent(new Event("input", { bubbles: true }));
    zoom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.runAllTimersAsync();
    const viewport = pane.element.querySelector<HTMLElement>(".canvas-viewport");
    expect(viewport?.style.getPropertyValue("--canvas-zoom")).toBe(String(percent / 100));
  };

  it("leaves native images live in either view, ignoring hidden vectors", async () => {
    vi.stubGlobal("devicePixelRatio", 1.5);
    const canvas = newCanvasHtml({ width: 100, height: 80, layers: [{ ...MARK, hidden: true }, TOP] }, PATH);
    const { open, pane, deps } = setup(canvas, BOTH);
    await open();
    for (const percent of [100, 101, 400, 50]) {
      await zoomTo(pane, percent);
      expect(!!pane.element.querySelector(".canvas-viewport-pixels")).toBe(percent > 100);
      toggle(pane).click();
      await vi.runAllTimersAsync();
      expect(!!pane.element.querySelector(".canvas-viewport-pixels")).toBe(percent > 100);
    }
    expect(deps.fetchPicture).not.toHaveBeenCalled();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    pane.dispose();
  });

  it("shows the saved pixels of any canvas with Film at rest, at every zoom, but both sides live in a comparison", async () => {
    await inDrawingBrowser(async () => {
      const canvas = newCanvasHtml({ width: 100, height: 80, layers: [film, OVER] }, PATH);
      const { open, pane, deps } = setup(canvas, BOTH);
      const proof = () => pane.element.querySelector(".canvas-proof");
      await open();
      await vi.runAllTimersAsync();
      const shown = proof();
      expect(shown).not.toBeNull();
      expect(toggle(pane).getAttribute("aria-pressed")).toBe("false");
      await zoomTo(pane, 50);
      await zoomTo(pane, 800);
      expect(proof()).toBe(shown);
      const compare = document.querySelector(".canvas-layers-compare") as HTMLButtonElement;
      compare.click();
      await vi.runAllTimersAsync();
      expect(proof()).toBeNull();
      compare.click();
      await vi.runAllTimersAsync();
      expect(proof()).not.toBeNull();
      expect(deps.scheduleSave).not.toHaveBeenCalled();
      pane.dispose();
    });
  });

  it("keeps a layer above the Film live once a canvas pixel spans more than a screen's", async () => {
    await inDrawingBrowser(async () => {
      const canvas = newCanvasHtml({ width: 100, height: 80, layers: [MARK, film, OVER] }, PATH);
      const { open, pane } = setup(canvas, BOTH);
      const shown = () => pane.element.querySelector(".canvas-proof") !== null;
      await open();
      await zoomTo(pane, 99);
      expect(shown()).toBe(true);
      await zoomTo(pane, 101);
      expect(shown()).toBe(false);
      await zoomTo(pane, 60);
      expect(shown()).toBe(true);
      vi.stubGlobal("devicePixelRatio", 2);
      await zoomTo(pane, 51);
      expect(shown()).toBe(false);
      await zoomTo(pane, 50);
      expect(shown()).toBe(true);
      pane.dispose();
    });
  });

  it("keeps the live Film preview if the full picture fails, without retrying or switching views", async () => {
    await inDrawingBrowser(async () => {
      const canvas = newCanvasHtml({ width: 3000, height: 2000, layers: [film, OVER] }, PATH);
      const { open, pane, deps, group } = setup(canvas, BOTH);
      deps.fetchPicture.mockRejectedValue(new Error("Can't render"));
      await open();
      await vi.advanceTimersByTimeAsync(1000);
      expect(deps.fetchPicture).toHaveBeenCalledTimes(1);
      expect(pane.element.querySelector(".canvas-proof")).toBeNull();
      expect(pane.element.querySelector(".canvas-film-layer")).not.toBeNull();
      expect(group.announce).not.toHaveBeenCalled();
      toggle(pane).click();
      await vi.advanceTimersByTimeAsync(1000);
      expect(deps.fetchPicture).toHaveBeenCalledTimes(2);
      expect(toggle(pane).getAttribute("aria-pressed")).toBe("false");
      expect(group.announce).toHaveBeenCalledWith(expect.stringContaining("Pixel view"));
      pane.dispose();
    });
  });

  it("restores detail after a save finishes during a click without a drag", async () => {
    await inDrawingBrowser(async () => {
      const canvas = newCanvasHtml({ width: 3000, height: 2000, layers: [{ ...film, hidden: true }, OVER] }, PATH);
      const { open, pane, stage, deps } = setup(canvas, BOTH);
      await open();
      deps.settledRevision.mockReturnValue(undefined);
      pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-row .canvas-layer-eye")?.click();
      await vi.runAllTimersAsync();
      const at = { bubbles: true, button: 0, clientX: 1, clientY: 1 };
      stage()[1].dispatchEvent(new PointerEvent("pointerdown", at));
      deps.settledRevision.mockReturnValue("r2");
      deps.scheduleSave.mock.calls[0][2]();
      await vi.runAllTimersAsync();
      expect(deps.fetchPicture).not.toHaveBeenCalled();
      window.dispatchEvent(new PointerEvent("pointerup", at));
      await vi.runAllTimersAsync();
      expect(deps.fetchPicture).toHaveBeenCalledWith(PATH, "r2");
      pane.dispose();
    });
  });

  it("keeps the choice across a refresh and resets it when the canvas changes or closes", async () => {
    const { open, pane } = setup(content, BOTH);
    await open();
    toggle(pane).click();
    await open();
    expect(toggle(pane).getAttribute("aria-pressed")).toBe("true");
    await openOther(pane, content);
    expect(toggle(pane).getAttribute("aria-pressed")).toBe("false");
    toggle(pane).click();
    pane.clearInput();
    expect(toggle(pane).getAttribute("aria-pressed")).toBe("false");
    pane.dispose();
  });

  it("goes back to Vector view and announces a failed Pixel view", async () => {
    const { open, pane, deps, group } = setup(content, BOTH);
    deps.fetchPicture.mockRejectedValueOnce(new Error("Can't render"));
    await open();
    toggle(pane).click();
    await vi.runAllTimersAsync();
    expect(toggle(pane).getAttribute("aria-pressed")).toBe("false");
    expect(group.announce).toHaveBeenCalledWith(expect.stringContaining("Pixel view"));
    pane.dispose();
  });
});

describe("Compare", () => {
  const LOOKED = layer({
    ...{ name: "Under", src: "art/under.png" },
    adjustments: [
      { filter: "grayscale", amount: 100 },
      { filter: "invert", amount: 100 },
    ] as LayerAdjustment[],
  });
  const page = (...layers: CanvasLayer[]) => newCanvasHtml({ width: 100, height: 80, layers }, PATH);

  async function compared(content: string) {
    const all = setup(content, BOTH);
    const { pane, open } = all;
    const find = <T extends HTMLElement>(selector: string) => pane.element.querySelector<T>(selector);
    const names = (side: string) =>
      [...pane.element.querySelectorAll<HTMLElement>(`${side} > .canvas-box > li`)].map((item) => item.dataset.name);
    vi.spyOn(find(".canvas-stage") as HTMLElement, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 600, 400),
    );
    await open();
    const button = document.querySelector(".canvas-layers-compare") as HTMLButtonElement;
    const pick = (selector: string, index = 0) => {
      const row = pane.layers.element.querySelectorAll(selector)[index];
      row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent("pointerup"));
    };
    return {
      ...{ ...all, button, pick },
      line: () => find(".canvas-compare-line") as HTMLElement,
      split: () => find(".canvas-viewport")?.classList.contains("canvas-viewport-split"),
      original: () => names(".canvas-original"),
      edited: () => names(".canvas-side:not(.canvas-original)"),
      style: () => find(".canvas-original li:last-child")?.getAttribute("style") ?? "",
    };
  }

  it("draws the canvas without the selected layer on the left, all of it on the right, and saves nothing", async () => {
    const { button, line, split, original, edited, pick, deps } = await compared(page(WARM, TOP, UNDER));
    expect([button.getAttribute("aria-label"), button.getAttribute("aria-pressed")]).toEqual(["Compare", "false"]);
    expect([split(), line().hidden, original()]).toEqual([false, true, []]);

    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect([split(), line().hidden]).toEqual([true, false]);
    expect(original()).toEqual(["Top", "Under"]);
    expect(edited()).toEqual(["Warm", "Top", "Under"]);

    pick(".canvas-layer-row", 1);
    expect(original()).toEqual(["Warm", "Under"]);

    button.click();
    expect([split(), line().hidden, original()]).toEqual([false, true, []]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("keeps a layer with adjustments and takes off the one selected, or all of them", async () => {
    const { button, original, pick, style } = await compared(page(LOOKED));
    button.click();
    expect(original()).toEqual(["Under"]);
    expect(style()).not.toContain("filter");

    pick(".canvas-layer-part", 1);
    expect(style()).toContain("grayscale");
    expect(style()).not.toContain("invert");
  });

  it("names the original on the left, and what is selected on the right", async () => {
    const { button, pick, pane } = await compared(page(WARM, LOOKED));
    const names = () => [...pane.element.querySelectorAll(".canvas-compare-label")].map((label) => label.textContent);
    button.click();
    expect(names()).toEqual(["Original", "Warm"]);
    pick(".canvas-layer-row", 1);
    expect(names()).toEqual(["Original", "Under"]);
    pick(".canvas-layer-part", 1);
    expect(names()).toEqual(["Original", "Invert"]);
  });

  it("goes on comparing what was picked while the settings of another part are used", async () => {
    const { button, pick, pane, original } = await compared(page(LOOKED, TOP));
    const picked = () => pane.layers.element.querySelector('[aria-selected="true"]')?.textContent;
    const name = () => pane.element.querySelector(".canvas-compare-label.is-after")?.textContent;
    button.click();
    pressSetting(numberField(pane, "Grayscale"));
    expect([name(), original()]).toEqual(["Under", ["Under", "Top"]]);
    pick(".canvas-layer-part", 1);
    pressSetting(numberField(pane, "Grayscale"));
    pressSetting(numberField(pane, "X"));
    expect([name(), picked()]).toEqual(["Invert", "Invert"]);
    button.click();
    pressSetting(numberField(pane, "Grayscale"));
    expect(picked()).toBe("Grayscale");
  });

  it("shows no line with nothing selected or a hidden layer, and stays on", async () => {
    const { button, split, pick, pane } = await compared(page(TOP, UNDER));
    button.click();
    const eye = () => pane.layers.element.querySelector<HTMLElement>(".canvas-layer-row .canvas-layer-eye");
    eye()?.click();
    expect([split(), button.getAttribute("aria-pressed")]).toEqual([false, "true"]);
    eye()?.click();
    expect(split()).toBe(true);
    pick(".canvas-layer-row", 1);
    expect(split()).toBe(true);
    const stage = pane.element.querySelector(".canvas-stage") as HTMLElement;
    stage.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 590, clientY: 390 }));
    expect([split(), button.getAttribute("aria-pressed")]).toEqual([false, "true"]);
  });

  it("leaves the original alone while the selected layer's own settings are dragged", async () => {
    const { button, original, pane, edited } = await compared(page(WARM, TOP, UNDER));
    button.click();
    const under = () => pane.element.querySelector(".canvas-original li:last-child");
    const before = under();
    const amount = pane.controls?.querySelector('input[aria-label="Sepia"]') as HTMLInputElement;
    amount.value = "80";
    amount.dispatchEvent(new Event("input", { bubbles: true }));
    expect(under()).toBe(before);
    expect([original(), edited()]).toEqual([
      ["Top", "Under"],
      ["Warm", "Top", "Under"],
    ]);
  });

  it("starts in the middle, follows a drag and the arrows, and starts again on another canvas", async () => {
    const { button, line, pane, group } = await compared(page(WARM, UNDER));
    button.click();
    const place = () =>
      pane.element.querySelector<HTMLElement>(".canvas-viewport")?.style.getPropertyValue("--canvas-compare");
    const at = () => Number(line().getAttribute("aria-valuenow"));
    expect(at()).toBe(50);

    line().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
    expect(at()).toBe(60);
    const was = place();
    const point = (type: string, clientX: number) =>
      new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX });
    line().dispatchEvent(point("pointerdown", 100));
    line().dispatchEvent(point("pointermove", 80));
    expect(at()).toBeLessThan(60);
    expect(place()).not.toBe(was);
    line().dispatchEvent(point("pointerup", 80));
    const kept = at();
    line().dispatchEvent(point("pointermove", 20));
    expect(at()).toBe(kept);
    // The press is the line's: it selects no layer.
    line().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 590, clientY: 390 }));
    expect(line().hidden).toBe(false);
    expect(group.announce).not.toHaveBeenCalled();

    await openOther(pane, page(WARM, UNDER));
    expect([line().hidden, at()]).toEqual([false, 50]);
  });

  it("keeps Pixel view off while it splits the canvas, and gives it back after", async () => {
    vi.stubGlobal("URL", { createObjectURL: () => "blob:picture", revokeObjectURL: vi.fn() });
    HTMLImageElement.prototype.decode = vi.fn(async () => {});
    onTestFinished(() => void Reflect.deleteProperty(HTMLImageElement.prototype, "decode"));
    const { button, pane } = await compared(page(MARK, UNDER));
    const pixels = pane.element.querySelector('button[aria-label="Pixel view"]') as HTMLButtonElement;
    const proof = () => pane.element.querySelector(".canvas-proof");
    pixels.click();
    await vi.waitFor(() => expect(proof()).not.toBeNull());

    button.click();
    expect([proof(), pixels.disabled, pixels.getAttribute("aria-pressed")]).toEqual([null, true, "true"]);
    button.click();
    expect(pixels.disabled).toBe(false);
    await vi.waitFor(() => expect(proof()).not.toBeNull());
  });
});

describe("a canvas Pragma can't fully draw", () => {
  const multiply = `<!DOCTYPE html>
<html data-format="canvas" data-format-version="0.5">
<body>
  <ol data-role="layers" data-width="4" data-height="4">
    <li data-name="Shadow" data-src="art/top.png" data-filter="blur(2px)"></li>
    <li data-name="Under" data-src="art/under.png"></li>
  </ol>
</body>
</html>
`;

  it("takes no edit in a read-only library, and takes them once a listing makes it writable", async () => {
    const at = "lib:footage/poster.canvas.html";
    const footage = { id: "footage", label: "Footage", missing: false, assistant: "none" } as const;
    setLibraryPermissions([{ ...footage, access: "read-only" }]);
    const content = newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, at);
    const { pane, deps } = setup(content, BOTH);
    const add = () => pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.disabled;
    try {
      await pane.setInput(
        { kind: "canvas", path: at },
        { isCurrent: () => true },
        { ...canvasFile(content, BOTH), path: at },
      );
      expect(pane.canEdit()).toBe(false);
      expect(add()).toBe(true);
      fileDrag(pane, [new File([], "sunset.jpg")]);
      expect(deps.flush).not.toHaveBeenCalled();
      pane.keyEdit("delete");
      expect(deps.scheduleSave).not.toHaveBeenCalled();

      setLibraryPermissions([{ ...footage, access: "read-write" }]);
      expect(pane.canEdit()).toBe(true);
      expect(add()).toBe(false);
    } finally {
      setLibraryPermissions([]);
    }
  });

  const problem = 'Layer "Shadow" uses data-filter, which this version of Pragma can\'t draw.';

  it("marks the layer it skips, explains it in Controls and lets other layers change", async () => {
    const setUp = setup(multiply, BOTH);
    const { open, pane, info, deps, rows, stage } = setUp;
    await open();
    expect(pane.canEdit()).toBe(true);
    expect(documentLockOf(PATH)).toBeUndefined();
    expect(pane.element.querySelector(".canvas-notice")).toBeNull();
    expect(deps.reportProblems).toHaveBeenCalledWith(PATH, [problem]);
    expect(pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.disabled).toBe(false);
    expect(info()).toContainEqual(["Layers", "1 image, 1 Pragma can't draw"]);
    expect(stage().map((item) => item.dataset.name)).toEqual(["Under"]);
    expect(rows().map(([name]) => name)).toEqual(["Shadow", "Under"]);
    const shadow = rowNamed(setUp, "Shadow");
    expect(shadow.querySelector(".canvas-layer-warning")).not.toBeNull();
    expect(shadow.querySelector(".canvas-layer-eye")).toBeNull();
    pressRow(pane, 0);
    expect(pane.controls?.querySelector(".inline-warning")?.textContent).toBe(problem);
    expect(pane.controls?.querySelector('input[aria-label="Opacity"]:enabled')).toBeNull();
    pressRow(pane, 1);
    enterNumber(pane, "X", "8");
    const written = deps.scheduleSave.mock.calls.at(-1)?.[1];
    expect(written).toContain('<li data-name="Shadow" data-src="art/top.png" data-filter="blur(2px)"></li>');
    expect(written).toContain('data-x="8"');
    expect(deps.reportProblems).toHaveBeenLastCalledWith(PATH, [problem]);
  });

  it("respects a skipped layer's lock and omits hidden layers from export warnings", async () => {
    const held = multiply.replace(
      'data-name="Shadow"',
      'data-name="Shadow" data-lock=" locked " data-visibility=" hidden "',
    );
    const { open, pane, deps, dialog } = setup(held, BOTH);
    await open();
    pressRow(pane, 0);
    expect(pane.canKeyEdit("delete")).toBe(false);
    pane.keyEdit("delete");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    expect(deps.reportProblems).toHaveBeenLastCalledWith(PATH, [problem]);
    await pane.exportImage();
    expect(dialog.confirm).not.toHaveBeenCalled();
    expect(dialog.form).toHaveBeenCalled();
  });

  it("updates the warning when deleting, undoing and redoing a skipped layer", async () => {
    const { open, pane, deps, rows } = setup(multiply, BOTH);
    await open();
    pressRow(pane, 0);
    pane.keyEdit("delete");
    expect(rows()).toEqual([["Under", ""]]);
    expect(deps.reportProblems).toHaveBeenLastCalledWith(PATH, []);
    pane.keyEdit("undo");
    expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).toBe(multiply);
    expect(deps.reportProblems).toHaveBeenLastCalledWith(PATH, [problem]);
    pane.keyEdit("redo");
    expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).not.toContain("Shadow");
    expect(deps.reportProblems).toHaveBeenLastCalledWith(PATH, []);
  });

  it("reports every unreadable layer and clears the report when the file is fixed", async () => {
    const { open, pane, deps } = setup(
      multiply.replace('data-name="Under"', 'data-name="Under" data-type="frame"'),
      BOTH,
    );
    await open();
    expect(documentLockOf(PATH)).toBeUndefined();
    expect(deps.reportProblems).toHaveBeenCalledWith(PATH, [
      problem,
      'Layer "Under" is a frame layer, which this version of Pragma can\'t draw.',
    ]);
    deps.loadFile.mockResolvedValue(canvasFile(newCanvasHtml({ width: 4, height: 4, layers: [UNDER] }, PATH), BOTH));
    await open();
    expect(documentLockOf(PATH)).toBeUndefined();
    expect(deps.reportProblems).toHaveBeenLastCalledWith(PATH, []);
    expect(pane.canEdit()).toBe(true);
  });

  it("leaves Add layer out of a read-only canvas's toolbar menu", async () => {
    const { open, pane } = setup(multiply.replace('data-format-version="0.5"', 'data-format-version="99.0"'), BOTH);
    await open();
    expect(pane.canEdit()).toBe(false);
    const labels = toolbarMenu(pane).map((item) => item.label);
    expect(labels).toContain("Export…");
    expect(labels).not.toContain("Add layer");
  });

  it("names the layer an export leaves out before it asks where", async () => {
    const { open, pane, dialog, deps } = setup(multiply, BOTH);
    await open();
    await pane.exportImage();
    expect(deps.flush).toHaveBeenCalledWith(PATH);
    expect(dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'The export will leave out one layer: "Shadow" (Pragma can\'t draw it).',
      }),
    );
    expect(dialog.form).not.toHaveBeenCalled();
    expect(deps.upload).not.toHaveBeenCalled();
  });
});

describe("a missing image", () => {
  const content = newCanvasHtml(
    { width: 4, height: 4, layers: [layer({ name: "Logo", src: "art/logo.png" }), UNDER] },
    PATH,
  );
  const UNDER_ONLY = { "art/under.png": BOTH["art/under.png"] };

  it("leaves the canvas editable, its row Missing on a canvas-shaped thumbnail, and an export names it", async () => {
    const { open, pane, rows, stage, dialog, info } = setup(content, UNDER_ONLY);
    await open();
    expect(pane.canEdit()).toBe(true);
    expect(rows()).toEqual([
      ["Logo", "Missing"],
      ["Under", ""],
    ]);
    const thumb = pane.layers.element.querySelector(".canvas-layer-thumb.missing");
    expect(thumb?.querySelector(".canvas-layer-thumb-canvas > .canvas-layer-missing-glyph")).not.toBeNull();
    expect(stage()[0].querySelector("img")).toBeNull();
    expect(pane.controls?.querySelector(".canvas-layer-settings-body .inline-warning")?.textContent).toBe(
      "art/logo.png isn't in the space. The canvas draws without it.",
    );
    expect(info()).toContainEqual(["Linked", "2 files, 1 missing"]);

    await pane.exportImage();
    expect(dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'The export will leave out one layer: "Logo" (its image isn\'t in the space).',
      }),
    );
  });

  it("has no place or turn to set till its file is there", async () => {
    const { open, pane, rows, replaceImages } = setup(content, UNDER_ONLY);
    await open();
    const hidden = () => ["X", "Rotation"].map((label) => !!numberField(pane, label)?.closest("[hidden]"));
    expect(hidden()).toEqual([true, true]);
    replaceImages({ ...UNDER_ONLY, "art/logo.png": { path: "art/logo.png", version: "l1" } });
    pane.spaceChanged?.();
    await vi.waitFor(() => expect(rows()[0]).toEqual(["Logo", ""]));
    expect(hidden()).toEqual([false, false]);
    expect(pane.controls?.querySelector(".canvas-layer-settings-body .inline-warning")).toBeNull();
  });

  it("draws again once relinked, its path written from the canvas's folder", async () => {
    const { open, pane, deps, rows, stage, saved, replaceImages } = setup(content, UNDER_ONLY);
    await open();
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .btn")?.click();
    expect(deps.pickImage).toHaveBeenCalledTimes(1);

    naturalSizes.set(stillFileUrl("art/new logo.png", "n1"), [50, 80]);
    replaceImages({ ...UNDER_ONLY, "art/new%20logo.png": { path: "art/new logo.png", version: "n1" } });
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/new logo.png");
    await vi.waitFor(() => expect(saved()).toBeDefined());

    expect(saved()).toContain('data-src="art/new%20logo.png"');
    expect(rows()[0]).toEqual(["Logo", ""]);
    expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/new logo.png", "n1"));
  });
});

describe("an image replaced under an open canvas", () => {
  it("draws its new pixels and keeps the edit not yet saved", async () => {
    const { open, pane, stage, replaceImages } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    enterNumber(pane, "Opacity", "50");

    replaceImages({ ...BOTH, "art/top.png": { path: "art/top.png", version: "t2" } });
    pane.spaceChanged?.();
    await vi.waitFor(() =>
      expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/top.png", "t2")),
    );
    expect(stage()[0].getAttribute("style")).toContain("opacity: 0.5");
  });

  it("is exported only once the canvas is saved", async () => {
    const { open, pane, deps, dialog, group } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    deps.flush.mockResolvedValueOnce(false);
    await pane.exportImage();
    expect(group.announce).toHaveBeenCalledWith("The canvas isn't saved yet, so it can't be exported.");
    expect(dialog.confirm).not.toHaveBeenCalled();
    expect(dialog.form).not.toHaveBeenCalled();
  });

  it("says a download is on its way, not that it was exported", async () => {
    const { open, pane, deps, dialog, group } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    dialog.form.mockImplementationOnce(async ({ submit }) => {
      const values = { name: "poster", type: "png", transparency: "true", quality: "90", folder: "", target: "device" };
      enterNumber(pane, "Opacity", "50");
      deps.flush.mockClear();
      await submit(values);
      return values;
    });
    await pane.exportImage();
    expect(deps.flush, "saves what changed beside the dialog").toHaveBeenCalledExactlyOnceWith(PATH);
    expect(deps.fetchPicture).toHaveBeenCalledExactlyOnceWith(PATH, undefined, { type: "png" }, undefined);
    expect(deps.download).toHaveBeenCalledWith("poster.png", expect.any(Blob));
    expect(deps.upload).not.toHaveBeenCalled();
    expect(group.announce).toHaveBeenCalledWith("Downloading poster.png");
  });
});

describe("adding an image", () => {
  const sunset = new File(["bytes"], "sunset.jpg", { type: "image/jpeg" });
  const imported = {
    name: "6a8c30d5094948f1800dc780dc900ec1.jpg",
    src: "poster.canvas/6a8c30d5094948f1800dc780dc900ec1.jpg",
    size: { width: 240, height: 160 },
    token: "import",
  };

  function paste(...files: File[]): boolean {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files } });
    document.activeElement?.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("pastes a copied file in Layers and reuses the same image on redo", async () => {
    const setUp = await openLayers([TOP, UNDER]);
    const { pane, deps, rows } = setUp;
    deps.importImage.mockResolvedValue(imported);
    pressRow(pane, 1);
    expect(paste(sunset)).toBe(true);
    await vi.waitFor(() => expect(selectedRow(setUp)).toBe("sunset"));
    expect(deps.importImage).toHaveBeenCalledWith(PATH, sunset, "r1");
    expect(rows().map(([name]) => name)).toEqual(["Top", "sunset", "Under"]);
    pane.keyEdit("undo");
    expect(rows()).toHaveLength(2);
    pane.keyEdit("redo");
    expect(rows()).toHaveLength(3);
    expect(deps.importImage).toHaveBeenCalledOnce();
  });

  it("recognizes an unnamed clipboard image by type and leaves other pastes alone", async () => {
    const { pane, deps } = await openLayers([]);
    deps.importImage.mockResolvedValue(imported);
    pane.focusStage();
    const note = new File(["note"], "note.txt", { type: "text/plain" });
    expect(paste()).toBe(false);
    expect(paste(note)).toBe(false);
    expect(deps.flush).not.toHaveBeenCalled();
    expect(paste(note, new File(["bytes"], "", { type: "image/jpeg" }))).toBe(true);
    await vi.waitFor(() => expect(deps.writeImport).toHaveBeenCalledOnce());
    const file = deps.importImage.mock.calls[0][1];
    expect(file.name).toMatch(/^Pasted image .*\.jpg$/);
    expect([file.type, file.size]).toEqual(["image/jpeg", 5]);
  });

  it("leaves paste to the text layer or layer name being edited", async () => {
    const { pane, stage, deps } = await openLayers([]);
    pane.addText();
    expect(document.activeElement).toBe(stage()[0]);
    expect(paste(sunset)).toBe(false);
    pressRow(pane, 0);
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    expect(document.activeElement).toBe(pane.layers.element.querySelector(".canvas-layer-rename"));
    expect(paste(sunset)).toBe(false);
    expect(deps.flush).not.toHaveBeenCalled();
  });

  it("writes a desktop drop once above the selected image and reuses the same layer on redo", async () => {
    const content = newCanvasHtml({ width: 400, height: 200, layers: [TOP, UNDER] }, PATH);
    const { open, pane, deps, replaceImages, rows, stage } = setup(content, BOTH);
    deps.importImage.mockResolvedValue(imported);
    replaceImages({ ...BOTH, [imported.src]: { path: imported.src, version: "s1" } });
    await open();
    pressRow(pane, 1);
    expect(fileDrag(pane, [sunset])).toBe(true);
    await vi.waitFor(() => expect(rows().map(([name]) => name)).toEqual(["Top", "sunset", "Under"]));
    expect(document.activeElement).toBe(pane.element.querySelector(".canvas-stage"));
    expect(deps.importImage).toHaveBeenCalledWith(PATH, sunset, "r1");
    expect(deps.writeImport).toHaveBeenCalledWith(PATH, expect.any(String), "r1", "import");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    const html = deps.writeImport.mock.calls[0][1];
    expect(flatTags(withoutIds(html))).toContain(
      `data-name="sunset" data-src="${imported.src}" data-width="240" data-height="160" data-replacement-fit="crop" style="left: 80px; top: 20px;`,
    );
    expect(stage()[1].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl(imported.src, "s1"));
    pane.keyEdit("undo");
    expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).toBe(content);
    pane.keyEdit("redo");
    expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).toBe(html);
    expect(deps.importImage).toHaveBeenCalledTimes(1);
    replaceImages({ ...BOTH, [imported.src]: { path: imported.src, version: "s2" } });
    deps.scheduleSave.mock.calls.at(-1)?.[2]();
    await vi.waitFor(() =>
      expect(stage()[1].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl(imported.src, "s2")),
    );
  });

  it("fits an infinite canvas to the first imported image before its bytes are readable", async () => {
    const { open, pane, deps } = setup("", {}, undefined, { mode: "infinite" });
    deps.importImage.mockResolvedValue(imported);
    await open();
    fileDrag(pane, [sunset]);
    await vi.waitFor(() => expect(deps.writeImport).toHaveBeenCalledOnce());
    expect(parseCanvasFile(deps.writeImport.mock.calls[0][1])).toMatchObject({ ...imported.size, infinite: true });
  });

  it.each(["art/sunset.jpg", "lib:footage/art/sunset.jpg"])("links %s even with file bytes", async (src) => {
    const { open, pane, deps, replaceImages, saved } = setup("");
    replaceImages({ [src]: { path: src, version: "s1", size: imported.size } });
    await open();
    expect(fileDrag(pane, [sunset], src)).toBe(true);
    await vi.waitFor(() => expect(saved()).toContain(`data-src="${src}"`));
    expect(deps.importImage).not.toHaveBeenCalled();
  });

  describe("from the file tree and into the Layers list", () => {
    const node = (path: string): SpaceTreeNode => ({ name: path, path, type: "file" });
    const linked = (path: string) => ({ [path]: { path, version: "s1", size: { width: 10, height: 20 } } });
    const FILES = { ...BOTH, ...linked("art/a.png"), ...linked("art/b.svg"), ...linked("art/c.png") };
    const names = ({ rows }: SetUp) => rows().map(([name]) => name);

    async function opened(layers: CanvasLayer[] = [TOP, UNDER]) {
      const setUp = await openLayers(layers);
      setUp.replaceImages(FILES);
      const list = setUp.pane.layers.element;
      const line = list.querySelector(".canvas-layer-drop") as HTMLElement;
      // Rows 40px high, so a gap is a multiple of 40.
      const drag = (type: string, clientY: number, target = list, files: File[] = []) => {
        for (const [index, row] of [...list.querySelectorAll<HTMLElement>(".canvas-layer-row")].entries()) {
          vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 200, 40));
        }
        const { event } = fakeDrag(type, { files, data: files.length ? {} : { [SELECTION_DRAG_TYPE]: "2" } });
        Object.assign(event, { clientX: 0, clientY });
        target.dispatchEvent(event);
        return event;
      };
      return { ...setUp, list, line, drag };
    }

    it("puts several in where the line shows, in the tree's order, as one step of Undo", async () => {
      const setUp = await opened();
      const { deps, drag, line, pane } = setUp;
      deps.drags.start([node("art/a.png"), node("notes.md"), node("art/b.svg")]);
      const over = drag("dragover", 40);
      expect([over.defaultPrevented, over.dataTransfer?.dropEffect]).toEqual([true, "move"]);
      expect([line.hidden, line.style.top]).toEqual([false, "39px"]);
      expect(drag("drop", 40).defaultPrevented).toBe(true);
      expect(line.hidden).toBe(true);
      await vi.waitFor(() => expect(names(setUp)).toEqual(["Top", "a", "b", "Under"]));
      expect(selectedRow(setUp)).toBe("a");
      expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
      pane.keyEdit("undo");
      expect(names(setUp)).toEqual(["Top", "Under"]);
    });

    it("puts them above the selected layer from the stage, or on top when asked to", async () => {
      const setUp = await opened();
      const { deps, drag, pane } = setUp;
      pressRow(pane, 1);
      deps.drags.start([node("art/a.png"), node("art/b.svg")]);
      drag("drop", 0, pane.element.querySelector(".canvas-stage") as HTMLElement);
      await vi.waitFor(() => expect(names(setUp)).toEqual(["Top", "a", "b", "Under"]));
      expect(await pane.layers.addImages(["art/c.png"], "top")).toBe(true);
      expect(names(setUp)).toEqual(["c", "Top", "a", "b", "Under"]);
      expect(await pane.layers.addImages(["art/gone.png"])).toBe(false);
    });

    it("takes a desktop image at the line too", async () => {
      const setUp = await opened();
      const { deps, drag, replaceImages } = setUp;
      deps.importImage.mockResolvedValue(imported);
      replaceImages({ ...FILES, [imported.src]: { path: imported.src, version: "s1" } });
      drag("drop", 100, undefined, [sunset]);
      await vi.waitFor(() => expect(names(setUp)).toEqual(["Top", "Under", "sunset"]));
    });

    it("goes above the selected layer once the layers changed while the images were read", async () => {
      const setUp = await opened();
      const { deps, drag, pane } = setUp;
      const { resolve, promise } = Promise.withResolvers<Awaited<ReturnType<typeof deps.fetchImages>>>();
      deps.fetchImages.mockReturnValueOnce(promise);
      deps.drags.start([node("art/a.png")]);
      drag("drop", 100);
      pressRow(pane, 0);
      pane.keyEdit("delete");
      expect(names(setUp)).toEqual(["Under"]);
      resolve({ images: linked("art/a.png"), fonts: {}, luts: {}, models: {} });
      await vi.waitFor(() => expect(names(setUp)).toEqual(["a", "Under"]));
    });

    it("hides the line as the drag leaves, and shows none for a drag with no image", async () => {
      const { deps, drag, line, list, pane } = await opened();
      deps.drags.start([node("art/a.png")]);
      drag("dragover", 40);
      expect(line.hidden).toBe(false);
      list.dispatchEvent(new Event("dragleave"));
      expect(line.hidden).toBe(true);
      deps.drags.start([node("notes.md")]);
      expect(drag("dragover", 40).defaultPrevented).toBe(false);
      expect(line.hidden).toBe(true);
      pane.dispose();
    });

    it("takes none on a canvas it can't edit", async () => {
      const setUp = setup(
        newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, PATH).replace('version="0.5"', 'version="9.0"'),
        FILES,
      );
      await setUp.open();
      expect(setUp.pane.layers.takesImages()).toBe(false);
      expect(await setUp.pane.layers.addImages(["art/a.png"])).toBe(false);
      setUp.deps.drags.start([node("art/a.png")]);
      const { event } = fakeDrag("dragover", { data: { [SELECTION_DRAG_TYPE]: "1" } });
      setUp.pane.layers.element.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
  });

  it("ignores a cancelled hover, unsupported file and a drop while the canvas can't save", async () => {
    const { open, pane, deps, rows } = setup("");
    await open();
    expect(fileDrag(pane, [], undefined, "dragover")).toBe(true);
    fileDrag(pane, [new File(["plain"], "readme.txt")]);
    expect(deps.flush).not.toHaveBeenCalled();
    deps.flush.mockResolvedValue(false);
    fileDrag(pane, [sunset]);
    await Promise.resolve();
    expect(deps.importImage).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it("leaves the stage and undo history alone when writing the import fails", async () => {
    const { open, pane, deps, group, rows, stage } = setup("", {}, undefined, { mode: "infinite" });
    deps.importImage.mockResolvedValue(imported);
    deps.writeImport.mockRejectedValue(new Error("No space"));
    await open();
    fileDrag(pane, [sunset]);
    await vi.waitFor(() => expect(group.announce).toHaveBeenCalledWith("No space"));
    expect(rows()).toEqual([]);
    expect(stage()).toEqual([]);
    expect(pane.canKeyEdit("undo")).toBe(false);
    expect(pane.canEdit()).toBe(true);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("abandons a staged drop when another tab opens during the upload", async () => {
    const { open, pane, deps, rows } = setup("");
    const { resolve, promise } = Promise.withResolvers<typeof imported>();
    deps.importImage.mockReturnValue(promise);
    await open();
    fileDrag(pane, [sunset]);
    await vi.waitFor(() => expect(deps.importImage).toHaveBeenCalledOnce());
    await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, "other.canvas.html"));
    resolve(imported);
    await promise;
    expect(deps.writeImport).not.toHaveBeenCalled();
    expect(rows().map(([name]) => name)).toEqual(["Top"]);
  });

  it("never applies a completed import to another canvas opened during its write", async () => {
    const { open, pane, deps, rows } = setup("");
    const { resolve, promise } = Promise.withResolvers<void>();
    deps.importImage.mockResolvedValue(imported);
    deps.writeImport.mockReturnValue(promise);
    await open();
    fileDrag(pane, [sunset]);
    await vi.waitFor(() => expect(deps.writeImport).toHaveBeenCalledOnce());
    expect(rows()).toEqual([]);
    await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, "other.canvas.html"));
    expect(pane.canEdit()).toBe(true);
    resolve();
    await promise;
    expect(rows().map(([name]) => name)).toEqual(["Top"]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("preserves a newer edit made while an image was uploading", async () => {
    const { open, pane, deps, rows, group } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, PATH), BOTH);
    const { resolve, promise } = Promise.withResolvers<typeof imported>();
    deps.importImage.mockReturnValue(promise);
    await open();
    fileDrag(pane, [sunset]);
    await vi.waitFor(() => expect(deps.importImage).toHaveBeenCalledOnce());
    pane.keyEdit("delete");
    resolve(imported);
    await vi.waitFor(() =>
      expect(group.announce).toHaveBeenCalledWith("The canvas changed. Try importing the image again."),
    );
    expect(rows()).toEqual([]);
    expect(deps.scheduleSave).toHaveBeenCalledOnce();
    expect(deps.writeImport).not.toHaveBeenCalled();
  });

  it("centers each image above the selected layer, a blank canvas's first at the size it shows", async () => {
    const sun = { path: "art/sun.png", version: "s1" };
    const moon = { path: "art/moon.png", version: "m1" };
    naturalSizes.set(stillFileUrl(sun.path, sun.version), [240, 160]);
    naturalSizes.set(stillFileUrl(moon.path, moon.version), [101, 61]);
    const { open, pane, deps, saved, rows, replaceImages } = setup("");
    replaceImages({ "art/sun.png": sun, "art/moon.png": moon });
    await open();
    expect(pane.element.querySelector<HTMLElement>(".canvas-hint")?.hidden).toBe(false);

    const pick = async (target: string) => {
      pane.addImage();
      const [, , , onPick] = deps.pickImage.mock.calls.at(-1) ?? [];
      const before = deps.scheduleSave.mock.calls.length;
      onPick(target);
      await vi.waitFor(() => expect(deps.scheduleSave.mock.calls.length).toBe(before + 1));
    };

    await pick("art/sun.png");
    expect(saved()).toContain('data-width="1920" data-height="1080"');
    expect(deps.lastSize.set).not.toHaveBeenCalled();
    expect(saved()).toContain(
      'data-name="sun" data-src="art/sun.png" data-width="240" data-height="160" data-replacement-fit="crop" style="left: 840px; top: 460px;',
    );
    expect(picker(pane, "Scaling").getAttribute("aria-label")).toBe("Scaling: Crop");
    expect(control<HTMLInputElement>(pane, "Layer width (%)").value).toBe("100");

    await pick("art/moon.png");
    expect(saved()).toContain(
      'data-name="moon" data-src="art/moon.png" data-width="101" data-height="61" data-replacement-fit="crop" style="left: 909px; top: 509px;',
    );
    expect(rows().map(([name]) => name)).toEqual(["moon", "sun"]);
    expect(pane.element.querySelector<HTMLElement>(".canvas-hint")?.hidden).toBe(true);
  });

  it("adds an SVG at its own size as the server reads it, written into the layer, which Reset returns to", async () => {
    const mark = { path: "art/mark.svg", version: "v1", size: { width: 120, height: 60 } };
    // The browser's own idea of an SVG's size, which the pane never uses.
    naturalSizes.set(stillFileUrl(mark.path, mark.version), [300, 150]);
    const { open, pane, deps, saved, stage, replaceImages } = setup(
      newCanvasHtml({ width: 400, height: 200, layers: [UNDER] }, PATH),
      BOTH,
    );
    replaceImages({ ...BOTH, "art/mark.svg": mark });
    await open();
    pane.addImage();
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/mark.svg");
    await vi.waitFor(() => expect(saved()).toBeDefined());
    expect(saved()).toContain(
      '<li data-name="mark" data-src="art/mark.svg" data-width="120" data-height="60" data-replacement-fit="crop" style="left: 140px; top: 70px;',
    );
    expect(stage()[0].querySelector("img")?.getAttribute("width")).toBe("120");

    const root = pane.controls as HTMLElement;
    const reset = () =>
      root.querySelector<HTMLButtonElement>(".canvas-place-fields .canvas-slider-reset") as HTMLButtonElement;
    expect(reset().disabled).toBe(true);
    expect(control<HTMLInputElement>(pane, "Layer width (%)").value).toBe("100");
    enterNumber(pane, "Layer width (%)", "200%");
    expect(saved()).toContain('data-scale-x="200" data-scale-y="200"');
    expect(saved()).toContain('alt="" width="240" height="120"');
    reset().click();
    expect(saved()).not.toContain("data-scale-");
    expect(saved()).toContain('alt="" width="120" height="60"');
  });
});

const control = <T extends HTMLElement>(pane: { controls?: HTMLElement }, label: string) => {
  const found = pane.controls?.querySelector<T>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`no ${label}`);
  return found;
};
interface Row {
  label: string;
  group?: string;
  run(): void;
  disabled?(): boolean;
  submenu?: Row[];
  preview?: { show(): void; end(): void };
}
const picker = (pane: { controls?: HTMLElement }, role: string) => {
  const found = pane.controls?.querySelector<HTMLButtonElement>(`button.picker[aria-label^="${role}: "]`);
  if (!found) throw new Error(`no ${role} picker`);
  return found;
};
// The rows the picker's menu opens with.
const menu = (deps: { contextMenu: { open: Mock } }, button: HTMLButtonElement): Row[] => {
  button.click();
  return deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
};
const row = (rows: Row[], label: string) => {
  const found = rows.find((each) => each.label === label);
  if (!found) throw new Error(`no ${label} row`);
  return found;
};

function sectionDelete(pane: Pane, deps: SetUp["deps"], name: string): Row {
  deps.contextMenu.open.mockClear();
  sectionOf(pane, name).head.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const items: Row[] = deps.contextMenu.open.mock.lastCall?.[0].items ?? [];
  expect(items.map((item) => item.label)).toEqual(["Delete"]);
  return row(items, "Delete");
}

describe("groups and blend modes", () => {
  const things = (fields: Partial<CanvasGroup> = {}): CanvasGroup => ({
    kind: "group",
    name: "Things",
    opacity: 1,
    isolation: "pass-through",
    layers: [TOP],
    ...fields,
  });
  const nested = () => newCanvasHtml({ width: 4, height: 4, layers: [things(), UNDER] }, PATH);
  const rowsAt = (pane: Pick<CanvasPane, "layers">) => [
    ...(pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row") ?? []),
  ];
  const levels = (pane: Pick<CanvasPane, "layers">) =>
    rowsAt(pane).map((row) => [row.querySelector(".canvas-layer-name")?.textContent, row.getAttribute("aria-level")]);

  it("draws a pass-through group unstyled, its layers stacked with those around it", async () => {
    const { open, pane, stage, rows, info, group } = setup(nested(), BOTH);
    await open();
    expect(stage().map((item) => [item.dataset.name, item.dataset.type, item.getAttribute("style")])).toEqual([
      ["Things", "group", null],
      ["Under", undefined, "left: 0px; top: 0px; z-index: 1"],
    ]);
    expect(stage()[0].querySelector(":scope > ol > li")?.getAttribute("style")).toBe(
      "left: 1px; top: 1px; opacity: 0.8; z-index: 2",
    );
    expect(levels(pane)).toEqual([
      ["Things", "1"],
      ["Top", "2"],
      ["Under", "1"],
    ]);
    expect(rows()[0][1]).toBe("");
    expect(info()).toContainEqual(["Layers", "2 images, 1 group"]);
    expect(group.reportReadout).toHaveBeenLastCalledWith("3 layers · 4 × 4", expect.anything());
  });

  it("draws each use of one image with an element of its own", async () => {
    const copy = { ...TOP, name: "Copy" };
    const { open, stage } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, copy] }, PATH), BOTH);
    await open();
    const [first, second] = stage().map((item) => item.querySelector("img"));
    expect(first?.getAttribute("src")).toBe(stillFileUrl("art/top.png", "t1"));
    expect(second?.getAttribute("src")).toBe(stillFileUrl("art/top.png", "t1"));
    expect(first).not.toBe(second);
  });

  it("saves a blend mode picked in a layer's settings, and Normal by taking it away", async () => {
    const content = newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH);
    const { open, pane, deps, saved, rows, marks } = setup(content, BOTH);
    await open();
    const modes = menu(deps, picker(pane, "Blend mode"));
    expect(modes.map((each) => each.label)).toEqual([
      "Normal",
      "Darken",
      "Multiply",
      "Color burn",
      "Lighten",
      "Screen",
      "Color dodge",
      "Linear dodge (Add)",
      "Overlay",
      "Soft light",
      "Hard light",
      "Difference",
      "Exclusion",
      "Hue",
      "Saturation",
      "Color",
      "Luminosity",
    ]);
    expect([...new Set(modes.map((each) => each.group))]).toEqual([
      "Normal",
      "Darken",
      "Lighten",
      "Contrast",
      "Inversion",
      "Component",
    ]);
    row(modes, "Multiply").run();
    expect(changedLines(flatTags(content), saved() ?? "")).toEqual([
      '    <li data-name="Top" data-src="art/top.png" data-x="1" data-y="1" data-opacity="0.8" data-blend="multiply" style="left: 1px; top: 1px; opacity: 0.8; mix-blend-mode: multiply; z-index: 2"><img src="art/top.png" alt=""></li>',
    ]);
    expect(rows()[0]).toEqual(["Top", ""]);
    const glyph = () =>
      pane.layers.element
        .querySelector<HTMLElement>(".canvas-layer-opacity-glyph")
        ?.style.getPropertyValue("--canvas-layer-glyph");
    expect(marks()[0]).toBe("Blend mode: Multiply\nOpacity: 80%");
    expect(glyph()).toBe("var(--icon-blend-mode)");
    expect(picker(pane, "Blend mode").getAttribute("aria-label")).toBe("Blend mode: Multiply");
    row(menu(deps, picker(pane, "Blend mode")), "Normal").run();
    expect(saved()).toBe(flatTags(content));
    expect(marks()[0]).toBe("Opacity: 80%");
    expect(glyph()).toBe("");
  });

  it.each(["Blend mode", "Blur blend mode"])(
    "leaves the keys on %s as each change draws it again, for Undo and Redo to follow a pick",
    async (role) => {
      const top = { ...TOP, blur: { radius: 8, edges: "soft" as const } };
      const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [top, UNDER] }, PATH), BOTH);
      await open();
      pressRow(pane, 0);
      pressSetting(picker(pane, role));
      picker(pane, role).focus();
      row(menu(deps, picker(pane, role)), "Screen").run();
      expect(picker(pane, role).getAttribute("aria-label")).toBe(`${role}: Screen`);
      for (const [edit, name] of [
        ["undo", "Normal"],
        ["redo", "Screen"],
        ["undo", "Normal"],
      ] as const) {
        pane.keyEdit(edit);
        expect(picker(pane, role).getAttribute("aria-label")).toBe(`${role}: ${name}`);
        expect(document.activeElement).toBe(picker(pane, role));
      }
    },
  );

  it("selects a layer from its blend and opacity icon, flashing the strip that sets them", async () => {
    const { open, pane, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const strip = pane.controls?.querySelector<HTMLElement>(".canvas-layer-strip");
    const rowEls = () => [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    rowEls()[1].dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(strip?.classList.contains("flash")).toBe(false);
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-head .canvas-section-toggle")?.click();
    expect(strip?.hidden).toBe(true);

    rowEls()[0].querySelector<HTMLButtonElement>(".canvas-layer-opacity")?.click();
    expect(rows()[0][0]).toBe("Top");
    expect(rowEls().map((row) => row.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(strip?.hidden).toBe(false);
    expect(strip?.querySelector<HTMLInputElement>('input[type="text"][aria-label="Opacity"]')?.value).toBe("80%");
    expect(strip?.classList.contains("flash")).toBe(true);
  });

  it("draws a blend mode pointed at in its menu, and saves nothing until one is picked", async () => {
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    const screen = row(menu(deps, picker(pane, "Blend mode")), "Screen").preview;
    screen?.show();
    expect(stage()[0].getAttribute("style")).toBe(
      "left: 1px; top: 1px; opacity: 0.8; mix-blend-mode: screen; z-index: 2",
    );
    expect(saved()).toBeUndefined();
    screen?.end();
    expect(stage()[0].getAttribute("style")).toBe("left: 1px; top: 1px; opacity: 0.8; z-index: 2");
    expect(saved()).toBeUndefined();
  });

  it("wraps the selected layer in a new pass-through group from the add menu", async () => {
    const { open, pane, deps, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    const items = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    expect(items.map((item: { label: string }) => item.label)).toEqual([
      "Image…",
      "3D object…",
      "Text",
      "Solid color",
      "Adjustment",
      "Group",
    ]);
    items[5].run();

    expect(levels(pane)).toEqual([
      ["Group 1", "1"],
      ["Top", "2"],
      ["Under", "1"],
    ]);
    expect(saved()).toContain(
      '    <li data-type="group" data-name="Group 1" data-isolation="pass-through">\n      <ol>\n        <li data-name="Top"',
    );
    expect(heading(pane)).toBe("Group");
    expect(pane.controls?.querySelector(".canvas-layer-settings-body")?.childElementCount).toBe(0);
    expect(picker(pane, "Blend mode").getAttribute("aria-label")).toBe("Blend mode: Pass through");
    pane.newGroup();
    expect(levels(pane).map(([name]) => name)).toEqual(["Group 2", "Group 1", "Top", "Under"]);
  });

  it("offers the add menu's own rows under Add layer in the toolbar menu", async () => {
    const { open, pane, deps, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const added = toolbarMenu(pane).find((item) => item.label === "Add layer")?.submenu ?? [];
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    const items: MenuItem[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items;
    expect(added.map((item) => item.label)).toEqual(items.map((item) => item.label));

    const levels = added.find((item) => item.label === "Adjustment")?.submenu?.find((item) => item.label === "Levels");
    levels?.run?.({} as never, undefined);
    expect(rows().map(([name]) => name)).toEqual(["Levels", "Top", "Under"]);
  });

  it("isolates a group from its Blend list, which starts with Pass through, offered only at full opacity", async () => {
    const { open, pane, deps, saved, rows } = setup(nested(), BOTH);
    await open();
    const modes = menu(deps, picker(pane, "Blend mode"));
    expect(modes.slice(0, 3).map((each) => [each.label, each.group])).toEqual([
      ["Pass through", "Pass through"],
      ["Normal", "Normal"],
      ["Darken", "Darken"],
    ]);
    row(modes, "Normal").run();
    expect(saved()).toContain('<li data-type="group" data-name="Things" style="z-index: 2">');
    expect(rows()[0]).toEqual(["Things", "Isolated"]);
    expect(picker(pane, "Blend mode").getAttribute("aria-label")).toBe("Blend mode: Normal");
    row(menu(deps, picker(pane, "Blend mode")), "Multiply").run();
    expect(saved()).toContain(
      '<li data-type="group" data-name="Things" data-blend="multiply" style="mix-blend-mode: multiply; z-index: 2">',
    );
    row(menu(deps, picker(pane, "Blend mode")), "Pass through").run();
    expect(saved()).toBe(flatTags(nested()));

    const opacity = control<HTMLInputElement>(pane, "Opacity");
    opacity.value = "50";
    opacity.dispatchEvent(new Event("input"));
    opacity.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(picker(pane, "Blend mode").getAttribute("aria-label")).toBe("Blend mode: Normal");
    expect(row(menu(deps, picker(pane, "Blend mode")), "Pass through").disabled?.()).toBe(true);
    expect(rows()[0]).toEqual(["Things", "Isolated"]);
  });

  it("opens a layer's settings with its Blend and Opacity, before its kind's own fields", async () => {
    const { open, pane, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const strip = pane.controls?.querySelector<HTMLElement>(".canvas-layer-strip");
    const settingsBody = pane.controls?.querySelector(".canvas-layer-settings-body");
    expect(strip?.previousElementSibling?.querySelector(".canvas-layer-settings-head")).not.toBeNull();
    expect(strip?.nextElementSibling).toBe(settingsBody);
    expect(strip?.hidden).toBe(false);
    expect(strip?.querySelector('button.picker[aria-label="Blend mode: Normal"]')).not.toBeNull();
    expect(strip?.querySelector<HTMLInputElement>('input[type="text"][aria-label="Opacity"]')?.value).toBe("80%");
    expect(settingsBody?.querySelector('[aria-label^="Blend mode"], [aria-label="Opacity"]')).toBeNull();
    expect(
      [...(settingsBody?.querySelectorAll(".canvas-place-fields .number-box input") ?? [])].map((input) =>
        input.getAttribute("aria-label"),
      ),
    ).toEqual(["X", "Y", "Layer width (%)", "Layer height (%)"]);
    expect(settingsBody?.querySelector(".canvas-place-fields")?.lastElementChild?.getAttribute("aria-label")).toBe(
      "Reset width and height to 100%",
    );
    expect(
      [...(settingsBody?.querySelectorAll(".canvas-field-label") ?? [])].map((label) => label.textContent),
    ).toEqual(["Rotation"]);
    expect(linkedFiles(pane)).toEqual([["Linked image", "art/top.png"]]);
    pane.layers.element
      .querySelectorAll<HTMLElement>(".canvas-layer-row")[1]
      ?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(rows()[1][0]).toBe("Under");
    expect(strip?.querySelector<HTMLInputElement>('input[type="text"][aria-label="Opacity"]')?.value).toBe("100%");

    // It folds with the settings.
    const toggle = pane.controls?.querySelector<HTMLButtonElement>(
      ".canvas-layer-settings-head .canvas-section-toggle",
    );
    toggle?.click();
    expect(strip?.hidden).toBe(true);
    toggle?.click();
    expect(strip?.hidden).toBe(false);
  });

  it("folds a group, its layers out of the list through an edit, selecting it if they held the selection", async () => {
    const { open, pane } = setup(nested(), BOTH);
    await open();
    rowsAt(pane)[1].dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0 }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(heading(pane)).toBe("Image");

    pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-fold")?.click();
    expect(levels(pane).map(([name]) => name)).toEqual(["Things", "Under"]);
    expect(rowsAt(pane)[0].getAttribute("aria-selected")).toBe("true");
    rowsAt(pane)[1].querySelector<HTMLButtonElement>(".canvas-layer-eye")?.click();
    expect(levels(pane).map(([name]) => name)).toEqual(["Things", "Under"]);
    pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-fold")?.click();
    expect(levels(pane).map(([name]) => name)).toEqual(["Things", "Top", "Under"]);
  });

  it("drags a row into the top of an open group, and out where the group ends by the list's left edge", async () => {
    const { open, pane, saved } = setup(nested(), BOTH);
    await open();
    const drag = (from: number, x: number, y: number) => {
      const rows = rowsAt(pane);
      for (const [index, row] of rows.entries()) {
        vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 200, 40));
      }
      const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) =>
        target.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX, clientY }));
      pointer("pointerdown", rows[from], 100, from * 40 + 20);
      pointer("pointermove", window, x, y);
      pointer("pointerup", window, x, y);
    };

    drag(2, 100, 30);
    expect(levels(pane)).toEqual([
      ["Things", "1"],
      ["Under", "2"],
      ["Top", "2"],
    ]);
    expect(saved()).toContain('        <li data-name="Under"');

    drag(1, 100, 130);
    expect(levels(pane)).toEqual([
      ["Things", "1"],
      ["Top", "2"],
      ["Under", "2"],
    ]);
    drag(2, 4, 130);
    expect(levels(pane)).toEqual([
      ["Things", "1"],
      ["Top", "2"],
      ["Under", "1"],
    ]);
    expect(saved()).toBe(flatTags(nested()));

    drag(0, 100, 70);
    expect(levels(pane)).toEqual([
      ["Things", "1"],
      ["Top", "2"],
      ["Under", "1"],
    ]);
  });
});

describe("scaling a layer", () => {
  const PLACED = layer({ name: "Placed", src: "art/top.png", x: 20, y: 10 });
  const content = newCanvasHtml({ width: 100, height: 80, layers: [PLACED, UNDER] }, PATH);

  // Opens the canvas with its top layer, selected, loaded at 60 × 40.
  async function opened() {
    const setUp = setup(content, BOTH);
    await setUp.open();
    const img = setUp.stage()[0].querySelector("img") as HTMLImageElement;
    Object.defineProperty(img, "naturalWidth", { value: 60 });
    Object.defineProperty(img, "naturalHeight", { value: 40 });
    img.dispatchEvent(new Event("load"));
    return setUp;
  }

  function drag(handle: Element, by: { x: number; y: number }, shiftKey = false) {
    handle.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: 0, clientY: 0 }),
    );
    window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: by.x, clientY: by.y, shiftKey }));
    window.dispatchEvent(new PointerEvent("pointerup"));
  }

  const handle = (pane: ReturnType<typeof setup>["pane"], corner: string) =>
    pane.element.querySelector(`.canvas-handle.${corner}`) as HTMLElement;

  it("scales from a corner, the corner across from it held, keeping its proportions unless Shift is held", async () => {
    const { pane, saved, stage } = await opened();
    expect(handle(pane, "bottom-right").hidden).toBe(false);

    drag(handle(pane, "bottom-right"), { x: 30, y: 0 });
    expect(saved()).toContain(
      'data-name="Placed" data-src="art/top.png" data-x="20" data-y="10" data-width="90" data-height="60"',
    );
    expect(stage()[0].querySelector("img")?.getAttribute("width")).toBe("90");

    drag(handle(pane, "top-left"), { x: -10, y: 5 }, true);
    expect(saved()).toContain('data-x="10" data-y="15" data-width="100" data-height="55"');
  });

  it("turns around the center, snaps with Shift, saves once and undoes the whole drag", async () => {
    const { pane, deps, saved, stage } = await opened();
    const turn = handle(pane, "rotate");
    const selection = pane.element.querySelector(".canvas-selection") as HTMLElement;
    const start = () =>
      turn.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: 50, clientY: -14 }),
      );
    const move = (shiftKey: boolean) =>
      window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 94, clientY: 33, shiftKey }));
    start();
    move(false);
    expect(selection.style.transform).toBe("rotate(93.9deg)");
    window.dispatchEvent(new PointerEvent("pointercancel"));
    expect(selection.style.transform).toBe("");
    start();
    move(false);
    move(true);
    expect(selection.style.transform).toBe("rotate(90deg)");
    expect(stage()[0].style.transform).toContain("rotate(90deg)");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
    expect(saved()).toContain('data-x="20" data-y="10" data-rotation="90"');
    expect(pane.layers.element.querySelector<HTMLImageElement>(".canvas-layer-thumb img")?.style.transform).toBe(
      "rotate(90deg)",
    );
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(content));
  });

  it("grows along turned axes, holding the opposite corner through a change in pixel alignment", async () => {
    const turned = { ...PLACED, width: 61, height: 40, rotation: 90 };
    const { open, pane, saved } = setup(newCanvasHtml({ width: 100, height: 80, layers: [turned] }, PATH), BOTH);
    await open();
    const selection = pane.element.querySelector(".canvas-selection") as HTMLElement;
    expect([selection.style.left, selection.style.top]).toEqual(["20.5px", "10.5px"]);
    drag(handle(pane, "bottom-right"), { x: 0, y: 3 }, true);
    expect(saved()).toContain('data-x="19" data-y="12" data-width="64" data-height="40" data-rotation="90"');
    expect([selection.style.left, selection.style.top]).toEqual(["19px", "12px"]);
  });

  it("centers zero and wraps a Rotation label drag while keeping the file angle clockwise", async () => {
    const { pane, saved, stage } = await opened();
    const track = () => pane.controls?.querySelector<HTMLInputElement>('.canvas-rotation input[type="range"]');
    const fill = () => track()?.parentElement?.style.getPropertyValue("--amount");
    expect([track()?.min, track()?.max, track()?.value, fill()]).toEqual(["-180", "180", "0", "0.5"]);
    enterNumber(pane, "Rotation", "270");
    expect([numberField(pane, "Rotation")?.value, track()?.value, fill()]).toEqual(["-90°", "-90", "0.25"]);
    expect(saved()).toContain('data-rotation="270"');
    enterNumber(pane, "Rotation", "178");
    const label = pane.controls?.querySelector(".canvas-rotation .field-mark");
    const pointer = (type: string, clientX: number) =>
      label?.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX, button: 0 }));
    pointer("pointerdown", 10);
    pointer("pointermove", 22);
    expect(numberField(pane, "Rotation")?.value).toBe("-176°");
    expect(track()?.value).toBe("-176");
    expect(stage()[0].style.transform).toBe("rotate(184deg)");
    expect(saved()).toContain('data-rotation="178"');
    pointer("pointerup", 22);
    expect(saved()).toContain('data-rotation="184"');
    pane.keyEdit("undo");
    expect(track()?.value).toBe("178");
  });

  it("keeps focus on Enter to let the arrow keys refine a typed angle", async () => {
    const { pane, stage, saved } = await opened();
    const angle = () =>
      pane.controls?.querySelector<HTMLInputElement>('input[aria-label="Rotation"]') as HTMLInputElement;
    const key = (key: string) => angle().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    angle().focus();
    angle().value = "32.25";
    angle().dispatchEvent(new Event("input"));
    key("Enter");
    expect(document.activeElement).toBe(angle());
    key("ArrowDown");
    expect(stage()[0].style.transform).toBe("rotate(31.25deg)");
    expect(saved()).toContain('data-rotation="32.25"');
    key("Escape");
    expect(stage()[0].style.transform).toBe("rotate(32.25deg)");
  });

  it("lists angles from a half turn to a half turn, 0 between lines, and keeps a pick as one undo step", async () => {
    const { pane, deps, saved, stage } = await opened();
    // The press begins an undo step.
    const rows = (): (Row & { checked(): boolean })[] => {
      const chevron = control<HTMLButtonElement>(pane, "Show rotation presets");
      chevron.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      chevron.click();
      return deps.contextMenu.open.mock.lastCall?.[0].items ?? [];
    };
    const pick = (label: string) => row(rows(), label).run();
    const checked = () => rows().flatMap((item) => (item.checked() ? [item.label] : []));
    const turns = [30, 45, 60, 90, 120, 150, 180];
    expect(rows().map(({ label, group }) => [label, group])).toEqual([
      ...turns.toReversed().map((turn) => [`-${turn}°`, "-1"]),
      ["0°", "0"],
      ...turns.map((turn) => [`${turn}°`, "1"]),
    ]);
    expect(checked()).toEqual(["0°"]);

    pick("45°");
    expect(stage()[0].style.transform).toBe("rotate(45deg)");
    expect(saved()).toContain('data-rotation="45"');
    pick("-90°");
    expect([numberField(pane, "Rotation")?.value, checked()]).toEqual(["-90°", ["-90°"]]);
    expect(saved()).toContain('data-rotation="270"');
    pane.keyEdit("undo");
    expect(saved()).toContain('data-rotation="45"');

    // One angle in the file, so going from one to the other saves nothing.
    pick("180°");
    expect(saved()).toContain('data-rotation="180"');
    deps.scheduleSave.mockClear();
    for (const end of ["-180°", "180°", "-180°"]) {
      pick(end);
      expect([numberField(pane, "Rotation")?.value, checked()]).toEqual([end, [end]]);
    }
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    pane.keyEdit("undo");
    expect(saved()).toContain('data-rotation="45"');
  });

  it("edits percentages of native size, keeping the frame proportional while locked", async () => {
    const { pane, saved } = await opened();
    const root = pane.controls as HTMLElement;
    const reset = () =>
      root.querySelector<HTMLButtonElement>(".canvas-place-fields .canvas-slider-reset") as HTMLButtonElement;
    expect(reset().disabled).toBe(true);

    const shown = () =>
      ["Layer width (%)", "Layer height (%)"].map((label) => control<HTMLInputElement>(pane, label).value);
    expect(shown()).toEqual(["100", "100"]);
    enterNumber(pane, "Layer width (%)", "200");
    expect(shown()).toEqual(["200", "200"]);
    expect(saved()).toContain('data-width="120" data-height="80"');
    root.querySelector<HTMLButtonElement>(".canvas-place-fields .canvas-lock")?.click();
    enterNumber(pane, "Layer height (%)", "122.5%");
    expect(saved()).toContain('data-width="120" data-height="49"');
    expect(shown()).toEqual(["200", "122.5"]);

    reset().click();
    expect(shown()).toEqual(["100", "100"]);
    expect(saved()).toContain('data-width="60" data-height="40"');
  });

  it("scales against the canvas, aligns the drawn image and preserves percentages when switching modes", async () => {
    const { pane, deps, saved, stage } = await opened();
    const fitting = () => picker(pane, "Scaling");
    const pick = (name: string) => {
      fitting().dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }));
      fitting().focus();
      const choices = menu(deps, fitting());
      expect(choices.map((choice) => choice.label)).toEqual(["Crop", "Fit", "Fill", "Stretch"]);
      row(choices, name).run();
    };
    const grid = () => pane.controls?.querySelector('[aria-label="Image alignment"]:not([hidden])');
    const pic = () => stage()[0].querySelector("img") as HTMLImageElement;
    const bounds = () => [stage()[0].style.left, stage()[0].style.top, pic().width, pic().height];
    expect(pane.controls?.querySelector(".canvas-image-fitting-heading")?.textContent).toBe("Scaling");
    expect(fitting().getAttribute("aria-label")).toBe("Scaling: Crop");
    pick("Fill");
    expect(saved()).toContain('data-width="60" data-height="40" data-replacement-fit="fill"');
    expect(bounds()).toEqual(["-10px", "0px", 120, 80]);
    expect(grid()?.querySelectorAll("button")).toHaveLength(9);
    expect(control(pane, "Align center").getAttribute("aria-pressed")).toBe("true");
    control<HTMLButtonElement>(pane, "Align bottom right").click();
    expect(bounds()).toEqual(["-20px", "0px", 120, 80]);
    expect(saved()).toContain('data-replacement-align="bottom-right"');
    enterNumber(pane, "Layer width (%)", "50");
    expect(bounds()).toEqual(["40px", "40px", 60, 40]);
    pick("Fit");
    expect(bounds()).toEqual(["50px", "47px", 50, 33]);
    expect(saved()).toContain('data-scale-x="50" data-scale-y="50"');
    expect(control(pane, "Align bottom right").getAttribute("aria-pressed")).toBe("true");
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-place-fields .canvas-slider-reset")?.click();
    expect(bounds()).toEqual(["0px", "13px", 100, 67]);
    pick("Crop");
    expect(bounds()).toEqual(["40px", "40px", 60, 40]);
    pick("Stretch");
    expect(bounds()).toEqual(["0px", "0px", 100, 80]);
    expect(grid()).toBeNull();
    pane.keyEdit("undo");
    expect(fitting().getAttribute("aria-label")).toBe("Scaling: Crop");
    expect(control(pane, "Align bottom right").getAttribute("aria-pressed")).toBe("true");
    control<HTMLButtonElement>(pane, "Align center").click();
    expect(bounds()).toEqual(["20px", "20px", 60, 40]);
    enterNumber(pane, "X", "5");
    expect(bounds()).toEqual(["5px", "20px", 60, 40]);
    drag(handle(pane, "bottom-right"), { x: 30, y: 0 });
    expect(bounds()).toEqual(["5px", "20px", 90, 60]);
    expect(control<HTMLInputElement>(pane, "Layer height (%)").value).toBe("150");
  });

  it("holds a width to 16,000 pixels, whatever size its Scaling makes 100%", async () => {
    const { pane, deps, saved } = await opened();
    control<HTMLButtonElement>(pane, "Lock the ratio").click();
    const widest = () => {
      enterNumber(pane, "Layer width (%)", "9999999");
      return Number.parseFloat(control<HTMLInputElement>(pane, "Layer width (%)").value);
    };
    expect(widest()).toBeCloseTo((100 * 16_000) / 60, 1);
    expect(saved()).toContain('data-width="16000"');
    control<HTMLButtonElement>(pane, "Reset width and height to 100%").click();
    row(menu(deps, picker(pane, "Scaling")), "Stretch").run();
    expect(widest()).toBe(16_000);
  });

  it("keeps a proportional corner drag locked when Fit has a fractional height", async () => {
    const { pane, deps, saved, stage } = await opened();
    const button = picker(pane, "Scaling");
    button.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }));
    row(menu(deps, button), "Fit").run();
    drag(handle(pane, "bottom-right"), { x: 50, y: 0 });
    expect(saved()).toContain('data-scale-x="150" data-scale-y="150"');
    expect(saved()).toContain('alt="" width="150" height="100"');
    expect(stage()[0].style.top).toBe("6px");
    expect(stage()[0].style.left).toBe("0px");
  });

  it("draws a width stepped with an arrow, the height kept in proportion, and keeps focus on Enter", async () => {
    const { pane, saved, stage } = await opened();
    const width = () =>
      pane.controls?.querySelector<HTMLInputElement>('input[aria-label="Layer width (%)"]') as HTMLInputElement;
    const key = (key: string, shiftKey = false) =>
      width().dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
    const drawn = () => ["width", "height"].map((side) => stage()[0].querySelector("img")?.getAttribute(side));
    const stepUp = () => {
      for (let i = 0; i < 3; i++) key("ArrowUp", true);
    };
    width().focus();
    stepUp();
    expect(drawn()).toEqual(["78", "52"]);
    expect(saved()).toBeUndefined();
    key("Escape");
    expect(drawn()).toEqual([null, null]);

    stepUp();
    key("Enter");
    expect(saved()).toContain('data-x="20" data-y="10" data-width="78" data-height="52"');
    expect(document.activeElement).toBe(width());
  });

  it("keeps a manually set pixel size when relinking to another image", async () => {
    const sized = layer({ name: "Logo", src: "art/logo.png", width: 30, height: 20 });
    const missing = newCanvasHtml({ width: 100, height: 80, layers: [sized, UNDER] }, PATH);
    const { open, pane, deps, saved, replaceImages } = setup(missing, { "art/under.png": BOTH["art/under.png"] });
    await open();
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .btn")?.click();
    replaceImages({ ...BOTH, "art/logo2.png": { path: "art/logo2.png", version: "l2" } });
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/logo2.png");
    await vi.waitFor(() => expect(saved()).toBeDefined());
    expect(saved()).toContain('<li data-name="Logo" data-src="art/logo2.png" data-width="30" data-height="20"');
    expect(saved()).toContain('<img src="art/logo2.png" alt="" width="30" height="20">');
  });

  it("recomputes Fill from the new image when relinking", async () => {
    const logo = layer({ name: "Logo", src: "logo.png", width: 30, height: 30, replacementFit: "fill" });
    const missing = newCanvasHtml({ width: 100, height: 80, layers: [logo, UNDER] }, PATH);
    const { open, pane, deps, saved, replaceImages } = setup(missing, BOTH);
    await open();
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .btn")?.click();
    const size = { width: 60, height: 20 };
    replaceImages({ ...BOTH, "logo.svg": { path: "logo.svg", version: "l2", size } });
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("logo.svg");
    await vi.waitFor(() => expect(saved()).toContain('data-width="60" data-height="20" data-replacement-fit="fill"'));
    expect(saved()).toContain('alt="" width="240" height="80"');
    expect(control<HTMLInputElement>(pane, "Layer width (%)").value).toBe("100");
    expect(control<HTMLInputElement>(pane, "Layer height (%)").value).toBe("100");
  });

  it("relinks nothing in another canvas opened while the new image was found", async () => {
    const sized = layer({ name: "Logo", src: "art/logo.png", width: 30, height: 20 });
    const missing = newCanvasHtml({ width: 100, height: 80, layers: [sized, UNDER] }, PATH);
    const { open, pane, deps } = setup(missing, { "art/under.png": BOTH["art/under.png"] });
    await open();
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .btn")?.click();
    const answer = heldAnswer(deps);
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/logo2.png");

    await openOther(pane, newCanvasHtml({ width: 100, height: 80, layers: [sized, UNDER] }, "other.canvas.html"));
    await answer({
      images: { "art/logo2.png": { path: "art/logo2.png", version: "l2" } },
      fonts: {},
      luts: {},
      models: {},
    });
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("doesn't relink a copy opened while the replacement image is being measured", async () => {
    const logo = layer({ name: "Logo", src: "logo.png", width: 30, height: 30, replacementFit: "fill" });
    const missing = writeNewCanvas({ width: 100, height: 80, layers: [logo, UNDER] }, PATH);
    const { open, pane, deps, replaceImages } = setup(missing, BOTH);
    await open();
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .btn")?.click();
    const probe = document.createElement("img");
    Object.defineProperties(probe, { naturalWidth: { value: 60 }, naturalHeight: { value: 20 } });
    function ImageProbe() {
      return probe;
    }
    vi.stubGlobal("Image", ImageProbe);
    replaceImages({ ...BOTH, "new.png": { path: "new.png", version: "n1" } });
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("new.png");
    await vi.waitFor(() => expect(probe.src).toContain("new.png"));

    await openOther(pane, missing);
    probe.dispatchEvent(new Event("load"));
    await Promise.resolve();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });
});

describe("scaling a text box", () => {
  const SALE: CanvasTextLayer = {
    kind: "text",
    name: "Big sale",
    text: "Big sale",
    x: 10,
    y: 20,
    width: 200,
    size: 40,
    lineHeight: 1.2,
    color: "#112233",
    align: "left",
    opacity: 1,
  };
  const withSale = (fields: Partial<CanvasTextLayer> = {}) =>
    newCanvasHtml({ width: 600, height: 400, layers: [{ ...SALE, ...fields }, TOP] }, PATH);

  // jsdom sets no text, so an element is as wide as its style says, else
  // half its size a character, and one line tall.
  let laidOut: { mockRestore(): void }[] = [];
  beforeEach(() => {
    laidOut = [
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        const set = Number.parseFloat(this.style.width);
        const size = Number.parseFloat(this.style.fontSize) || 0;
        return Number.isNaN(set) ? (this.textContent?.length ?? 0) * size * 0.5 : set;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return Math.round(Number.parseFloat(this.style.fontSize) * Number.parseFloat(this.style.lineHeight)) || 0;
      }),
    ];
  });
  afterEach(() => {
    for (const spy of laidOut) spy.mockRestore();
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  });

  function drag(handle: Element, by: { x: number; y: number }) {
    handle.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: 0, clientY: 0 }),
    );
    window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: by.x, clientY: by.y }));
    window.dispatchEvent(new PointerEvent("pointerup"));
  }

  const handle = (pane: ReturnType<typeof setup>["pane"], name: string) =>
    pane.element.querySelector(`.canvas-handle.${name}`) as HTMLElement;

  function mockOutlines() {
    const revoke = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: () => "blob:ink", revokeObjectURL: revoke });
    Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: async () => {} });
    return revoke;
  }

  const ink = (boxWidth: number, boxHeight: number) => ({
    boxWidth,
    boxHeight,
    frame: { x: -4, y: 0, width: boxWidth + 10, height: boxHeight },
    width: boxWidth - 8,
    height: boxHeight - 4,
    top: 2,
    left: 4,
    svg: "<svg/>",
  });

  it("ignores a late layout from a replaced font and keeps text editable", async () => {
    const font = "sale.woff2";
    const { open, pane, deps, stage, replaceFonts, saved } = setup(withSale({ font }), BOTH, undefined, {
      fonts: { [font]: { path: font, version: "1" } },
    });
    const revoke = mockOutlines();
    const first = Promise.withResolvers<ReturnType<typeof ink>>();
    deps.fetchTextOutlines.mockReturnValueOnce(first.promise).mockResolvedValueOnce(ink(200, 48));
    await open();
    replaceFonts({ [font]: { path: font, version: "2" } });
    pane.spaceChanged?.();
    await vi.waitFor(() => expect(stage()[0].style.height).toBe("48px"));
    expect(deps.fetchTextOutlines.mock.calls[0][1].aborted).toBe(true);
    first.resolve(ink(200, 96));
    await first.promise;
    expect(stage()[0].style.height).toBe("48px");
    expect(stage()[0].querySelector("img")?.alt).toBe("Big sale");
    await canvasLoaded(pane);
    stage()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 15, clientY: 25 }));
    expect(stage()[0].textContent).toBe("Big sale");
    expect(stage()[0].style.height).toBe("");
    stage()[0].textContent = "Small sale";
    stage()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(saved()).toContain(">Small sale</li>");
    expect(revoke).toHaveBeenCalledWith("blob:ink");
    pane.dispose();
  });

  it("frames each of a text's vignettes by the box its layout names, scaled with the glyphs", async () => {
    const look = { filter: "vignette", vignette: { color: "#1469ad", amount: 50, size: 75, softness: 50 } } as const;
    const adjustments = [look, { filter: "invert" as const, amount: 100 }, look, { ...look, hidden: true }];
    const { open, pane, deps, saved, stage } = setup(withSale({ adjustments }), BOTH);
    mockOutlines();
    deps.fetchTextOutlines.mockResolvedValueOnce(ink(200, 48)).mockReturnValue(new Promise(() => {}));
    await open();
    await vi.waitFor(() => expect(stage()[0].style.height).toBe("48px"));
    const framed = (id: string) => `url("#${id}") invert(100%) url("#${id}")`;
    const id = "vignette-1469ad-50-75-50";
    expect(stage()[0].style.filter).toBe(framed(`${id}--4_0_210_48`));
    expect(pane.element.querySelectorAll(`.canvas-filters filter[id="${id}--4_0_210_48"]`)).toHaveLength(1);
    drag(handle(pane, "bottom-right"), { x: 100, y: 0 });
    expect(stage()[0].style.filter).toBe(framed(`${id}--6_0_315_72`));
    expect(saved()).not.toContain("--6_0_315_72");
    expect(saved()).toContain(`filter: url('#${id}') invert(100%) url('#${id}')`);
    pane.dispose();
  });

  it("scales the same glyphs during a drag and drops them if the fresh layout fails", async () => {
    const { open, pane, deps, stage } = setup(withSale(), BOTH);
    const revoke = mockOutlines();
    deps.fetchTextOutlines.mockResolvedValueOnce(ink(200, 48)).mockRejectedValueOnce(new Error("unavailable"));
    await open();
    await vi.waitFor(() => expect(stage()[0].style.height).toBe("48px"));
    const image = stage()[0].querySelector("img");
    drag(handle(pane, "bottom-right"), { x: 100, y: 0 });
    expect(stage()[0].querySelector("img")).toBe(image);
    expect(image?.style.width).toBe("288px");
    await vi.waitFor(() => expect(stage()[0].textContent).toBe("Big sale"));
    expect(stage()[0].style.height).toBe("");
    expect(revoke).toHaveBeenCalledWith("blob:ink");
    pane.dispose();
  });

  it("refits only the edited infinite canvas when the host wraps text onto more lines", async () => {
    const note = { ...SALE, x: 0, y: 0 };
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 200, height: 48, infinite: true, layers: [note] }, PATH),
    );
    const revoke = mockOutlines();
    deps.fetchTextOutlines.mockResolvedValueOnce(ink(200, 48)).mockResolvedValueOnce(ink(90, 144));
    await open();
    await vi.waitFor(() => expect(stage()[0].style.height).toBe("48px"));
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    drag(handle(pane, "right"), { x: -110, y: 0 });
    await vi.waitFor(() => expect(saved()).toContain('data-width="90" data-height="144"'));
    expect(stage()[0].style.height).toBe("144px");
    expect(deps.fetchTextOutlines).toHaveBeenCalledTimes(2);
    pane.keyEdit("undo");
    expect(saved()).toContain('data-width="200" data-height="48"');
    expect(revoke).toHaveBeenCalled();
    pane.dispose();
  });

  it("keeps the opposite corner in place when a rotated layer wraps after release", async () => {
    const { open, pane, deps, stage } = setup(withSale({ rotation: 90 }), BOTH);
    mockOutlines();
    deps.fetchTextOutlines.mockResolvedValueOnce(ink(200, 48)).mockResolvedValueOnce(ink(100, 96));
    await open();
    await vi.waitFor(() => expect(stage()[0].style.height).toBe("48px"));
    drag(handle(pane, "right"), { x: 0, y: -100 });
    await vi.waitFor(() => expect(stage()[0].style.height).toBe("96px"));
    const { left, top, width } = stage()[0].style;
    expect([left, top, width]).toEqual(["36px", "-54px", "100px"]);
    pane.dispose();
  });

  it("shows a text box's corners and sides, and an image's corners alone", async () => {
    const sized = layer({ name: "Top", src: "art/top.png", width: 50, height: 40 });
    const { open, pane, rows } = setup(newCanvasHtml({ width: 600, height: 400, layers: [SALE, sized] }, PATH), BOTH);
    await open();
    expect(handle(pane, "top-left").hidden).toBe(false);
    expect(handle(pane, "left").hidden).toBe(false);
    expect(handle(pane, "right").hidden).toBe(false);

    pressRow(pane, 1);
    expect(rows()[1][0]).toBe("Top");
    expect(handle(pane, "top-left").hidden).toBe(false);
    expect(handle(pane, "left").hidden).toBe(true);
    expect(handle(pane, "right").hidden).toBe(true);
  });

  it("scales its size and width together from a corner, the corner across from it held", async () => {
    const { open, pane, saved } = setup(withSale(), BOTH);
    await open();
    drag(handle(pane, "bottom-right"), { x: 100, y: 0 });
    expect(saved()).toContain('data-x="10" data-y="20" data-width="300" data-size="60"');

    // From 300 × 72 at 10, 20 to 360 × 86, its bottom right corner, 310, 92,
    // held.
    drag(handle(pane, "top-left"), { x: -60, y: 0 });
    expect(saved()).toContain('data-x="-50" data-y="6" data-width="360" data-size="72"');
  });

  it("keeps the width rounded up, so its lines break where they did", async () => {
    const { open, pane, saved } = setup(withSale({ width: 199, size: 30 }), BOTH);
    await open();
    // 30 to 31 px is 3.3% larger: 199 becomes 205.6, kept at 206.
    drag(handle(pane, "bottom-right"), { x: 6, y: 0 });
    expect(saved()).toContain('data-width="206" data-size="31"');
  });

  it("scales a box as wide as its longest line by its size alone", async () => {
    const { open, pane, saved } = setup(withSale({ width: undefined }), BOTH);
    await open();
    // 8 characters at 40 px is 160 wide, so 80 more is half as large again.
    drag(handle(pane, "bottom-right"), { x: 80, y: 0 });
    expect(saved()).toContain('data-name="Big sale" data-x="10" data-y="20" data-size="60"');
    expect(saved()).not.toMatch(/data-type="text"[^>]*data-width/);
  });

  it("sets its width from a side, the side across from it held, its size kept", async () => {
    const { open, pane, saved } = setup(withSale(), BOTH);
    await open();
    drag(handle(pane, "right"), { x: 50, y: 30 });
    expect(saved()).toContain('data-x="10" data-y="20" data-width="250" data-size="40"');

    drag(handle(pane, "left"), { x: 30, y: 0 });
    expect(saved()).toContain('data-x="40" data-y="20" data-width="220" data-size="40"');
  });

  it("widens turned text along its baseline while holding the opposite top corner", async () => {
    const { open, pane, stage } = setup(withSale({ rotation: 90 }), BOTH);
    await open();
    drag(handle(pane, "right"), { x: 30, y: 50 });
    const { left, top, width, transform } = stage()[0].style;
    expect([left, top, width, transform]).toEqual(["-15px", "45px", "250px", "rotate(90deg)"]);
  });

  it("gives a box as wide as its longest line a width from there", async () => {
    const { open, pane, saved } = setup(withSale({ width: undefined }), BOTH);
    await open();
    drag(handle(pane, "left"), { x: -20, y: 0 });
    expect(saved()).toContain('data-name="Big sale" data-x="-10" data-y="20" data-size="40"');
    expect(saved()).toContain('data-width="180" style="left: -10px; top: 20px; width: 180px;');
  });

  it("saves text being typed before a handle drags its box", async () => {
    const { open, pane, saved, stage } = setup(withSale(), BOTH);
    await open();
    stage()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 15, clientY: 25 }));
    const typed = stage()[0];
    expect(typed.getAttribute("contenteditable")).toBe("plaintext-only");
    typed.textContent = "Half price";

    drag(handle(pane, "right"), { x: 50, y: 0 });
    expect(saved()).toContain('data-width="250"');
    expect(saved()).toContain(">Half price</li>");
    expect(stage()[0].hasAttribute("contenteditable")).toBe(false);
  });

  it("keeps the keyboard with text being typed through a middle press beside it, and takes it on a left one", async () => {
    const { open, pane, stage } = setup(withSale(), BOTH);
    await open();
    document.body.append(pane.element);
    const area = pane.element.querySelector<HTMLElement>(".canvas-stage");
    const press = (button: number) =>
      area?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button }));
    stage()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 15, clientY: 25 }));
    const focus = vi.spyOn(area as HTMLElement, "focus");

    press(1);
    expect(focus).not.toHaveBeenCalled();
    expect(stage()[0].getAttribute("contenteditable")).toBe("plaintext-only");
    press(0);
    expect(focus).toHaveBeenCalled();
    pane.element.remove();
  });
});

// Leaving a number is what keeps it, so the settings are set anew while Tab or
// a press is on its way to the next control.
describe("a number typed in a layer's settings", () => {
  const LOOK = { filter: "lut", lut: "panchromatic" } as const;
  const BLUR = { radius: 8, edges: "soft" } as const;

  function type(pane: Pane, label: string, value: number): void {
    const number = numberField(pane, label);
    if (!number) throw new Error(`no ${label}`);
    number.focus();
    number.value = String(value);
    number.dispatchEvent(new Event("input"));
  }

  it.each<[string, CanvasLayer, string]>([
    ["an image", { ...OVER, rotation: 30, blur: BLUR, adjustments: [LOOK] } as CanvasLayer, "X"],
    ["a shape", { ...MARK, rotation: 30, blur: BLUR, adjustments: [LOOK] } as CanvasLayer, "X"],
    ["a LUT layer", { kind: "adjustment", name: "Look", ...LOOK, opacity: 1 }, "Opacity"],
    ["a group", { kind: "group", name: "Set", opacity: 1, isolation: "pass-through", layers: [BENEATH] }, "Opacity"],
  ])("lets Tab or a press on from it reach any other control of %s", async (_, layer, label) => {
    const { pane, saved } = await openLayers([layer, UNDER]);
    pressRow({ layers: pane.layers }, 0);
    const controls = [...(pane.controls?.querySelectorAll<HTMLInputElement>("button, input") ?? [])].filter(
      (each) => !each.disabled && !each.closest("[hidden]") && each !== numberField(pane, label),
    );
    expect(controls.length).toBeGreaterThan(3);
    let typed = 20;
    for (const next of controls) {
      type(pane, label, ++typed);
      next.focus();
      const name = next.getAttribute("aria-label") ?? next.textContent;
      expect([name, pane.controls?.contains(next), document.activeElement === next]).toEqual([name, true, true]);
      expect(saved()).toContain(label === "X" ? `data-x="${typed}"` : `data-opacity="${typed / 100}"`);
    }
  });

  it("is still there for what the press on the next control does", async () => {
    const { pane, deps, stage, saved } = await openLayers([OVER, UNDER]);
    pressRow({ layers: pane.layers }, 0);
    const [corner, blend] = [control<HTMLButtonElement>(pane, "Align bottom right"), picker(pane, "Blend mode")];
    type(pane, "Layer width (%)", 50);
    type(pane, "X", 30);
    corner.focus();
    corner.click();
    expect(corner.getAttribute("aria-pressed")).toBe("true");
    expect(saved()).toContain('data-replacement-align="bottom-right"');

    type(pane, "Opacity", 50);
    blend.focus();
    const multiply = row(menu(deps, blend), "Multiply");
    multiply.preview?.show();
    expect([stage()[0].style.opacity, stage()[0].style.mixBlendMode]).toEqual(["0.5", "multiply"]);
    multiply.run();
    expect(saved()).toMatch(/data-name="Over".* data-opacity="0.5" data-blend="multiply"/);
  });
});

describe("a late pick", () => {
  it("relinks no image layer of the same name that took the asked one's place", async () => {
    const other = layer({ name: "Logo", src: "art/under.png" });
    const missing = newCanvasHtml(
      { width: 100, height: 80, layers: [layer({ name: "Logo", src: "art/logo.png" }), other] },
      PATH,
    );
    const { open, pane, deps, saved } = setup(missing, { "art/under.png": BOTH["art/under.png"] });
    await open();
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .btn")?.click();
    const answer = heldAnswer(deps);
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/logo2.png");
    pressRow(pane, 0);
    pane.keyEdit("delete");
    const deleted = saved();
    expect(deleted).toContain('data-src="art/under.png"');

    await answer({
      images: { "art/logo2.png": { path: "art/logo2.png", version: "l2" } },
      fonts: {},
      luts: {},
      models: {},
    });
    expect(saved()).toBe(deleted);
  });
});

describe("canvas settings", () => {
  const WIDE = layer({ name: "Wide", src: "art/top.png", x: 10, y: 10 });
  const PLACED = layer({ name: "Placed", src: "art/under.png", x: 20, y: 10 });
  const content = newCanvasHtml({ width: 100, height: 80, layers: [WIDE, PLACED] }, PATH);

  // Canvas settings' summary rows, label and value.
  function summary(pane: CanvasPane): string[][] {
    return [...(pane.controls?.querySelectorAll(".canvas-summary > .canvas-field") ?? [])].map((row) => [
      row.querySelector(".canvas-field-label")?.textContent ?? "",
      row.querySelector(".canvas-summary-value")?.textContent ?? "",
    ]);
  }
  const changeSizeButton = (pane: CanvasPane) =>
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-change-size") as HTMLButtonElement;

  // Canvas Size, opened over the pane's group.
  function sizeDialog(group: { element: HTMLElement }) {
    const panel = group.element.querySelector<HTMLElement>(".size-dialog-panel");
    if (!panel) return undefined;
    const input = (label: string) =>
      panel.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) as HTMLInputElement;
    const button = (label: string) =>
      [...panel.querySelectorAll<HTMLButtonElement>("button")].find(
        (one) => one.textContent === label,
      ) as HTMLButtonElement;
    return {
      panel,
      title: () => panel.querySelector(".dialog-title")?.textContent,
      type: (label: string, value: string) => {
        input(label).value = value;
        input(label).dispatchEvent(new Event("input"));
      },
      value: (label: string) => input(label).value,
      press: (label: string) => button(label).click(),
      button,
      selection: () => panel.querySelector(".size-dialog-selection")?.textContent,
    };
  }
  async function resized(
    group: { element: HTMLElement },
    edit: (dialog: NonNullable<ReturnType<typeof sizeDialog>>) => void,
  ) {
    const dialog = sizeDialog(group);
    if (!dialog) throw new Error("Canvas Size isn't open");
    edit(dialog);
    dialog.press("Resize");
    await vi.waitFor(() => expect(sizeDialog(group)).toBeUndefined());
  }

  it("opens Canvas Size from the status bar's size, sized as the canvas, its selection named", async () => {
    const { open, group } = setup(content, BOTH);
    document.body.append(group.element);
    await open();
    const action = group.reportReadout.mock.lastCall?.[1] as { label: string; run(): void };
    expect(action.label).toBe("Canvas size");
    action.run();

    const dialog = sizeDialog(group);
    expect(dialog?.title()).toBe("Canvas Size poster");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Width");
    expect([dialog?.value("Width"), dialog?.value("Height"), dialog?.value("Resolution")]).toEqual(["100", "80", ""]);
    expect(dialog?.selection()).toBe("Wide has no size of its own");
    expect(dialog?.button("Match Selection").disabled).toBe(true);
    dialog?.press("Cancel");
  });

  it("reapplies Fit and the manual percentages on a canvas resize and undo", async () => {
    const art = layer({
      name: "Art",
      src: "art/top.png",
      width: 200,
      height: 100,
      replacementFit: "fit",
      scaleX: 50,
      scaleY: 50,
    });
    const html = newCanvasHtml({ width: 100, height: 80, layers: [art] }, PATH);
    const { open, pane, saved, group, stage } = setup(html, BOTH);
    await open();
    const picture = () => stage()[0].querySelector("img") as HTMLImageElement;
    expect([picture().width, picture().height]).toEqual([50, 25]);
    pane.changeSize();
    await resized(group, (dialog) => dialog.type("Width", "240"));
    expect([picture().width, picture().height]).toEqual([80, 40]);
    expect(saved()).toContain("left: 80px; top: 20px;");
    expect(control<HTMLInputElement>(pane, "Layer width (%)").value).toBe("50");
    pane.element.querySelector<HTMLElement>(".canvas-stage")?.focus();
    pane.keyEdit("undo");
    expect([picture().width, picture().height]).toEqual([50, 25]);
  });

  it("moves the layers by the anchor's share of a resize, back where they were on the way back", async () => {
    const { open, pane, saved, deps, group } = setup(content, BOTH);
    await open();
    pane.changeSize();
    await resized(group, (dialog) => dialog.type("Width", "201"));
    expect(saved()).toContain('data-width="201" data-height="80"');
    expect(saved()).toContain('data-name="Wide" data-src="art/top.png" data-x="60" data-y="10"');
    pane.changeSize();
    await resized(group, (dialog) => dialog.type("Width", "100"));
    expect(saved()).toContain('data-name="Wide" data-src="art/top.png" data-x="10" data-y="10"');

    pane.changeSize();
    await resized(group, (dialog) => {
      dialog.panel.querySelector<HTMLButtonElement>('[aria-label="Anchor bottom right"]')?.click();
      dialog.type("Height", "40");
    });
    expect(saved()).toContain('data-width="100" data-height="40"');
    expect(saved()).toContain('data-name="Wide" data-src="art/top.png" data-x="10" data-y="-30"');
    expect(deps.lastSize.set).toHaveBeenLastCalledWith({ width: 100, height: 40 });

    // The anchor holds for the next Canvas Size.
    pane.changeSize();
    expect(
      sizeDialog(group)?.panel.querySelector('[aria-label="Anchor bottom right"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("sets a print resolution, shown in the summary and Info, and clears it", async () => {
    const { open, pane, saved, info, group } = setup(newCanvasHtml({ width: 1000, height: 800, layers: [] }, PATH));
    await open();
    pane.showCanvasSettings();
    expect(summary(pane)).toEqual([
      ["Size", "1000 × 800 px · 5:4"],
      ["Resolution", "None"],
    ]);

    changeSizeButton(pane).click();
    await resized(group, (dialog) => dialog.type("Resolution", "300"));
    expect(saved()).toContain('data-width="1000" data-height="800" data-ppi="300"');
    expect(summary(pane)).toContainEqual(["Resolution", "300 ppi · 8.5 × 6.8 cm"]);
    expect(info()).toContainEqual(["Print size", "8.5 × 6.8 cm at 300 ppi"]);

    changeSizeButton(pane).click();
    await resized(group, (dialog) => dialog.type("Resolution", ""));
    expect(saved()).not.toContain("data-ppi");
    expect(info().map(([key]) => key)).not.toContain("Print size");
  });

  it("matches the selected layer's size, moving the layers so that it fills the canvas", async () => {
    const { open, pane, saved, stage, group } = setup(content, BOTH);
    await open();
    const placed = stage()[1].querySelector("img") as HTMLImageElement;
    Object.defineProperty(placed, "naturalWidth", { value: 60 });
    Object.defineProperty(placed, "naturalHeight", { value: 40 });
    placed.dispatchEvent(new Event("load"));
    const row = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")].find(
      (one) => one.querySelector(".canvas-layer-name")?.textContent === "Placed",
    );
    row?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    pane.changeSize();
    expect(sizeDialog(group)?.selection()).toBe("Placed · 60 × 40");
    await resized(group, (dialog) => dialog.press("Match Selection"));
    expect(saved()).toContain('data-width="60" data-height="40"');
    expect(saved()).toContain('data-name="Placed" data-src="art/under.png" data-x="0" data-y="0"');
    expect(saved()).toContain('data-name="Wide" data-src="art/top.png" data-x="-10" data-y="0"');
  });

  it("opens a blank canvas at the last size made, its settings showing, and a size set there holds", async () => {
    const sun = { path: "art/sun.png", version: "s1" };
    naturalSizes.set(stillFileUrl(sun.path, sun.version), [240, 160]);
    const { open, pane, group, deps, saved, replaceImages } = setup("", {}, { width: 1080, height: 1350 });
    replaceImages({ "art/sun.png": sun });
    await open();
    expect(group.showControls).toHaveBeenCalled();
    expect(heading(pane)).toBe("Canvas");
    expect(pane.controls?.querySelector<HTMLElement>(".canvas-layer-strip")?.hidden).toBe(true);
    expect(summary(pane)[0]).toEqual(["Size", "1080 × 1350 px · 4:5"]);
    expect(group.reportReadout).toHaveBeenLastCalledWith("0 layers · 1080 × 1350", expect.anything());
    expect(saved()).toBeUndefined();

    changeSizeButton(pane).click();
    await resized(group, (dialog) => {
      dialog.type("Width", "500");
      dialog.type("Height", "625");
    });
    expect(saved()).toContain('data-width="500" data-height="625"');
    pane.addImage();
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/sun.png");
    await vi.waitFor(() => expect(saved()).toContain('data-name="sun"'));
    expect(saved()).toContain('data-width="500" data-height="625"');
    expect(saved()).toContain(
      'data-name="sun" data-src="art/sun.png" data-width="240" data-height="160" data-replacement-fit="crop" style="left: 130px; top: 232px;',
    );
    expect(deps.lastSize.set).toHaveBeenLastCalledWith({ width: 500, height: 625 });
  });

  it("names the size preset the canvas is, and Canvas Size marks it Current", async () => {
    setPresets({
      folders: [
        {
          kind: "sizes",
          written: "sizes/",
          path: "sizes",
          sizes: [
            {
              kind: "table",
              name: "Print.table.html",
              path: "sizes/Print.table.html",
              groups: [
                { name: "Paper", sizes: [{ name: "A4", width: 2480, height: 3508, ppi: 300 }] },
                { name: "", sizes: [{ name: "Square", width: 400, height: 400 }] },
              ],
            },
          ],
        },
      ],
    });
    try {
      const { open, pane, group, deps } = setup(newCanvasHtml({ width: 400, height: 400, ppi: 72, layers: [] }, PATH));
      await open();
      pane.showCanvasSettings();
      expect(summary(pane).map(([label]) => label)).toEqual(["Size", "Resolution"]);

      changeSizeButton(pane).click();
      await resized(group, (dialog) => {
        const a4 = [...dialog.panel.querySelectorAll<HTMLElement>(".size-dialog-tile")].find(
          (tile) => tile.querySelector(".size-dialog-tile-name")?.textContent === "A4",
        );
        a4?.click();
      });
      expect(summary(pane)).toEqual([
        ["Size", "2480 × 3508 px · 1:1.41"],
        ["Preset", "A4 · Print"],
        ["Resolution", "300 ppi · 21 × 29.7 cm"],
      ]);
      pane.changeSize();
      const current = sizeDialog(group)?.panel.querySelector(".size-dialog-tile.is-selected");
      expect(current?.querySelector(".size-dialog-current")?.textContent).toBe("Current");
      sizeDialog(group)?.press("Manage Presets");
      expect(deps.managePresets).toHaveBeenCalled();
    } finally {
      setPresets({ folders: [] });
    }
  });

  it("shows a read-only canvas's settings in place of Canvas Size, Change Size… off", async () => {
    const page = `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="4" data-height="4" data-blend="x"></ol></body></html>`;
    const { open, pane, group } = setup(page);
    await open();
    pane.changeSize();
    expect(sizeDialog(group)).toBeUndefined();
    expect(heading(pane)).toBe("Canvas");
    expect(summary(pane)[0]).toEqual(["Size", "4 × 4 px · 1:1"]);
    expect(changeSizeButton(pane).disabled).toBe(true);
  });
});

describe("text layers", () => {
  const SALE: CanvasTextLayer = {
    kind: "text",
    name: "Big sale",
    text: "Big sale",
    x: 10,
    y: 20,
    width: 200,
    size: 40,
    lineHeight: 1.2,
    color: "#112233",
    align: "center",
    opacity: 1,
  };
  const FONT = { "fonts/Display.woff2": { path: "fonts/Display.woff2", version: "f1" } };
  const withSale = (fields: Partial<CanvasTextLayer> = {}) =>
    newCanvasHtml({ width: 600, height: 400, layers: [{ ...SALE, ...fields }, TOP] }, PATH);
  const settingsText = (pane: { controls?: HTMLElement }) =>
    pane.controls?.querySelector(".canvas-layer-settings-body")?.textContent ?? "";
  const change = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("change"));
  };
  interface Row {
    label: string;
    run(): void;
    checked?(): boolean;
  }
  const lastMenu = (deps: { contextMenu: { open: Mock } }): Row[] => deps.contextMenu.open.mock.calls.at(-1)?.[0].items;

  it("adds one across the middle with its text selected, and saves what is typed, its name following", async () => {
    const { open, pane, deps, saved, stage, rows } = setup(
      newCanvasHtml({ width: 600, height: 400, layers: [TOP] }, PATH),
      BOTH,
    );
    await open();
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    lastMenu(deps)
      .find((item) => item.label === "Text")
      ?.run();
    expect(saved()).toContain(
      '<li data-type="text" data-name="Text" data-x="60" data-y="180" data-width="480" data-size="33" data-color="#000000" data-align="center"',
    );
    const typed = stage()[0];
    expect(typed.getAttribute("contenteditable")).toBe("plaintext-only");
    expect(document.activeElement).toBe(typed);
    expect(String(document.getSelection())).toBe("Text");

    typed.replaceChildren("Big ", document.createElement("br"), "sale");
    typed.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(stage()[0].hasAttribute("contenteditable")).toBe(false);
    expect(saved()).toContain('data-name="Big"');
    expect(saved()).toContain(">Big \nsale</li>");
    expect(rows()[0]).toEqual(["Big", ""]);
  });

  it("sets its text in its linked font file's face, the default face behind it", async () => {
    const { open, stage, info } = setup(withSale({ font: "fonts/Display.woff2" }), BOTH, undefined, { fonts: FONT });
    await open();
    expect(stage()[0].style.fontFamily).toMatch(/^pragma-canvas-font-\d+, pragma-canvas-default$/);
    expect(stage()[0].textContent).toBe("Big sale");
    expect(info()).toContainEqual(["Layers", "1 image, 1 text"]);
    expect(info()).toContainEqual(["Linked", "2 files"]);
  });

  it("says its font file is missing, sets it in the default font, and relinks it", async () => {
    const { open, pane, deps, saved, stage, rows, info, replaceFonts } = setup(
      withSale({ font: "fonts/Display.woff2" }),
      BOTH,
    );
    await open();
    expect(rows()[0]).toEqual(["Big sale", "Missing font"]);
    expect(stage()[0].style.fontFamily).toBe("pragma-canvas-default");
    expect(info()).toContainEqual(["Linked", "2 files, 1 missing"]);
    expect(settingsText(pane)).toContain(
      "fonts/Display.woff2 isn't in the space. The text is set in DINish until it's relinked.",
    );
    replaceFonts({ "fonts/Other.ttf": { path: "fonts/Other.ttf", version: "o1" } });
    [...(pane.controls?.querySelectorAll<HTMLButtonElement>(".canvas-layer-settings-body .btn") ?? [])]
      .find((button) => button.textContent === "Relink…")
      ?.click();
    deps.pickFont.mock.calls.at(-1)?.[3]("fonts/Other.ttf");
    await vi.waitFor(() => expect(saved()).toContain('data-font="fonts/Other.ttf"'));
    expect(saved()).toContain("@font-face { font-family: 'fonts/Other.ttf'; src: url('fonts/Other.ttf'); }");
    expect(rows()[0]).toEqual(["Big sale", ""]);
  });

  it("relinks the font of no text layer of the same name that took the asked one's place", async () => {
    const { open, pane, deps, saved } = setup(
      newCanvasHtml(
        { width: 600, height: 400, layers: [{ ...SALE, font: "fonts/Display.woff2" }, { ...SALE, y: 200 }, TOP] },
        PATH,
      ),
      BOTH,
    );
    await open();
    [...(pane.controls?.querySelectorAll<HTMLButtonElement>(".canvas-layer-settings-body .btn") ?? [])]
      .find((button) => button.textContent === "Relink…")
      ?.click();
    const answer = heldAnswer(deps);
    deps.pickFont.mock.calls.at(-1)?.[3]("fonts/Other.ttf");
    pressRow(pane, 0);
    pane.keyEdit("delete");
    const deleted = saved();
    expect(deleted).toContain('data-y="200"');
    await answer({
      images: {},
      fonts: { "fonts/Other.ttf": { path: "fonts/Other.ttf", version: "o1" } },
      luts: {},
      models: {},
    });
    expect(saved()).toBe(deleted);
    expect(deleted).not.toContain("fonts/Other.ttf");
  });

  it("draws and saves its text as typed in its settings, and saves size, line height, align and box width", async () => {
    const { open, pane, deps, saved, stage } = setup(withSale(), BOTH);
    await open();
    const text = control<HTMLTextAreaElement>(pane, "Text");
    text.value = "Half price\ntoday";
    text.dispatchEvent(new Event("input"));
    expect(stage()[0].textContent).toBe("Half price\ntoday");
    expect(saved()).toContain(">Half price\ntoday</li>");
    expect(control<HTMLTextAreaElement>(pane, "Text")).toBe(text);
    change(control<HTMLTextAreaElement>(pane, "Text"), "Half price\ntoday");
    expect(saved()).toContain('data-name="Half price"');
    expect(saved()).toContain(">Half price\ntoday</li>");
    enter(control<HTMLInputElement>(pane, "Size"), "64");
    expect(saved()).toContain('data-size="64"');
    enter(control<HTMLInputElement>(pane, "Line height"), "1.5");
    expect(saved()).toContain('data-line-height="1.5"');
    control<HTMLButtonElement>(pane, "Left").click();
    expect(saved()).not.toContain("data-align");
    expect(control<HTMLButtonElement>(pane, "Left").getAttribute("aria-pressed")).toBe("true");
    enter(control<HTMLInputElement>(pane, "X"), "30");
    expect(saved()).toContain('data-x="30"');
    enter(control<HTMLInputElement>(pane, "Box width"), "");
    expect(saved()).not.toMatch(/data-type="text"[^>]*data-width/);
    expect(saved()).toContain("width: max-content");
    expect(deps.contextMenu.open).not.toHaveBeenCalled();
  });

  it("draws and saves tracking typed or picked from its presets, leaving 0 out of the file", async () => {
    const { open, pane, deps, saved, stage } = setup(withSale(), BOTH);
    await open();
    const tracking = control<HTMLInputElement>(pane, "Tracking");
    expect(tracking.value).toBe("0");
    enter(tracking, "80");
    expect(saved()).toContain('data-tracking="80"');
    expect(stage()[0].style.letterSpacing).toBe("0.08em");
    control<HTMLButtonElement>(pane, "Show tracking presets").click();
    const items = deps.contextMenu.open.mock.calls.at(-1)?.[0].items as { label: string; run(): void }[];
    expect(items.map((item) => item.label)).toEqual([
      "-100",
      "-75",
      "-50",
      "-25",
      "-10",
      "-5",
      "0",
      "5",
      "10",
      "25",
      "50",
      "75",
      "100",
      "200",
    ]);
    items.find((item) => item.label === "-25")?.run();
    expect(saved()).toContain('data-tracking="-25"');
    expect(control<HTMLInputElement>(pane, "Tracking").value).toBe("-25");
    enter(control<HTMLInputElement>(pane, "Tracking"), "-5000");
    expect(saved()).toContain('data-tracking="-1000"');
    enter(control<HTMLInputElement>(pane, "Tracking"), "0");
    expect(saved()).toBe(flatTags(withSale()));
  });

  it("applies fractional and negative angles to text and resets without changing its layout", async () => {
    const { open, pane, stage, saved } = setup(withSale(), BOTH);
    await open();
    const angle = control<HTMLInputElement>(pane, "Rotation");
    enter(angle, "-12.34");
    expect(angle.value).toBe("-12.34°");
    expect(stage()[0].style.transform).toBe("rotate(347.66deg)");
    expect(saved()).toContain('data-rotation="347.66"');
    control<HTMLButtonElement>(pane, "Reset rotation").click();
    expect(saved()).toBe(flatTags(withSale()));
  });

  it("labels each text field inside its box and shows its color as a swatch alone", async () => {
    const { open, pane } = setup(withSale(), BOTH);
    await open();
    const body = pane.controls?.querySelector(".canvas-layer-settings-body");
    expect(body?.lastElementChild).toBe(control(pane, "Text"));
    const rows = [...(body?.querySelectorAll<HTMLElement>(".canvas-text-row") ?? [])];
    const named = (row: HTMLElement, selector: string) =>
      [...row.querySelectorAll(selector)].map((part) => part.getAttribute("aria-label"));
    expect(named(rows[1], "input[type=range]")).toEqual(["Size", "Line height", "Tracking"]);
    expect(rows.map((row) => named(row, "[aria-label]:not(input[type=range])"))).toEqual([
      ["Font: DINish", "Weight: Regular", "Text color: #112233", "Align", "Left", "Center", "Right"],
      [
        "Size",
        "Show size presets",
        "Line height",
        "Show line height presets",
        "Tracking",
        "Show tracking presets",
        "X",
        "Y",
        "Box width",
      ],
    ]);
    const swatch = control<HTMLButtonElement>(pane, "Text color: #112233");
    expect(swatch.textContent).toBe("");
    expect(swatch.querySelector<HTMLElement>(".canvas-text-swatch-fill")?.style.background).toBe("rgb(17, 34, 51)");
    expect([...rows[1].querySelectorAll(".field-mark")].map((mark) => mark.textContent)).toEqual([
      "",
      "",
      "",
      "X",
      "Y",
      "W",
    ]);
    expect(control<HTMLInputElement>(pane, "Box width").placeholder).toBe("Auto");
    expect(control<HTMLInputElement>(pane, "Rotation").value).toBe("0°");
    expect(control<HTMLButtonElement>(pane, "Center").getAttribute("aria-pressed")).toBe("true");
    expect(body?.querySelector(".canvas-field")).toBeNull();
  });

  it("draws a size as its label is dragged and saves it once, on release", async () => {
    const { open, pane, saved, stage } = setup(withSale(), BOTH);
    await open();
    const before = saved();
    const mark = control<HTMLInputElement>(pane, "Size").parentElement?.querySelector<HTMLElement>(".field-mark");
    if (!mark) throw new Error("no Size label");
    const pointer = (type: string, clientX: number) =>
      mark.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, cancelable: true, button: 0, clientX }));
    pointer("pointerdown", 100);
    pointer("pointermove", 120);
    expect(stage()[0].getAttribute("style")).toContain("font-size: 50px");
    expect(saved()).toBe(before);
    pointer("pointerup", 120);
    expect(saved()).toContain('data-size="50"');
    expect(control<HTMLInputElement>(pane, "Size").value).toBe("50 px");
  });

  it("draws a color as it is dragged in the picker, saving it once it settles, and drops one left unpicked", async () => {
    const { open, pane, saved, stage } = setup(withSale(), BOTH);
    await open();
    const before = saved();
    const fill = () =>
      pane.controls?.querySelector<HTMLElement>(".canvas-text-font .canvas-text-swatch-fill")?.style.background;
    control<HTMLButtonElement>(pane, "Text color: #112233").click();
    typeHex("#ff0000");
    expect(stage()[0].getAttribute("style")).toContain("color: #ff0000");
    expect(fill()).toBe("rgb(255, 0, 0)");
    expect(saved()).toBe(before);
    typeHex("#ff0000", true);
    expect(saved()).toContain('data-color="#ff0000"');
    escapePicker();
    expect(saved()).toContain('data-color="#112233"');
    control<HTMLButtonElement>(pane, "Text color: #112233").click();
    typeHex("#0000ff");
    expect(stage()[0].getAttribute("style")).toContain("color: #0000ff");
    escapePicker();
    expect(stage()[0].getAttribute("style")).toContain("color: #112233");
    expect(fill()).toBe("rgb(17, 34, 51)");
    expect(saved()).toContain('data-color="#112233"');
  });

  it("keeps its fields and their focus as a change redraws them", async () => {
    const { open, pane, deps, saved } = setup(withSale(), BOTH);
    await open();
    const x = control<HTMLInputElement>(pane, "X");
    x.focus();
    enter(x, "30");
    expect(saved()).toContain('data-x="30"');
    expect([control(pane, "X"), document.activeElement]).toEqual([x, x]);

    const size = control<HTMLInputElement>(pane, "Size");
    const chevron = control<HTMLButtonElement>(pane, "Show size presets");
    chevron.click();
    lastMenu(deps)
      .find((item) => item.label === "72 px")
      ?.run();
    expect(saved()).toContain('data-size="72"');
    expect([control(pane, "Size"), control(pane, "Show size presets")]).toEqual([size, chevron]);
    expect(size.value).toBe("72 px");
    pane.keyEdit("undo");
    expect([size.value, saved()?.includes('data-size="72"')]).toEqual(["40 px", false]);
  });

  it("lists common sizes and line heights under their chevrons, the shown one checked", async () => {
    const { open, pane, deps, saved } = setup(withSale(), BOTH);
    await open();
    control<HTMLButtonElement>(pane, "Show size presets").click();
    expect(lastMenu(deps).map((item) => item.label)).toEqual(
      [8, 10, 12, 14, 18, 24, 30, 36, 48, 60, 72, 96, 120, 144, 200].map((n) => `${n} px`),
    );
    control<HTMLButtonElement>(pane, "Show line height presets").click();
    const heights = lastMenu(deps);
    expect(heights.map((item) => item.label)).toEqual(["1", "1.1", "1.2", "1.25", "1.3", "1.4", "1.5", "1.75", "2"]);
    expect(heights.filter((item) => item.checked?.()).map((item) => item.label)).toEqual(["1.2"]);
    heights.find((item) => item.label === "1.5")?.run();
    expect(saved()).toContain('data-line-height="1.5"');
    enter(control<HTMLInputElement>(pane, "Size"), "64 px");
    expect(saved()).toContain('data-size="64"');
  });

  const REGULAR = { weight: 400, name: "Regular" };
  const family = (name: string, ...named: FontWeight[]): CanvasFontFamily => ({
    name,
    weights: { named: named.length ? named : [REGULAR] },
  });
  const weightButton = (pane: Pane) => {
    const button = pane.controls?.querySelector<HTMLButtonElement>('.canvas-text-font [data-tooltip="Weight"]');
    if (!button) throw new Error("no Weight picker");
    return button;
  };
  interface WeightRow extends Row {
    font?: string;
    preview?: { show(): void; end(): void };
  }
  const openWeights = (pane: Pane, deps: { contextMenu: { open: Mock } }) => {
    weightButton(pane).click();
    const [{ slider }] = deps.contextMenu.open.mock.lastCall as [MenuOpenOptions];
    if (!slider) throw new Error("no slider");
    const rows = lastMenu(deps) as WeightRow[];
    const row = (label: string) => {
      const found = rows.find((item) => item.label === label);
      if (!found) throw new Error(`no ${label}`);
      return found;
    };
    const checked = () => rows.filter((item) => item.checked?.()).map((item) => item.label);
    return { labels: rows.map((item) => item.label), row, checked, slider };
  };

  it("lists the weights its font file holds, draws one pointed at and saves the one picked", async () => {
    const named = [REGULAR, { weight: 700, name: "Bold" }, { weight: 900, name: "Black" }];
    const fonts = { "fonts/Display.woff2": { ...FONT["fonts/Display.woff2"], weights: { named } } };
    const content = withSale({ font: "fonts/Display.woff2", weight: 700 });
    const { open, pane, deps, saved, stage } = setup(content, BOTH, undefined, { fonts });
    await open();
    expect(weightButton(pane).textContent).toBe("Bold");
    expect(stage()[0].style.fontWeight).toBe("700");
    const { labels, row, checked } = openWeights(pane, deps);
    expect([labels, checked()]).toEqual([["Regular", "Bold", "Black"], ["Bold"]]);
    expect(row("Black")).toMatchObject({ style: { "font-weight": "900" } });
    expect(row("Black").font?.replaceAll('"', "")).toBe(stage()[0].style.fontFamily);
    row("Black").preview?.show();
    expect(stage()[0].style.fontWeight).toBe("900");
    row("Black").preview?.end();
    expect(stage()[0].style.fontWeight).toBe("700");
    row("Bold").run();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    row("Black").run();
    expect(saved()).toContain('data-weight="900"');
    expect([weightButton(pane).textContent, openWeights(pane, deps).checked()]).toEqual(["Black", ["Black"]]);
    openWeights(pane, deps).row("Regular").run();
    expect(saved()).toBe(flatTags(withSale({ font: "fonts/Display.woff2" })));
  });

  it("thickens its letters from the slider under its weights, saving where it is let go", async () => {
    const { open, pane, deps, saved, stage } = setup(withSale(), BOTH);
    await open();
    const { labels, slider } = openWeights(pane, deps);
    expect(labels).toEqual(["Light", "Regular", "Medium", "SemiBold", "Bold", "Heavy", "Black"]);
    for (const [stop, em] of [
      ["1", "0.02"],
      ["2.5", "0.05"],
    ]) {
      slider.preview?.show(stop);
      expect(stage()[0].getAttribute("style")).toContain(`-webkit-text-stroke: ${em}em #112233`);
    }
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    slider.preview?.end();
    expect(stage()[0].getAttribute("style")).not.toContain("text-stroke");
    slider.change("2.5");
    expect(saved()).toContain('data-weight="400 2.5"');
    const button = weightButton(pane);
    expect([button.textContent, button.getAttribute("aria-label")]).toEqual([
      ...["Regular +2.5%", "Weight: Regular, thickened 2.5%"],
    ]);
    const again = openWeights(pane, deps);
    expect(again.slider.value).toBe("2.5");
    again.row("Bold").run();
    expect(saved()).toContain('data-weight="700 2.5"');
    openWeights(pane, deps).slider.change("0");
    expect(saved()).toContain('data-weight="700"');
  });

  it("keeps its weight in another font, named by the closest that font has", async () => {
    const families = [family("Golf Serif"), family("India Sans", REGULAR, { weight: 600, name: "Demi" })];
    const { open, pane, deps, saved } = setup(withSale({ weight: 700, thicken: 1 }), BOTH, undefined, { families });
    await open();
    for (const [name, weight, shown] of [
      ["India Sans", "Demi", "Demi +1%"],
      ["Golf Serif", "Regular", "Regular +1%"],
      ["DINish", "Bold", "Bold +1%"],
    ]) {
      pane.controls?.querySelector<HTMLButtonElement>(".canvas-font-picker")?.click();
      await vi.waitFor(() => expect(lastMenu(deps).map((item) => item.label)).toContain(name));
      lastMenu(deps)
        .find((item) => item.label === name)
        ?.run();
      expect(saved()).toContain('data-weight="700 1"');
      expect(weightButton(pane).textContent).toBe(shown);
      expect(openWeights(pane, deps).checked()).toEqual([weight]);
    }
  });

  it("names the weight of an installed family once the fonts installed are listed", async () => {
    const listed = Promise.withResolvers<{ families: CanvasFontFamily[] }>();
    const { open, pane, deps } = setup(withSale({ fontFamily: "India Sans", weight: 600 }), BOTH);
    deps.fetchFonts.mockReturnValue(listed.promise);
    await open();
    expect(weightButton(pane).textContent).toBe("SemiBold");
    const [font, weight] = [pane.controls?.querySelector(".canvas-font-picker"), weightButton(pane)];
    listed.resolve({ families: [family("India Sans", REGULAR, { weight: 600, name: "Demi" })] });
    await vi.waitFor(() => expect(weight.textContent).toBe("Demi"));
    expect([pane.controls?.querySelector(".canvas-font-picker"), weightButton(pane)]).toEqual([font, weight]);
  });

  it("asks for the letters as they are set, one stroke along them alone", async () => {
    const stroke = { width: 3, color: "#00ff00", position: "outside" } as const;
    const { open, deps } = setup(
      newCanvasHtml(
        {
          ...{ width: 600, height: 400 },
          layers: [{ ...SALE, weight: 700, stroke }, { ...SALE, thicken: 2, stroke }, TOP],
        },
        PATH,
      ),
      BOTH,
    );
    await open();
    await vi.waitFor(() => expect(deps.fetchTextOutlines).toHaveBeenCalledTimes(2));
    expect(deps.fetchTextOutlines.mock.calls.map(([{ layer }]) => [layer.weight, layer.thicken, layer.stroke])).toEqual(
      expect.arrayContaining([
        [700, undefined, stroke],
        [undefined, 2, undefined],
      ]),
    );
  });

  it("offers a font file, the default font and the installed families, and saves the one picked", async () => {
    const { open, pane, deps, saved } = setup(withSale({ font: "fonts/Display.woff2" }), BOTH, undefined, {
      fonts: FONT,
      families: [family("India Sans"), family("Golf Serif")],
    });
    await open();
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-font-picker")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    expect(lastMenu(deps).map((item) => item.label)).toEqual([
      "Display",
      "Font file…",
      "DINish",
      "Golf Serif",
      "India Sans",
    ]);
    lastMenu(deps)
      .find((item) => item.label === "India Sans")
      ?.run();
    expect(saved()).toContain('data-font-family="India Sans"');
    expect(saved()).not.toContain("data-font=");
    expect(saved()).not.toContain('data-role="fonts"');
    expect(pane.controls?.querySelector(".canvas-font-picker")?.textContent).toBe("India Sans");
  });

  it("says when the family it names isn't installed where its picture is drawn", async () => {
    const { open, pane, stage } = setup(withSale({ fontFamily: "Nope" }), BOTH, undefined, {
      families: [family("India Sans")],
    });
    await open();
    await vi.waitFor(() =>
      expect(settingsText(pane)).toContain("Nope isn't installed on this computer, so the text is set in DINish."),
    );
    expect(stage()[0].style.fontFamily).toBe("pragma-canvas-default");
  });
});

describe("adjustment layers", () => {
  interface Row {
    label: string;
    run?(): void;
    checked?(): boolean;
    submenu?: Row[];
  }
  const lastMenu = (deps: { contextMenu: { open: Mock } }): Row[] => deps.contextMenu.open.mock.calls.at(-1)?.[0].items;
  const addAdjustment = (pane: Pane, deps: { contextMenu: { open: Mock } }, label: string) => {
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    const items: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    const submenu = items.find((item) => item.label === "Adjustment")?.submenu ?? [];
    return {
      labels: submenu.map((item) => item.label),
      run: () => submenu.find((item) => item.label === label)?.run?.(),
    };
  };

  it("adds one above the selected layer from + › Adjustment, named for its filter and set to change something", async () => {
    const { open, pane, deps, rows, saved, stage, info } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    const sepia = addAdjustment(pane, deps, "Sepia");
    expect(sepia.labels).toEqual([
      "Brightness/Contrast",
      "Hue/Saturation",
      "Grayscale",
      "Sepia",
      "Invert",
      "Levels",
      "Curves",
      "Channel mixer",
      "Color grading",
      "LUT",
      "Vignette",
      "Film",
    ]);
    sepia.run();
    addAdjustment(pane, deps, "Sepia").run();
    addAdjustment(pane, deps, "Invert").run();

    expect(rows()).toEqual([
      ["Top", ""],
      ["Invert", ""],
      ["Sepia 2", ""],
      ["Sepia", ""],
      ["Under", ""],
    ]);
    expect(heading(pane)).toBe("Adjustment");
    expect(saved()).toContain(
      '<li data-type="invert" data-name="Invert" data-settings="100%" style="width: 4px; height: 4px; backdrop-filter: invert(100%); z-index: 4"></li>',
    );
    expect(saved()).toContain(
      '<ol data-role="layers" data-width="4" data-height="4" style="width: 4px; height: 4px; filter: opacity(1)">',
    );
    expect(stage()[1].getAttribute("style")).toBe("width: 4px; height: 4px; backdrop-filter: invert(100%); z-index: 4");
    expect(stage()[1].querySelector("img")).toBeNull();
    expect(pane.element.querySelector<HTMLElement>(".canvas-box")?.style.filter).toBe("opacity(1)");
    expect(info()).toContainEqual(["Layers", "2 images, 3 adjustments"]);
    expect(pane.layers.element.querySelector(".canvas-layer-row .canvas-layer-thumb.adjustment")).not.toBeNull();
  });

  it("fills the canvas from + › Solid color, saving the picked color and restoring a cancelled preview", async () => {
    const { open, pane, deps, rows, saved, stage, info } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    const items: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    items.find((item) => item.label === "Solid color")?.run?.();
    expect(rows()).toEqual([
      ["Top", ""],
      ["Solid color", ""],
      ["Under", ""],
    ]);
    expect(heading(pane)).toBe("Solid color");
    expect(info()).toContainEqual(["Layers", "2 images, 1 solid color"]);
    const fill = () => stage()[1].querySelector("svg path")?.getAttribute("fill");
    expect(fill()).toBe("#000000");
    // It covers the canvas, so a press on it has to reach the layers below.
    expect(stage()[1].classList.contains("nopan")).toBe(false);
    const before = saved();
    control<HTMLButtonElement>(pane, "Solid color: #000000").click();
    typeHex("#336699");
    expect(fill()).toBe("#336699");
    expect(saved()).toBe(before);
    escapePicker();
    expect(fill()).toBe("#000000");
    control<HTMLButtonElement>(pane, "Solid color: #000000").click();
    typeHex("#336699", true);
    expect(parseCanvasFile(saved() ?? "")?.layers[1]).toMatchObject({ kind: "solid", color: "#336699", opacity: 1 });
    const thumb = pane.layers.element.querySelectorAll(".canvas-layer-thumb")[1];
    expect(thumb.querySelector("path")?.getAttribute("fill")).toBe("#336699");
    escapePicker();
    expect(saved()).toBe(before);
  });

  it("opens neutral Levels, previews without saving and resets all edited channels in one step", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings .canvas-section-toggle")?.click();
    addAdjustment(pane, deps, "Levels").run();
    expect(pane.controls?.querySelector<HTMLElement>(".canvas-layer-settings-body")?.hidden).toBe(false);
    expect(pane.layers.element.querySelector(".canvas-layer-adjustment-glyph.levels")).not.toBeNull();
    expect(rows()[1]).toEqual(["Levels", ""]);
    const neutral = saved();
    expect(neutral).toContain('data-settings="rgb(0 1 255 0 255)"');
    expect(stage()[1].getAttribute("style")).not.toContain("backdrop-filter");

    const editor = pane.controls?.querySelector(".canvas-levels");
    if (!editor) throw new Error("no Levels editor");
    const gamma = () => {
      const field = editor.querySelector<HTMLInputElement>('input[aria-label="Gamma"]');
      if (!field) throw new Error("no gamma field");
      return field;
    };
    const key = (key: string) => gamma().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    key("ArrowUp");
    expect(stage()[1].getAttribute("style")).toContain("backdrop-filter: url(");
    expect(saved()).toBe(neutral);
    key("Escape");
    expect(stage()[1].getAttribute("style")).not.toContain("backdrop-filter");
    enter(gamma(), "1.25");
    [...editor.querySelectorAll("button")].find((button) => button.textContent === "G")?.click();
    enter(gamma(), "0.75");
    const changed = saved();
    expect(changed).toContain('data-settings="rgb(0 1.25 255 0 255) g(0 0.75 255 0 255)"');
    expect(rows()[1]).toEqual(["Levels", ""]);
    const reset = control<HTMLButtonElement>(pane, "Reset all channels");
    reset.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }));
    reset.click();
    expect(saved()).toBe(neutral);
    pane.keyEdit("undo");
    expect(saved()).toBe(changed);
    expect(pane.controls?.querySelector(".canvas-levels")).toBe(editor);
  });

  it("adds neutral Curves, previews one channel and undoes the whole drag in one step", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings .canvas-section-toggle")?.click();
    addAdjustment(pane, deps, "Curves").run();
    expect(pane.controls?.querySelector<HTMLElement>(".canvas-layer-settings-body")?.hidden).toBe(false);
    const neutral = saved();
    expect(neutral).toContain('data-settings="rgb(0 0, 255 255)"');
    expect(rows()[1]).toEqual(["Curves", ""]);
    expect(stage()[1].getAttribute("style")).not.toContain("backdrop-filter");

    const editor = pane.controls?.querySelector(".canvas-curves");
    const graph = editor?.querySelector<HTMLElement>(".canvas-curves-graph");
    if (!graph) throw new Error("no curves editor");
    editor?.querySelector<HTMLButtonElement>(".canvas-curves-r")?.click();
    vi.spyOn(graph, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 255, 255));
    const point = (type: string, y: number) =>
      graph.dispatchEvent(
        new PointerEvent(type, { pointerId: 1, clientX: 128, clientY: 255 - y, button: 0, bubbles: true }),
      );
    point("pointerdown", 128);
    point("pointermove", 160);
    point("pointermove", 200);
    expect(saved()).toBe(neutral);
    expect(stage()[1].getAttribute("style")).toContain("backdrop-filter: url(");
    point("pointerup", 200);
    const changed = saved();
    expect(changed).toContain('data-settings="r(0 0, 128 200, 255 255)"');
    expect(rows()[1]).toEqual(["Curves", ""]);
    expect(deps.scheduleSave).toHaveBeenCalledTimes(2);
    expect(pane.canKeyEdit("delete")).toBe(false);
    pane.keyEdit("undo");
    expect(saved()).toBe(neutral);
    pane.keyEdit("redo");
    expect(saved()).toBe(changed);
    expect(pane.controls?.querySelector(".canvas-curves")).toBe(editor);
    pressRow(pane, 0);
    expect(pane.controls?.querySelector(".canvas-curves")).toBeNull();
    pressRow(pane, 1);
    expect(pane.controls?.querySelector(".canvas-curves-graph")?.getAttribute("data-channel")).toBe("rgb");
  });

  it("draws its amount as its label is dragged and saves it once, on release", async () => {
    const content = newCanvasHtml({ width: 4, height: 4, layers: [WARM, TOP, UNDER] }, PATH);
    const { open, pane, rows, saved, stage } = setup(content, BOTH);
    await open();
    pressRow(pane, 0);
    const amount = control<HTMLInputElement>(pane, "Sepia");
    expect(amount.value).toBe("50%");
    const mark = amount.parentElement?.querySelector<HTMLElement>(".field-mark");
    if (!mark) throw new Error("no Sepia label");
    const pointer = (type: string, clientX: number) =>
      mark.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, cancelable: true, button: 0, clientX }));
    pointer("pointerdown", 100);
    pointer("pointermove", 80);
    expect(stage()[0].getAttribute("style")).toContain("backdrop-filter: sepia(40%)");
    expect(amount.value).toBe("40%");
    expect(saved()).toBeUndefined();
    pointer("pointerup", 80);
    expect(changedLines(flatTags(content), saved() ?? "")).toEqual([
      '    <li data-type="sepia" data-name="Warm" data-settings="40%" style="width: 4px; height: 4px; backdrop-filter: sepia(40%); z-index: 3"></li>',
    ]);
    expect(rows()[0]).toEqual(["Warm", ""]);
    expect(control(pane, "Sepia")).toBe(amount);
  });

  it("saves an amount typed or picked from its list, which holds the one that changes nothing", async () => {
    const { open, pane, deps, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [WARM, TOP] }, PATH), BOTH);
    await open();
    pressRow(pane, 0);
    const amount = control<HTMLInputElement>(pane, "Sepia");
    amount.focus();
    enter(amount, "40");
    expect(saved()).toContain('data-settings="40%"');
    expect([control(pane, "Sepia"), document.activeElement]).toEqual([amount, amount]);
    expect(amount.value).toBe("40%");
    enter(amount, "500%");
    expect(saved()).toContain('data-settings="100%"');
    expect(pane.controls?.querySelector(".canvas-slider-reset")).toBeNull();

    control<HTMLButtonElement>(pane, "Show sepia presets").click();
    const items = lastMenu(deps);
    expect(items.map((item) => item.label)).toEqual(["0%", "10%", "25%", "50%", "75%", "90%", "100%"]);
    expect(items.filter((item) => item.checked?.()).map((item) => item.label)).toEqual(["100%"]);
    items.find((item) => item.label === "0%")?.run?.();
    expect(saved()).toContain('data-settings="0%"');
    expect(amount.value).toBe("0%");
  });

  it("sets Brightness and Contrast on sliders: a drag draws, its release, a typed value or a double click saves", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    addAdjustment(pane, deps, "Brightness/Contrast").run();
    expect(saved()).toContain('data-name="Brightness/Contrast" data-settings="100% 100%"');
    expect(rows()[1]).toEqual(["Brightness/Contrast", ""]);
    const slider = (label: string) =>
      control<HTMLInputElement>(pane, label).parentElement?.querySelector<HTMLInputElement>("input[type=range]");
    const brightness = slider("Brightness");
    if (!brightness) throw new Error("no Brightness slider");
    expect([brightness.min, brightness.max, brightness.value]).toEqual(["0", "200", "100"]);

    const neutral = saved();
    brightness.value = "130";
    brightness.dispatchEvent(new Event("input"));
    expect(stage()[1].getAttribute("style")).toContain("backdrop-filter: brightness(130%) contrast(100%)");
    expect(control<HTMLInputElement>(pane, "Brightness").value).toBe("130%");
    expect(saved()).toBe(neutral);
    brightness.dispatchEvent(new Event("change"));
    expect(saved()).toContain('data-settings="130% 100%"');
    expect(rows()[1]).toEqual(["Brightness/Contrast", ""]);

    enter(control<HTMLInputElement>(pane, "Contrast"), "80");
    expect(saved()).toContain('data-settings="130% 80%"');
    expect(slider("Contrast")?.value).toBe("80");
    enter(control<HTMLInputElement>(pane, "Contrast"), "500%");
    expect(saved()).toContain('data-settings="130% 200%"');

    brightness.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(saved()).toContain('data-settings="100% 200%"');
    expect([slider("Brightness"), brightness.value]).toEqual([brightness, "100"]);
  });

  it("sets Hue, Saturation and Lightness on sliders, below zero with a minus sign, drawn through its SVG filter", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    addAdjustment(pane, deps, "Hue/Saturation").run();
    expect(saved()).toContain('data-name="Hue/Saturation" data-settings="0 0 0"');
    expect(rows()[1]).toEqual(["Hue/Saturation", ""]);
    const slider = (label: string) =>
      control<HTMLInputElement>(pane, label).parentElement?.querySelector<HTMLInputElement>("input[type=range]");
    const hue = slider("Hue");
    if (!hue) throw new Error("no Hue slider");
    expect([hue.min, hue.max, hue.value]).toEqual(["-180", "180", "0"]);
    expect(["min", "max"].map((end) => slider("Lightness")?.getAttribute(end))).toEqual(["-100", "100"]);
    const tracks = ["Hue", "Saturation", "Lightness"].map((label) => slider(label)?.dataset.track);
    expect(tracks).toEqual(["hue", "gray-color", "black-white"]);

    const neutral = saved();
    hue.value = "-16";
    hue.dispatchEvent(new Event("input"));
    const id = "adjustment-hue-saturation-m16-0-0-normal";
    expect(stage()[1].getAttribute("style")).toContain(`backdrop-filter: url('#${id}')`);
    expect(pane.element.querySelector(`.canvas-filters svg filter#${id}`)).not.toBeNull();
    expect(control<HTMLInputElement>(pane, "Hue").value).toBe("\u221216°");
    expect(saved()).toBe(neutral);
    hue.dispatchEvent(new Event("change"));
    expect(saved()).toContain('data-settings="-16 0 0"');
    expect(rows()[1]).toEqual(["Hue/Saturation", ""]);

    enter(control<HTMLInputElement>(pane, "Lightness"), "-10");
    expect(saved()).toContain('data-settings="-16 0 -10"');
    expect(control<HTMLInputElement>(pane, "Lightness").value).toBe("\u221210");
    enter(control<HTMLInputElement>(pane, "Saturation"), "\u221230");
    expect(saved()).toContain('data-settings="-16 -30 -10"');
    expect(slider("Saturation")?.value).toBe("-30");
    enter(control<HTMLInputElement>(pane, "Saturation"), "500");
    expect(saved()).toContain('data-settings="-16 100 -10"');

    hue.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(saved()).toContain('data-settings="0 100 -10"');
    expect(rows()[1]).toEqual(["Hue/Saturation", ""]);
  });

  it("mixes a channel on sliders, drawn through its SVG filter and undone in one step", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    addAdjustment(pane, deps, "Channel mixer").run();
    const neutral = saved();
    expect(neutral).toContain('data-name="Channel mixer" data-settings="r(100 0 0 0)"');
    expect(rows()[1]).toEqual(["Channel mixer", ""]);
    expect(pane.layers.element.querySelector(".canvas-layer-adjustment-glyph.channel-mixer")).not.toBeNull();
    expect(stage()[1].getAttribute("style")).not.toContain("backdrop-filter");

    const green = control(pane, "Green").parentElement?.querySelector<HTMLInputElement>("input[type=range]");
    if (!green) throw new Error("no Green slider");
    const press = (on: HTMLElement) =>
      on.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }));
    press(green);
    green.value = "-30";
    green.dispatchEvent(new Event("input"));
    const id = "adjustment-channel-mixer-r-100-m30-0-0-normal";
    expect(stage()[1].getAttribute("style")).toContain(`backdrop-filter: url('#${id}')`);
    expect(pane.element.querySelector(`.canvas-filters svg filter#${id}`)).not.toBeNull();
    expect(saved()).toBe(neutral);
    green.dispatchEvent(new Event("change"));
    expect(saved()).toContain('data-settings="r(100 -30 0 0)"');
    const monochrome = control<HTMLButtonElement>(pane, "Monochrome");
    press(monochrome);
    monochrome.click();
    expect(saved()).toContain('data-settings="r(100 -30 0 0) gray(21 72 7 0)"');
    pane.keyEdit("undo");
    expect(control<HTMLButtonElement>(pane, "Monochrome").getAttribute("aria-checked")).toBe("false");
    pane.keyEdit("undo");
    expect(saved()).toBe(neutral);
    expect(control<HTMLInputElement>(pane, "Green").value).toBe("0%");
  });

  it("gives a standalone Film adjustment the layer's own blend and opacity", async () => {
    const { open, pane, deps, rows, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, PATH), BOTH);
    await open();
    addAdjustment(pane, deps, "Film").run();
    expect(rows()[0]).toEqual(["Film", ""]);
    expect(pane.layers.element.querySelector(".canvas-layer-adjustment-glyph.film")).not.toBeNull();
    enter(control<HTMLInputElement>(pane, "Grain size"), "2.1");
    enter(control<HTMLInputElement>(pane, "Opacity"), "60");
    menu(deps, picker(pane, "Blend mode"))
      .find((item) => item.label === "Screen")
      ?.run();
    const file = saved();
    expect(file).toContain('data-settings="unbacked 35 ');
    expect(file).toContain("grain(42 2.1 ");
    expect(file).toContain('data-opacity="0.6"');
    expect(file).toContain('data-blend="screen"');
    expect(file).not.toContain("data-adjust=");
  });

  it("previews a vignette's color and keeps it through slider edits and resets", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 1);
    addAdjustment(pane, deps, "Vignette").run();
    expect(saved()).toContain('data-name="Vignette" data-settings="#000000 50 75 50"');
    expect(rows()[1]).toEqual(["Vignette", ""]);
    expect(pane.layers.element.querySelector(".canvas-layer-adjustment-glyph.vignette")).not.toBeNull();
    const slider = (label: string) => {
      const found = control(pane, label).parentElement?.querySelector<HTMLInputElement>("input[type=range]");
      if (!found) throw new Error(`no ${label} slider`);
      return found;
    };
    const ends = ["Amount", "Size", "Roundness", "Softness"].map((label) => [slider(label).min, slider(label).max]);
    expect(ends).toEqual([
      ["0", "100"],
      ["0", "100"],
      ["-100", "100"],
      ["1", "100"],
    ]);
    expect(control<HTMLInputElement>(pane, "Amount").value).toBe("50%");
    expect(control<HTMLInputElement>(pane, "Roundness").value).toBe("0");

    const original = saved();
    control<HTMLButtonElement>(pane, "Vignette color: #000000").click();
    typeHex("#336699");
    expect(stage()[1].getAttribute("style")).toContain("adjustment-vignette-336699-50-75-50-normal");
    expect(saved()).toBe(original);
    escapePicker();
    expect(stage()[1].getAttribute("style")).toContain("adjustment-vignette-000000-50-75-50-normal");
    control<HTMLButtonElement>(pane, "Vignette color: #000000").click();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="Purple"]')?.click();
    expect(saved()).toContain('data-settings="#9751d7 50 75 50"');
    pane.keyEdit("undo");
    expect(saved()).toBe(original);
    pane.keyEdit("redo");
    expect(saved()).toContain('data-settings="#9751d7 50 75 50"');

    const before = saved();
    slider("Amount").value = "30";
    slider("Amount").dispatchEvent(new Event("input"));
    const id = "adjustment-vignette-9751d7-30-75-50-normal";
    expect(stage()[1].getAttribute("style")).toContain(`backdrop-filter: url('#${id}')`);
    expect(pane.element.querySelector(`.canvas-filters svg filter#${id}`)).not.toBeNull();
    expect(saved()).toBe(before);
    slider("Amount").dispatchEvent(new Event("change"));
    expect(saved()).toContain('data-settings="#9751d7 30 75 50"');
    enter(control<HTMLInputElement>(pane, "Size"), "40");
    enter(control<HTMLInputElement>(pane, "Softness"), "0");
    expect(saved()).toContain('data-settings="#9751d7 30 40 1"');
    slider("Softness").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(saved()).toContain('data-settings="#9751d7 30 40 50"');
    enter(control<HTMLInputElement>(pane, "Roundness"), "-25");
    expect(saved()).toContain('data-settings="#9751d7 30 40 50 -25"');
    enter(control<HTMLInputElement>(pane, "Size"), "60");
    expect(saved()).toContain('data-settings="#9751d7 30 60 50 -25"');
    slider("Roundness").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(saved()).toContain('data-settings="#9751d7 30 60 50"');
    slider("Amount").parentElement?.querySelector(".field-mark")?.dispatchEvent(new MouseEvent("dblclick"));
    expect(saved()).toContain('data-settings="#9751d7 0 60 50"');
    expect(control<HTMLInputElement>(pane, "Amount").value).toBe("0%");
    expect(control<HTMLButtonElement>(pane, "Vignette color: #9751d7").disabled).toBe(false);
  });

  it("lists its own amounts for a filter that runs to 100%", async () => {
    const gray: CanvasAdjustmentLayer = { ...WARM, name: "Gray", filter: "grayscale", amount: 100 };
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [gray, TOP] }, PATH), BOTH);
    await open();
    pressRow(pane, 0);
    control<HTMLButtonElement>(pane, "Show grayscale presets").click();
    const items = lastMenu(deps);
    expect(items.map((item) => item.label)).toEqual(["0%", "10%", "25%", "50%", "75%", "90%", "100%"]);
    expect(items.filter((item) => item.checked?.()).map((item) => item.label)).toEqual(["100%"]);
  });

  it("shows only the adjustment control even when there is nothing below the layer", async () => {
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, WARM] }, PATH), BOTH);
    await open();
    pressRow(pane, 1);
    const body = pane.controls?.querySelector(".canvas-layer-settings-body");
    expect(body?.childElementCount).toBe(1);
    expect(control<HTMLInputElement>(pane, "Sepia").value).toBe("50%");
  });

  it("blends through an SVG filter its style names, every mode offered but Linear dodge (Add)", async () => {
    const content = newCanvasHtml({ width: 4, height: 4, layers: [WARM, TOP] }, PATH);
    const { open, pane, deps, rows, marks, stage } = setup(content, BOTH);
    await open();
    pressRow(pane, 0);
    const blend = pane.controls?.querySelector<HTMLButtonElement>('button.picker[aria-label^="Blend mode: "]');
    blend?.click();
    const modes: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    expect(modes.map((mode) => mode.label)).not.toContain("Linear dodge (Add)");
    expect(modes).toHaveLength(16);
    modes.find((mode) => mode.label === "Luminosity")?.run?.();

    expect(rows()[0]).toEqual(["Warm", ""]);
    expect(marks()[0]).toBe("Blend mode: Luminosity");
    expect(stage()[0].getAttribute("style")).toBe(
      "width: 4px; height: 4px; backdrop-filter: url('#adjustment-sepia-50-luminosity'); z-index: 2",
    );
    const filter = pane.element.querySelector(".canvas-filters svg filter#adjustment-sepia-50-luminosity");
    expect(filter?.querySelector("feBlend")?.getAttribute("mode")).toBe("luminosity");
  });

  it("lies over the canvas, its checker behind it, never on it", async () => {
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [WARM, TOP] }, PATH), BOTH);
    await open();
    const checker = pane.element.querySelector(".canvas-viewport")?.firstElementChild;
    expect(checker?.className).toBe("canvas-checker");
    expect(checker?.nextElementSibling?.firstElementChild?.className).toBe("canvas-box");
  });
});

describe("LUT layers", () => {
  interface Row {
    label: string;
    detail?: string;
    checked?(): boolean;
    run?(): void;
    preview?: { show(): void; end(): void };
    submenu?: Row[];
  }
  const FILM: CanvasAdjustmentLayer = { kind: "adjustment", name: "Film", filter: "lut", lut: "", opacity: 1 };
  const WARM_FILE = { "looks/warm.cube": { path: "looks/warm.cube", version: "w1" } };
  const picker = (pane: Pane) => pane.controls?.querySelector<HTMLButtonElement>(".canvas-lut-picker");
  const lutMenu = (pane: Pane, deps: { contextMenu: { open: Mock } }): Row[] => {
    picker(pane)?.click();
    return deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
  };
  const row = (items: Row[], label: string) => {
    const found = items.find((item) => item.label === label);
    if (!found) throw new Error(`no ${label}`);
    return found;
  };

  beforeEach(() =>
    setPresets({
      folders: [
        {
          kind: "luts",
          written: "looks/",
          path: "looks",
          luts: [{ kind: "lut", name: "warm.cube", path: "looks/warm.cube" }],
        },
      ],
    }),
  );
  afterEach(() => setPresets({ folders: [] }));

  it("marks a LUT layer's row with the cube, and a filter layer's with the adjustment glyph", async () => {
    const sepia: CanvasAdjustmentLayer = { ...FILM, name: "Sepia", filter: "sepia", amount: 50 };
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [FILM, sepia, TOP] }, PATH), BOTH);
    await open();
    const glyphs = [...pane.layers.element.querySelectorAll(".canvas-layer-adjustment-glyph")];
    expect(glyphs.map((glyph) => glyph.classList.contains("lut"))).toEqual([true, false]);
  });

  it("adds one from + › Adjustment › LUT naming no look, which changes nothing", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    const items: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    row(row(items, "Adjustment").submenu ?? [], "LUT").run?.();

    expect(rows()).toEqual([
      ["LUT", ""],
      ["Top", ""],
      ["Under", ""],
    ]);
    expect(saved()).toContain('<li data-type="lut" data-name="LUT" style="width: 4px; height: 4px; z-index: 3"></li>');
    expect(stage()[0].getAttribute("style")).toBe("width: 4px; height: 4px; z-index: 3");
    expect(picker(pane)?.textContent).toBe("None");
    expect(pane.controls?.querySelector(".canvas-layer-settings-body")?.childElementCount).toBe(1);
  });

  it("offers None, the space's LUTs, Pragma's looks and Manage Presets, a look drawn as it is pointed at", async () => {
    const { open, pane, deps, rows, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [FILM, TOP] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    const items = lutMenu(pane, deps);
    expect(items.map((item) => item.label)).toEqual([
      "None",
      "This space",
      "warm",
      "Pragma",
      "Panchromatic",
      "Orthochromatic",
      "Manage Presets",
    ]);
    expect(row(items, "None").checked?.()).toBe(true);

    row(items, "Orthochromatic").preview?.show();
    expect(stage()[0].getAttribute("style")).toBe(
      "width: 4px; height: 4px; backdrop-filter: url('#adjustment-lut-orthochromatic-normal'); z-index: 2",
    );
    expect(pane.element.querySelector(".canvas-filters filter#adjustment-lut-orthochromatic-normal")).not.toBeNull();
    row(items, "Orthochromatic").preview?.end();
    expect(stage()[0].getAttribute("style")).toBe("width: 4px; height: 4px; z-index: 2");
    expect(saved()).toBeUndefined();

    row(items, "Panchromatic").run?.();
    expect(saved()).toContain(
      `<li data-type="lut" data-name="Film" data-look="panchromatic" style="width: 4px; height: 4px; backdrop-filter: url('#adjustment-lut-panchromatic-normal'); z-index: 2"></li>`,
    );
    expect(rows()[0]).toEqual(["Film", ""]);
    expect(picker(pane)?.textContent).toBe("Panchromatic");
    expect(linkedFiles(pane)).toEqual([]);
  });

  it.each<[string, CanvasLayer[]]>([
    ["a layer", [FILM, TOP]],
    ["a section", [{ ...TOP, adjustments: [{ filter: "lut", lut: "" }] }, UNDER]],
  ])("leaves the keys on the LUT of %s as a file picked lands, for Undo and Redo to follow", async (_, layers) => {
    const { open, pane, deps, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers }, PATH), BOTH, undefined, {
      luts: WARM_FILE,
    });
    await open();
    pressRow(pane, 0);
    pressSetting(picker(pane));
    picker(pane)?.focus();
    row(lutMenu(pane, deps), "warm").run?.();
    await vi.waitFor(() => expect(saved()).toContain("looks/warm.cube"));
    for (const [edit, name] of [
      ["undo", "None"],
      ["redo", "warm"],
      ["undo", "None"],
    ] as const) {
      pane.keyEdit(edit);
      expect(picker(pane)?.textContent).toBe(name);
      expect(document.activeElement).toBe(picker(pane));
    }
  });

  it("links a LUT file by its path from the canvas's folder", async () => {
    const { open, pane, deps, rows, saved, stage, info } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [FILM, TOP] }, PATH),
      BOTH,
      undefined,
      { luts: WARM_FILE },
    );
    await open();
    pressRow(pane, 0);
    row(lutMenu(pane, deps), "warm").run?.();
    await vi.waitFor(() => expect(saved()).toContain('data-src="looks/warm.cube"'));

    expect(deps.fetchImages).toHaveBeenLastCalledWith(PATH, ["looks/warm.cube"]);
    expect(stage()[0].getAttribute("style")).toBe("width: 4px; height: 4px; z-index: 2");
    expect(rows()[0]).toEqual(["Film", ""]);
    expect(row(lutMenu(pane, deps), "warm").checked?.()).toBe(true);
    expect(linkedFiles(pane)).toEqual([["Linked LUT", "looks/warm.cube"]]);
    expect(info()).toContainEqual(["Linked", "2 files"]);
  });

  it("says why a LUT file it can't read draws nothing, read once for each version of the file", async () => {
    const film = { ...FILM, lut: "looks/warm.cube" };
    const { open, pane, deps } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [film, TOP] }, PATH),
      BOTH,
      undefined,
      {
        luts: WARM_FILE,
      },
    );
    deps.readLut.mockResolvedValue({ problem: "This is a 1D LUT, which Pragma can't apply yet." });
    await open();
    pressRow(pane, 0);
    await vi.waitFor(() =>
      expect(pane.controls?.querySelector(".canvas-layer-settings-body .inline-warning")?.textContent).toBe(
        "warm.cube can't be drawn. This is a 1D LUT, which Pragma can't apply yet.",
      ),
    );
    pressRow(pane, 1);
    pressRow(pane, 0);
    expect(deps.readLut).toHaveBeenCalledTimes(1);
    expect(deps.readLut).toHaveBeenCalledWith("looks/warm.cube");
  });

  it("draws a LUT file's look over a copy of the layers below it, as far as its nearest isolated group", async () => {
    await inDrawingBrowser(async () => {
      const film = { ...FILM, lut: "looks/warm.cube" };
      const group = (name: string, isolation: CanvasGroup["isolation"], layers: CanvasLayer[]): CanvasGroup => ({
        kind: "group",
        name,
        opacity: 1,
        isolation,
        layers,
      });
      const tree: CanvasLayer[] = [
        TOP,
        group("Through", "pass-through", [{ ...TOP, name: "Mid" }, film, { ...UNDER, name: "Low" }]),
        group("Isolated", "isolate", [
          { ...film, name: "Inner film" },
          { ...UNDER, name: "Inner" },
        ]),
        UNDER,
      ];
      const { open, stage } = setup(newCanvasHtml({ width: 4, height: 4, layers: tree }, PATH), BOTH, undefined, {
        luts: WARM_FILE,
      });
      await open();
      await vi.waitFor(() =>
        expect(stage()[0].parentElement?.querySelectorAll(":scope > li canvas.canvas-lut")).toHaveLength(3),
      );
      // The layers a canvas's own copy holds, not those a canvas copied in it holds.
      const copied = (canvas: Element | null | undefined) =>
        [...(canvas?.firstElementChild?.querySelectorAll("li") ?? [])]
          .filter((item) => item.closest("canvas") === canvas)
          .map((item) => item.dataset.name);
      const box = stage()[0].parentElement;
      const outer = box?.querySelector('li[data-name="Film"] > canvas.canvas-lut');
      expect(copied(outer)).toEqual(["Through", "Low", "Isolated", "Inner film", "Inner", "Under"]);
      expect(outer?.firstElementChild?.hasAttribute("drawable")).toBe(true);
      expect(outer?.getAttribute("aria-hidden")).toBe("true");
      // The copy of the isolated group holds an empty canvas in place of its
      // LUT layer's, which draws once for every copy.
      const [standIn, ...others] = outer?.querySelectorAll("canvas.canvas-lut") ?? [];
      expect(others).toEqual([]);
      expect(standIn.childElementCount).toBe(0);
      const inner = [...(box?.querySelectorAll('li[data-name="Inner film"] > canvas.canvas-lut') ?? [])].find(
        (canvas) => canvas !== standIn,
      );
      expect(copied(inner)).toEqual(["Inner"]);
      expect((standIn as HTMLElement).dataset.copyOf).toBe((inner as HTMLElement).dataset.backdrop);
    });
  });

  describe("over another adjustment", () => {
    const lut = { ...FILM, name: "LUT", lut: "looks/warm.cube" };
    const grain: CanvasAdjustmentLayer = {
      ...{ kind: "adjustment", name: "Grain", opacity: 1 },
      ...{ filter: "film", film: DEFAULT_FILM },
    };
    const group = (isolation: CanvasGroup["isolation"], layers: CanvasLayer[]): CanvasGroup => ({
      ...{ kind: "group", name: "Group", opacity: 1 },
      ...{ isolation, layers },
    });
    // The canvases of a stage, the top layer's first.
    async function canvasesOf(layers: CanvasLayer[], check: (all: HTMLCanvasElement[]) => void) {
      await inDrawingBrowser(async () => {
        const content = newCanvasHtml({ width: 4, height: 4, layers }, PATH);
        const { open, pane } = setup(content, BOTH, undefined, { luts: WARM_FILE });
        await open();
        const all = () => [...pane.element.querySelectorAll<HTMLCanvasElement>(".canvas-box canvas[data-backdrop]")];
        await vi.waitFor(() => expect(all().length).toBeGreaterThan(1));
        check(all());
        pane.dispose();
      });
    }

    it.each<[string, CanvasLayer[]]>([
      ["each Film under a Film", [grain, grain, grain, UNDER]],
      ["a LUT under a LUT", [lut, lut, UNDER]],
      ["one with only a hidden layer between", [grain, { ...TOP, hidden: true }, grain, UNDER]],
      ["one in a group passed through", [grain, group("pass-through", [grain, TOP]), UNDER]],
    ])("copies nothing to read %s", (_, layers) =>
      canvasesOf(layers, (all) => {
        const lowest = all.pop();
        expect(all.map((canvas) => canvas.childElementCount)).toEqual(all.map(() => 0));
        expect(lowest?.childElementCount).toBe(1);
      }),
    );

    it.each<[string, CanvasLayer[]]>([
      ["another kind", [lut, grain, UNDER]],
      ["one faded", [grain, { ...grain, opacity: 0.5 }, UNDER]],
      ["one blended", [grain, { ...grain, blend: "screen" }, UNDER]],
      ["one masked", [grain, { ...grain, mask: { src: "art/top.png", x: 0, y: 0, width: 4, height: 4 } }, UNDER]],
      ["one with a layer between", [grain, TOP, grain, UNDER]],
      ["one with a layer between in its group", [grain, group("pass-through", [TOP, grain]), UNDER]],
      ["one in a group of its own", [grain, group("isolate", [grain, WARM, UNDER]), WARM, TOP]],
    ])("copies all that lies below to read %s", (_, layers) =>
      canvasesOf(layers, ([top, lower]) => {
        const [standIn, ...others] = top.querySelectorAll<HTMLCanvasElement>("canvas");
        expect(others).toEqual([]);
        expect(standIn.dataset.copyOf).toBe(lower.dataset.backdrop);
        expect(top.querySelector('li[data-name="Under"]')).not.toBeNull();
      }),
    );

    it("has a group's own Levels sample the one inside it as the stage draws it", () =>
      inDrawingBrowser(async () => {
        const rgb = { black: 0, gamma: 2, white: 255, outBlack: 0, outWhite: 255 };
        const adjustments: LayerAdjustment[] = [{ filter: "levels", levels: { rgb } }];
        const pair = { ...group("isolate", [grain, UNDER]), adjustments };
        const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [pair] }, PATH), BOTH);
        await open();
        pane.layers.element
          .querySelector(".canvas-layer-part")
          ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
        const drawn = pane.element.querySelector<HTMLCanvasElement>(".canvas-box canvas[data-backdrop]");
        const sample = pane.controls?.querySelector(".canvas-levels-sample");
        const inside = [...(sample?.querySelectorAll<HTMLCanvasElement>("canvas") ?? [])];
        expect(inside.map((canvas) => canvas.dataset.copyOf)).toEqual([drawn?.dataset.backdrop]);
        pane.dispose();
      }));
  });

  it("draws the LUT file pointed at in the LUT field once the space's LUT files are found", async () => {
    await inDrawingBrowser(async () => {
      const { open, pane, deps, saved, stage } = setup(
        newCanvasHtml({ width: 4, height: 4, layers: [FILM, TOP] }, PATH),
        BOTH,
      );
      await open();
      pressRow(pane, 0);
      const answer = heldAnswer(deps);
      const items = lutMenu(pane, deps);
      row(items, "warm").preview?.show();
      expect(stage()[0].querySelector("canvas.canvas-lut")).toBeNull();

      await answer({ images: {}, fonts: {}, luts: WARM_FILE, models: {} });
      await vi.waitFor(() => expect(stage()[0].querySelector("canvas.canvas-lut")).not.toBeNull());
      expect(saved()).toBeUndefined();
    });
  });

  it("links a LUT file picked to neither another canvas opened meanwhile, nor the layer that took its place", async () => {
    const grade = { ...FILM, name: "Grade" };
    const { open, pane, deps, saved } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [FILM, grade, TOP] }, PATH),
      BOTH,
      undefined,
      { luts: WARM_FILE },
    );
    await open();
    pressRow(pane, 0);
    let answer = heldAnswer(deps);
    row(lutMenu(pane, deps), "warm").run?.();
    pane.keyEdit("delete");
    const deleted = saved();
    expect(deleted).not.toContain('data-name="Film"');
    await answer({ images: {}, fonts: {}, luts: WARM_FILE, models: {} });
    expect(saved()).toBe(deleted);

    pressRow(pane, 0);
    answer = heldAnswer(deps);
    row(lutMenu(pane, deps), "warm").run?.();
    await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [grade, TOP] }, "other.canvas.html"));
    await answer({ images: {}, fonts: {}, luts: WARM_FILE, models: {} });
    expect(saved()).toBe(deleted);
  });

  it("links a LUT file picked to no layer of the same name that took its place", async () => {
    const { open, pane, deps, saved } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [FILM, { ...FILM, opacity: 0.5 }, TOP] }, PATH),
      BOTH,
      undefined,
      { luts: WARM_FILE },
    );
    await open();
    pressRow(pane, 0);
    const answer = heldAnswer(deps);
    row(lutMenu(pane, deps), "warm").run?.();
    pane.keyEdit("delete");
    const deleted = saved();
    await answer({ images: {}, fonts: {}, luts: WARM_FILE, models: {} });
    expect(saved()).toBe(deleted);
  });

  it("names a LUT file it can't read, or can't find, among the layers Export leaves out", async () => {
    const film = { ...FILM, lut: "looks/warm.cube" };
    const gone = { ...FILM, name: "Gone", lut: "gone.cube" };
    const { open, pane, deps, dialog } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [film, gone, TOP] }, PATH),
      BOTH,
      undefined,
      { luts: WARM_FILE },
    );
    deps.readLut.mockResolvedValue({ problem: "This is a 1D LUT, which Pragma can't apply yet." });
    await open();
    await pane.exportImage();
    expect(dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'The export will leave out 2 layers: "Film" (its LUT file can\'t be read) and "Gone" (its LUT file isn\'t in the space).',
      }),
    );
  });

  it("says a LUT file that isn't there is missing, and links no file Pragma can't read", async () => {
    const gone = { ...FILM, lut: "gone.cube" };
    const { open, pane, deps, group, rows, saved, info } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [gone, TOP] }, PATH),
      BOTH,
    );
    await open();
    expect(rows()[0]).toEqual(["Film", "Missing"]);
    expect(info()).toContainEqual(["Linked", "2 files, 1 missing"]);
    pressRow(pane, 0);
    expect(pane.controls?.querySelector(".canvas-layer-settings-body .inline-warning")?.textContent).toBe(
      "gone.cube isn't in the space. The canvas draws without it.",
    );
    const items = lutMenu(pane, deps);
    expect(items.slice(0, 2).map((item) => [item.label, item.detail])).toEqual([
      ["None", undefined],
      ["gone", "Missing"],
    ]);

    row(items, "warm").run?.();
    await vi.waitFor(() => expect(group.announce).toHaveBeenCalledWith("warm.cube isn't a LUT Pragma can read."));
    expect(saved()).toBeUndefined();
  });

  it("links a missing LUT file in the settings once it is there", async () => {
    const film = { ...FILM, lut: "looks/warm.cube" };
    const { open, pane, deps, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [film, TOP] }, PATH), BOTH);
    await open();
    pressRow(pane, 0);
    const shown = () =>
      [".inline-warning", ".canvas-linked"].map(
        (part) => pane.controls?.querySelector(`.canvas-layer-settings-body ${part}`) !== null,
      );
    expect(shown()).toEqual([true, false]);
    deps.fetchImages.mockResolvedValue({ images: BOTH, fonts: {}, luts: WARM_FILE, models: {} });
    pane.spaceChanged?.();
    await vi.waitFor(() => expect(rows()[0]).toEqual(["Film", ""]));
    expect(shown()).toEqual([false, true]);
  });
});

describe("an infinite canvas", () => {
  const LEFT = layer({ name: "Left", src: "art/top.png", x: -10, y: 20, width: 30, height: 20 });
  const RIGHT = layer({ name: "Right", src: "art/under.png", x: 50, y: 60, width: 40, height: 10 });
  const HIDDEN = layer({ name: "Hidden", src: "art/under.png", x: 500, y: 500, width: 10, height: 10, hidden: true });
  const content = newCanvasHtml({ width: 100, height: 80, layers: [LEFT, RIGHT, HIDDEN] }, PATH);
  const sizeRow = (pane: Pane) =>
    pane.controls?.querySelector(".canvas-summary > .canvas-field .canvas-summary-value")?.textContent;
  // Picks a mode in Canvas Size and applies it.
  async function switchTo(pane: Pane, group: { element: HTMLElement }, mode: "Fixed" | "Infinite") {
    pane.changeSize();
    const panel = group.element.querySelector(".size-dialog-panel") as HTMLElement;
    const button = (label: string) =>
      [...panel.querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent === label);
    button(mode)?.click();
    (button("Make Infinite") ?? button("Resize"))?.click();
    await vi.waitFor(() => expect(group.element.querySelector(".size-dialog-panel")).toBeNull());
  }

  it("fits what its layers draw when made infinite in Canvas Size, every layer moved, on a Flow's dots", async () => {
    const { open, pane, saved, stage, group, canvasMode } = setup(content, BOTH);
    await open();
    pane.showCanvasSettings();
    expect(heading(pane)).toBe("Canvas");
    expect(sizeRow(pane)).toBe("100 × 80 px · 5:4");
    expect(pane.element.classList.contains("dot-grid")).toBe(false);
    pane.changeSize();
    expect(group.element.querySelector(".size-dialog-panel")?.textContent).toContain("100\u00a0×\u00a050 now");
    (group.element.querySelector(".size-dialog-panel .dialog-close") as HTMLElement).click();
    await vi.waitFor(() => expect(group.element.querySelector(".size-dialog-panel")).toBeNull());
    await switchTo(pane, group, "Infinite");

    const after = saved() ?? "";
    expect(after).toContain(
      'data-width="100" data-height="50" data-extent="infinite" style="width: 100px; height: 50px"',
    );
    expect(after).toContain('data-name="Left" data-src="art/top.png" data-x="0" data-y="0"');
    expect(after).toContain('data-name="Right" data-src="art/under.png" data-x="60" data-y="40"');
    expect(after).toContain('data-name="Hidden" data-src="art/under.png" data-x="510" data-y="480"');
    expect(canvasMode.mode.set).toHaveBeenCalledWith("infinite");
    expect(heading(pane)).toBe("Canvas");
    expect(sizeRow(pane)).toBe("Infinite · now 100 × 50");
    expect(group.reportReadout).toHaveBeenLastCalledWith(
      "3 layers · 100 × 50",
      expect.objectContaining({ label: "Canvas size" }),
    );
    const box = pane.element.querySelector(".canvas-box") as HTMLElement;
    expect(box.classList.contains("canvas-box-infinite")).toBe(true);
    expect(box.getAttribute("style")).toBe("width: 100px; height: 50px; overflow: visible");
    expect(pane.element.classList.contains("dot-grid")).toBe(true);
    expect(stage()[0].getAttribute("style")).toContain("left: 0px; top: 0px");
  });

  it("holds the scaling reference through infinite refits and restores the canvas anchor on Fixed", async () => {
    const image = layer({ name: "Photo", src: "art/top.png", width: 40, height: 20, replacementFit: "fit" });
    const { open, pane, saved, stage, group } = setup(
      newCanvasHtml({ width: 100, height: 80, layers: [image] }, PATH),
      BOTH,
    );
    await open();
    await switchTo(pane, group, "Infinite");
    expect(saved()).toContain('data-scale-canvas="100 80"');
    expect(stage()[0].style.top).toBe("0px");
    enterNumber(pane, "Layer width (%)", "50");
    expect(saved()).toContain('data-width="50" data-height="25" data-extent="infinite"');
    expect(stage()[0].querySelector("img")?.width).toBe(50);
    enterNumber(pane, "Layer width (%)", "100");
    expect(saved()).toContain('data-width="100" data-height="50" data-extent="infinite"');
    await switchTo(pane, group, "Fixed");
    expect(saved()).not.toContain("data-scale-canvas");
    expect(stage()[0].style.top).toBe("0px");
    expect(stage()[0].querySelector("img")?.width).toBe(100);
  });

  it("refits as a layer moves past its edge, and keeps its size when switched back to Fixed", async () => {
    const infinite = newCanvasHtml({ width: 100, height: 50, infinite: true, layers: [LEFT, RIGHT] }, PATH);
    const { open, pane, saved, group, canvasMode } = setup(
      flatTags(infinite).replace('data-x="-10" data-y="20"', 'data-y="0"'),
      BOTH,
    );
    await open();
    enterNumber(pane, "X", "-25");
    expect(saved()).toContain('data-width="115" data-height="70" data-extent="infinite"');
    expect(saved()).toContain('data-name="Left" data-src="art/top.png" data-y="0" data-width="30"');
    expect(saved()).toContain('data-name="Right" data-src="art/under.png" data-x="75" data-y="60"');

    await switchTo(pane, group, "Fixed");
    expect(saved()).toContain('data-width="115" data-height="70" style="width: 115px; height: 70px"');
    expect(saved()).not.toContain("data-extent");
    expect(saved()).toContain('data-name="Right" data-src="art/under.png" data-x="75" data-y="60"');
    expect(canvasMode.mode.set).toHaveBeenLastCalledWith("fixed");
    expect(pane.element.classList.contains("dot-grid")).toBe(false);
  });

  it("encloses a turned child in the group selection and the infinite canvas", async () => {
    const folder: CanvasGroup = {
      kind: "group",
      name: "Shapes",
      opacity: 1,
      isolation: "isolate",
      layers: [{ ...LEFT, rotation: 45 }, HIDDEN],
    };
    const { open, pane, group, saved } = setup(newCanvasHtml({ width: 100, height: 80, layers: [folder] }, PATH), BOTH);
    await open();
    const { style } = pane.element.querySelector(".canvas-selection") as HTMLElement;
    expect([style.left, style.top, style.width, style.height]).toEqual(["-13px", "12px", "36px", "36px"]);
    expect(pane.element.querySelector<HTMLElement>(".canvas-handle.rotate")?.hidden).toBe(true);
    await switchTo(pane, group, "Infinite");
    expect(saved()).toContain('data-width="36" data-height="36" data-extent="infinite"');
    expect(saved()).toContain('data-x="3" data-y="8" data-width="30" data-height="20" data-rotation="45"');
  });

  it("keeps its size and places while a drawn image's size isn't known yet", async () => {
    const unsized = layer({ name: "Unsized", src: "art/top.png", x: -10, y: -10 });
    const { open, pane, saved, group } = setup(
      newCanvasHtml({ width: 100, height: 80, layers: [unsized] }, PATH),
      BOTH,
    );
    await open();
    await switchTo(pane, group, "Infinite");
    expect(saved()).toContain('data-width="100" data-height="80" data-extent="infinite"');
    expect(saved()).toContain('data-x="-10" data-y="-10"');
  });

  it("starts a blank canvas in the mode its context was last switched to", async () => {
    const { open, pane, saved, canvasMode, group } = setup("", {}, { width: 300, height: 200 }, { mode: "infinite" });
    await open();
    expect(heading(pane)).toBe("Canvas");
    expect(sizeRow(pane)).toBe("Infinite");

    // A blank canvas writes nothing for a mode alone: its first layer does.
    await switchTo(pane, group, "Fixed");
    expect(canvasMode.mode.set).toHaveBeenLastCalledWith("fixed");
    expect(sizeRow(pane)).toBe("300 × 200 px · 3:2");
    await switchTo(pane, group, "Infinite");
    expect(saved()).toBeUndefined();
    pane.addText();
    expect(saved()).toContain('data-extent="infinite"');
  });
});

function showHistory(pane: CanvasPane) {
  const { element } = pane.history;
  document.body.append(element);
  pane.history.setInSight(true);
  onTestFinished(() => pane.dispose());
  const steps = () => [...element.querySelectorAll("button")];
  return {
    labels: () => steps().map((step) => step.textContent),
    current: () => element.querySelector('[aria-current="step"]')?.textContent,
    jump(index: number) {
      const step = steps()[index];
      step.focus();
      step.click();
    },
  };
}

describe("selecting, deleting and taking edits back", () => {
  const BIG = layer({ name: "Big", src: "art/top.png", x: 20, y: 10, width: 60, height: 40 });
  const SMALL = layer({ name: "Small", src: "art/under.png", width: 10, height: 10 });
  const content = newCanvasHtml({ width: 100, height: 80, layers: [BIG, SMALL] }, PATH);

  const stageAt = ({ pane }: SetUp) => pane.element.querySelector(".canvas-stage") as HTMLElement;
  const press = (target: Element, x: number, y: number) =>
    target.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: x, clientY: y }),
    );
  const click = (target: Element, x: number, y: number) =>
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
  // Applied as the box loses focus, which begins no action, so changes
  // typed after a press join its step.
  const typeX = ({ pane }: SetUp, value: string) => {
    const x = pane.controls?.querySelector<HTMLInputElement>('input[aria-label="X"]') as HTMLInputElement;
    x.value = value;
    x.dispatchEvent(new Event("input"));
    x.dispatchEvent(new Event("blur"));
  };

  async function opened(text = content): Promise<SetUp> {
    const setUp = setup(text, BOTH);
    await setUp.open();
    return setUp;
  }

  it("selects the top layer clicked, and none where no layer is drawn, but not at the end of a pan or on a handle", async () => {
    const setUp = await opened();
    const checker = setUp.pane.element.querySelector(".canvas-checker") as HTMLElement;
    expect(selectedRow(setUp)).toBe("Big");

    click(checker, 90, 70);
    expect(selectedRow(setUp)).toBeUndefined();
    const settings = setUp.pane.controls?.querySelector<HTMLElement>(".canvas-layer-settings");
    // With no layer picked they are the canvas's own.
    expect(settings?.querySelector(".canvas-settings-type")?.textContent).toBe("Canvas");
    expect(settings?.querySelector(".canvas-change-size")).not.toBeNull();

    click(checker, 5, 5);
    expect(selectedRow(setUp)).toBe("Small");
    expect(settings?.querySelector(".canvas-settings-type")?.textContent).toBe("Image");

    press(checker, 90, 70);
    click(checker, 96, 74);
    expect(selectedRow(setUp)).toBe("Small");

    const corner = setUp.pane.element.querySelector(".canvas-handle.bottom-right") as HTMLElement;
    click(corner, 95, 75);
    expect(selectedRow(setUp)).toBe("Small");
  });

  it("lets a click through an image that isn't there, though its size is set", async () => {
    const gone = layer({ name: "Gone", src: "art/gone.png", width: 100, height: 80 });
    const setUp = await opened(newCanvasHtml({ width: 100, height: 80, layers: [gone, BIG, SMALL] }, PATH));
    const checker = setUp.pane.element.querySelector(".canvas-checker") as HTMLElement;
    click(checker, 5, 5);
    expect(selectedRow(setUp)).toBe("Small");
    click(checker, 90, 70);
    expect(selectedRow(setUp)).toBeUndefined();
  });

  it("selects a turned layer inside its own box and lets clicks through the empty corners", async () => {
    const turned = { ...BIG, rotation: 45 };
    const setUp = await opened(newCanvasHtml({ width: 100, height: 80, layers: [turned] }, PATH));
    click(stageAt(setUp), 21, 45);
    expect(selectedRow(setUp)).toBeUndefined();
    click(stageAt(setUp), 53, 58);
    expect(selectedRow(setUp)).toBe("Big");
  });

  it("keeps the keyboard in the list after a row's eye hides its layer, so Undo shows it again", async () => {
    const setUp = await opened();
    const { pane, saved } = setUp;
    const eye = pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-eye") as HTMLButtonElement;
    eye.focus();
    eye.click();
    expect(saved()).toContain(
      'data-name="Big" data-src="art/top.png" data-x="20" data-y="10" data-width="60" data-height="40" data-visibility="hidden"',
    );
    expect(document.activeElement?.classList.contains("canvas-layer-eye")).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Show Big");

    expect(pane.canKeyEdit("undo")).toBe(true);
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(content));
  });

  it("keeps the keyboard in the Controls tab as a step goes on to another layer, for the next to follow", async () => {
    const layers: CanvasLayer[] = [MARK, { ...MARK, name: "Other" }];
    const marks = newCanvasHtml({ width: 100, height: 80, layers }, PATH);
    const { pane, saved } = await opened(marks);
    const turn = (index: number, angle: string) => {
      pressRow(pane, index);
      const track = pane.controls?.querySelector<HTMLInputElement>('.canvas-rotation input[type="range"]');
      if (!track) throw new Error("no track");
      pressSetting(track);
      track.focus();
      track.value = angle;
      for (const type of ["input", "change"]) track.dispatchEvent(new Event(type));
      return saved();
    };
    const first = turn(0, "30");
    const second = turn(1, "45");

    const steps = (["undo", "undo", "redo", "redo"] as const).map((edit) => {
      pane.keyEdit(edit);
      return saved();
    });
    expect(steps).toEqual([first, flatTags(marks), first, second]);
    expect(document.activeElement).toBe(pane.controls);
    expect(pane.canKeyEdit("delete")).toBe(false);
  });

  it.each(["Align top left", "Lock the ratio", "Reset width and height to 100%", "Reset rotation"])(
    "lets Undo and Redo follow a press on an image's %s",
    async (label) => {
      const turned = newCanvasHtml({ width: 100, height: 80, layers: [{ ...BIG, rotation: 30 }, SMALL] }, PATH);
      const top = { ...BOTH["art/top.png"], size: { width: 30, height: 20 } };
      const { open, pane, saved } = setup(turned, { ...BOTH, "art/top.png": top });
      await open();
      const press = (name: string) => {
        const button = control<HTMLButtonElement>(pane, name);
        pressSetting(button);
        button.focus();
        button.click();
        return saved();
      };
      const hidden = press("Hide Big");
      const pressed = press(label);
      expect(pressed === hidden).toBe(label === "Lock the ratio");

      pane.keyEdit("undo");
      expect(saved()).toBe(pressed === hidden ? flatTags(turned) : hidden);
      pane.keyEdit("redo");
      expect(saved()).toBe(pressed);
    },
  );

  it("lets Undo and Redo follow a press that switches its own button off", async () => {
    const mixed: CanvasAdjustmentLayer = {
      kind: "adjustment",
      name: "Mix",
      filter: "channel-mixer",
      mixer: { r: [50, 50, 0, 0] },
      opacity: 1,
    };
    const mixes = newCanvasHtml({ width: 100, height: 80, layers: [mixed, SMALL] }, PATH);
    const { pane, saved } = await opened(mixes);
    const reset = control<HTMLButtonElement>(pane, "Reset all channels");
    reset.focus();
    reset.click();
    const pressed = saved();
    expect(reset.disabled).toBe(true);
    expect(document.activeElement).toBe(pane.controls);
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(mixes));
    pane.keyEdit("redo");
    expect(saved()).toBe(pressed);
  });

  it("looks up an image a step brings back that the files looked up on reopening don't hold", async () => {
    const setUp = await opened();
    const { pane, saved, stage } = setUp;
    pressRow(pane, 1);
    pane.keyEdit("delete");
    const deleted = setUp.deps.scheduleSave.mock.calls.at(-1)?.[1] as string;
    await openOther(pane, content);
    const top = { "art/top.png": BOTH["art/top.png"] };
    await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true }, canvasFile(deleted, top));
    expect(stage().map((item) => item.dataset.name)).toEqual(["Big"]);

    pressRow(pane, 0);
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(content));
    await vi.waitFor(() =>
      expect(stage()[1]?.querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/under.png", "u1")),
    );
  });

  it("deletes the selected layer with Delete from the stage or the list, the one below taking the selection, never while typing", async () => {
    const setUp = await opened(newCanvasHtml({ width: 100, height: 80, layers: [BIG, SMALL, UNDER] }, PATH));
    const { pane, rows, saved } = setUp;
    expect(pane.canKeyEdit("delete")).toBe(false);

    press(stageAt(setUp), 90, 70);
    expect(document.activeElement).toBe(stageAt(setUp));
    expect(pane.canKeyEdit("delete")).toBe(true);
    pane.keyEdit("delete");
    expect(rows().map(([name]) => name)).toEqual(["Small", "Under"]);
    expect(saved()).not.toContain('data-name="Big"');
    expect(selectedRow(setUp)).toBe("Small");

    pane.layers.element.querySelector<HTMLElement>(".canvas-layer-list")?.focus();
    pane.keyEdit("delete");
    expect(rows().map(([name]) => name)).toEqual(["Under"]);

    pane.controls?.querySelector<HTMLInputElement>('input[aria-label="X"]')?.focus();
    expect(pane.canKeyEdit("delete")).toBe(false);
    expect(pane.canKeyEdit("undo")).toBe(false);
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.focus();
    expect(pane.canKeyEdit("delete")).toBe(false);
    expect(pane.canKeyEdit("undo")).toBe(true);
  });

  it("takes each edit back as the text it was, selecting the layer selected then, and Redo makes it again", async () => {
    const setUp = await opened();
    const { pane, saved } = setUp;
    press(stageAt(setUp), 90, 70);
    typeX(setUp, "30");
    const moved = saved();
    press(stageAt(setUp), 5, 5);
    click(stageAt(setUp), 5, 5);
    pane.keyEdit("delete");
    const deleted = saved();
    expect(selectedRow(setUp)).toBe("Big");

    pane.keyEdit("undo");
    expect(saved()).toBe(moved);
    expect(selectedRow(setUp)).toBe("Small");
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(content));
    expect(selectedRow(setUp)).toBe("Big");
    expect(pane.canKeyEdit("undo")).toBe(false);

    pane.keyEdit("redo");
    expect(saved()).toBe(moved);
    pane.keyEdit("redo");
    expect(saved()).toBe(deleted);
    expect(pane.canKeyEdit("redo")).toBe(false);
  });

  it("jumps through History in one save, follows keyboard Redo and replaces future steps on a new edit", async () => {
    const { pane, deps, saved } = await opened();
    const history = showHistory(pane);
    const eye = () => pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-eye")?.click();
    eye();
    const hidden = saved();
    enterNumber(pane, "Opacity", "50");
    expect(history.labels()).toEqual(["Open", "Hide Layer", "Change Opacity"]);
    expect(history.current()).toBe("Change Opacity");

    deps.scheduleSave.mockClear();
    history.jump(0);
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
    expect(saved()).toBe(flatTags(content));
    expect(history.current()).toBe("Open");
    expect(pane.canKeyEdit("delete")).toBe(false);
    pane.keyEdit("redo");
    expect(saved()).toBe(hidden);
    expect(history.current()).toBe("Hide Layer");

    eye();
    expect(history.labels()).toEqual(["Open", "Hide Layer", "Show Layer"]);
    expect(history.current()).toBe("Show Layer");
    expect(pane.canKeyEdit("redo")).toBe(false);
  });

  it("restores and clears a marquee selection from History without saving the file", async () => {
    const setUp = await opened();
    const { pane, deps } = setUp;
    const history = showHistory(pane);
    pane.pickTool("marquee");
    press(stageAt(setUp), 5, 5);
    for (const type of ["pointermove", "pointerup"]) {
      window.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: 35, clientY: 25 }));
    }
    expect(pane.hasArea()).toBe(true);
    press(stageAt(setUp), 50, 50);
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 50, clientY: 50 }));
    expect(pane.hasArea()).toBe(false);
    expect(history.labels()).toEqual(["Open", "Select Area", "Deselect"]);

    history.jump(1);
    expect(pane.hasArea()).toBe(true);
    history.jump(2);
    expect(pane.hasArea()).toBe(false);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("leaves the keyboard with the stage as typing on it ends, so Undo takes back the text, then the layer", async () => {
    const setUp = await opened();
    const { pane, saved, stage } = setUp;
    press(stageAt(setUp), 90, 70);
    pane.addText();
    const added = saved();
    const typed = stage()[0];
    typed.replaceChildren("Sale");
    typed.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.activeElement).toBe(stageAt(setUp));
    expect(saved()).toContain(">Sale</li>");

    pane.keyEdit("undo");
    expect(saved()).toBe(added);
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(content));
  });

  it("saves text typed on the stage as it goes, and takes the typing back as one step", async () => {
    const setUp = await opened();
    const { pane, saved, stage } = setUp;
    press(stageAt(setUp), 90, 70);
    pane.addText();
    const added = saved();
    const typed = stage()[0];
    typed.replaceChildren("S");
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    expect(saved()).toContain(">S</li>");
    typed.replaceChildren("Sale");
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    expect(saved()).toContain('data-name="Sale"');
    expect(saved()).toContain(">Sale</li>");
    expect(stage()[0]).toBe(typed);
    expect(document.activeElement).toBe(typed);

    typed.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(saved()).toContain(">Sale</li>");
    pane.keyEdit("undo");
    expect(saved()).toBe(added);
  });

  it("takes back what one action changed as one step, and an action that changes it back as none", async () => {
    const setUp = await opened();
    const { pane, saved } = setUp;
    press(stageAt(setUp), 90, 70);
    typeX(setUp, "30");
    typeX(setUp, "40");
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(content));

    press(stageAt(setUp), 90, 70);
    typeX(setUp, "30");
    typeX(setUp, "20");
    expect(pane.canKeyEdit("undo")).toBe(false);
  });

  it("keeps a canvas's history across a reopen of the text it saved, and starts it over when the file changed", async () => {
    const setUp = await opened();
    const { pane } = setUp;
    press(stageAt(setUp), 90, 70);
    typeX(setUp, "30");
    const tab = { kind: "canvas", path: PATH } as const;

    pane.clearInput();
    await pane.setInput(
      tab,
      { isCurrent: () => true },
      canvasFile(setUp.deps.scheduleSave.mock.calls.at(-1)?.[1] ?? "", BOTH),
    );
    stageAt(setUp).focus();
    expect(pane.canKeyEdit("undo")).toBe(true);

    await pane.setInput(tab, { isCurrent: () => true }, canvasFile(content.replace('data-x="20"', 'data-x="5"'), BOTH));
    expect(pane.canKeyEdit("undo")).toBe(false);
  });

  it("keeps the layers where they are on screen as an Undo takes back an infinite canvas's refit", async () => {
    const infinite = newCanvasHtml({ width: 70, height: 50, infinite: true, layers: [BIG, SMALL] }, PATH);
    const setUp = await opened(flatTags(infinite).replace('data-x="20" data-y="10"', 'data-x="0" data-y="0"'));
    const { pane, saved } = setUp;
    const viewport = pane.element.querySelector(".canvas-viewport") as HTMLElement;
    const before = viewport.style.transform;
    press(stageAt(setUp), 90, 70);
    typeX(setUp, "-15");
    expect(saved()).toContain('data-x="15" style="left: 15px; top: 0px; z-index: 1"');
    expect(viewport.style.transform).not.toBe(before);

    pane.keyEdit("undo");
    expect(viewport.style.transform).toBe(before);
  });
});

describe("a layer's menu", () => {
  const SALE: CanvasTextLayer = {
    kind: "text",
    name: "Sale",
    text: "Sale",
    x: 0,
    y: 0,
    width: 50,
    size: 20,
    lineHeight: 1.2,
    color: "#000000",
    align: "left",
    opacity: 1,
    font: "fonts/Display.woff2",
  };
  const { font: _, ...PLAIN } = { ...SALE, name: "Plain" };
  const LOOK: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Look",
    filter: "lut",
    lut: "looks/warm.cube",
    opacity: 1,
  };
  const FILM: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Film",
    filter: "lut",
    lut: "panchromatic",
    opacity: 1,
  };
  const GONE = layer({ name: "Gone", src: "art/gone.png" });
  const THINGS: CanvasGroup = { kind: "group", name: "Things", opacity: 1, isolation: "pass-through", layers: [] };
  const OWN = {
    own: ["Rename…", "Color…", "Duplicate", "Lock", "Add Mask", "Add Adjustment", "Add Effect", "Export…"],
    after: ["Delete"],
  };
  // An adjustment layer takes a mask, no adjustments or effects of its own, and
  // has no picture to export.
  const ADJUSTMENT_OWN = { own: ["Rename…", "Color…", "Duplicate", "Lock", "Add Mask"], after: ["Delete"] };
  // A layer that links an image, a LUT file or a 3D model offers its Embed.
  const withEmbed = ({ own, after }: typeof OWN) => ({
    own: own.flatMap((label) => (label === "Lock" ? [label, "Embed"] : [label])),
    after,
  });
  interface Row {
    label: string;
    run(): void;
    disabled?(): boolean;
    submenu?: Row[];
  }

  // What a right-click on the row named `name`, or on its thumbnail, opened,
  // if anything.
  const menuAt = (setUp: SetUp, name: string, on: "row" | "thumb" = "row") => {
    const { deps } = setUp;
    const row = rowNamed(setUp, name);
    const target = on === "thumb" ? row.querySelector(".canvas-layer-thumb") : row;
    if (!target) throw new Error(`no thumbnail on ${name}`);
    deps.contextMenu.open.mockClear();
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const options = deps.contextMenu.open.mock.calls.at(-1)?.[0];
    const labels = (items?: Row[]) => items?.map((item) => item.label);
    return (
      options && { own: labels(options.items), after: labels(options.itemsAfter), menu: options.menu, arg: options.arg }
    );
  };

  it("gives a Duplicate's copy a new id, keeping the layer's own, which Undo and Redo keep", async () => {
    const content = writeNewCanvas({ width: 100, height: 80, layers: [TOP, UNDER] }, PATH);
    const setUp = setup(content, BOTH);
    await setUp.open();
    const { pane, deps } = setUp;
    const named = (text: string) =>
      (parseCanvasFile(text) as ParsedCanvas).layers.map((each) => [each.name, each.id] as const);
    const ids = () => named(deps.scheduleSave.mock.calls.at(-1)?.[1] as string);
    const own = Object.fromEntries(named(content));
    menuAt(setUp, "Top");
    const items = deps.contextMenu.open.mock.calls.at(-1)?.[0].items as Row[];
    items.find((item) => item.label === "Duplicate")?.run();
    const [[copyName, copy], ...kept] = ids();
    expect(kept).toEqual([
      ["Top", own.Top],
      ["Under", own.Under],
    ]);
    expect([copyName, copy]).toEqual(["Top 2", expect.stringMatching(/^l_[0-9a-f]{8}$/)]);
    expect([own.Top, own.Under]).not.toContain(copy);
    pressRow(pane, 0);
    pane.keyEdit("undo");
    expect(ids()).toEqual([
      ["Top", own.Top],
      ["Under", own.Under],
    ]);
    pane.keyEdit("redo");
    expect(ids()[0]).toEqual(["Top 2", copy]);
  });

  it("adds an adjustment or an effect to the layer from Add Adjustment and Add Effect, opened selected, one of each", async () => {
    const under4 = { ...UNDER, width: 4, height: 4 };
    const setUp = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, under4] }, PATH), BOTH);
    await setUp.open();
    const { pane, deps } = setUp;
    const flyout = (label: string): Row[] => {
      const items: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
      return items.find((item) => item.label === label)?.submenu ?? [];
    };
    const dimmed = (label: string) =>
      flyout(label)
        .filter((item) => item.disabled?.())
        .map((item) => item.label);
    const chosen = () =>
      pane.layers.element.querySelector('.canvas-layer-part[aria-selected="true"] .canvas-layer-part-name')
        ?.textContent;
    const under = () => (parseCanvasFile(deps.scheduleSave.mock.calls.at(-1)?.[1] as string) as ParsedCanvas).layers[1];

    menuAt(setUp, "Under");
    expect(dimmed("Add Effect")).toEqual([]);
    flyout("Add Effect")
      .find((item) => item.label === "Shadow")
      ?.run();
    expect(under()).toMatchObject({ name: "Under", shadow: { angle: 90, distance: 4, blur: 6 } });
    expect(chosen()).toBe("Shadow");

    menuAt(setUp, "Under");
    expect(dimmed("Add Effect")).toEqual(["Shadow"]);
    expect(dimmed("Add Adjustment")).toEqual([]);
    flyout("Add Adjustment")
      .find((item) => item.label === "Sepia")
      ?.run();
    expect(under()).toMatchObject({ name: "Under", adjustments: [{ filter: "sepia", amount: 100 }] });
    expect(chosen()).toBe("Sepia");

    menuAt(setUp, "Under");
    expect(dimmed("Add Adjustment")).toEqual(["Sepia"]);
  });

  it("gives an image's thumbnail the file chips' rows alone, and adds them for the font file or LUT file a layer links, and none where it links none", async () => {
    const setUp = setup(
      newCanvasHtml({ width: 100, height: 80, layers: [TOP, SALE, PLAIN, LOOK, FILM, WARM, GONE, THINGS] }, PATH),
      BOTH,
      undefined,
      {
        fonts: { "fonts/Display.woff2": { path: "fonts/Display.woff2", version: "f1" } },
        luts: { "looks/warm.cube": { path: "looks/warm.cube", version: "w1" } },
      },
    );
    await setUp.open();
    const chip = (file: string, own = OWN) => ({ ...own, menu: FILE_CHIP_MENU, arg: { file } });
    const bare = (own = OWN) => ({ ...own, menu: undefined, arg: undefined });
    expect(menuAt(setUp, "Top", "thumb")).toEqual({
      own: undefined,
      after: undefined,
      menu: FILE_CHIP_MENU,
      arg: { file: "art/top.png" },
    });
    expect(menuAt(setUp, "Top")).toEqual(bare(withEmbed(OWN)));
    for (const on of ["row", "thumb"] as const) {
      expect(menuAt(setUp, "Sale", on)).toEqual(chip("fonts/Display.woff2"));
      expect(menuAt(setUp, "Look", on)).toEqual(chip("looks/warm.cube", withEmbed(ADJUSTMENT_OWN)));
      expect(menuAt(setUp, "Gone", on)).toEqual(bare(withEmbed(OWN)));
      for (const name of ["Plain", "Things"]) expect(menuAt(setUp, name, on)).toEqual(bare());
      for (const name of ["Film", "Warm"]) expect(menuAt(setUp, name, on)).toEqual(bare(ADJUSTMENT_OWN));
    }
  });

  it("offers only Export… on a read-only canvas's rows, and the linked file's rows on an image's thumbnail", async () => {
    const readOnly = `<!DOCTYPE html>
<html data-format="canvas" data-format-version="99.0">
<body>
  <ol data-role="layers" data-width="4" data-height="4">
    <li data-name="Shadow" data-src="art/top.png" data-filter="blur(2px)"></li>
    <li data-name="Under" data-src="art/under.png"></li>
    <li data-name="Gone" data-src="art/gone.png"></li>
  </ol>
</body>
</html>
`;
    const setUp = setup(readOnly, { "art/under.png": BOTH["art/under.png"] });
    await setUp.open();
    expect(setUp.pane.canEdit()).toBe(false);
    expect(menuAt(setUp, "Under", "thumb")).toEqual({
      own: undefined,
      after: undefined,
      menu: FILE_CHIP_MENU,
      arg: { file: "art/under.png" },
    });
    const exporting = { own: ["Export…"], after: undefined, menu: undefined, arg: undefined };
    expect(menuAt(setUp, "Under")).toEqual(exporting);
    expect(menuAt(setUp, "Gone", "thumb")).toEqual(exporting);
  });

  it("opens from the stage on the selected layer under the pointer, else the top one there, and Rename… brings the list up and types in its row", async () => {
    const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers: [OVER, BENEATH] }, PATH), BOTH);
    const revealed = vi.fn();
    setUp.pane.layers.onReveal(revealed);
    await setUp.open();
    const { pane, deps } = setUp;
    const checker = pane.element.querySelector(".canvas-checker") as HTMLElement;
    const rightClick = (target: Element, x: number, y: number) => {
      deps.contextMenu.open.mockClear();
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y });
      target.dispatchEvent(event);
      return { taken: event.defaultPrevented, arg: deps.contextMenu.open.mock.calls.at(-1)?.[0].arg };
    };
    const labels = () => deps.contextMenu.open.mock.calls.at(-1)?.[0].items.map((item: Row) => item.label);

    checker.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 50, clientY: 50 }));
    expect(selectedRow(setUp)).toBe("Beneath");
    expect(rightClick(checker, 30, 30)).toEqual({ taken: true, arg: { file: "art/under.png" } });
    expect(selectedRow(setUp)).toBe("Beneath");
    expect(labels()).toEqual(withEmbed(OWN).own.filter((label) => label !== "Export…"));

    expect(rightClick(checker, 10, 10)).toEqual({ taken: true, arg: { file: "art/top.png" } });
    expect(selectedRow(setUp)).toBe("Over");
    deps.contextMenu.open.mock.calls
      .at(-1)?.[0]
      .items.find((item: Row) => item.label === "Rename…")
      ?.run();
    expect(revealed).toHaveBeenCalledTimes(1);
    const field = pane.layers.element.querySelector<HTMLInputElement>(".canvas-layer-rename");
    expect(document.activeElement).toBe(field);
    expect(field?.value).toBe("Over");

    pane.addText();
    expect(rightClick(setUp.stage()[0], 1, 1)).toEqual({ taken: false, arg: undefined });
    expect(deps.contextMenu.open).not.toHaveBeenCalled();
  });

  it("opens Canvas size… and Guides from the stage where no layer can be picked, a locked one included, and keeps the selection", async () => {
    const locked = { ...OVER, locked: true as const };
    const setUp = setup(newCanvasHtml({ width: 100, height: 80, layers: [locked, BENEATH] }, PATH), BOTH);
    await setUp.open();
    const { pane, deps } = setUp;
    const checker = pane.element.querySelector(".canvas-checker") as HTMLElement;
    checker.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 50, clientY: 50 }));
    expect(selectedRow(setUp)).toBe("Beneath");

    for (const [x, y] of [
      [90, 70],
      [10, 10],
    ]) {
      deps.contextMenu.open.mockClear();
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y });
      checker.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(deps.contextMenu.open.mock.calls).toEqual([[{ menu: "canvas.stage", at: { x, y }, ariaLabel: "Canvas" }]]);
      expect(selectedRow(setUp)).toBe("Beneath");
    }

    const rows = toolbarMenu(pane, "canvas.stage");
    expect(rows.map((row) => row.label)).toEqual(["Canvas size…", "Guides"]);
    expect(rows[1].tiles?.length).toBeGreaterThan(0);
  });
});

describe("embedding a linked file", () => {
  const LOOK: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Look",
    filter: "lut",
    lut: "looks/warm.cube",
    opacity: 0.5,
  };
  const CHAIR: CanvasLayer = {
    kind: "object",
    name: "Chair",
    model: "models/chair.glb",
    snapshot: "art/under.png",
    mark: "9a41",
    x: 5,
    y: 5,
    width: 40,
    height: 40,
    opacity: 1,
    view: { turn: 10, tilt: 0, lens: 50 },
    light: DEFAULT_LIGHT,
  };
  const FACTS = {
    images: {
      ...BOTH,
      "poster.canvas/top.png": { path: "poster.canvas/top.png", version: "e1", owned: true as const },
    },
    luts: {
      "looks/warm.cube": { path: "looks/warm.cube", version: "w1" },
      "poster.canvas/warm.cube": { path: "poster.canvas/warm.cube", version: "e1", owned: true as const },
    },
    models: {
      "models/chair.glb": { path: "models/chair.glb", version: "c1", bytes: 4, digest: "d1" },
      "poster.canvas/chair.glb": {
        path: "poster.canvas/chair.glb",
        version: "e1",
        bytes: 4,
        digest: "d1",
        owned: true as const,
      },
    },
  };
  async function opened(content: string) {
    const { images, ...rest } = FACTS;
    const setUp = setup(content, images, undefined, rest);
    setUp.deps.embedFile.mockImplementation(async (_path, _revision, src) => {
      const name = src.slice(src.lastIndexOf("/") + 1);
      return { name, src: `poster.canvas/${name}`, token: `copy of ${src}` };
    });
    await setUp.open();
    return setUp;
  }
  function embedRowOf(setUp: SetUp, name: string): MenuItem | undefined {
    const { open } = setUp.deps.contextMenu;
    open.mockClear();
    rowNamed(setUp, name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return open.mock.calls.at(-1)?.[0].items.find((item: MenuItem) => item.label === "Embed");
  }
  const embed = (setUp: SetUp, name: string) => embedRowOf(setUp, name)?.run?.({} as never, undefined);
  const isBadged = (setUp: SetUp, name: string) => !!rowNamed(setUp, name).querySelector(".canvas-layer-link");
  const written = ({ deps }: SetUp) => parseCanvasFile(deps.writeImport.mock.calls.at(-1)?.[1] ?? "")?.layers ?? [];

  it.each<[string, CanvasLayer, string, string, string]>([
    ["an image", { ...OVER, id: "l_00000001" }, "src", "art/top.png", "top.png"],
    ["a LUT layer", { ...LOOK, id: "l_00000001" }, "lut", "looks/warm.cube", "warm.cube"],
    ["a 3D object", { ...CHAIR, id: "l_00000001" }, "model", "models/chair.glb", "chair.glb"],
  ])(
    "points %s at the copy in one save and one Undo step, and keeps the rest of it",
    async (_, own, key, from, name) => {
      const other = { ...own, id: "l_00000002", name: "Other" };
      const content = writeNewCanvas({ width: 100, height: 80, layers: [own, other] }, PATH);
      const setUp = await opened(content);
      const { deps, group, pane } = setUp;
      const [was, beside] = parseCanvasFile(content)?.layers ?? [];
      expect(isBadged(setUp, own.name)).toBe(true);
      embed(setUp, own.name);
      await vi.waitFor(() => expect(isBadged(setUp, own.name)).toBe(false));
      expect(deps.embedFile).toHaveBeenCalledExactlyOnceWith(PATH, "r1", from);
      expect(deps.writeImport).toHaveBeenCalledExactlyOnceWith(PATH, expect.any(String), "r1", `copy of ${from}`);
      expect(written(setUp)).toEqual([{ ...was, [key]: `poster.canvas/${name}` }, beside]);
      expect(isBadged(setUp, "Other")).toBe(true);
      expect(embedRowOf(setUp, own.name)).toBeUndefined();
      expect(group.announce).toHaveBeenLastCalledWith(`Embedded ${name} in poster.canvas`);
      expect(deps.scheduleSave).not.toHaveBeenCalled();

      pressRow(pane, 0);
      pane.keyEdit("undo");
      expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).toBe(content);
      expect(isBadged(setUp, own.name)).toBe(true);
      expect(pane.canKeyEdit("undo")).toBe(false);
    },
  );

  it.each<[string, CanvasLayer, string, string]>([
    ["an image", OVER, "Linked image", "art/top.png"],
    ["a LUT layer", LOOK, "Linked LUT", "looks/warm.cube"],
    ["a 3D object", CHAIR, "Linked 3D model", "models/chair.glb"],
  ])("names %s's file in its settings, which a click opens, until it is embedded", async (_, own, kind, from) => {
    const setUp = await opened(newCanvasHtml({ width: 100, height: 80, layers: [own] }, PATH));
    const { deps, pane } = setUp;
    pressRow(pane, 0);
    expect(linkedFiles(pane)).toEqual([[kind, from]]);
    expect(pane.controls?.querySelector<HTMLElement>(".canvas-linked-mark")?.dataset.tooltip).toBe(kind);
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-linked")?.click();
    expect(deps.openPath).toHaveBeenCalledExactlyOnceWith(from);

    embed(setUp, own.name);
    await vi.waitFor(() => expect(isBadged(setUp, own.name)).toBe(false));
    expect(linkedFiles(pane)).toEqual([]);
  });

  it("gives a layer written without an id one, which its file is found by again", async () => {
    const setUp = await opened(newCanvasHtml({ width: 100, height: 80, layers: [OVER] }, PATH));
    embed(setUp, "Over");
    await vi.waitFor(() => expect(isBadged(setUp, "Over")).toBe(false));
    expect(written(setUp)[0]).toMatchObject({ name: "Over", id: expect.stringMatching(/^l_[0-9a-f]{8}$/) });
  });

  it("can't embed a file that isn't there, and offers nothing for a look that has none", async () => {
    const film: CanvasLayer = { ...LOOK, name: "Film", lut: "panchromatic" };
    const setUp = await opened(
      newCanvasHtml({ width: 100, height: 80, layers: [{ ...LOOK, lut: "looks/lost.cube" }, film] }, PATH),
    );
    const row = embedRowOf(setUp, "Look");
    expect([row?.disabled?.({} as never, undefined), row?.tooltip]).toEqual([true, "Its file isn't in the space"]);
    expect(embedRowOf(setUp, "Film")).toBeUndefined();
  });

  it("changes nothing when the copy can't be made or saved, and says why", async () => {
    const setUp = await opened(newCanvasHtml({ width: 100, height: 80, layers: [LOOK] }, PATH));
    const { deps, group, pane } = setUp;
    pressRow(pane, 0);
    deps.embedFile.mockRejectedValueOnce(new Error("No room"));
    embed(setUp, "Look");
    await vi.waitFor(() => expect(group.announce).toHaveBeenLastCalledWith("No room"));
    deps.writeImport.mockRejectedValueOnce(new Error("The canvas changed. Try again."));
    embed(setUp, "Look");
    await vi.waitFor(() => expect(group.announce).toHaveBeenLastCalledWith("The canvas changed. Try again."));
    expect(isBadged(setUp, "Look")).toBe(true);
    expect(pane.canKeyEdit("undo")).toBe(false);
    expect(pane.canEdit()).toBe(true);
  });

  it("keeps an edit made while the file was read, and shows nothing on another canvas opened since", async () => {
    const setUp = await opened(newCanvasHtml({ width: 100, height: 80, layers: [LOOK, UNDER] }, PATH));
    const { deps, group, pane, rows } = setUp;
    const staged = { name: "warm.cube", src: "poster.canvas/warm.cube", token: "t" };
    const held = Promise.withResolvers<typeof staged>();
    deps.embedFile.mockReturnValueOnce(held.promise);
    pressRow(pane, 1);
    embed(setUp, "Look");
    await vi.waitFor(() => expect(deps.embedFile).toHaveBeenCalledOnce());
    pressRow(pane, 1);
    pane.keyEdit("delete");
    held.resolve(staged);
    await vi.waitFor(() => expect(group.announce).toHaveBeenCalledWith("The canvas changed. Embed the file again."));
    expect(deps.writeImport).not.toHaveBeenCalled();
    expect(rows().map(([name]) => name)).toEqual(["Look"]);

    const writing = Promise.withResolvers<void>();
    deps.writeImport.mockReturnValueOnce(writing.promise);
    embed(setUp, "Look");
    await vi.waitFor(() => expect(deps.writeImport).toHaveBeenCalledOnce());
    group.announce.mockClear();
    await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, "other.canvas.html"));
    writing.resolve();
    await writing.promise;
    await new Promise((done) => setTimeout(done));
    expect(rows().map(([name]) => name)).toEqual(["Top"]);
    expect(group.announce).not.toHaveBeenCalledWith("Embedded warm.cube in poster.canvas");
  });
});

describe("a linked file that changed", () => {
  const WAS = "a".repeat(64);
  const NOW = "b".repeat(64);
  const LOOK: CanvasAdjustmentLayer = {
    ...{ kind: "adjustment", name: "Look", filter: "lut", lut: "looks/warm.cube", opacity: 0.5 },
  };
  const FACTS = {
    ...BOTH,
    "poster.canvas/top.png": { path: "poster.canvas/top.png", version: "e1", owned: true as const },
  };

  // Every linked file here holds what NOW is the digest of.
  async function opened(layers: CanvasLayer[], content = writeNewCanvas({ width: 100, height: 80, layers }, PATH)) {
    const luts = { "looks/warm.cube": { path: "looks/warm.cube", version: "w1" } };
    const files: Record<string, { version: string }> = { ...FACTS, ...luts };
    const setUp = setup(content, FACTS, undefined, { luts });
    setUp.deps.fetchDigests.mockImplementation(async (_path, srcs) =>
      Object.fromEntries(srcs.map((src) => [src, { version: files[src].version, digest: NOW }])),
    );
    await setUp.open();
    await vi.waitFor(() => expect(setUp.deps.fetchDigests).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done));
    return { ...setUp, content };
  }
  const settings = (pane: Pane) => pane.controls as HTMLElement;
  const accept = (pane: Pane) =>
    [...settings(pane).querySelectorAll("button")].find((button) => button.textContent === "Accept change");
  const digestsIn = (html: string | undefined) =>
    parseCanvasFile(html ?? "")?.layers.map((layer) => ("srcDigest" in layer ? layer.srcDigest : undefined));

  it.each<[string, CanvasLayer, string]>([
    ["an image", { ...OVER, srcDigest: WAS } as CanvasLayer, "top.png"],
    ["a LUT layer", { ...LOOK, srcDigest: WAS } as CanvasLayer, "warm.cube"],
  ])("marks %s Changed till the change is accepted, in one Undo step", async (_, layer, name) => {
    const { pane, rows, deps, content } = await opened([layer]);
    expect(rows()[0]).toEqual([layer.name, "Changed"]);
    pressRow(pane, 0);
    expect(settings(pane).querySelector(".inline-warning")?.textContent).toBe(
      `“${name}” has changed. The canvas draws the new version.`,
    );
    accept(pane)?.click();
    await vi.waitFor(() => expect(rows()[0]).not.toContain("Changed"));
    const saved = () => deps.scheduleSave.mock.calls.at(-1)?.[1];
    await vi.waitFor(() => expect(saved()).toBe(content.replace(WAS, NOW)));
    expect(accept(pane)).toBeUndefined();

    pressRow(pane, 0);
    pane.keyEdit("undo");
    expect(saved()).toBe(content);
    expect(rows()[0]).toEqual([layer.name, "Changed"]);
    expect(pane.canKeyEdit("undo")).toBe(false);
  });

  it.each<[string, CanvasLayer]>([
    ["an image's", { ...OVER, srcDigest: WAS } as CanvasLayer],
    ["a LUT layer's", { ...LOOK, srcDigest: WAS } as CanvasLayer],
  ])("accepts %s after another of its settings changed", async (_, layer) => {
    const { pane, deps } = await opened([layer]);
    const button = accept(pane);
    enterNumber(pane, "Opacity", "40");
    expect(accept(pane)).toBe(button);
    button?.click();
    expect(digestsIn(deps.scheduleSave.mock.calls.at(-1)?.[1])).toEqual([NOW]);
  });

  it.each<[string, CanvasLayer]>([
    ["an image", { ...OVER, srcDigest: WAS } as CanvasLayer],
    ["a missing image", { ...OVER, src: "art/gone.png" } as CanvasLayer],
    ["a LUT layer", { ...LOOK, srcDigest: WAS } as CanvasLayer],
  ])("lets no setting of %s change while it is locked, its warning's button included", async (_, layer) => {
    const setUp = await opened([layer, UNDER]);
    const { pane, deps } = setUp;
    pressRow(pane, 0);
    const enabled = () =>
      [...settings(pane).querySelectorAll<HTMLElement>(".canvas-layer-settings-body :is(button, input):enabled")]
        .filter((each) => !each.closest("[hidden], .canvas-linked"))
        .map((each) => each.getAttribute("aria-label") ?? each.textContent);
    const unlocked = enabled();
    expect(unlocked.some((label) => label === "Accept change" || label === "Relink…")).toBe(true);
    rowNamed(setUp, layer.name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const { items = [], itemsAfter = [] } = deps.contextMenu.open.mock.calls.at(-1)?.[0] ?? {};
    [...items, ...itemsAfter].find((item) => item.label === "Lock")?.run();
    expect(enabled()).toEqual([]);
    rowNamed(setUp, layer.name).querySelector<HTMLButtonElement>(".canvas-layer-lock")?.click();
    expect(enabled()).toEqual(unlocked);
  });

  it("says nothing of a file that is as it was, or was never noted", async () => {
    const { pane, rows, saved } = await opened([{ ...OVER, srcDigest: NOW } as CanvasLayer, UNDER]);
    expect(rows().flat()).not.toContain("Changed");
    pressRow(pane, 0);
    expect(accept(pane)).toBeUndefined();
    expect(saved()).toBeUndefined();
  });

  it("notes a file at the next edit of its layer, and never takes a change by itself", async () => {
    const { pane, deps } = await opened([OVER, { ...UNDER, srcDigest: WAS } as CanvasLayer]);
    const saved = () => digestsIn(deps.scheduleSave.mock.calls.at(-1)?.[1]);
    const edit = (row: number) => {
      pressRow(pane, row);
      enter(numberField(pane, "X") as HTMLInputElement, "7");
    };
    edit(1);
    expect(saved()).toEqual([undefined, WAS]);
    edit(0);
    expect(saved()).toEqual([NOW, WAS]);
  });

  it("notes an image as it is linked", async () => {
    const { pane, deps } = await opened([OVER]);
    naturalSizes.set(stillFileUrl(BOTH["art/under.png"].path, BOTH["art/under.png"].version), [40, 40]);
    pane.addImage();
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/under.png");
    await vi.waitFor(() => expect(deps.scheduleSave).toHaveBeenCalled());
    expect(digestsIn(deps.scheduleSave.mock.calls[0][1])?.sort()).toEqual([NOW, undefined]);
  });

  it("drops the digest from a layer whose file is embedded", async () => {
    const setUp = await opened([{ ...OVER, srcDigest: WAS } as CanvasLayer]);
    const { deps } = setUp;
    deps.embedFile.mockResolvedValue({ name: "top.png", src: "poster.canvas/top.png", token: "t" });
    rowNamed(setUp, "Over").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const items: readonly MenuItem[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items;
    const embed = items.find((item) => item.label === "Embed");
    embed?.run?.({} as never, undefined);
    await vi.waitFor(() => expect(deps.writeImport).toHaveBeenCalled());
    expect(deps.writeImport.mock.calls[0][1]).not.toContain("data-src-digest");
  });

  it("shows on a locked layer, which can't accept it", async () => {
    const { pane, rows } = await opened([{ ...OVER, srcDigest: WAS, locked: true } as CanvasLayer]);
    expect(rows()[0]).toContain("Changed");
    pressRow(pane, 0);
    expect(accept(pane)?.disabled).toBe(true);
  });
});

describe("exporting one layer", () => {
  const ART: CanvasGroup = {
    kind: "group",
    name: "Art",
    opacity: 1,
    isolation: "pass-through",
    layers: [OVER, BENEATH],
  };
  const GONE = layer({ name: "Gone", src: "art/gone.png" });

  const menuOf = (setUp: SetUp, name: string): (Row & { tooltip?: string })[] => {
    setUp.deps.contextMenu.open.mockClear();
    rowNamed(setUp, name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return setUp.deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
  };

  // Picks Export… on the row named `name` and takes the dialog as it opens, but
  // saves to the device, once `meanwhile` has run beside it. Answers with why
  // the dialog refused, if it did.
  async function exportFrom(setUp: SetUp, name: string, meanwhile?: () => unknown): Promise<unknown> {
    const { dialog, group } = setUp;
    dialog.confirm.mockResolvedValue(true);
    let refused: unknown;
    dialog.form.mockImplementationOnce(async ({ fields, submit }: FormOptions) => {
      const start = fields.map(({ id, value, control, choices }) => [
        id,
        control?.value() ?? value ?? choices?.[0].value,
      ]);
      const values = { ...Object.fromEntries(start), target: "device" };
      await meanwhile?.();
      refused = await submit?.(values);
      return values;
    });
    group.announce.mockClear();
    row(menuOf(setUp, name), "Export…").run();
    await vi.waitFor(() => expect(refused ?? group.announce.mock.lastCall).toBeDefined());
    return refused;
  }

  it("draws the layer by its place in the canvas as it was saved, and names the file for it", async () => {
    const setUp = await openLayers([TOP, ART]);
    const { deps, dialog, group } = setUp;
    await exportFrom(setUp, "Beneath");
    expect(dialog.form.mock.lastCall?.[0].title).toBe("Export layer");
    expect(deps.flush).toHaveBeenCalledWith(PATH);
    expect(deps.fetchPicture).toHaveBeenCalledExactlyOnceWith(PATH, "r1", { type: "png", trimmed: true }, [1, 1]);
    expect(deps.download).toHaveBeenCalledWith("Beneath.png", expect.any(Blob));
    expect(group.announce).toHaveBeenCalledWith("Downloading Beneath.png");
    expect(dialog.confirm).not.toHaveBeenCalled();
    expect(setUp.saved()).toBeUndefined();
  });

  it("exports a hidden or a locked layer, whatever else the canvas leaves out", async () => {
    for (const state of ["hidden", "locked"]) {
      const setUp = await openLayers([GONE, { ...OVER, [state]: true }]);
      await exportFrom(setUp, "Over");
      expect(setUp.deps.fetchPicture.mock.lastCall).toEqual([PATH, "r1", { type: "png", trimmed: true }, [1]]);
      expect(setUp.dialog.confirm).not.toHaveBeenCalled();
    }
  });

  it("names what a hidden layer or a group leaves out, and never a layer outside it", async () => {
    const adjustments: LayerAdjustment[] = [{ filter: "lut", lut: "gone.cube" }];
    const setUp = await openLayers([
      { ...GONE, name: "Outside" },
      { ...OVER, name: "Look", hidden: true, adjustments },
      { ...ART, hidden: true, layers: [OVER, GONE, { ...GONE, name: "Off", hidden: true }] },
    ]);
    await exportFrom(setUp, "Look");
    expect(setUp.dialog.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "Export layer",
        message: 'The export will leave out one layer: "Look" (its LUT file isn\'t in the space).',
      }),
    );
    await exportFrom(setUp, "Art");
    expect(setUp.dialog.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "Export group",
        message: 'The export will leave out one layer: "Gone" (its image isn\'t in the space).',
      }),
    );
    expect(setUp.deps.download).toHaveBeenLastCalledWith("Art.png", expect.any(Blob));
  });

  it("names a layer Pragma can't draw for a group, which may hold it, and never for one layer", async () => {
    const content = newCanvasHtml({ width: 100, height: 80, layers: [TOP, ART] }, PATH);
    const setUp = setup(content.replace("</ol>", '<li data-name="Glow" data-type="glow"></li></ol>'), BOTH);
    await setUp.open();
    expect(setUp.pane.canEdit()).toBe(true);
    await exportFrom(setUp, "Top");
    expect(setUp.dialog.confirm).not.toHaveBeenCalled();
    await exportFrom(setUp, "Art");
    expect(setUp.dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'The export will leave out one layer: "Glow" (Pragma can\'t draw it).' }),
    );
  });

  it("is off, and says why, for a layer that draws nothing without a file that isn't there", async () => {
    const mask = { src: "art/gone.png", x: 0, y: 0, width: 40, height: 40 };
    const setUp = await openLayers([
      GONE,
      { ...OVER, mask },
      { ...BENEATH, mask: { ...mask, hidden: true } },
      { ...ART, name: "Masked", mask },
    ]);
    const exporting = (name: string) => {
      const { disabled, tooltip } = row(menuOf(setUp, name), "Export…") as Row & { tooltip?: string };
      return [disabled?.(), tooltip];
    };
    expect(exporting("Gone")).toEqual([true, "Its image isn't in the space"]);
    expect(exporting("Over")).toEqual([true, "Its mask isn't in the space"]);
    expect(exporting("Masked")).toEqual([true, "Its mask isn't in the space"]);
    expect(exporting("Beneath")).toEqual([false, undefined]);
  });

  it("follows a layer that moves into a group while the canvas is saved", async () => {
    const setUp = setup(writeNewCanvas({ width: 100, height: 80, layers: [TOP, UNDER] }, PATH), BOTH);
    await setUp.open();
    const { deps, pane } = setUp;
    deps.flush.mockImplementationOnce(async () => {
      pane.newGroup();
      return true;
    });
    await exportFrom(setUp, "Under");
    expect(deps.fetchPicture).toHaveBeenCalledExactlyOnceWith(PATH, "r1", { type: "png", trimmed: true }, [1, 0]);
    expect(deps.download).toHaveBeenCalledWith("Under.png", expect.any(Blob));
  });

  it("exports the row picked of two layers a file gives one id", async () => {
    const content = writeNewCanvas({ width: 100, height: 80, layers: [TOP, UNDER] }, PATH);
    const setUp = setup(content.replace(/data-id="[^"]+"/g, 'data-id="l_00000001"'), BOTH);
    await setUp.open();
    await exportFrom(setUp, "Under");
    expect(setUp.deps.fetchPicture.mock.lastCall).toEqual([PATH, "r1", { type: "png", trimmed: true }, [1]]);
    expect(setUp.deps.download).toHaveBeenCalledWith("Under.png", expect.any(Blob));
  });

  // What the dialog opens on, before the image itself can tell.
  it("takes a layer to trim where its frame stops short of the canvas's edge, or a mask hides some of it", async () => {
    const whole = { x: 0, y: 0, width: 100, height: 80 };
    const full = { ...OVER, ...whole };
    const mask = { src: "art/under.png", ...whole };
    const oval: CanvasShapeLayer = {
      kind: "shape",
      shape: "ellipse",
      name: "Oval",
      color: "#ff0000",
      opacity: 1,
      ...whole,
    };
    const paper: CanvasLayer = { kind: "solid", name: "Paper", color: "#ffffff", opacity: 1 };
    const halves = [
      { ...full, name: "Left half", width: 50 },
      { ...full, name: "Right half", x: 50, width: 50 },
    ];
    const layers: CanvasLayer[] = [
      { ...full, name: "Full" },
      { ...full, name: "Past every edge", x: -5, y: -5, width: 110, height: 90 },
      { ...full, name: "Hidden", hidden: true },
      { ...full, name: "Mask off", mask: { ...mask, hidden: true } },
      oval,
      paper,
      { ...ART, name: "Paper in a group", layers: [BENEATH, { ...paper, name: "Backdrop" }] },
      { ...ART, name: "Two halves", layers: halves },
      { ...full, name: "From the left", x: 1 },
      { ...full, name: "From the top", y: 1 },
      { ...full, name: "To the right", width: 99 },
      { ...full, name: "To the bottom", height: 79 },
      { ...full, name: "Masked", mask },
      { ...ART, name: "One half", layers: [{ ...halves[0], name: "Only half" }] },
    ];
    const setUp = await openLayers(layers);
    const seems: Record<string, boolean | undefined> = {};
    for (const { name } of layers) {
      await exportFrom(setUp, name);
      const form: FormOptions | undefined = setUp.dialog.form.mock.lastCall?.[0];
      seems[name] = form?.fields.find(({ id }) => id === "extent")?.when?.({});
    }
    const trims = Object.keys(seems).filter((name) => seems[name]);
    expect(trims).toEqual(["From the left", "From the top", "To the right", "To the bottom", "Masked", "One half"]);
    expect(Object.values(seems)).not.toContain(undefined);
  });

  it("holds the image against its own canvas's size, never that of one opened under the dialog", async () => {
    const setUp = await openLayers([{ ...OVER, width: 100, height: 80 }, UNDER]);
    const { deps, dialog, pane } = setUp;
    const header = new DataView(new ArrayBuffer(24));
    header.setUint32(16, 100);
    header.setUint32(20, 80);
    const picture = new Blob([header]);
    deps.fetchPicture.mockResolvedValue(picture);
    const offered: (boolean | undefined)[] = [];
    dialog.form.mockImplementationOnce(async ({ fields, onChange }: FormOptions) => {
      const look = async () => {
        onChange?.({ type: "png" });
        await picture.slice(16, 24).arrayBuffer();
        await new Promise((done) => setTimeout(done));
        offered.push(fields.find(({ id }) => id === "extent")?.when?.({}));
      };
      await look();
      await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [UNDER] }, "other.canvas.html"));
      await look();
      return null;
    });
    row(menuOf(setUp, "Over"), "Export…").run();
    await vi.waitFor(() => expect(offered).toEqual([false, false]));
    expect(deps.fetchPicture).toHaveBeenCalledTimes(1);
  });

  // The dialog covers the stage alone, so the list and the settings beside it
  // still change the canvas.
  it("draws the layer as it is changed and moved beside the open dialog, saved first", async () => {
    const setUp = setup(writeNewCanvas({ width: 100, height: 80, layers: [TOP, UNDER] }, PATH), BOTH);
    await setUp.open();
    const { deps, pane } = setUp;
    const refused = await exportFrom(setUp, "Under", () => {
      enterNumber(pane, "Opacity", "50");
      pane.newGroup();
      deps.flush.mockClear();
      deps.settledRevision.mockReturnValue("r2");
    });
    expect(refused).toBeUndefined();
    expect(deps.flush).toHaveBeenCalledWith(PATH);
    expect(deps.fetchPicture).toHaveBeenCalledExactlyOnceWith(PATH, "r2", { type: "png", trimmed: true }, [1, 0]);
  });

  it("draws the layer once while nothing changes, and again after a change", async () => {
    const setUp = await openLayers([TOP, UNDER]);
    const { deps, dialog, pane } = setUp;
    const drawn: number[] = [];
    dialog.form.mockImplementationOnce(async ({ submit }: FormOptions) => {
      const values = { name: "Top", type: "png", extent: "trimmed", transparency: "true", target: "device" };
      const press = async () => {
        await submit?.(values);
        drawn.push(deps.fetchPicture.mock.calls.length);
      };
      await press();
      await press();
      enterNumber(pane, "Opacity", "50");
      await press();
      return values;
    });
    row(menuOf(setUp, "Top"), "Export…").run();
    await vi.waitFor(() => expect(drawn).toEqual([1, 1, 2]));
  });

  it("says in the dialog that the layer is gone, or that the canvas isn't saved, and draws nothing", async () => {
    const setUp = setup(writeNewCanvas({ width: 100, height: 80, layers: [TOP, UNDER] }, PATH), BOTH);
    await setUp.open();
    const { deps, pane } = setUp;
    const unsaved = () => deps.flush.mockResolvedValueOnce(false);
    expect(await exportFrom(setUp, "Top", unsaved)).toBe("The canvas isn't saved yet, so it can't be exported.");
    const deleted = () => {
      pressRow(pane, 0);
      pane.keyEdit("delete");
    };
    expect(await exportFrom(setUp, "Top", deleted)).toBe("The layer is no longer on the canvas.");
    expect(deps.fetchPicture).not.toHaveBeenCalled();
  });

  it("still exports from its own canvas once another one is open", async () => {
    const setUp = await openLayers([TOP, UNDER]);
    const { deps, pane } = setUp;
    const other = newCanvasHtml({ width: 4, height: 4, layers: [UNDER, TOP] }, "other.canvas.html");
    await exportFrom(setUp, "Under", async () => {
      await openOther(pane, other);
      deps.settledRevision.mockReturnValue("r2");
    });
    expect(deps.fetchPicture).toHaveBeenCalledExactlyOnceWith(PATH, "r1", { type: "png", trimmed: true }, [1]);
  });

  it("opens no dialog before the canvas is saved, nor once another canvas is open", async () => {
    const setUp = await openLayers([TOP, UNDER]);
    const { deps, dialog, group, pane } = setUp;
    deps.flush.mockResolvedValueOnce(false);
    await exportFrom(setUp, "Top");
    expect(group.announce).toHaveBeenCalledWith("The canvas isn't saved yet, so it can't be exported.");
    group.announce.mockClear();
    for (const saved of [true, false]) {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      deps.flush.mockClear().mockReturnValueOnce(promise);
      row(menuOf(setUp, "Top"), "Export…").run();
      await vi.waitFor(() => expect(deps.flush).toHaveBeenCalledOnce());
      await openOther(pane, newCanvasHtml({ width: 4, height: 4, layers: [UNDER, TOP] }, "other.canvas.html"));
      resolve(saved);
      await new Promise((done) => setTimeout(done));
      await setUp.open();
    }
    expect(dialog.form).not.toHaveBeenCalled();
    expect(group.announce).not.toHaveBeenCalled();
  });
});

describe("the selected layers' menu", () => {
  const merged = {
    name: "merged.png",
    src: "poster.canvas/merged.png",
    size: { width: 100, height: 80 },
    token: "merge",
  };
  const selected = (pane: Pane) =>
    [...pane.layers.element.querySelectorAll('.canvas-layer-row[aria-selected="true"] .canvas-layer-name')].map(
      (name) => name.textContent,
    );
  const menuOn = (setUp: SetUp, name: string): (Row & Pick<MenuItem, "danger" | "tooltip">)[] => {
    setUp.deps.contextMenu.open.mockClear();
    rowNamed(setUp, name)
      .querySelector(".canvas-layer-name")
      ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const options = setUp.deps.contextMenu.open.mock.calls.at(-1)?.[0];
    return [...(options?.items ?? []), ...(options?.itemsAfter ?? [])];
  };

  it("selects a range with Shift, toggles individual rows and replaces the selection on a plain click", async () => {
    const setUp = await openLayers([TOP, OVER, BENEATH, UNDER]);
    const { pane, saved } = setUp;
    const tree = pane.layers.element.querySelector('[role="tree"]');
    expect(tree?.getAttribute("aria-multiselectable")).toBe("true");
    pressRow(pane, 1);
    expect(pane.canKeyEdit("delete")).toBe(true);
    pressRow(pane, 3, { shiftKey: true });
    expect(selected(pane)).toEqual(["Over", "Beneath", "Under"]);
    expect(pane.layers.actions.textContent).not.toContain("Merge layers");
    expect(pane.canKeyEdit("delete")).toBe(false);
    pane.keyEdit("delete");
    pressRow(pane, 2, { ctrlKey: true });
    expect(selected(pane)).toEqual(["Over", "Under"]);
    expect(row(menuOn(setUp, "Over"), "Merge layers").disabled?.()).toBe(true);
    pressRow(pane, 2, { metaKey: true });
    expect(selected(pane)).toEqual(["Over", "Beneath", "Under"]);
    pressRow(pane, 2);
    expect(selected(pane)).toEqual(["Beneath"]);
    expect(pane.canKeyEdit("delete")).toBe(true);
    tree?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", shiftKey: true, bubbles: true }));
    expect(selected(pane)).toEqual(["Over", "Beneath"]);
    tree?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(selected(pane)).toEqual([]);
    expect(saved()).toBeUndefined();
  });

  it("groups the selection's actions in order and opens a single layer's own menu outside it", async () => {
    const setUp = await openLayers([OVER, BENEATH, UNDER]);
    const { pane } = setUp;
    pressRow(pane, 0);
    pressRow(pane, 1, { ctrlKey: true });
    const items = menuOn(setUp, "Over");
    const labels = items.flatMap(({ group, label }, i) => (i && group !== items[i - 1].group ? ["|", label] : [label]));
    expect(labels).toEqual(["Color…", "|", "Merge layers", "|", "Duplicate", "Lock", "|", "Delete"]);
    expect(items.at(-1)?.danger).toBe(true);
    expect(items.filter((item) => item.disabled?.())).toEqual([]);
    expect(selected(pane)).toEqual(["Over", "Beneath"]);
    expect(items.map((item) => item.label)).not.toContain("Export…");
    const outside = menuOn(setUp, "Under").map((item) => item.label);
    expect(outside).toContain("Rename…");
    expect(outside).not.toContain("Merge layers");
    expect(selected(pane)).toEqual(["Under"]);
  });

  it.each([
    { state: "locked", reason: /lock/i },
    { state: "hidden", reason: /show/i },
  ])("explains why a $state layer can't merge and allows the other applicable actions", async ({ state, reason }) => {
    const setUp = await openLayers([{ ...OVER, [state]: true }, BENEATH]);
    const { pane } = setUp;
    pressRow(pane, 0);
    pressRow(pane, 1, { shiftKey: true });
    expect(selected(pane)).toEqual(["Over", "Beneath"]);
    const items = menuOn(setUp, "Beneath");
    expect(items.find((item) => item.label === "Merge layers")?.tooltip).toMatch(reason);
    expect(items.filter((item) => item.disabled?.()).map((item) => item.label)).toEqual(
      state === "locked" ? ["Merge layers", "Delete"] : ["Merge layers"],
    );
    expect(setUp.saved()).toBeUndefined();
  });

  it("previews a label color across the selection, cancels it and undoes a pick to the separate colors", async () => {
    const setUp = await openLayers([{ ...TOP, locked: true, labelColor: "#0db14c" }, OVER, UNDER]);
    const { pane, deps } = setUp;
    const colors = () =>
      [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-block")].map((block) =>
        block.style.getPropertyValue("--label-color"),
      );
    pressRow(pane, 0);
    pressRow(pane, 2, { ctrlKey: true });
    row(menuOn(setUp, "Under"), "Color…").run();
    typeHex("#ff0000");
    expect(colors()).toEqual(["#ff0000", "", "#ff0000"]);
    escapePicker();
    expect(colors()).toEqual(["#0db14c", "", ""]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    row(menuOn(setUp, "Top"), "Color…").run();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="Blue"]')?.click();
    expect(colors()).toEqual(["#0189d2", "", "#0189d2"]);
    expect(deps.scheduleSave).toHaveBeenCalledOnce();
    pane.keyEdit("undo");
    expect(colors()).toEqual(["#0db14c", "", ""]);
    expect(selected(pane)).toEqual(["Top", "Under"]);
  });

  it("locks a mixed selection, offers Unlock when all are locked and undoes each action separately", async () => {
    const setUp = await openLayers([{ ...OVER, locked: true }, BENEATH, UNDER]);
    const { pane, deps } = setUp;
    const locks = () =>
      [...pane.layers.element.querySelectorAll(".canvas-layer-lock")].map((lock) => lock.getAttribute("aria-label"));
    pressRow(pane, 0);
    pressRow(pane, 1, { shiftKey: true });
    row(menuOn(setUp, "Beneath"), "Lock").run();
    expect(locks()).toEqual(["Unlock Over", "Unlock Beneath"]);
    expect(deps.scheduleSave).toHaveBeenCalledOnce();
    pane.keyEdit("undo");
    expect(locks()).toEqual(["Unlock Over"]);
    pane.keyEdit("redo");
    row(menuOn(setUp, "Over"), "Unlock").run();
    expect(locks()).toEqual([]);
    pane.keyEdit("undo");
    expect(locks()).toEqual(["Unlock Over", "Unlock Beneath"]);
    expect(selected(pane)).toEqual(["Over", "Beneath"]);
  });

  const art: CanvasGroup = { kind: "group", name: "Art", opacity: 1, isolation: "isolate", layers: [OVER, BENEATH] };
  const savedLayers = ({ deps }: SetUp) =>
    (parseCanvasFile(deps.scheduleSave.mock.calls.at(-1)?.[1] as string) as ParsedCanvas).layers;
  const names = (layers: readonly CanvasLayer[]) => layers.map((layer) => layer.name);

  it("keeps every selected layer when deleting a group would remove a locked child", async () => {
    const setUp = await openLayers([{ ...art, layers: [{ ...OVER, locked: true }] }, UNDER]);
    pressRow(setUp.pane, 0);
    pressRow(setUp.pane, 2, { ctrlKey: true });
    const remove = row(menuOn(setUp, "Under"), "Delete");
    expect(remove.disabled?.()).toBe(true);
    remove.run();
    expect(setUp.saved()).toBeUndefined();
  });

  it("restores each color on Escape even after a custom color has settled", async () => {
    const setUp = await openLayers([{ ...TOP, labelColor: "#0db14c" }, UNDER]);
    pressRow(setUp.pane, 0);
    pressRow(setUp.pane, 1, { shiftKey: true });
    row(menuOn(setUp, "Under"), "Color…").run();
    typeHex("#123456", true);
    const colors = () => savedLayers(setUp).map((layer) => layer.labelColor);
    expect(colors()).toEqual(["#123456", "#123456"]);
    escapePicker();
    expect(colors()).toEqual(["#0db14c", undefined]);
    row(menuOn(setUp, "Top"), "Color…").run();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="No color"]')?.click();
    expect(colors()).toEqual([undefined, undefined]);
  });

  it("duplicates a block above the first selected sibling in each parent and selects the copies", async () => {
    const setUp = await openLayers([TOP, art, UNDER]);
    const { pane, deps, rows } = setUp;
    pressRow(pane, 4);
    for (const index of [3, 2, 0]) pressRow(pane, index, { ctrlKey: true });
    row(menuOn(setUp, "Under"), "Duplicate").run();
    const layers = savedLayers(setUp);
    expect(names(layers)).toEqual(["Top 2", "Under 2", "Top", "Art", "Under"]);
    expect(names((layers[3] as CanvasGroup).layers)).toEqual(["Over 2", "Beneath 2", "Over", "Beneath"]);
    expect(selected(pane)).toEqual(["Top 2", "Under 2", "Over 2", "Beneath 2"]);
    expect(deps.scheduleSave).toHaveBeenCalledOnce();
    pane.keyEdit("undo");
    expect(rows().map(([name]) => name)).toEqual(["Top", "Art", "Over", "Beneath", "Under"]);
    expect(selected(pane)).toEqual(["Top", "Over", "Beneath", "Under"]);
    pane.keyEdit("redo");
    expect(selected(pane)).toEqual(["Top 2", "Under 2", "Over 2", "Beneath 2"]);
  });

  it("takes a selected child with its group just once for Duplicate and Delete", async () => {
    const setUp = await openLayers([art, TOP, UNDER]);
    const { pane, deps, rows } = setUp;
    pressRow(pane, 0);
    pressRow(pane, 1, { ctrlKey: true });
    pressRow(pane, 4, { ctrlKey: true });
    row(menuOn(setUp, "Over"), "Duplicate").run();
    const layers = savedLayers(setUp);
    expect(names(layers)).toEqual(["Art 2", "Under 2", "Art", "Top", "Under"]);
    expect(names((layers[0] as CanvasGroup).layers)).toEqual(["Over", "Beneath"]);
    expect(selected(pane)).toEqual(["Art 2", "Under 2"]);
    pane.keyEdit("undo");
    deps.scheduleSave.mockClear();
    row(menuOn(setUp, "Art"), "Delete").run();
    expect(rows().map(([name]) => name)).toEqual(["Top"]);
    expect(deps.scheduleSave).toHaveBeenCalledOnce();
    pane.keyEdit("undo");
    expect(rows().map(([name]) => name)).toEqual(["Art", "Over", "Beneath", "Top", "Under"]);
    expect(selected(pane)).toEqual(["Art", "Over", "Under"]);
  });

  it("merges within a group from the menu and undoes it in one step", async () => {
    const group: CanvasGroup = {
      kind: "group",
      name: "Art",
      opacity: 1,
      isolation: "isolate",
      layers: [TOP, OVER, BENEATH, UNDER],
    };
    const content = writeNewCanvas({ width: 100, height: 80, layers: [group] }, PATH);
    const setUp = setup(content, BOTH);
    const { pane, deps, rows } = setUp;
    deps.mergeLayers.mockResolvedValue(merged);
    setUp.replaceImages({ ...BOTH, [merged.src]: { path: merged.src, version: "m1" } });
    await setUp.open();
    pressRow(pane, 3);
    pressRow(pane, 2, { shiftKey: true });
    row(menuOn(setUp, "Beneath"), "Merge layers").run();
    await vi.waitFor(() => expect(rows().map(([name]) => name)).toEqual(["Art", "Top", "Merged layer", "Under"]));
    expect(deps.mergeLayers).toHaveBeenCalledWith(PATH, "r1", [0, 1], 2);
    expect(deps.writeImport).toHaveBeenCalledExactlyOnceWith(PATH, expect.any(String), "r1", merged.token);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    const html = deps.writeImport.mock.calls[0][1];
    const children = (text: string) => ((parseCanvasFile(text) as ParsedCanvas).layers[0] as CanvasGroup).layers;
    const before = children(content);
    const after = children(html);
    expect(after).toMatchObject([
      { name: "Top", id: before[0].id },
      { name: "Merged layer", src: merged.src, id: expect.stringMatching(/^l_[0-9a-f]{8}$/) },
      { name: "Under", id: before[3].id },
    ]);
    expect(before.map((layer) => layer.id)).not.toContain(after[1].id);
    expect(selected(pane)).toEqual(["Merged layer"]);
    pane.keyEdit("undo");
    expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).toBe(content);
    expect(selected(pane)).toEqual(["Over", "Beneath"]);
    expect(pane.canKeyEdit("undo")).toBe(false);
    pane.layers.element
      .querySelector('[role="tree"]')
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", shiftKey: true, bubbles: true }));
    expect(selected(pane)).toEqual(["Top", "Over", "Beneath"]);
    pane.keyEdit("redo");
    expect(deps.scheduleSave.mock.calls.at(-1)?.[1]).toBe(html);
    expect(selected(pane)).toEqual(["Merged layer"]);
    expect(deps.mergeLayers).toHaveBeenCalledOnce();
  });

  it("abandons a staged merge if a different layer was selected while it rendered", async () => {
    const setUp = await openLayers([OVER, BENEATH, UNDER]);
    const { pane, deps, saved } = setUp;
    const { resolve, promise } = Promise.withResolvers<typeof merged>();
    deps.mergeLayers.mockReturnValue(promise);
    pressRow(pane, 0);
    pressRow(pane, 1, { shiftKey: true });
    row(menuOn(setUp, "Beneath"), "Merge layers").run();
    await vi.waitFor(() => expect(deps.mergeLayers).toHaveBeenCalledOnce());
    pressRow(pane, 2);
    resolve(merged);
    await promise;
    expect(selected(pane)).toEqual(["Under"]);
    expect(deps.writeImport).not.toHaveBeenCalled();
    expect(saved()).toBeUndefined();
  });
});

describe("a locked layer", () => {
  interface Row {
    label: string;
    run(): void;
    disabled?(): boolean;
  }

  const menuOf = (setUp: SetUp, name: string): Row[] => {
    setUp.deps.contextMenu.open.mockClear();
    rowNamed(setUp, name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const options = setUp.deps.contextMenu.open.mock.calls.at(-1)?.[0];
    return [...(options?.items ?? []), ...(options?.itemsAfter ?? [])];
  };
  const click = ({ pane }: SetUp, x: number, y: number) =>
    pane.element
      .querySelector(".canvas-checker")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));

  it("locks from its menu, its row showing a lock, which unlocks it", async () => {
    const setUp = await openLayers([OVER, BENEATH]);
    expect(rowNamed(setUp, "Over").querySelector(".canvas-layer-lock")).toBeNull();
    menuOf(setUp, "Over")
      .find((item) => item.label === "Lock")
      ?.run();
    expect(setUp.saved()).toMatch(/data-name="Over"[^>]*data-lock="locked"/);
    const lock = rowNamed(setUp, "Over").querySelector<HTMLButtonElement>(".canvas-layer-lock");
    expect(lock?.getAttribute("aria-label")).toBe("Unlock Over");
    expect(menuOf(setUp, "Over").map((item) => item.label)).toContain("Unlock");

    lock?.click();
    expect(setUp.saved()).not.toContain("data-lock");
    expect(rowNamed(setUp, "Over").querySelector(".canvas-layer-lock")).toBeNull();
  });

  it("disables the replacement picker and all nine anchors on a locked image", async () => {
    const { pane } = await openLayers([{ ...OVER, locked: true, replacementFit: "fill" }]);
    pressRow(pane, 0);
    expect(picker(pane, "Scaling").disabled).toBe(true);
    expect(pane.controls?.querySelectorAll('[aria-label="Image alignment"] button:disabled')).toHaveLength(9);
  });

  it("lets a click or a drag on the stage through to the layer beneath, and shows no handles", async () => {
    const setUp = await openLayers([{ ...OVER, locked: true }, BENEATH]);
    click(setUp, 30, 30);
    expect(selectedRow(setUp)).toBe("Beneath");
    click(setUp, 10, 10);
    expect(selectedRow(setUp)).toBeUndefined();

    pressRow(setUp.pane, 0);
    expect(selectedRow(setUp)).toBe("Over");
    const handles = [...setUp.pane.element.querySelectorAll<HTMLElement>(".canvas-selection .canvas-handle")];
    expect(handles.length).toBeGreaterThan(0);
    expect(handles.filter((handle) => !handle.hidden)).toEqual([]);

    setUp
      .stage()[0]
      .dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: 10, clientY: 10 }),
      );
    window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 30, clientY: 30 }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(setUp.saved()).toBeUndefined();
  });

  it("keeps its settings read-only and takes no Delete, adjustment or effect, but hides and renames", async () => {
    const setUp = await openLayers([{ ...OVER, locked: true }, BENEATH]);
    const { pane, saved } = setUp;
    pressRow(pane, 1);
    expect(pane.controls?.querySelector<HTMLInputElement>('input[aria-label="X"]')?.disabled).toBe(false);
    expect(pane.canKeyEdit("delete")).toBe(true);

    pressRow(pane, 0);
    expect(pane.controls?.querySelector<HTMLInputElement>('input[aria-label="X"]')?.disabled).toBe(true);
    expect(pane.controls?.querySelector<HTMLInputElement>('input[type="text"][aria-label="Opacity"]')?.disabled).toBe(
      true,
    );
    expect(pane.canKeyEdit("delete")).toBe(false);
    pane.keyEdit("delete");
    const menu = menuOf(setUp, "Over");
    expect(menu.map((item) => item.label)).toEqual([
      ...["Rename…", "Color…", "Duplicate", "Unlock", "Embed", "Export…", "Delete"],
    ]);
    expect(menu.filter((item) => item.disabled?.()).map((item) => item.label)).toEqual(["Embed", "Delete"]);
    expect(saved()).toBeUndefined();

    rowNamed(setUp, "Over").querySelector<HTMLButtonElement>(".canvas-layer-eye")?.click();
    expect(saved()).toMatch(/data-name="Over"[^>]*data-visibility="hidden"/);
    menuOf(setUp, "Over")
      .find((item) => item.label === "Rename…")
      ?.run();
    const field = pane.layers.element.querySelector<HTMLInputElement>(".canvas-layer-rename") as HTMLInputElement;
    field.value = "Sky";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(saved()).toMatch(/data-name="Sky"[^>]*data-lock="locked"/);
  });

  it("locks a group's layers with it, which show no lock of their own", async () => {
    const light: CanvasGroup = {
      kind: "group",
      name: "Light",
      opacity: 1,
      isolation: "pass-through",
      layers: [OVER],
      locked: true,
    };
    const setUp = await openLayers([light, BENEATH]);
    expect(rowNamed(setUp, "Light").querySelector(".canvas-layer-lock")).not.toBeNull();
    expect(rowNamed(setUp, "Over").querySelector(".canvas-layer-lock")).toBeNull();
    click(setUp, 30, 30);
    expect(selectedRow(setUp)).toBe("Beneath");

    pressRow(setUp.pane, 1);
    expect(selectedRow(setUp)).toBe("Over");
    expect(setUp.pane.controls?.querySelector<HTMLInputElement>('input[aria-label="X"]')?.disabled).toBe(true);
    expect(setUp.pane.canKeyEdit("delete")).toBe(false);
  });
});

describe("the guides of open groups", () => {
  const group = (name: string, layers: CanvasLayer[], fields: Partial<CanvasGroup> = {}): CanvasGroup => ({
    kind: "group",
    name,
    opacity: 1,
    isolation: "pass-through",
    layers,
    ...fields,
  });
  const LAST = { ...BENEATH, name: "Last" };
  // Each layer's guides, the outermost group's first: | a line, # a darker one.
  const guides = ({ pane }: SetUp) =>
    Object.fromEntries(
      [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-block")].map((block) => [
        block.querySelector(".canvas-layer-name")?.textContent,
        [...block.querySelectorAll(".canvas-layer-guide")]
          .map((guide) => (guide.classList.contains("active") ? "#" : "|"))
          .join(""),
      ]),
    );

  it("draws one for each group around a layer, darker for the group directly holding the selected one", async () => {
    const setUp = await openLayers([group("Outer", [OVER, group("Inner", [BENEATH])]), LAST]);
    setUp.pane.showCanvasSettings();
    expect(guides(setUp)).toEqual({ Outer: "", Over: "|", Inner: "|", Beneath: "||", Last: "" });
    pressRow(setUp.pane, 3);
    expect(guides(setUp)).toEqual({ Outer: "", Over: "|", Inner: "|", Beneath: "|#", Last: "" });
    pressRow(setUp.pane, 2);
    expect(guides(setUp)).toEqual({ Outer: "", Over: "#", Inner: "#", Beneath: "#|", Last: "" });
    pressRow(setUp.pane, 0);
    expect(guides(setUp)).toEqual({ Outer: "", Over: "|", Inner: "|", Beneath: "||", Last: "" });
  });

  it("darkens the guide of every group that holds one of several selected layers", async () => {
    const setUp = await openLayers([group("One", [OVER]), group("Two", [BENEATH]), group("Three", [LAST])]);
    pressRow(setUp.pane, 1);
    pressRow(setUp.pane, 5, { ctrlKey: true });
    expect(guides(setUp)).toEqual({ One: "", Over: "#", Two: "", Beneath: "|", Three: "", Last: "#" });
  });

  it("leaves the group's own effects clear, and a selected effect darkens its own list's guide alone", async () => {
    const blur = { radius: 4, edges: "soft" as const };
    const setUp = await openLayers([group("Things", [{ ...OVER, blur }], { blur })]);
    const effects = () => [...setUp.pane.layers.element.querySelectorAll(".canvas-layer-part")];
    expect(effects()).toHaveLength(2);
    effects()[1].dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
    expect(guides(setUp)).toEqual({ Things: "", Over: "|" });
    expect(effects().map((row) => row.classList.contains("guide-active"))).toEqual([false, true]);
  });
});

describe("a layer's label color", () => {
  const blockOf = (setUp: SetUp, name: string) => {
    const block = rowNamed(setUp, name).closest<HTMLElement>(".canvas-layer-block");
    if (!block) throw new Error(`no block around ${name}`);
    return block;
  };
  const eyeOf = (setUp: SetUp, name: string) => {
    const eye = rowNamed(setUp, name).querySelector<HTMLButtonElement>(".canvas-layer-eye");
    if (!eye) throw new Error(`no eye on ${name}`);
    return eye;
  };
  const pickColor = (setUp: SetUp, name: string) => {
    setUp.deps.contextMenu.open.mockClear();
    rowNamed(setUp, name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const options = setUp.deps.contextMenu.open.mock.calls.at(-1)?.[0];
    const row = options?.items.find((item: { label: string }) => item.label === "Color…");
    if (!row) throw new Error(`no Color… on ${name}`);
    row.run();
  };
  const swatch = (label: string) =>
    document.querySelector<HTMLButtonElement>(`.color-picker-swatch[aria-label="${label}"]`)?.click();

  it("colors a layer from its menu, on its block alone, and takes it away with No color", async () => {
    const setUp = await openLayers([OVER, BENEATH]);
    pickColor(setUp, "Over");
    swatch("Blue");
    expect(setUp.saved()).toMatch(/data-name="Over"[^>]*data-label-color="#0189d2"/);
    const block = blockOf(setUp, "Over");
    expect(block.classList.contains("labeled")).toBe(true);
    expect(block.style.getPropertyValue("--label-color")).toBe("#0189d2");
    expect(block.style.getPropertyValue("--label-ink")).not.toBe("");
    expect(blockOf(setUp, "Beneath").classList.contains("labeled")).toBe(false);
    expect(document.activeElement).toBe(eyeOf(setUp, "Over"));

    pickColor(setUp, "Over");
    swatch("No color");
    expect(setUp.saved()).not.toContain("data-label-color");
    expect(blockOf(setUp, "Over").classList.contains("labeled")).toBe(false);
  });

  it("colors the block as a color is typed, saving it once it settles, and Escape puts back the first", async () => {
    const setUp = await openLayers([{ ...OVER, labelColor: "#0db14c" }, BENEATH]);
    const before = setUp.saved();
    pickColor(setUp, "Over");
    typeHex("#ff0000");
    expect(blockOf(setUp, "Over").style.getPropertyValue("--label-color")).toBe("#ff0000");
    expect(setUp.saved()).toBe(before);
    typeHex("#ff0000", true);
    expect(setUp.saved()).toMatch(/data-label-color="#ff0000"/);
    escapePicker();
    expect(setUp.saved()).toMatch(/data-label-color="#0db14c"/);

    pickColor(setUp, "Over");
    typeHex("#0000ff");
    escapePicker();
    expect(blockOf(setUp, "Over").style.getPropertyValue("--label-color")).toBe("#0db14c");
  });

  const things = (layers: CanvasLayer[], labelColor?: string): CanvasGroup => ({
    kind: "group",
    name: "Things",
    opacity: 1,
    isolation: "pass-through",
    labelColor,
    layers,
  });
  // The color a layer's block wears, and whether it is its group's.
  const worn = (setUp: SetUp, name: string) => {
    const block = blockOf(setUp, name);
    return [block.style.getPropertyValue("--label-color"), block.classList.contains("from-group")];
  };

  it("tints the layers of a colored group that have no color of their own", async () => {
    const setUp = await openLayers([things([OVER, { ...BENEATH, labelColor: "#0189d2" }], "#0db14c")]);
    expect(worn(setUp, "Things")).toEqual(["#0db14c", false]);
    expect(worn(setUp, "Over")).toEqual(["#0db14c", true]);
    expect(worn(setUp, "Beneath")).toEqual(["#0189d2", false]);
  });

  it("joins all a colored group holds to it, a layer with its own color included", async () => {
    const held = [OVER, { ...BENEATH, labelColor: "#0189d2" }];
    const joined = (setUp: SetUp) =>
      ["Things", "Over", "Beneath"].map((name) => blockOf(setUp, name).classList.contains("joined"));
    expect(joined(await openLayers([things(held, "#0db14c")]))).toEqual([false, true, true]);
    expect(joined(await openLayers([things(held)]))).toEqual([false, false, false]);
  });

  it("tints a group's layers as its color is typed, and Escape puts back the first", async () => {
    const setUp = await openLayers([things([OVER, { ...BENEATH, labelColor: "#0189d2" }], "#0db14c")]);
    pickColor(setUp, "Things");
    typeHex("#ff0000");
    expect(worn(setUp, "Things")).toEqual(["#ff0000", false]);
    expect(worn(setUp, "Over")).toEqual(["#ff0000", true]);
    expect(worn(setUp, "Beneath")).toEqual(["#0189d2", false]);
    escapePicker();
    expect(worn(setUp, "Over")).toEqual(["#0db14c", true]);
  });

  const headOf = ({ pane }: SetUp) => {
    const head = pane.controls?.querySelector<HTMLElement>(".canvas-layer-settings-head");
    if (!head) throw new Error("no heading over the settings");
    return head;
  };
  const headWears = (setUp: SetUp) => {
    const { classList, style } = headOf(setUp);
    return [style.getPropertyValue("--label-color"), classList.contains("labeled"), classList.contains("from-group")];
  };

  it("tints the settings' heading as the selected layer's block, its group's color included", async () => {
    const setUp = await openLayers([things([OVER, { ...BENEATH, labelColor: "#0189d2" }], "#0db14c"), OVER]);
    pressRow(setUp.pane, 0);
    expect(headWears(setUp)).toEqual(["#0db14c", true, false]);
    pressRow(setUp.pane, 1);
    expect(headWears(setUp)).toEqual(["#0db14c", true, true]);
    pressRow(setUp.pane, 2);
    expect(headWears(setUp)).toEqual(["#0189d2", true, false]);
    pressRow(setUp.pane, 3);
    expect(headWears(setUp)).toEqual(["", false, false]);
    pressRow(setUp.pane, 2);
    setUp.pane.showCanvasSettings();
    expect(headWears(setUp)).toEqual(["", false, false]);
  });

  it("tints the heading as a color is typed, and Escape puts back the group's", async () => {
    const setUp = await openLayers([things([OVER], "#0db14c")]);
    pickColor(setUp, "Over");
    typeHex("#ff0000");
    expect(headWears(setUp)).toEqual(["#ff0000", true, false]);
    escapePicker();
    expect(headWears(setUp)).toEqual(["#0db14c", true, true]);
  });

  it("offers a layer in a colored group the group's color as Default, which saves none", async () => {
    const setUp = await openLayers([things([{ ...OVER, labelColor: "#0189d2" }], "#0db14c")]);
    pickColor(setUp, "Over");
    swatch("Default");
    expect(setUp.saved()).not.toContain('data-label-color="#0189d2"');
    expect(worn(setUp, "Over")).toEqual(["#0db14c", true]);
  });

  it("holds a layer's adjustments and effects in the block its color tints", async () => {
    const blur = { radius: 4, edges: "soft" as const };
    const setUp = await openLayers([
      { ...OVER, labelColor: "#0db14c", blur },
      { ...BENEATH, blur },
    ]);
    for (const name of ["Over", "Beneath"]) {
      expect([...blockOf(setUp, name).children].map((child) => child.classList[0])).toEqual([
        "canvas-layer-row",
        "canvas-layer-parts-label",
        "canvas-layer-part",
      ]);
    }
  });

  it("colors a locked layer, whose lock it keeps", async () => {
    const setUp = await openLayers([{ ...OVER, locked: true }, BENEATH]);
    pickColor(setUp, "Over");
    swatch("Yellow");
    expect(setUp.saved()).toMatch(/data-name="Over"[^>]*data-lock="locked" data-label-color="#ecb72b"/);
  });

  const nameOf = ({ pane }: SetUp) => {
    const name = pane.element.querySelector<HTMLElement>(".canvas-selection-name");
    if (!name) throw new Error("no name over the selection");
    return name;
  };
  // The pointer over the stage, at canvas pixels: the stage sits at the
  // page's corner, unzoomed, in jsdom.
  const pointAt = ({ pane }: SetUp, x: number, y: number, on?: Element) =>
    (on ?? pane.element.querySelector(".canvas-stage"))?.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 1, bubbles: true, clientX: x, clientY: y }),
    );
  // The name waits as a tooltip does, on timers faked once the canvas is open.
  const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const rest = (setUp: SetUp, x: number, y: number) => {
    pointAt(setUp, x, y);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
  };
  afterEach(() => vi.useRealTimers());

  it("names the selected layer over the canvas in its label color, else in grey", async () => {
    const setUp = await openLayers([
      { ...OVER, width: 200, labelColor: "#0db14c" },
      { ...BENEATH, width: 200 },
    ]);
    fakeTimers();
    pressRow(setUp.pane, 0);
    rest(setUp, 10, 10);
    const name = nameOf(setUp);
    expect(name.textContent).toBe("Over");
    expect(name.hidden).toBe(false);
    expect(name.classList.contains("labeled")).toBe(true);
    expect(name.style.getPropertyValue("--label-color")).toBe("#0db14c");

    pressRow(setUp.pane, 1);
    expect(name.textContent).toBe("Beneath");
    expect(name.classList.contains("labeled")).toBe(false);
    expect(name.style.getPropertyValue("--label-color")).toBe("");
  });

  it("shows the name once the pointer rests on the selected layer's turned box or a handle, as a tooltip shows", async () => {
    const setUp = await openLayers([{ ...OVER, width: 200, rotation: 45 }, BENEATH]);
    fakeTimers();
    pressRow(setUp.pane, 0);
    const name = nameOf(setUp);
    pointAt(setUp, 100, 20);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS - 1);
    pointAt(setUp, 110, 20);
    expect(name.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    expect(name.hidden).toBe(false);
    expect(name.classList.contains("is-instant")).toBe(false);

    pointAt(setUp, 2, 2);
    expect(name.hidden).toBe(true);
    vi.advanceTimersByTime(TOOLTIP_WARM_MS - 1);
    pointAt(setUp, 2, 2, setUp.pane.element.querySelector(".canvas-handle.rotate") ?? undefined);
    expect(name.hidden).toBe(false);
    expect(name.classList.contains("is-instant")).toBe(true);

    setUp.pane.element.querySelector(".canvas-stage")?.dispatchEvent(new PointerEvent("pointerleave"));
    expect(name.hidden).toBe(true);
    vi.advanceTimersByTime(TOOLTIP_WARM_MS);
    pointAt(setUp, 100, 20);
    expect(name.hidden).toBe(true);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(name.hidden).toBe(false);
  });

  it("hides the name while a handle or the layer is dragged, and waits again once it's let go", async () => {
    const setUp = await openLayers([{ ...OVER, width: 200 }, BENEATH]);
    fakeTimers();
    pressRow(setUp.pane, 0);
    rest(setUp, 10, 10);
    const name = nameOf(setUp);
    expect(name.hidden).toBe(false);
    const press = (target: Element | null | undefined, x: number, y: number) =>
      target?.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: x, clientY: y }),
      );
    // A move goes to what is under the pointer and bubbles to the window,
    // where a drag follows it.
    const moveTo = (x: number, y: number, on?: Element) => pointAt(setUp, x, y, on);
    const letGo = () => window.dispatchEvent(new PointerEvent("pointerup"));

    // The drag's first step lands off the layer, so the name hides before
    // the drag draws; it waits anew all the same.
    press(setUp.pane.element.querySelector(".canvas-handle.bottom-right"), 200, 40);
    expect(name.hidden).toBe(false);
    moveTo(240, 48);
    expect(name.hidden).toBe(true);
    letGo();
    pointAt(setUp, 10, 10);
    expect(name.hidden).toBe(true);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(name.hidden).toBe(false);

    press(
      setUp.stage().find((item) => item.dataset.name === "Over"),
      10,
      10,
    );
    moveTo(30, 30);
    expect(name.hidden).toBe(true);
    letGo();
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(name.hidden).toBe(false);
  });

  it("shows a color on the selected layer's name as it's typed, and Escape puts back the first", async () => {
    const setUp = await openLayers([{ ...OVER, width: 200, labelColor: "#0db14c" }, BENEATH]);
    pressRow(setUp.pane, 0);
    pickColor(setUp, "Over");
    typeHex("#ff0000");
    expect(nameOf(setUp).style.getPropertyValue("--label-color")).toBe("#ff0000");
    escapePicker();
    expect(nameOf(setUp).style.getPropertyValue("--label-color")).toBe("#0db14c");
  });

  it("keeps the name clear of the rotate handle, lets a locked layer's run its width, and hides it where it can't fit", async () => {
    const setUp = await openLayers([
      { ...OVER, width: 200 },
      { ...BENEATH, width: 200, locked: true },
      layer({ name: "Small", src: "art/under.png", width: 40, height: 40 }),
    ]);
    fakeTimers();
    pressRow(setUp.pane, 0);
    rest(setUp, 5, 5);
    expect(nameOf(setUp).hidden).toBe(false);
    expect(nameOf(setUp).style.maxWidth).toBe("90px");
    pressRow(setUp.pane, 1);
    rest(setUp, 100, 50);
    expect(nameOf(setUp).hidden).toBe(false);
    expect(nameOf(setUp).style.maxWidth).toBe("200px");
    pressRow(setUp.pane, 2);
    rest(setUp, 5, 5);
    expect(nameOf(setUp).hidden).toBe(true);
  });
});

describe("a drag on the stage", () => {
  const BIG = layer({ name: "Big", src: "art/top.png", x: 20, y: 10, width: 60, height: 40 });
  const SMALL = layer({ name: "Small", src: "art/under.png", width: 10, height: 10 });
  const content = newCanvasHtml({ width: 100, height: 80, layers: [BIG, SMALL] }, PATH);
  const press = (target: Element, x: number, y: number) =>
    target.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0, clientX: x, clientY: y }),
    );
  const moveTo = (x: number, y: number) =>
    window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: x, clientY: y }));
  const letGo = () => window.dispatchEvent(new PointerEvent("pointerup"));
  const placed = (item: HTMLElement) => [item.style.left, item.style.top];
  const folder = (layers: CanvasLayer[], name = "Artwork"): CanvasGroup => ({
    kind: "group",
    name,
    opacity: 1,
    isolation: "pass-through",
    layers,
  });

  it("drags a selected group by a nested image, saving its text and hidden layers in the same undo step", async () => {
    const title: CanvasTextLayer = {
      ...TEXT_DEFAULTS,
      kind: "text",
      name: "Title",
      text: "Hi",
      x: 25,
      y: 20,
      opacity: 1,
    };
    const artwork = folder([title, folder([BIG, { ...SMALL, hidden: true }], "Inside")]);
    const html = newCanvasHtml({ width: 100, height: 80, layers: [SMALL, artwork] }, PATH);
    const { open, pane, stage, deps, saved } = setup(html, BOTH);
    await open();
    pressRow(pane, 1);
    const outline = pane.element.querySelector(".canvas-selection") as HTMLElement;
    const items = () => [...stage()[1].querySelectorAll<HTMLElement>("li:not([data-type=group])")];
    const moved = [
      ["37px", "16px"],
      ["32px", "6px"],
      ["12px", "-4px"],
    ];
    press(items()[1], 30, 20);
    moveTo(32, 21);
    expect(placed(outline)).toEqual(["20px", "10px"]);
    moveTo(35, 25);
    moveTo(42, 16);
    expect(placed(outline)).toEqual(["32px", "6px"]);
    expect(items().map(placed)).toEqual(moved);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    letGo();
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
    expect(placed(stage()[0])).toEqual(["0px", "0px"]);
    expect(items().map(placed)).toEqual(moved);
    expect(
      pane.layers.element.querySelector('.canvas-layer-row[aria-selected="true"] .canvas-layer-name')?.textContent,
    ).toBe("Artwork");
    pane.keyEdit("undo");
    expect(saved()).toBe(flatTags(html));
    pane.keyEdit("redo");
    expect(placed(outline)).toEqual(["32px", "6px"]);
  });

  it("restores the whole group on cancellation", async () => {
    const { open, pane, stage, saved } = setup(
      newCanvasHtml({ width: 100, height: 80, layers: [folder([BIG, SMALL])] }, PATH),
      BOTH,
    );
    await open();
    const items = () => [...stage()[0].querySelectorAll<HTMLElement>("li")];
    press(items()[1], 5, 5);
    moveTo(16, 15);
    expect(items().map(placed)).toEqual([
      ["31px", "20px"],
      ["11px", "10px"],
    ]);
    window.dispatchEvent(new PointerEvent("pointercancel"));
    expect(items().map(placed)).toEqual([
      ["20px", "10px"],
      ["0px", "0px"],
    ]);
    expect(placed(pane.element.querySelector(".canvas-selection") as HTMLElement)).toEqual(["0px", "0px"]);
    expect(saved()).toBeUndefined();
  });

  it("blocks a group drag for a nested lock but a click still selects an unlocked child to move alone", async () => {
    const artwork = folder([BIG, folder([{ ...SMALL, locked: true, hidden: true }], "Inside")]);
    const { open, stage, group, saved } = setup(
      newCanvasHtml({ width: 100, height: 80, layers: [artwork] }, PATH),
      BOTH,
    );
    await open();
    const big = stage()[0].querySelector("li") as HTMLElement;
    press(big, 30, 20);
    moveTo(45, 32);
    expect(placed(big)).toEqual(["20px", "10px"]);
    letGo();
    expect(group.announce).toHaveBeenCalledWith("Unlock “Small” to move “Artwork”.");
    expect(saved()).toBeUndefined();
    press(big, 30, 20);
    letGo();
    big.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 30, clientY: 20 }));
    press(big, 30, 20);
    moveTo(45, 32);
    letGo();
    expect(placed(stage()[0].querySelector("li") as HTMLElement)).toEqual(["35px", "22px"]);
  });

  // The canvas crops what lies past its edge, so a press there lands on the
  // stage. The canvas here is 100 by 80.
  it("drags the selected layer by a part the canvas crops, and leaves any other's to the pan", async () => {
    const out = layer({ name: "Out", src: "art/top.png", x: 120, y: 10, width: 60, height: 40 });
    const locked = { ...out, name: "Locked", y: 60, locked: true };
    const html = newCanvasHtml({ width: 100, height: 80, layers: [out, locked, SMALL] }, PATH);
    const setUp = setup(html, BOTH);
    const { open, pane, stage, saved } = setUp;
    await open();
    const ground = stageOf(pane) as HTMLElement;
    const pans = () => !ground.classList.contains("nopan");
    const drag = (x: number, y: number) => {
      press(ground, x, y);
      const panned = pans();
      moveTo(x - 50, y + 5);
      letGo();
      return panned;
    };

    pressRow(pane, 2);
    expect(drag(130, 20)).toBe(true);
    expect(selectedRow(setUp)).toBe("Small");
    pressRow(pane, 1);
    expect(drag(130, 70)).toBe(true);
    expect(saved()).toBeUndefined();

    pressRow(pane, 0);
    expect(drag(110, 20)).toBe(true);
    expect(saved()).toBeUndefined();
    expect(drag(130, 20)).toBe(false);
    expect(placed(stage()[0])).toEqual(["70px", "15px"]);
    expect(saved()).toMatch(/data-name="Out"[^>]*data-x="70" data-y="15"/);
  });

  it("drags a selected group by a layer the canvas crops, not by the gap between two", async () => {
    const far = { ...SMALL, x: 150, y: 10 };
    const { open, pane, saved } = setup(
      newCanvasHtml({ width: 100, height: 80, layers: [folder([BIG, far])] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    const ground = stageOf(pane) as HTMLElement;
    const drag = (x: number, y: number) => {
      press(ground, x, y);
      moveTo(x - 10, y);
      letGo();
    };
    drag(120, 15);
    expect(ground.classList.contains("nopan")).toBe(false);
    expect(saved()).toBeUndefined();
    drag(155, 15);
    expect(saved()).toMatch(/data-name="Big"[^>]*data-x="10"/);
    expect(saved()).toMatch(/data-name="Small"[^>]*data-x="140"/);
  });

  it("moves only the selected subgroup, keeping its aligned image and adjustment in place through an infinite refit", async () => {
    const inner = folder([WARM, { ...BIG, replacementFit: "crop" }, SMALL], "Inside");
    const layers = [folder([inner, { ...SMALL, name: "Outside", x: 90, y: 70 }])];
    const html = newCanvasHtml({ width: 100, height: 80, infinite: true, layers }, PATH);
    const { open, pane, stage, saved } = setup(html, BOTH);
    await open();
    pressRow(pane, 1);
    const item = (name: string) => stage()[0].querySelector(`li[data-name="${name}"]`) as HTMLElement;
    expect(placed(item("Big"))).toEqual(["40px", "30px"]);
    press(item("Big"), 50, 40);
    moveTo(35, 32);
    expect(placed(item("Big"))).toEqual(["25px", "22px"]);
    expect(placed(item("Small"))).toEqual(["-15px", "-8px"]);
    expect(placed(item("Outside"))).toEqual(["90px", "70px"]);
    expect(item("Warm").style.width).toBe("115px");
    expect(item("Warm").style.height).toBe("88px");
    letGo();
    expect(saved()).toContain('data-width="115" data-height="88" data-extent="infinite"');
    expect(placed(item("Big"))).toEqual(["40px", "30px"]);
    expect(placed(item("Small"))).toEqual(["0px", "0px"]);
    expect(placed(item("Outside"))).toEqual(["105px", "78px"]);
  });

  it("keeps the layer under the pointer while the stage would redraw, and redraws once it's let go", async () => {
    const { open, pane, deps, stage, saved, replaceImages } = setup(content, BOTH);
    await open();
    const big = stage()[0];
    press(big, 30, 20);
    moveTo(40, 30);
    expect(placed(big)).toEqual(["30px", "20px"]);

    const asked = deps.fetchImages.mock.calls.length;
    replaceImages({ ...BOTH, "art/top.png": { path: "art/top.png", version: "t2" } });
    pane.spaceChanged?.();
    await vi.waitFor(() => expect(deps.fetchImages.mock.calls.length).toBeGreaterThan(asked));
    await new Promise((resolve) => setTimeout(resolve));
    expect(stage()[0]).toBe(big);
    moveTo(50, 40);
    expect(placed(big)).toEqual(["40px", "30px"]);

    letGo();
    expect(saved()).toMatch(/data-name="Big"[^>]*data-x="40" data-y="30"/);
    expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/top.png", "t2"));
  });

  it("drops nothing on another canvas opened before it's let go", async () => {
    const { open, pane, deps, stage } = setup(content, BOTH);
    await open();
    press(stage()[0], 30, 20);
    moveTo(40, 30);
    await openOther(pane, content);
    const saves = deps.scheduleSave.mock.calls.length;
    letGo();
    expect(deps.scheduleSave.mock.calls.length).toBe(saves);
    expect(placed(stage()[0])).toEqual(["20px", "10px"]);
  });

  it("stretches the adjustments over a layer dragged past an infinite canvas's edge till the canvas grows to it", async () => {
    const { open, stage, saved } = setup(
      newCanvasHtml({ width: 100, height: 80, infinite: true, layers: [WARM, BIG, SMALL] }, PATH),
      BOTH,
    );
    await open();
    const covers = () => {
      const { left, top, width, height } = stage()[0].style;
      return { left, top, width, height };
    };
    expect(covers()).toEqual({ left: "", top: "", width: "100px", height: "80px" });

    press(stage()[1], 30, 20);
    moveTo(0, 20);
    expect(covers()).toEqual({ left: "-10px", top: "0px", width: "110px", height: "80px" });
    moveTo(30, 20);
    expect(covers()).toEqual({ left: "0px", top: "0px", width: "100px", height: "80px" });

    moveTo(0, 20);
    letGo();
    expect(saved()).toContain('data-width="60" data-height="50" data-extent="infinite"');
    expect(covers()).toEqual({ left: "", top: "", width: "60px", height: "50px" });
  });
});

describe("the heading of a canvas's settings", () => {
  const things: CanvasGroup = {
    kind: "group",
    name: "Things",
    opacity: 1,
    isolation: "pass-through",
    layers: [UNDER],
  };
  const look = { kind: "adjustment", name: "Look", filter: "sepia", amount: 1, opacity: 1 } as const;
  const open = async () => {
    const setUp = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [{ ...TOP, shadow: SHADOW }, look, things] }, PATH),
      BOTH,
    );
    await setUp.open();
    const { pane } = setUp;
    const at = (part: string) => pane.controls?.querySelector(`.canvas-settings-${part}`)?.textContent;
    const show = pane.controls?.querySelector<HTMLButtonElement>('[aria-label="Show in Layers"]') as HTMLButtonElement;
    return { ...setUp, heading: () => [at("name"), at("type")], show };
  };

  it("names the layer first, then its type, an effect of it picked too, and the canvas with none picked", async () => {
    const { pane, heading } = await open();
    expect(heading()).toEqual(["Top", "Image"]);
    pane.layers.element
      .querySelector(".canvas-layer-part")
      ?.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
    expect(heading()).toEqual(["Top", "Image"]);
    pressRow(pane, 1);
    expect(heading()).toEqual(["Look", "Adjustment"]);
    pressRow(pane, 2);
    expect(heading()).toEqual(["Things", "Group"]);
    pane.showCanvasSettings();
    expect(heading()).toEqual(["poster", "Canvas"]);
  });

  it("offers the layer's row while the list is out of sight, and brings it up with the keys", async () => {
    const { pane, show } = await open();
    const revealed = vi.fn();
    pane.layers.onReveal(revealed);
    expect(show.hidden).toBe(false);
    show.click();
    expect(revealed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(pane.layers.element.querySelector(".canvas-layer-list"));
    pane.layers.setInSight(true);
    expect(show.hidden).toBe(true);
    pane.layers.setInSight(false);
    expect(show.hidden).toBe(false);
    pane.showCanvasSettings();
    expect(show.hidden).toBe(true);
  });

  it("comes up from the opacity mark in a layer's row", async () => {
    const { pane, group } = await open();
    expect(group.showControls).not.toHaveBeenCalled();
    pane.layers.element.querySelector<HTMLElement>(".canvas-layer-opacity")?.click();
    expect(group.showControls).toHaveBeenCalledTimes(1);
  });
});

const layerControl = <T extends HTMLElement>(pane: Pane, label: string) => {
  const named = `[aria-label="${label}"]`;
  const found = pane.controls?.querySelector<T>(named) ?? pane.layers.element.querySelector<T>(named);
  if (!found) throw new Error(`no ${label}`);
  return found;
};

describe("layer effects", () => {
  interface Row {
    label: string;
    run(): void;
    disabled?(): boolean;
    submenu?: Row[];
  }
  // What a right-click on the layer row at `index` offers.
  const rowMenu = (pane: Pane, deps: { contextMenu: { open: Mock } }, index = 0): Row[] => {
    pane.layers.element
      .querySelectorAll(".canvas-layer-row")
      [index]?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
  };
  const added = (pane: Pane, deps: { contextMenu: { open: Mock } }): Row[] =>
    rowMenu(pane, deps).find((item) => item.label === "Add Effect")?.submenu ?? [];
  const add = (pane: Pane, deps: { contextMenu: { open: Mock } }, label: string) =>
    added(pane, deps)
      .find((item) => item.label === label)
      ?.run();
  const effectRows = (pane: Pane) => [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-part")];
  const listed = (pane: Pane) =>
    effectRows(pane).map((row) => row.querySelector(".canvas-layer-part-name")?.textContent);
  const pressEffect = (pane: Pane, name: string) =>
    effectRows(pane)
      .find((row) => row.textContent === name)
      ?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
  const selectedEffect = (pane: Pane) =>
    effectRows(pane).find((row) => row.getAttribute("aria-selected") === "true")?.textContent;
  const fx = (pane: Pane) => pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-row .canvas-layer-fx");
  const STROKE = { width: 3, color: "#000000", position: "outside" as const };

  it("adds an effect from the layer's menu, one of each, listed under its layer and opened selected", async () => {
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [{ ...TOP, width: 4, height: 4 }, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    expect(listed(pane)).toEqual([]);
    expect(fx(pane)).toBeNull();
    add(pane, deps, "Stroke");
    expect(saved()).toContain('data-stroke="3 #000000 outside"');
    expect(stage()[0].getAttribute("style")).toContain("filter: url('#stroke-outside-3-000000')");
    expect(pane.element.querySelector("filter#stroke-outside-3-000000")).not.toBeNull();
    expect(listed(pane)).toEqual(["Stroke"]);
    expect(selectedEffect(pane)).toBe("Stroke");
    expect(pane.layers.element.querySelector(".canvas-layer-row")?.getAttribute("aria-selected")).toBe("false");
    expect(sectionNames(pane)).toEqual(["Stroke"]);
    expect(layerControl<HTMLInputElement>(pane, "Stroke width").value).toBe("3 px");
    expect(added(pane, deps).map((item) => [item.label, item.disabled?.()])).toEqual([
      ["3D", false],
      ["Blur", false],
      ["Stroke", true],
      ["Inner glow", false],
      ["Outer glow", false],
      ["Shadow", false],
    ]);
    add(pane, deps, "Shadow");
    expect(saved()).toContain('data-shadow="90 4 6 #000000 0.5"');
    expect(listed(pane)).toEqual(["Stroke", "Shadow"]);
    expect(selectedEffect(pane)).toBe("Shadow");
    expect(fx(pane)?.textContent).toBe("fx");
    expect(fx(pane)?.dataset.tooltip).toBe("Stroke and Shadow");
    add(pane, deps, "Outer glow");
    expect(saved()).toContain('data-outer-glow="10 0 #ffe680 0.75"');
    expect(pane.element.querySelector("filter#outer-glow-10-0-ffe680-0_75")).not.toBeNull();
    add(pane, deps, "Inner glow");
    expect(saved()).toContain('data-inner-glow="6 0 #ffe680 0.75"');
    expect(listed(pane)).toEqual(["Stroke", "Inner glow", "Outer glow", "Shadow"]);
    expect(fx(pane)?.dataset.tooltip).toBe("Stroke, Inner glow, Outer glow and Shadow");
    expect(sectionNames(pane)).toEqual(listed(pane));
    pressEffect(pane, "Outer glow");
    expect(selectedEffect(pane)).toBe("Outer glow");
    enter(layerControl<HTMLInputElement>(pane, "Outer glow spread"), "50");
    enter(layerControl<HTMLInputElement>(pane, "Outer glow size"), "20");
    expect(saved()).toContain('data-outer-glow="20 50 #ffe680 0.75"');
    pressRow(pane, 0);
    expect(heading(pane)).toBe("Image");
    expect(selectedEffect(pane)).toBeUndefined();
  });

  it("starts a blur keeping its edges on an image covering the canvas, soft on any other layer", async () => {
    const small = { ...TOP, width: 2, height: 2 };
    const photo = { ...UNDER, x: -1, y: 0, width: 6, height: 4 };
    const pair: CanvasLayer = { kind: "group", name: "Pair", opacity: 1, isolation: "isolate", layers: [photo] };
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [small, photo, pair] }, PATH),
      BOTH,
    );
    await open();
    const blurAt = (index: number) =>
      rowMenu(pane, deps, index)
        .find((item) => item.label === "Add Effect")
        ?.submenu?.find((item) => item.label === "Blur")
        ?.run();
    const blurs = () => [...(saved() ?? "").matchAll(/data-blur="([^"]*)"/g)].map(([, value]) => value);
    blurAt(0);
    expect(blurs()).toEqual(["8 soft"]);
    expect(stage()[0].getAttribute("style")).toContain("filter: blur(8px)");
    expect(selectedEffect(pane)).toBe("Blur");
    blurAt(1);
    blurAt(2);
    expect(blurs()).toEqual(["8 soft", "8 keep", "8 keep"]);
    expect(pane.element.querySelector("filter#blur-keep-8")).not.toBeNull();
    enter(layerControl<HTMLInputElement>(pane, "Blur radius"), "20");
    const edges = [...layerControl(pane, "Blur edges").querySelectorAll("button")];
    expect(edges.map((each) => [each.textContent, each.getAttribute("aria-pressed")])).toEqual([
      ["Soft", "false"],
      ["Keep", "true"],
    ]);
    edges[0].click();
    expect(blurs()).toEqual(["8 soft", "8 keep", "20 soft"]);
    expect(edges[0].getAttribute("aria-pressed")).toBe("true");
  });

  it("opens a blur's section with a Blend and Opacity line of its own, apart from the layer's", async () => {
    const top = { ...TOP, blur: { radius: 8, edges: "keep" as const }, shadow: SHADOW };
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [top, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    const strip = sectionOf(pane, "Blur").element.querySelector(".canvas-layer-strip");
    const own = () => [
      pane.controls?.querySelector(".canvas-layer-strip button.picker")?.getAttribute("aria-label"),
      layerControl<HTMLInputElement>(pane, "Opacity").value,
    ];
    const blend = () => strip?.querySelector("button.picker")?.getAttribute("aria-label");
    const opacity = () => layerControl<HTMLInputElement>(pane, "Blur opacity");
    const blur = () => saved()?.match(/data-blur="([^"]*)"/)?.[1];
    expect(own()).toEqual(["Blend mode: Normal", "80%"]);
    expect(strip?.nextElementSibling?.contains(layerControl(pane, "Blur radius"))).toBe(true);
    expect([blend(), opacity().value]).toEqual(["Blur blend mode: Normal", "100%"]);
    enter(opacity(), "60");
    expect(blur()).toBe("8 keep 0.6 normal");
    expect(saved()).toContain('data-opacity="0.8"');
    const modes = menu(deps, picker(pane, "Blur blend mode"));
    expect(modes.map((each) => each.label)).toContain("Linear dodge (Add)");
    const screen = modes.find((each) => each.label === "Screen");
    screen?.preview?.show();
    expect(stage()[0].getAttribute("style")).toContain("url('#blur-keep-8-0_6-screen')");
    expect(pane.element.querySelector("filter#blur-keep-8-0_6-screen")).not.toBeNull();
    expect(blur()).toBe("8 keep 0.6 normal");
    screen?.preview?.end();
    expect(stage()[0].getAttribute("style")).toContain("url('#blur-keep-8-0_6-normal')");
    screen?.run();
    expect(blur()).toBe("8 keep 0.6 screen");
    expect(saved()).not.toContain("data-blend");
    enter(layerControl<HTMLInputElement>(pane, "Blur radius"), "20");
    expect(blur()).toBe("20 keep 0.6 screen");
    enter(opacity(), "100");
    expect(own()).toEqual(["Blend mode: Normal", "80%"]);
    menu(deps, picker(pane, "Blur blend mode"))
      .find((each) => each.label === "Normal")
      ?.run();
    expect(blur()).toBe("20 keep");
    expect(sectionOf(pane, "Shadow").element.querySelector(".canvas-layer-strip")).toBeNull();
  });

  it("marks a blur's row while its mode or opacity is off its default, a click opening the line that sets them", async () => {
    const mixed = { radius: 8, edges: "keep" as const, opacity: 0.6, blend: "screen" as const };
    const faded = { radius: 8, edges: "soft" as const, opacity: 0.5 };
    const layers = [
      { ...TOP, opacity: 1, blur: mixed, shadow: SHADOW },
      { ...UNDER, blur: faded },
      { ...UNDER, name: "Plain", blur: { radius: 8, edges: "soft" as const } },
    ];
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers }, PATH), BOTH);
    await open();
    const marks = () => effectRows(pane).map((row) => row.querySelector<HTMLButtonElement>(".canvas-layer-opacity"));
    expect(effectRows(pane).map((row) => row.textContent)).toEqual(["Blur", "Shadow", "Blur", "Blur"]);
    expect(marks().map((mark) => mark?.getAttribute("aria-label"))).toEqual([
      "Blend mode: Screen\nOpacity: 60%",
      undefined,
      "Opacity: 50%",
      undefined,
    ]);
    const glyph = (index: number) =>
      marks()
        [index]?.querySelector<HTMLElement>(".canvas-layer-opacity-glyph")
        ?.style.getPropertyValue("--canvas-layer-glyph");
    expect([glyph(0), glyph(2)]).toEqual(["var(--icon-blend-mode)", ""]);
    expect(marks()[0]?.nextElementSibling?.classList.contains("canvas-layer-eye")).toBe(true);
    pressRow(pane, 1);
    marks()[0]?.click();
    expect(selectedEffect(pane)).toBe("Blur");
    const strip = sectionOf(pane, "Blur").element.querySelector(".canvas-layer-strip");
    expect(strip?.classList.contains("flash")).toBe(true);
    expect(layerControl<HTMLInputElement>(pane, "Blur opacity").value).toBe("60%");
    enter(layerControl<HTMLInputElement>(pane, "Blur opacity"), "100");
    expect(marks()[0]?.getAttribute("aria-label")).toBe("Blend mode: Screen");
  });

  it("hides an effect from its eye and removes it from its heading's menu or with Delete", async () => {
    const both = { ...TOP, stroke: STROKE, shadow: SHADOW };
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [both, UNDER] }, PATH),
      BOTH,
    );
    await open();
    expect(listed(pane)).toEqual(["Stroke", "Shadow"]);
    layerControl<HTMLButtonElement>(pane, "Hide the shadow").click();
    expect(saved()).toContain('data-shadow="90 4 6 #000000 0.5 hidden"');
    expect(stage()[0].getAttribute("style")).not.toContain("drop-shadow");
    expect(effectRows(pane)[1].classList.contains("concealed")).toBe(true);
    expect(listed(pane)).toEqual(["Stroke", "Shadow"]);
    layerControl<HTMLButtonElement>(pane, "Hide the stroke").click();
    expect(fx(pane)?.classList.contains("off")).toBe(true);
    layerControl<HTMLButtonElement>(pane, "Show the shadow").click();
    expect(saved()).toContain('data-shadow="90 4 6 #000000 0.5"');
    expect(fx(pane)?.classList.contains("off")).toBe(false);
    pressEffect(pane, "Shadow");
    sectionDelete(pane, deps, "Shadow").run();
    expect(saved()).not.toContain("data-shadow");
    expect(listed(pane)).toEqual(["Stroke"]);
    expect(heading(pane)).toBe("Image");
    pressEffect(pane, "Stroke");
    pane.layers.element.querySelector<HTMLElement>(".canvas-layer-list")?.focus();
    pane.keyEdit("delete");
    expect(saved()).not.toContain("data-stroke");
    expect(saved()).toContain("Top");
    expect(listed(pane)).toEqual([]);
  });

  it("keeps the layer's settings over the section of the effect picked, which opens and flashes", async () => {
    const stroked = { ...TOP, stroke: STROKE };
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [stroked, UNDER] }, PATH), BOTH);
    await open();
    const strip = pane.controls?.querySelector<HTMLElement>(".canvas-layer-strip");
    pressRow(pane, 0);
    const { element, head, toggle } = sectionOf(pane, "Stroke");
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(element.querySelector<HTMLElement>(".canvas-layer-settings-body")?.hidden).toBe(true);
    pressEffect(pane, "Stroke");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(element.querySelector<HTMLElement>(".canvas-layer-settings-body")?.hidden).toBe(false);
    expect(head.classList.contains("flash")).toBe(true);
    expect(strip?.hidden).toBe(false);
    expect(numberField(pane, "X")).not.toBeNull();
  });

  const headEye = (pane: Pane) => {
    const eye = pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-head > .canvas-layer-eye");
    if (!eye) throw new Error("no eye in the heading");
    return eye;
  };
  const headShut = (pane: Pane) => headEye(pane).parentElement?.classList.contains("concealed");

  it("hides the selected layer from the settings' heading, and an effect alone from its section's", async () => {
    const both = { ...TOP, stroke: STROKE, shadow: SHADOW };
    const { open, pane, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [both, UNDER] }, PATH), BOTH);
    await open();
    pressRow(pane, 0);
    const eye = headEye(pane);
    expect(eye.parentElement?.lastElementChild).toBe(eye);
    expect([eye.hidden, eye.getAttribute("aria-label"), headShut(pane)]).toEqual([false, "Hide Top", false]);
    pressEffect(pane, "Shadow");
    expect(eye.getAttribute("aria-label")).toBe("Hide Top");
    const shadow = sectionOf(pane, "Shadow");
    expect(shadow.eye.getAttribute("aria-label")).toBe("Hide the shadow");
    shadow.eye.click();
    expect(saved()).toMatch(/data-shadow="[^"]* hidden"/);
    expect(saved()).not.toMatch(/data-stroke="[^"]* hidden"/);
    expect(saved()).not.toContain("data-visibility");
    expect([shadow.eye.getAttribute("aria-label"), shadow.head.classList.contains("concealed")]).toEqual([
      "Show the shadow",
      true,
    ]);
    expect(headShut(pane)).toBe(false);

    pressRow(pane, 0);
    eye.focus();
    eye.click();
    expect(saved()).toMatch(/data-name="Top"[^>]*data-visibility="hidden"/);
    expect([eye.getAttribute("aria-label"), headShut(pane)]).toEqual(["Show Top", true]);
    expect(document.activeElement).toBe(eye);
    const stroke = sectionOf(pane, "Stroke");
    expect(stroke.head.classList.contains("concealed")).toBe(true);
    expect(stroke.eye.dataset.tooltip).toBe("Hide the stroke when the layer is visible");
  });

  it("has no eye over the canvas's own settings, and on a locked layer works for the layer alone", async () => {
    const locked = { ...TOP, stroke: STROKE, locked: true };
    const { open, pane, deps, saved } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [locked, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pane.showCanvasSettings();
    expect(headEye(pane).hidden).toBe(true);
    pressEffect(pane, "Stroke");
    const { element, toggle, eye } = sectionOf(pane, "Stroke");
    expect([toggle.disabled, eye.disabled]).toEqual([false, true]);
    expect(sectionDelete(pane, deps, "Stroke").disabled?.()).toBe(true);
    const fields = [...element.querySelectorAll<HTMLInputElement>(".canvas-layer-settings-body input")];
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.every((field) => field.disabled)).toBe(true);
    expect([headEye(pane).hidden, headEye(pane).disabled]).toEqual([false, false]);
    headEye(pane).click();
    expect(saved()).toMatch(/data-name="Top"[^>]*data-visibility="hidden"/);
  });

  it("folds a layer's effects from its fx, and steps through them with the arrow keys", async () => {
    const both = { ...TOP, stroke: STROKE, shadow: SHADOW };
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [both, UNDER] }, PATH), BOTH);
    await open();
    const list = pane.layers.element.querySelector<HTMLElement>(".canvas-layer-list");
    const press = (key: string) => list?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    pressRow(pane, 0);
    press("ArrowDown");
    expect(selectedEffect(pane)).toBe("Stroke");
    press("ArrowDown");
    expect(selectedEffect(pane)).toBe("Shadow");
    press("ArrowLeft");
    expect(selectedEffect(pane)).toBeUndefined();
    expect(heading(pane)).toBe("Image");
    pressEffect(pane, "Shadow");
    expect(fx(pane)?.getAttribute("aria-label")).toBe("Hide the effects of Top");
    fx(pane)?.click();
    expect(listed(pane)).toEqual([]);
    expect(heading(pane)).toBe("Image");
    expect(pane.layers.element.querySelector(".canvas-layer-row")?.getAttribute("aria-selected")).toBe("true");
    press("ArrowDown");
    expect(pane.layers.element.querySelectorAll(".canvas-layer-row")[1]?.getAttribute("aria-selected")).toBe("true");
    fx(pane)?.click();
    expect(listed(pane)).toEqual(["Stroke", "Shadow"]);
  });

  it("draws an effect's color as it is dragged in the picker, keeping it only once it settles", async () => {
    const stroked = { ...TOP, stroke: STROKE };
    const { open, pane, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [stroked, UNDER] }, PATH),
      BOTH,
    );
    await open();
    const before = saved();
    pressEffect(pane, "Stroke");
    layerControl<HTMLButtonElement>(pane, "Stroke color: #000000").click();
    typeHex("#ff0000");
    expect(stage()[0].getAttribute("style")).toContain("url('#stroke-outside-3-ff0000')");
    expect(saved()).toBe(before);
    escapePicker();
    expect(stage()[0].getAttribute("style")).toContain("url('#stroke-outside-3-000000')");
    expect(saved()).toBe(before);
    layerControl<HTMLButtonElement>(pane, "Stroke color: #000000").click();
    typeHex("#00ff00", true);
    expect(saved()).toContain('data-stroke="3 #00ff00 outside"');
  });

  it("saves a stroke's width and position, and a shadow's opacity, blur, angle and distance", async () => {
    const both = { ...TOP, stroke: STROKE, shadow: SHADOW };
    const { open, pane, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [both, UNDER] }, PATH),
      BOTH,
    );
    await open();
    const reset = (label: string) =>
      layerControl(pane, label)
        .closest(".number-box")
        ?.querySelector(".field-mark")
        ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    pressEffect(pane, "Stroke");
    enter(layerControl<HTMLInputElement>(pane, "Stroke width"), "6");
    expect(saved()).toContain('data-stroke="6 #000000 outside"');
    layerControl<HTMLButtonElement>(pane, "Inside").click();
    expect(saved()).toContain('data-stroke="6 #000000 inside"');
    expect(layerControl<HTMLButtonElement>(pane, "Inside").getAttribute("aria-pressed")).toBe("true");
    enter(layerControl<HTMLInputElement>(pane, "Stroke width"), "900");
    expect(saved()).toContain('data-stroke="250 #000000 inside"');
    expect(layerControl<HTMLButtonElement>(pane, "Stroke color: #000000")).toBeTruthy();
    const width = layerControl<HTMLInputElement>(pane, "Stroke width");
    expect(width.value).toBe("250 px");
    const track = width.parentElement?.querySelector<HTMLInputElement>("input[type=range]");
    expect([track?.min, track?.max, track?.value]).toEqual(["1", "100", "100"]);
    expect(width.parentElement?.style.getPropertyValue("--amount")).toBe("1");
    reset("Stroke width");
    expect(saved()).toContain('data-stroke="3 #000000 inside"');
    pressEffect(pane, "Shadow");
    enter(layerControl<HTMLInputElement>(pane, "Shadow opacity"), "80");
    expect(saved()).toContain('data-shadow="90 4 6 #000000 0.8"');
    enter(layerControl<HTMLInputElement>(pane, "Shadow blur"), "10");
    enter(layerControl<HTMLInputElement>(pane, "Shadow angle"), "45");
    enter(layerControl<HTMLInputElement>(pane, "Shadow distance"), "10");
    expect(saved()).toContain('data-shadow="45 10 10 #000000 0.8"');
    expect(stage()[0].getAttribute("style")).toContain("drop-shadow(-7px 7px 10px rgb(0 0 0 / 0.8))");
    expect(layerControl<HTMLInputElement>(pane, "Shadow angle").value).toBe("45°");
    expect(layerControl<HTMLInputElement>(pane, "Shadow blur").value).toBe("10 px");
    reset("Shadow blur");
    expect(saved()).toContain('data-shadow="45 10 6 #000000 0.8"');
  });

  it("offers none to an adjustment, and lists a group's under it, saying a group with effects is isolated", async () => {
    const things: CanvasGroup = {
      kind: "group",
      name: "Things",
      opacity: 1,
      isolation: "pass-through",
      shadow: SHADOW,
      layers: [TOP],
    };
    const { open, pane, deps, rows } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [WARM, things, UNDER] }, PATH),
      BOTH,
    );
    await open();
    const offered = (index: number) => rowMenu(pane, deps, index).map((item) => item.label);
    expect(offered(0)).not.toContain("Add Effect");
    expect(offered(0)).not.toContain("Add Adjustment");
    expect(offered(1)).toContain("Add Effect");
    expect(listed(pane)).toEqual(["Shadow"]);
    expect(effectRows(pane)[0].getAttribute("aria-level")).toBe("2");
    expect(rows()[1]).toEqual(["Things", "Isolated"]);
    pressEffect(pane, "Shadow");
    expect(pane.controls?.querySelector<HTMLElement>(".canvas-layer-settings")?.hidden).toBe(false);
    expect([heading(pane), sectionNames(pane)]).toEqual(["Group", ["Shadow"]]);
  });
});

describe("a layer's own adjustments", () => {
  interface Row {
    label: string;
    glyph?: string;
    group?: string;
    run?(): void;
    disabled?(): boolean;
    submenu?: Row[];
  }
  // The first layer's menu's Add Adjustment rows.
  const adjustMenu = (pane: Pane, deps: { contextMenu: { open: Mock } }): Row[] => {
    pane.layers.element
      .querySelector(".canvas-layer-row")
      ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const items: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    return items.find((item) => item.label === "Add Adjustment")?.submenu ?? [];
  };
  const add = (pane: Pane, deps: { contextMenu: { open: Mock } }, label: string) =>
    adjustMenu(pane, deps)
      .find((item) => item.label === label)
      ?.run?.();
  // Each row under a layer as the list shows it, a label's text marked.
  const listed = (pane: Pane) =>
    [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-parts-label, .canvas-layer-part")].map(
      (row) =>
        row.classList.contains("canvas-layer-parts-label")
          ? `[${row.lastElementChild?.textContent}]`
          : [
              row.querySelector(".canvas-layer-part-name")?.textContent,
              row.querySelector(".canvas-layer-detail")?.textContent,
            ]
              .filter(Boolean)
              .join(" "),
    );
  const parts = (pane: Pane) => [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-part")];
  const pressPart = (pane: Pane, name: string) =>
    parts(pane)
      .find((row) => row.querySelector(".canvas-layer-part-name")?.textContent === name)
      ?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
  const chosen = (pane: Pane) =>
    parts(pane)
      .find((row) => row.getAttribute("aria-selected") === "true")
      ?.querySelector(".canvas-layer-part-name")?.textContent;
  const mark = (pane: Pane) =>
    pane.layers.element.querySelector<HTMLButtonElement>(".canvas-layer-row .canvas-layer-fx");

  it("adds one of each look from the layer's menu, last in the layer's list, opened selected", async () => {
    const { open, pane, deps, saved, stage, rows } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    const items = adjustMenu(pane, deps);
    expect(items.map((item) => [item.label, item.group, item.disabled?.()])).toEqual([
      ["Brightness/Contrast", "filters", false],
      ["Hue/Saturation", "filters", false],
      ["Grayscale", "filters", false],
      ["Sepia", "filters", false],
      ["Invert", "filters", false],
      ["Levels", "looks", false],
      ["Curves", "looks", false],
      ["Channel mixer", "looks", false],
      ["Color grading", "looks", false],
      ["LUT", "looks", false],
      ["Vignette", "looks", false],
      ["Film", "looks", false],
      ["Solid color", "fill", false],
    ]);
    expect(items[0].glyph).toBe("var(--icon-brightness)");
    add(pane, deps, "Sepia");
    expect(saved()).toContain(
      'data-adjust="sepia(100%)" style="left: 1px; top: 1px; filter: sepia(100%); opacity: 0.8;',
    );
    expect(stage()[0].getAttribute("style")).toContain("filter: sepia(100%)");
    expect(listed(pane)).toEqual(["[Adjustments]", "Sepia"]);
    expect(chosen(pane)).toBe("Sepia");
    expect(sectionNames(pane)).toEqual(["Sepia"]);
    enterNumber(pane, "Sepia", "40");
    expect(saved()).toContain('data-adjust="sepia(40%)"');
    add(pane, deps, "Brightness/Contrast");
    expect(saved()).toContain('data-adjust="sepia(40%); brightness(100%) contrast(100%)"');
    expect(listed(pane)).toEqual(["[Adjustments]", "Sepia", "Brightness/Contrast"]);
    expect([chosen(pane), sectionNames(pane)]).toEqual(["Brightness/Contrast", ["Sepia", "Brightness/Contrast"]]);
    expect(
      adjustMenu(pane, deps)
        .filter((item) => item.disabled?.())
        .map((item) => item.label),
    ).toEqual(["Brightness/Contrast", "Sepia"]);
    expect(rows()).toEqual([
      ["Top", ""],
      ["Under", ""],
    ]);
  });

  it("shows Film dimensions for the selected format and lets the layer handle blending", async () => {
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    add(pane, deps, "Film");
    expect(chosen(pane)).toBe("Film");
    expect(
      adjustMenu(pane, deps)
        .find((item) => item.label === "Film")
        ?.disabled?.(),
    ).toBe(true);
    const film = () => saved()?.match(/data-adjust="([^"]*)"/)?.[1];
    const size = () => layerControl<HTMLInputElement>(pane, "Grain size");
    const gauge = (mm: number) =>
      [...layerControl(pane, "Film format").querySelectorAll("button")]
        .find((b) => b.textContent === `${mm} mm`)
        ?.click();
    expect(size().value).toBe("1.1×");
    gauge(16);
    expect(size().value).toBe("2.2×");
    expect(film()).toContain("unbacked 16 ");
    enter(size(), "2.3");
    gauge(35);
    expect(size().value).toBe("1.2×");
    gauge(16);
    expect(size().value).toBe("2.3×");
    expect(parts(pane)[0].querySelector(".canvas-layer-opacity")).toBeNull();
    expect(saved()).toContain('data-opacity="0.8"');
    expect(saved()).not.toContain("data-film");
    layerControl<HTMLButtonElement>(pane, "Hide the film").click();
    expect(film()).toContain(")) hidden");
    expect(stage()[0].getAttribute("style")).not.toContain("film-");
    layerControl<HTMLButtonElement>(pane, "Show the film").click();
    expect(film()).toContain("grain(42 1.173469");
    sectionDelete(pane, deps, "Film").run();
    expect(film()).toBeUndefined();
  });

  it("moves Film before and after a color adjustment, keeping its selection and settings", async () => {
    const { open, pane, deps, saved, stage } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP] }, PATH), BOTH);
    await open();
    pressRow(pane, 0);
    add(pane, deps, "Invert");
    add(pane, deps, "Film");
    enter(layerControl<HTMLInputElement>(pane, "Grain size"), "2.1");
    const original = saved();
    expect(original).toContain('data-adjust="invert(100%); film(');
    const moves = () => {
      parts(pane)
        .find((part) => part.textContent === "Film")
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      return deps.contextMenu.open.mock.calls.at(-1)?.[0].items as Row[];
    };
    expect(
      moves()
        .find((item) => item.label === "Move down")
        ?.disabled?.(),
    ).toBe(true);
    moves()
      .find((item) => item.label === "Move up")
      ?.run?.();
    expect(saved()).toContain('data-adjust="film(');
    expect(stage()[0].style.filter).toMatch(/film-.*invert/);
    expect(chosen(pane)).toBe("Film");
    expect(layerControl<HTMLInputElement>(pane, "Grain size").value).toBe("2.1×");
    expect(
      moves()
        .find((item) => item.label === "Move up")
        ?.disabled?.(),
    ).toBe(true);
    moves()
      .find((item) => item.label === "Move down")
      ?.run?.();
    expect(saved()).toBe(original);
  });

  it("lists the adjustments over the effects, each under its label, the selected list's guide darker", async () => {
    const top = { ...TOP, adjustments: [{ filter: "invert" as const, amount: 100 }], shadow: SHADOW };
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [top, UNDER] }, PATH), BOTH);
    await open();
    expect(listed(pane)).toEqual(["[Adjustments]", "Invert", "[Effects]", "Shadow"]);
    expect(pane.layers.element.querySelector(".canvas-layer-parts-label")?.getAttribute("aria-hidden")).toBe("true");
    expect(mark(pane)?.getAttribute("aria-label")).toBe("Hide the adjustments and effects of Top");
    expect(mark(pane)?.dataset.tooltip).toBe("Invert\nShadow");
    expect(mark(pane)?.querySelector(".canvas-layer-fx-adjust")).not.toBeNull();
    pressPart(pane, "Invert");
    expect(parts(pane).map((row) => row.classList.contains("guide-active"))).toEqual([true, false]);
    const list = pane.layers.element.querySelector<HTMLElement>(".canvas-layer-list");
    const press = (key: string) => list?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    press("ArrowDown");
    expect(chosen(pane)).toBe("Shadow");
    expect(parts(pane).map((row) => row.classList.contains("guide-active"))).toEqual([false, true]);
    press("ArrowUp");
    expect(chosen(pane)).toBe("Invert");
    press("ArrowLeft");
    expect(chosen(pane)).toBeUndefined();
    expect(heading(pane)).toBe("Image");
    mark(pane)?.click();
    expect(listed(pane)).toEqual([]);
  });

  it("crosses every adjustment and effect eye with its layer while preserving individual visibility", async () => {
    const top: CanvasImageLayer = {
      ...TOP,
      adjustments: [
        { filter: "invert", amount: 100 },
        { filter: "grayscale", amount: 50, hidden: true },
      ],
      stroke: { width: 3, color: "#000000", position: "outside", hidden: true },
      shadow: SHADOW,
    };
    const { open, pane, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [top, UNDER] }, PATH), BOTH);
    await open();
    const crossed = () =>
      parts(pane)
        .filter((row) => row.classList.contains("concealed"))
        .map((row) => row.querySelector(".canvas-layer-part-name")?.textContent);
    expect(crossed()).toEqual(["Grayscale", "Stroke"]);
    layerControl(pane, "Hide Top").click();
    expect(crossed()).toEqual(["Invert", "Grayscale", "Stroke", "Shadow"]);
    expect(saved()).toContain('data-adjust="invert(100%); grayscale(50%) hidden"');
    expect(saved()).toContain('data-shadow="90 4 6 #000000 0.5"');
    layerControl(pane, "Show Top").click();
    expect(crossed()).toEqual(["Grayscale", "Stroke"]);

    layerControl(pane, "Hide Top").click();
    const stroke = layerControl(pane, "Show the stroke");
    expect(stroke.dataset.tooltip).toBe("Show the stroke when the layer is visible");
    stroke.click();
    expect(crossed()).toEqual(["Invert", "Grayscale", "Stroke", "Shadow"]);
    layerControl(pane, "Show Top").click();
    expect(crossed()).toEqual(["Grayscale"]);
  });

  it("hides one from its eye and removes it from its heading's menu or with Delete", async () => {
    const top = {
      ...TOP,
      adjustments: [
        { filter: "invert" as const, amount: 100 },
        { filter: "grayscale" as const, amount: 50 },
      ],
    };
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [top, UNDER] }, PATH),
      BOTH,
    );
    await open();
    layerControl<HTMLButtonElement>(pane, "Hide the invert").click();
    expect(saved()).toContain('data-adjust="invert(100%) hidden; grayscale(50%)"');
    expect(stage()[0].getAttribute("style")).toContain("filter: grayscale(50%);");
    expect(parts(pane)[0].classList.contains("concealed")).toBe(true);
    layerControl<HTMLButtonElement>(pane, "Hide the grayscale").click();
    expect(mark(pane)?.classList.contains("off")).toBe(true);
    layerControl<HTMLButtonElement>(pane, "Show the invert").click();
    expect(saved()).toContain('data-adjust="invert(100%); grayscale(50%) hidden"');
    pressPart(pane, "Invert");
    sectionDelete(pane, deps, "Invert").run();
    expect(saved()).toContain('data-adjust="grayscale(50%) hidden"');
    expect(heading(pane)).toBe("Image");
    pressPart(pane, "Grayscale");
    pane.layers.element.querySelector<HTMLElement>(".canvas-layer-list")?.focus();
    pane.keyEdit("delete");
    expect(saved()).not.toContain("data-adjust");
    expect(saved()).toContain("Top");
    expect(listed(pane)).toEqual([]);
  });

  it("deletes an adjustment or an effect from its row's menu, selecting the row first, never a locked layer's", async () => {
    const top = { ...TOP, adjustments: [{ filter: "invert" as const, amount: 100 }], shadow: SHADOW };
    const menuOn = (pane: Pane, deps: { contextMenu: { open: Mock } }, name: string): Row[] => {
      deps.contextMenu.open.mockClear();
      parts(pane)
        .find((row) => row.querySelector(".canvas-layer-part-name")?.textContent === name)
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      return deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    };
    const { open, pane, deps, saved } = setup(newCanvasHtml({ width: 4, height: 4, layers: [top, UNDER] }, PATH), BOTH);
    await open();
    const items = menuOn(pane, deps, "Shadow");
    expect(items.map((item) => [item.label, item.glyph, item.disabled?.()])).toEqual([
      ["Delete", "var(--icon-trash)", false],
    ]);
    expect(chosen(pane)).toBe("Shadow");
    items[0].run?.();
    expect(saved()).not.toContain("data-shadow");
    expect(saved()).toContain('data-adjust="invert(100%)"');
    expect(chosen(pane)).toBeUndefined();
    menuOn(pane, deps, "Invert")[0].run?.();
    expect(saved()).not.toContain("data-adjust");
    expect(saved()).toContain("Top");
    expect(listed(pane)).toEqual([]);

    const locked = setup(newCanvasHtml({ width: 4, height: 4, layers: [{ ...top, locked: true }] }, PATH), BOTH);
    await locked.open();
    expect(menuOn(locked.pane, locked.deps, "Shadow").map((item) => [item.label, item.disabled?.()])).toEqual([
      ["Delete", true],
    ]);
  });

  it("changes and hides a layer's own Solid color without changing its other adjustments", async () => {
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    add(pane, deps, "Invert");
    add(pane, deps, "Solid color");
    expect(
      adjustMenu(pane, deps)
        .find((item) => item.label === "Solid color")
        ?.disabled?.(),
    ).toBe(true);
    layerControl<HTMLButtonElement>(pane, "Solid color: #000000").click();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="Purple"]')?.click();
    expect(listed(pane)).toEqual(["[Adjustments]", "Invert", "Solid color"]);
    expect(stage()[0].getAttribute("style")).toContain("filter: invert(100%) url('#solid-color-9751d7')");
    layerControl<HTMLButtonElement>(pane, "Hide the solid color").click();
    expect(saved()).toContain('data-adjust="invert(100%); solid-color(#9751d7) hidden"');
    expect(stage()[0].getAttribute("style")).toContain("filter: invert(100%);");
  });

  it("edits Levels on one layer in place among its adjustments", async () => {
    const { open, pane, deps, saved, stage } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    pressRow(pane, 0);
    add(pane, deps, "Invert");
    add(pane, deps, "Levels");
    expect(saved()).toContain('data-adjust="invert(100%); levels(rgb(0 1 255 0 255))"');
    expect(chosen(pane)).toBe("Levels");
    const levels = adjustMenu(pane, deps).find((item) => item.label === "Levels");
    expect(levels?.disabled?.()).toBe(true);
    const black = pane.controls?.querySelector<HTMLInputElement>('input[aria-label="Input black"]');
    if (!black) throw new Error("no input black field");
    enter(black, "27");
    expect(listed(pane)).toEqual(["[Adjustments]", "Invert", "Levels"]);
    expect(saved()).toContain('data-adjust="invert(100%); levels(rgb(27 1 255 0 255))"');
    expect(stage()[0].getAttribute("style")).toContain("filter: invert(100%) url(");
    layerControl<HTMLButtonElement>(pane, "Hide the levels").click();
    expect(stage()[0].getAttribute("style")).toContain("filter: invert(100%);");
    expect(saved()).toContain('data-adjust="invert(100%); levels(rgb(27 1 255 0 255)) hidden"');
  });

  it("edits Curves and a LUT on a layer with the adjustment layer's panels", async () => {
    setPresets({
      folders: [
        {
          kind: "luts",
          written: "looks/",
          path: "looks",
          luts: [{ kind: "lut", name: "warm.cube", path: "looks/warm.cube" }],
        },
      ],
    });
    try {
      const { open, pane, deps, saved, stage } = setup(
        newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
        BOTH,
        undefined,
        { luts: { "looks/warm.cube": { path: "looks/warm.cube", version: "w1" } } },
      );
      await open();
      pressRow(pane, 0);
      add(pane, deps, "Curves");
      expect(chosen(pane)).toBe("Curves");
      expect(pane.controls?.querySelector(".canvas-curves-graph")).not.toBeNull();
      expect(saved()).toContain('data-adjust="curves(rgb(0 0, 255 255))"');
      expect(listed(pane)).toEqual(["[Adjustments]", "Curves"]);
      add(pane, deps, "LUT");
      expect(chosen(pane)).toBe("LUT");
      pane.controls?.querySelector<HTMLButtonElement>(".canvas-lut-picker")?.click();
      const looks: (Row & { preview?: { show(): void; end(): void } })[] =
        deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
      looks.find((item) => item.label === "Panchromatic")?.preview?.show();
      expect(stage()[0].getAttribute("style")).toContain("filter: url('#look-panchromatic')");
      looks.find((item) => item.label === "warm")?.run?.();
      await vi.waitFor(() => expect(saved()).toContain("curves(rgb(0 0, 255 255)); lut(looks/warm.cube)"));
      expect(deps.fetchImages).toHaveBeenLastCalledWith(PATH, ["looks/warm.cube"]);
      expect(listed(pane)).toEqual(["[Adjustments]", "Curves", "LUT"]);
      expect(linkedFiles({ controls: sectionOf(pane, "LUT").element })).toEqual([["Linked LUT", "looks/warm.cube"]]);
    } finally {
      setPresets({ folders: [] });
    }
  });

  it("names a layer whose own LUT file isn't there among the layers Export leaves out", async () => {
    const top = { ...TOP, adjustments: [{ filter: "lut" as const, lut: "gone.cube" }] };
    const { open, pane, dialog, info } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [top, UNDER] }, PATH),
      BOTH,
    );
    await open();
    expect(listed(pane)).toEqual(["[Adjustments]", "LUT Missing"]);
    expect(info()).toContainEqual(["Linked", "3 files, 1 missing"]);
    await pane.exportImage();
    expect(dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'The export will leave out one layer: "Top" (its LUT file isn\'t in the space).',
      }),
    );
  });

  it("says a group with one is isolated, and offers + › Adjustment the same looks but Solid color", async () => {
    const things: CanvasGroup = {
      kind: "group",
      name: "Things",
      opacity: 1,
      isolation: "pass-through",
      adjustments: [{ filter: "hue-saturation", hue: 0, saturation: 30, lightness: 0 }],
      layers: [TOP],
    };
    const { open, pane, deps, rows } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [things, UNDER] }, PATH),
      BOTH,
    );
    await open();
    expect(rows()[0]).toEqual(["Things", "Isolated"]);
    pressRow(pane, 0);
    const strip = pane.controls?.querySelector<HTMLElement>(".canvas-layer-strip");
    expect(heading(pane)).toBe("Group");
    expect(strip?.hidden).toBe(false);
    pressPart(pane, "Hue/Saturation");
    expect([heading(pane), sectionNames(pane)]).toEqual(["Group", ["Hue/Saturation"]]);
    expect(strip?.hidden).toBe(false);
    const looks = adjustMenu(pane, deps).map((item) => [item.label, item.glyph, item.group]);
    pane.layers.actions.querySelector<HTMLButtonElement>(".canvas-layers-add")?.click();
    const items: (Row & { submenu?: Row[] })[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    const submenu = items.find((item) => item.label === "Adjustment")?.submenu ?? [];
    expect(submenu.map((item) => [item.label, item.glyph, item.group])).toEqual(
      looks.filter(([label]) => label !== "Solid color"),
    );
    expect(submenu.every((item) => item.disabled === undefined)).toBe(true);
  });
});

describe("the sections under a layer's settings", () => {
  const PHOTO = {
    ...TOP,
    adjustments: [
      { filter: "sepia", amount: 40 },
      { filter: "invert", amount: 100 },
      { filter: "grayscale", amount: 20 },
    ] satisfies LayerAdjustment[],
    blur: { radius: 8, edges: "soft" as const },
    shadow: SHADOW,
  };
  const partRow = ({ pane }: SetUp, name: string) => {
    const row = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-part")].find(
      (each) => each.querySelector(".canvas-layer-part-name")?.textContent === name,
    );
    if (!row) throw new Error(`no row ${name}`);
    return row;
  };
  const pressPart = (setUp: SetUp, name: string) =>
    partRow(setUp, name).dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true, cancelable: true }),
    );
  const chosen = ({ pane }: SetUp) =>
    pane.layers.element.querySelector('.canvas-layer-part[aria-selected="true"] .canvas-layer-part-name')?.textContent;
  const isOpen = ({ pane }: SetUp, name: string) =>
    sectionOf(pane, name).toggle.getAttribute("aria-expanded") === "true";
  // Where the tab was scrolled to, which a page not laid out never is.
  const scrolls = ({ pane }: SetUp) => {
    const scrollTo = vi.fn<(to: ScrollToOptions) => void>();
    Object.assign(pane.controls as HTMLElement, { scrollTo });
    return () => {
      const seen = scrollTo.mock.calls.map(([{ top }]) => top);
      scrollTo.mockClear();
      return seen;
    };
  };

  it("has one for each adjustment and effect, in the list's order, and none where a layer has neither", async () => {
    const setUp = await openLayers([PHOTO, WARM, UNDER]);
    const { pane } = setUp;
    pressRow(pane, 0);
    expect(sectionNames(pane)).toEqual(["Sepia", "Invert", "Grayscale", "Blur", "Shadow"]);
    expect(numberField(pane, "Sepia")?.value).toBe("40%");
    expect(numberField(pane, "Shadow distance")?.value).toBe("4 px");
    pressRow(pane, 1);
    expect(sectionNames(pane)).toEqual([]);
    expect(numberField(pane, "Sepia")?.value).toBe("50%");
    pressRow(pane, 2);
    expect(sectionNames(pane)).toEqual([]);
    pressRow(pane, 0);
    pane.showCanvasSettings();
    expect(sectionNames(pane)).toEqual([]);
  });

  it("folds a kind on every layer, and opens it once its row is picked", async () => {
    const setUp = await openLayers([PHOTO, { ...UNDER, shadow: SHADOW }]);
    const { pane } = setUp;
    pressRow(pane, 0);
    sectionOf(pane, "Shadow").toggle.click();
    expect([isOpen(setUp, "Shadow"), isOpen(setUp, "Blur")]).toEqual([false, true]);
    pressRow(pane, 1);
    expect(isOpen(setUp, "Shadow")).toBe(false);
    // Folded, it still switches off and is taken off.
    sectionOf(pane, "Shadow").eye.click();
    expect(setUp.saved()).toMatch(/data-name="Under"[^>]*data-shadow="[^"]* hidden"/);
    pressRow(pane, 0);
    pressPart(setUp, "Shadow");
    expect(isOpen(setUp, "Shadow")).toBe(true);
    expect(numberField(pane, "Shadow distance")?.value).toBe("4 px");
    pressRow(pane, 1);
    expect(isOpen(setUp, "Shadow")).toBe(true);
  });

  it("keeps another part picked, and the keys, as one is taken off from its section", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane, deps, saved } = setUp;
    pressPart(setUp, "Grayscale");
    const grayscale = numberField(pane, "Grayscale");
    const remove = sectionDelete(pane, deps, "Sepia");
    expect(chosen(setUp)).toBe("Grayscale");
    remove.run();
    expect(sectionNames(pane)).toEqual(["Invert", "Grayscale", "Blur", "Shadow"]);
    expect(chosen(setUp)).toBe("Grayscale");
    expect(document.activeElement).toBe(sectionOf(pane, "Invert").toggle);
    // Its field edits it where it is now.
    expect(numberField(pane, "Grayscale")).toBe(grayscale);
    enterNumber(pane, "Grayscale", "60");
    expect(saved()).toContain('data-adjust="invert(100%); grayscale(60%)"');
    sectionDelete(pane, deps, "Shadow").run();
    expect(document.activeElement).toBe(sectionOf(pane, "Blur").toggle);
    sectionDelete(pane, deps, "Grayscale").run();
    expect(chosen(setUp)).toBeUndefined();
    expect(rowNamed(setUp, "Top").getAttribute("aria-selected")).toBe("true");
    sectionDelete(pane, deps, "Invert").run();
    sectionDelete(pane, deps, "Blur").run();
    expect(sectionNames(pane)).toEqual([]);
    expect(document.activeElement).toBe(pane.controls?.querySelector(".canvas-layer-settings-head button"));
  });

  it("keeps the same part picked through Undo and Redo, one they take off and bring back included", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane } = setUp;
    pressPart(setUp, "Grayscale");
    sectionDelete(pane, setUp.deps, "Sepia").run();
    pane.keyEdit("undo");
    expect([sectionNames(pane)[0], chosen(setUp)]).toEqual(["Sepia", "Grayscale"]);
    pane.keyEdit("redo");
    expect([sectionNames(pane)[0], chosen(setUp)]).toEqual(["Invert", "Grayscale"]);
    pane.keyEdit("undo");

    pressPart(setUp, "Shadow");
    pane.layers.element.querySelector<HTMLElement>(".canvas-layer-list")?.focus();
    pane.keyEdit("delete");
    pressPart(setUp, "Blur");
    pane.keyEdit("undo");
    expect(chosen(setUp)).toBe("Blur");
    pressPart(setUp, "Shadow");
    pane.keyEdit("redo");
    expect(chosen(setUp)).toBeUndefined();
    pane.keyEdit("undo");
    expect(chosen(setUp)).toBe("Shadow");
  });

  // Tab, let go where it arrived.
  const tabTo = (target: HTMLElement | null | undefined) => {
    target?.focus();
    target?.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }));
  };

  it("picks the row of the section in use, and the layer's again from the layer's own settings", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane, deps } = setUp;
    pressRow(pane, 0);
    const seen = scrolls(setUp);
    const picked = () => [chosen(setUp), selectedRow(setUp)];
    pressSetting(numberField(pane, "Sepia"));
    expect(picked()).toEqual(["Sepia", undefined]);
    tabTo(numberField(pane, "Shadow distance"));
    expect(picked()).toEqual(["Shadow", undefined]);
    pressSetting(layerControl(pane, "Opacity"));
    expect(picked()).toEqual([undefined, "Top"]);
    tabTo(numberField(pane, "Blur radius"));
    expect(picked()).toEqual(["Blur", undefined]);
    const x = numberField(pane, "X");
    tabTo(x);
    expect(picked()).toEqual([undefined, "Top"]);
    // The keyboard and the tab stay where they are.
    expect(document.activeElement).toBe(x);
    expect(seen()).toEqual([]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("leaves the picked row alone for what folds or hides, and where only a redraw puts the focus", async () => {
    const adjustments = [
      { filter: "sepia", amount: 40 },
      { filter: "film", film: DEFAULT_FILM },
    ] satisfies LayerAdjustment[];
    const setUp = await openLayers([{ ...PHOTO, adjustments }, UNDER]);
    const { pane } = setUp;
    pressPart(setUp, "Sepia");
    const all = (selector: string) => [...(pane.controls?.querySelectorAll<HTMLElement>(selector) ?? [])];
    const folds = all(".canvas-section-toggle");
    expect(folds.map(({ textContent }) => textContent)).toEqual(
      ["Top", "Sepia", "Film", "Grain", "Halation", "Bloom", "Blur", "Shadow"], //
    );
    for (const each of [...folds, ...all(".canvas-layer-eye")]) {
      tabTo(each);
      // Twice, to leave it as it was.
      for (let press = 0; press < 2; press++) {
        pressSetting(each);
        each.click();
      }
      expect(chosen(setUp)).toBe("Sepia");
    }
    numberField(pane, "X")?.focus();
    expect(chosen(setUp)).toBe("Sepia");
    // A switch of one of Film's own parts sets a value.
    pressSetting(layerControl(pane, "Grain enabled"));
    expect(chosen(setUp)).toBe("Film");
  });

  it("draws none of the settings again for a row it picks, so the press still opens the picker under it", async () => {
    const adjustments: LayerAdjustment[] = [
      { filter: "sepia", amount: 40 },
      { filter: "lut", lut: "panchromatic" },
    ];
    const setUp = await openLayers([{ ...PHOTO, adjustments }, UNDER]);
    const { pane, deps } = setUp;
    pressPart(setUp, "Sepia");
    const picker = sectionOf(pane, "LUT").element.querySelector<HTMLElement>(".picker");
    pressSetting(picker);
    expect([chosen(setUp), picker?.isConnected]).toEqual(["LUT", true]);
    picker?.click();
    expect(deps.contextMenu.open).toHaveBeenCalledTimes(1);
  });

  it("leaves a list of parts folded, the layer's row picked", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane } = setUp;
    pressPart(setUp, "Sepia");
    pane.layers.element.querySelector<HTMLElement>(".canvas-layer-fx")?.click();
    pressSetting(numberField(pane, "Shadow distance"));
    expect(pane.layers.element.querySelector(".canvas-layer-part")).toBeNull();
    expect(selectedRow(setUp)).toBe("Top");
  });

  it("scrolls the list to the row it picks only while the list shows, and never brings it up", async () => {
    const shown: (string | undefined)[] = [];
    Object.assign(HTMLElement.prototype, {
      scrollIntoView(this: HTMLElement) {
        shown.push(this.dataset.part);
      },
    });
    onTestFinished(() => void Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"));
    const { pane } = await openLayers([PHOTO, UNDER]);
    const wanted = vi.fn();
    pane.layers.onReveal(wanted);
    pressRow(pane, 0);
    pressSetting(numberField(pane, "Sepia"));
    expect(shown).toEqual([]);
    pane.layers.setInSight(true);
    pressSetting(numberField(pane, "Shadow distance"));
    pressSetting(numberField(pane, "Shadow distance"));
    expect(shown).toEqual(["shadow"]);
    expect(wanted).not.toHaveBeenCalled();
  });

  it("keeps the name being typed in a row as a press in a section takes its focus", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane, saved } = setUp;
    pressRow(pane, 0);
    pane.layers.element
      .querySelector(".canvas-layer-list")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    const name = pane.layers.element.querySelector<HTMLInputElement>(".canvas-layer-rename") as HTMLInputElement;
    name.value = "Harbor";
    const sepia = numberField(pane, "Sepia") as HTMLInputElement;
    // The browser moves the focus after the press.
    pressSetting(sepia);
    expect(name.isConnected).toBe(true);
    sepia.focus();
    expect(saved()).toContain('data-name="Harbor"');
    expect(chosen(setUp)).toBe("Sepia");
  });

  it("picks the layer's row again as the layer itself is moved, scaled or turned, for Delete to take", async () => {
    const setUp = await openLayers([{ ...PHOTO, x: 0, y: 0, width: 40, height: 30 }, UNDER]);
    const { pane, rows, stage } = setUp;
    pressRow(pane, 0);
    const handle = (name: string) => pane.element.querySelector(`.canvas-handle.${name}`);
    const point = (type: string, x: number, y: number) =>
      new PointerEvent(type, { pointerId: 1, button: 0, bubbles: true, clientX: x, clientY: y });
    for (const target of [() => stage()[0], () => handle("bottom-right"), () => handle("rotate")]) {
      pressSetting(numberField(pane, "Shadow distance"));
      expect(chosen(setUp)).toBe("Shadow");
      target()?.dispatchEvent(point("pointerdown", 10, 10));
      // A press that hasn't moved sets nothing yet.
      expect(chosen(setUp)).toBe("Shadow");
      window.dispatchEvent(point("pointermove", 24, 20));
      window.dispatchEvent(point("pointerup", 24, 20));
      expect([chosen(setUp), selectedRow(setUp)]).toEqual([undefined, "Top"]);
    }
    stageOf(pane)?.focus();
    pane.keyEdit("delete");
    expect(rows().map(([name]) => name)).toEqual(["Under"]);
  });

  it("leaves a field being typed in alone while another section changes the layer", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane, saved } = setUp;
    pressRow(pane, 0);
    const distance = numberField(pane, "Shadow distance") as HTMLInputElement;
    distance.focus();
    distance.value = "12";
    distance.dispatchEvent(new Event("input"));
    sectionOf(pane, "Invert").eye.click();
    expect(saved()).toContain("invert(100%) hidden");
    expect(numberField(pane, "Shadow distance")).toBe(distance);
    expect([document.activeElement, distance.value]).toEqual([distance, "12"]);
  });

  it("scrolls to the part picked, to the top for another layer, and stays put as a layer changes", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane } = setUp;
    const seen = scrolls(setUp);
    pressRow(pane, 1);
    expect(seen()).toContain(0);
    pressRow(pane, 0);
    seen();
    const section = sectionOf(pane, "Blur").element;
    vi.spyOn(section, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 640, 300, 90));
    pressPart(setUp, "Blur");
    expect(seen()).toEqual([640]);
    enterNumber(pane, "Blur radius", "12");
    sectionOf(pane, "Shadow").eye.click();
    expect(seen()).toEqual([]);
    pane.showCanvasSettings();
    expect(seen()).toEqual([0]);
  });

  it("starts another layer's sections afresh, the channel picked in the last one's Levels left behind", async () => {
    const channel = { black: 0, gamma: 1, white: 255, outBlack: 0, outWhite: 255 };
    const adjustments: LayerAdjustment[] = [{ filter: "levels", levels: { rgb: { ...channel, black: 12 } } }];
    const setUp = await openLayers([
      { ...TOP, adjustments },
      { ...UNDER, adjustments },
    ]);
    const { pane } = setUp;
    const channels = () => [...sectionOf(pane, "Levels").element.querySelectorAll<HTMLButtonElement>("button")];
    const pressed = () =>
      channels()
        .filter((button) => button.getAttribute("aria-pressed") === "true")
        .map((button) => button.textContent);
    pressRow(pane, 0);
    channels()
      .find((button) => button.textContent === "G")
      ?.click();
    expect(pressed()).toEqual(["G"]);
    sectionOf(pane, "Levels").eye.click();
    expect(pressed()).toEqual(["G"]);
    pressRow(pane, 1);
    expect(pressed()).toEqual(["RGB"]);
  });

  it("brings a picked tool's own settings to the top, and leaves the tab for one that has none", async () => {
    const setUp = await openLayers([PHOTO, UNDER]);
    const { pane } = setUp;
    pressPart(setUp, "Shadow");
    const seen = scrolls(setUp);
    pane.pickTool("brush");
    expect(pane.controls?.firstElementChild?.className).toBe("canvas-brush-section");
    expect(seen()).toEqual([0]);
    pane.pickTool("eraser");
    expect(seen()).toEqual([0]);
    pane.pickTool("move");
    expect(seen()).toEqual([]);
  });
});

describe("layer thumbnails", () => {
  it("places a quarter-turned layer once its image's own size is known", async () => {
    const logo = { ...TOP, rotation: 270 };
    const { open, pane } = setup(newCanvasHtml({ width: 100, height: 100, layers: [logo] }, PATH), BOTH);
    await open();
    const picture = pane.layers.element.querySelector(".canvas-layer-thumb img") as HTMLImageElement;
    Object.defineProperty(picture, "naturalWidth", { value: 61 });
    Object.defineProperty(picture, "naturalHeight", { value: 40 });
    picture.dispatchEvent(new Event("load"));
    const { left, top, width, height, transform } = picture.style;
    expect([left, top, width, height, transform]).toEqual(["1.5%", "1.5%", "61%", "40%", "rotate(270deg)"]);
  });

  it("draws an image at its place and size on the canvas in miniature, which takes the canvas's shape", async () => {
    const logo = layer({ name: "Logo", src: "art/top.png", x: 50, y: 25, width: 100, height: 50 });
    const { open, pane } = setup(newCanvasHtml({ width: 200, height: 100, layers: [logo, UNDER] }, PATH), BOTH);
    await open();
    const list = pane.layers.element.querySelector<HTMLElement>(".canvas-layer-list");
    expect(list?.style.getPropertyValue("--canvas-ratio")).toBe("2");
    const pictures = [...pane.layers.element.querySelectorAll<HTMLImageElement>(".canvas-layer-thumb-canvas img")];
    expect(
      pictures.map((picture) => [
        picture.classList.contains("placed"),
        picture.style.left,
        picture.style.top,
        picture.style.width,
        picture.style.height,
      ]),
    ).toEqual([
      [true, "25%", "25%", "50%", "50%"],
      [false, "", "", "", ""],
    ]);
  });

  it("shows the badge and the linked file only for outside images and follows ownership changes", async () => {
    const src = "poster.canvas/sun.png";
    const sun = layer({ name: "Sun", src });
    const content = newCanvasHtml({ width: 4, height: 4, layers: [sun, UNDER] }, PATH);
    const image = { path: src, version: "s1" };
    const { open, pane, info, replaceImages, deps } = setup(content, { ...BOTH, [src]: { ...image, owned: true } });
    await open();
    const badges = () =>
      [...pane.layers.element.querySelectorAll(".canvas-layer-row")].map(
        (row) => !!row.querySelector(".canvas-layer-link"),
      );
    const details = () => pane.controls?.querySelector(".canvas-layer-settings-body");
    pressRow(pane, 0);
    expect(badges()).toEqual([false, true]);
    expect(details()?.textContent).toContain("Rotation");
    expect(linkedFiles(pane)).toEqual([]);
    expect(info()).toContainEqual(["Linked", "1 file"]);
    pressRow(pane, 1);
    details()?.querySelector<HTMLButtonElement>(".canvas-linked")?.click();
    expect(deps.openPath).toHaveBeenCalledWith("art/under.png");
    pressRow(pane, 0);
    replaceImages({ ...BOTH, [src]: image });
    pane.spaceChanged?.();
    await vi.waitFor(() => expect(badges()).toEqual([true, true]));
    expect(linkedFiles(pane)).toEqual([["Linked image", src]]);
    expect(info()).toContainEqual(["Linked", "2 files"]);
  });

  it("badges linked images and LUT files including missing ones and leaves other layers unbadged", async () => {
    const title: CanvasTextLayer = {
      kind: "text",
      name: "Title",
      text: "Title",
      x: 0,
      y: 0,
      size: 12,
      lineHeight: 1.2,
      color: "#000000",
      align: "left",
      opacity: 1,
    };
    const things: CanvasGroup = {
      kind: "group",
      name: "Things",
      opacity: 1,
      isolation: "pass-through",
      layers: [UNDER],
    };
    const logo = layer({ name: "Logo", src: "art/logo.png" });
    const look = (name: string, lut: string): CanvasAdjustmentLayer => ({
      kind: "adjustment",
      name,
      filter: "lut",
      lut,
      opacity: 1,
    });
    const looks = [
      look("Teal", "looks/teal.cube"),
      look("Lost", "looks/lost.cube"),
      look("Film", "panchromatic"),
      look("Unset", ""),
    ];
    const layers = [title, TOP, logo, WARM, ...looks, things];
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers }, PATH), BOTH, undefined, {
      luts: { "looks/teal.cube": { path: "looks/teal.cube", version: "1" } },
    });
    await open();
    const rows = [...pane.layers.element.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    expect(
      rows.map((row) => [
        row.querySelector(".canvas-layer-name")?.textContent,
        row.querySelector(".canvas-layer-thumb > .canvas-layer-link > .canvas-layer-link-glyph") !== null,
      ]),
    ).toEqual([
      ["Title", false],
      ["Top", true],
      ["Logo", true],
      ["Warm", false],
      ["Teal", true],
      ["Lost", true],
      ["Film", false],
      ["Unset", false],
      ["Things", false],
      ["Under", true],
    ]);
  });
});

describe("a canvas's properties", () => {
  const DESCRIPTION = { key: "description", values: ["Summer poster"] };
  const withProperties = newCanvasHtml(
    { width: 4, height: 4, layers: [TOP, UNDER], metadata: [DESCRIPTION, { key: "tags", values: ["studio"] }] },
    PATH,
  );
  const lastWrite = (deps: { scheduleSave: Mock }) => deps.scheduleSave.mock.calls.at(-1)?.[1] as string;
  const describeAs = (pane: CanvasPane, text: string) => {
    const field = pane.properties?.querySelector<HTMLTextAreaElement>('[data-key="description"] textarea');
    if (!field) throw new Error("no description field");
    field.value = text;
    field.dispatchEvent(new Event("input"));
  };

  it("shows its metadata in the Properties tab, and an edit there rewrites that block alone, as no step", async () => {
    const { open, pane, deps } = setup(withProperties, BOTH);
    await open();
    const keys = [...(pane.properties?.querySelectorAll<HTMLElement>(".property-editor-row") ?? [])].map(
      (row) => row.dataset.key,
    );
    expect(keys).toEqual(["description", "tags"]);

    describeAs(pane, "Winter poster");
    expect(lastWrite(deps)).toBe(withProperties.replace("<dd>Summer poster</dd>", "<dd>Winter poster</dd>"));
    pressRow(pane, 0);
    expect(pane.canKeyEdit("undo")).toBe(false);
  });

  it("keeps a property edit through Undo and Redo of the layer edits around it", async () => {
    const { open, pane, deps } = setup(withProperties, BOTH);
    await open();
    const read = () => parseCanvasFile(lastWrite(deps));
    const names = () => read()?.layers.map((each) => each.name);
    const description = () => read()?.metadata.find((entry) => entry.key === "description")?.values;

    pressRow(pane, 0);
    pane.keyEdit("delete");
    describeAs(pane, "Winter poster");
    pressRow(pane, 0);
    pane.keyEdit("delete");
    expect(names()).toEqual([]);

    pane.keyEdit("undo");
    pane.keyEdit("undo");
    expect(names()).toEqual(["Top", "Under"]);
    expect(description()).toEqual(["Winter poster"]);
    pane.keyEdit("redo");
    expect(names()).toEqual(["Under"]);
    expect(description()).toEqual(["Winter poster"]);
  });

  it("draws each key as its context types it", async () => {
    const rated = newCanvasHtml(
      { width: 4, height: 4, layers: [], metadata: [{ key: "rating", values: ["4"] }] },
      PATH,
    );
    const { pane, deps } = setup(rated);
    deps.loadFile.mockResolvedValue({
      ...canvasFile(rated, {}),
      propertyTypes: [{ id: "rating", type: "score", label: "rating" }],
      context: "",
      typedIn: { rating: "" },
    });
    await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true });
    const row = pane.properties?.querySelector('[data-key="rating"]');
    await vi.waitFor(() => expect(row?.querySelectorAll(".score-mark[data-lit]")).toHaveLength(4));
  });

  it("writes a blank canvas whole, at the size it shows, on its first property", async () => {
    const { open, pane, deps } = setup("", {}, { width: 300, height: 200 });
    await open();
    expect(pane.properties?.hasAttribute("data-empty")).toBe(true);
    pane.properties?.querySelector<HTMLButtonElement>(".data-table-add-row")?.click();
    const written = parseCanvasFile(lastWrite(deps));
    expect(written?.source).toBeDefined();
    expect([written?.width, written?.height]).toEqual([300, 200]);
    expect(written?.metadata.map((entry) => entry.key)).toEqual(["property"]);
  });

  it("shows a read-only canvas's properties with nothing to edit", async () => {
    const newer = withProperties.replace('data-format-version="0.5"', 'data-format-version="9.0"');
    const { open, pane } = setup(newer, BOTH);
    await open();
    expect(pane.canEdit()).toBe(false);
    expect(pane.properties?.querySelector("input, textarea")).toBeNull();
    expect(pane.properties?.textContent).toContain("Summer poster");
  });

  it("hides the properties once the pane is cleared", async () => {
    const { open, pane } = setup(withProperties, BOTH);
    await open();
    expect(pane.properties?.hidden).toBe(false);
    pane.clearInput();
    expect(pane.properties?.hidden).toBe(true);
  });
});

describe("guides", () => {
  const overlay = (pane: Pane) => pane.element.querySelector<HTMLElement>(".canvas-guides > .video-guides");
  const press = (target: Element | null | undefined, key: string, init: KeyboardEventInit = {}) =>
    target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

  it("draws its tab's context's guides over the layers in canvas pixels, under the selection", async () => {
    const { open, pane, views } = setup(newCanvasHtml({ width: 1080, height: 1350, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    expect(overlay(pane)?.hidden).toBe(true);

    views.of("").guides.set({ ...NO_GUIDES, frames: ["9:16"], thirds: true });
    const guides = overlay(pane);
    expect(guides?.hidden).toBe(false);
    expect(guides?.querySelector(".video-guides-lines")?.getAttribute("viewBox")).toBe("0 0 1080 1350");
    expect(guides?.querySelector(".video-guides-name")?.textContent).toBe("9:16");
    const box = guides?.parentElement;
    expect(box?.style.getPropertyValue("--canvas-guides-width")).toBe("1080");
    expect(box?.style.getPropertyValue("--canvas-guides-height")).toBe("1350");
    expect(box?.previousElementSibling?.classList.contains("canvas-mask-tint")).toBe(true);
    expect(box?.nextElementSibling?.classList.contains("canvas-compare-line")).toBe(true);
    expect(box?.nextElementSibling?.nextElementSibling?.classList.contains("canvas-selection")).toBe(true);

    pane.clearInput();
    expect(overlay(pane)?.hidden).toBe(true);
  });

  it("hides and shows them at G on the stage, keeping the picks, but not from a layer on it", async () => {
    const { open, pane, views } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const guides = views.of("").guides;
    guides.set({ ...NO_GUIDES, thirds: true });
    const stage = pane.element.querySelector(".canvas-stage");

    press(stage, "g");
    expect(guides.get()).toEqual({ ...NO_GUIDES, thirds: true, shown: false });
    expect(overlay(pane)?.hidden).toBe(true);
    press(stage, "G");
    expect(guides.get().shown).toBe(true);
    expect(overlay(pane)?.hidden).toBe(false);

    press(stage, "g", { ctrlKey: true });
    press(stage, "G", { shiftKey: true });
    press(pane.element.querySelector(".canvas-box > li"), "g");
    expect(guides.get().shown).toBe(true);
  });
});

const stageOf = (pane: CanvasPane) => pane.element.querySelector<HTMLElement>(".canvas-stage");

describe("the Tools column", () => {
  const column = (pane: CanvasPane) => pane.toolbarBelow as HTMLElement;
  const button = (pane: CanvasPane, tool: string) =>
    column(pane).querySelector<HTMLButtonElement>(`button[data-tool="${tool}"]`);

  it("shows under the toolbar while its setting is on, Move pressed, each tool named with its key", async () => {
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    expect(column(pane).hidden).toBe(true);

    deps.toolsColumn.set(true);
    expect(column(pane).hidden).toBe(false);
    expect([...column(pane).querySelectorAll("button")].map((each) => each.getAttribute("aria-label"))).toEqual([
      "Move tool",
      "Rectangle marquee tool",
      "Lasso tool",
      "Magic wand tool",
      "Selection brush tool",
      "Brush tool",
      "Eraser tool",
      "Clone Stamp tool",
      "Pen tool",
      "Type tool",
      "Rectangle tool",
      "Linear gradient tool",
      "Hand tool",
      "Close",
    ]);
    expect(button(pane, "move")?.getAttribute("aria-pressed")).toBe("true");
    expect(button(pane, "marquee")?.dataset.tooltip).toBe("Rectangle marquee tool (M)");
    expect(button(pane, "selectionBrush")?.dataset.tooltip).toBe("Selection brush tool (Q)");
    expect(button(pane, "cloneStamp")?.dataset.tooltip).toBe("Clone Stamp tool (S)");

    column(pane).querySelector<HTMLButtonElement>(".canvas-tools-close")?.click();
    expect(deps.toolsColumn.get()).toBe(false);
  });

  it("fades with the pane's other floating controls while the pointer is away", async () => {
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    deps.toolsColumn.set(true);
    expect(column(pane).matches(".fades-when-away")).toBe(true);
  });

  it("gives a press to the tool picked: no pan and no layer outline but Move's", async () => {
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    deps.toolsColumn.set(true);
    const outline = pane.element.querySelector<HTMLElement>(".canvas-selection");
    expect(stageOf(pane)?.dataset.tool).toBe("move");

    button(pane, "marquee")?.click();
    expect(stageOf(pane)?.dataset.tool).toBe("marquee");
    expect(stageOf(pane)?.classList.contains("nopan")).toBe(true);
    expect(button(pane, "marquee")?.getAttribute("aria-pressed")).toBe("true");
    expect(button(pane, "move")?.getAttribute("aria-pressed")).toBe("false");
    expect(outline?.hidden).toBe(true);

    button(pane, "move")?.click();
    expect(stageOf(pane)?.classList.contains("nopan")).toBe(false);
  });

  it("lets the pan start on a layer with Hand, which keeps the press from it, and gives it back to Move", async () => {
    // jsdom has no pointer capture.
    const capture = vi.fn();
    Object.assign(HTMLElement.prototype, { setPointerCapture: capture });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
    });
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    deps.toolsColumn.set(true);
    const layer = pane.element.querySelector(".canvas-box > li");
    const heard = vi.fn();
    layer?.addEventListener("pointerdown", heard);
    const press = () => {
      layer?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, bubbles: true, button: 0 }));
      window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }));
    };

    button(pane, "hand")?.click();
    expect(panAnywhere).toHaveBeenLastCalledWith(true);
    expect(stageOf(pane)?.classList.contains("nopan")).toBe(false);
    expect(pane.element.querySelector<HTMLElement>(".canvas-selection")?.hidden).toBe(true);
    press();
    expect(heard).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith(1);
    expect(stageOf(pane)?.dataset.tool).toBe("hand");

    button(pane, "move")?.click();
    expect(panAnywhere).toHaveBeenLastCalledWith(false);
    press();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("lights Hand while the middle button pans, the tool picked kept, and leaves a shut column shut", async () => {
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const lit = () =>
      [...column(pane).querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map((each) => each.dataset.tool);
    middlePan.report?.(true);
    middlePan.report?.(false);
    expect(deps.toolsColumn.get()).toBe(false);

    deps.toolsColumn.set(true);
    button(pane, "lasso")?.click();
    middlePan.report?.(true);
    expect(lit()).toEqual(["hand"]);
    expect(stageOf(pane)?.dataset.tool).toBe("lasso");
    // A tool's key while the button is down picks it for the release.
    pane.pickTool("marquee");
    expect(lit()).toEqual(["hand"]);
    middlePan.report?.(false);
    expect(lit()).toEqual(["marquee"]);
  });

  it("lists a tool's shapes from a click on it in use or a right-click, and switches between them", async () => {
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    deps.toolsColumn.set(true);
    const marquee = button(pane, "marquee");

    marquee?.click();
    expect(deps.contextMenu.open).not.toHaveBeenCalled();
    marquee?.click();
    const menu = deps.contextMenu.open.mock.calls.at(-1)?.[0] as {
      items: MenuItem[];
      ariaLabel: string;
    };
    expect(menu.ariaLabel).toBe("Marquee tools");
    expect(menu.items.map((item) => [item.label, item.shortcut])).toEqual([
      ["Rectangle marquee", "M"],
      ["Ellipse marquee", "M"],
    ]);
    menu.items[1].run?.({} as never, undefined);
    expect(marquee?.getAttribute("aria-label")).toBe("Ellipse marquee tool");

    button(pane, "lasso")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(deps.contextMenu.open).toHaveBeenLastCalledWith(expect.objectContaining({ ariaLabel: "Lasso tools" }));

    pane.pickTool("lasso", "other");
    expect(button(pane, "lasso")?.getAttribute("aria-label")).toBe("Polygon lasso tool");
    expect(button(pane, "lasso")?.getAttribute("aria-pressed")).toBe("true");
  });

  describe("pointing at a tool with shapes", () => {
    // The menu itself is view/contextMenu.ts's; this one only remembers which
    // anchor it is open for.
    async function pointing() {
      const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
      await open();
      deps.toolsColumn.set(true);
      let anchor: HTMLElement | undefined;
      const { contextMenu } = deps;
      contextMenu.open.mockImplementation((options: { anchor?: HTMLElement }) => {
        anchor = options.anchor;
      });
      contextMenu.isOpen.mockImplementation(
        ((of?: HTMLElement) => anchor !== undefined && (of === undefined || of === anchor)) as () => boolean,
      );
      contextMenu.close.mockImplementation(() => {
        anchor = undefined;
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const send = (tool: string, type: string, init: PointerEventInit = {}) =>
        button(pane, tool)?.dispatchEvent(new PointerEvent(type, { pointerType: "mouse", ...init }));
      return {
        pane,
        contextMenu,
        enter: (tool: string, init?: PointerEventInit) => send(tool, "pointerenter", init),
        leave: (tool: string) => send(tool, "pointerleave"),
        opened: () => contextMenu.open.mock.calls.map(([options]) => [options.ariaLabel, options.onHover]),
      };
    }

    it("opens its shapes after a tooltip's wait, in the tooltip's place", async () => {
      const { pane, enter, leave, opened } = await pointing();
      expect(button(pane, "lasso")?.dataset.tooltipOn).toBe("focus");
      expect(button(pane, "move")?.dataset.tooltipOn).toBeUndefined();

      enter("lasso");
      vi.advanceTimersByTime(499);
      leave("lasso");
      enter("move");
      vi.advanceTimersByTime(1000);
      expect(opened()).toEqual([]);

      enter("lasso");
      vi.advanceTimersByTime(500);
      expect(opened()).toEqual([["Lasso tools", true]]);
      expect(stageOf(pane)?.dataset.tool).toBe("move");
    });

    it("gives way to another tool's shapes, but not from a menu a press opened", async () => {
      const { pane, enter, leave, opened } = await pointing();
      enter("lasso");
      vi.advanceTimersByTime(500);
      leave("lasso");
      enter("marquee");
      vi.advanceTimersByTime(300);
      expect(opened().at(-1)).toEqual(["Marquee tools", true]);

      button(pane, "shape")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      leave("marquee");
      enter("lasso");
      vi.advanceTimersByTime(1000);
      expect(opened().at(-1)).toEqual(["Shape tools", false]);
    });

    it("picks the tool from a click and closes, and a click on the one in use keeps its shapes open", async () => {
      const { pane, contextMenu, enter, leave, opened } = await pointing();
      enter("lasso");
      vi.advanceTimersByTime(500);
      button(pane, "lasso")?.click();
      expect(stageOf(pane)?.dataset.tool).toBe("lasso");
      expect(contextMenu.isOpen()).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(opened()).toHaveLength(1);

      leave("lasso");
      enter("lasso");
      vi.advanceTimersByTime(500);
      button(pane, "lasso")?.click();
      expect(opened().at(-1)).toEqual(["Lasso tools", false]);
      button(pane, "lasso")?.click();
      expect(contextMenu.isOpen()).toBe(false);
    });

    it("waits for no touch and no drag, and stops waiting as the column closes", async () => {
      const { pane, enter, opened } = await pointing();
      enter("lasso", { pointerType: "touch" });
      enter("lasso", { buttons: 1 });
      vi.advanceTimersByTime(1000);
      enter("lasso");
      column(pane).querySelector<HTMLButtonElement>(".canvas-tools-close")?.click();
      vi.advanceTimersByTime(1000);
      expect(opened()).toEqual([]);
    });
  });

  it("says in the status bar what the Lasso and Alt do", async () => {
    const { open, pane, group } = setup(newCanvasHtml({ width: 400, height: 200, layers: [UNDER] }, PATH), BOTH);
    await open();
    pane.pickTool("lasso");
    const said = () => group.reportReadout.mock.calls.at(-1)?.[0];
    const at = (type: string, x: number, y: number, altKey = false) =>
      new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX: x, clientY: y, altKey });
    stageOf(pane)?.dispatchEvent(at("pointerdown", 10, 10));
    expect(said()).toBe("Hold Alt for straight sides");
    window.dispatchEvent(at("pointermove", 60, 10));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true }));
    expect(said()).toBe("Let go of Alt to go on freehand");
    window.dispatchEvent(at("pointermove", 60, 50, true));
    window.dispatchEvent(at("pointerup", 60, 50, true));
    expect(said()).toBe("Click to add a point · let go of Alt to close");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    expect(said()).toBe("Selection 50 × 40 · 400 × 200");
  });

  it("shows the Lasso as the Polygon lasso while Alt is held, its name and pick kept", async () => {
    const { open, pane } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const glyph = () =>
      button(pane, "lasso")
        ?.querySelector<HTMLElement>(".toolbar-column-glyph")
        ?.style.getPropertyValue("--column-glyph");
    const alt = (type: "keydown" | "keyup") =>
      window.dispatchEvent(new KeyboardEvent(type, { key: "Alt", altKey: type === "keydown", cancelable: true }));
    const [LASSO, POLYGON] = ["var(--icon-lasso)", "var(--icon-lasso-polygon)"];
    stageOf(pane)?.focus();
    alt("keydown");
    expect(glyph()).toBe(LASSO);
    alt("keyup");

    pane.pickTool("lasso");
    alt("keydown");
    expect(glyph()).toBe(POLYGON);
    expect(button(pane, "lasso")?.getAttribute("aria-label")).toBe("Lasso tool");
    alt("keyup");
    expect(glyph()).toBe(LASSO);

    // Another tool picked with Alt still down.
    alt("keydown");
    pane.pickTool("marquee");
    expect(glyph()).toBe(LASSO);
    alt("keyup");
    pane.pickTool("lasso", "polygon");
    alt("keydown");
    alt("keyup");
    expect(glyph()).toBe(POLYGON);
  });

  it("opens shut for a tool picked by its key, and shut again leaves Move", async () => {
    const { open, pane, deps, group } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    stageOf(pane)?.focus();
    expect(pane.holdsToolKeys()).toBe(true);

    pane.pickTool("type");
    expect(deps.toolsColumn.get()).toBe(true);
    expect(column(pane).hidden).toBe(false);
    expect(group.reportReadout).toHaveBeenLastCalledWith("Click to place text, or click a text layer to edit it");

    deps.toolsColumn.set(false);
    expect(stageOf(pane)?.dataset.tool).toBe("move");
    expect(group.reportReadout.mock.calls.at(-1)?.[0]).toBe("2 layers · 4 × 4");
  });
});

describe("the frame stats", () => {
  it("shows while its setting is on, and stays while the pointer is away", async () => {
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    onTestFinished(() => pane.dispose());
    await open();
    const readout = pane.element.querySelector<HTMLElement>(".canvas-stat");
    expect(readout?.hidden).toBe(true);

    deps.showStats.set(true);
    expect(readout?.hidden).toBe(false);
    expect(readout?.textContent).toMatch(/ fps · .+ ms$/);
    expect(readout?.closest(".fades-when-away")).toBeNull();

    deps.showStats.set(false);
    expect(readout?.hidden).toBe(true);
  });

  it("asks for no more frames once the pane is gone", async () => {
    const { open, pane, deps } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    pane.dispose();
    const frames = vi.spyOn(window, "requestAnimationFrame");
    deps.showStats.set(true);
    expect(frames).not.toHaveBeenCalled();
  });
});

const SIZE = { width: 400, height: 200 };
const layersIn = (text: string | undefined) => parseCanvasFile(text ?? "")?.layers ?? [];

// At 100% zoom with the stage in the window's corner, pointer coordinates
// are canvas pixels.
const at = (type: string, x: number, y: number, more: PointerEventInit = {}) =>
  new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX: x, clientY: y, ...more });
const moveTo = (x: number, y: number, more?: PointerEventInit) => window.dispatchEvent(at("pointermove", x, y, more));
const letGo = (pane: CanvasPane, x: number, y: number) => {
  window.dispatchEvent(at("pointerup", x, y));
  stageOf(pane)?.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
};

describe("the Shape tool", () => {
  const press = (pane: CanvasPane, x: number, y: number) => stageOf(pane)?.dispatchEvent(at("pointerdown", x, y));
  const opened = async (layers: CanvasLayer[] = [UNDER], shape = "rectangle") => {
    const setUp = setup(newCanvasHtml({ ...SIZE, layers }, PATH), BOTH);
    await setUp.open();
    setUp.pane.pickTool("shape", shape);
    return setUp;
  };

  it("draws a shape from corner to corner as it drags, then selects it and goes back to Move", async () => {
    const { pane, stage, rows, group, deps, saved } = await opened();
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to draw a rectangle, or click to place one");
    press(pane, 160, 90);
    moveTo(158, 90);
    expect(stage()).toHaveLength(1);
    moveTo(100, 40);
    expect(stage()[0].querySelector("svg")?.getAttribute("width")).toBe("60");
    expect(stage()[0].style.left).toBe("100px");
    expect(group.reportReadout).toHaveBeenLastCalledWith("60 × 50");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    moveTo(60, 30);
    letGo(pane, 60, 30);

    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
    expect(layersIn(saved())[0]).toMatchObject({
      kind: "shape",
      name: "Rectangle",
      shape: "rectangle",
      x: 60,
      y: 30,
      width: 100,
      height: 60,
      color: "#000000",
    });
    expect(rows().map(([name]) => name)).toEqual(["Rectangle", "Under"]);
    expect(stageOf(pane)?.dataset.tool).toBe("move");
    expect(heading(pane)).toBe("Shape");
    pane.keyEdit("undo");
    stageOf(pane)?.focus();
    pane.keyEdit("undo");
    expect(rows().map(([name]) => name)).toEqual(["Under"]);
    pane.keyEdit("redo");
    expect(rows().map(([name]) => name)).toEqual(["Rectangle", "Under"]);
  });

  it("keeps a shape regular while Shift is down, pressed or let go with the pointer at rest", async () => {
    const { pane, stage, saved } = await opened([UNDER], "ellipse");
    const sides = () => ["width", "height"].map((side) => stage()[0].querySelector("svg")?.getAttribute(side));
    press(pane, 10, 10);
    moveTo(110, 40);
    expect(sides()).toEqual(["100", "30"]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    expect(sides()).toEqual(["100", "100"]);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift" }));
    expect(sides()).toEqual(["100", "30"]);
    moveTo(90, 40, { shiftKey: true });
    letGo(pane, 90, 40);
    expect(layersIn(saved())[0]).toMatchObject({ shape: "ellipse", x: 10, y: 10, width: 80, height: 80 });
  });

  it("places a regular shape around a click, the double click it may start leaving the view alone", async () => {
    const { pane, rows, saved } = await opened([UNDER], "star");
    const view = pane.element.querySelector<HTMLElement>(".canvas-viewport")?.style.transform;
    press(pane, 200, 100);
    letGo(pane, 200, 100);
    expect(layersIn(saved())[0]).toMatchObject({ name: "Star", shape: "star", x: 175, y: 76, width: 50, height: 48 });
    expect(stageOf(pane)?.dataset.tool).toBe("move");
    press(pane, 200, 100);
    letGo(pane, 200, 100);
    stageOf(pane)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 200, clientY: 100 }));
    expect(pane.element.querySelector<HTMLElement>(".canvas-viewport")?.style.transform).toBe(view);
    expect(rows()).toHaveLength(2);

    pane.pickTool("shape");
    press(pane, 100, 100);
    letGo(pane, 100, 100);
    expect(rows().map(([name]) => name)).toEqual(["Star 2", "Star", "Under"]);
  });

  it("drops the shape being drawn on Escape, and one drawn off a fixed canvas, the tool still picked", async () => {
    const { pane, deps, stage } = await opened();
    press(pane, 20, 20);
    moveTo(80, 80);
    expect(stage()).toHaveLength(2);
    expect(pane.hasTransient?.()).toBe(true);
    pane.dismissTransient?.();
    expect(stage()).toHaveLength(1);
    expect(pane.hasTransient?.()).toBe(false);
    moveTo(90, 90);
    letGo(pane, 90, 90);
    expect(stage()).toHaveLength(1);

    press(pane, 420, 20);
    moveTo(480, 80);
    letGo(pane, 480, 80);
    press(pane, 420, 20);
    letGo(pane, 420, 20);
    expect(stage()).toHaveLength(1);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    expect(stageOf(pane)?.dataset.tool).toBe("shape");
  });

  it("moves to the next shape with its switch, round to the first, and lists all six", async () => {
    const { pane, deps } = await opened();
    const button = (pane.toolbarBelow as HTMLElement).querySelector<HTMLButtonElement>('button[data-tool="shape"]');
    const labels = Array.from({ length: 6 }, () => {
      pane.pickTool("shape", "other");
      return button?.getAttribute("aria-label");
    });
    expect(labels).toEqual([
      "Ellipse tool",
      "Triangle tool",
      "Polygon tool",
      "Star tool",
      "Line tool",
      "Rectangle tool",
    ]);
    button?.click();
    const menu = deps.contextMenu.open.mock.calls.at(-1)?.[0] as { items: MenuItem[]; ariaLabel: string };
    expect(menu.ariaLabel).toBe("Shape tools");
    expect(menu.items.map((item) => item.label)).toEqual([
      "Rectangle",
      "Ellipse",
      "Triangle",
      "Polygon",
      "Star",
      "Line",
    ]);
  });

  it("keeps a rectangle's corners unlinked through edits and Undo, and links those of one drawn in its place", async () => {
    const card: CanvasShapeLayer = {
      kind: "shape",
      name: "Card",
      shape: "rectangle",
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      color: "#c0392b",
      opacity: 1,
      cornerRadii: [8, 8, 8, 8],
    };
    const { open, pane, stage } = setup(newCanvasHtml({ ...SIZE, layers: [card] }, PATH), BOTH);
    await open();
    const link = () => pane.controls?.querySelector<HTMLButtonElement>('button[aria-label="Link the corners"]');
    const linked = () => link()?.getAttribute("aria-pressed");
    const radius = () => pane.controls?.querySelector<HTMLInputElement>('input[aria-label="Top left radius"]')?.value;
    const undo = () => {
      stageOf(pane)?.focus();
      pane.keyEdit("undo");
    };
    link()?.click();
    enterNumber(pane, "Top left radius", "10");
    undo();
    expect([radius(), linked()]).toEqual(["8 px", "false"]);
    pane.pickTool("shape");
    press(pane, 20, 20);
    moveTo(80, 80);
    letGo(pane, 80, 80);
    expect(stage()).toHaveLength(2);
    expect([radius(), linked()]).toEqual(["0 px", "true"]);
    undo();
    expect([stage().length, radius(), linked()]).toEqual([1, "8 px", "true"]);
  });

  it("adds nothing to a canvas that can't change, its button off", async () => {
    const newer = newCanvasHtml({ ...SIZE, layers: [UNDER] }, PATH).replace(
      'data-format-version="0.5"',
      'data-format-version="2.0"',
    );
    const { open, pane, deps, stage } = setup(newer, BOTH);
    await open();
    pane.pickTool("shape");
    const button = (pane.toolbarBelow as HTMLElement).querySelector<HTMLButtonElement>('button[data-tool="shape"]');
    expect(button?.disabled).toBe(true);
    const before = stage().length;
    press(pane, 20, 20);
    moveTo(80, 80);
    letGo(pane, 80, 80);
    expect(stage()).toHaveLength(before);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });
});

describe("the Gradient tool", () => {
  const CARD: CanvasShapeLayer = {
    kind: "shape",
    name: "Card",
    shape: "rectangle",
    x: 100,
    y: 50,
    width: 200,
    height: 100,
    color: "#c0392b",
    opacity: 1,
  };
  const press = (pane: CanvasPane, x: number, y: number, on: Element | null = stageOf(pane)) =>
    on?.dispatchEvent(at("pointerdown", x, y));
  const drag = (pane: CanvasPane, [fromX, fromY]: number[], [x, y]: number[], more?: PointerEventInit) => {
    press(pane, fromX, fromY);
    moveTo(x, y, more);
    letGo(pane, x, y);
  };
  const line = (pane: CanvasPane) => pane.element.querySelector<HTMLElement>(".canvas-gradient-line");
  const end = (pane: CanvasPane, name: string) => line(pane)?.querySelector(`[data-end="${name}"]`) ?? null;
  const opened = async (layers: CanvasLayer[], type = "linear") => {
    const setUp = setup(newCanvasHtml({ ...SIZE, layers }, PATH), BOTH);
    await setUp.open();
    setUp.pane.pickTool("gradient", type);
    const gradients = () => setUp.saved()?.match(/(?<=data-gradient=")[^"]*/g) ?? [];
    return { ...setUp, gradients };
  };

  const FADE = {
    kind: "gradient",
    name: "Fade",
    opacity: 1,
    gradient: { ...gradientAs("linear"), from: { x: 0, y: 50 }, to: { x: 100, y: 50 } },
  } as const satisfies CanvasLayer;
  const stops = (pane: CanvasPane) => [...(line(pane)?.querySelectorAll<HTMLElement>(".canvas-gradient-stop") ?? [])];
  const marked = (pane: CanvasPane) => stops(pane).findIndex((stop) => stop.classList.contains("current"));

  it("adds a layer over the canvas above the selected one, stays picked, and draws its line again", async () => {
    const { pane, stage, rows, group, deps, saved, gradients } = await opened([UNDER]);
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to add a linear gradient");
    press(pane, 100, 20);
    moveTo(102, 20);
    expect(stage()).toHaveLength(1);
    moveTo(100, 120);
    expect(stage()[0].querySelector("linearGradient")?.getAttribute("y2")).toBe("120");
    expect(line(pane)?.hidden).toBe(false);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    moveTo(200, 200);
    letGo(pane, 200, 200);
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
    const { from, to } = { from: { x: 25, y: 10 }, to: { x: 50, y: 100 } };
    expect(parseCanvasFile(saved() ?? "")?.layers[0]).toEqual({
      ...{ kind: "gradient", name: "Gradient", opacity: 1, key: 0 },
      gradient: { ...gradientAs("linear"), from, to },
    });
    expect(gradients()).toEqual(["linear 25 10 50 100, #000000 1 0, #000000 0 100"]);
    expect(stageOf(pane)?.dataset.tool).toBe("gradient");
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to redraw, or click the line to add a stop");

    drag(pane, [0, 100], [400, 100]);
    expect(rows().map(([name]) => name)).toEqual(["Gradient", "Under"]);
    expect(gradients()).toEqual(["linear 0 50 100 50, #000000 1 0, #000000 0 100"]);
    stageOf(pane)?.focus();
    pane.keyEdit("undo");
    expect(gradients()).toEqual(["linear 25 10 50 100, #000000 1 0, #000000 0 100"]);
    pane.keyEdit("undo");
    expect(rows().map(([name]) => name)).toEqual(["Under"]);
  });

  it("adds a layer above a shape with a color, and redraws the line of one with a gradient, in percent of its box", async () => {
    const { pane, gradients, rows } = await opened([{ ...CARD, rotation: 90 }], "radial");
    drag(pane, [200, 100], [200, 50]);
    expect(rows().map(([name]) => name)).toEqual(["Gradient", "Card"]);
    expect(gradients()).toEqual(["radial 50 50 50 25, #000000 1 0, #000000 0 100"]);

    const filled = await opened([{ ...CARD, rotation: 90, gradient: gradientAs("linear", CARD) }], "radial");
    // The box's middle, then a place straight above it: its left on the page
    // before the turn.
    drag(filled.pane, [200, 100], [200, 50]);
    expect(filled.gradients()).toEqual(["radial 50 50 25 50, #c0392b 1 0, #c0392b 0 100"]);
    expect(filled.rows()).toHaveLength(1);
    expect(line(filled.pane)?.querySelector("line")?.getAttribute("y2")).toBe("50");
  });

  it("moves one end by its handle, and lays the line on an eighth of a turn with Shift", async () => {
    const { pane, gradients } = await opened([FADE]);
    drag(pane, [0, 0], [400, 20], { shiftKey: true });
    expect(gradients()[0]).toMatch(/^linear 0 0 100 0,/);
    press(pane, 402, 2, end(pane, "to"));
    moveTo(202, 202);
    letGo(pane, 202, 202);
    expect(gradients()[0]).toMatch(/^linear 0 0 50 100,/);
    press(pane, 0, 0, end(pane, "from"));
    moveTo(195, 20);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    letGo(pane, 195, 20);
    expect(gradients()[0]).toMatch(/^linear 50 10 50 100,/);
  });

  it("adds a stop where the line is clicked, moves it along the line, and removes it pulled off", async () => {
    const { pane, gradients, deps, stage } = await opened([FADE]);
    const between = line(pane)?.querySelector(".canvas-gradient-press") ?? null;
    expect([stops(pane).length, marked(pane)]).toEqual([2, 0]);
    press(pane, 100, 100, between);
    letGo(pane, 100, 100);
    expect(gradients()).toEqual(["linear 0 50 100 50, #000000 1 0, #000000 0.75 25, #000000 0 100"]);
    // The settings show the stop added.
    expect([marked(pane), numberField(pane, "Stop position")?.value]).toEqual([1, "25%"]);

    // Held by what it was pressed at, and by the stops on either side.
    press(pane, 104, 117, stops(pane)[1]);
    moveTo(304, 130);
    expect(stage()[0].querySelectorAll("stop")[1].getAttribute("offset")).toBe("0.75");
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
    letGo(pane, 304, 130);
    expect(gradients()[0]).toContain("#000000 0.75 75");
    press(pane, 300, 117, stops(pane)[1]);
    moveTo(900, 110);
    letGo(pane, 900, 110);
    expect(gradients()[0]).toContain("#000000 0.75 100, #000000 0 100");

    press(pane, 400, 117, stops(pane)[1]);
    moveTo(380, 141);
    expect(stops(pane)).toHaveLength(2);
    // Brought back to the line, it stays.
    moveTo(300, 110);
    expect(stops(pane)).toHaveLength(3);
    moveTo(300, 50);
    letGo(pane, 300, 50);
    expect(gradients()).toEqual(["linear 0 50 100 50, #000000 1 0, #000000 0 100"]);
    stageOf(pane)?.focus();
    pane.keyEdit("undo");
    expect(stops(pane)).toHaveLength(3);
  });

  it("keeps the last two stops however far one is pulled, and only selects one pressed", async () => {
    const { pane, gradients, deps } = await opened([FADE]);
    press(pane, 400, 117, stops(pane)[1]);
    letGo(pane, 400, 117);
    expect(marked(pane)).toBe(1);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    expect(numberField(pane, "Stop position")?.value).toBe("100%");
    press(pane, 400, 117, stops(pane)[1]);
    moveTo(200, 10);
    letGo(pane, 200, 10);
    expect(gradients()).toEqual(["linear 0 50 100 50, #000000 1 0, #000000 0 50"]);
    // A stop picked in the settings is the one marked on the line.
    pane.controls?.querySelector<HTMLElement>('[aria-label="Stop 1"]')?.focus();
    expect(marked(pane)).toBe(0);
  });

  it("keeps a stop's number still being typed when a press on the canvas ends it", async () => {
    const { pane, gradients } = await opened([FADE]);
    const field = numberField(pane, "Stop opacity") as HTMLInputElement;
    field.focus();
    field.value = "40";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    drag(pane, [0, 0], [400, 200]);
    expect(gradients()).toEqual(["linear 0 0 100 100, #000000 0.4 0, #000000 0 100"]);
  });

  it("drops what it is drawing on Escape, and leaves the canvas alone on a click", async () => {
    const { pane, stage, deps } = await opened([UNDER]);
    press(pane, 20, 20);
    moveTo(80, 80);
    expect(stage()).toHaveLength(2);
    expect(pane.hasTransient?.()).toBe(true);
    pane.dismissTransient?.();
    expect(stage()).toHaveLength(1);
    expect(line(pane)?.hidden).toBe(true);
    letGo(pane, 80, 80);
    press(pane, 50, 50);
    letGo(pane, 50, 50);
    expect(stage()).toHaveLength(1);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    expect(stageOf(pane)?.dataset.tool).toBe("gradient");
  });

  it("leaves a locked or hidden gradient as it is and says what to do, by the group's name where that holds it", async () => {
    const box = { kind: "group" as const, name: "Box", opacity: 1, isolation: "isolate" as const };
    for (const [layers, said] of [
      [[{ ...FADE, locked: true }], "Unlock “Fade” to change it."],
      [[{ ...FADE, hidden: true }], "Show “Fade” to change it."],
      [[{ ...box, locked: true, layers: [FADE] }], "Unlock “Box” to change “Fade”."],
    ] as [CanvasLayer[], string][]) {
      const { pane, group, deps } = await opened(layers);
      pressRow(pane, layers[0].kind === "group" ? 1 : 0);
      drag(pane, [120, 60], [280, 140]);
      expect(group.announce).toHaveBeenLastCalledWith(said);
      expect(deps.scheduleSave).not.toHaveBeenCalled();
      expect(line(pane)?.hidden).toBe(true);
    }
  });

  it("shows its line only while picked, and offers linear and radial", async () => {
    const { pane, deps, group } = await opened([UNDER]);
    drag(pane, [100, 50], [300, 150]);
    expect(line(pane)?.hidden).toBe(false);
    pane.pickTool("move");
    expect(line(pane)?.hidden).toBe(true);
    pressRow(pane, 1);
    pane.pickTool("gradient");
    const button = (pane.toolbarBelow as HTMLElement).querySelector<HTMLButtonElement>('button[data-tool="gradient"]');
    expect(button?.dataset.tooltip).toBe("Linear gradient tool (Shift+G)");
    button?.click();
    const menu = deps.contextMenu.open.mock.calls.at(-1)?.[0] as { items: Row[]; ariaLabel: string };
    expect(menu.ariaLabel).toBe("Gradient tools");
    expect(menu.items.map((item) => item.label)).toEqual(["Linear gradient", "Radial gradient"]);
    menu.items[1].run();
    expect(button?.getAttribute("aria-label")).toBe("Radial gradient tool");
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to add a radial gradient");
  });

  it("is a layer with no box: no outline, no place or rotation to set, and a press goes to what lies beneath", async () => {
    const { pane, saved, deps } = await opened([FADE, CARD]);
    pane.pickTool("move");
    pressRow(pane, 0);
    expect(pane.element.querySelector<HTMLElement>(".canvas-selection")?.hidden).toBe(true);
    const boxes = pane.controls?.querySelectorAll('.canvas-layer-settings input[type="text"]');
    const labels = [...(boxes ?? [])].map((input) => input.getAttribute("aria-label"));
    expect(labels).toEqual(["Opacity", "Stop opacity", "Stop position"]);
    row(menu(deps, picker(pane, "Type")), "Radial").run();
    expect(saved()).toContain('data-gradient="radial 0 50 100 50,');

    press(pane, 200, 100, stageOf(pane)?.querySelector('li[data-type="shape"]') ?? null);
    moveTo(210, 100);
    letGo(pane, 210, 100);
    expect(pane.layers.element.querySelector('.canvas-layer-row[aria-selected="true"]')?.textContent).toContain("Card");
    expect(parseCanvasFile(saved() ?? "")?.layers[1]).toMatchObject({ x: 110 });
  });

  it("follows an infinite canvas's size and adds nothing to it", async () => {
    const card = { ...CARD, x: 0, y: 0 };
    const { width, height } = card;
    const html = newCanvasHtml({ width, height, infinite: true, layers: [card] }, PATH);
    const { open, pane, saved, stage } = setup(html, BOTH);
    await open();
    pane.pickTool("gradient");
    drag(pane, [0, 0], [400, 0]);
    const read = () => parseCanvasFile(saved() ?? "");
    expect(read()?.layers[0]).toMatchObject({ kind: "gradient", gradient: { to: { x: 200, y: 0 } } });
    expect(read()).toMatchObject({ width: 200, height: 100 });

    // Stretched over a layer dragged past the edge, before the canvas grows.
    pane.pickTool("move");
    press(pane, 50, 50, stageOf(pane)?.querySelector('li[data-type="shape"]') ?? null);
    moveTo(50, 90);
    expect(stage()[0].querySelector("svg")?.getAttribute("height")).toBe("140");
    letGo(pane, 50, 50);
  });

  it("adds nothing to a canvas that can't change, its button off", async () => {
    const newer = newCanvasHtml({ ...SIZE, layers: [CARD] }, PATH).replace(
      'data-format-version="0.5"',
      'data-format-version="2.0"',
    );
    const { open, pane, deps } = setup(newer, BOTH);
    await open();
    pane.pickTool("gradient");
    const button = (pane.toolbarBelow as HTMLElement).querySelector<HTMLButtonElement>('button[data-tool="gradient"]');
    expect(button?.disabled).toBe(true);
    drag(pane, [20, 20], [80, 80]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });
});

describe("a shape layer's settings", () => {
  const STAR: CanvasShapeLayer = {
    kind: "shape",
    name: "Badge",
    shape: "star",
    x: 10,
    y: 20,
    width: 100,
    height: 50,
    color: "#c0392b",
    opacity: 1,
  };
  const CARD: CanvasShapeLayer = { ...STAR, name: "Card", shape: "rectangle", cornerRadii: [8, 8, 8, 8] };
  const opened = async (layers: CanvasLayer[]) => {
    const setUp = setup(newCanvasHtml({ width: 400, height: 200, layers }, PATH), BOTH);
    await setUp.open();
    return setUp;
  };
  const boxes = (pane: CanvasPane) =>
    Object.fromEntries(
      [
        ...(pane.controls?.querySelectorAll<HTMLInputElement>(".canvas-layer-settings-body input[type=text]") ?? []),
      ].map((each) => [each.getAttribute("aria-label"), each.value]),
    );
  // The four radius boxes, clockwise from the top left as the file has them.
  const corners = (...radii: number[]) =>
    Object.fromEntries(
      ["Top left", "Top right", "Bottom right", "Bottom left"].map((corner, i) => [
        `${corner} radius`,
        `${radii[i]} px`,
      ]),
    );
  const cornerLink = (pane: CanvasPane) =>
    pane.controls?.querySelector<HTMLButtonElement>('button[aria-label="Link the corners"]');
  const swatch = (pane: CanvasPane) =>
    pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .canvas-text-swatch");
  const first = (saved: string | undefined) => parseCanvasFile(saved ?? "")?.layers[0];

  it("shows its box, rotation and what its own shape sets, at their defaults when unwritten", async () => {
    const { pane, info } = await opened([STAR, CARD]);
    const shared = {
      "Stroke width": "3 px",
      X: "10",
      Y: "20",
      "Layer width (px)": "100",
      "Layer height (px)": "50",
      Rotation: "0°",
    };
    expect(pane.controls?.querySelector(".canvas-place-fields .canvas-slider-reset")).toBeNull();
    expect(boxes(pane)).toEqual({ ...shared, Points: "5", "Inner radius": "38%", "Corner radius": "0 px" });
    pressRow(pane, 1);
    expect(boxes(pane)).toEqual({ ...shared, ...corners(8, 8, 8, 8) });
    // The link stands among the boxes it ties, for Tab as on screen.
    expect(cornerLink(pane)?.previousElementSibling?.getAttribute("data-corner")).toBe("top-left");
    expect(cornerLink(pane)?.nextElementSibling?.getAttribute("data-corner")).toBe("top-right");
    expect(info()).toContainEqual(["Layers", "0 images, 2 shapes"]);
  });

  it("saves a setting, and leaves one put back to its default out of the file", async () => {
    const { pane, saved, stage } = await opened([STAR]);
    enterNumber(pane, "Points", "8");
    expect(saved()).toContain('data-points="8"');
    expect(stage()[0].querySelector("path")?.getAttribute("d")?.split("L")).toHaveLength(16);
    enterNumber(pane, "Points", "5");
    expect(saved()).not.toContain("data-points");
    enterNumber(pane, "Points", "500");
    expect(saved()).toContain('data-points="100"');
  });

  it("draws a shape's thumbnail within the canvas's miniature, however thin that is", async () => {
    const thumb = async (width: number, height: number) => {
      const setUp = setup(newCanvasHtml({ width, height, layers: [{ ...STAR, height: 100 }] }, PATH), BOTH);
      await setUp.open();
      const svg = setUp.pane.layers.element.querySelector(".canvas-layer-thumb.shape svg");
      return Number(svg?.getAttribute("height"));
    };
    expect(await thumb(300, 200)).toBe(18);
    // 34 × 8.5 pixels, 1 of them left above and below.
    expect(await thumb(400, 100)).toBeCloseTo(6.5);
  });

  it("rounds a star, a triangle and a polygon by one radius, with no link", async () => {
    const { pane, saved, stage } = await opened([
      STAR,
      { ...STAR, name: "Play", shape: "triangle" as const },
      { ...STAR, name: "Sign", shape: "polygon" as const },
    ]);
    for (const [row, corners] of [
      [0, 10],
      [1, 3],
      [2, 6],
    ]) {
      pressRow(pane, row);
      expect(cornerLink(pane)).toBeNull();
      enterNumber(pane, "Corner radius", "2");
      expect(stage()[row].querySelector("path")?.getAttribute("d")?.match(/A2 2/g)).toHaveLength(corners);
    }
    expect(saved()?.match(/data-corner-radius="2"/g)).toHaveLength(3);
    enterNumber(pane, "Corner radius", "0");
    expect(saved()?.match(/data-corner-radius="2"/g)).toHaveLength(2);
  });

  it("scales corner tracks to the shorter side while still accepting a larger radius by typing", async () => {
    const { pane, saved, deps } = await opened([CARD]);
    const tracks = () => [
      ...(pane.controls?.querySelectorAll<HTMLInputElement>(".canvas-corner-fields input[type=range]") ?? []),
    ];
    const [first] = tracks();
    expect(first.max).toBe("25");
    first.value = "20";
    first.dispatchEvent(new Event("input"));
    expect(tracks().map((track) => track.value)).toEqual(["20", "20", "20", "20"]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    first.dispatchEvent(new Event("change"));
    expect(saved()).toContain('data-corner-radius="20"');
    enterNumber(pane, "Layer height (px)", "80");
    expect(tracks()[0].max).toBe("40");
    enterNumber(pane, "Top left radius", "60");
    expect(tracks()[0].value).toBe("40");
    expect(boxes(pane)).toMatchObject(corners(60, 60, 60, 60));
  });

  it("sets all four of a rectangle's corners while they are linked, and one alone while they aren't", async () => {
    const { pane, saved } = await opened([CARD]);
    expect(cornerLink(pane)?.getAttribute("aria-pressed")).toBe("true");
    enterNumber(pane, "Bottom left radius", "12");
    expect(saved()).toContain('data-corner-radius="12"');
    cornerLink(pane)?.click();
    expect(cornerLink(pane)?.getAttribute("aria-pressed")).toBe("false");
    enterNumber(pane, "Bottom left radius", "4");
    enterNumber(pane, "Top right radius", "0");
    expect(saved()).toContain('data-corner-radius="12 0 12 4"');
    expect(boxes(pane)).toMatchObject(corners(12, 0, 12, 4));
    // Linking keeps them until the next edit, which sets them all.
    cornerLink(pane)?.click();
    expect(first(saved())).toMatchObject({ cornerRadii: [12, 0, 12, 4] });
    enterNumber(pane, "Top left radius", "0");
    expect(saved()).not.toContain("data-corner-radius");
  });

  it("opens a rectangle whose corners differ with them unlinked, and one whose corners match with them linked", async () => {
    const tab: CanvasShapeLayer = { ...CARD, name: "Tab", cornerRadii: [8, 8, 0, 0] };
    const { pane } = await opened([tab, CARD]);
    expect(boxes(pane)).toMatchObject(corners(8, 8, 0, 0));
    expect(cornerLink(pane)?.getAttribute("aria-pressed")).toBe("false");
    pressRow(pane, 1);
    expect(cornerLink(pane)?.getAttribute("aria-pressed")).toBe("true");
  });

  it("draws linked corners together as one is stepped, and puts all of them back on Escape", async () => {
    const { pane, stage, deps } = await opened([CARD]);
    const box = pane.controls?.querySelector<HTMLInputElement>('input[aria-label="Top left radius"]');
    const press = (key: string) => box?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    press("ArrowUp");
    expect(boxes(pane)).toMatchObject(corners(9, 9, 9, 9));
    expect(stage()[0].querySelector("path")?.getAttribute("d")).toContain("A9 9");
    press("Escape");
    expect(boxes(pane)).toMatchObject(corners(8, 8, 8, 8));
    expect(stage()[0].querySelector("path")?.getAttribute("d")).toContain("A8 8");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    press("ArrowUp");
    press("Enter");
    expect(boxes(pane)).toMatchObject(corners(9, 9, 9, 9));
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
  });

  it("keeps its proportions as a side changes while the ratio is locked", async () => {
    const { pane, saved } = await opened([STAR]);
    enterNumber(pane, "Layer width (px)", "200");
    expect(first(saved())).toMatchObject({ width: 200, height: 100 });
    const lock = () => pane.controls?.querySelector<HTMLButtonElement>(".canvas-lock");
    lock()?.click();
    expect(lock()?.getAttribute("aria-pressed")).toBe("false");
    enterNumber(pane, "Layer height (px)", "30");
    expect(first(saved())).toMatchObject({ width: 200, height: 30 });
    lock()?.click();
  });

  it("takes no color, for an outline alone, and shows it as an empty swatch", async () => {
    const { pane, saved, stage } = await opened([
      { ...STAR, stroke: { width: 3, color: "#112233", position: "center" } },
    ]);
    expect(swatch(pane)?.getAttribute("aria-label")).toBe("Shape color: #c0392b");
    swatch(pane)?.click();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="No color"]')?.click();
    expect(saved()).toContain('data-color="none"');
    expect(swatch(pane)?.querySelector(".is-empty")).not.toBeNull();
    expect(stage()[0].querySelectorAll("path")).toHaveLength(1);
    expect(pane.layers.element.querySelector(".canvas-layer-thumb.shape.outlined svg")).not.toBeNull();
    swatch(pane)?.click();
    typeHex("#00ff00", true);
    expect(saved()).toContain('data-color="#00ff00"');
  });

  it("fills with a color or a gradient, whose stops show only while it has one", async () => {
    const { pane, deps, saved, stage } = await opened([STAR]);
    const editor = () => pane.controls?.querySelector(".canvas-gradient");
    const rows = () => menu(deps, picker(pane, "Fill"));
    expect(picker(pane, "Fill").getAttribute("aria-label")).toBe("Fill: Solid");
    expect([swatch(pane)?.hidden, editor()]).toEqual([false, null]);

    // Looked at, it draws and saves nothing.
    row(rows(), "Radial").preview?.show();
    expect(stage()[0].querySelector("radialGradient")).not.toBeNull();
    row(rows(), "Radial").preview?.end();
    expect(stage()[0].querySelector("radialGradient")).toBeNull();
    expect(deps.scheduleSave).not.toHaveBeenCalled();

    row(rows(), "Linear").run();
    expect(saved()).toContain('data-gradient="linear 50 0 50 100, #c0392b 1 0, #c0392b 0 100"');
    expect(saved()).toContain('data-color="#c0392b"');
    expect([swatch(pane)?.hidden, editor()?.querySelectorAll('[role="slider"]').length]).toEqual([true, 2]);
    enterNumber(pane, "Stop opacity", "50");
    expect(saved()).toContain("#c0392b 0.5 0, #c0392b 0 100");
    // The tool draws the type picked here.
    row(rows(), "Radial").run();
    expect(saved()).toContain('data-gradient="radial 50 50 100 50, #c0392b 0.5 0, #c0392b 0 100"');
    pane.pickTool("gradient");
    expect(stage()).toHaveLength(1);
    expect(pane.toolbarBelow?.querySelector('[data-tool="gradient"]')?.getAttribute("aria-label")).toBe(
      "Radial gradient tool",
    );

    row(rows(), "Solid").run();
    expect(saved()).not.toContain("data-gradient");
    expect([swatch(pane)?.hidden, editor()]).toEqual([false, null]);
  });

  it("picks its layer's row as the tool pulls its line, an effect of the layer used before", async () => {
    const gradient = { ...gradientAs("linear"), from: { x: 0, y: 50 }, to: { x: 100, y: 50 } };
    const setUp = await opened([{ ...STAR, gradient, shadow: SHADOW }]);
    const { pane } = setUp;
    pressRow(pane, 0);
    pane.pickTool("gradient");
    pressSetting(numberField(pane, "Shadow distance"));
    expect(selectedRow(setUp)).toBeUndefined();
    pane.element.querySelector('.canvas-gradient-line [data-end="to"]')?.dispatchEvent(at("pointerdown", 100, 50));
    moveTo(80, 60);
    letGo(pane, 80, 60);
    expect(selectedRow(setUp)).toBe(STAR.name);
  });

  const strokeRow = (pane: CanvasPane) => {
    const row = pane.controls?.querySelector<HTMLElement>(".canvas-layer-settings-body .canvas-effect-stroke");
    if (!row) throw new Error("no stroke row");
    const [color, ...rest] = [...row.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")];
    return { color, rest };
  };
  const NO_COLOR = '.color-picker-swatch[aria-label="No color"]';

  it("strokes from its own settings: a color starts one, no color takes it away", async () => {
    const { pane, deps, saved, stage } = await opened([STAR]);
    const paths = () => [...stage()[0].querySelectorAll("path")].map((path) => path.getAttribute("stroke"));
    expect(strokeRow(pane).color.getAttribute("aria-label")).toBe("Stroke color: none");
    expect(strokeRow(pane).color.disabled).toBe(false);
    expect(strokeRow(pane).rest.map((each) => each.disabled)).toEqual([true, true, true, true, true]);

    // Looked at, it draws and saves nothing.
    strokeRow(pane).color.click();
    typeHex("#112233");
    expect(paths()).toContain("#112233");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    typeHex("#112233", true);
    expect(saved()).toContain('data-stroke="3 #112233 outside"');
    expect(strokeRow(pane).rest.some((each) => each.disabled)).toBe(false);

    enterNumber(pane, "Stroke width", "8");
    pane.controls?.querySelector<HTMLButtonElement>('[aria-label="Inside"]')?.click();
    expect(saved()).toContain('data-stroke="8 #112233 inside"');
    expect(saved()).toContain('data-color="#c0392b"');

    strokeRow(pane).color.click();
    document.querySelector<HTMLButtonElement>(NO_COLOR)?.click();
    expect(saved()).not.toContain("data-stroke");
    expect(paths()).toEqual([null]);
    expect(strokeRow(pane).color.querySelector(".is-empty")).not.toBeNull();
    pane.keyEdit("undo");
    expect(strokeRow(pane).color.getAttribute("aria-label")).toBe("Stroke color: #112233");
  });

  it("holds its stroke among its settings alone, never its effects", async () => {
    const stroke = { width: 3, color: "#112233", position: "center" } as const;
    const shadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5, hidden: true };
    const { pane, deps } = await opened([
      { ...STAR, stroke },
      { ...CARD, stroke, shadow },
    ]);
    const list = (selector: string) => [...pane.layers.element.querySelectorAll<HTMLElement>(selector)];
    expect(list(".canvas-layer-part-name").map((name) => name.textContent)).toEqual(["Shadow"]);
    // Faint with the effect it lists off, though the stroke draws.
    expect(list(".canvas-layer-fx").map((mark) => [mark.dataset.tooltip, mark.classList.contains("off")])).toEqual([
      ["Shadow", true],
    ]);
    list(".canvas-layer-row")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const rows: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    expect(row(rows, "Add Effect").submenu?.map(({ label }) => label)).toEqual([
      "3D",
      "Blur",
      "Inner glow",
      "Outer glow",
      "Shadow",
    ]);
  });

  it("shows a stroke switched off in the file as none, and starts a new one for a color", async () => {
    const stroke = { width: 9, color: "#112233", position: "inside", hidden: true } as const;
    const { pane, saved, deps } = await opened([{ ...STAR, stroke }]);
    expect(strokeRow(pane).color.getAttribute("aria-label")).toBe("Stroke color: none");
    expect(boxes(pane)).toMatchObject({ "Stroke width": "3 px" });
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    strokeRow(pane).color.click();
    typeHex("#00ff00", true);
    expect(saved()).toContain('data-stroke="3 #00ff00 outside"');
  });

  it("holds a locked shape as it is", async () => {
    const { pane } = await opened([{ ...STAR, locked: true, gradient: gradientAs("linear", STAR) }]);
    const controls = pane.controls?.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      ".canvas-layer-settings-body :is(input, button)",
    );
    expect(controls?.length).toBeGreaterThan(5);
    for (const control of controls ?? []) expect(control.disabled).toBe(true);
  });

  it("scales from a corner in its proportions, and stretches with Shift", async () => {
    const { pane, saved } = await opened([STAR]);
    const drag = (x: number, y: number, shiftKey: boolean) => {
      const start = { pointerId: 1, bubbles: true, button: 0, clientX: 0, clientY: 0 };
      pane.element.querySelector(".canvas-handle.bottom-right")?.dispatchEvent(new PointerEvent("pointerdown", start));
      window.dispatchEvent(new PointerEvent("pointermove", { ...start, clientX: x, clientY: y, shiftKey }));
      window.dispatchEvent(new PointerEvent("pointerup", start));
    };
    drag(100, 0, false);
    expect(first(saved())).toMatchObject({ x: 10, y: 20, width: 200, height: 100 });
    drag(20, -40, true);
    expect(first(saved())).toMatchObject({ x: 10, y: 20, width: 220, height: 60 });
  });
});

describe("a line", () => {
  const LINE: CanvasShapeLayer = {
    kind: "shape",
    name: "Line",
    shape: "line",
    x: 100,
    y: 50,
    width: 200,
    height: 1,
    color: "#c0392b",
    opacity: 1,
  };
  const opened = async (layers: CanvasLayer[]) => {
    const setUp = setup(newCanvasHtml({ ...SIZE, layers }, PATH), BOTH);
    await setUp.open();
    return setUp;
  };
  const press = (target: Element | null | undefined, x: number, y: number) =>
    target?.dispatchEvent(at("pointerdown", x, y));
  const drag = (pane: CanvasPane, target: Element | null | undefined, ...points: [number, number][]) => {
    press(target, ...points[0]);
    for (const [x, y] of points.slice(1)) moveTo(x, y);
    letGo(pane, ...(points.at(-1) as [number, number]));
  };
  const handles = (pane: CanvasPane) =>
    [...pane.element.querySelectorAll<HTMLElement>(".canvas-selection .canvas-handle")].filter((each) => !each.hidden);
  const end = (pane: CanvasPane, name: "from" | "to") =>
    handles(pane).find((each) => each.dataset.end === name) as HTMLElement;
  const first = (saved: string | undefined) => layersIn(saved)[0] as CanvasShapeLayer;
  const box = (pane: CanvasPane, name: string) =>
    pane.controls?.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`);

  it("is drawn from press to release, saying its length and angle, and placed level by a click", async () => {
    const { pane, stage, group, saved } = await opened([UNDER]);
    pane.pickTool("shape", "line");
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to draw a line, or click to place one");
    press(stageOf(pane), 130, 40);
    moveTo(100, 80);
    expect(stage()[0].querySelector("path")).not.toBeNull();
    expect(group.reportReadout).toHaveBeenLastCalledWith("50 px · 127°");
    moveTo(90, 42, { shiftKey: true });
    letGo(pane, 90, 42);
    expect(first(saved())).toMatchObject({ name: "Line", shape: "line", x: 90, y: 40, width: 40, height: 1 });
    expect(first(saved())).toMatchObject({ direction: "left", color: "#000000" });
    expect(stageOf(pane)?.dataset.tool).toBe("move");

    pane.pickTool("shape");
    press(stageOf(pane), 200, 100);
    letGo(pane, 200, 100);
    expect(first(saved())).toMatchObject({ name: "Line 2", x: 175, y: 100, width: 50, height: 1 });
    expect(first(saved())).not.toHaveProperty("direction");
  });

  it("has a handle at each end alone, which pulls that end and leaves the other", async () => {
    const { pane, group, deps, saved } = await opened([LINE]);
    expect(handles(pane).map((each) => each.dataset.end)).toEqual(["from", "to"]);
    press(end(pane, "to"), 300, 50);
    moveTo(300, 150);
    expect(group.reportReadout).toHaveBeenLastCalledWith("224 px · 27°");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    letGo(pane, 300, 150);
    expect(first(saved())).toMatchObject({ x: 100, y: 50, width: 200, height: 100, direction: "down-right" });
    drag(pane, end(pane, "from"), [100, 50], [350, 160]);
    expect(first(saved())).toMatchObject({ x: 300, y: 150, width: 50, height: 10, direction: "up-left" });
    pane.keyEdit("undo");
    expect([box(pane, "Start X")?.value, box(pane, "Start Y")?.value]).toEqual(["100", "50"]);
  });

  it("puts a pulled end back when the pointer is lost", async () => {
    const { pane, deps, stage } = await opened([LINE]);
    const drawn = stage()[0].outerHTML;
    press(end(pane, "to"), 300, 50);
    moveTo(300, 150);
    window.dispatchEvent(at("pointercancel", 300, 150));
    expect(stage()[0].outerHTML).toBe(drawn);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("takes a press close by, on bare stage too, which moves it whole and keeps the pan from starting", async () => {
    const { pane, saved } = await opened([{ ...LINE, thickness: 1 }]);
    const stage = stageOf(pane);
    press(stage, 200, 60);
    expect(stage?.classList.contains("nopan")).toBe(false);
    moveTo(220, 90);
    letGo(pane, 220, 90);
    expect(saved()).toBeUndefined();
    press(stage, 200, 55);
    expect(stage?.classList.contains("nopan")).toBe(true);
    moveTo(220, 85);
    letGo(pane, 220, 85);
    expect(first(saved())).toMatchObject({ x: 120, y: 80, width: 200, height: 1 });
  });

  it("is picked by a click near it, not in the rest of its box", async () => {
    const slanted = { ...LINE, height: 100, direction: "down-right" } as const;
    const { pane } = await opened([slanted]);
    const outline = pane.element.querySelector<HTMLElement>(".canvas-selection");
    const click = (x: number, y: number) => {
      press(stageOf(pane), x, y);
      letGo(pane, x, y);
    };
    click(290, 55);
    expect(outline?.hidden).toBe(true);
    click(203, 100);
    expect(outline?.hidden).toBe(false);
    expect(handles(pane)).toHaveLength(2);
  });

  it("sets its thickness, style and each end in the Controls tab, a default left out of the file", async () => {
    const { pane, deps, saved } = await opened([LINE]);
    expect(heading(pane)).toBe("Shape");
    const inputs = [...(pane.controls?.querySelectorAll(".canvas-layer-settings-body input[type=text]") ?? [])];
    expect(inputs.map((each) => each.getAttribute("aria-label"))).toEqual([
      "Stroke width",
      "Thickness",
      "Start X",
      "Start Y",
      "End X",
      "End Y",
      "Arrowhead size",
    ]);
    const pick = (name: string, label: string) => {
      const buttons = [...(pane.controls?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      buttons.find((each) => each.getAttribute("aria-label")?.startsWith(name))?.click();
      const menu = deps.contextMenu.open.mock.calls.at(-1)?.[0] as { items: MenuItem[] };
      menu.items.find((item) => item.label === label)?.run?.({} as never, undefined);
    };
    enterNumber(pane, "Thickness", "12");
    expect(box(pane, "Arrowhead size")?.disabled).toBe(true);
    pick("End arrowhead", "Triangle");
    expect(box(pane, "Arrowhead size")?.disabled).toBe(false);
    enterNumber(pane, "Arrowhead size", "150");
    pane.controls?.querySelector<HTMLButtonElement>('button[aria-label="Dashed"]')?.click();
    enterNumber(pane, "End Y", "90");
    expect(first(saved())).toMatchObject({
      ...{ x: 100, y: 50, width: 200, height: 40, direction: "down-right" },
      ...{ thickness: 12, lineStyle: "dashed", arrowheads: { start: "none", end: "triangle", size: 150 } },
    });
    enterNumber(pane, "Thickness", "4");
    enterNumber(pane, "Arrowhead size", "100");
    pick("End arrowhead", "None");
    pane.controls?.querySelector<HTMLButtonElement>('button[aria-label="Solid"]')?.click();
    enterNumber(pane, "End Y", "50");
    expect(saved()).not.toMatch(/data-(direction|thickness|line-style|arrowheads)/);
  });

  it("starts like the last line restyled, whether dragged or clicked, here or on another canvas", async () => {
    const stroke = { width: 2, color: "#ffffff", position: "outside" } as const;
    const { pane, deps, stage, saved } = await opened([{ ...LINE, stroke }]);
    enterNumber(pane, "Thickness", "6");
    pane.controls?.querySelector<HTMLButtonElement>('button[aria-label="Dotted"]')?.click();
    const look = { color: "#c0392b", thickness: 6, lineStyle: "dotted", stroke };
    expect(first(saved())).toMatchObject(look);

    pane.pickTool("shape", "line");
    press(stageOf(pane), 100, 120);
    moveTo(160, 120);
    const dots = stage()[0].querySelector('path[fill="#c0392b"]');
    expect(dots?.getAttribute("d")?.match(/M/g)?.length).toBeGreaterThan(2);
    letGo(pane, 160, 120);
    expect(first(saved())).toMatchObject({ ...look, name: "Line 2", x: 100, y: 120, width: 60 });

    const other = setup(newCanvasHtml({ ...SIZE, layers: [UNDER] }, PATH), BOTH);
    await other.open();
    other.deps.lastLine.set(deps.lastLine.get());
    other.pane.pickTool("shape", "line");
    press(stageOf(other.pane), 200, 100);
    letGo(other.pane, 200, 100);
    expect(first(other.saved())).toMatchObject({ ...look, name: "Line", width: 50 });
    other.pane.pickTool("shape", "rectangle");
    press(stageOf(other.pane), 200, 100);
    letGo(other.pane, 200, 100);
    expect(first(other.saved())).toMatchObject({ shape: "rectangle", color: "#000000" });
    expect(first(other.saved())).not.toHaveProperty("stroke");
  });

  it("forgets a look that was undone, and takes none from a line that only moved", async () => {
    const { pane, deps, saved } = await opened([LINE, { ...LINE, name: "Low", y: 150, thickness: 9 }]);
    const thickness = () => {
      pane.pickTool("shape", "line");
      press(stageOf(pane), 200, 100);
      letGo(pane, 200, 100);
      const drawn = first(saved()).thickness;
      pane.keyEdit("undo");
      return drawn;
    };
    enterNumber(pane, "Thickness", "6");
    expect(thickness()).toBe(6);
    pane.keyEdit("undo");
    expect(thickness()).toBeUndefined();
    pane.keyEdit("redo");
    pressRow(pane, 1);
    enterNumber(pane, "End Y", "170");
    expect(deps.lastLine.get()).not.toContain('data-thickness="9"');
  });

  it("holds a locked one as it is, with no handles", async () => {
    const { pane } = await opened([{ ...LINE, locked: true }]);
    expect(handles(pane)).toEqual([]);
    const controls = pane.controls?.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      ".canvas-layer-settings-body :is(input, button)",
    );
    expect(controls?.length).toBeGreaterThan(10);
    for (const control of controls ?? []) expect(control.disabled).toBe(true);
  });

  it("draws its thumbnail as thick as any, within its square", async () => {
    const { pane } = await opened([{ ...LINE, thickness: 1, lineStyle: "dotted" as const }]);
    const paths = pane.layers.element.querySelectorAll(".canvas-layer-thumb.shape svg path");
    expect(paths).toHaveLength(1);
    expect(paths[0].getAttribute("d")?.match(/M/g)).toHaveLength(1);
  });
});

describe("a path", () => {
  const PATH_LAYER: CanvasShapeLayer = {
    kind: "shape",
    name: "Path",
    shape: "path",
    x: 100,
    y: 50,
    width: 200,
    height: 100,
    color: "none",
    opacity: 1,
    path: "M0 0 L100 0 L100 100 Z",
    stroke: { width: 4, color: "#ff0000", position: "center" },
  };
  const opened = async (layers: CanvasLayer[], size: { width: number; height: number; infinite?: boolean } = SIZE) => {
    const setUp = setup(newCanvasHtml({ ...size, layers }, PATH), BOTH);
    await setUp.open();
    return setUp;
  };
  const press = (pane: CanvasPane, x: number, y: number, more?: PointerEventInit) => {
    stageOf(pane)?.dispatchEvent(at("pointermove", x, y, more));
    stageOf(pane)?.dispatchEvent(at("pointerdown", x, y, more));
  };
  const click = (pane: CanvasPane, x: number, y: number, more?: PointerEventInit) => {
    press(pane, x, y, more);
    letGo(pane, x, y);
  };
  const drag = (pane: CanvasPane, ...points: [number, number][]) => {
    press(pane, ...points[0]);
    for (const [x, y] of points.slice(1)) moveTo(x, y);
    letGo(pane, ...(points.at(-1) as [number, number]));
  };
  const key = (pane: CanvasPane, name: string) =>
    stageOf(pane)?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  const first = (saved: string | undefined) => layersIn(saved)[0] as CanvasShapeLayer;
  const button = (pane: CanvasPane, name: string) =>
    [...(pane.controls?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (each) => (each.getAttribute("aria-label") ?? each.textContent) === name,
    ) as HTMLButtonElement;

  it("is drawn above the selected layer with a stroke and no color, the Pen staying picked", async () => {
    const { pane, stage, group, deps, saved } = await opened([UNDER]);
    pane.pickTool("pen");
    click(pane, 20, 30);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    press(pane, 120, 30);
    // Drawn while the press is held, and kept as it lifts.
    expect(stage()).toHaveLength(2);
    expect(stage()[0].querySelector("path")?.getAttribute("d")).toBe("M0 0L100 0");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    letGo(pane, 120, 30);
    expect(first(saved())).toMatchObject({
      ...{ name: "Path", shape: "path", x: 20, y: 30, width: 100, height: 1, path: "M0 0 L100 0", color: "none" },
      stroke: { width: 3, color: "#000000", position: "center" },
    });
    drag(pane, [120, 130], [80, 130]);
    click(pane, 20, 30);
    expect(first(saved())).toMatchObject({ x: 20, y: 30, width: 118 });
    expect(first(saved()).path).toMatch(/^M0 0 L.* C.* Z$/);
    expect(layersIn(saved())).toHaveLength(2);
    expect(stageOf(pane)?.dataset.tool).toBe("pen");
    expect(group.reportReadout).toHaveBeenLastCalledWith("Click to delete the point, or drag to move it");
    click(pane, 200, 200);
    click(pane, 250, 200);
    expect(layersIn(saved()).map(({ name }) => name)).toEqual(["Path 2", "Path", UNDER.name]);
  });

  it("starts like the last path restyled, here or on another canvas, and like the one before once that is undone", async () => {
    const { pane, deps, stage, saved } = await opened([PATH_LAYER]);
    enterNumber(pane, "Stroke width", "9");
    pane.controls?.querySelector<HTMLButtonElement>('[aria-label="Shape color: none"]')?.click();
    typeHex("#00ff00", true);
    const look = { color: "#00ff00", stroke: { width: 9, color: "#ff0000", position: "center" } };
    const drawn = (on: Pick<SetUp, "pane" | "saved">) => {
      on.pane.pickTool("pen");
      click(on.pane, 20, 200);
      click(on.pane, 60, 200);
      key(on.pane, "Enter");
      return first(on.saved());
    };
    pane.pickTool("pen");
    click(pane, 20, 170);
    press(pane, 60, 170);
    expect(stage()[0].querySelector('path[stroke="#ff0000"]')).not.toBeNull();
    letGo(pane, 60, 170);
    key(pane, "Enter");
    expect(first(saved())).toMatchObject({ ...look, name: "Path 2", opacity: 1, width: 40 });

    const other = await opened([UNDER]);
    other.deps.lastPath.set(deps.lastPath.get());
    expect(drawn(other)).toMatchObject({ ...look, name: "Path" });
    enterNumber(other.pane, "Stroke width", "2");
    expect(drawn(other)).toMatchObject({ stroke: { width: 2 } });
    // The path just drawn, then the stroke's width.
    for (let step = 0; step < 2; step++) other.pane.keyEdit("undo");
    expect(drawn(other)).toMatchObject(look);
  });

  it("takes no look from a path whose points moved, nor one that draws nothing", async () => {
    const { pane, deps } = await opened([PATH_LAYER]);
    pane.pickTool("pen");
    drag(pane, [100, 50], [90, 40]);
    enterNumber(pane, "Layer width (px)", "300");
    pane.controls?.querySelector<HTMLButtonElement>('[aria-label="Stroke color: #ff0000"]')?.click();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="No color"]')?.click();
    expect(deps.scheduleSave).toHaveBeenCalledTimes(3);
    expect(deps.lastPath.get()).toBe("");
  });

  it("is undone and redone point by point, and drawn on after either", async () => {
    const { pane, saved } = await opened([UNDER]);
    pane.pickTool("pen");
    for (const [x, y] of [
      [20, 20],
      [60, 20],
      [60, 60],
    ])
      click(pane, x, y);
    pane.keyEdit("undo");
    expect(first(saved()).path).toBe("M0 0 L100 0");
    pane.keyEdit("undo");
    expect(layersIn(saved())).toHaveLength(1);
    pane.keyEdit("redo");
    expect(first(saved()).path).toBe("M0 0 L100 0");
    click(pane, 20, 60);
    expect(first(saved())).toMatchObject({ width: 40, height: 40, path: "M0 0 L100 0 L0 100" });
  });

  it("ends with Enter, and drops its first point with Escape or another tool", async () => {
    const { pane, group, saved, deps } = await opened([UNDER]);
    pane.pickTool("pen");
    click(pane, 20, 20);
    pane.pickTool("move");
    pane.pickTool("pen");
    click(pane, 60, 20);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    click(pane, 90, 20);
    expect(first(saved())).toMatchObject({ x: 60, width: 30 });
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag for a curve from this point");
    key(pane, "Enter");
    moveTo(200, 200);
    click(pane, 200, 200);
    click(pane, 200, 240);
    expect(layersIn(saved())).toHaveLength(3);
  });

  it("opens its points by a double-click with Move, on its line and not in its empty box", async () => {
    const { pane } = await opened([PATH_LAYER]);
    const twice = (x: number, y: number) => {
      click(pane, x, y);
      stageOf(pane)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: x, clientY: y }));
    };
    twice(110, 140);
    expect(stageOf(pane)?.dataset.tool).toBe("move");
    twice(200, 51);
    expect(stageOf(pane)?.dataset.tool).toBe("pen");
    expect(pane.element.querySelector(".canvas-pen-points")?.getAttribute("d")?.match(/M/g)).toHaveLength(3);
    expect(pane.element.querySelector<HTMLElement>(".canvas-selection")?.hidden).toBe(true);
  });

  it("moves one point of a turned path and leaves the others where they are drawn", async () => {
    const { pane, saved } = await opened([{ ...PATH_LAYER, path: "M0 0 L100 0 L100 100 L0 100 Z", rotation: 90 }]);
    pane.pickTool("pen");
    // Turned about 200, 100, its corners lie at 250, 0 and on around.
    drag(pane, [250, 200], [270, 220]);
    const places = lineOf(first(saved()) as PathLayer)?.points.map(({ x, y }) => [Math.round(x), Math.round(y)]);
    expect(places).toEqual([
      [250, 0],
      [270, 220],
      [150, 200],
      [150, 0],
    ]);
    expect(first(saved()).rotation).toBe(90);
  });

  it("sets its picked point and whether it closes, and offers no side for an open one's stroke", async () => {
    const { pane, saved } = await opened([PATH_LAYER]);
    const point = (axis: "X" | "Y") => numberField(pane, `Point ${axis}`) as HTMLInputElement;
    expect([point("X").disabled, button(pane, "Corner").disabled]).toEqual([true, true]);
    pane.pickTool("pen");
    drag(pane, [300, 50], [310, 60]);
    expect([point("X").value, point("Y").value]).toEqual(["310", "60"]);
    enterNumber(pane, "Point X", "300");
    enterNumber(pane, "Point Y", "50");
    expect(first(saved())).toMatchObject({ x: 100, y: 50, width: 200, height: 100, path: "M0 0 L100 0 L100 100 Z" });
    button(pane, "Mirrored").click();
    expect(button(pane, "Mirrored").getAttribute("aria-pressed")).toBe("true");
    expect(first(saved()).path).toMatch(/C.*C.*Z$/);
    button(pane, "Corner").click();
    expect(button(pane, "Outside").disabled).toBe(false);
    button(pane, "Open").click();
    expect(first(saved()).path).toBe("M0 0 L100 0 L100 100");
    expect([button(pane, "Outside").disabled, button(pane, "Mirrored").disabled]).toEqual([true, false]);
  });

  it("becomes a selection, one that goes around nothing excepted", async () => {
    const { pane, group } = await opened([PATH_LAYER]);
    button(pane, "Make Selection").click();
    expect(group.reportReadout.mock.lastCall?.[0]).toMatch(/^Selection 200 × 100 /);
    const straight = await opened([{ ...PATH_LAYER, height: 1, path: "M0 0 L100 0" }]);
    button(straight.pane, "Make Selection").click();
    expect(straight.group.reportReadout.mock.lastCall?.[0]).not.toContain("Selection");
  });

  it("loses its picked point to Delete before it goes itself", async () => {
    const { pane, saved } = await opened([PATH_LAYER, UNDER]);
    pane.pickTool("pen");
    drag(pane, [300, 50], [310, 50]);
    pane.keyEdit("delete");
    expect(first(saved()).path).toBe("M0 0 L100 100 Z");
    key(pane, "Escape");
    pane.keyEdit("delete");
    expect(layersIn(saved()).map(({ name }) => name)).toEqual([UNDER.name]);
  });

  it("keeps a mask where it lies as its points move", async () => {
    const mask = { src: "poster.canvas/mask.png", x: 100, y: 50, width: 200, height: 100 };
    const { pane, saved } = await opened([{ ...PATH_LAYER, mask }]);
    pane.pickTool("pen");
    drag(pane, [100, 50], [80, 20]);
    expect(first(saved())).toMatchObject({ x: 80, y: 20, mask });
  });

  it("redraws a solid path under its mask and undoes the point and picture together", async () => {
    const mask = { src: "poster.canvas/mask.png", x: 100, y: 50, width: 200, height: 100 };
    const extrusion = { ...EXTRUSION, box: { left: -10, top: -10, width: 220, height: 120 } };
    const { pane, saved, deps } = await opened([{ ...PATH_LAYER, mask, extrusion }]);
    pane.pickTool("pen");
    drag(pane, [100, 50], [80, 20]);
    await vi.waitFor(() => expect(deps.scheduleSave).toHaveBeenCalledTimes(1));
    const moved = first(saved());
    expect(moved).toMatchObject({ x: 80, y: 20, mask });
    expect(moved.extrusion?.snapshot).not.toBe(extrusion.snapshot);
    expect(moved.extrusion?.mark).not.toBe(extrusion.mark);
    expect(numberField(pane, "Point X")?.value).toBe("80");
    pane.keyEdit("undo");
    expect(first(saved())).toMatchObject({ ...PATH_LAYER, mask, extrusion });
    pane.keyEdit("redo");
    expect(first(saved())).toEqual(moved);
    expect(numberField(pane, "Point X")?.value).toBe("80");
  });

  it("is left alone while it is locked: a press draws another", async () => {
    const { pane, saved } = await opened([{ ...PATH_LAYER, locked: true }]);
    pane.pickTool("pen");
    expect(pane.element.querySelector(".canvas-pen-points")?.getAttribute("d")).toBe("");
    click(pane, 300, 50);
    click(pane, 320, 80);
    expect(layersIn(saved())).toHaveLength(2);
    expect(layersIn(saved())[1]).toMatchObject(PATH_LAYER);
  });

  it("follows a freehand drag, and evens the last one out again as Smoothing moves", async () => {
    const { pane, saved, deps } = await opened([UNDER]);
    pane.pickTool("pen", "freeform");
    press(pane, 20, 100);
    for (let x = 1; x <= 100; x++) moveTo(20 + x * 2, 100 + Math.round(20 * Math.sin(x / 6) + 2 * Math.sin(x * 2)));
    letGo(pane, 220, 100);
    const curves = () => first(saved()).path?.match(/C/g)?.length ?? 0;
    const before = curves();
    enterNumber(pane, "Smoothing", "0");
    expect(deps.pen.get()).toEqual({ smoothing: 0 });
    expect(curves()).toBeGreaterThan(before);
    pane.keyEdit("undo");
    expect(curves()).toBe(before);
  });

  it("grows an infinite canvas, and goes on where the pointer is", async () => {
    const { pane, saved } = await opened([{ ...UNDER, x: 0, y: 0 }], { ...SIZE, infinite: true });
    pane.pickTool("pen");
    click(pane, -50, -40);
    click(pane, -50, 60);
    const line = lineOf(first(saved()) as PathLayer);
    expect(line?.points).toHaveLength(2);
    expect(line?.points[1]).toMatchObject({ y: (line?.points[0].y ?? 0) + 100 });
    expect(pane.element.querySelector(".canvas-pen-line")?.getAttribute("d")).toContain("M-50 -40");
  });
});

describe("a canvas's Links tab", () => {
  const WARM_LUT = "/luts/warm.cube";
  const FONT = "/fonts/Title.woff2";
  const title: CanvasTextLayer = {
    ...TEXT_DEFAULTS,
    kind: "text",
    name: "Title",
    x: 0,
    y: 0,
    opacity: 1,
    text: "Hi",
    font: FONT,
  };
  const grade: CanvasAdjustmentLayer = { kind: "adjustment", name: "Grade", opacity: 1, filter: "lut", lut: WARM_LUT };
  const own = layer({ name: "Own", src: "poster.canvas/own.png" });
  const links = (pane: CanvasPane) =>
    [...(pane.links?.querySelectorAll(".inspector-section") ?? [])].map((section) => [
      section.querySelector(".inspector-section-title")?.textContent,
      ...[...section.querySelectorAll(".inspector-link-name")].map((name) => name.textContent),
    ]);
  const picked = (pane: CanvasPane) =>
    pane.layers.element.querySelector('[aria-selected="true"] .canvas-layer-name')?.textContent;
  const opened = async (layers: CanvasLayer[], images: Record<string, CanvasLayerImage> = BOTH) => {
    const canvas = setup(newCanvasHtml({ width: 100, height: 80, layers }, PATH), images, undefined, {
      fonts: { [FONT]: { path: "fonts/Title.woff2", version: "f1" } },
      luts: { [WARM_LUT]: { path: "luts/warm.cube", version: "l1" } },
    });
    await canvas.open();
    return canvas;
  };

  it("lists the images, fonts and LUT files outside the canvas, and what is missing", async () => {
    const { pane } = await opened([title, grade, TOP, own, layer({ name: "Gone", src: "art/gone.png" })], {
      ...BOTH,
      "poster.canvas/own.png": { path: "poster.canvas/own.png", version: "o1", owned: true },
    });
    expect(links(pane)).toEqual([
      ["Links to", "top", "Title.woff2", "warm"],
      ["Not found", "art/gone.png"],
    ]);
  });

  it("follows the layers, and keeps its rows through an edit that changes no link", async () => {
    const { pane } = await opened([TOP, UNDER]);
    const row = pane.links?.querySelector(".inspector-link");
    pressRow(pane, 0);
    pane.keyEdit("delete");
    expect(links(pane)).toEqual([["Links to", "under"]]);
    pane.keyEdit("undo");
    expect(links(pane)).toEqual([["Links to", "top", "under"]]);
    const kept = pane.links?.querySelector(".inspector-link");
    expect(kept).not.toBe(row);
    pane.addText();
    expect(pane.links?.querySelector(".inspector-link")).toBe(kept);
  });

  it("dims the tab with nothing to list, and empties once the canvas closes", async () => {
    const { pane } = await opened([TOP]);
    const list = pane.links as HTMLElement;
    expect(list.hasAttribute("data-empty")).toBe(false);
    pane.clearInput();
    expect(links(pane)).toEqual([]);
    expect(list.hasAttribute("data-empty")).toBe(true);
  });

  it("opens a file where the click asks, and the shared menu on a right-click", async () => {
    const { pane, deps } = await opened([TOP]);
    const row = pane.links?.querySelector<HTMLElement>("button.inspector-link");
    row?.click();
    expect(deps.openPath).toHaveBeenCalledWith("art/top.png", expect.objectContaining({ place: undefined }));
    row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(deps.contextMenu.open).toHaveBeenCalledWith(
      expect.objectContaining({ menu: LINKED_FILE_MENU, arg: { file: "art/top.png" } }),
    );
  });

  it("lists the notes linking to the canvas, once saves have landed, and opens one", async () => {
    const mention = { line: 3, text: "see [[poster]]", at: 6, length: 6 };
    const canvas = setup(newCanvasHtml({ width: 100, height: 80, layers: [TOP] }, PATH), BOTH);
    const { pane, deps } = canvas;
    deps.readBacklinks.mockImplementation(async () => [{ path: "notes/a.md", mentions: [mention] }]);
    await canvas.open();
    await vi.waitFor(() => expect(links(pane)).toContainEqual(["Backlinks", "a"]));
    expect(deps.flushAll).toHaveBeenCalledTimes(1);
    expect(deps.readBacklinks).toHaveBeenCalledWith(PATH);

    pane.spaceChanged?.();
    expect(deps.readBacklinks).toHaveBeenCalledTimes(2);
    expect(deps.flushAll).toHaveBeenCalledTimes(1);

    pane.links
      ?.querySelector('.inspector-link[data-tooltip="notes/a.md"]')
      ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(deps.contextMenu.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ menu: LINKED_FROM_MENU, arg: { file: "notes/a.md", target: PATH } }),
    );

    pane.links?.querySelector<HTMLElement>('.inspector-link[data-tooltip="notes/a.md"]')?.click();
    expect(deps.openPath).toHaveBeenCalledWith("notes/a.md", expect.objectContaining({ place: undefined }));
  });

  it("reveals the topmost layer using a file on the stage, opening the group it sits in", async () => {
    const sized = { ...UNDER, width: 20, height: 20 };
    const group: CanvasGroup = { kind: "group", name: "Group", opacity: 1, isolation: "isolate", layers: [sized] };
    const { pane } = await opened([TOP, group, { ...sized, name: "Lower" }]);
    const revealed = vi.fn();
    pane.layers.onReveal(revealed);
    pane.revealFile("art/under.png");
    expect(picked(pane)).toBe("Under");
    expect(revealed).not.toHaveBeenCalled();
  });

  it("reveals a layer the stage draws nothing of in the Layers list", async () => {
    const { pane, group } = await opened([TOP, grade, { ...UNDER, hidden: true }]);
    const revealed = vi.fn();
    const off = pane.layers.onReveal(revealed);
    pane.revealFile("luts/warm.cube");
    expect(picked(pane)).toBe("Grade");
    expect(revealed).toHaveBeenCalledTimes(1);
    pane.revealFile("art/under.png");
    expect(picked(pane)).toBe("Under");
    expect(revealed).toHaveBeenCalledTimes(2);
    expect(group.showControls).not.toHaveBeenCalled();
    off();
    pane.revealFile("luts/warm.cube");
    expect(revealed).toHaveBeenCalledTimes(2);
  });
});

describe("the paint tools", () => {
  const stroke = (pane: CanvasPane, points: [x: number, y: number][], more?: PointerEventInit) => {
    const [first, ...rest] = points;
    stageOf(pane)?.dispatchEvent(at("pointerdown", ...first, more));
    for (const point of rest) window.dispatchEvent(at("pointermove", ...point, more));
    window.dispatchEvent(at("pointerup", ...(points.at(-1) ?? first), more));
  };
  const opened = async (
    layers: CanvasLayer[] = [UNDER],
    tool: "brush" | "eraser" | "cloneStamp" = "brush",
    size = 20,
  ) => {
    const setUp = setup(newCanvasHtml({ ...SIZE, layers }, PATH), BOTH);
    setUp.deps.brushes.brush.set({ ...setUp.deps.brushes.brush.get(), size });
    setUp.deps.brushes.eraser.set({ ...setUp.deps.brushes.eraser.get(), size });
    setUp.deps.brushes.cloneStamp.set({ ...CLONE_STAMP_DEFAULTS, size, hardness: 100 });
    await setUp.open();
    setUp.pane.pickTool(tool);
    const image = () => layersIn(setUp.saved())[0] as CanvasImageLayer;
    const pixels = () => setUp.deps.painted.of(image().src);
    return { ...setUp, image, pixels };
  };
  const undo = (pane: CanvasPane) => {
    stageOf(pane)?.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z" }));
    pane.keyEdit("undo");
  };

  beforeEach(() => {
    // jsdom has no 2D context; the pixels are the engine's own.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("picks the row of the layer painted on, an effect of it used before", async () => {
    const setUp = await opened();
    const { pane, deps } = setUp;
    stroke(pane, [[100, 100]]);
    rowNamed(setUp, "Paint").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    type Row = { label: string; run?(): void; submenu?: Row[] };
    const offered: Row[] = deps.contextMenu.open.mock.calls.at(-1)?.[0].items;
    const effects = offered.find(({ label }) => label === "Add Effect")?.submenu;
    effects?.find(({ label }) => label === "Shadow")?.run?.();
    expect(selectedRow(setUp)).toBeUndefined();
    stroke(pane, [[110, 100]]);
    expect(selectedRow(setUp)).toBe("Paint");
  });

  it("paints on a new layer above a linked image, then on that layer, one Undo step a stroke", async () => {
    const { pane, rows, group, deps, image, pixels } = await opened();
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to paint on a new layer");
    stroke(pane, [
      [100, 100],
      [140, 100],
    ]);
    expect(rows().map(([name]) => name)).toEqual(["Paint", "Under"]);
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to paint on “Paint”");
    const first = image();
    expect(first).toMatchObject({ name: "Paint", x: 90, y: 90, width: 60, height: 20, opacity: 1 });
    expect(first.src).toMatch(/^poster\.canvas\/[0-9a-f]{32}\.png$/);
    expect(first.kind).toBeUndefined();

    stroke(pane, [[50, 60]]);
    const second = image();
    expect(second.src).not.toBe(first.src);
    expect(second).toMatchObject({ x: 40, y: 50, width: 110, height: 60 });
    expect(rows()).toHaveLength(2);
    expect(pixels()?.frame).toEqual({ left: 40, top: 50, right: 150, bottom: 110 });

    undo(pane);
    expect(image()).toMatchObject({ src: first.src, width: 60 });
    undo(pane);
    expect(layersIn(deps.scheduleSave.mock.calls.at(-1)?.[1] as string)).toHaveLength(1);
    pane.keyEdit("redo");
    pane.keyEdit("redo");
    expect(image()).toMatchObject({ src: second.src, width: 110 });
  });

  it("jumps over painted layers and back to each stroke's pixels in History", async () => {
    const { pane, rows, pixels } = await opened();
    const history = showHistory(pane);
    stroke(pane, [[100, 100]]);
    const first = pixels();
    stroke(pane, [[50, 60]]);
    const second = pixels();
    expect(history.labels()).toEqual(["Open", "Brush Stroke", "Brush Stroke"]);
    history.jump(0);
    expect(rows()).toHaveLength(1);
    history.jump(2);
    expect(pixels()).toBe(second);
    history.jump(1);
    expect(pixels()).toBe(first);
  });

  it("is no link in the Links tab, which lists what the canvas draws from outside itself", async () => {
    const { pane } = await opened();
    stroke(pane, [[100, 100]]);
    const sections = [...(pane.links?.querySelectorAll(".inspector-section") ?? [])];
    expect(sections.map((section) => section.querySelector(".inspector-section-title")?.textContent)).toEqual([
      "Links to",
    ]);
    expect(sections[0].querySelectorAll(".inspector-link-name")).toHaveLength(1);
  });

  it("draws the stroke as it goes, and drops it on Escape", async () => {
    const { pane, stage, deps } = await opened();
    stageOf(pane)?.dispatchEvent(at("pointerdown", 100, 100));
    expect(stage()).toHaveLength(2);
    const painting = stage()[0].querySelector<HTMLElement>(".canvas-painting");
    expect(painting?.querySelector("canvas")).not.toBeNull();
    expect(pane.hasTransient?.()).toBe(true);
    pane.dismissTransient?.();
    expect(stage()).toHaveLength(1);
    window.dispatchEvent(at("pointerup", 120, 100));
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("stays inside the canvas and the selected area", async () => {
    const { pane, image, deps } = await opened();
    stroke(pane, [
      [380, 100],
      [600, 100],
    ]);
    expect(image()).toMatchObject({ x: 370, width: 30 });
    deps.scheduleSave.mockClear();
    stroke(pane, [[500, 300]]);
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("erases only from a painted layer, and says why it can't elsewhere", async () => {
    const text: CanvasTextLayer = {
      ...TEXT_DEFAULTS,
      kind: "text",
      name: "Title",
      text: "Hi",
      x: 0,
      y: 0,
      size: 20,
      opacity: 1,
    };
    const { pane, group, deps } = await opened([UNDER, text], "eraser");
    stroke(pane, [[50, 50]]);
    expect(group.announce).toHaveBeenLastCalledWith("“Under” is linked. The eraser can't change it.");
    pressRow(pane, 1);
    stroke(pane, [[50, 50]]);
    expect(group.announce).toHaveBeenLastCalledWith("The eraser works on painted layers.");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    pane.pickTool("brush");
    stroke(pane, [
      [100, 100],
      [160, 100],
    ]);
    pressRow(pane, 1);
    const painted = layersIn(deps.scheduleSave.mock.calls.at(-1)?.[1] as string)[1] as CanvasImageLayer;
    const tiles = deps.painted.of(painted.src)?.tiles.size;
    pane.pickTool("eraser");
    expect(group.reportReadout).toHaveBeenLastCalledWith("Drag to erase on “Paint”");
    stroke(pane, [[100, 100]]);
    const erased = layersIn(deps.scheduleSave.mock.calls.at(-1)?.[1] as string)[1] as CanvasImageLayer;
    expect(erased).toMatchObject({ x: painted.x, width: painted.width });
    expect(erased.src).not.toBe(painted.src);
    expect(tiles).toBeGreaterThan(0);
  });

  it("keeps the clone offset through separate strokes, until a new source is picked", async () => {
    const { pane, group, deps, pixels, rows } = await opened();
    const { brush } = deps.brushes;
    const pixel = (x: number) => {
      const image = pixels();
      return image && readPixels(image, { left: x, top: 100, right: x + 1, bottom: 101 })[0];
    };
    stroke(pane, [[100, 100]]);
    brush.set({ ...brush.get(), color: "#ff0000" });
    stroke(pane, [[130, 100]]);
    const history = showHistory(pane);
    pane.pickTool("cloneStamp");
    stroke(pane, [[180, 100]]);
    expect(group.announce).toHaveBeenLastCalledWith("Alt-click to set the clone source");
    stroke(pane, [[0, 0]], { altKey: true });
    expect(group.announce).toHaveBeenLastCalledWith("Choose a source inside “Paint”.");
    stageOf(pane)?.dispatchEvent(at("pointermove", 100, 100));
    stroke(pane, [[100, 100]], { altKey: true });
    expect(deps.scheduleSave).toHaveBeenCalledTimes(2);
    const marker = () => pane.element.querySelector<HTMLElement>(".canvas-brush-sign.clone-source");
    expect(marker()).not.toBeNull();
    stroke(pane, [[180, 100]]);
    stroke(pane, [[210, 100]]);
    expect([pixel(180), pixel(210)]).toEqual([0xffffffff, 0xff0000ff]);
    stroke(pane, [[100, 100]], { altKey: true });
    stroke(pane, [[210, 100]]);
    expect(pixel(210)).toBe(0xffffffff);
    expect(rows()).toHaveLength(2);
    expect(history.labels().slice(-3)).toEqual(Array(3).fill("Clone Stamp Stroke"));
    undo(pane);
    expect(pixel(210)).toBe(0xff0000ff);
    pane.keyEdit("redo");
    expect(pixel(210)).toBe(0xffffffff);
  });

  it("offers Embed for a link and forgets the clone source when the layer changes", async () => {
    const { pane, group, deps } = await opened([UNDER], "cloneStamp");
    stroke(pane, [[40, 40]], { altKey: true });
    stroke(pane, [[80, 40]]);
    expect(group.announce).toHaveBeenLastCalledWith("Use Embed on “Under” before cloning.");
    expect(deps.scheduleSave).not.toHaveBeenCalled();
    pane.pickTool("brush");
    stroke(pane, [[40, 40]]);
    pane.pickTool("cloneStamp");
    stroke(pane, [[40, 40]], { altKey: true });
    pressRow(pane, 1);
    pressRow(pane, 0);
    stroke(pane, [[80, 40]]);
    expect(group.announce).toHaveBeenLastCalledWith("Alt-click to set the clone source");
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
  });

  it("keeps the original source when the first clone stroke is dropped or misses the canvas", async () => {
    const { pane, deps, image } = await opened();
    stroke(pane, [[40, 40]]);
    pane.pickTool("cloneStamp");
    stroke(pane, [[40, 40]], { altKey: true });
    stageOf(pane)?.dispatchEvent(at("pointerdown", 80, 40));
    pane.dismissTransient?.();
    window.dispatchEvent(at("pointerup", 80, 40));
    stroke(pane, [[500, 40]]);
    expect(deps.scheduleSave).toHaveBeenCalledTimes(1);
    stroke(pane, [[120, 40]]);
    expect(image()).toMatchObject({ x: 30, y: 30, width: 100, height: 20 });
  });

  it("clones along the image's own axes on a turned, stretched layer", async () => {
    const { pane, deps, image, pixels } = await opened();
    stroke(pane, [[100, 100]]);
    const { brush } = deps.brushes;
    brush.set({ ...brush.get(), color: "#ff0000" });
    stroke(pane, [[130, 100]]);
    const turned = { ...image(), rotation: 90, width: 100, height: 20 };
    const file = canvasFile(newCanvasHtml({ ...SIZE, layers: [turned] }, PATH), BOTH);
    await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true }, file);
    pane.pickTool("cloneStamp");
    stroke(pane, [[140, 70]], { altKey: true });
    stroke(pane, [[140, 130]]);
    const stamped = pixels();
    if (!stamped) throw new Error("no stamped image");
    expect(readPixels(stamped, { left: 130, top: 100, right: 131, bottom: 101 })[0]).toBe(0xffffffff);
    expect(image()).toMatchObject({ rotation: 90, width: 100, height: 20 });
  });

  it("paints on nothing locked or hidden", async () => {
    const { pane, group, deps, saved } = await opened();
    stroke(pane, [[100, 100]]);
    for (const [change, says] of [
      [{ locked: true }, "Unlock “Paint” to paint on it."],
      [{ hidden: true }, "Show “Paint” to paint on it."],
    ] as const) {
      const [paint, ...rest] = layersIn(saved());
      const file = canvasFile(newCanvasHtml({ ...SIZE, layers: [{ ...paint, ...change }, ...rest] }, PATH), BOTH);
      await pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true }, file);
      pressRow(pane, 0);
      const saves = deps.scheduleSave.mock.calls.length;
      stroke(pane, [[100, 100]]);
      expect(group.announce).toHaveBeenLastCalledWith(says);
      pane.pickTool("cloneStamp");
      stroke(pane, [[100, 100]], { altKey: true });
      expect(group.announce).toHaveBeenLastCalledWith(says.replace("paint", "clone"));
      pane.pickTool("brush");
      expect(deps.scheduleSave).toHaveBeenCalledTimes(saves);
    }
  });

  it("shows its own settings above the layer's, which stay as they are with any tool", async () => {
    const { pane } = await opened();
    const find = (selector: string) => pane.controls?.querySelector<HTMLElement>(selector);
    const fields = () => find(".canvas-layer-settings")?.querySelectorAll("input, button").length;
    const shown = fields();
    const order = [...(find(".canvas-brush-section")?.parentElement?.children ?? [])].map(({ className }) => className);
    expect(order.indexOf("canvas-brush-section")).toBe(order.indexOf("canvas-layer-settings") - 1);
    expect(find(".canvas-layer-strip")?.hidden).toBe(false);
    expect(find(".canvas-layer-settings-body")?.hidden).toBe(false);
    expect(find(".canvas-brush-section .section-label")?.textContent).toBe("Brush");
    expect(find(".canvas-brush-look .canvas-text-swatch")?.hidden).toBe(false);
    pane.pickTool("eraser");
    expect(find(".canvas-brush-section .section-label")?.textContent).toBe("Eraser");
    expect(find(".canvas-brush-look .canvas-text-swatch")?.hidden).toBe(true);
    pane.pickTool("cloneStamp");
    expect(find(".canvas-brush-section .section-label")?.textContent).toBe("Clone Stamp");
    expect(find(".canvas-brush-look .canvas-text-swatch")?.hidden).toBe(true);
    pane.pickTool("move");
    expect(fields()).toBe(shown);
    expect(find(".canvas-brush-section")).toBeNull();
  });

  it("follows a pen's pressure from its first stroke, and offers it from then on", async () => {
    const { pane, deps, image } = await opened([UNDER], "brush", 40);
    const pressure = () => pane.controls?.querySelector<HTMLButtonElement>(".canvas-brush-pressure .toggle-switch");
    expect(pressure()?.disabled).toBe(true);
    expect(pressure()?.getAttribute("aria-checked")).toBe("false");
    stroke(pane, [[100, 100]], { pointerType: "pen", pressure: 0.5 });
    expect(image()).toMatchObject({ width: 40 });
    expect(deps.brushes.penPressure.get()).toBe(false);
    pressRow(pane, 1);
    stroke(pane, [[100, 100]], { pointerType: "pen", pressure: 0.25 });
    expect(deps.brushes.penPressure.get()).toBe(true);
    const layers = layersIn(deps.scheduleSave.mock.calls.at(-1)?.[1] as string) as CanvasImageLayer[];
    expect(layers.map(({ name, width }) => [name, width]).slice(0, 2)).toEqual([
      ["Paint", 40],
      ["Paint 2", 10],
    ]);
    expect(pressure()?.disabled).toBe(false);
    expect(pressure()?.getAttribute("aria-checked")).toBe("true");
  });

  it("sizes the picked brush a step at a time, each tool its own", async () => {
    const { pane, deps } = await opened([UNDER], "brush", 100);
    pane.sizeBrush(1);
    expect(deps.brushes.brush.get().size).toBe(115);
    expect(deps.brushes.eraser.get().size).toBe(100);
    pane.pickTool("eraser");
    pane.sizeBrush(-1);
    expect(deps.brushes.eraser.get().size).toBe(87);
    pane.pickTool("cloneStamp");
    pane.sizeBrush(1);
    expect(deps.brushes.cloneStamp.get().size).toBe(115);
    expect(deps.brushes.eraser.get().size).toBe(87);
    pane.pickTool("move");
    expect(pane.paints()).toBe(false);
  });
});
