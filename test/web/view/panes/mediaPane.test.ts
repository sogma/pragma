// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioFormatResponse } from "../../../../src/protocol/api.ts";
import { ApiError, type ClipHeaderResponse, type PixelFormatResponse } from "../../../../web/core/apiClient.ts";
import { DRAGGED_ENTRY_TYPE } from "../../../../web/core/paths.ts";
import type { EditorPane } from "../../../../web/services/editorPanes.ts";
import { MEDIA_MENU, menuContext, TRASH_MEDIA_MENU } from "../../../../web/services/videoMenu.ts";
import {
  createAudioPane,
  createImagePane,
  createVideoPane,
  imagePane,
  videoPane,
} from "../../../../web/view/panes/mediaPane.ts";
import { fireDrag } from "../../support/drag.ts";
import { memorySetting, memoryViews } from "../../support/editorLayout.ts";
import { fakeContextMenu } from "../../support/fakeContextMenu.ts";
import { fakePaneGroup } from "../../support/paneGroup.ts";

// jsdom lays nothing out, so there is no resize to observe; a picture's
// shown size is stubbed in below.
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
// jsdom decodes nothing: a picture counts as decoded once it has loaded.
HTMLImageElement.prototype.decode ??= () => Promise.resolve();

const sized = async () => 86016;

// The server's reading of the file's header.
const rgba8 = async (): Promise<PixelFormatResponse> => ({
  colorModel: "rgb",
  alpha: true,
  bitDepth: 8,
  sourceType: null,
});

// The raw route's answer to a GET of an SVG that sets no size of its own.
const unsizedSvg = async () =>
  new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-130 -130 2412 1137.4"><path d="M0 0h1v1z"/></svg>');

function setup(
  size: (path: string) => Promise<number | undefined> = sized,
  format: (path: string) => Promise<PixelFormatResponse> = rgba8,
  file: (path: string) => Promise<Response> = unsizedSvg,
) {
  const fileSize = vi.fn(size);
  const pixelFormat = vi.fn(format);
  const fetchFile = vi.fn(file);
  // The space's own context is the one a space file in no scope is seen in.
  const held = memoryViews();
  const { guides, look: lut } = held.of("");
  const contextMenu = fakeContextMenu();
  const pane = createImagePane({
    rawFileUrl: (path) => `/raw?path=${path}`,
    fileSize,
    pixelFormat,
    fetchFile,
    views: held.views,
    contextMenu,
  });
  document.body.append(pane.element);
  return { pane, fileSize, pixelFormat, fetchFile, guides, lut, held, contextMenu };
}

// Lets every lookup the open started settle.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// What a decoded, laid-out picture reports: jsdom produces none of it.
// Fractional on purpose, as a centred picture shrunk to fit usually is.
function describeDecoded(img: HTMLImageElement, natural: [number, number], shown: [number, number]): void {
  Object.defineProperty(img, "naturalWidth", { value: natural[0], configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: natural[1], configurable: true });
  describeShown(img, shown);
  img.dispatchEvent(new Event("load"));
}

// jsdom loads nothing, so the test says when the picture has, and how its
// decode ends.
async function loadAndDecode(img: HTMLImageElement, decoded: Promise<void> = Promise.resolve()): Promise<void> {
  img.decode = () => decoded;
  img.dispatchEvent(new Event("load"));
  await settle();
}

function describeShown(img: HTMLImageElement, [width, height]: [number, number], left = 40.5, top = 24.25): void {
  img.getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect;
}

function hudText(pane: EditorPane): string[] {
  return [...pane.element.querySelectorAll(".media-hud-bar")].map((bar) =>
    [...bar.children].map((cell) => cell.textContent).join(" | "),
  );
}

// A right-click on `target`, and whether a menu took it from the browser.
function rightClick(target: Element, clientX = 200, clientY = 30): boolean {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX, clientY });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

// Why the file doesn't show, undefined while nothing says it doesn't.
const failure = (pane: EditorPane) => pane.element.querySelector(".inline-error")?.textContent;

const current = { isCurrent: () => true };
const tab = { kind: "image" as const, path: "art/cover.png" };

function details(pane: EditorPane): HTMLElement {
  if (!pane.inspector) throw new Error("the pane has no Info-tab section");
  return pane.inspector;
}

function rows(pane: EditorPane): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of details(pane).querySelectorAll(".meta-rows > .meta-row")) {
    const key = row.querySelector(".meta-key")?.textContent ?? "";
    out[key] = row.querySelector(".meta-value")?.textContent ?? "";
  }
  return out;
}

describe("imagePane", () => {
  it("describes an image pane with no title bar", () => {
    const descriptor = imagePane(fakeContextMenu());
    expect(descriptor.kind).toBe("image");
    const pane = descriptor.create(fakePaneGroup());
    expect(pane.title()).toBeUndefined();
    expect(pane.titleHost).toBeUndefined();
  });

  // Size, modified time and SHA-256 are the Info tab's own facts, for every
  // kind; the pane adds only what the loaded bytes can answer.
  it("shows the image, with its details in the Info-tab section", async () => {
    const { pane, fileSize, pixelFormat } = setup(sized, () => new Promise(() => {}));
    expect(details(pane).hidden).toBe(true);
    await pane.setInput(tab, current);

    expect(pane.element.classList.contains("editor-image")).toBe(true);
    expect(pane.element.querySelector(".meta-rows")).toBeNull();
    const img = pane.element.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/raw?path=art/cover.png");
    expect(img?.alt).toBe("cover.png");
    expect(details(pane).hidden).toBe(false);
    expect(details(pane).querySelector(".inspector-section-title")?.textContent).toBe("Image");
    expect(rows(pane)).toEqual({ Dimensions: "…", "Color mode": "…", "Bit depth": "…" });
    expect(fileSize).toHaveBeenCalledWith("art/cover.png"); // for the overlay
    expect(pixelFormat).toHaveBeenCalledWith("art/cover.png");

    img?.dispatchEvent(new Event("load"));
    expect(rows(pane).Dimensions).toBe("0 × 0px"); // jsdom decodes nothing; the wiring is what's under test
  });

  it("writes nothing once the open went stale", async () => {
    const { pane } = setup();
    await pane.setInput(tab, { isCurrent: () => false });
    pane.element.querySelector("img")?.dispatchEvent(new Event("load"));
    await settle();
    expect(rows(pane)).toEqual({ Dimensions: "…", "Color mode": "…", "Bit depth": "…" });
    expect(hudText(pane)).toEqual([" |  | ", " | "]);
  });

  it("lays the details, dimensions, scale and the ⋮ over the picture, in its own frame", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    await settle();

    const img = pane.element.querySelector("img") as HTMLImageElement;
    // The overlay follows the picture in the frame they share, never placed
    // by measuring it.
    const hud = img.nextElementSibling as HTMLElement;
    expect(img.parentElement?.className).toBe("media-frame editor-image-frame has-bands has-mat");
    expect(hud.className).toBe("media-hud");
    expect(hud.hidden).toBe(true);

    describeDecoded(img, [600, 800], [450.5, 600.75]);
    expect(hud.hidden).toBe(false);
    expect(hudText(pane)).toEqual(["600 × 800 (3:4) |  | 75%", "RGBA 8-bit · 84 KB | "]);
    expect(hud.querySelector(".media-hud-bar:last-child > :last-child")?.getAttribute("aria-label")).toBe(
      "More options",
    );
    expect(hud.getAttribute("style")).toBeNull();
  });

  // The top bar's middle fact is centred on the picture, so the badge stays
  // there whether its look is on or off.
  it("puts a picked look's badge between the dimensions and the scale", async () => {
    const { pane, lut } = setup();
    lut.set({ lut: "panchromatic", on: false });
    await pane.setInput(tab, current);
    await settle();
    describeDecoded(pane.element.querySelector("img") as HTMLImageElement, [600, 800], [450.5, 600.75]);
    expect(hudText(pane)[0]).toBe("600 × 800 (3:4) | LOOK | 75%");
  });

  // A thumbnail-sized picture would be all bar, so only its ⋮ stays.
  it("keeps only the ⋮ on a picture too small to carry the bars", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    describeDecoded(img, [32, 32], [32, 32]);
    const hud = pane.element.querySelector(".media-hud") as HTMLElement;
    expect([hud.hidden, hud.classList.contains("is-bare")]).toEqual([false, true]);
  });

  it("leaves the size out when the lookup fails", async () => {
    const { pane } = setup(async () => Promise.reject(new Error("offline")));
    await pane.setInput(tab, current);
    await settle();
    describeDecoded(pane.element.querySelector("img") as HTMLImageElement, [600, 800], [600, 800]);
    expect(hudText(pane)).toEqual(["600 × 800 (3:4) |  | 100%", "RGBA 8-bit | "]);
  });

  it("puts the color mode before the size, whichever arrives first", async () => {
    let read: (format: PixelFormatResponse) => void = () => {};
    const { pane } = setup(sized, () => new Promise((resolve) => (read = resolve)));
    await pane.setInput(tab, current);
    await settle();
    expect(hudText(pane)[1]).toBe("84 KB | ");
    read(await rgba8());
    await settle();
    expect(hudText(pane)[1]).toBe("RGBA 8-bit · 84 KB | ");
  });

  // As the video tab shows a clip, through the guides and the look every
  // viewer shares; a vector image has no pixels to grade.
  it("lays the guides over the picture, and its look where it has pixels", async () => {
    const { pane, lut } = setup();
    lut.set({ lut: "panchromatic", on: true });
    await pane.setInput(tab, current);
    const frame = pane.element.querySelector(".editor-image-frame") as HTMLElement;
    expect([...frame.children].map((child) => child.className.toString())).toEqual(["", "media-hud", "picture-layers"]);
    const layers = frame.querySelector(".picture-layers") as HTMLElement;
    expect([...layers.children].map((child) => child.getAttribute("class"))).toEqual(["video-lut", "video-guides"]);
    const badge = pane.element.querySelector(".media-hud-badge") as HTMLElement;
    expect([badge.textContent, badge.hidden]).toEqual(["LOOK", false]);

    await pane.setInput({ kind: "image", path: "art/logo.svg" }, current);
    const vector = pane.element.querySelector(".picture-layers") as HTMLElement;
    expect([...vector.children].map((child) => child.getAttribute("class"))).toEqual(["video-guides"]);
    expect((pane.element.querySelector(".media-hud-badge") as HTMLElement).hidden).toBe(true);
  });

  it("opens the ⋮'s menu at a right-click on the picture, not its mat or bars, and at its centre for the menu key", async () => {
    const { pane, contextMenu } = setup();
    await pane.setInput(tab, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    const more = pane.element.querySelector(".media-hud-more") as HTMLButtonElement;
    const press = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: 120,
      clientY: 80,
    });
    img.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(contextMenu.opened.at(-1)).toMatchObject({
      menu: MEDIA_MENU,
      anchor: more,
      at: { x: 120, y: 80 },
      arg: { file: "art/cover.png" },
    });
    expect(more.getAttribute("aria-expanded")).toBe("true");

    const opened = contextMenu.opened.length;
    const bar = pane.element.querySelector(".media-hud-bar") as HTMLElement;
    expect([rightClick(img.parentElement as HTMLElement), rightClick(bar)]).toEqual([false, false]);
    expect(contextMenu.opened.length).toBe(opened);

    img.getBoundingClientRect = () => new DOMRect(40, 20, 400, 300);
    pane.element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: -1 }));
    expect(contextMenu.opened.at(-1)?.at).toEqual({ x: 240, y: 170 });
  });

  // Each badge's menu in the ⋮'s place: the guides to pick, the looks to try.
  it("opens the Guides tiles or the Looks list at a right-click on their badge, not the ⋮'s menu", async () => {
    const { pane, contextMenu, guides, lut } = setup();
    guides.set({ ...guides.get(), title: true });
    lut.set({ lut: "panchromatic", on: true });
    await pane.setInput(tab, current);
    const toggle = pane.element.querySelector(".media-hud-guides") as HTMLButtonElement;
    const badge = pane.element.querySelector(".media-hud-badge") as HTMLButtonElement;
    expect(rightClick(toggle)).toBe(true);
    const tiles = contextMenu.opened.at(-1);
    expect([tiles?.flyoutOf?.label, tiles?.anchor, tiles?.at, tiles?.arg]).toEqual([
      "Guides",
      toggle,
      { x: 200, y: 30 },
      { context: "" },
    ]);
    expect(rightClick(badge, 240)).toBe(true);
    const looks = contextMenu.opened.at(-1);
    expect([looks?.flyoutOf?.label, looks?.anchor, looks?.at]).toEqual(["Looks", badge, { x: 240, y: 30 }]);
    expect(contextMenu.opened.map((opened) => opened.menu)).toEqual([undefined, undefined]);
  });

  it("holds a guides switch before LOOK, shown once a guide is picked, a click turning them with focus left on the pane", async () => {
    const { pane, guides } = setup();
    await pane.setInput(tab, current);
    const cell = pane.element.querySelector(".media-hud-bar:first-child > .media-hud-badges") as HTMLElement;
    const toggle = cell.querySelector("button.media-hud-guides") as HTMLButtonElement;
    expect([...cell.children].map((child) => child.matches(".media-hud-guides"))).toEqual([true, false]);
    expect(toggle.hidden).toBe(true);
    guides.set({ ...guides.get(), action: true });
    expect([toggle.hidden, toggle.getAttribute("aria-pressed")]).toEqual([false, "true"]);

    pane.element.focus();
    toggle.click();
    expect(guides.get().shown).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(pane.element);

    // A vector image has no look, and keeps the switch.
    await pane.setInput({ kind: "image", path: "art/logo.svg" }, current);
    expect([(cell.querySelector(".media-hud-badge") as HTMLElement).hidden, toggle.hidden]).toEqual([true, false]);

    // A closed pane stops listening.
    pane.dispose();
    guides.set({ ...guides.get(), shown: true });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("turns the guides with G and the look with D while it holds focus, and no look on a vector image", async () => {
    const { pane, guides, lut } = setup();
    lut.set({ lut: "orthochromatic", on: true });
    await pane.setInput(tab, current);
    const press = (key: string) => {
      const event = new KeyboardEvent("keydown", { key, cancelable: true });
      pane.element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    pane.element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(document.activeElement).toBe(pane.element);

    expect(press("g")).toBe(true);
    expect(guides.get().shown).toBe(false);
    expect(press("D")).toBe(true);
    expect(lut.get()).toEqual({ lut: "orthochromatic", on: false });

    await pane.setInput({ kind: "image", path: "art/logo.svg" }, current);
    expect(press("d")).toBe(false);
    expect(lut.get()).toEqual({ lut: "orthochromatic", on: false });
    expect(press("G")).toBe(true);
    expect(guides.get().shown).toBe(true);
  });

  // A library is one scope, its own, as the space is at its top: a
  // library's picture shows that library's guides and look, and the next
  // tab, in the space's own context, shows the space's.
  it("shows the guides and look of the context its tab is seen in, moving with the next tab's", async () => {
    const { pane, held, contextMenu } = setup();
    held.of("lib:footage").look.set({ lut: "panchromatic", on: true });
    held.of("lib:footage").guides.set({ ...held.of("lib:footage").guides.get(), frames: ["2.39"] });
    await pane.setInput({ kind: "image", path: "lib:footage/day1/still.png" }, current);
    await settle();
    describeDecoded(pane.element.querySelector("img") as HTMLImageElement, [600, 800], [450.5, 600.75]);
    expect(hudText(pane)[0]).toBe("600 × 800 (3:4) | LOOK | 75%");
    expect(pane.element.querySelector(".video-guides")?.hasAttribute("hidden")).toBe(false);
    (pane.element.querySelector(".media-hud-more") as HTMLButtonElement).click();
    expect(contextMenu.opened.at(-1)?.arg).toMatchObject({ context: "lib:footage" });

    await pane.setInput(tab, current);
    await settle();
    describeDecoded(pane.element.querySelector("img") as HTMLImageElement, [600, 800], [450.5, 600.75]);
    expect(hudText(pane)[0]).toBe("600 × 800 (3:4) |  | 75%");
    expect(pane.element.querySelector(".video-guides")?.hasAttribute("hidden")).toBe(true);
  });

  // The menu every media file's ⋮ opens, which knows its own tab.
  it("opens the file's media menu from the ⋮ that ends its bottom bar", async () => {
    const { pane, contextMenu } = setup();
    await pane.setInput(tab, current);
    const more = pane.element.querySelector(".media-hud-bar:last-child > .media-hud-more") as HTMLButtonElement;
    expect(more.tabIndex).toBe(-1);
    more.click();
    expect(contextMenu.opened).toEqual([
      {
        menu: MEDIA_MENU,
        arg: { file: "art/cover.png", bookmark: "art/cover.png", context: "" },
        anchor: more,
        align: "end",
        ariaLabel: "More options",
      },
    ]);
  });

  it("lists the color mode and bit depth its header declares", async () => {
    const { pane } = setup(sized, async () => ({ colorModel: "cmyk", alpha: false, bitDepth: 8, sourceType: null }));
    await pane.setInput(tab, current);
    await settle();
    expect(rows(pane)).toMatchObject({ "Color mode": "CMYK", "Bit depth": "8 bits per channel" });
  });

  it("names a picture's source from the IPTC source type its header declares, and none without one", async () => {
    const made = setup(sized, async () => ({ ...(await rgba8()), sourceType: "trainedAlgorithmicMedia" }));
    await made.pane.setInput(tab, current);
    await settle();
    expect(rows(made.pane)).toMatchObject({ Source: "Made by AI" });

    const plain = setup(sized, rgba8);
    await plain.pane.setInput(tab, current);
    await settle();
    expect(Object.keys(rows(plain.pane))).not.toContain("Source");
  });

  it("shows the color rows as Unknown, and the size alone, when the header can't be read", async () => {
    const { pane } = setup(sized, async () => Promise.reject(new Error("422")));
    await pane.setInput(tab, current);
    await settle();
    expect(rows(pane)).toMatchObject({ "Color mode": "Unknown", "Bit depth": "Unknown" });
    expect(hudText(pane)[1]).toBe("84 KB | ");
  });

  // A vector has no pixel format to read.
  it("asks nothing of an SVG's header: no color rows, and its size alone for details", async () => {
    const { pane, pixelFormat } = setup();
    await pane.setInput({ kind: "image", path: "art/logo.svg" }, current);
    await settle();
    expect(rows(pane)).toEqual({ Dimensions: "…" });
    expect(pixelFormat).not.toHaveBeenCalled();
    expect(hudText(pane)[1]).toBe("84 KB | ");
  });

  // With no size of its own, the picture has nothing for its frame to hug
  // and would show at nothing; the browser decodes it at a default 300 wide.
  it("shows and describes an SVG that sets no size at its viewBox's extent", async () => {
    const { pane, fetchFile } = setup();
    await pane.setInput({ kind: "image", path: "art/logo.svg" }, current);
    await settle();
    expect(fetchFile).toHaveBeenCalledWith("art/logo.svg");
    const img = pane.element.querySelector("img") as HTMLImageElement;
    expect(img.classList.contains("is-unsized")).toBe(true);
    expect(img.style.getPropertyValue("--still-width")).toBe("2412px");

    describeDecoded(img, [300, 141], [651.5, 307.25]);
    await settle();
    expect(rows(pane)).toEqual({ Dimensions: "2412 × 1137px (2.12:1)" });
    expect(hudText(pane)[0]).toBe("2412 × 1137 (2.12:1) |  | 27%");
    expect(pane.element.className).toBe("editor-image is-zoomable");
  });

  it("heads an SVG's section as a vector image, and the next PNG's as an image", async () => {
    const { pane } = setup();
    const title = () => details(pane).querySelector(".inspector-section-title")?.textContent;
    await pane.setInput({ kind: "image", path: "art/logo.svg" }, current);
    expect(title()).toBe("Vector image");
    await pane.setInput(tab, current);
    expect(title()).toBe("Image");
  });

  it("reads a raster image's own size, never its text", async () => {
    const { pane, fetchFile } = setup();
    await pane.setInput(tab, current);
    describeDecoded(pane.element.querySelector("img") as HTMLImageElement, [600, 800], [450, 600]);
    expect(rows(pane).Dimensions).toBe("600 × 800px (3:4)");
    expect(fetchFile).not.toHaveBeenCalled();
  });

  // Drawn sooner, the board would flash in the picture's box before its
  // pixels, and stay until an opaque picture covered it.
  it("puts a decoded SVG or PNG on the checkerboard, and no other picture", async () => {
    const { pane } = setup();
    const paths = { "art/logo.svg": true, "art/cover.png": true, "art/photo.jpg": false, "art/loop.gif": false };
    for (const [path, checkered] of Object.entries(paths)) {
      await pane.setInput({ kind: "image", path }, current);
      const img = pane.element.querySelector("img") as HTMLImageElement;
      expect(img.classList.contains("shows-transparency"), `${path} before it loads`).toBe(false);
      await loadAndDecode(img);
      expect(img.classList.contains("shows-transparency"), path).toBe(checkered);
    }

    await pane.setInput({ kind: "image", path: "art/broken.png" }, current);
    const broken = pane.element.querySelector("img") as HTMLImageElement;
    await loadAndDecode(broken, Promise.reject(new Error("The source image cannot be decoded.")));
    expect(broken.classList.contains("shows-transparency")).toBe(false);
  });

  it("shows a shrunk picture at actual size on a click, and fits it again on the next", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    await settle();
    const img = pane.element.querySelector("img") as HTMLImageElement;
    describeDecoded(img, [600, 800], [450, 600]);
    expect(pane.element.className).toBe("editor-image is-zoomable");

    describeShown(img, [600, 800]);
    img.dispatchEvent(new MouseEvent("click", { clientX: 100, clientY: 100 }));
    expect(pane.element.className).toBe("editor-image is-actual-size");
    expect(hudText(pane)[0]).toBe("600 × 800 (3:4) |  | 100%");

    describeShown(img, [450, 600]);
    img.dispatchEvent(new MouseEvent("click", { clientX: 100, clientY: 100 }));
    expect(pane.element.className).toBe("editor-image is-zoomable");
    expect(hudText(pane)[0]).toBe("600 × 800 (3:4) |  | 75%");
  });

  it("leaves a picture already at 100% or more as it is on a click", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    describeDecoded(img, [300, 200], [300, 200]);
    img.dispatchEvent(new MouseEvent("click"));
    expect(pane.element.className).toBe("editor-image");
  });

  it("measures the picture again as the pointer arrives, for its scale and room for the bars", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    await settle();
    const img = pane.element.querySelector("img") as HTMLImageElement;
    const hud = img.nextElementSibling as HTMLElement;
    describeDecoded(img, [600, 800], [450, 600]);
    describeShown(img, [453, 604], 38);
    img.dispatchEvent(new Event("pointerenter"));
    expect(hudText(pane)[0]).toBe("600 × 800 (3:4) |  | 76%");
    describeShown(img, [150, 200]);
    img.dispatchEvent(new Event("pointerenter"));
    expect([hud.hidden, hud.classList.contains("is-bare")]).toEqual([false, true]);
  });

  // At actual size the picture overflows the scroller; the bars stick to its
  // edges by CSS, from the picture's own frame.
  it("keeps the overlay in the picture's frame at actual size", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    describeDecoded(img, [2400, 1600], [700, 466]);
    describeShown(img, [2400, 1600], -300, -200);
    img.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300 }));
    expect(pane.element.className).toBe("editor-image is-actual-size");
    const hud = img.nextElementSibling as HTMLElement;
    expect([hud.className, hud.hidden, hud.getAttribute("style")]).toEqual(["media-hud", false, null]);
  });

  it("moves a picture at actual size by a drag, which leaves it at actual size", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    const scroller = pane.element.querySelector(".editor-image-scroller") as HTMLElement;
    const pointer = (type: string, target: EventTarget, x: number, y: number) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 1,
          pointerType: "mouse",
          clientX: x,
          clientY: y,
        }),
      );
    const drag = (from: Element) => {
      pointer("pointerdown", from, 400, 300);
      pointer("pointermove", window, 340, 280);
      pointer("pointerup", window, 340, 280);
    };
    describeDecoded(img, [2400, 1600], [700, 466]);

    drag(img);
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([0, 0]);

    img.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300 }));
    scroller.scrollLeft = 500;
    scroller.scrollTop = 300;
    // The margin around the picture isn't the picture.
    drag(scroller);
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([500, 300]);
    drag(img);
    img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 340, clientY: 280 }));
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([560, 320]);
    expect(pane.element.className).toBe("editor-image is-actual-size");

    await settle();
    img.dispatchEvent(new MouseEvent("click", { clientX: 340, clientY: 280 }));
    expect(pane.element.classList.contains("is-actual-size")).toBe(false);
  });

  it("drags a fitted picture as its file, and leaves one at actual size to the pan", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    describeDecoded(img, [2400, 1600], [700, 466]);
    expect([...fireDrag(img, "dragstart")]).toEqual([
      ["text/plain", "art/cover.png"],
      [DRAGGED_ENTRY_TYPE, "file"],
      [
        "DownloadURL",
        `image/png:cover.png:${new URL("/api/file/download?path=art%2Fcover.png", document.baseURI).href}`,
      ],
    ]);

    img.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300 }));
    expect(pane.element.classList.contains("is-actual-size")).toBe(true);
    expect(fireDrag(img, "dragstart").size).toBe(0);
  });

  // A trashed picture's name stands in for its path: a drag or the file's
  // own menu would act on the space's file of that name.
  it("drags nothing and opens the menu it is given for a file no path names", async () => {
    const contextMenu = fakeContextMenu();
    const pane = createImagePane({
      rawFileUrl: (name) => `/trash/raw?name=${name}`,
      fileSize: sized,
      pixelFormat: rgba8,
      fetchFile: unsizedSvg,
      views: memoryViews().views,
      contextMenu,
      pathless: { menu: TRASH_MEDIA_MENU },
    });
    document.body.append(pane.element);
    await pane.setInput({ kind: "image", path: "cover.png" }, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/trash/raw?name=cover.png");
    describeDecoded(img, [2400, 1600], [700, 466]);
    expect(fireDrag(img, "dragstart").size).toBe(0);
    rightClick(img, 120, 80);
    expect(contextMenu.opened.at(-1)).toMatchObject({ menu: TRASH_MEDIA_MENU });
  });

  it("opens the next image fitted", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    const img = pane.element.querySelector("img") as HTMLImageElement;
    describeDecoded(img, [600, 800], [450, 600]);
    img.dispatchEvent(new MouseEvent("click"));
    await pane.setInput({ kind: "image", path: "art/back.png" }, current);
    expect(pane.element.classList.contains("is-actual-size")).toBe(false);
  });

  describe("with motion", () => {
    // jsdom runs no animations: each one started is kept, and the test says
    // when it finishes.
    function animated(img: HTMLImageElement) {
      const runs: { keyframes: Keyframe[]; finish(): void }[] = [];
      img.animate = ((keyframes: Keyframe[]) => {
        let finish = () => {};
        const finished = new Promise<void>((resolve) => {
          finish = resolve;
        });
        runs.push({ keyframes, finish });
        return { finished, cancel: () => {} } as unknown as Animation;
      }) as HTMLElement["animate"];
      return runs;
    }

    // A 2400 × 1600 picture fitted at a quarter of its size; at actual size,
    // laid out from (-300, -200) as the scroll leaves it.
    async function zoomable() {
      const { pane } = setup();
      await pane.setInput(tab, current);
      const img = pane.element.querySelector("img") as HTMLImageElement;
      describeDecoded(img, [2400, 1600], [600, 400]);
      const atActualSize = () => pane.element.classList.contains("is-actual-size");
      img.getBoundingClientRect = () =>
        (atActualSize()
          ? { left: -300, top: -200, width: 2400, height: 1600 }
          : { left: 40, top: 24, width: 600, height: 400 }) as DOMRect;
      const layers = pane.element.querySelector(".picture-layers") as HTMLImageElement;
      return { pane, img, runs: animated(img), layerRuns: animated(layers) };
    }

    it("runs a zoom from the picture as it was shown, its overlay waiting and its guides and look riding along", async () => {
      const { pane, img, runs, layerRuns } = await zoomable();
      img.dispatchEvent(new MouseEvent("click", { clientX: 190, clientY: 224 }));
      expect(pane.element.className).toBe("editor-image is-zooming is-actual-size");
      expect(runs[0].keyframes[0]).toEqual({
        transform: "translate(340px, 224px) scale(0.25)",
        transformOrigin: "0 0",
      });
      expect(layerRuns.map((run) => run.keyframes)).toEqual([runs[0].keyframes]);
      runs[0].finish();
      await settle();
      expect(pane.element.className).toBe("editor-image is-actual-size");
      expect(hudText(pane)[0]).toBe("2400 × 1600 (3:2) |  | 100%");

      img.dispatchEvent(new MouseEvent("click"));
      expect(pane.element.className).toBe("editor-image is-zooming");
      expect(runs[1].keyframes[0]).toEqual({ transform: "translate(-340px, -224px) scale(4)", transformOrigin: "0 0" });
      runs[1].finish();
      await settle();
      expect(pane.element.className).toBe("editor-image is-zoomable");
    });

    // A click acts on the picture as it will stand.
    it("ends a zoom still running before the next click acts", async () => {
      const { pane, img, runs } = await zoomable();
      img.dispatchEvent(new MouseEvent("click"));
      img.dispatchEvent(new MouseEvent("click"));
      expect(pane.element.className).toBe("editor-image is-zooming");
      expect(runs).toHaveLength(2);
      await pane.setInput({ kind: "image", path: "art/back.png" }, current);
      expect(pane.element.className).toBe("editor-image");
    });

    it("moves nothing by a drag while a zoom runs", async () => {
      const { pane, img } = await zoomable();
      const scroller = pane.element.querySelector(".editor-image-scroller") as HTMLElement;
      img.dispatchEvent(new MouseEvent("click"));
      const before = [scroller.scrollLeft, scroller.scrollTop];
      for (const [type, target, x] of [
        ["pointerdown", img, 400],
        ["pointermove", window, 300],
        ["pointerup", window, 300],
      ] as const) {
        target.dispatchEvent(
          new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, pointerType: "mouse", clientX: x }),
        );
      }
      expect([scroller.scrollLeft, scroller.scrollTop]).toEqual(before);
    });
  });

  it("clearInput() empties the pane and hides its section", async () => {
    const { pane } = setup();
    await pane.setInput(tab, current);
    pane.clearInput();
    expect(pane.element.childElementCount).toBe(0);
    expect(details(pane).hidden).toBe(true);
    expect(rows(pane)).toEqual({});
  });
});

// jsdom ships no media pipeline: load() and pause() report "not
// implemented", and nothing ever fills videoWidth or duration. The wiring
// between the element's events and the details section is what is under
// test, so both are stood in for.
beforeEach(() => {
  HTMLMediaElement.prototype.load = vi.fn();
  HTMLMediaElement.prototype.pause = vi.fn();
});

// The server's reading of the container's header.
const clipFormat = (format: Partial<ClipHeaderResponse> = {}): ClipHeaderResponse => ({
  codec: "H.264",
  frameRate: 25,
  variableFrameRate: false,
  bitDepth: 8,
  hdr: null,
  alpha: false,
  audio: { codec: "AAC", channels: 2 },
  startTimecode: null,
  width: 1920,
  height: 1080,
  duration: 64,
  ...format,
});
const h264At25 = async (): Promise<ClipHeaderResponse> => clipFormat();

function videoSetup(
  format: (path: string) => Promise<ClipHeaderResponse> = h264At25,
  size: (path: string) => Promise<number | undefined> = async () => 3686,
) {
  const fileSize = vi.fn(size);
  const videoFormat = vi.fn(format);
  const loop = memorySetting(false);
  const volume = memorySetting({ level: 1, muted: false });
  // The clips are a library's, seen in its context.
  const held = memoryViews();
  const lut = held.of("lib:takes").look;
  const contextMenu = fakeContextMenu();
  const pane = createVideoPane({
    rawFileUrl: (path) => `/raw?path=${path}`,
    fileSize,
    videoFormat,
    loop,
    volume,
    views: held.views,
    contextMenu,
  });
  document.body.append(pane.element);
  return { pane, fileSize, videoFormat, loop, lut, held, contextMenu };
}

const videoTab = { kind: "video" as const, path: "lib:takes/BR2-FINAL-LYRA-001.mp4" };

// The header a player reads before any picture: what jsdom would never
// produce on its own.
function describeLoaded(video: HTMLVideoElement, width: number, height: number, duration: number): void {
  Object.defineProperty(video, "videoWidth", { value: width, configurable: true });
  Object.defineProperty(video, "videoHeight", { value: height, configurable: true });
  Object.defineProperty(video, "duration", { value: duration, configurable: true });
  video.dispatchEvent(new Event("loadedmetadata"));
}

describe("videoPane", () => {
  it("describes a video pane with no title bar", () => {
    const descriptor = videoPane(fakeContextMenu());
    expect(descriptor.kind).toBe("video");
    const pane = descriptor.create(fakePaneGroup());
    expect(pane.title()).toBeUndefined();
    expect(pane.titleHost).toBeUndefined();
  });

  it("shows a player pointed at the raw-file route, with its details in the Info-tab section", async () => {
    const { pane, fileSize, videoFormat } = videoSetup();
    const opening = pane.setInput(videoTab, current);

    expect(pane.element.classList.contains("editor-video")).toBe(true);
    const video = pane.element.querySelector("video");
    expect(video?.getAttribute("src")).toBe("/raw?path=lib:takes/BR2-FINAL-LYRA-001.mp4");
    // Pragma's own controls, never the browser's.
    expect(video?.controls).toBe(false);
    // Opening a tab must cost a header, not a four-gigabyte clip.
    expect(video?.preload).toBe("metadata");
    // The player sits in its own frame, with its overlay and its controls.
    expect(video?.parentElement?.className).toBe("media-frame editor-video-stage has-bands has-mat");
    expect(video?.parentElement?.querySelector(".video-player.is-review")).not.toBeNull();
    expect(details(pane).querySelector(".inspector-section-title")?.textContent).toBe("Video");
    expect(rows(pane)).toEqual({ Dimensions: "…", Duration: "…", "Frame rate": "…", Codec: "…" });
    expect(fileSize).toHaveBeenCalledWith("lib:takes/BR2-FINAL-LYRA-001.mp4");
    expect(videoFormat).toHaveBeenCalledWith("lib:takes/BR2-FINAL-LYRA-001.mp4");
    await opening;
  });

  it("fills dimensions and duration from the loaded header", async () => {
    const { pane } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();

    describeLoaded(pane.element.querySelector("video") as HTMLVideoElement, 2206, 946, 8);
    expect(rows(pane).Dimensions).toBe("2206 × 946px (21:9)");
    expect(rows(pane).Duration).toBe("0:08");
  });

  it("lays dimensions and scale along the top of the picture, the header's facts and the size along the bottom", async () => {
    const { pane } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();

    const video = pane.element.querySelector("video") as HTMLVideoElement;
    // The overlay is the player's next sibling: `video:hover + .media-hud`.
    const hud = video.nextElementSibling as HTMLElement;
    expect(hud.className).toBe("media-hud");
    expect(hud.hidden).toBe(true);

    video.getBoundingClientRect = () => ({ left: 12.5, top: 0, width: 960, height: 540 }) as DOMRect;
    describeLoaded(video, 1920, 1080, 8);
    expect(hud.hidden).toBe(false);
    // The player's own controls show the duration.
    expect(hudText(pane)).toEqual(["1920 × 1080 (16:9) |  | 50%", "25 fps · H.264 · 8-bit | 3.6 KB"]);
    expect(hud.querySelector(".media-hud-bar:last-child > :first-child")?.className).toBe("media-hud-details");
    expect(hud.getAttribute("style")).toBeNull();
  });

  it("badges LOOK between the dimensions and the scale once a look is picked, pressed while on, following the choice every player shares", async () => {
    const { pane, lut } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();

    const video = pane.element.querySelector("video") as HTMLVideoElement;
    video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 540 }) as DOMRect;
    describeLoaded(video, 1920, 1080, 8);
    const badge = pane.element.querySelector(".media-hud-badges > button.media-hud-badge") as HTMLButtonElement;
    // Before the first pick there is nothing for it to turn on.
    expect(badge.textContent).toBe("");

    lut.set({ lut: "panchromatic", on: true });
    expect(hudText(pane)).toEqual(["1920 × 1080 (16:9) | LOOK | 50%", "25 fps · H.264 · 8-bit | 3.6 KB"]);
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    expect(badge.getAttribute("aria-label")).toBe("Panchromatic look");
    expect(badge.dataset.tooltip).toBe("[Panchromatic] on, click to turn off (D)");
    expect(badge.tabIndex).toBe(-1);

    lut.set({ lut: "orthochromatic", on: false });
    expect(badge.textContent).toBe("LOOK");
    expect(badge.getAttribute("aria-pressed")).toBe("false");
    expect(badge.dataset.tooltip).toBe("[Orthochromatic] off, click to turn on (D)");

    // A closed pane stops listening.
    pane.dispose();
    lut.set({ lut: "orthochromatic", on: true });
    expect(badge.getAttribute("aria-pressed")).toBe("false");
  });

  it("opens the menu it is given for a file no path names", async () => {
    const contextMenu = fakeContextMenu();
    const pane = createVideoPane({
      rawFileUrl: (name) => `/trash/raw?name=${name}`,
      fileSize: async () => 3686,
      videoFormat: h264At25,
      loop: memorySetting(false),
      volume: memorySetting({ level: 1, muted: false }),
      views: memoryViews().views,
      contextMenu,
      pathless: { menu: TRASH_MEDIA_MENU },
    });
    document.body.append(pane.element);
    await pane.setInput({ kind: "video", path: "take.mp4" }, current);
    const video = pane.element.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe("/trash/raw?name=take.mp4");
    video.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    expect(contextMenu.opened.at(-1)).toMatchObject({ menu: TRASH_MEDIA_MENU });
  });

  it("opens the player's ⋮ menu at a right-click on the clip, not on its mat or its controls", async () => {
    const { pane, contextMenu } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();
    const video = pane.element.querySelector("video") as HTMLVideoElement;
    const init = { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 };
    video.dispatchEvent(new MouseEvent("contextmenu", init));
    expect(contextMenu.opened.at(-1)).toMatchObject({
      menu: MEDIA_MENU,
      anchor: pane.element.querySelector(".video-player-more"),
      at: { x: 300, y: 200 },
    });

    const opened = contextMenu.opened.length;
    const controls = pane.element.querySelector(".video-player-bar") as HTMLElement;
    expect([rightClick(video.parentElement as HTMLElement), rightClick(controls)]).toEqual([false, false]);
    expect(contextMenu.opened.length).toBe(opened);
  });

  it("opens the Guides tiles or the Looks list at a right-click on their badge, not the player's ⋮ menu", async () => {
    const { pane, contextMenu, held, lut } = videoSetup();
    const guides = held.of("lib:takes").guides;
    guides.set({ ...guides.get(), frames: ["2.39"] });
    lut.set({ lut: "panchromatic", on: true });
    await pane.setInput(videoTab, current);
    await settle();
    const toggle = pane.element.querySelector(".media-hud-guides") as HTMLButtonElement;
    const badge = pane.element.querySelector(".media-hud-badge") as HTMLButtonElement;
    rightClick(toggle);
    rightClick(badge);
    expect(
      contextMenu.opened.map((opened) => [opened.flyoutOf?.label, opened.anchor, menuContext(opened.arg)]),
    ).toEqual([
      ["Guides", toggle, "lib:takes"],
      ["Looks", badge, "lib:takes"],
    ]);
  });

  it("holds the guides switch before LOOK, between the dimensions and the scale, a click turning the guides", async () => {
    const { pane, held } = videoSetup();
    const guides = held.of("lib:takes").guides;
    guides.set({ ...guides.get(), frames: ["2.39"] });
    await pane.setInput(videoTab, current);
    await settle();
    const [top] = pane.element.querySelectorAll(".media-hud-bar");
    const cell = top.querySelector(".media-hud-badges") as HTMLElement;
    const toggle = cell.querySelector("button.media-hud-guides") as HTMLButtonElement;
    expect([[...top.children].indexOf(cell), cell.firstElementChild, toggle.hidden]).toEqual([1, toggle, false]);
    toggle.click();
    expect(guides.get().shown).toBe(false);
  });

  it("turns the look off and back on from its badge or D, leaving focus on the pane for its keys", async () => {
    const { pane, lut } = videoSetup();
    lut.set({ lut: "panchromatic", on: true });
    await pane.setInput(videoTab, current);
    await settle();
    const badge = pane.element.querySelector(".media-hud-badge") as HTMLButtonElement;
    expect(badge.getAttribute("aria-pressed")).toBe("true");

    pane.element.focus();
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    badge.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    badge.click();
    expect(lut.get()).toEqual({ lut: "panchromatic", on: false });
    expect(badge.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(pane.element);

    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
    expect(lut.get()).toEqual({ lut: "panchromatic", on: true });
    expect(badge.getAttribute("aria-pressed")).toBe("true");
  });

  it("fills codec and frame rate from the container header", async () => {
    const format = clipFormat({ codec: "HEVC", frameRate: 30_000 / 1001, variableFrameRate: false });
    const { pane } = videoSetup(async () => format);
    await pane.setInput(videoTab, current);
    await settle();
    expect(rows(pane)).toMatchObject({ "Frame rate": "29.97 fps", Codec: "HEVC" });
  });

  // What the header says past the codec and rate, each fact it gives a row of its own.
  it("lists the header's bit depth, dynamic range, alpha, audio and start timecode", async () => {
    const graded = clipFormat({
      codec: "ProRes 4444 XQ",
      bitDepth: 12,
      hdr: "pq",
      alpha: true,
      audio: null,
      startTimecode: "01:00:00:00",
    });
    const { pane } = videoSetup(async () => graded);
    await pane.setInput(videoTab, current);
    await settle();
    await settle();
    expect(rows(pane)).toMatchObject({
      "Bit depth": "12 bits per channel",
      "Dynamic range": "HDR (PQ)",
      Alpha: "Yes",
      Audio: "None",
      "Start timecode": "01:00:00:00",
    });
  });

  // A live-recorded WebM may carry no frame duration at all.
  it("leaves a frame rate the header doesn't give out of the overlay", async () => {
    const { pane } = videoSetup(async () => clipFormat({ codec: "VP8", frameRate: null }));
    await pane.setInput(videoTab, current);
    await settle();

    const video = pane.element.querySelector("video") as HTMLVideoElement;
    video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 540 }) as DOMRect;
    describeLoaded(video, 1920, 1080, 8);
    expect(rows(pane)).toMatchObject({ "Frame rate": "Unknown", Codec: "VP8" });
    expect(hudText(pane)).toEqual(["1920 × 1080 (16:9) |  | 50%", "VP8 · 8-bit | 3.6 KB"]);
  });

  it("shows codec and frame rate as Unknown when the header can't be read", async () => {
    const { pane } = videoSetup(async () => Promise.reject(new Error("422")));
    await pane.setInput(videoTab, current);
    await settle();
    expect(rows(pane)).toMatchObject({ "Frame rate": "Unknown", Codec: "Unknown" });
  });

  it("takes the overlay down when the clip turns out unplayable", async () => {
    const { pane } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();

    const video = pane.element.querySelector("video") as HTMLVideoElement;
    video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 540 }) as DOMRect;
    describeLoaded(video, 1920, 1080, 8);
    video.dispatchEvent(new Event("error"));
    await settle();
    expect((video.nextElementSibling as HTMLElement).hidden).toBe(true);
  });

  // An extension names a container, not a codec: an HEVC .mp4 or a ProRes
  // .mov is listed and served and still may not decode here. The pane says
  // so rather than sitting blank.
  it("reports a format this browser can't play, without claiming the file is broken", async () => {
    // A header that gives no size or length either: the rows say so.
    const { pane } = videoSetup(async () => clipFormat({ width: null, height: null, duration: null }));
    await pane.setInput(videoTab, current);
    await settle();

    expect(failure(pane)).toBeUndefined();

    pane.element.querySelector("video")?.dispatchEvent(new Event("error"));
    await settle();
    expect(failure(pane)).toContain("untouched");
    expect(rows(pane).Dimensions).toBe("Unknown");
    expect(rows(pane).Duration).toBe("Unknown");
    // The header still reads when the picture doesn't.
    expect(rows(pane).Codec).toBe("H.264");
  });

  // The codec is the reason, so the message names it — also when the player
  // gives up before the header read comes back.
  it("names the codec it can't play, whichever answer comes first", async () => {
    let answer: (format: ClipHeaderResponse) => void = () => {};
    const { pane } = videoSetup(() => new Promise((resolve) => (answer = resolve)));
    await pane.setInput(videoTab, current);
    await settle();

    pane.element.querySelector("video")?.dispatchEvent(new Event("error"));
    await settle();
    expect(failure(pane)).toContain("can't play this video's format");

    answer(clipFormat({ codec: "ProRes 422 HQ" }));
    await settle();
    expect(failure(pane)).toBe("This browser can't play ProRes 422 HQ video. The file itself is untouched.");
    expect(pane.element.querySelectorAll(".inline-error")).toHaveLength(1);
  });

  // A clip the browser can't decode still has the size and length its header
  // gives, whichever of the two answers comes first.
  it("shows the header's size and length for a clip the browser can't play", async () => {
    for (const errorFirst of [true, false]) {
      let answer: (format: ClipHeaderResponse) => void = () => {};
      const { pane } = videoSetup(() => new Promise((resolve) => (answer = resolve)));
      await pane.setInput(videoTab, current);
      await settle();
      const fail = async () => {
        pane.element.querySelector("video")?.dispatchEvent(new Event("error"));
        await settle();
      };
      if (errorFirst) await fail();
      answer(clipFormat({ codec: "ProRes 4444 XQ", width: 1188, height: 2112, duration: 26.8 }));
      await settle();
      if (!errorFirst) await fail();
      expect(rows(pane), `error first: ${errorFirst}`).toMatchObject({
        Dimensions: "1188 × 2112px (9:16)",
        Duration: "0:26",
        Codec: "ProRes 4444 XQ",
      });
    }
  });

  // The failure that costs the most trust: a clip still audible after its
  // tab was switched away from. Removing the element is not enough on its
  // own, so the source is dropped.
  it("stops playback when the tab is switched away from or closed", async () => {
    const { pane } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();
    const video = pane.element.querySelector("video") as HTMLVideoElement;

    pane.clearInput();
    expect(video.pause).toHaveBeenCalled();
    expect(video.hasAttribute("src")).toBe(false);
    expect(pane.element.childElementCount).toBe(0);
    expect(details(pane).hidden).toBe(true);
  });

  it("stops the previous clip before showing the next", async () => {
    const { pane } = videoSetup();
    await pane.setInput(videoTab, current);
    const firstVideo = pane.element.querySelector("video") as HTMLVideoElement;
    describeLoaded(firstVideo, 1920, 1080, 8);

    await pane.setInput({ kind: "video", path: "lib:takes/BR2-FINAL-PAGES-001.mp4" }, current);

    expect(firstVideo.pause).toHaveBeenCalled();
    expect(firstVideo.hasAttribute("src")).toBe(false);
    expect(pane.element.querySelector("video")?.getAttribute("src")).toBe(
      "/raw?path=lib:takes/BR2-FINAL-PAGES-001.mp4",
    );
    expect(rows(pane).Dimensions).toBe("…");
  });

  it("writes nothing once the open went stale", async () => {
    const { pane } = videoSetup();
    await pane.setInput(videoTab, { isCurrent: () => false });
    await settle();

    describeLoaded(pane.element.querySelector("video") as HTMLVideoElement, 1920, 1080, 8);
    expect(rows(pane).Dimensions).toBe("…");
    expect(rows(pane).Duration).toBe("…");
    expect(hudText(pane)[1]).toBe(" | ");
  });

  it("fills its rows with Unknown for a file that has gone", async () => {
    const { pane } = videoSetup(
      async () => Promise.reject(new Error("404")),
      async () => Promise.reject(new ApiError("Not found", 404)),
    );
    await pane.setInput(videoTab, current);
    await settle();
    expect(rows(pane)).toEqual({
      Dimensions: "Unknown",
      Duration: "Unknown",
      "Frame rate": "Unknown",
      Codec: "Unknown",
    });
  });

  // A connection that drops or a drive unplugged under a clip already playing.
  it("asks what became of a clip that stops partway, not only of one that never started", async () => {
    let away = false;
    const { pane, fileSize } = videoSetup(h264At25, async () => {
      if (away) throw new ApiError("This library's folder can't be reached right now.", 503);
      return 3686;
    });
    await pane.setInput(videoTab, current);
    const video = pane.element.querySelector("video") as HTMLVideoElement;
    describeLoaded(video, 1920, 1080, 8);
    await settle();
    expect(failure(pane)).toBeUndefined();

    away = true;
    video.dispatchEvent(new Event("error"));
    await settle();
    expect(failure(pane)).toBe("This library's folder can't be reached right now.");
    expect(fileSize).toHaveBeenCalledTimes(2);
  });

  // The menu every media file's ⋮ opens, which knows its own tab.
  it("opens the media menu for the tab's file, and closes it from the same button", async () => {
    const { pane, contextMenu } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();
    const more = pane.element.querySelector(".video-player-more") as HTMLButtonElement;

    more.click();
    expect(contextMenu.opened).toHaveLength(1);
    const [menu] = contextMenu.opened;
    expect(menu?.menu).toBe(MEDIA_MENU);
    expect(menu?.arg).toEqual({ file: videoTab.path, bookmark: videoTab.path, context: "lib:takes" });
    expect(menu?.anchor).toBe(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");

    more.click();
    expect(contextMenu.isOpen()).toBe(false);
    expect(contextMenu.opened).toHaveLength(1);
  });

  // The player's keys go to the pane, which a press anywhere in it focuses;
  // a key on one of its buttons is the button's.
  it("plays, counts and marks from the keyboard while the pane has focus", async () => {
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    const { pane } = videoSetup();
    await pane.setInput(videoTab, current);
    await settle();
    await settle();
    const video = pane.element.querySelector("video") as HTMLVideoElement;
    describeLoaded(video, 1920, 1080, 8);
    Object.defineProperty(video, "currentTime", { value: 0, writable: true, configurable: true });
    const key = (target: Element, name: string) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    const counter = () => pane.element.querySelector(".video-player-time")?.textContent;

    video.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(document.activeElement).toBe(pane.element);
    key(pane.element.querySelector(".video-player-play") as HTMLElement, " ");
    expect(video.play).not.toHaveBeenCalled();
    key(pane.element, " ");
    expect(video.play).toHaveBeenCalled();

    // The header read's 25 fps is what the timecode counts.
    video.currentTime = 2;
    key(pane.element, "i");
    key(pane.element, "ArrowRight");
    expect(counter()).toBe("00:00:02:01");
    video.currentTime = 6;
    key(pane.element, "o");
    const seek = pane.element.querySelector(".video-player-seek") as HTMLElement;
    expect(seek.style.getPropertyValue("--range-start")).toBe("0.25");
    expect(seek.style.getPropertyValue("--range-end")).toBe("0.75");

    // Session only: the range is back when the tab is.
    const inAndOut = () => pane.element.querySelector(".video-player-range-toggle") as HTMLElement;
    await pane.setInput({ kind: "video", path: "lib:takes/BR2-FINAL-PAGES-001.mp4" }, current);
    expect(inAndOut().getAttribute("aria-disabled")).toBe("true");
    await pane.setInput(videoTab, current);
    expect(inAndOut().getAttribute("aria-pressed")).toBe("true");
  });

  it("refuses a tab of another kind", async () => {
    const { pane } = videoSetup();
    await expect(pane.setInput({ kind: "image", path: "a.png" }, current)).rejects.toThrow(/can't show an? "image"/);
  });
});

function audioSetup(format: AudioFormatResponse, size: (path: string) => Promise<number | undefined> = sized) {
  const pane = createAudioPane({
    rawFileUrl: (path) => `/raw?path=${path}`,
    fileSize: size,
    audioFormat: async () => format,
    waveform: async () => undefined,
    loop: memorySetting(false),
    volume: memorySetting({ level: 1, muted: false }),
    lanes: memorySetting(false),
    views: memoryViews().views,
    contextMenu: fakeContextMenu(),
  });
  document.body.append(pane.element);
  return pane;
}

describe("audioPane", () => {
  const header = { duration: 222.4, sampleRate: 44_100, channels: 2, bitrate: 320_000 };

  it("drops the Bit depth row once the header shows a lossy codec", async () => {
    const pane = audioSetup({ ...header, codec: "MP3", bitDepth: null });
    await pane.setInput({ kind: "audio", path: "sounds/song.mp3" }, current);
    await settle();
    expect(Object.keys(rows(pane))).toEqual(["Duration", "Codec", "Sample rate", "Channels", "Bitrate"]);
    expect(rows(pane)).toMatchObject({ Codec: "MP3", "Sample rate": "44.1 kHz", Bitrate: "320 kbps" });
  });

  it("shows a level meter at the track's edge, a bar per channel the header names", async () => {
    const pane = audioSetup({ ...header, codec: "PCM", bitDepth: 16, channels: 1 });
    await pane.setInput({ kind: "audio", path: "sounds/memo.wav" }, current);
    await settle();
    const track = pane.element.querySelector(".audio-track.has-meter");
    expect(track?.lastElementChild?.classList.contains("level-meter")).toBe(true);
    expect(pane.element.querySelectorAll(".level-meter-channel")).toHaveLength(1);
  });

  it("fills it in for a sampled codec", async () => {
    const pane = audioSetup({ ...header, codec: "FLAC", bitDepth: 24 });
    await pane.setInput({ kind: "audio", path: "sounds/song.flac" }, current);
    await settle();
    expect(Object.keys(rows(pane))).toEqual(["Duration", "Codec", "Sample rate", "Bit depth", "Channels", "Bitrate"]);
    expect(rows(pane)).toMatchObject({ Codec: "FLAC", "Bit depth": "24 bits" });
  });
});

// The three panes ask one check why a file doesn't show: the element's error
// is the same whatever the reason.
describe("a file that doesn't show", () => {
  const AWAY = "This library's folder can't be reached right now.";
  const mp3 = { codec: "MP3", duration: 222.4, sampleRate: 44_100, bitDepth: null, channels: 2, bitrate: 320_000 };
  type Size = () => Promise<number | undefined>;
  const KINDS = [
    {
      tab: { kind: "image" as const, path: "lib:takes/frame.png" },
      pane: (size: Size) => setup(size).pane,
      undecodable: "This browser can't show this image. The file may be damaged, or not the format its name says.",
    },
    {
      tab: { kind: "video" as const, path: "lib:takes/one.mp4" },
      pane: (size: Size) => videoSetup(h264At25, size).pane,
      undecodable: "This browser can't play H.264 video. The file itself is untouched.",
    },
    {
      tab: { kind: "audio" as const, path: "lib:takes/one.mp3" },
      pane: (size: Size) => audioSetup(mp3, size),
      undecodable: "This browser can't play MP3 audio. The file itself is untouched.",
    },
  ];
  const refuse = (error: Error) => async () => Promise.reject(error);
  const fail = async (pane: EditorPane) => {
    pane.element.querySelector("img, video, audio")?.dispatchEvent(new Event("error"));
    await settle();
  };

  it.each(KINDS)("says what became of $tab.path, or that this browser can't show it", async ({ tab, ...kind }) => {
    const reasons: [Size, string][] = [
      [refuse(new ApiError("Not found", 404)), "This file isn't there any more. It may have been moved or deleted."],
      [refuse(new ApiError(AWAY, 503)), AWAY],
      [refuse(new TypeError("Failed to fetch")), "Pragma isn't answering."],
      [sized, kind.undecodable],
    ];
    for (const [size, reason] of reasons) {
      const pane = kind.pane(size);
      await pane.setInput(tab, current);
      await fail(pane);
      expect(failure(pane)).toBe(reason);
      expect(pane.element.querySelectorAll(".inline-error"), reason).toHaveLength(1);
      pane.dispose();
    }
  });

  // An answer that never came is no news of a file the element shows, where a
  // refusal is: the rest of a clip can't be read either.
  it.each(KINDS)("takes a refusal alone as news of $tab.path, and no answer as none", async ({ tab, ...kind }) => {
    const unanswered = kind.pane(refuse(new TypeError("Failed to fetch")));
    await unanswered.setInput(tab, current);
    await settle();
    expect(failure(unanswered)).toBeUndefined();

    const refused = kind.pane(refuse(new ApiError(AWAY, 503)));
    await refused.setInput(tab, current);
    await settle();
    expect(failure(refused)).toBe(AWAY);
  });

  // Drawn again, the same card would be read out again.
  it.each(KINDS)("says once that $tab.path can't be read, however many reads say so", async ({ tab, ...kind }) => {
    const pane = kind.pane(refuse(new ApiError(AWAY, 503)));
    const opening = pane.setInput(tab, current);
    const media = pane.element.querySelector("img, video, audio") as HTMLElement;
    await opening;
    await settle();
    const card = pane.element.querySelector(".inline-error");
    media.dispatchEvent(new Event("error"));
    await settle();
    expect(pane.element.querySelector(".inline-error")).toBe(card);
    expect(card?.textContent).toBe(AWAY);
  });

  it.each(KINDS)("says nothing of $tab.path to a pane that has moved on", async ({ tab, ...kind }) => {
    const size = vi.fn(refuse(new ApiError(AWAY, 503)));
    const pane = kind.pane(size);
    let isCurrent = true;
    await pane.setInput(tab, { isCurrent: () => isCurrent });
    isCurrent = false;
    await fail(pane);
    expect(failure(pane)).toBeUndefined();
    expect(size).toHaveBeenCalledTimes(1);
  });

  it("puts the reason in a picture's place, until the next picture shows", async () => {
    let size: Size = refuse(new ApiError("Not found", 404));
    const { pane, guides, contextMenu } = setup(() => size());
    await pane.setInput(tab, current);
    await fail(pane);
    expect(pane.element.querySelector("img")).toBeNull();
    expect(rows(pane).Dimensions).toBe("Unknown");
    // No picture is there to lay guides over, or to open a menu on.
    const kept = guides.get();
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "g", cancelable: true }));
    expect(guides.get()).toEqual(kept);
    rightClick(pane.element.querySelector(".inline-error") as HTMLElement);
    expect(contextMenu.opened).toHaveLength(0);

    size = sized;
    await pane.setInput({ kind: "image", path: "art/back.png" }, current);
    await settle();
    expect(failure(pane)).toBeUndefined();
    expect(pane.element.querySelector("img")?.getAttribute("src")).toBe("/raw?path=art/back.png");
  });
});
