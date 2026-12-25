// The masks a canvas's stage draws: the SVG its layers' styles name, held
// from one draw to the next.
//
// A mask whose picture isn't there hides its whole layer, and an element drawn
// anew loads its picture anew, a `<use>` with nothing to say when. So each
// mask here has picture elements of its own, which every redraw moves along
// and changes in place. Another picture's go in only once all have loaded, and
// until then the layer keeps the mask it had, or shows whole where it had none.
import type { DrawnMask, MaskPicture } from "../../src/protocol/canvasMask.ts";
import { createMaskSheet, type MaskSheet } from "./maskPixels.ts";
import {
  boxHeight,
  boxWidth,
  clipBox,
  isEmpty,
  MAX_HALVINGS,
  type PaintBox,
  type PaintedImage,
  tilesDiffer,
  wholeCells,
} from "./paint.ts";

const SVG = "http://www.w3.org/2000/svg";
// A painted mask's picture is cut into cells this many pixels a side, so a
// step of a stroke has a browser decode the ones it touched alone.
const CELL = 256;
// How far each runs on under the next, which is drawn over it. Two that only
// met would let a line of what is behind them through, and a zoom shrinks the
// overlap until it settles.
const LAP = 8;
// The most pixels a side a small one takes, all in one cell.
const SMALL = 256;

export interface ShownMask {
  /** Whose it is, so a new one can wait behind the one before. */
  owner: string;
  mask: DrawnMask;
  /** Drawn no larger than a thumbnail. */
  small?: boolean;
}

export interface CanvasMasks {
  readonly element: SVGSVGElement;
  /** What a mask `width` canvas pixels wide draws from: its pixels as painted
   * here, else the file at `url`, none where there is no such file. */
  pictureOf(painted: PaintedImage | undefined, url: string | undefined, width: number): MaskPicture;
  /** Holds these and no others. */
  show(masks: readonly ShownMask[]): void;
  /** The stage waits for its masks, never a thumbnail's. */
  arrivals(): Promise<void>[];
  /** `image` has new pixels in `changed`. */
  repaint(image: PaintedImage, changed: PaintBox): void;
  /** A copy of the masks the styles in `root` name, for a copy of the stage
   * drawn apart from the page; undefined where it names none. */
  copyFor(root: Element): SVGSVGElement | undefined;
  /** Keeps as many pixels of a painted mask as show at `zoom`. */
  fit(zoom: number): void;
  dispose(): void;
}

// ---- What a mask is drawn from ----

// Held by each cell with these pixels and each picture element of them, twice:
// till it has loaded, and while it is in the page, where a copy of it loads
// them again.
interface Bitmap {
  url: string;
  holders: number;
}

// `stale` says pixels came while a bitmap of it was loading.
interface Cell {
  area: PaintBox;
  side: number;
  bitmap: Bitmap;
  pixels?: MaskSheet;
  loading: boolean;
  stale: boolean;
}

// A painted picture, `side` × `side` of its pixels to one drawn.
interface Sheet {
  key: string;
  image: PaintedImage;
  width: number;
  side: number;
  cells: readonly Cell[];
  small?: Cell;
}

// A file's picture goes by its URL, "" for one that isn't there.
type Source = Sheet | string;

// ---- What draws it ----

// The picture itself, or one of its edges running on past it.
type Along = "start" | "middle" | "end";
type Slot = `${Along} ${Along}`;
const ALONG: readonly Along[] = ["start", "middle", "end"];
const SLOTS = ALONG.flatMap((across) => ALONG.map((down): Slot => `${across} ${down}`));

// One mask in the page: `drawn` its elements there, `slots` its pictures, in
// them or parked. With no source it shows all of its layer.
interface View {
  source: Source | undefined;
  id?: string;
  drawn: readonly Element[];
  slots: ReadonlyMap<Slot, SVGGElement>;
  images: Map<Cell | "file", SVGImageElement[]>;
}

interface Owner extends ShownMask {
  view?: View;
  next?: View;
}

const sameBox = (a: PaintBox, b: PaintBox) =>
  a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

const isAt = (along: Along, from: number, to: number, first: number, last: number) =>
  along === "middle" || (along === "start" ? from === first : to === last);

// Which picture a `<use>` of the mask's markup stands for.
function slotOf(use: Element): Slot {
  const view = use.parentElement?.getAttribute("viewBox")?.split(" ").map(Number);
  if (!view) return "middle middle";
  const [x, y, width, height] = view;
  const along = (from: number, take: number): Along => (take >= 1 ? "middle" : from ? "end" : "start");
  return `${along(x, width)} ${along(y, height)}`;
}

const svg = <T extends SVGElement>(name: string) => document.createElementNS(SVG, name) as T;

let stages = 0;

/** `changed` hears each time a picture that was loading shows. */
export function createCanvasMasks(changed: () => void): CanvasMasks {
  const stage = ++stages;
  const element = svg<SVGSVGElement>("svg");
  element.setAttribute("class", "canvas-masks");
  element.setAttribute("width", "0");
  element.setAttribute("height", "0");
  element.setAttribute("aria-hidden", "true");
  const parked = svg<SVGGElement>("g");
  element.append(parked);

  const sheets = new Map<PaintedImage, Sheet>();
  const owners = new Map<string, Owner>();
  let zoom = 1;
  let serial = 0;

  const views = (stageOnly = false) =>
    [...owners.values()].flatMap(({ view, next, small }) =>
      stageOnly && small ? [] : [view, next].filter((each) => each !== undefined),
    );

  // ---- Painted pictures ----

  function sideOf(image: PaintedImage, width: number): number {
    const across = (width / boxWidth(image.frame)) * zoom * (window.devicePixelRatio || 1);
    return 2 ** Math.min(MAX_HALVINGS, Math.max(0, Math.floor(-Math.log2(across))));
  }

  const bitmapOf = (pixels: MaskSheet): Bitmap => ({ url: URL.createObjectURL(pixels.bitmap()), holders: 1 });

  function letGo(bitmap: Bitmap): void {
    if (--bitmap.holders === 0) URL.revokeObjectURL(bitmap.url);
  }

  function pixelsOf(image: PaintedImage, area: PaintBox, side: number): MaskSheet {
    const pixels = createMaskSheet(area, side);
    pixels.write(image);
    return pixels;
  }

  // A stroke's image shares each tile it leaves alone with the one before, and
  // so each cell of them.
  function cellOf(image: PaintedImage, area: PaintBox, side: number): Cell {
    const cell = { area, side, loading: false, stale: false };
    for (const sheet of sheets.values()) {
      const same = [...sheet.cells, ...(sheet.small ? [sheet.small] : [])].find(
        (each) => each.side === side && !each.stale && sameBox(each.area, area),
      );
      if (!same || tilesDiffer(sheet.image, image, area)) continue;
      same.bitmap.holders++;
      return { ...cell, bitmap: same.bitmap };
    }
    const pixels = pixelsOf(image, area, side);
    return { ...cell, pixels, bitmap: bitmapOf(pixels) };
  }

  function cut(image: PaintedImage, side: number): Cell[] {
    const whole = wholeCells(image.frame, side);
    const cells: Cell[] = [];
    for (let { top } = whole; top < whole.bottom; top += CELL * side) {
      for (let { left } = whole; left < whole.right; left += CELL * side) {
        const reach = (CELL + LAP) * side;
        cells.push(cellOf(image, clipBox({ left, top, right: left + reach, bottom: top + reach }, whole), side));
      }
    }
    return cells;
  }

  function sheetOf(image: PaintedImage, width: number): Sheet {
    const held = sheets.get(image);
    if (held) return held;
    const side = sideOf(image, width);
    const made = { key: `${stage}/${++serial}`, image, width, side, cells: cut(image, side) };
    sheets.set(image, made);
    return made;
  }

  function cellsOf(sheet: Sheet, small: boolean | undefined): readonly Cell[] {
    if (!small) return sheet.cells;
    const { image } = sheet;
    const long = Math.max(boxWidth(image.frame), boxHeight(image.frame));
    const side = 2 ** Math.min(MAX_HALVINGS, Math.max(0, Math.ceil(Math.log2(long / SMALL))));
    sheet.small ??= cellOf(image, wholeCells(image.frame, side), side);
    return [sheet.small];
  }

  const heldBy = (sheet: Sheet) => [...sheet.cells, ...(sheet.small ? [sheet.small] : [])];

  // ---- A mask's elements ----

  // Each element's own load, also of one taken out since.
  const loads = new WeakMap<Element, Promise<void>>();
  const bitmaps = new WeakMap<Element, Bitmap>();

  // One picture element, loading. Decoded with the frame it first shows in:
  // drawn without its pixels, it would hide the layer for that frame.
  function drawImage(url: string, held?: Bitmap): SVGImageElement {
    const image = svg<SVGImageElement>("image");
    image.setAttribute("preserveAspectRatio", "none");
    image.setAttribute("decoding", "sync");
    if (!url) return image;
    if (held) {
      held.holders += 2;
      bitmaps.set(image, held);
    }
    const done = new Promise<void>((resolve) => {
      const end = () => {
        if (held) letGo(held);
        resolve();
      };
      image.addEventListener("load", end, { once: true });
      // One that can't be read hides its layer, as the file's own does.
      image.addEventListener("error", end, { once: true });
    });
    loads.set(image, done);
    image.setAttribute("href", url);
    return image;
  }

  function drawCell({ frame }: PaintedImage, { area, bitmap }: Cell): SVGImageElement {
    const image = drawImage(bitmap.url, bitmap);
    image.setAttribute("x", String(area.left - frame.left));
    image.setAttribute("y", String(area.top - frame.top));
    image.setAttribute("width", String(boxWidth(area)));
    image.setAttribute("height", String(boxHeight(area)));
    return image;
  }

  // Every slot at once, so an edge that comes into view has loaded by then.
  function viewOf(source: Source | undefined, small: boolean | undefined): View {
    const slots = new Map<Slot, SVGGElement>();
    const images: View["images"] = new Map();
    if (source === undefined) return { source, drawn: [], slots, images };
    const cells = typeof source === "string" ? [] : cellsOf(source, small);
    const add = (key: Cell | "file", image: SVGImageElement, slot: SVGGElement) => {
      images.set(key, [...(images.get(key) ?? []), image]);
      slot.append(image);
    };
    for (const name of SLOTS) {
      const slot = svg<SVGGElement>("g");
      slots.set(name, slot);
      if (typeof source === "string") {
        add("file", drawImage(source), slot);
        continue;
      }
      const [across, down] = name.split(" ") as [Along, Along];
      for (const cell of cells) {
        const { left, top, right, bottom } = cell.area;
        const whole = wholeCells(source.image.frame, cell.side);
        if (!isAt(across, left, right, whole.left, whole.right)) continue;
        if (isAt(down, top, bottom, whole.top, whole.bottom)) add(cell, drawCell(source.image, cell), slot);
      }
    }
    parked.append(...slots.values());
    return { source, drawn: [], slots, images };
  }

  const loaded = ({ images }: View) => Promise.all([...images.values()].flat().map((image) => loads.get(image)));

  function discard(image: Element): void {
    image.remove();
    const held = bitmaps.get(image);
    if (held && bitmaps.delete(image)) letGo(held);
  }

  function remove({ drawn, slots }: View): void {
    for (const slot of slots.values()) for (const image of [...slot.children]) discard(image);
    for (const each of [...drawn, ...slots.values()]) each.remove();
  }

  // Never in the page's own document until it is put in: there, its picture
  // would load.
  const inert = document.implementation.createHTMLDocument("");
  function parse(html: string): Element {
    const holder = inert.createElementNS(SVG, "svg");
    holder.innerHTML = html;
    return holder.firstElementChild as Element;
  }

  // Draws the mask with the view's own pictures, moved from where they were.
  function place(view: View, { id, parts }: DrawnMask): void {
    if (view.id === id) return;
    const [picture, ...rest] = parts.map(([, html]) => parse(html));
    const drawn = rest.map((each) => document.adoptNode(each));
    const mask = drawn[drawn.length - 1];
    element.append(...drawn);
    const [width, height] = ["width", "height"].map((name) => picture.getAttribute(name) ?? "0");
    const { source } = view;
    if (source === undefined) {
      const all = svg("rect");
      for (const name of ["x", "y", "width", "height"]) all.setAttribute(name, mask.getAttribute(name) ?? "0");
      all.setAttribute("fill", "#ffffff");
      mask.replaceChildren(all);
    }
    const left = new Set(view.slots.values());
    for (const use of mask.querySelectorAll("use")) {
      const slot = view.slots.get(slotOf(use));
      if (!slot) continue;
      const moves = [`translate(${use.getAttribute("x") ?? 0} ${use.getAttribute("y") ?? 0})`];
      if (typeof source === "object") {
        const { frame } = source.image;
        moves.push(`scale(${Number(width) / boxWidth(frame)} ${Number(height) / boxHeight(frame)})`);
      }
      slot.setAttribute("transform", moves.join(" "));
      use.replaceWith(slot);
      left.delete(slot);
    }
    for (const slot of left) if (slot.parentNode !== parked) parked.append(slot);
    for (const image of view.images.get("file") ?? []) {
      image.setAttribute("width", width);
      image.setAttribute("height", height);
    }
    for (const each of view.drawn) each.remove();
    view.id = id;
    view.drawn = drawn;
  }

  // Draws the cell as it is now over what the view shows of it, which goes
  // once both have loaded.
  async function cover(view: View, sheet: Sheet, cell: Cell): Promise<void> {
    const under = view.images.get(cell) ?? [];
    const over = under.map((old) => {
      const image = drawCell(sheet.image, cell);
      old.after(image);
      return image;
    });
    view.images.set(cell, over);
    await Promise.all([...under, ...over].map((image) => loads.get(image)));
    for (const image of under) discard(image);
  }

  // Has a view of one painted picture show another cut alike: a stroke's, or
  // the one an Undo brings back.
  function turnTo(view: View, sheet: Sheet, small: boolean | undefined): boolean {
    const was = view.source;
    if (typeof was !== "object" || was.side !== sheet.side || !sameBox(was.image.frame, sheet.image.frame))
      return false;
    const [from, to] = [cellsOf(was, small), cellsOf(sheet, small)];
    const covers = to.flatMap((cell, index) => {
      const images = view.images.get(from[index]) ?? [];
      view.images.delete(from[index]);
      view.images.set(cell, images);
      return cell.bitmap === from[index].bitmap ? [] : [cover(view, sheet, cell)];
    });
    view.source = sheet;
    if (covers.length) void Promise.all(covers).then(changed);
    return true;
  }

  // ---- Whose mask shows ----

  function sourceOf({ parts }: DrawnMask): Source {
    const url = parse(parts[0][1]).getAttribute("href") ?? "";
    return [...sheets.values()].find(({ key }) => url.endsWith(`#${key}`)) ?? url;
  }

  function drop(view: View | undefined): undefined {
    if (view) remove(view);
  }

  function update(owner: Owner): void {
    const { mask, small, view } = owner;
    if (view && view.id === mask.id && !owner.next && (typeof view.source !== "object" || isHeld(view.source))) return;
    const source = sourceOf(mask);
    if (view && (view.source === source || (typeof source === "object" && turnTo(view, source, small)))) {
      owner.next = drop(owner.next);
      place(view, mask);
      return;
    }
    // A file's first picture hides its layer till it is there, as in the file.
    if (!view && typeof source === "string") {
      owner.view = viewOf(source, small);
      place(owner.view, mask);
      void loaded(owner.view).then(changed);
      return;
    }
    if (!view) {
      owner.view = viewOf(undefined, small);
      place(owner.view, mask);
    } else if (view.id !== mask.id) {
      view.drawn[view.drawn.length - 1].id = view.id = mask.id;
    }
    if (owner.next?.source === source) return;
    drop(owner.next);
    const next = viewOf(source, small);
    owner.next = next;
    void loaded(next).then(() => {
      if (owner.next !== next || owners.get(owner.owner) !== owner) return;
      drop(owner.view);
      owner.next = undefined;
      owner.view = next;
      place(next, owner.mask);
      tidy();
      changed();
    });
  }

  const isHeld = (sheet: Sheet) => sheets.get(sheet.image) === sheet;

  function tidy(): void {
    const used = new Set(views().map(({ source }) => source));
    for (const [image, sheet] of sheets) {
      if (used.has(sheet)) continue;
      sheets.delete(image);
      for (const { bitmap } of heldBy(sheet)) letGo(bitmap);
    }
  }

  // One load of a cell at a time.
  async function send(sheet: Sheet, cell: Cell): Promise<void> {
    if (cell.loading) {
      cell.stale = true;
      return;
    }
    if (!cell.pixels || !isHeld(sheet)) return;
    cell.stale = false;
    cell.loading = true;
    letGo(cell.bitmap);
    cell.bitmap = bitmapOf(cell.pixels);
    await Promise.all(views().flatMap((view) => (view.source === sheet ? [cover(view, sheet, cell)] : [])));
    cell.loading = false;
    if (cell.stale) void send(sheet, cell);
    changed();
  }

  return {
    element,
    pictureOf(painted, url, width) {
      if (!painted) return { url, key: `${stage}/${url ?? "none"}` };
      const { key, cells } = sheetOf(painted, width);
      return { url: `${cells[0]?.bitmap.url}#${key}`, key };
    },
    show(masks) {
      const kept = new Set(masks.map(({ owner }) => owner));
      for (const [name, { view, next }] of owners) {
        if (kept.has(name)) continue;
        drop(view);
        drop(next);
        owners.delete(name);
      }
      for (const each of masks) {
        const owner = Object.assign(owners.get(each.owner) ?? {}, each) as Owner;
        owners.set(each.owner, owner);
        update(owner);
      }
      tidy();
    },
    arrivals: () =>
      views(true).flatMap(({ images }) => [...images.values()].flat().flatMap((image) => loads.get(image) ?? [])),
    repaint(image, box) {
      const sheet = sheets.get(image);
      if (!sheet) return;
      for (const cell of heldBy(sheet)) {
        if (isEmpty(clipBox(cell.area, box))) continue;
        if (cell.pixels) cell.pixels.write(image, box);
        else cell.pixels = pixelsOf(image, cell.area, cell.side);
        void send(sheet, cell);
      }
    },
    copyFor(root) {
      const named = [...root.querySelectorAll("[style*='mask']")].map((each) => each.getAttribute("style") ?? "");
      const copies = views()
        .filter(({ id }) => id && named.some((style) => style.includes(`#${id}`)))
        .flatMap(({ drawn }) => drawn.map((each) => each.cloneNode(true)));
      if (!copies.length) return;
      const copy = element.cloneNode(false) as SVGSVGElement;
      copy.append(...copies);
      return copy;
    },
    fit(next) {
      zoom = next;
      for (const [image, sheet] of sheets) {
        const side = sideOf(image, sheet.width);
        if (side === sheet.side) continue;
        sheets.set(image, { ...sheet, side, cells: cut(image, side) });
        for (const { bitmap } of sheet.cells) letGo(bitmap);
      }
      for (const owner of owners.values()) update(owner);
    },
    dispose() {
      for (const view of views()) drop(view);
      owners.clear();
      tidy();
      element.replaceChildren();
    },
  };
}
