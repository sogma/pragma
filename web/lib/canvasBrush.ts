// The Brush's and the Eraser's settings in a canvas's Controls tab: a stroke
// drawn with them, the numbers it follows, and the ring that shows the brush's
// size over the stage.
import type { Setting } from "../services/settings.ts";
import { BRUSH_LIMITS, type BrushSettings, type EraserSettings, pressureShare } from "./brushSettings.ts";
import { createCanvasSwatch } from "./canvasSwatch.ts";
import { el } from "./dom.ts";
import { createNumberBox, type NumberBoxOptions } from "./numberBox.ts";
import { beginStroke, EMPTY_IMAGE, readPixels } from "./paint.ts";
import { createSwitch } from "./toggleRow.ts";

export type PaintTool = "brush" | "eraser";

export const isPaintTool = (tool: string): tool is PaintTool => tool === "brush" || tool === "eraser";

export interface BrushPanelDeps {
  brush: Setting<BrushSettings>;
  eraser: Setting<EraserSettings>;
  /** Whether a pen that feels pressure was used here. */
  penPressure: Setting<boolean>;
}

export interface BrushPanel {
  element: HTMLElement;
  /** `onMask` says the tool works on a mask, which takes no color. */
  show(tool: PaintTool, editable: boolean, onMask: boolean): void;
  dispose(): void;
}

type Ink = readonly [number, number, number];

const channels = (color: string): Ink => {
  const [red = 0, green = 0, blue = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return [red, green, blue];
};

export function hexChannels(hex: string): Ink {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

// What the color takes of the preview's width, with a margin on each side.
const SWATCH_ROOM = 40;

// Colors closer than this can't be told apart in a soft stroke.
const NEAR = 75;
const near = (a: Ink, b: Ink) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) < NEAR;

const fields = {
  size: { label: "Size", glyph: "brush-size", unit: " px" },
  hardness: { label: "Hardness", glyph: "brush-hardness", unit: "%" },
  opacity: { label: "Opacity", glyph: "opacity", unit: "%" },
};

export function createBrushBox(
  name: keyof typeof fields,
  actions: Pick<NumberBoxOptions, "preview" | "change" | "cancel">,
) {
  const { label, glyph, unit } = fields[name];
  return createNumberBox({
    label,
    mark: { glyph: `var(--icon-${glyph})` },
    ...BRUSH_LIMITS[name],
    step: 1,
    unit,
    // Doubling a large brush should take the same drag as doubling a small one.
    ...(name === "size" && { drag: (from: number, steps: number) => from * 1.02 ** steps }),
    ...actions,
  });
}

export function createBrushPanel({ brush, eraser, penPressure }: BrushPanelDeps): BrushPanel {
  let tool: PaintTool = "brush";
  let editable = true;
  let masking = false;
  // A number being stepped or dragged, or a color pointed at, not kept yet.
  let trying: Partial<BrushSettings> = {};
  const settings = (): BrushSettings => ({ ...brush.get(), ...(tool === "eraser" && eraser.get()), ...trying });
  function keep(change: Partial<BrushSettings>): void {
    trying = {};
    if (tool === "brush") brush.set({ ...brush.get(), ...change });
    else eraser.set({ ...eraser.get(), ...change });
  }
  function attempt(change: Partial<BrushSettings>): void {
    trying = change;
    drawStroke();
  }

  const element = el("div", "canvas-brush");
  const swatch = createCanvasSwatch({
    label: "Brush color",
    preview: (color) => attempt({ color }),
    change: (color) => keep({ color }),
    cancel: () => attempt({}),
  });
  const stroke = el("canvas", "canvas-brush-stroke");
  stroke.setAttribute("aria-hidden", "true");
  const look = el("div", "canvas-brush-look");
  look.append(stroke, swatch.element);

  const box = (name: keyof typeof fields) =>
    createBrushBox(name, {
      preview: (value) => attempt({ [name]: value }),
      change: (value) => (value === undefined ? attempt({}) : keep({ [name]: value })),
      cancel: () => attempt({}),
    });
  const boxes = { size: box("size"), hardness: box("hardness"), opacity: box("opacity") };
  const numbers = el("div", "canvas-brush-numbers");
  numbers.append(boxes.size.element, boxes.hardness.element, boxes.opacity.element);

  const pressure = createSwitch("Pen pressure sets the size", false, (on) => keep({ pressure: on }));
  const pressureRow = el("div", "canvas-brush-pressure");
  pressureRow.append(el("span", "", "Pen pressure sets the size"), pressure);
  element.append(look, numbers, pressureRow);

  function drawStroke(): void {
    const context = stroke.getContext("2d");
    const sharp = window.devicePixelRatio || 1;
    const width = Math.round(stroke.clientWidth * sharp);
    const height = Math.round(stroke.clientHeight * sharp);
    if (!context || !width || !height) return;
    stroke.width = width;
    stroke.height = height;
    const { size, hardness, opacity, color, pressure } = settings();
    const { color: text, backgroundColor } = getComputedStyle(stroke);
    const own = hexChannels(color);
    const paint = beginStroke(EMPTY_IMAGE, {
      erase: false,
      color: tool === "eraser" || masking || near(own, channels(backgroundColor)) ? channels(text) : own,
      opacity: opacity / 100,
      hardness: hardness / 100,
      pitch: { x: 1, y: 1 },
      bounds: { left: 0, top: 0, right: width, bottom: height },
    });
    // Drawn at half size, to the largest that leaves the wave its room.
    const radius = (Math.min(size, 96) / 4) * sharp;
    const sway = Math.min(13 * sharp, height / 2 - 3 * sharp - radius);
    const inset = 30 * sharp;
    // The color sits in the top right corner: the wave dips away from it and
    // the line ends short of it, so neither ever covers the other.
    const end = swatch.element.hidden ? inset : SWATCH_ROOM * sharp + radius;
    const across = width - inset - end;
    const feels = pressure && penPressure.get();
    for (let step = 0; step <= 60; step++) {
      const at = step / 60;
      paint.move({
        x: inset + at * across,
        y: height / 2 - Math.sin(at * Math.PI * 2) * sway,
        radius: radius * (feels ? pressureShare(Math.sin(at * Math.PI)) : 1),
      });
    }
    const image = paint.end();
    if (!image) return;
    const shown = context.createImageData(width, height);
    shown.data.set(new Uint8ClampedArray(readPixels(image, { left: 0, top: 0, right: width, bottom: height }).buffer));
    context.putImageData(shown, 0, 0);
  }

  function draw(): void {
    const now = settings();
    const felt = penPressure.get();
    swatch.element.hidden = tool === "eraser" || masking;
    swatch.show(now.color, editable);
    for (const name of ["size", "hardness", "opacity"] as const) {
      boxes[name].show(now[name]);
      boxes[name].setDisabled(!editable);
    }
    pressure.disabled = !felt || !editable;
    pressure.setAttribute("aria-checked", String(felt && now.pressure));
    pressureRow.classList.toggle("is-off", !felt);
    if (felt) delete pressureRow.dataset.tooltip;
    else pressureRow.dataset.tooltip = "Needs a pen with pressure";
    drawStroke();
  }

  const offs = [brush, eraser, penPressure].map((setting) => setting.subscribe(draw));
  const resizes = new ResizeObserver(drawStroke);
  resizes.observe(stroke);
  // Its ink can be the text's.
  const themes = new MutationObserver(drawStroke);
  themes.observe(document.documentElement, { attributeFilter: ["data-theme", "data-color-theme"] });

  return {
    element,
    show(next, canEdit, onMask) {
      if (next !== tool) trying = {};
      tool = next;
      editable = canEdit;
      masking = onMask;
      draw();
    },
    dispose() {
      for (const off of offs) off();
      resizes.disconnect();
      themes.disconnect();
    },
  };
}

// Below this many screen pixels across, a ring hides under the pointer.
const LEAST_RING = 6;

export interface BrushRing {
  element: HTMLElement;
  /** Whether a brush this wide, in screen pixels, has a ring. */
  place(at: { x: number; y: number } | undefined, across: number): boolean;
}

export function createBrushRing(): BrushRing {
  const element = el("div", "canvas-brush-ring");
  element.hidden = true;
  return {
    element,
    place(at, across) {
      const shown = across >= LEAST_RING;
      element.hidden = !shown || !at;
      if (at && shown) {
        element.style.width = element.style.height = `${across}px`;
        element.style.transform = `translate(${at.x - across / 2}px, ${at.y - across / 2}px)`;
      }
      return shown;
    },
  };
}
