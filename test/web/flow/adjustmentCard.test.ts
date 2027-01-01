// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdjustmentLayerLook } from "../../../src/protocol/canvasFile.ts";
import { DEFAULT_GRADING, DEFAULT_WHEEL, formatGrading, GRADING_PRESETS } from "../../../src/protocol/colorGrading.ts";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import { adjustMedia, throughLutFile } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import type { FlowEdgeInstance, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { ApiError, postCopyLut } from "../../../web/core/apiClient.ts";
import { setPresets } from "../../../web/core/presets.ts";
import type { MenuItem } from "../../../web/services/menus.ts";
import { drop } from "../support/drag.ts";
import { askedOf, failOn, readsOf, shownOn } from "../support/livePictures.ts";
import { node, setup } from "../support/nodeCards.ts";
import {
  COPY,
  copyHeld,
  isChecked,
  PRAGMA_LUT_FILES,
  PRINT,
  pragmaLutsListed,
  printRow,
} from "../support/pragmaLuts.ts";

vi.mock("../../../web/flow/livePictures.ts", async () =>
  (await import("../support/livePictures.ts")).fakeLivePictures(),
);

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchPragmaLuts: async () => PRAGMA_LUT_FILES,
  postCopyLut: vi.fn(),
}));

const PHOTO = fileMedia("space:photo.jpg", "a".repeat(64), "image/jpeg", { width: 40, height: 30 });
const OTHER = fileMedia("space:other.jpg", "b".repeat(64), "image/jpeg", { width: 40, height: 30 });
const TEAL = fileMedia("space:looks/teal.cube", "c".repeat(64), "text/plain");

const bright = (brightness: number): AdjustmentLayerLook => ({
  filter: "brightness-contrast",
  brightness,
  contrast: 100,
});
const gray = (amount: number): AdjustmentLayerLook => ({ filter: "grayscale", amount });
const image = (media: Media) => ({ media: { type: "image" as const, ...media } });

const wire = (source: string, target: string, sourcePort = "media"): FlowEdgeInstance => ({
  id: `${source}>${target}`,
  source,
  sourcePort,
  target,
  targetPort: "media",
});

/** Load Image, then each of `nodes` in turn, their cards built. */
function chain(...nodes: FlowNodeInstance[]) {
  const edges = nodes.map((each, at) => (at ? wire(nodes[at - 1].id, each.id) : wire("load", each.id, "image")));
  const made = setup(edges);
  made.graph.nodes.push(node("loadImage", { imagePath: "photo.jpg" }, { id: "load" }), ...nodes);
  const els = new Map(nodes.map((each) => [each.id, made.cards.build(each)]));
  return {
    ...made,
    els,
    card: (id: string) => els.get(id) as HTMLElement,
    rebuild(id: string) {
      const flowNode = made.graph.nodes.find((each) => each.id === id) as FlowNodeInstance;
      els.set(id, made.cards.build(flowNode));
    },
    /** The picture a card shows, by its id, or none. */
    shows: (id: string) => shownOn(els.get(id)),
    fails: (id: string, problem: string) => failOn(els.get(id), problem),
    /** A run's or a refresh's results: what Load Image gave, and each node
     * after it. */
    results(source: Media, ...gave: (Media | undefined)[]) {
      const outputs = new Map<string, Record<string, PortValue>>([
        ["load", { image: { type: "image" as const, ...source } }],
        ...nodes.flatMap((each, at) => {
          const media = gave[at];
          return media ? [[each.id, image(media)] as const] : [];
        }),
      ]);
      made.cards.showRunResult({ outputs, errors: new Map() });
    },
  };
}

const slider = (el: HTMLElement, label: string) =>
  el.querySelector(`.slider-row-slider[aria-label="${label}"]`) as HTMLInputElement;
function drag(el: HTMLElement, label: string, value: number): void {
  const input = slider(el, label);
  input.value = String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function release(el: HTMLElement, label: string): void {
  slider(el, label).dispatchEvent(new Event("change", { bubbles: true }));
}

describe("an adjustment card's picture", () => {
  it("fills only two-way adjustments from the center", () => {
    const { card } = chain(node("hueSaturation"), node("brightnessContrast"), node("vignette"));
    const centered = (id: string) =>
      [...card(id).querySelectorAll(".number-box.centered input[type=range]")].map((input) =>
        input.getAttribute("aria-label"),
      );
    expect(centered("hueSaturation-1")).toEqual(["Hue", "Saturation", "Lightness"]);
    expect(centered("brightnessContrast-1")).toEqual(["Brightness", "Contrast"]);
    expect(centered("vignette-1")).toEqual(["Roundness"]);
  });

  it("previews the changes up to the chosen card, including a drag not yet saved", () => {
    const first = node("brightnessContrast");
    const second = node("grayscale", {}, { label: "Proof" });
    const { card, cards, deps, results } = chain(first, second);
    const picture = (id: string) => card(id).querySelector(".flow-card-picture") as HTMLCanvasElement;
    const proof = picture(second.id);
    proof.click();
    expect(deps.previewResult).not.toHaveBeenCalled();

    results(PHOTO, PHOTO, adjustMedia(PHOTO, gray(100)));
    drag(card(first.id), "Brightness", 150);
    const brighter = adjustMedia(PHOTO, bright(150));
    picture(first.id).click();
    expect(deps.previewResult).toHaveBeenCalledWith(expect.objectContaining({ media: brighter }));
    expect(proof.closest(".nodrag")).not.toBeNull();
    expect(proof.getAttribute("aria-label")).toBe("Preview Proof");
    proof.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(deps.previewResult).toHaveBeenLastCalledWith({ name: "Proof", media: adjustMedia(brighter, gray(100)) });
    expect(deps.persistGraph).not.toHaveBeenCalled();

    cards.emptyResults([second.id]);
    proof.click();
    expect(deps.previewResult).toHaveBeenCalledTimes(2);
  });

  it("sits under the settings, a LUT's file and field included", () => {
    const { card } = chain(node("curves"), node("lut"));
    for (const id of ["curves-1", "lut-1"]) {
      const parts = [...(card(id).querySelector(".flow-adjustment") as HTMLElement).children];
      expect(parts.map((part) => part.classList[0]).slice(0, 2)).toEqual([
        "canvas-layer-settings-body",
        "flow-card-media",
      ]);
    }
  });

  it("shows a drag down the whole chain at once, and keeps only where it is let go", () => {
    const first = node("brightnessContrast");
    const { cards, deps, card, shows, results } = chain(first, node("grayscale"), node("sepia"));
    const last = (media: Media) => adjustMedia(adjustMedia(media, gray(100)), { filter: "sepia", amount: 100 });
    results(PHOTO, PHOTO, adjustMedia(PHOTO, gray(100)), last(PHOTO));
    expect([shows(first.id), shows("sepia-1")]).toEqual([PHOTO.id, last(PHOTO).id]);

    drag(card(first.id), "Brightness", 150);
    const brighter = adjustMedia(PHOTO, bright(150));
    expect([shows(first.id), shows("sepia-1")]).toEqual([brighter.id, last(brighter).id]);
    expect(first.config).toEqual({});
    expect(deps.persistGraph).not.toHaveBeenCalled();

    release(card(first.id), "Brightness");
    expect(first.config).toEqual({ adjust: "brightness(150%) contrast(100%)" });
    expect(deps.persistGraph).toHaveBeenCalledOnce();
    expect(shows("sepia-1")).toBe(last(brighter).id);
    expect(cards.refreshes(first.id)).toBe(true);
  });

  it("tries a header preset across the chain, keeping only a changed grade on the node", ({ onTestFinished }) => {
    const grade = node("colorGrading");
    const proof = node("grayscale");
    const { card, deps, shows, results, opened } = chain(grade, proof);
    results(PHOTO, PHOTO, adjustMedia(PHOTO, gray(100)));
    const panel = card(grade.id);
    document.body.append(panel);
    onTestFinished(() => panel.remove());
    const picker = panel.querySelector<HTMLButtonElement>(
      '.flow-node-title [aria-label="Color grading presets: Custom"]',
    );
    expect.assert(picker);
    expect(picker.closest(".nodrag")).not.toBeNull();
    const choice = (name: string) => {
      picker.click();
      const row = opened.at(-1)?.items?.find((item) => item.label === name);
      expect.assert(row);
      return row;
    };
    const amber = choice("Amber");
    expect(opened.at(-1)?.clearOf).toBe(panel);
    const preset = GRADING_PRESETS.find(({ name }) => name === "Amber");
    expect.assert(preset);
    const graded = adjustMedia(PHOTO, { filter: "color-grading", grading: preset.grading });
    amber.preview?.show();
    expect(slider(panel, "Hue").value).toBe(String(preset.grading.midtones.hue));
    expect([shows(grade.id), shows(proof.id)]).toEqual([graded.id, adjustMedia(graded, gray(100)).id]);
    amber.preview?.end();
    expect(slider(panel, "Hue").value).toBe("0");
    expect([shows(grade.id), shows(proof.id)]).toEqual([PHOTO.id, adjustMedia(PHOTO, gray(100)).id]);
    expect(grade.config).toEqual({});
    expect(deps.persistGraph).not.toHaveBeenCalled();
    void amber.run?.({} as never, undefined);
    expect(picker.textContent).toBe("Amber");
    expect(grade.config).toEqual({ adjust: `color-grading(${formatGrading(preset.grading)})` });
    void choice("Custom").run?.({} as never, undefined);
    expect(picker.textContent).toBe("Custom");
    expect(shows(grade.id)).toBe(graded.id);
    void choice("Amber").run?.({} as never, undefined);
    expect(picker.textContent).toBe("Amber");
    expect(deps.persistGraph).toHaveBeenCalledOnce();
    drag(panel, "Tint", 5);
    release(panel, "Tint");
    expect(picker.textContent).toBe("Custom");
    const reset = panel.querySelector<HTMLButtonElement>('.flow-node-title [aria-label="Reset color grading"]');
    expect.assert(reset);
    reset.focus();
    reset.click();
    expect(document.activeElement).toBe(picker);
    expect(grade.config).toEqual({ adjust: "color-grading(neutral)" });
    expect(deps.persistGraph).toHaveBeenCalledTimes(3);
  });

  it("previews a tonal range on the incoming picture without passing the mask down the chain", () => {
    const grade = node("colorGrading");
    const proof = node("grayscale");
    const { card, deps, shows, results } = chain(grade, proof);
    results(PHOTO, PHOTO, adjustMedia(PHOTO, gray(100)));
    const panel = card(grade.id);
    const picture = panel.querySelector(".flow-card-picture") as HTMLCanvasElement;
    drag(panel, "Saturation", 75);
    const graded = adjustMedia(PHOTO, {
      filter: "color-grading",
      grading: { ...DEFAULT_GRADING, midtones: { ...DEFAULT_WHEEL, saturation: 75 } },
    });
    const after = adjustMedia(graded, gray(100));
    expect([shows(grade.id), shows(proof.id)]).toEqual([graded.id, after.id]);
    release(panel, "Saturation");
    const mask = panel.querySelector('[aria-label="Preview shadows"]') as HTMLElement;
    mask.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    expect(picture.style.filter).toContain("preview-shadows");
    expect([shows(grade.id), shows(proof.id)]).toEqual([PHOTO.id, after.id]);
    mask.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
    expect(picture.style.filter).toBe("");
    expect([shows(grade.id), shows(proof.id)]).toEqual([graded.id, after.id]);
    expect(grade.config).toEqual({ adjust: "color-grading(midtones(0 0 75 0))" });
    expect(deps.persistGraph).toHaveBeenCalledOnce();
  });

  it("isn't put back by a refresh that started before the last change", () => {
    const { card, shows, results } = chain(node("brightnessContrast"), node("grayscale"));
    results(PHOTO, PHOTO, adjustMedia(PHOTO, gray(100)));
    drag(card("brightnessContrast-1"), "Brightness", 150);
    results(PHOTO, PHOTO, adjustMedia(PHOTO, gray(100)));
    expect(shows("grayscale-1")).toBe(adjustMedia(adjustMedia(PHOTO, bright(150)), gray(100)).id);
  });

  it("leaves a card alone that no refresh or run gave a picture, as a disabled node's", () => {
    const { card, shows, results } = chain(node("brightnessContrast"), node("grayscale"));
    results(PHOTO, PHOTO);
    drag(card("brightnessContrast-1"), "Brightness", 150);
    expect(shows("grayscale-1")).toBeUndefined();
  });

  it("stays as a run starts, and goes when the run leaves the node without one", () => {
    const { cards, shows, results } = chain(node("brightnessContrast"), node("grayscale"));
    results(PHOTO, PHOTO, adjustMedia(PHOTO, gray(100)));
    cards.clearRunState();
    expect(shows("grayscale-1")).toBeDefined();
    const failed = { outputs: new Map(), errors: new Map([["brightnessContrast-1", "No."]]) };
    cards.showRunResult({ ...failed, skipped: new Map([["grayscale-1", "brightnessContrast-1"]]) });
    expect([shows("brightnessContrast-1"), shows("grayscale-1")]).toEqual([undefined, undefined]);
  });

  it("goes when a refresh finds nothing coming in", () => {
    const { cards, shows, results } = chain(node("grayscale"));
    results(PHOTO, adjustMedia(PHOTO, gray(100)));
    cards.emptyResults(["grayscale-1"]);
    expect(shows("grayscale-1")).toBeUndefined();
  });

  it("follows Undo down the chain before any refresh, and goes with its wire", () => {
    const first = node("brightnessContrast", { adjust: "brightness(150%) contrast(100%)" });
    const { graph, rebuild, shows, results } = chain(first, node("grayscale"));
    const brighter = adjustMedia(PHOTO, bright(150));
    results(PHOTO, brighter, adjustMedia(brighter, gray(100)));

    first.config = {};
    rebuild(first.id);
    expect([shows(first.id), shows("grayscale-1")]).toEqual([PHOTO.id, adjustMedia(PHOTO, gray(100)).id]);

    graph.edges = graph.edges.filter((edge) => edge.target !== first.id);
    rebuild(first.id);
    expect(shows(first.id)).toBeUndefined();
  });

  it("says why it can't be drawn, and is tried again when it is given again", () => {
    const { card, fails, shows, results } = chain(node("grayscale"));
    results(PHOTO, adjustMedia(PHOTO, gray(100)));
    fails("grayscale-1", `Couldn't load "/photo.jpg"`);
    const says = () => card("grayscale-1").querySelector<HTMLElement>(".flow-adjustment > .flow-node-detail");
    expect([shows("grayscale-1"), says()?.hidden, says()?.textContent]).toEqual([
      undefined,
      false,
      `Couldn't load "/photo.jpg"`,
    ]);
    results(PHOTO, adjustMedia(PHOTO, gray(100)));
    expect([shows("grayscale-1"), says()?.hidden]).toEqual([adjustMedia(PHOTO, gray(100)).id, true]);
  });

  it("gives Levels the picture coming in to count, while there is one", () => {
    const { cards, card, results } = chain(node("levels", { adjust: "levels(rgb(20 1 255 0 255))" }));
    const sample = () => card("levels-1").querySelector(".canvas-levels > .canvas-levels-sample");
    expect(sample()).toBeNull();
    results(PHOTO, adjustMedia(PHOTO, { filter: "levels", levels: {} }));
    expect(askedOf(sample())).toBe(PHOTO.id);
    cards.emptyResults(["levels-1"]);
    expect(sample()).toBeNull();
  });
});

describe("an adjustment card's settings", () => {
  it("saves the vignette color independently of its strength", () => {
    const vignette = node("vignette");
    const { card, rebuild, deps } = chain(vignette);
    const swatch = () => card(vignette.id).querySelector<HTMLButtonElement>(".canvas-text-swatch");
    expect(swatch()?.getAttribute("aria-label")).toBe("Vignette color: #000000");
    swatch()?.click();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="Purple"]')?.click();
    expect(vignette.config.adjust).toBe("vignette(#9751d7 50 75 50)");
    expect(deps.persistGraph).toHaveBeenCalledOnce();
    slider(card(vignette.id), "Amount").dispatchEvent(new MouseEvent("dblclick"));
    expect(vignette.config.adjust).toBe("vignette(#9751d7 0 75 50)");
    rebuild(vignette.id);
    expect(swatch()?.getAttribute("aria-label")).toBe("Vignette color: #9751d7");
    expect(slider(card(vignette.id), "Amount").value).toBe("0");
    swatch()?.click();
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="Default"]')?.click();
    expect(vignette.config.adjust).toBe("vignette(#000000 0 75 50)");
  });

  it("mix a channel as a canvas does, and give the picture back as it came once reset", () => {
    const mixer = node("channelMixer");
    const { card, shows, results } = chain(mixer);
    results(PHOTO, PHOTO);
    drag(card(mixer.id), "Blue", 40);
    const mixed = adjustMedia(PHOTO, { filter: "channel-mixer", mixer: { r: [100, 0, 40, 0] } });
    expect([shows(mixer.id), mixer.config.adjust]).toEqual([mixed.id, undefined]);
    release(card(mixer.id), "Blue");
    expect(mixer.config.adjust).toBe("channel-mixer(r(100 0 40 0))");
    card(mixer.id).querySelector<HTMLButtonElement>('button[aria-label="Reset all channels"]')?.click();
    expect([shows(mixer.id), mixer.config.adjust]).toEqual([PHOTO.id, "channel-mixer(r(100 0 0 0))"]);
  });

  it("aren't offered where this version can't read them, which its foot says in amber", () => {
    const { cards, card } = chain(node("sepia", { adjust: "sepia(teal)" }));
    expect(card("sepia-1").querySelector(".canvas-layer-settings-body")?.children).toHaveLength(0);
    cards.showProblems();
    const foot = () => card("sepia-1").querySelector(".flow-node-problem")?.textContent;
    const problem = `This version of Pragma can't read the settings "sepia(teal)". It reads ones like "sepia(100%)".`;
    expect(foot()).toBe(problem);
    // A refresh fails the node in the same words.
    cards.showNote("sepia-1", problem);
    expect(foot()).toBe(problem);
  });

  it("can't be changed in a locked Flow", () => {
    const made = setup();
    made.deps.fileLocked = () => true;
    const el = made.cards.build(node("brightnessContrast"));
    expect(slider(el, "Brightness").disabled).toBe(true);
    const vignette = made.cards.build(node("vignette"));
    expect(vignette.querySelector<HTMLButtonElement>(".canvas-text-swatch")?.disabled).toBe(true);
    expect(slider(vignette, "Amount").disabled).toBe(true);
    const lut = made.cards.build(node("lut"));
    expect(lut.querySelector<HTMLButtonElement>(".canvas-lut-picker")?.disabled).toBe(true);
    const grade = made.cards.build(node("colorGrading"));
    expect(grade.querySelector<HTMLButtonElement>('[aria-label="Midtones color wheel"]')?.disabled).toBe(true);
    expect(grade.querySelector<HTMLButtonElement>('[aria-label="Color grading presets: Custom"]')?.disabled).toBe(true);
    expect(slider(grade, "Midtone detail").disabled).toBe(true);
  });
});

describe("the LUT node's card", () => {
  afterEach(() => setPresets({ folders: [] }));

  const picker = (el: HTMLElement) => el.querySelector(".canvas-lut-picker") as HTMLButtonElement;
  const chip = (el: HTMLElement) => el.querySelector(".flow-space-drop") as HTMLElement;
  const named = (el: HTMLElement) => picker(el).textContent;

  function lutChain(
    config: Record<string, unknown> = {},
    read: () => Promise<unknown> = async () => ({ kind: "lut", digest: TEAL.id }),
    allowed = true,
  ) {
    const lut = node("lut", config);
    const edges = [wire("load", lut.id, "image"), wire(lut.id, "grayscale-1")];
    const made = setup(edges);
    vi.mocked(made.deps.read).mockImplementation(read as never);
    vi.mocked(made.deps.ensureCapability).mockResolvedValue(allowed);
    made.graph.nodes.push(node("loadImage", {}, { id: "load" }), lut, node("grayscale"));
    const el = made.cards.build(lut);
    const after = made.cards.build(made.graph.nodes[2]);
    const shows = (card: HTMLElement) => askedOf(card.querySelector(".flow-card-picture"));
    const reads = (card: HTMLElement) => readsOf(card.querySelector(".flow-card-picture"));
    const results = (gave: Media) =>
      made.cards.showRunResult({
        outputs: new Map<string, Record<string, PortValue>>([
          ["load", { image: { type: "image" as const, ...PHOTO } }],
          [lut.id, image(gave)],
          ["grayscale-1", image(adjustMedia(gave, gray(100)))],
        ]),
        errors: new Map(),
      });
    const rows = () => (made.opened.at(-1)?.items ?? []) as MenuItem[];
    return { ...made, lut, el, after, shows, reads, results, rows };
  }

  // Under the field, it would cover the picture its rows are drawn on.
  it("opens its menu beside the card", () => {
    const { el, opened } = lutChain();
    picker(el).click();
    expect(opened.at(-1)?.clearOf).toBe(el.closest(".flow-node"));
    expect(el.closest(".flow-node")).not.toBeNull();
  });

  it("draws a file once it is read, and the cards after it", async () => {
    const { el, after, lut, shows, results, deps } = lutChain();
    results(PHOTO);
    expect(named(el)).toBe("None");

    drop(chip(el), "looks/teal.cube");
    expect(lut.config).toEqual({ lutPath: "looks/teal.cube" });
    expect(shows(el)).toBe(PHOTO.id);
    await vi.waitFor(() => expect(shows(el)).toBe(throughLutFile(PHOTO, TEAL).id));
    expect(shows(after)).toBe(adjustMedia(throughLutFile(PHOTO, TEAL), gray(100)).id);
    expect(named(el)).toBe("teal");
    // Read once the drop is on disk, under the permission the drag gave.
    expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "readFile", path: "looks/teal.cube" }, true);
  });

  it("takes a drop on its picture too, and refuses a file that is no LUT", async () => {
    const { el, lut } = lutChain();
    drop(el.querySelector(".flow-card-picture") as HTMLElement, "looks/teal and gold.cube");
    expect(lut.config).toEqual({ lutPath: "looks/teal%20and%20gold.cube" });
    await vi.waitFor(() => expect(named(el)).toBe("teal and gold"));
    drop(chip(el), "notes/look.md");
    expect(lut.config).toEqual({ lutPath: "looks/teal%20and%20gold.cube" });
    expect(chip(el).textContent).toBe('"notes/look.md" is not a LUT file: a .cube file');
  });

  it("tries each of Pragma's looks while it is pointed at, and a pick takes the file's place", async () => {
    const { el, lut, shows, results, rows, deps } = lutChain({ lutPath: "looks/teal.cube" });
    results(throughLutFile(PHOTO, TEAL));
    await vi.waitFor(() => expect(shows(el)).toBe(throughLutFile(PHOTO, TEAL).id));
    picker(el).click();
    const look = rows().find((row) => row.preview && row.label !== "None") as MenuItem;
    look.preview?.show();
    const tried = shows(el);
    expect(tried).not.toBe(throughLutFile(PHOTO, TEAL).id);
    look.preview?.end();
    expect(shows(el)).toBe(throughLutFile(PHOTO, TEAL).id);
    expect(lut.config).toEqual({ lutPath: "looks/teal.cube" });

    void look.run?.({} as never, undefined);
    expect(Object.keys(lut.config)).toEqual(["adjust"]);
    expect(shows(el)).toBe(tried);
    expect(deps.persistGraph).toHaveBeenCalledOnce();
    expect(chip(el).textContent).toBe("Drag a LUT file here");
    expect(chip(el).dataset.tooltip).toBeUndefined();
  });

  it.each([
    ["looks/teal.cube", "space:looks/teal.cube", "teal"],
    ["lib:film/negative.cube", "lib:film/negative.cube", "negative"],
  ])(
    "draws %s from a preset folder while it is pointed at, and a pick takes it as a drag would",
    async (path, address, name) => {
      setPresets({
        folders: [
          {
            kind: "luts",
            written: "looks/",
            path: "looks",
            luts: [{ kind: "lut", name: "teal.cube", path: "looks/teal.cube" }],
          },
          {
            kind: "luts",
            written: "lib:film/",
            path: "lib:film",
            library: { id: "film", label: "Film" },
            luts: [{ kind: "lut", name: "negative.cube", path: "lib:film/negative.cube" }],
          },
        ],
      });
      const { el, after, lut, shows, reads, results, rows, deps } = lutChain();
      results(PHOTO);
      picker(el).click();
      const row = rows().find((each) => each.label === name) as MenuItem;
      row.preview?.show();
      expect([reads(el), reads(after)]).toEqual([
        ["space:photo.jpg", address],
        ["space:photo.jpg", address],
      ]);
      row.preview?.end();
      expect(shows(el)).toBe(PHOTO.id);
      expect(lut.config).toEqual({});
      expect(deps.read).not.toHaveBeenCalled();
      expect(deps.ensureCapability).not.toHaveBeenCalled();

      void row.run?.({} as never, undefined);
      expect(lut.config).toEqual({ lutPath: path });
      expect(deps.persistGraph).toHaveBeenCalledOnce();
      // Drawn on while the file is being read.
      expect(reads(el)).toEqual(["space:photo.jpg", address]);
      const file = fileMedia(address, TEAL.id, "text/plain");
      await vi.waitFor(() => expect(shows(el)).toBe(throughLutFile(PHOTO, file).id));
      expect(vi.mocked(deps.ensureCapability).mock.calls).toEqual([[{ type: "readFile", path }, true]]);
      expect(named(el)).toBe(name);
    },
  );

  describe("a LUT file Pragma ships", () => {
    const WRITTEN = "presets/luts/Photo/Print%20%28warm%29.cube";
    beforeEach(() => void vi.mocked(postCopyLut).mockReset().mockResolvedValue({ path: COPY, made: true }));

    // The menu open over the card, and the file's row in it.
    async function offered(config: Record<string, unknown> = {}) {
      await pragmaLutsListed();
      const made = lutChain(config);
      made.results(PHOTO);
      picker(made.el).click();
      const pickRow = (row: MenuItem | undefined) => void row?.run?.({} as never, undefined);
      return { ...made, print: printRow(made.rows()), pickRow };
    }

    it("is drawn from Pragma's own while it is pointed at, and a pick links the space's copy of it", async () => {
      const { el, lut, shows, reads, deps, rows, print, pickRow } = await offered();
      print.preview?.show();
      expect(reads(el)).toEqual(["space:photo.jpg", PRINT]);
      print.preview?.end();
      expect([shows(el), lut.config]).toEqual([PHOTO.id, {}]);
      expect(postCopyLut).not.toHaveBeenCalled();

      pickRow(print);
      expect(lut.config).toEqual({});
      await vi.waitFor(() => expect(lut.config).toEqual({ lutPath: WRITTEN }));
      expect(vi.mocked(postCopyLut).mock.calls).toEqual([[PRINT]]);
      expect(vi.mocked(deps.ensureCapability).mock.calls).toEqual([[{ type: "readFile", path: WRITTEN }, true]]);
      expect(deps.persistGraph).toHaveBeenCalledOnce();
      expect(named(el)).toBe("Print (warm)");

      setPresets(copyHeld());
      picker(el).click();
      expect(rows().map((row) => row.label)).not.toContain("This space");
      expect(isChecked(printRow(rows()))).toBe(true);
    });

    it("gives way to what is picked while its copy is made", async () => {
      const { lut, rows, deps, print, pickRow } = await offered();
      let land = (_: { path: string; made: boolean }) => {};
      vi.mocked(postCopyLut).mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
      pickRow(print);
      pickRow(rows().find((row) => row.label === "Panchromatic"));
      const chosen = { ...lut.config };
      expect(Object.keys(chosen)).toEqual(["adjust"]);
      land({ path: COPY, made: true });
      await new Promise((resolve) => setTimeout(resolve));
      expect(lut.config).toEqual(chosen);
      expect(deps.persistGraph).toHaveBeenCalledOnce();
    });

    it("changes nothing when it can't be copied, which the card says", async () => {
      const { el, lut, deps, print, pickRow } = await offered({ lutPath: "looks/teal.cube" });
      const problem = '"looks/Photo" is in the way of the LUT\'s folder';
      vi.mocked(postCopyLut).mockRejectedValueOnce(new ApiError(problem, 409));
      pickRow(print);
      await vi.waitFor(() => expect(chip(el).textContent).toBe(problem));
      expect(lut.config).toEqual({ lutPath: "looks/teal.cube" });
      expect(deps.persistGraph).not.toHaveBeenCalled();
    });
  });

  it("draws a file that changed on disk as the run read it, and not one the node no longer names", () => {
    const { el, lut, shows, results } = lutChain({ lutPath: "looks/teal.cube" });
    const changed = fileMedia("space:looks/teal.cube", "d".repeat(64), "text/plain");
    results(throughLutFile(PHOTO, changed));
    expect(shows(el)).toBe(throughLutFile(PHOTO, changed).id);

    lut.config.lutPath = "looks/other.cube";
    results(throughLutFile(OTHER, TEAL));
    expect(shows(el)).not.toBe(throughLutFile(PHOTO, TEAL).id);
  });

  it("asks once for a file the saved Flow names, and marks one that is gone", async () => {
    const read = async () => Promise.reject(new ApiError("/looks/teal.cube is missing", 404));
    const gone = lutChain({ lutPath: "looks/teal.cube" }, read);
    await vi.waitFor(() => expect(chip(gone.el).classList.contains("missing")).toBe(true));
    const asked = [{ type: "readFile", path: "looks/teal.cube" }, false];
    expect(vi.mocked(gone.deps.ensureCapability).mock.calls).toEqual([asked]);
    picker(gone.el).click();
    expect(gone.rows()).toContainEqual(expect.objectContaining({ label: "teal", detail: "Missing" }));

    const refused = vi.fn(async () => Promise.reject(new ApiError("Not allowed", 403)));
    const denied = lutChain({ lutPath: "looks/teal.cube" }, refused, false);
    await new Promise((resolve) => setTimeout(resolve));
    expect(refused).not.toHaveBeenCalled();
    denied.cards.emptyResults([denied.lut.id]);
    await vi.waitFor(() => expect(refused).toHaveBeenCalled());
    expect(chip(denied.el).classList.contains("missing")).toBe(false);

    // Allowed since, a refresh finds no file and leaves the card empty.
    refused.mockImplementation(read);
    denied.cards.emptyResults([denied.lut.id]);
    await vi.waitFor(() => expect(chip(denied.el).classList.contains("missing")).toBe(true));
    expect(vi.mocked(denied.deps.ensureCapability).mock.calls).toEqual([asked]);
  });
});
