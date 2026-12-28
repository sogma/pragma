// A masked layer while a stroke paints its mask. A browser takes no <canvas>
// as a mask, and one made of pictures has to load them at every step, so the
// part of the layer on screen is drawn here, on a <canvas> its mask is cut out
// of. The layer's own drawing keeps the rest, and takes over again once its
// mask has the stroke.
import type { LayerMask } from "../../src/protocol/canvasMask.ts";
import { el } from "./dom.ts";
import { type Corner, type LayerDrawing, type LiveFrame, redraw, screenScale, sheet, whole } from "./liveDrawing.ts";
import type { PlacedMask } from "./maskPixels.ts";
import { boxHeight, boxWidth, isEmpty, type PaintBox, type PaintedImage } from "./paint.ts";
import { screenMask } from "./screenMask.ts";

/** The tint over what the mask hides. */
export interface LiveTint {
  /** The tint at rest, which this one covers for. */
  element: HTMLElement;
  color: string;
  /** Fills all there is to tint, given a context in canvas pixels. */
  fill(context: CanvasRenderingContext2D): void;
}

export interface LiveMask {
  /** `image` has new pixels in `changed`. */
  paint(image: PaintedImage, changed: PaintBox): void;
  /** The stage was drawn anew, with `item` for the layer. */
  follow(item: HTMLElement): void;
  /** The canvas moved on screen, or its zoom changed. */
  moved(): void;
  remove(): void;
}

export interface LiveMaskOptions {
  /** The layer's element on the stage. */
  item: HTMLElement;
  /** The layers' own element, the canvas's size. */
  box: HTMLElement;
  /** What the canvas shows in. */
  stage: HTMLElement;
  /** Its softness and opacity; `placed` has its place. */
  mask: LayerMask;
  placed: PlacedMask;
  drawing: LayerDrawing;
  /** How far past a pixel what comes after the mask reads, in canvas pixels. */
  reach: number;
  tint?: LiveTint;
  /** One that began can't be drawn after all. */
  failed(): void;
}

const zoomOf = (box: HTMLElement) => box.getBoundingClientRect().width / (box.offsetWidth || 1);

// The most screen pixels it draws past what shows.
const MOST_REACH = 1024;

// The part of the canvas on screen, on whole screen pixels: a bitmap that lies
// between them is drawn blurred. With an effect it runs on as far as that one
// reads, or a glow or a stroke would follow the bitmap's own edges.
function nearFrame(box: HTMLElement, stage: HTMLElement, reach: number): LiveFrame {
  const sharp = screenScale();
  const [canvas, shown] = [box.getBoundingClientRect(), stage.getBoundingClientRect()];
  // The canvas moves on screen as one drawing, which starts where the stage
  // does: on a whole screen pixel, whatever the stage's own measure is.
  const start = (canvasSide: number, stageSide: number) =>
    Math.round(stageSide * sharp) + (canvasSide - stageSide) * sharp;
  const [x, y] = [start(canvas.left, shown.left), start(canvas.top, shown.top)];
  const scale = zoomOf(box) * sharp;
  const more = Math.min(reach * scale, MOST_REACH);
  const left = Math.floor(Math.max(x, shown.left * sharp) - more);
  const top = Math.floor(Math.max(y, shown.top * sharp) - more);
  return {
    width: Math.max(1, Math.ceil(Math.min(x + canvas.width * sharp, shown.right * sharp) + more) - left),
    height: Math.max(1, Math.ceil(Math.min(y + canvas.height * sharp, shown.bottom * sharp) + more) - top),
    scale,
    x: x - left,
    y: y - top,
  };
}

// The most pixels a side the drawing of the whole canvas takes.
const SMALL = 1024;

// All of the canvas, for what reads more of it than the screen shows; none
// where `near` has it.
function farFrame({ offsetWidth, offsetHeight }: HTMLElement, near: LiveFrame): LiveFrame | undefined {
  const right = near.x + offsetWidth * near.scale;
  const bottom = near.y + offsetHeight * near.scale;
  if (near.x > -1 && near.y > -1 && right < near.width + 1 && bottom < near.height + 1) return undefined;
  const scale = Math.min(near.scale, SMALL / Math.max(offsetWidth, offsetHeight));
  const side = (length: number) => Math.max(1, Math.round(length * scale));
  return { width: side(offsetWidth), height: side(offsetHeight), scale, x: 0, y: 0 };
}

function copyPart(context: CanvasRenderingContext2D, from: CanvasRenderingContext2D, part: PaintBox): void {
  const { left, top } = part;
  const [width, height] = [boxWidth(part), boxHeight(part)];
  context.drawImage(from.canvas, left, top, width, height, left, top, width, height);
}

// ---- Where it draws ----

const LIVE_BOX = "canvas-live-mask-box";

/** Whether an element holds a mask drawn live, for the one before it. */
export const isLiveMask = (element: Element) => element.classList.contains(LIVE_BOX);

/** Whether `node` is in one, which a step of a stroke alone changes. */
export const inLiveMask = (node: Node) => node.parentElement?.closest(`.${LIVE_BOX}`) != null;

/** Whether `root` holds one. */
export const hasLiveMask = (root: Element) => root.querySelector(`.${LIVE_BOX}`) !== null;

// Where what a layer's element holds starts on the canvas. An element with a
// `transform` starts on a whole screen pixel, as it lies at 100% zoom.
function cornerOf(item: HTMLElement, box: HTMLElement): Corner {
  const corner = { x: 0, y: 0 };
  for (let at: HTMLElement | null = item; at && at !== box; at = at.parentElement) {
    corner.x += Number.parseFloat(at.style.left) || 0;
    corner.y += Number.parseFloat(at.style.top) || 0;
  }
  return { x: whole(corner.x), y: whole(corner.y) };
}

// Puts a frame's bitmap over its part of the canvas, in an element at `corner`.
// Its own size is whole screen pixels: a browser rounds it to them.
function placeOn(canvas: HTMLCanvasElement, { width, height, scale, x, y }: LiveFrame, corner: Corner): void {
  const sharp = screenScale();
  canvas.style.width = `${width / sharp}px`;
  canvas.style.height = `${height / sharp}px`;
  canvas.style.transform = `translate(${-x / scale - corner.x}px, ${-y / scale - corner.y}px) scale(${sharp / scale})`;
}

// All of `far`'s bitmap but what `near` covers, as a `clip-path`.
function around(near: LiveFrame, far: LiveFrame): string {
  const by = far.scale / near.scale / screenScale();
  const [left, top] = [-near.x * by, -near.y * by];
  const [right, bottom] = [left + near.width * by, top + near.height * by];
  return `path(evenodd, "M0 0H${far.width}V${far.height}H0Z M${left} ${top}H${right}V${bottom}H${left}Z")`;
}

/** Has a copy of the stage show a mask drawn live: the part on screen as the
 * stage does and the rest from the smaller drawing, or all of it from that
 * one, for a copy no larger. */
export function copyLiveMask(copy: HTMLElement, small: boolean): void {
  for (const holder of copy.querySelectorAll<HTMLElement>(`.${LIVE_BOX}`)) {
    // It only gives its element a size here, and its mask would load.
    (holder.previousElementSibling as HTMLElement).style.setProperty("mask", "none");
    const [near, far] = holder.querySelectorAll("canvas");
    if (!far) continue;
    far.style.visibility = "";
    if (small) near.remove();
    else far.style.clipPath = far.dataset.around ?? "";
  }
}

// ---- One drawing of the layer ----

interface Plate {
  readonly frame: LiveFrame;
  readonly canvas: HTMLCanvasElement;
  readonly tinted?: HTMLCanvasElement;
  write(image: PaintedImage, changed: PaintBox): void;
  /** Draws the layer again, and all of its mask from `image`. */
  redraw(image: PaintedImage): void;
}

let draws = 0;

function createPlate(
  frame: LiveFrame,
  { mask, drawing }: LiveMaskOptions,
  placed: PlacedMask,
  tint?: LiveTint,
): Plate | undefined {
  const context = sheet(frame, "canvas-live-mask");
  const layer = context && sheet(frame);
  const shown = layer && screenMask(frame, mask, placed);
  if (!shown) return undefined;
  const tinted = tint && sheet(frame, "canvas-live-mask canvas-live-tint");
  const whole: PaintBox = { left: 0, top: 0, right: frame.width, bottom: frame.height };

  function show(part: PaintBox, hole: CanvasRenderingContext2D): void {
    if (!context || !layer || isEmpty(part)) return;
    redraw(context, part, () => {
      copyPart(context, layer, part);
      context.globalCompositeOperation = "destination-in";
      copyPart(context, hole, part);
    });
    // New pixels are no change to the page: this tells whoever watches the
    // stage to read it again.
    context.canvas.dataset.drawn = String(++draws);
    if (!tint || !tinted) return;
    redraw(tinted, part, () => {
      tinted.save();
      tinted.transform(frame.scale, 0, 0, frame.scale, frame.x, frame.y);
      tinted.fillStyle = tint.color;
      tint.fill(tinted);
      tinted.restore();
      tinted.globalCompositeOperation = "destination-out";
      copyPart(tinted, hole, part);
    });
  }

  const write = (image: PaintedImage, changed: PaintBox) => show(shown.write(image, changed), shown.context);
  const redrawn = (image: PaintedImage) => {
    redraw(layer, whole, () => drawing.draw(layer, frame));
    write(image, image.frame);
  };
  redrawn(placed.image);
  return { frame, canvas: context.canvas, tinted: tinted?.canvas, write, redraw: redrawn };
}

// What a layer's mask is on: a box of its own in the layer's element, or the
// element, for a fill or an adjustment.
function maskedOf(item: HTMLElement): HTMLElement {
  const first = item.firstElementChild;
  return first instanceof HTMLElement && first.dataset.role === "mask" ? first : item;
}

// The same element without its mask, so what the layer's own adds goes round
// what this one holds. Its padding is room for the mask, and would round where
// what it holds starts.
function unmasked(own: HTMLElement): HTMLElement {
  const made = el(own.tagName === "LI" ? "li" : "div", LIVE_BOX);
  for (const key of ["kind", "role"]) if (own.dataset[key]) made.dataset[key] = own.dataset[key];
  made.setAttribute("style", own.getAttribute("style") ?? "");
  for (const name of ["mask", "backdrop-filter"]) made.style.setProperty(name, "none");
  for (const name of ["padding", "margin"]) made.style.setProperty(name, "0");
  return made;
}

/** Draws the layer with its mask as `placed` has it; undefined where this
 * browser can't. */
export function startLiveMask(options: LiveMaskOptions): LiveMask | undefined {
  const { box, stage, tint, drawing, reach } = options;
  let { item, placed } = options;
  let plates: Plate[] = [];
  let undo: (() => void) | undefined;
  let moving = 0;

  // Beside the layer's own drawing, which is hidden, or a browser would draw
  // its mask again under each step.
  function mount(): void {
    undo?.();
    const own = maskedOf(item);
    const holder = unmasked(own);
    holder.append(...plates.map(({ canvas }) => canvas));
    own.after(holder);
    own.style.visibility = "hidden";
    const corner = cornerOf(item, box);
    for (const { canvas, frame } of plates) placeOn(canvas, frame, corner);
    const [near, far] = plates;
    if (far) {
      far.canvas.style.visibility = "hidden";
      far.canvas.dataset.around = around(near.frame, far.frame);
    }
    if (tint && near.tinted) {
      placeOn(near.tinted, near.frame, { x: 0, y: 0 });
      tint.element.after(near.tinted);
    }
    undo = () => {
      holder.remove();
      near.tinted?.remove();
      own.style.visibility = "";
    };
  }

  function lay(): boolean {
    const near = createPlate(nearFrame(box, stage, reach), options, placed, tint);
    if (!near) return false;
    const all = farFrame(box, near.frame);
    const far = all && createPlate(all, options, placed);
    undo?.();
    undo = undefined;
    plates = far ? [near, far] : [near];
    mount();
    return true;
  }

  function attempt(draw: () => boolean): void {
    try {
      if (draw()) return;
    } catch {
      // The browser has the element and won't draw it.
    }
    options.failed();
  }

  // In place where it can: what reads the stage takes a new element for a
  // change to all of it.
  function changed(): boolean {
    if (!plates.length) return lay();
    for (const plate of plates) plate.redraw(placed.image);
    return true;
  }

  const atOnce = drawing.begin?.(() => attempt(changed)) ?? true;
  if (atOnce && !lay()) {
    drawing.end?.();
    return undefined;
  }

  return {
    paint(image, changed) {
      placed = { ...placed, image };
      for (const plate of plates) plate.write(image, changed);
    },
    follow(next) {
      item = next;
      if (plates.length) mount();
    },
    moved() {
      if (!plates.length) return;
      moving ||= requestAnimationFrame(() => {
        moving = 0;
        attempt(lay);
      });
    },
    remove() {
      cancelAnimationFrame(moving);
      drawing.end?.();
      undo?.();
    },
  };
}
