// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { AdjustmentLayerLook } from "../../../src/protocol/canvasFile.ts";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import { adjustMedia } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import type { FlowEdgeInstance, FlowNodeInstance } from "../../../src/protocol/types.ts";
import type { MenuItem } from "../../../web/services/menus.ts";
import { shownOn } from "../support/livePictures.ts";
import { node, setup } from "../support/nodeCards.ts";

vi.mock("../../../web/flow/livePictures.ts", async () =>
  (await import("../support/livePictures.ts")).fakeLivePictures(),
);

const PHOTO = fileMedia("space:photo.jpg", "a".repeat(64), "image/jpeg", { width: 40, height: 30 });
const OTHER = fileMedia("space:other.jpg", "b".repeat(64), "image/jpeg", { width: 40, height: 30 });

const bright = (brightness: number): AdjustmentLayerLook => ({
  filter: "brightness-contrast",
  brightness,
  contrast: 100,
});
const image = (media: Media): PortValue => ({ type: "image", ...media });

const wire = (source: string, sourcePort: string, target: string, targetPort: string): FlowEdgeInstance => ({
  id: `${source}>${target}`,
  source,
  sourcePort,
  target,
  targetPort,
});

/** Load Image into Brightness/Contrast into Save Image, the last two drawn. */
function saving(config: Record<string, unknown> = {}) {
  const made = setup([wire("load", "image", "bright", "media"), wire("bright", "media", "save", "image")]);
  const adjust = node("brightnessContrast", {}, { id: "bright" });
  const save = node("saveImage", { folderPath: "shots", name: "kite", ...config }, { id: "save" });
  made.graph.nodes.push(node("loadImage", { imagePath: "photo.jpg" }, { id: "load" }), adjust, save);
  const els = new Map([adjust, save].map((each) => [each.id, made.cards.build(each)]));
  const card = (id: string) => els.get(id) as HTMLElement;
  const field = (label: string) =>
    [...card("save").querySelectorAll<HTMLElement>(".flow-config-field")].find(
      (each) => each.querySelector(".flow-config-label")?.textContent === label,
    ) as HTMLElement;
  return {
    ...made,
    adjust,
    save,
    card,
    field,
    shows: (id: string) => shownOn(els.get(id)),
    foot: () =>
      [...card("save").querySelectorAll<HTMLElement>(".flow-node-error, .flow-node-skipped")]
        .filter((each) => !each.hidden)
        .map((each) => each.textContent),
    rebuild(each: FlowNodeInstance) {
      els.set(each.id, made.cards.build(each));
    },
    /** The rows of a field's menu, opened. */
    menuOf(label: string) {
      field(label).querySelector<HTMLElement>(".flow-picker")?.click();
      return (made.opened.at(-1)?.items ?? []) as MenuItem[];
    },
    outputs: (source: Media, more: Record<string, Record<string, PortValue>> = {}) =>
      new Map<string, Record<string, PortValue>>([
        ["load", { image: image(source) }],
        ["bright", { media: image(source) }],
        ...Object.entries(more),
      ]),
  };
}

const drag = (el: HTMLElement, label: string, value: number) => {
  const input = el.querySelector(`.slider-row-slider[aria-label="${label}"]`) as HTMLInputElement;
  input.value = String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("a Save Image card's settings", () => {
  it("come in the order they make a file, under its picture and over Save", () => {
    const { card } = saving();
    const parts = [
      ".flow-picture-box",
      '[data-handleid="name"]',
      ".flow-space-drop",
      ".flow-config-field",
      ".flow-node-save",
    ].map((part) => card("save").querySelector(part) as Element);
    expect(parts.every(Boolean)).toBe(true);
    const after = (a: Element, b: Element) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(parts.slice(1).every((part, at) => after(parts[at], part))).toBe(true);
    expect([...card("save").querySelectorAll(".flow-config-label")].map((each) => each.textContent)).toEqual([
      "Format",
      "Quality",
      "If the name is taken",
    ]);
  });

  it("says what a JPEG does to transparency, and offers a quality only for the formats that take one", () => {
    const { save, field, menuOf } = saving();
    expect(field("Quality").hidden).toBe(true);
    const formats = menuOf("Format");
    expect(formats.map((row) => [row.label, row.detail])).toEqual([
      ["PNG", undefined],
      ["JPEG", "transparent areas turn white"],
      ["WebP", undefined],
    ]);
    void formats[1].run?.({} as never, undefined);
    expect([save.config.format, field("Quality").hidden]).toEqual(["jpeg", false]);
    void menuOf("Format")[0].run?.({} as never, undefined);
    expect(field("Quality").hidden).toBe(true);
  });

  it("holds the quality to 1 to 100, with 90 for a blank", () => {
    const { save, field } = saving({ format: "webp" });
    const box = field("Quality").querySelector("input") as HTMLInputElement;
    const type = (typed: string, event: string) => {
      box.value = typed;
      box.dispatchEvent(new Event(event, { bubbles: true }));
      return [box.value, save.config.quality];
    };
    expect(box.value).toBe("90");
    // Saved within the range at once: a run can start before the box is left.
    expect(type("120", "input")).toEqual(["120", "100"]);
    expect(type("120", "change")).toEqual(["100", "100"]);
    expect(type("-5", "input")).toEqual(["5", "5"]);
    expect(type("0", "change")).toEqual(["1", "1"]);
    expect(type("", "change")).toEqual(["90", "90"]);
    field("Quality").querySelector<HTMLElement>(".flow-int-stepper-more")?.click();
    expect([box.value, save.config.quality]).toEqual(["91", "91"]);
  });

  it("says what each choice for a taken name does", () => {
    const { save, field, menuOf } = saving();
    const rows = menuOf("If the name is taken");
    expect(rows.map((row) => [row.label, row.detail])).toEqual([
      ["Auto-increment", "saves name_001"],
      ["Overwrite", "replaces the file"],
      ["Skip", "keeps the file"],
      ["Error", "stops"],
    ]);
    expect(field("If the name is taken").querySelector(".picker-choices > .current")?.textContent).toBe(
      "Auto-increment",
    );
    void rows[2].run?.({} as never, undefined);
    expect(save.config.ifNameTaken).toBe("skip");
  });

  it("saves from its own button, which stops the save while it goes", () => {
    const { cards, card, deps } = saving();
    const button = card("save").querySelector(".flow-node-save") as HTMLButtonElement;
    expect([button.textContent, button.dataset.tooltip]).toEqual([
      "Save",
      "Saves this image at full size. Nothing is generated.",
    ]);
    button.click();
    expect(deps.generate).toHaveBeenCalledWith("save");
    cards.showGenerating("save", true);
    expect([button.textContent, button.dataset.tooltip]).toEqual(["Stop", "Stop this save"]);
    cards.showGenerating("save", false);
    expect(button.textContent).toBe("Save");
  });
});

describe("a Save Image card's picture", () => {
  it("previews the picture on its wire without saving or following an earlier save's path", () => {
    const { cards, card, deps, outputs } = saving();
    const picture = card("save").querySelector(".flow-card-picture") as HTMLCanvasElement;
    const saved = { save: { path: { type: "text", value: "/shots/kite.png" } as PortValue } };
    cards.showRunResult({ outputs: outputs(PHOTO, saved), errors: new Map() });
    expect(picture.getAttribute("aria-label")).toBe("Preview Save Image");
    expect(picture.closest(".nodrag")).not.toBeNull();
    drag(card("bright"), "Brightness", 150);
    picture.click();
    expect(deps.previewResult).toHaveBeenCalledWith({ name: "Save Image", media: adjustMedia(PHOTO, bright(150)) });

    cards.showBrought("save", undefined);
    picture.click();
    expect(deps.previewResult).toHaveBeenCalledOnce();
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.ensureCapability).not.toHaveBeenCalled();
  });

  it("is what its wire brings, with none until something does", () => {
    const { cards, card, shows, outputs } = saving();
    expect((card("save").querySelector(".flow-picture-box") as HTMLElement).hidden).toBe(true);
    expect(cards.showsBrought("save")).toBe(true);
    cards.showBrought("save", outputs(PHOTO));
    expect(shows("save")).toBe(PHOTO.id);
    cards.showBrought("save", undefined);
    expect(shows("save")).toBeUndefined();
  });

  it("follows a drag on the adjustment before it, and goes on when its card is drawn again", () => {
    const { cards, card, shows, outputs, rebuild, save, graph } = saving();
    cards.showRunResult({ outputs: outputs(PHOTO), errors: new Map() });
    drag(card("bright"), "Brightness", 150);
    const brighter = adjustMedia(PHOTO, bright(150));
    expect(shows("save")).toBe(brighter.id);

    rebuild(save);
    expect(shows("save")).toBe(brighter.id);
    graph.edges = graph.edges.filter((edge) => edge.target !== "save");
    rebuild(save);
    expect(shows("save")).toBeUndefined();
  });

  it("stays through a run refused before it, and goes when the node before it fails", () => {
    const { cards, shows, outputs } = saving();
    cards.showRunResult({ outputs: outputs(PHOTO), errors: new Map() });
    cards.clearRunState();
    cards.showRunResult({ outputs: new Map(), errors: new Map([["save", "There is no folder here"]]) });
    expect(shows("save")).toBe(PHOTO.id);
    cards.showRunResult({ outputs: new Map(), errors: new Map([["bright", "No."]]) });
    expect(shows("save")).toBeUndefined();
  });

  it("says under Save what was saved, until the card shows another picture", () => {
    const { cards, foot, outputs } = saving();
    const saved = { save: { path: { type: "text", value: "/shots/kite.png" } as PortValue } };
    const reports = new Map([["save", ["Saved as kite.png."]]]);
    cards.showRunResult({ outputs: outputs(PHOTO, saved), errors: new Map(), reports });
    expect(foot()).toEqual(["Saved as kite.png."]);
    cards.showBrought("save", outputs(PHOTO));
    expect(foot()).toEqual(["Saved as kite.png."]);
    cards.showBrought("save", outputs(OTHER));
    expect(foot()).toEqual([]);
  });

  it("keeps a failure when the picture changes, since nobody has seen to it", () => {
    const { cards, foot, outputs } = saving();
    const errors = new Map([["save", 'There is already a file named "kite.png"']]);
    cards.showRunResult({ outputs: outputs(PHOTO), errors });
    cards.showBrought("save", outputs(OTHER));
    expect(foot()).toEqual(['There is already a file named "kite.png"']);
  });
});

// The cards of a For Each zone that a Generate leaves alone.
describe("pictures handed to cards that nothing refreshes", () => {
  it("pass through an adjustment as its card is set now", () => {
    const { cards, card, shows, outputs } = saving();
    cards.showRunResult({ outputs: outputs(PHOTO), errors: new Map() });
    drag(card("bright"), "Brightness", 150);
    cards.handOn(new Map([["load", { image: image(OTHER) }]]), ["save", "bright"]);
    expect([shows("bright"), shows("save")]).toEqual(
      [adjustMedia(OTHER, bright(150)), adjustMedia(OTHER, bright(150))].map(({ id }) => id),
    );
  });

  it("go where the item shown brought none, and leave the cards not named", () => {
    const { cards, shows, outputs } = saving();
    cards.showRunResult({ outputs: outputs(PHOTO), errors: new Map() });
    cards.handOn(new Map([["bright", { media: image(OTHER) }]]), ["save"]);
    expect([shows("bright"), shows("save")]).toEqual([PHOTO.id, OTHER.id]);
    cards.handOn(new Map(), ["bright", "save"]);
    expect([shows("bright"), shows("save")]).toEqual([undefined, undefined]);
  });
});
