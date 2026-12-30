// What a canvas on the stage reads as, for a view outside its pane: its
// pixels small, the part of it on screen, and the color at a point. Each is
// followed only while something listens.
import { el } from "./dom.ts";
import { type LutStage, type StageSampler, samplePixels } from "./lutStage.ts";

interface Point {
  x: number;
  y: number;
}

/** A rectangle in canvas pixels. */
export interface CanvasArea extends Point {
  width: number;
  height: number;
}

/** The canvas small, in sRGB: empty pixels if the browser refused the read. */
export interface CanvasSample {
  bitmap: HTMLCanvasElement | undefined;
  readonly pixels: Uint8ClampedArray;
  width: number;
  height: number;
  /** What it covers: the canvas, or more while a layer is dragged past an
   * infinite one's edge. */
  area: CanvasArea;
}

export interface CanvasColor extends Point {
  rgba: readonly [number, number, number, number];
}

export interface CanvasReader {
  /** Whether this browser can read a canvas's pixels. Without it there are
   * no samples and no colors. */
  readonly readsPixels: boolean;
  /** The whole canvas, again at each change. */
  onSample(listener: (sample: CanvasSample) => void): () => void;
  /** The part on screen, which may reach past the canvas. */
  onView(listener: (shown: CanvasArea) => void): () => void;
  /** The color under the pointer. Once it leaves, the one where it last
   * rested, ringed on the stage and read again at each change; undefined
   * until it has been over the canvas. */
  onColor(listener: (color: CanvasColor | undefined) => void): () => void;
  /** Pans the stage so `point` lies in its middle. */
  centerOn(point: Point): void;
  /** Turns the wheel over `point`, wherever on the stage or off it that is. */
  wheelAt(point: Point, turn: WheelEvent): void;
}

/** The list of a canvas's layers, which a view outside its pane shows. */
export interface CanvasLayersPart {
  readonly element: HTMLElement;
  /** What the list's heading holds. */
  readonly actions: HTMLElement;
  /** Told by the view as the list comes into sight or goes out of it. */
  setInSight(inSight: boolean): void;
  /** Hears that the pane wants the list in sight. */
  onReveal(listener: () => void): () => void;
  /** Whether the layers can be added to now. */
  takesImages(): boolean;
  /** Links the images at these rooted paths in new layers, the first on top,
   * above the selected layer or as the top ones. False when none went in. */
  addImages(paths: readonly string[], place?: "top"): Promise<boolean>;
}

export interface CanvasHistoryPart {
  readonly element: HTMLElement;
  setInSight(inSight: boolean): void;
}

/** The canvas on screen. */
export interface OpenCanvas {
  path: string;
  /** Like the two lists, absent for a file Pragma can't read. */
  reader: CanvasReader | undefined;
  layers: CanvasLayersPart | undefined;
  history: CanvasHistoryPart | undefined;
  /** Gives its editor group the focus, as a press on the canvas does. */
  focus(): void;
}

export interface CanvasReaderSource {
  /** Where the sampled copy goes: on screen, or it may lose its paint. */
  host: HTMLElement;
  stage: HTMLElement;
  /** The layers, watched for changes. */
  box: HTMLElement;
  sampler: LutStage["sampler"];
  /** Everything the stage draws, copied; undefined with nothing open. */
  copy(): { root: HTMLElement; area: CanvasArea } | undefined;
  size(): { width: number; height: number };
  zoom(): number;
  toCanvas(clientX: number, clientY: number): Point;
  toStage(point: Point): Point;
  panTo(view: { x: number; y: number; zoom: number }): void;
}

// The least time between two reads. A copy costs a frame or two on a canvas
// full of large images, so a drag keeps most of its frames.
const READ_GAP_MS = 80;
// A read the browser never painted, as in a hidden window, blocks no later one.
const PAINT_WAIT_MS = 1000;
// How long the pointer stays put to have rested. On its way off the canvas
// it crosses pixels nobody asked about.
const REST_MS = 200;

export function createCanvasReader(source: CanvasReaderSource) {
  const { host, stage, box } = source;
  const samples = new Set<(sample: CanvasSample) => void>();
  const views = new Set<(shown: CanvasArea) => void>();
  const colors = new Set<(color: CanvasColor | undefined) => void>();

  // ---- The pixels ----

  const sampler: StageSampler | undefined = source.sampler(sampled);
  if (sampler) sampler.element.className = "canvas-sample";
  let latest: CanvasSample | undefined;
  let area: CanvasArea = { x: 0, y: 0, width: 0, height: 0 };
  let timer = 0;
  let readAt = Number.NEGATIVE_INFINITY;
  let reads = 0;
  let painting = false;
  let stale = false;
  const reading = () => samples.size + colors.size > 0;

  function changed(): void {
    tellView();
    if (!sampler || !reading() || timer) return;
    const since = performance.now() - readAt;
    if (painting && since < PAINT_WAIT_MS) {
      stale = true;
      return;
    }
    timer = window.setTimeout(read, Math.max(0, READ_GAP_MS - since));
  }

  function read(): void {
    timer = 0;
    stale = false;
    const copy = source.copy();
    if (!sampler || !copy) return;
    reads++;
    readAt = performance.now();
    painting = true;
    area = copy.area;
    if (sampler.element.parentElement !== host) host.append(sampler.element);
    sampler.draw(copy.root, area.width, area.height);
  }

  // Also hears an image or a font that lands in the copy after its first paint.
  function sampled(image: HTMLCanvasElement | undefined): void {
    painting = false;
    if (!sampler || !reading()) return;
    if (samples.size) {
      latest = snapshot(image, sampler.element.width, sampler.element.height);
      for (const listener of samples) listener(latest);
    }
    tellColor();
    if (stale) changed();
  }

  // A color probe can clear the sampler before a scope opens. Keep a
  // GPU snapshot so Navigator alone never has to read the pixels back.
  function snapshot(image: HTMLCanvasElement | undefined, width: number, height: number): CanvasSample {
    let bitmap: HTMLCanvasElement | undefined;
    if (image) {
      bitmap = el("canvas");
      bitmap.width = width;
      bitmap.height = height;
      bitmap.getContext("2d")?.drawImage(image, 0, 0);
    }
    let pixels: Uint8ClampedArray | undefined;
    return {
      bitmap,
      width,
      height,
      area,
      get pixels() {
        pixels ??= samplePixels(bitmap);
        return pixels;
      },
    };
  }

  // What a backdrop's canvas holds is its input. Sample its finished bitmap
  // when the canvas signals a paint, never a half-built copy.
  const changes = new MutationObserver((records) => {
    const visible = records.some(({ target, attributeName }) => {
      const item = target instanceof Element ? target : target.parentElement;
      const backdrop = item?.closest("canvas[data-backdrop]");
      return !backdrop || (target === backdrop && attributeName === "data-drawn");
    });
    if (visible) changed();
  });

  function follow(): void {
    changes.disconnect();
    if (reading() || views.size) {
      changes.observe(box, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    if (!samples.size) latest = undefined;
    if (reading()) return;
    window.clearTimeout(timer);
    timer = 0;
    painting = stale = false;
    sampler?.element.remove();
    sampler?.element.replaceChildren();
  }

  // ---- The part on screen ----

  let told = "";
  function tellView(): void {
    if (ring.isConnected) placeRing();
    if (!views.size) return;
    const shown = shownArea();
    const { width, height } = source.size();
    const key = [shown.x, shown.y, shown.width, shown.height, width, height].join();
    if (key === told) return;
    told = key;
    for (const listener of views) listener(shown);
  }

  function shownArea(): CanvasArea {
    const frame = stage.getBoundingClientRect();
    const from = source.toCanvas(frame.left, frame.top);
    const to = source.toCanvas(frame.right, frame.bottom);
    return { ...from, width: to.x - from.x, height: to.y - from.y };
  }

  // ---- The color ----

  // Where the pointer is on the canvas, where it last rested, and what shows
  // once it has left.
  let over: Point | undefined;
  let rested: Point | undefined;
  let kept: Point | undefined;
  let rest = 0;
  const ring = el("div", "canvas-probe");
  ring.setAttribute("aria-hidden", "true");

  function colorAt(point: Point | undefined): CanvasColor | undefined {
    const rgba = point && sampler?.pixel(point.x - area.x, point.y - area.y);
    if (!point || rgba?.length !== 4) return;
    return { ...point, rgba: [rgba[0], rgba[1], rgba[2], rgba[3]] };
  }

  function tellColor(): void {
    placeRing();
    if (!colors.size) return;
    const point = over ?? kept;
    const color = colorAt(point);
    // Between a change and its paint there is nothing to read; the paint tells.
    if (point && !color) return;
    for (const listener of colors) listener(color);
  }

  function placeRing(): void {
    ring.hidden = over !== undefined || kept === undefined;
    if (!kept || ring.hidden) return;
    const { x, y } = source.toStage({ x: kept.x + 0.5, y: kept.y + 0.5 });
    ring.style.translate = `${x}px ${y}px`;
  }

  function pointed(event: PointerEvent): void {
    const { x, y } = source.toCanvas(event.clientX, event.clientY);
    const { width, height } = source.size();
    if (x < 0 || y < 0 || x >= width || y >= height) {
      left();
      return;
    }
    const at = { x: Math.floor(x), y: Math.floor(y) };
    over = at;
    window.clearTimeout(rest);
    rest = window.setTimeout(() => {
      rested = at;
    }, REST_MS);
    tellColor();
  }

  function left(): void {
    if (!over) return;
    window.clearTimeout(rest);
    kept = rested ?? over;
    over = undefined;
    tellColor();
  }

  function followPointer(on: boolean): void {
    if (on) {
      stage.addEventListener("pointermove", pointed);
      stage.addEventListener("pointerleave", left);
      stage.append(ring);
      placeRing();
      return;
    }
    stage.removeEventListener("pointermove", pointed);
    stage.removeEventListener("pointerleave", left);
    window.clearTimeout(rest);
    kept = rested ?? over ?? kept;
    over = undefined;
    ring.remove();
  }

  const reader: CanvasReader = {
    readsPixels: sampler !== undefined,
    onSample(listener) {
      samples.add(listener);
      follow();
      if (latest) listener(latest);
      else changed();
      return () => {
        if (samples.delete(listener)) follow();
      };
    },
    onView(listener) {
      views.add(listener);
      follow();
      listener(shownArea());
      return () => {
        if (views.delete(listener)) follow();
      };
    },
    onColor(listener) {
      colors.add(listener);
      if (colors.size === 1) followPointer(true);
      follow();
      listener(colorAt(over ?? kept));
      if (!latest) changed();
      return () => {
        if (!colors.delete(listener)) return;
        if (!colors.size) followPointer(false);
        follow();
      };
    },
    centerOn({ x, y }) {
      const { width, height } = stage.getBoundingClientRect();
      const zoom = source.zoom();
      source.panTo({ x: width / 2 - x * zoom, y: height / 2 - y * zoom, zoom });
    },
    // Handed to the stage as a wheel of its own, so its speed, its pinch and
    // its limits are the stage's.
    wheelAt(point, { deltaX, deltaY, deltaMode, ctrlKey, shiftKey }) {
      const { left, top } = stage.getBoundingClientRect();
      const { x, y } = source.toStage(point);
      const place = { clientX: left + x, clientY: top + y };
      stage.dispatchEvent(
        new WheelEvent("wheel", { deltaX, deltaY, deltaMode, ctrlKey, shiftKey, ...place, cancelable: true }),
      );
    },
  };

  return {
    reader,
    // A listener can hear the previous picture immediately, or a copy
    // started while the stage was loading. Wait for a fresh, settled paint.
    capture(keep: (image: HTMLCanvasElement) => void): () => void {
      if (!sampler) return () => {};
      const before = reads;
      const stop = reader.onSample(({ bitmap }) => {
        if (reads === before || stale) return;
        cancel();
        if (bitmap) keep(bitmap);
      });
      const expiry = window.setTimeout(cancel, PAINT_WAIT_MS);
      function cancel() {
        window.clearTimeout(expiry);
        stop();
      }
      changed();
      return cancel;
    },
    /** The stage panned, zoomed or was resized. */
    moved: tellView,
    /** Another canvas opened, or none: its points are no longer places on it. */
    opened(): void {
      window.clearTimeout(rest);
      over = rested = kept = undefined;
      latest = undefined;
      for (const listener of colors) listener(undefined);
      changed();
    },
    dispose(): void {
      samples.clear();
      views.clear();
      if (colors.size) followPointer(false);
      colors.clear();
      follow();
    },
  };
}
