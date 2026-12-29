// A finer drawing of a saved 3D picture. The picture remains in the layer:
// it sizes the box, and is what a copy of the whole canvas must still see.
import { rotatePoint, rotationAxes, rotationOffset } from "../../src/protocol/canvasTransform.ts";
import type { ObjectRegion } from "./objectStage.ts";
import { isPaintableSize } from "./paint.ts";

export interface ObjectDetail {
  mark: string;
  open(): Promise<void>;
  drawRegion(region: ObjectRegion): HTMLCanvasElement | undefined;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetailLayer {
  key: string;
  image: HTMLImageElement;
  drawing: ObjectDetail;
  box: Box & { rotation?: number };
  reach: number;
}

interface Frame {
  canvas: HTMLCanvasElement;
  mark: string;
  region: ObjectRegion;
  scale: number;
}

// All retained frames of the pane, counting both sides of a comparison.
const FRAME_BYTES = 128 * 1024 * 1024;
// A short pan shouldn't need a new drawing.
const SPARE = 128;

function visible({ box, reach }: DetailLayer, view: Box): Box | undefined {
  const { width, height, rotation = 0 } = box;
  const offset = rotationOffset(width, height, rotation);
  const middle = rotatePoint(
    { x: view.x + view.width / 2 - box.x - offset.x, y: view.y + view.height / 2 - box.y - offset.y },
    { x: width / 2, y: height / 2 },
    -rotation,
  );
  const { cos, sin } = rotationAxes(rotation);
  const w = view.width / 2 + reach;
  const h = view.height / 2 + reach;
  const across = Math.abs(cos) * w + Math.abs(sin) * h;
  const down = Math.abs(sin) * w + Math.abs(cos) * h;
  const x = Math.max(0, Math.floor(middle.x - across));
  const y = Math.max(0, Math.floor(middle.y - down));
  const right = Math.min(width, Math.ceil(middle.x + across));
  const bottom = Math.min(height, Math.ceil(middle.y + down));
  if (right <= x || bottom <= y) return;
  return { x, y, width: right - x, height: bottom - y };
}

const covers = (a: Box, b: Box) =>
  a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;

function regionOf(box: Box, area: Box, scale: number, spare: number): ObjectRegion {
  const x = Math.max(0, area.x - spare);
  const y = Math.max(0, area.y - spare);
  const width = Math.min(box.width, area.x + area.width + spare) - x;
  const height = Math.min(box.height, area.y + area.height + spare) - y;
  return { box, x, y, width, height, across: Math.ceil(width * scale), down: Math.ceil(height * scale) };
}

function release(canvas: HTMLCanvasElement) {
  canvas.remove();
  canvas.width = canvas.height = 0;
}

export function createObjectDetail(rest: () => void, maxBytes = FRAME_BYTES) {
  const frames = new Map<string, Frame>();
  let generation = 0;
  let timer = 0;

  function discard(key: string) {
    const frame = frames.get(key);
    if (!frame) return;
    release(frame.canvas);
    frames.delete(key);
  }

  function cancel() {
    generation++;
    window.clearTimeout(timer);
  }

  function clear() {
    cancel();
    for (const key of frames.keys()) discard(key);
  }

  // During a drag the layer can move without a new visible region. Detach
  // the frames until their coverage can be checked against the new boxes.
  function hide() {
    cancel();
    for (const { canvas } of frames.values()) canvas.remove();
  }

  function show(layers: DetailLayer[], view: Box, scale: number, moving = false) {
    cancel();
    const turn = generation;
    const needed = new Set<string>();
    const queue: { layer: DetailLayer; region: ObjectRegion }[] = [];
    let room = maxBytes;
    for (const layer of layers) {
      const { key, drawing, image, box } = layer;
      if (!image.complete || !image.naturalWidth || !image.naturalHeight) continue;
      if (!moving && scale * box.width <= image.naturalWidth && scale * box.height <= image.naturalHeight) continue;
      const area = visible(layer, view);
      if (!area) continue;
      const frame = frames.get(key);
      if (
        frame &&
        frame.mark === drawing.mark &&
        (moving || frame.scale === scale) &&
        frame.region.box.width === box.width &&
        frame.region.box.height === box.height &&
        covers(frame.region, area)
      ) {
        const bytes = 4 * frame.canvas.width * frame.canvas.height;
        if (bytes > room) continue;
        needed.add(key);
        room -= bytes;
        if (image.nextElementSibling !== frame.canvas) image.after(frame.canvas);
        continue;
      }
      if (moving) continue;
      // Reserve space before opening anything. A large effect at extreme
      // magnification can need more pixels than the whole viewport.
      for (const spare of [Math.ceil(SPARE / scale), 0]) {
        const region = regionOf(box, area, scale, spare);
        const { across, down } = region;
        if (4 * across * down > room || !isPaintableSize(across, down)) continue;
        room -= 4 * across * down;
        queue.push({ layer, region });
        break;
      }
    }
    for (const key of frames.keys()) if (!needed.has(key)) discard(key);
    if (!queue.length) return;

    // A browser can decline a model, a context or a bitmap. Leave the
    // picture in place and draw the other layers independently.
    async function draw() {
      let drawn = false;
      for (const {
        layer: { key, image, drawing },
        region,
      } of queue) {
        if (turn !== generation) return;
        try {
          await drawing.open();
          if (turn !== generation || !image.isConnected) return;
          const canvas = drawing.drawRegion(region);
          if (!canvas) continue;
          drawn = true;
          if (turn !== generation) return release(canvas);
          canvas.className = "canvas-object-detail";
          canvas.setAttribute("aria-hidden", "true");
          const { x, y, width, height } = region;
          Object.assign(canvas.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
          frames.set(key, { canvas, mark: drawing.mark, region, scale });
          image.after(canvas);
        } catch {}
      }
      if (drawn) rest();
    }
    timer = window.setTimeout(() => void draw(), 0);
  }

  return { show, clear, cancel, hide };
}
