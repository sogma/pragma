// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawMask, type LayerMask } from "../../../src/protocol/canvasMask.ts";
import { createCanvasMasks } from "../../../web/lib/canvasMasks.ts";
import { flatMask } from "../../../web/lib/maskPixels.ts";
import { beginStroke, type PaintedImage } from "../../../web/lib/paint.ts";

const CANVAS = { width: 600, height: 400 };
const MASK: LayerMask = { src: "a.canvas/m.png", x: 0, y: 0, ...CANVAS };

let live: Set<string>;

beforeEach(() => {
  live = new Set();
  let made = 0;
  URL.createObjectURL = () => {
    const url = `blob:${++made}`;
    live.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => void live.delete(url);
});

const changed = vi.fn();
afterEach(() => changed.mockClear());

function setup(painted?: PaintedImage) {
  const masks = createCanvasMasks(changed);
  document.body.replaceChildren(masks.element);
  const show = (over: Partial<LayerMask> = {}, image = painted, small = false) => {
    const picture = masks.pictureOf(image, "/m.png", CANVAS.width);
    const mask = drawMask({ ...MASK, ...over }, picture, CANVAS, 0);
    masks.show([{ owner: "layer", mask, small }]);
    return mask.id;
  };
  const inPage = (id: string) => document.getElementById(id) as Element;
  const hrefs = (id: string) => [...inPage(id).querySelectorAll("image")].map((each) => each.getAttribute("href"));
  // jsdom loads no picture: every one waiting lands now.
  const land = async () => {
    for (const each of masks.element.querySelectorAll("image")) each.dispatchEvent(new Event("load"));
    await new Promise((resolve) => setTimeout(resolve));
  };
  return { masks, show, inPage, hrefs, land };
}

const stroke = (image: PaintedImage) => {
  const made = beginStroke(image, {
    ...{ erase: false, color: [0, 0, 0], opacity: 1, hardness: 1, pitch: { x: 1, y: 1 } },
    bounds: image.frame,
  });
  made.move({ x: 20, y: 20, radius: 5 });
  made.lift();
  const box = made.draw();
  if (!box) throw new Error("the stroke drew nothing");
  return { made, box };
};

describe("the masks a stage draws", () => {
  it("holds the stage for its own pictures alone", () => {
    const { masks, show } = setup();
    show({}, undefined, true);
    expect(masks.arrivals()).toEqual([]);
    show();
    expect(masks.arrivals().length).toBeGreaterThan(0);
  });

  it("draws a file's picture at once, and keeps its elements as the mask moves", () => {
    const { show, inPage, hrefs } = setup();
    const first = show();
    expect(new Set(hrefs(first))).toEqual(new Set(["/m.png"]));
    const image = inPage(first).querySelector("image");
    const moved = show({ x: 40, softness: 12 });
    expect(moved).not.toBe(first);
    expect(inPage(first)).toBeNull();
    expect(inPage(moved).contains(image)).toBe(true);
  });

  it("shows a layer whole till a painted mask's pictures have loaded", async () => {
    const { show, inPage, hrefs, land } = setup(flatMask(CANVAS, false).image);
    const id = show();
    expect(hrefs(id)).toEqual([]);
    expect(inPage(id).firstElementChild?.getAttribute("fill")).toBe("#ffffff");
    await land();
    expect(hrefs(id).length).toBeGreaterThan(1);
    expect(changed).toHaveBeenCalled();
  });

  it("draws again only the part a stroke touched, over what was there until it has loaded", async () => {
    const { image } = flatMask(CANVAS, true);
    const { masks, show, hrefs, land } = setup(image);
    const plain = show();
    await land();
    const before = hrefs(plain);
    const { made, box } = stroke(image);
    const id = show({}, made.live);
    masks.repaint(made.live, box);
    const during = hrefs(id);
    expect(before.every((href) => during.includes(href))).toBe(true);
    await land();
    const after = hrefs(id);
    expect(after).toHaveLength(before.length);
    expect(new Set(after.filter((href) => !before.includes(href))).size).toBe(1);
  });

  it("keeps the old mask till another picture has loaded", async () => {
    const { show, inPage, hrefs, land } = setup();
    show();
    await land();
    const next = show({}, flatMask({ width: 300, height: 200 }, true).image);
    expect(new Set(hrefs(next))).toEqual(new Set(["/m.png"]));
    await land();
    expect(inPage(next)).not.toBeNull();
    expect(hrefs(next)).not.toContain("/m.png");
  });

  it("draws a thumbnail's in one picture", async () => {
    const { show, inPage, land } = setup(flatMask({ width: 4000, height: 3000 }, true).image);
    const id = show({}, undefined, true);
    await land();
    expect(new Set([...inPage(id).querySelectorAll("image")].map((each) => each.getAttribute("href"))).size).toBe(1);
  });

  it("copies the masks a copied layer names, and no other", () => {
    const { masks, show } = setup();
    const id = show();
    const root = document.createElement("ol");
    root.innerHTML = `<li style="mask: url('#${id}')"></li>`;
    expect(masks.copyFor(root)?.querySelectorAll("mask")).toHaveLength(1);
    root.innerHTML = `<li style="opacity: 0.5"></li>`;
    expect(masks.copyFor(root)).toBeUndefined();
  });

  it("gives every address back once its pictures are gone", async () => {
    const { image } = flatMask(CANVAS, true);
    const { masks, show, land } = setup(image);
    show();
    await land();
    const { made, box } = stroke(image);
    show({}, made.live);
    masks.repaint(made.live, box);
    await land();
    expect(live.size).toBeGreaterThan(0);
    masks.show([]);
    await land();
    expect(live.size).toBe(0);
    show();
    await land();
    masks.dispose();
    expect(live.size).toBe(0);
    expect(masks.element.childElementCount).toBe(0);
  });
});
