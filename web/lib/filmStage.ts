import { drawsPicture, drawsSnapshot, type SnapshotLayer } from "../../src/protocol/canvasExtrusion.ts";
import type { CanvasImageLayer, CanvasLayer, LayerAdjustment } from "../../src/protocol/canvasFile.ts";
import { filmValue, type LayerFilm } from "../../src/protocol/canvasFilm.ts";
import { shownMask } from "../../src/protocol/canvasMask.ts";
import { applyFilm, drawsFilm, type FilmFrame } from "../../src/protocol/filmPixels.ts";
import { applyGrading } from "../../src/protocol/gradingDetail.ts";
import type { Lut } from "../../src/protocol/lutFile.ts";
import { recolorFor } from "../../src/protocol/recolor.ts";
import { imageMediaTypeForPath } from "../../src/protocol/types.ts";
import { el } from "./dom.ts";
import { createFilmRenderer, type FilmRenderer } from "./filmRenderer.ts";
import { DRAFT_PIXELS, previewScale } from "./previewScale.ts";

type Format = typeof import("../../src/protocol/canvasFile.ts");
type Look = Extract<LayerAdjustment, { filter: "lut" }>;
type Cube = (look: Look) => Lut | undefined;
interface Picture {
  input: HTMLCanvasElement;
  output: HTMLCanvasElement;
  image?: { source: string; cubes: (Lut | undefined)[] };
  settings?: string;
  frame: FilmFrame;
  index?: number;
  finish?: (canvas: HTMLCanvasElement) => void;
  backdrop?: { film: LayerFilm };
}

function filmIndex(looks: readonly LayerAdjustment[]) {
  return looks.findLastIndex((look) => !look.hidden && look.filter === "film" && drawsFilm(look.film));
}

// Leave later looks to CSS unless a LUT file needs the actual pixels.
function through(looks: readonly LayerAdjustment[], format: Format) {
  return Math.max(
    filmIndex(looks),
    looks.findLastIndex((look) => !look.hidden && look.filter === "lut" && format.isLutPath(look.lut)),
  );
}

// What to call a picture and its size, or nothing while there is none to read.
function sourceOf(picture: HTMLImageElement | HTMLCanvasElement) {
  if (picture instanceof HTMLCanvasElement) {
    const { width, height, dataset } = picture;
    return width && height ? { name: `drawing ${dataset.drawn}`, width, height, changing: true } : undefined;
  }
  const { complete, naturalWidth: width, naturalHeight: height, src: name } = picture;
  return complete && width && height ? { name, width, height, changing: false } : undefined;
}

export function afterFilm(layer: CanvasImageLayer, format: Format): CanvasImageLayer {
  const looks = layer.adjustments ?? [];
  return { ...layer, adjustments: looks.slice(through(looks, format) + 1) };
}

/** A Film covers the layers below it in the same stacking context. Only
 * vectors still visible outside that coverage need a choice of preview. */
export function stagePixels(
  layers: readonly CanvasLayer[],
  canvas: { width: number; height: number },
  format: Format,
  nativePixels: (image: CanvasImageLayer) => boolean,
  visible3D?: (layer: SnapshotLayer) => void,
) {
  let film = false;
  let vector = false;
  let sampled = false;
  const walk = (list: readonly CanvasLayer[]): boolean => {
    for (const layer of list) {
      if (layer.hidden || !layer.opacity || layer.kind === "unsupported") continue;
      const mask = shownMask(layer);
      if (mask) {
        vector ||= imageMediaTypeForPath(mask.src) === "image/svg+xml";
        sampled = true;
      }
      if (layer.kind === "adjustment") {
        if (layer.filter === "film" && drawsFilm(layer.film)) {
          film = true;
          if (!mask && (layer.blend ?? "normal") === "normal" && layer.opacity === 1) return true;
        } else if (layer.filter !== "film") sampled = true;
        continue;
      }
      const looks = format.takesEffects(layer) ? (layer.adjustments ?? []) : [];
      const own = filmIndex(looks) >= 0;
      film ||= own;
      sampled ||=
        looks.some((look) => !look.hidden && look.filter !== "film") ||
        (format.takesEffects(layer) && format.drawsEffects(layer));
      if (layer.kind === "group") {
        if (walk(layer.layers) && !format.isIsolated(layer)) return true;
      } else if (drawsSnapshot(layer)) {
        if (!own) {
          vector = true;
          visible3D?.(layer);
        }
      } else if (drawsPicture(layer)) {
        const image = format.asImage(layer, canvas);
        if (imageMediaTypeForPath(image.src) === "image/svg+xml") vector ||= !own;
        else sampled ||= !!image.rotation || !nativePixels(image);
      } else if (layer.kind !== "solid") vector = true;
    }
    return false;
  };
  walk(layers);
  return { film, vector, sampled };
}

function adjust(
  canvas: HTMLCanvasElement,
  looks: readonly LayerAdjustment[],
  cubes: (Lut | undefined)[],
  format: Format,
  frame: FilmFrame,
) {
  const { width, height } = canvas;
  const box = { left: 0, top: 0, right: width, bottom: height };
  const context = canvas.getContext("2d");
  if (!context || !looks.length) return;
  const pixels = context.getImageData(0, 0, width, height);
  for (const [index, look] of looks.entries()) {
    if (look.hidden) continue;
    const lut = cubes[index];
    const change = lut ? { lut } : format.adjustmentChange(look);
    if (!change) continue;
    if ("film" in change) {
      applyFilm(pixels.data, width, height, change.film, frame);
      continue;
    }
    if ("grading" in change) {
      applyGrading(pixels.data, width, height, change.grading);
      continue;
    }
    const recolor = recolorFor(change, box, box);
    for (let y = 0; y < height; y++) recolor(pixels.data, y * width * 4, y);
  }
  context.putImageData(pixels, 0, 0);
}

export function createFilmStage(cube: Cube, dragging: () => boolean) {
  const pictures = new Map<string, Picture>();
  const used = new Map<string, number>();
  let reduced = false;
  let renderer: FilmRenderer | undefined;
  let drawn = 0;
  let sample: HTMLCanvasElement | undefined;
  let selected: string | undefined;
  let center = { x: 0.5, y: 0.5 };
  const detail = el("div", "canvas-film-detail");
  detail.tabIndex = 0;
  const label = el("span", "caption");
  detail.dataset.tooltip = "Drag to pan the Film detail";
  const loupe = el("canvas");
  detail.append(loupe, label);
  detail.hidden = true;
  function showDetail() {
    const input = sample;
    const width = detail.clientWidth,
      height = detail.clientHeight;
    if (!input || !width || !height) return;
    if (loupe.width !== width) loupe.width = width;
    if (loupe.height !== height) loupe.height = height;
    const context = loupe.getContext("2d");
    if (!context) return;
    function offset(n: number, source: number, span: number) {
      return Math.round(
        source <= span ? (span - source) / 2 : Math.max(span - source, Math.min(0, span / 2 - source * n)),
      );
    }
    const x = offset(center.x, input.width, width),
      y = offset(center.y, input.height, height);
    center = { x: (width / 2 - x) / input.width, y: (height / 2 - y) / input.height };
    context.clearRect(0, 0, width, height);
    context.drawImage(input, x, y);
  }
  const observer = new ResizeObserver(showDetail);
  observer.observe(detail);
  detail.onpointerdown = (event) => {
    if (event.button !== 0 || !sample) return;
    detail.setPointerCapture(event.pointerId);
    const start = center;
    const { width, height } = sample;
    detail.onpointermove = (p) => {
      center = { x: start.x - (p.clientX - event.clientX) / width, y: start.y - (p.clientY - event.clientY) / height };
      showDetail();
    };
    detail.onlostpointercapture = () => {
      detail.onpointermove = null;
    };
  };
  detail.onkeydown = (event) => {
    if (!sample) return;
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    if (!dx && !dy) return;
    event.preventDefault();
    center = { x: center.x + (dx * 12) / sample.width, y: center.y + (dy * 12) / sample.height };
    showDetail();
  };

  // A drag changes only shader inputs. Let the existing canvas notify LUT
  // and histogram samplers without replacing the rest of the stage.
  function paint(picture: Picture, film: LayerFilm) {
    const settings = filmValue(film);
    if (picture.settings === settings) return;
    renderer ??= createFilmRenderer();
    renderer.draw(picture.input, picture.output, film, picture.frame);
    picture.finish?.(picture.output);
    picture.settings = settings;
    if (picture.index !== undefined) picture.output.dataset.drawn = settings;
    if (picture.backdrop) picture.output.dataset.drawn = String(++drawn);
  }

  // The full layer still determines Film's pitch, and the server works through
  // the original pixels in tiles. `picture` is the layer's image, or a canvas
  // that shows it changing, whose `data-drawn` is new with every drawing.
  function draw(key: string, layer: CanvasImageLayer, picture: HTMLImageElement | HTMLCanvasElement, format: Format) {
    const looks = layer.adjustments;
    const from = sourceOf(picture);
    if (!looks || !from || layer.hidden) return;
    const index = filmIndex(looks);
    const look = looks[index];
    if (look?.filter !== "film") return;
    const { film } = look;
    const width = layer.width ?? from.width,
      height = layer.height ?? from.height;
    const scale = previewScale(width, height, from.changing && dragging() ? DRAFT_PIXELS : undefined);
    const before = looks.slice(0, index);
    const after = looks.slice(index + 1, through(looks, format) + 1);
    const source = JSON.stringify([from.name, width, height, scale, before, after]);
    const cubes = [...before, ...after].map((each) =>
      each.filter === "lut" && !each.hidden && format.isLutPath(each.lut) ? cube(each) : undefined,
    );
    let filmed = pictures.get(key);
    try {
      if (filmed?.image?.source !== source || cubes.some((lut, i) => lut !== filmed?.image?.cubes[i])) {
        const input = el("canvas");
        input.width = Math.max(1, Math.round(width * scale));
        input.height = Math.max(1, Math.round(height * scale));
        const context = input.getContext("2d");
        if (!context) return;
        context.drawImage(picture, 0, 0, input.width, input.height);
        const frame = { x: 0, y: 0, width, height, scale };
        adjust(input, before, cubes, format, frame);
        const output = el("canvas", "canvas-film-render");
        output.setAttribute("aria-hidden", "true");
        const finish = after.length
          ? (canvas: HTMLCanvasElement) => adjust(canvas, after, cubes.slice(index), format, frame)
          : undefined;
        filmed = { image: { source, cubes }, input, output, frame, index, finish };
        pictures.set(key, filmed);
      }
      paint(filmed, film);
      filmed.output.style.width = `${width}px`;
      filmed.output.style.height = `${height}px`;
      used.set(key, scale);
      return filmed.output;
    } catch (error) {
      // A tainted image can still draw through the layer's SVG filter.
      if (!(error instanceof DOMException && error.name === "SecurityError")) throw error;
    }
  }

  // A backdrop canvas is repainted in place, from what it read, so a grain
  // drag never feeds last frame's Film back into its own input.
  function backdrop(key: string, width: number, height: number, film: LayerFilm) {
    const full = previewScale(width, height);
    used.set(key, full);
    const draft = previewScale(width, height, DRAFT_PIXELS);
    const backdrop = { film };
    // A menu ends one preview and starts the next before the stage has
    // painted. The next one lands on the picture drawn last, so that picture
    // shares this Film, or the paint to come shows the saved look instead.
    const held = pictures.get(key);
    if (held?.backdrop) held.backdrop = backdrop;
    let scale = full;
    return {
      scale() {
        scale = dragging() ? draft : full;
        return scale;
      },
      paint(output: HTMLCanvasElement, input: HTMLCanvasElement) {
        const picture = { input, output, frame: { x: 0, y: 0, width, height, scale }, backdrop };
        paint(picture, backdrop.film);
        pictures.set(key, picture);
        if (key === selected) select(key);
      },
    };
  }

  function select(key?: string) {
    selected = key;
    const picture = key ? pictures.get(key) : undefined;
    const next = picture?.output;
    if (next !== sample) center = { x: 0.5, y: 0.5 };
    if (picture) {
      const percent = Math.round(100 * (picture.frame.scale ?? 1));
      label.textContent = `${percent}%`;
      detail.setAttribute("aria-label", `Film detail at ${percent}%`);
    }
    sample = next;
    detail.hidden = !sample;
    showDetail();
  }
  function dispose() {
    pictures.clear();
    used.clear();
    reduced = false;
    renderer?.dispose();
    renderer = undefined;
    sample = undefined;
  }
  return {
    draw,
    backdrop,
    detail,
    select,
    preview(key: string, index: number | undefined, film: LayerFilm) {
      const picture = pictures.get(key);
      if (!picture || picture.index !== index || !drawsFilm(film)) return false;
      if (picture.backdrop) picture.backdrop.film = film;
      paint(picture, film);
      if (sample === picture.output) showDetail();
      return true;
    },
    clear: dispose,
    reduced: () => reduced,
    finish() {
      for (const key of pictures.keys()) if (!used.has(key)) pictures.delete(key);
      if (!used.size && renderer) dispose();
      // A backdrop paints later. Count its resting scale when it is placed,
      // before the pane decides whether to request the full-size picture.
      reduced = [...used.values()].some((scale) => scale < 1);
      used.clear();
    },
    dispose() {
      observer.disconnect();
      dispose();
    },
  };
}
