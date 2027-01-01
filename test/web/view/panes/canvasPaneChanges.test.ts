// @vitest-environment jsdom
// The assistant's changes on an open canvas: one a thread has pending,
// compared with the space's copy, and one waiting for Accept or Reject.
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasFileResponse } from "../../../../src/protocol/api.ts";
import {
  type CanvasGroup,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasTextLayer,
  type ParsedCanvas,
  parseCanvasFile,
  writeCanvas,
  newCanvasHtml as writeNewCanvas,
} from "../../../../src/protocol/canvasFile.ts";
import type { ChannelMixer } from "../../../../src/protocol/channelMixer.ts";
import { DEFAULT_GRADING } from "../../../../src/protocol/colorGrading.ts";
import { fetchThreadReviewOriginal } from "../../../../web/core/apiClient.ts";
import type { ProposalLines, ProposalOutcome } from "../../../../web/editProposal.ts";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS } from "../../../../web/lib/brushSettings.ts";
import { createEntryDrag } from "../../../../web/lib/entryDrag.ts";
import { PEN_DEFAULTS } from "../../../../web/lib/penSettings.ts";
import { SELECTION_BRUSH_DEFAULTS } from "../../../../web/lib/selectionBrushSettings.ts";
import type { FormOptions } from "../../../../web/services/dialog.ts";
import type { MenuItem } from "../../../../web/services/menus.ts";
import { createPaintedImages } from "../../../../web/services/paintedImages.ts";
import { createThreadReviews } from "../../../../web/services/threadReviews.ts";
import { createLinksList } from "../../../../web/view/linksList.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";
import { fakeWand } from "../../../support/fakeWand.ts";
import { fakeLayerSolids } from "../../../support/layerSolids.ts";
import { fakeObjectDrawings } from "../../../support/objectDrawings.ts";
import { fakeCanvasFill } from "../../support/canvasFill.ts";
import { canvasLoaded } from "../../support/canvasLoaded.ts";
import { memorySetting, memoryViews } from "../../support/editorLayout.ts";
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
vi.mock("../../../../web/core/apiClient.ts", async (original) => ({
  ...(await original<typeof import("../../../../web/core/apiClient.ts")>()),
  fetchThreadReviewOriginal: vi.fn(),
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const spaceCopy = vi.mocked(fetchThreadReviewOriginal);

const image = (name: string, over: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  name,
  src: `art/${name.toLowerCase()}.png`,
  x: 0,
  y: 0,
  width: 20,
  height: 20,
  opacity: 1,
  ...over,
});
const text = (name: string, over: Partial<CanvasTextLayer> = {}): CanvasTextLayer => ({
  kind: "text",
  name,
  text: name,
  x: 5,
  y: 5,
  size: 44,
  lineHeight: 1.2,
  color: "#000000",
  align: "left",
  opacity: 1,
  ...over,
});
const group = (name: string, layers: CanvasLayer[], over: Partial<CanvasGroup> = {}): CanvasGroup => ({
  kind: "group",
  name,
  opacity: 1,
  isolation: "pass-through",
  layers,
  ...over,
});

const PATH = "poster.canvas.html";
const WAS = writeNewCanvas(
  {
    width: 480,
    height: 320,
    layers: [text("Title"), image("Birds", { x: 30 }), group("Light", [image("Sun", { x: 300, y: 90 })]), image("Sky")],
  },
  PATH,
);
const read = (html: string): ParsedCanvas => parseCanvasFile(html) as ParsedCanvas;

// The canvas as a change leaves it: `layers` from the ones it has.
function changed(
  html: string,
  layers: (was: CanvasLayer[]) => CanvasLayer[],
  over: Partial<ParsedCanvas> = {},
): string {
  const was = read(html);
  const { width, height } = { ...was, ...over };
  return writeCanvas(was, { width, height, layers: layers([...was.layers]) }, PATH);
}
const inLight = (light: CanvasLayer, change: (sun: CanvasImageLayer) => CanvasImageLayer): CanvasGroup => {
  const held = light as CanvasGroup;
  return { ...held, layers: held.layers.map((sun) => change(sun as CanvasImageLayer)) };
};
// The title larger, the birds gone, the sun moved and a date added.
const NOW = changed(WAS, ([title, , light, sky]) => [
  text("Date"),
  { ...title, size: 56 } as CanvasLayer,
  inLight(light, (sun) => ({ ...sun, x: 150, y: 40 })),
  sky,
]);

function setup(content = NOW) {
  const reviews = createThreadReviews(vi.fn());
  const known = (src: string) => ({ path: src, version: "1", size: { width: 20, height: 20 } });
  const look = (srcs: readonly string[]) => ({
    images: Object.fromEntries(srcs.map((src) => [src, known(src)])),
    fonts: {},
    luts: {},
    models: {},
  });
  const file = (html: string): CanvasFileResponse => ({
    kind: "canvas",
    path: PATH,
    revision: "r1",
    content: html,
    ...look(["art/sun.png", "art/sky.png"]),
  });
  const deps = {
    loadFile: vi.fn(async () => file(content)),
    embedFile: vi.fn<CanvasPaneDeps["embedFile"]>(),
    fetchDigests: vi.fn<CanvasPaneDeps["fetchDigests"]>(async () => ({})),
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(),
    mergeLayers: vi.fn<CanvasPaneDeps["mergeLayers"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async () => {}),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => look(srcs)),
    reportProblems: vi.fn(),
    noteRevision: vi.fn(),
    settledRevision: vi.fn(() => "r1"),
    scheduleSave: vi.fn<CanvasPaneDeps["scheduleSave"]>(),
    pendingContent: vi.fn((): string | undefined => undefined),
    flush: vi.fn(async () => true),
    flushAll: vi.fn(async () => true),
    dialog: vi.fn(() => ({}) as never),
    reviews,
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
    fetchFonts: vi.fn(async () => ({ families: [] })),
    fetchTextOutlines: vi.fn<CanvasPaneDeps["fetchTextOutlines"]>(async () => null),
    fetchPicture: vi.fn(async () => new Blob()),
    putTile: vi.fn<CanvasPaneDeps["putTile"]>(),
    readLut: vi.fn(async () => ({ problem: "none" })),
    copyLut: vi.fn<CanvasPaneDeps["copyLut"]>(),
    upload: vi.fn(async () => undefined),
    download: vi.fn(),
    lastSize: { get: () => ({ width: 800, height: 600 }), set: vi.fn() },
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
  const groupDeps = {
    element: document.createElement("div"),
    reportReadout: vi.fn(),
    announce: vi.fn(),
    rendered: vi.fn(),
    showControls: vi.fn(),
    fileWork: fakeFileWork(),
  };
  const pane = createCanvasPane(groupDeps, deps);
  onTestFinished(() => {
    try {
      // Undecided changes follow their file across panes, even after the pane closes.
      pane.decideProposal(PATH, false);
    } finally {
      pane.dispose();
    }
  });
  const list = pane.layers.element;
  const bar = pane.toolbarChange as HTMLElement;
  document.body.replaceChildren(pane.element, list, pane.controls as HTMLElement, bar, pane.inspector as HTMLElement);
  const button = (name: string) => bar.querySelector(`.edit-proposal-show-${name}`) as HTMLButtonElement;
  return {
    pane,
    deps,
    reviews,
    bar,
    group: groupDeps,
    open: async (html = content, path = PATH) => {
      await pane.setInput({ kind: "canvas", path }, { isCurrent: () => true }, { ...file(html), path });
      await canvasLoaded(pane);
    },
    show: (as: "original" | "changes" | "edited") => button(as).click(),
    pressed: () => ["original", "changes", "edited"].find((as) => button(as).getAttribute("aria-pressed") === "true"),
    count: () => button("changes").dataset.tooltip,
    rows: () =>
      [...list.querySelectorAll<HTMLElement>(".canvas-layer-row")].map(
        (row) => `${row.dataset.pending ?? "-"} ${row.querySelector(".canvas-layer-name")?.textContent}`,
      ),
    // What the label on the stage says, and where it lies.
    said: () => {
      const label = pane.element.querySelector(".canvas-change-said") as HTMLElement;
      return label.hidden ? [] : [...label.children].map((each) => each.textContent);
    },
    saidAt: () => (pane.element.querySelector(".canvas-change-said") as HTMLElement).style.transform,
    press: (name: string) => {
      const row = [...list.querySelectorAll<HTMLElement>(".canvas-layer-row")].find(
        (each) => each.querySelector(".canvas-layer-name")?.textContent === name,
      );
      row?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
      window.dispatchEvent(new PointerEvent("pointerup"));
    },
    picked: () =>
      list.querySelector('.canvas-layer-row[aria-selected="true"] .canvas-layer-name')?.textContent ?? undefined,
    // The labels of the menu a right-click on the row named `name` opens, if any.
    menuOf: (name: string): string[] | undefined => {
      deps.contextMenu.open.mockClear();
      const row = [...list.querySelectorAll<HTMLElement>(".canvas-layer-row")].find(
        (each) => each.querySelector(".canvas-layer-name")?.textContent === name,
      );
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      return deps.contextMenu.open.mock.lastCall?.[0].items.map((item: { label: string }) => item.label);
    },
    marks: () =>
      [...pane.element.querySelectorAll<HTMLElement>(".canvas-change-mark")].map((mark) =>
        [mark.dataset.pending, mark.querySelector(".canvas-change-label-name")?.textContent, mark.classList[1]]
          .filter(Boolean)
          .join(" "),
      ),
    wasAt: () => pane.element.querySelector<HTMLElement>(".canvas-change-before")?.style,
    stage: () =>
      [...pane.element.querySelectorAll<HTMLElement>(".canvas-box li")].map(
        (item) => `${item.dataset.name}${item.style.opacity ? ` ${Number(item.style.opacity).toFixed(2)}` : ""}`,
      ),
    saves: () => deps.scheduleSave.mock.calls.map((call) => ({ html: call[1], source: call[3] })),
  };
}

const PENDING = {
  id: "thread",
  setId: "set",
  version: 1,
  changes: [{ path: PATH, kind: "edit" as const }],
  jobs: 0,
  recoveries: 0,
};

beforeEach(() => {
  spaceCopy.mockReset().mockResolvedValue({ setId: "set", text: WAS, outdated: false });
});

describe("a canvas pending in the sandbox", () => {
  async function pending(content = NOW) {
    const all = setup(content);
    await all.open();
    all.reviews.update([PENDING]);
    await vi.waitFor(() => expect(all.bar.hidden).toBe(false));
    return all;
  }

  it("opens on Edited, the canvas itself, which edits as ever and counts what it changes", async () => {
    const { pane, bar, pressed, count, rows, marks, saves } = await pending();
    expect([pressed(), count()]).toEqual(["edited", "4 changes"]);
    expect([...bar.querySelectorAll<HTMLElement>(".edit-proposal-action")].every((each) => each.hidden)).toBe(true);
    expect(rows()).toEqual(["- Date", "- Title", "- Light", "- Sun", "- Sky"]);
    expect(marks()).toEqual([]);
    expect(pane.canEdit()).toBe(true);
    pane.newGroup();
    expect(saves()).toHaveLength(1);
    await vi.waitFor(() => expect(count()).toBe("5 changes"));
  });

  it("marks the changes in the list and on the stage, taking no edit", async () => {
    const { pane, show, rows, marks, stage, group: host } = await pending();
    show("changes");
    expect(rows()).toEqual(["create Date", "edit Title", "delete Birds", "- Light", "edit Sun", "- Sky"]);
    expect(marks()).toContain("delete Birds");
    expect(marks()).toContain("edit Sun");
    expect(stage()).toContain("Birds 0.45");
    expect(host.reportReadout.mock.lastCall?.[0]).toBe("5 layers · 480 × 320");
    expect(pane.canEdit()).toBe(false);
    pane.newGroup();
    expect(pane.canKeyEdit("delete")).toBe(false);
  });

  it("exports a layer of the canvas itself, and none while the changes or the original show", async () => {
    const { show, menuOf } = await pending();
    expect(menuOf("Title")).toContain("Export…");
    for (const as of ["changes", "original"] as const) {
      show(as);
      expect(menuOf("Title")).toBeUndefined();
    }
    show("edited");
    expect(menuOf("Title")).toContain("Export…");
  });

  it("exports from the canvas itself though the changes come up beside the open dialog", async () => {
    const { deps, show, menuOf, rows } = await pending();
    const values = { name: "Sun", type: "png", extent: "trimmed", transparency: "true", target: "device" };
    const form = vi.fn(async ({ onChange, submit }: FormOptions) => {
      onChange?.(values);
      show("changes");
      expect(rows()[4]).toBe("edit Sun");
      onChange?.(values);
      await submit?.(values);
      return {};
    });
    deps.dialog.mockReturnValue({ form } as never);
    menuOf("Sun");
    const items: MenuItem[] = deps.contextMenu.open.mock.lastCall?.[0].items;
    void items.find((item) => item.label === "Export…")?.run?.({} as never, undefined);
    await vi.waitFor(() => expect(deps.download).toHaveBeenCalledOnce());
    expect(deps.fetchPicture).toHaveBeenCalledExactlyOnceWith(PATH, "r1", { type: "png", trimmed: true }, [2, 0]);
  });

  it("says on the stage what changed of the layer picked, and in the list to a screen reader alone", async () => {
    const { pane, show, press, said } = await pending();
    show("changes");
    expect(said()).toEqual([]);
    press("Title");
    expect(said()).toEqual(["Size", "44 → 56"]);
    press("Sun");
    expect(said()).toEqual(["Position", "300, 90 → 150, 40"]);
    const row = pane.layers.element.querySelector('.canvas-layer-row[aria-selected="true"]');
    expect(row?.textContent).toBe("Sun");
    expect(row?.getAttribute("aria-description")).toBe("Changed; Position 300, 90 → 150, 40");
    for (const name of ["Birds", "Date", "Sky"]) {
      press(name);
      expect(said()).toEqual([]);
    }
    press("Sun");
    for (const view of ["original", "edited"] as const) {
      show(view);
      expect(said()).toEqual([]);
    }
  });

  it("names an image's vignette color and percentage separately", async () => {
    const tinted = (color: string, amount: number) =>
      changed(WAS, (layers) =>
        layers.map((layer) =>
          layer.name === "Sky"
            ? { ...layer, adjustments: [{ filter: "vignette", vignette: { color, amount, size: 75, softness: 50 } }] }
            : layer,
        ),
      );
    spaceCopy.mockResolvedValue({ setId: "set", text: tinted("#000000", 50), outdated: false });
    const { show, press, said } = await pending(tinted("#336699", 10));
    show("changes");
    press("Sky");
    expect(said()).toEqual(["Vignette color", "#000000 → #336699", "Vignette amount", "50% → 10%"]);
  });

  it("identifies the range and individual Color grading settings that changed", async () => {
    const graded = (strength: number, detail: number) =>
      changed(WAS, (layers) =>
        layers.map((layer) =>
          layer.name === "Sky"
            ? {
                ...layer,
                adjustments: [
                  {
                    filter: "color-grading",
                    grading: { ...DEFAULT_GRADING, highlights: { ...DEFAULT_GRADING.highlights, strength }, detail },
                  },
                ],
              }
            : layer,
        ),
      );
    spaceCopy.mockResolvedValue({ setId: "set", text: graded(10, 0), outdated: false });
    const { show, press, said } = await pending(graded(35, -25));
    show("changes");
    press("Sky");
    expect(said()).toEqual([
      "Color grading highlights tint strength",
      "10% → 35%",
      "Color grading midtone detail",
      "0 → -25",
    ]);
  });

  it("names what each channel of an image's mixer took before and takes now", async () => {
    const mixed = (mixer: ChannelMixer) =>
      changed(WAS, (layers) =>
        layers.map((layer) =>
          layer.name === "Sky" ? { ...layer, adjustments: [{ filter: "channel-mixer", mixer }] } : layer,
        ),
      );
    spaceCopy.mockResolvedValue({ setId: "set", text: mixed({ r: [80, 20, 0, 0] }), outdated: false });
    const { show, press, said } = await pending(mixed({ r: [80, 30, 0, 0], b: [0, 0, 100, -5] }));
    show("changes");
    press("Sky");
    expect(said()).toEqual(["Channel mixer red from green", "20% → 30%", "Channel mixer blue constant", "0% → -5%"]);
  });

  it("puts it under the layer, or in view where that is off the stage", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    onTestFinished(() => {
      width.mockRestore();
      height.mockRestore();
    });
    const { pane, show, press, saidAt } = await pending(
      changed(WAS, ([title, birds, light, sky]) => [
        title,
        { ...birds, opacity: 0.5, hidden: true },
        inLight(light, (sun) => ({ ...sun, x: 460, y: 310 })),
        { ...sky, x: -90 } as CanvasLayer,
      ]),
    );
    show("changes");
    // Hidden, and still under where it would lie.
    press("Birds");
    expect(saidAt()).toBe("translate(30px, 26px)");
    press("Sun");
    expect(saidAt()).toBe("translate(392px, 292px)");
    press("Sky");
    expect(saidAt()).toBe("translate(8px, 26px)");
    // Over the zoom controls in the corner, not behind them.
    const zoom = pane.element.querySelector(".canvas-view-toggle")?.parentElement as HTMLElement;
    for (const [side, value] of Object.entries({ offsetWidth: 160, offsetLeft: 230, offsetTop: 260 }))
      Object.defineProperty(zoom, side, { value });
    press("Sun");
    expect(saidAt()).toBe("translate(392px, 252px)");
    press("Birds");
    expect(saidAt()).toBe("translate(30px, 26px)");
  });

  it("shows the space's copy as Original, and gives the canvas back untouched", async () => {
    const { deps, show, rows, stage, saves } = await pending();
    show("original");
    expect(rows()).toEqual(["- Title", "- Birds", "- Light", "- Sun", "- Sky"]);
    expect(stage()).toContain("Birds");
    expect(deps.fetchImages.mock.lastCall?.[1]).toContain("art/birds.png");
    show("edited");
    expect(rows()).toEqual(["- Date", "- Title", "- Light", "- Sun", "- Sky"]);
    expect(saves()).toEqual([]);
  });

  it("keeps the layer selected between the three, and says where it was before", async () => {
    const { show, press, picked, marks, wasAt } = await pending();
    press("Sun");
    show("changes");
    expect(picked()).toBe("Sun");
    expect(marks()).toContain("edit Sun picked");
    expect([wasAt()?.left, wasAt()?.top]).toEqual(["300px", "90px"]);
    press("Birds");
    expect(wasAt()).toBeUndefined();
    show("edited");
    expect(picked()).toBeUndefined();
  });

  it("compares a layer in Edited alone, and picks the comparing up again there", async () => {
    const { pane, show, press } = await pending();
    const compare = pane.layers.actions.querySelector(".canvas-layers-compare") as HTMLButtonElement;
    const split = () => pane.element.querySelector(".canvas-viewport-split") !== null;
    press("Sun");
    compare.click();
    expect([compare.disabled, split()]).toEqual([false, true]);
    for (const view of ["changes", "original"] as const) {
      show(view);
      press("Sun");
      expect([compare.disabled, split()]).toEqual([true, false]);
    }
    show("edited");
    press("Sun");
    expect([compare.disabled, split()]).toEqual([false, true]);
  });

  it("ends a shut group over changes in a dot, and keeps it shut between the three", async () => {
    const { pane, show, rows } = await pending();
    pane.layers.element.querySelector<HTMLElement>("button.canvas-layer-fold")?.click();
    show("changes");
    expect(rows()).toEqual(["create Date", "edit Title", "delete Birds", "- Light", "- Sky"]);
    expect(pane.layers.element.querySelectorAll(".canvas-change-inside")).toHaveLength(1);
    show("original");
    expect(rows()).toEqual(["- Title", "- Birds", "- Light", "- Sky"]);
  });

  it("saves text being typed before it shows anything else", async () => {
    const { pane, show, saves } = await pending();
    pane.addText();
    const item = pane.element.querySelector(".canvas-box .editing") as HTMLElement;
    item.textContent = "Typed";
    show("changes");
    expect(saves().at(-1)?.html).toContain("Typed");
    expect(pane.element.querySelector(".canvas-box .editing")).toBeNull();
  });

  it("goes with the thread's changes, and keeps its view for a tab left and come back to", async () => {
    const { open, show, reviews, bar, rows, pressed } = await pending();
    show("changes");
    await open(WAS, "other.canvas.html");
    expect(bar.hidden).toBe(true);
    expect(rows()[0]).toBe("- Title");
    await open();
    await vi.waitFor(() => expect(pressed()).toBe("changes"));
    expect(rows()).toContain("delete Birds");
    reviews.update([]);
    expect(bar.hidden).toBe(true);
    expect(rows()).not.toContain("delete Birds");
  });

  it("draws the assistant's next change to the file in the view it's in", async () => {
    const { open, show, press, said, pressed } = await pending();
    show("changes");
    press("Title");
    await open(changed(NOW, ([date, title, ...rest]) => [date, { ...title, size: 70 } as CanvasLayer, ...rest]));
    expect([pressed(), said()]).toEqual(["changes", ["Size", "44 → 70"]]);
  });

  it("offers nothing for a canvas the thread adds", async () => {
    const all = setup();
    spaceCopy.mockResolvedValue({ setId: "set", text: null, outdated: false });
    await all.open();
    all.reviews.update([PENDING]);
    await vi.waitFor(() => expect(spaceCopy).toHaveBeenCalled());
    await Promise.resolve();
    expect(all.bar.hidden).toBe(true);
  });

  it("puts what changed of the canvas itself in a row of its own", async () => {
    const { pane, show, said, group: host } = await pending(changed(NOW, (layers) => layers, { width: 960 }));
    show("changes");
    const row = pane.layers.element.querySelector(".canvas-change-canvas");
    row?.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
    expect(pane.layers.element.querySelector(".canvas-change-canvas")?.getAttribute("aria-selected")).toBe("true");
    expect(said()).toEqual(["Size", "480 × 320 → 960 × 320"]);
    expect(host.showControls).toHaveBeenCalled();
  });
});

describe("a change to the open canvas waiting for an answer", () => {
  const edit = { path: PATH, before: WAS, newContent: NOW, model: "some-model", revision: "r1" };

  async function proposed(live = WAS, apply = false) {
    const all = setup(live);
    await all.open();
    const settled = vi.fn<(outcome: ProposalOutcome) => void>();
    const lines = vi.fn<(lines: ProposalLines) => void>();
    const count = all.pane.propose(edit, settled, apply, lines);
    return { ...all, settled, lines, shown: count };
  }

  it("draws Changes with Accept and Reject, and locks the canvas in every view", async () => {
    const { pane, shown, pressed, rows, bar, lines, show } = await proposed();
    expect([shown, pressed(), bar.hidden]).toEqual([4, "changes", false]);
    expect(rows()).toEqual(["create Date", "edit Title", "delete Birds", "- Light", "edit Sun", "- Sky"]);
    expect(lines.mock.lastCall?.[0].lines.map(({ name, said }) => `${name}: ${said}`)).toEqual([
      "Date: added",
      "Title · Size: 44 → 56",
      "Birds: removed",
      "Sun · Position: 300, 90 → 150, 40",
    ]);
    show("edited");
    expect(rows()).toEqual(["- Date", "- Title", "- Light", "- Sun", "- Sky"]);
    expect(pane.canEdit()).toBe(false);
  });

  it("has no eye in the settings' heading for a layer the change takes out", async () => {
    const { pane, press } = await proposed();
    const eye = pane.controls?.querySelector<HTMLButtonElement>(".canvas-layer-settings-head > .canvas-layer-eye");
    press("Title");
    expect([eye?.hidden, eye?.disabled]).toEqual([false, true]);
    press("Birds");
    expect(eye?.hidden).toBe(true);
  });

  it("has no effects' sections for a layer it takes out, and locks those of the layers it shows", async () => {
    const shadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };
    const before = changed(WAS, (layers) => layers.map((layer) => ({ ...layer, shadow }) as CanvasLayer));
    const newContent = changed(before, (layers) => layers.filter(({ name }) => name !== "Birds"));
    const { pane, deps, open, press, show } = setup(before);
    await open();
    pane.propose({ ...edit, before, newContent }, vi.fn(), false, vi.fn());
    const head = () => pane.controls?.querySelector(".canvas-part-head");
    const expectNoMenu = () => {
      const shadow = head();
      expect.assert(shadow);
      deps.contextMenu.open.mockClear();
      shadow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      expect(deps.contextMenu.open).not.toHaveBeenCalled();
    };
    press("Birds");
    expect(head()).toBeNull();
    press("Title");
    expectNoMenu();
    show("original");
    press("Birds");
    expectNoMenu();
  });

  it("lands on Accept as the assistant's save, in one step Undo takes back", async () => {
    const { pane, bar, rows, saves, settled } = await proposed();
    expect(pane.decideProposal(PATH, true)).toBe(true);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ accepted: 4, rejected: 0, dropped: 0 }));
    expect(bar.hidden).toBe(true);
    expect(rows()).toEqual(["- Date", "- Title", "- Light", "- Sun", "- Sky"]);
    expect(saves()).toEqual([{ html: expect.any(String), source: { source: "assistant", sourceRef: "some-model" } }]);
    expect(pane.canEdit()).toBe(true);
    (pane.element.querySelector(".canvas-stage") as HTMLElement).focus();
    pane.keyEdit("undo");
    expect(saves().at(-1)?.html).toBe(WAS);
  });

  it("leaves the canvas as it was on Reject", async () => {
    const { pane, bar, rows, saves, settled } = await proposed();
    pane.decideProposal(PATH, false);
    expect([rows()[0], bar.hidden, saves()]).toEqual(["- Title", true, []]);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ accepted: 0, rejected: 4 }));
  });

  it("keeps the user's own edits since the assistant read it, and tells the model", async () => {
    const live = changed(WAS, ([title, ...rest]) => [{ ...title, size: 20, color: "#ff0000" } as CanvasLayer, ...rest]);
    const { pane, press, said, saves, settled } = await proposed(live);
    press("Title");
    expect(said()).toEqual(["Size", "Yours kept"]);
    pane.decideProposal(PATH, true);
    const title = read(saves().at(-1)?.html ?? "").layers[1];
    expect(title).toMatchObject({ name: "Title", size: 20, color: "#ff0000" });
    expect(settled.mock.lastCall?.[0]).toMatchObject({
      dropped: 1,
      note: expect.stringContaining('size on the layer "Title"'),
    });
  });

  it("applies at once in Editing, and Undo puts the text back to the byte", async () => {
    const { pane, group: host, shown, saves } = await proposed(WAS, true);
    expect([shown, pane.canEdit()]).toEqual([4, true]);
    expect(host.announce).toHaveBeenLastCalledWith("The assistant changed 4 layers.");
    const back = { path: PATH, before: edit.newContent, newContent: edit.before, revision: "r2" };
    pane.propose(back, vi.fn(), true);
    expect(saves().at(-1)?.html).toBe(WAS);
  });

  it("picks the layer a line of the card names, and leaves the user's pick on a redraw", async () => {
    const { pane, picked, press, show } = await proposed();
    expect(picked()).toBe("Date");
    expect(pane.showProposalLine(PATH, 2)).toBe(true);
    expect(picked()).toBe("Birds");
    press("Sky");
    show("original");
    show("changes");
    expect(picked()).toBe("Sky");
  });

  it("has the bar before a pending set, which has it back after", async () => {
    const all = setup();
    await all.open();
    all.reviews.update([PENDING]);
    await vi.waitFor(() => expect(all.bar.hidden).toBe(false));
    const next = changed(NOW, ([, ...rest]) => rest);
    all.pane.propose({ path: PATH, before: NOW, newContent: next, revision: "r1" }, vi.fn());
    expect([all.pressed(), all.count(), all.rows()[0]]).toEqual(["changes", "1 change", "delete Date"]);
    all.pane.decideProposal(PATH, false);
    expect([all.pressed(), all.count(), all.rows()[0]]).toEqual(["edited", "4 changes", "- Date"]);
    expect(all.pane.canEdit()).toBe(true);
  });

  it("refuses a proposal that introduces an unsupported layer", async () => {
    const all = setup(WAS);
    await all.open();
    const newContent = NOW.replace('data-name="Sun"', 'data-name="Sun" data-blend="none"');
    expect(read(newContent).problems).toHaveLength(1);
    expect(all.pane.propose({ ...edit, newContent }, vi.fn(), true)).toBeUndefined();
    expect([all.saves(), all.bar.hidden]).toEqual([[], true]);
  });

  it("fills a blank canvas at the size the change gives it", async () => {
    const all = setup("");
    await all.open();
    all.pane.propose({ path: PATH, before: "", newContent: WAS, revision: "r1" }, vi.fn(), true);
    const saved = read(all.saves().at(-1)?.html ?? "");
    expect([saved.width, saved.height, saved.layers.map(({ name }) => name)]).toEqual([
      480,
      320,
      ["Title", "Birds", "Light", "Sky"],
    ]);
  });

  it("drops a drag under way when a change arrives", async () => {
    const all = setup(WAS);
    await all.open();
    all.press("Birds");
    const handle = all.pane.element.querySelector(".canvas-handle.bottom-right") as HTMLElement;
    handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 0, clientY: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 40 }));
    expect(all.pane.propose(edit, vi.fn())).toBe(4);
    expect(all.rows()).toContain("delete Birds");
    window.dispatchEvent(new PointerEvent("pointerup", { clientX: 40, clientY: 40 }));
    expect(all.saves()).toEqual([]);
  });
});
