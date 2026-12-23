// @vitest-environment jsdom
// The assistant's changes on an open canvas: one a thread has pending,
// compared with the space's copy, and one waiting for Accept or Reject.
import { beforeEach, describe, expect, it, vi } from "vitest";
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
import { fetchThreadReviewOriginal } from "../../../../web/core/apiClient.ts";
import type { ProposalLines, ProposalOutcome } from "../../../../web/editProposal.ts";
import { createThreadReviews } from "../../../../web/services/threadReviews.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";
import { memorySetting, memoryViews } from "../../support/editorLayout.ts";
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
    importImage: vi.fn<CanvasPaneDeps["importImage"]>(),
    writeImport: vi.fn<CanvasPaneDeps["writeImport"]>(async () => {}),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => look(srcs)),
    noteRevision: vi.fn(),
    settledRevision: vi.fn(() => "r1"),
    scheduleSave: vi.fn<CanvasPaneDeps["scheduleSave"]>(),
    pendingContent: vi.fn((): string | undefined => undefined),
    flush: vi.fn(async () => true),
    dialog: () => ({}) as never,
    reviews,
    contextMenu: { open: vi.fn(), isOpen: vi.fn(() => false), close: vi.fn() },
    openPath: vi.fn(),
    pickImage: vi.fn(),
    pickFont: vi.fn(),
    fetchFonts: vi.fn(async () => ({ families: [] })),
    fetchTextOutlines: vi.fn<CanvasPaneDeps["fetchTextOutlines"]>(async () => null),
    fetchPicture: vi.fn(async () => new Blob()),
    readLut: vi.fn(async () => ({ problem: "none" })),
    upload: vi.fn(async () => undefined),
    lastSize: { get: () => ({ width: 800, height: 600 }), set: vi.fn() },
    canvasMode: () => ({
      mode: { get: () => undefined, set: vi.fn(), subscribe: () => () => undefined },
      read: Promise.resolve(),
    }),
    views: memoryViews().views,
    managePresets: vi.fn(),
    metadataProperties: testMetadataProperties(),
    toolsColumn: memorySetting(false),
    shortcutFor: () => undefined,
  } satisfies CanvasPaneDeps;
  const groupDeps = {
    element: document.createElement("div"),
    reportReadout: vi.fn(),
    announce: vi.fn(),
    rendered: vi.fn(),
    showControls: vi.fn(),
  };
  const pane = createCanvasPane(groupDeps, deps);
  const controls = pane.controls as HTMLElement;
  const bar = pane.toolbarChange as HTMLElement;
  document.body.replaceChildren(pane.element, controls, bar, pane.inspector as HTMLElement);
  const button = (name: string) => bar.querySelector(`.edit-proposal-show-${name}`) as HTMLButtonElement;
  return {
    pane,
    deps,
    reviews,
    bar,
    group: groupDeps,
    open: (html = content, path = PATH) =>
      pane.setInput({ kind: "canvas", path }, { isCurrent: () => true }, { ...file(html), path }),
    show: (as: "original" | "changes" | "edited") => button(as).click(),
    pressed: () => ["original", "changes", "edited"].find((as) => button(as).getAttribute("aria-pressed") === "true"),
    count: () => button("changes").dataset.tooltip,
    rows: () =>
      [...controls.querySelectorAll<HTMLElement>(".canvas-layer-row")].map(
        (row) => `${row.dataset.pending ?? "-"} ${row.querySelector(".canvas-layer-name")?.textContent}`,
      ),
    said: (name: string) => {
      const row = [...controls.querySelectorAll<HTMLElement>(".canvas-layer-row, .canvas-change-canvas")].find(
        (each) => each.querySelector(".canvas-layer-name")?.textContent === name,
      );
      return [...(row?.querySelectorAll(".canvas-change-said > span") ?? [])].map((each) => each.textContent);
    },
    press: (name: string) => {
      const row = [...controls.querySelectorAll<HTMLElement>(".canvas-layer-row")].find(
        (each) => each.querySelector(".canvas-layer-name")?.textContent === name,
      );
      row?.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true }));
      window.dispatchEvent(new PointerEvent("pointerup"));
    },
    picked: () =>
      controls.querySelector('.canvas-layer-row[aria-selected="true"] .canvas-layer-name')?.textContent ?? undefined,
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
    const { pane, show, rows, said, marks, stage, group: host } = await pending();
    show("changes");
    expect(rows()).toEqual(["create Date", "edit Title", "delete Birds", "- Light", "edit Sun", "- Sky"]);
    expect(said("Title")).toEqual(["Size", "44 → 56"]);
    expect(said("Sun")).toEqual(["Position", "300, 90 → 150, 40"]);
    expect(marks()).toContain("delete Birds");
    expect(marks()).toContain("edit Sun");
    expect(stage()).toContain("Birds 0.45");
    expect(host.reportReadout.mock.lastCall?.[0]).toBe("5 layers · 480 × 320");
    expect(pane.canEdit()).toBe(false);
    pane.newGroup();
    expect(pane.canKeyEdit("delete")).toBe(false);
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

  it("ends a shut group over changes in a dot, and keeps it shut between the three", async () => {
    const { pane, show, rows } = await pending();
    (pane.controls as HTMLElement).querySelector<HTMLElement>("button.canvas-layer-fold")?.click();
    show("changes");
    expect(rows()).toEqual(["create Date", "edit Title", "delete Birds", "- Light", "- Sky"]);
    expect(pane.controls?.querySelectorAll(".canvas-change-inside")).toHaveLength(1);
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
    const { open, show, said, pressed } = await pending();
    show("changes");
    await open(changed(NOW, ([date, title, ...rest]) => [date, { ...title, size: 70 } as CanvasLayer, ...rest]));
    expect([pressed(), said("Title")]).toEqual(["changes", ["Size", "44 → 70"]]);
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
    expect(said("Canvas")).toEqual(["Size", "480 × 320 → 960 × 320"]);
    const row = pane.controls?.querySelector(".canvas-change-canvas");
    row?.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
    expect(pane.controls?.querySelector(".canvas-change-canvas")?.getAttribute("aria-selected")).toBe("true");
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
    const { pane, said, saves, settled } = await proposed(live);
    expect(said("Title")).toEqual(["Size", "Yours kept"]);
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

  // Landing it would leave out the layer it couldn't read.
  it("draws no change that doesn't read whole", async () => {
    const all = setup(WAS);
    await all.open();
    const newContent = NOW.replace('data-name="Sun"', 'data-name="Sun" data-blend="none"');
    expect(read(newContent).readOnly).toBeDefined();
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
    const handle = all.pane.element.querySelector(".canvas-handle-bottom-right") as HTMLElement;
    handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 0, clientY: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 40 }));
    expect(all.pane.propose(edit, vi.fn())).toBe(4);
    expect(all.rows()).toContain("delete Birds");
    window.dispatchEvent(new PointerEvent("pointerup", { clientX: 40, clientY: 40 }));
    expect(all.saves()).toEqual([]);
  });
});
