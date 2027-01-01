// @vitest-environment jsdom
// The LUT files Pragma ships, in an open canvas's LUT field: drawn from
// Pragma's own while pointed at, and linked by the space's copy once picked.
// The field's other looks are canvasPane.test.ts's.
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasFileResponse, CanvasLayerLut, CopyLutResponse } from "../../../../src/protocol/api.ts";
import { type CanvasLayer, newCanvasHtml, parseCanvasFile } from "../../../../src/protocol/canvasFile.ts";
import { type Lut, type LutRead, readLutFile } from "../../../../src/protocol/lutFile.ts";
import { setLibraryPermissions } from "../../../../web/core/libraries.ts";
import { setPresets } from "../../../../web/core/presets.ts";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS } from "../../../../web/lib/brushSettings.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import type { BackdropDraw, LutStage } from "../../../../web/lib/lutStage.ts";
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
import {
  COPY,
  copyHeld,
  isChecked,
  PRAGMA_LUT_FILES,
  PRINT,
  pragmaLutsListed,
  printRow,
} from "../../support/pragmaLuts.ts";

vi.mock("../../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchPragmaLuts: async () => PRAGMA_LUT_FILES,
}));

vi.mock("../../../../web/lib/panZoom.ts", () => ({
  createPanZoom: () => ({
    setViewport: vi.fn(async () => true),
    scaleTo: vi.fn(async () => true),
    panAnywhere: vi.fn(),
    destroy: vi.fn(),
  }),
}));

// jsdom draws no HTML in a canvas: these say it does, and keep the LUTs the
// stage is to draw by.
const drawn = vi.hoisted(() => ({ luts: [] as Lut[] }));
vi.mock("../../../../web/lib/elementCanvas.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  drawsHtml: () => true,
}));
vi.mock("../../../../web/lib/lutStage.ts", () => ({
  drawsLutFiles: () => true,
  samplePixels: () => new Uint8ClampedArray(),
  createLutStage: (): LutStage => ({
    draw: (draws: readonly BackdropDraw[]) => {
      drawn.luts = draws.flatMap((each) => ("lut" in each ? [each.lut] : []));
    },
    redrawAbove: () => undefined,
    rescale: () => undefined,
    sampler: () => undefined,
    dispose: () => undefined,
  }),
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const SIZE = { width: 4, height: 4 };
const WRITTEN = "presets/luts/Photo/Print%20%28warm%29.cube";
const PRINT_READ = readLutFile("LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n");

afterEach(() => {
  drawn.luts = [];
  setPresets({ folders: [] });
  vi.restoreAllMocks();
});

// A canvas of one LUT layer open at `path`, the LUT field's menu over it. No
// file is there for the `lut` it opens with.
async function setup(path = "poster.canvas.html", lut = "") {
  await pragmaLutsListed();
  const grade: CanvasLayer = { kind: "adjustment", name: "Grade", filter: "lut", lut, opacity: 1 };
  const content = newCanvasHtml({ ...SIZE, layers: [grade] }, path);
  let html = content;
  const file = (at: string, text = content): CanvasFileResponse => ({
    ...{ kind: "canvas", path: at, revision: "r1", content: text },
    ...{ images: {}, fonts: {}, luts: {}, models: {} },
  });
  const contextMenu = fakeContextMenu();
  const deps = {
    loadFile: vi.fn(async () => file(path)),
    embedFile: vi.fn<CanvasPaneDeps["embedFile"]>(),
    fetchDigests: vi.fn<CanvasPaneDeps["fetchDigests"]>(async () => ({})),
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(),
    mergeLayers: vi.fn<CanvasPaneDeps["mergeLayers"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async () => {}),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => ({
      ...{ images: {}, fonts: {}, models: {} },
      luts: Object.fromEntries(srcs.map((src): [string, CanvasLayerLut] => [src, { path: COPY, version: "1" }])),
    })),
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
    readLut: vi.fn(async (_path: string): Promise<LutRead> => PRINT_READ),
    copyLut: vi.fn(async (_lut: string): Promise<CopyLutResponse> => ({ path: COPY, made: true })),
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
    painted: createPaintedImages({ encode: vi.fn(async () => new Blob()), send: vi.fn(async () => undefined) }),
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
  const pane = createCanvasPane(
    {
      ...{ element: document.createElement("div"), reportReadout: vi.fn(), announce },
      ...{ rendered: vi.fn(), showControls: vi.fn(), fileWork: fakeFileWork() },
    },
    deps,
  );
  onTestFinished(() => pane.dispose());
  const controls = pane.controls as HTMLElement;
  document.body.replaceChildren(pane.element, pane.layers.element, pane.layers.actions, controls);
  const openAt = async (at: string) => {
    await pane.setInput({ kind: "canvas", path: at }, { isCurrent: () => true }, file(at));
    await canvasLoaded(pane);
  };
  await openAt(path);
  pane.layers.element
    .querySelector(".canvas-layer-row")
    ?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
  window.dispatchEvent(new PointerEvent("pointerup"));
  const openMenu = () => {
    controls.querySelector<HTMLButtonElement>(".canvas-lut-picker")?.click();
    return contextMenu.rows();
  };
  const print = printRow(openMenu());
  return {
    ...{ deps, contextMenu, announce, openAt, openMenu, print },
    pick: () => void print.run?.({} as never, undefined),
    field: () => controls.querySelector(".canvas-lut-picker")?.textContent,
    warning: () => controls.querySelector(".inline-warning")?.textContent,
    isBadged: () => pane.layers.element.querySelector(".canvas-layer-link") !== null,
    digest: () => /data-src-digest="([^"]*)"/.exec(html)?.[1],
    // The look the layer keeps, once an edit was saved.
    lut: () => {
      expect(html).not.toContain("pragma:");
      const [layer] = parseCanvasFile(html)?.layers ?? [];
      return layer.kind === "adjustment" && layer.filter === "lut" ? layer.lut : undefined;
    },
  };
}

// Lets what a pick waits for land.
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("a LUT file Pragma ships, in a canvas's LUT field", () => {
  it("is drawn from Pragma's own while it is pointed at, with nothing copied or saved", async () => {
    const { deps, print } = await setup();
    print.preview?.show();
    await vi.waitFor(() => expect(drawn.luts).toEqual(["lut" in PRINT_READ && PRINT_READ.lut]));
    expect(deps.readLut.mock.calls).toEqual([[PRINT]]);
    print.preview?.end();
    expect(drawn.luts).toEqual([]);
    expect(deps.copyLut).not.toHaveBeenCalled();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it.each([
    ["poster.canvas.html", WRITTEN],
    ["presets/luts/chart.canvas.html", "Photo/Print%20%28warm%29.cube"],
  ])("is linked in %s by the space's copy of it, which the status line names", async (path, written) => {
    const { deps, announce, pick, lut, digest, field, openMenu, isBadged } = await setup(path);
    deps.fetchDigests.mockResolvedValue({ [written]: { version: "1", digest: "a".repeat(64) } });
    expect(isBadged()).toBe(false);
    pick();
    await vi.waitFor(() => expect(lut()).toBe(written));
    expect(digest()).toBe("a".repeat(64));
    expect(deps.copyLut.mock.calls).toEqual([[PRINT]]);
    expect(deps.fetchImages).toHaveBeenLastCalledWith(path, [written]);
    expect(announce.mock.calls).toEqual([["Copied Print (warm).cube to presets/luts/Photo"]]);
    expect(field()).toBe("Print (warm)");
    expect(isBadged()).toBe(true);

    setPresets(copyHeld());
    const rows = openMenu();
    expect(rows.map((row) => row.label)).not.toContain("This space");
    expect(isChecked(printRow(rows))).toBe(true);
  });

  it("is linked without a word where the space already held a copy", async () => {
    const { deps, announce, pick, lut } = await setup();
    deps.copyLut.mockResolvedValue({ path: COPY, made: false });
    pick();
    await vi.waitFor(() => expect(lut()).toBe(WRITTEN));
    expect(announce).not.toHaveBeenCalled();
  });

  it("is named in plain words once its copy can't be read, or is gone", async () => {
    const gone = await setup("poster.canvas.html", WRITTEN);
    expect(gone.field()).toBe("Print (warm)");
    expect(gone.warning()).toBe(`${COPY} isn't in the space. The canvas draws without it.`);

    const { deps, pick, warning } = await setup();
    deps.readLut.mockResolvedValue({ problem: "Pragma couldn't read it." });
    pick();
    await vi.waitFor(() => expect(warning()).toBe("Print (warm).cube can't be drawn. Pragma couldn't read it."));
  });

  it("gives way to a look picked while its copy is made, and to another canvas opened", async () => {
    const { deps, contextMenu, pick, lut, openAt } = await setup();
    let land = (_: CopyLutResponse) => {};
    const held = () => deps.copyLut.mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
    held();
    pick();
    contextMenu.pick("Panchromatic");
    land({ path: COPY, made: false });
    await settle();
    expect(lut()).toBe("panchromatic");

    held();
    pick();
    await openAt("other.canvas.html");
    deps.fetchImages.mockClear();
    land({ path: COPY, made: false });
    await settle();
    expect(deps.fetchImages).not.toHaveBeenCalled();
    expect(lut()).toBe("panchromatic");
  });

  it("isn't copied for a canvas in a library, which can only link the library's own", async () => {
    const footage = { id: "footage", label: "Footage", missing: false, assistant: "none" } as const;
    setLibraryPermissions([{ ...footage, access: "read-write" }]);
    onTestFinished(() => setLibraryPermissions([]));
    const { deps, announce, pick } = await setup("lib:footage/poster.canvas.html");
    pick();
    await vi.waitFor(() =>
      expect(announce).toHaveBeenCalledWith("A canvas in a library can only link LUTs in that library."),
    );
    expect(deps.copyLut).not.toHaveBeenCalled();
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });

  it("changes nothing when it can't be copied, and says why", async () => {
    const { deps, announce, pick } = await setup();
    deps.copyLut.mockRejectedValue(new Error('"looks/Photo" is in the way of the LUT\'s folder'));
    pick();
    await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('"looks/Photo" is in the way of the LUT\'s folder'));
    expect(deps.scheduleSave).not.toHaveBeenCalled();
  });
});
