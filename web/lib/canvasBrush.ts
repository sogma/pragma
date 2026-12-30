// The paint tools and Selection brush share a stroke preview, the
// numbers it follows and the ring over the stage.
import type { Setting } from "../services/settings.ts";
import { BRUSH_LIMITS, type BrushSettings, type EraserSettings, pressureShare } from "./brushSettings.ts";
import type { Point } from "./canvasArea.ts";
import { createCanvasSwatch } from "./canvasSwatch.ts";
import { el } from "./dom.ts";
import { createNumberBox, type NumberBoxOptions } from "./numberBox.ts";
import { beginStroke, EMPTY_IMAGE, readPixels } from "./paint.ts";
import { createSwitch } from "./toggleRow.ts";

export type PaintTool = "brush" | "eraser" | "cloneStamp";

export const isPaintTool = (tool: string): tool is PaintTool =>
  tool === "brush" || tool === "eraser" || tool === "cloneStamp";

export interface BrushPanelDeps {
  brush: Setting<BrushSettings>;
  eraser: Setting<EraserSettings>;
  cloneStamp: Setting<EraserSettings>;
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

// Colors closer than this can't be told apart in a soft stroke.
const NEAR = 75;
const near = (a: Ink, b: Ink) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) < NEAR;

const fields = {
  size: { label: "Size", glyph: "brush-size", unit: " px" },
  hardness: { label: "Hardness", glyph: "brush-hardness", unit: "%" },
  opacity: { label: "Opacity", glyph: "opacity", unit: "%" },
};

type BrushField = keyof typeof fields;
interface BrushLook extends Pick<BrushSettings, BrushField>, Partial<Pick<BrushSettings, "color" | "pressure">> {
  /** The stroke clears a filled box instead of painting an empty one. */
  cuts?: boolean;
}
type BrushActions = Pick<NumberBoxOptions, "preview" | "change" | "cancel" | "reset"> & {
  label?: string;
  fineSize?(): boolean;
};

function createBrushBox(name: BrushField, actions: BrushActions) {
  const { label, glyph, unit } = fields[name];
  return createNumberBox({
    label,
    mark: { glyph: `var(--icon-${glyph})` },
    filled: true,
    ...BRUSH_LIMITS[name],
    step: 1,
    unit,
    get quadratic() {
      return actions.fineSize?.();
    },
    // Doubling a large brush should take the same drag as doubling a small one.
    ...(name === "size" && {
      range: {
        min: BRUSH_LIMITS.size.min,
        get max() {
          return actions.fineSize?.() ? 500 : BRUSH_LIMITS.size.max;
        },
      },
      drag: (from: number, steps: number) => from * (actions.fineSize?.() ? 1.015 : 1.02) ** steps,
    }),
    ...actions,
  });
}

export function createBrushControls(
  corner: HTMLElement,
  settings: () => BrushLook,
  actions: (name: BrushField) => BrushActions,
) {
  const element = el("div", "canvas-brush");
  const stroke = el("canvas", "canvas-brush-stroke");
  stroke.setAttribute("aria-hidden", "true");
  const look = el("div", "canvas-brush-look");
  look.append(stroke, corner);

  const box = (name: BrushField) => createBrushBox(name, actions(name));
  const boxes = { size: box("size"), hardness: box("hardness"), opacity: box("opacity") };
  const numbers = el("div", "canvas-brush-numbers");
  numbers.append(boxes.size.element, boxes.hardness.element, boxes.opacity.element);

  element.append(look, numbers);

  function drawStroke(): void {
    const sharp = window.devicePixelRatio || 1;
    const width = Math.round(stroke.clientWidth * sharp);
    const height = Math.round(stroke.clientHeight * sharp);
    if (!width || !height) return;
    const context = stroke.getContext("2d");
    if (!context) return;
    stroke.width = width;
    stroke.height = height;
    const { size, hardness, opacity, color, pressure, cuts } = settings();
    const { color: text, backgroundColor } = getComputedStyle(stroke);
    const own = color && hexChannels(color);
    const paint = beginStroke(EMPTY_IMAGE, {
      erase: false,
      color: !own || near(own, channels(backgroundColor)) ? channels(text) : own,
      opacity: cuts ? 1 : opacity / 100,
      hardness: hardness / 100,
      pitch: { x: 1, y: 1 },
      bounds: { left: 0, top: 0, right: width, bottom: height },
    });
    // Drawn at half size, to the largest that leaves the wave its room.
    const radius = (Math.min(size, 96) / 4) * sharp;
    const sway = Math.min(13 * sharp, height / 2 - 3 * sharp - radius);
    const inset = 30 * sharp;
    // Both corner controls need a margin on either side of the wave.
    const end = corner.hidden ? inset : (corner.offsetWidth + 16) * sharp + radius;
    const across = Math.max(0, width - inset - end);
    for (let step = 0; step <= 60; step++) {
      const at = step / 60;
      paint.move({
        x: inset + at * across,
        y: height / 2 - Math.sin(at * Math.PI * 2) * sway,
        radius: radius * (pressure ? pressureShare(Math.sin(at * Math.PI)) : 1),
      });
    }
    const image = paint.end();
    if (!image) return;
    const shown = context.createImageData(width, height);
    shown.data.set(new Uint8ClampedArray(readPixels(image, { left: 0, top: 0, right: width, bottom: height }).buffer));
    context.putImageData(shown, 0, 0);
    if (!cuts) return;
    // Colors only what the stroke left clear.
    context.globalCompositeOperation = "source-out";
    context.globalAlpha = opacity / 100;
    context.fillStyle = text;
    context.fillRect(0, 0, width, height);
  }

  const resizes = new ResizeObserver(drawStroke);
  resizes.observe(stroke);
  // Its ink can be the text's.
  const themes = new MutationObserver(drawStroke);
  themes.observe(document.documentElement, { attributeFilter: ["data-theme", "data-color-theme"] });

  return {
    element,
    drawStroke,
    show(editable = true) {
      const now = settings();
      for (const name of ["size", "hardness", "opacity"] as const) {
        boxes[name].show(now[name]);
        boxes[name].setDisabled(!editable);
      }
      drawStroke();
    },
    dispose() {
      resizes.disconnect();
      themes.disconnect();
    },
  };
}

export function createBrushPanel({ brush, penPressure, ...colorless }: BrushPanelDeps): BrushPanel {
  let tool: PaintTool = "brush";
  let editable = true;
  let masking = false;
  // A number being stepped or dragged, or a color pointed at, not kept yet.
  let trying: Partial<BrushSettings> = {};
  const settings = (): BrushSettings => ({ ...brush.get(), ...(tool !== "brush" && colorless[tool].get()), ...trying });
  function keep(change: Partial<BrushSettings>): void {
    trying = {};
    if (tool === "brush") brush.set({ ...brush.get(), ...change });
    else colorless[tool].set({ ...colorless[tool].get(), ...change });
  }
  function attempt(change: Partial<BrushSettings>): void {
    trying = change;
    controls.drawStroke();
  }

  const swatch = createCanvasSwatch({
    label: "Brush color",
    preview: (color) => attempt({ color }),
    change: (color) => keep({ color }),
    cancel: () => attempt({}),
  });
  const controls = createBrushControls(
    swatch.element,
    () => {
      const { color, pressure, ...numbers } = settings();
      return {
        ...numbers,
        color: tool === "brush" && !masking ? color : undefined,
        pressure: pressure && penPressure.get(),
      };
    },
    (name) => ({
      fineSize: () => name === "size" && tool === "brush",
      preview: (value) => attempt({ [name]: value }),
      change: (value) => (value === undefined ? attempt({}) : keep({ [name]: value })),
      cancel: () => attempt({}),
    }),
  );

  const pressure = createSwitch("Pen pressure sets the size", false, (on) => keep({ pressure: on }));
  const pressureRow = el("div", "canvas-brush-pressure");
  pressureRow.append(el("span", "", "Pen pressure sets the size"), pressure);
  controls.element.append(pressureRow);

  function draw(): void {
    const now = settings();
    const felt = penPressure.get();
    swatch.element.hidden = tool !== "brush" || masking;
    swatch.show(now.color, editable);
    pressure.disabled = !felt || !editable;
    pressure.setAttribute("aria-checked", String(felt && now.pressure));
    pressureRow.classList.toggle("is-off", !felt);
    if (felt) delete pressureRow.dataset.tooltip;
    else pressureRow.dataset.tooltip = "Needs a pen with pressure";
    controls.show(editable);
  }

  const offs = [brush, ...Object.values(colorless), penPressure].map((setting) => setting.subscribe(draw));
  return {
    element: controls.element,
    show(next, canEdit, onMask) {
      if (next !== tool) trying = {};
      tool = next;
      editable = canEdit;
      masking = onMask;
      draw();
    },
    dispose() {
      for (const off of offs) off();
      controls.dispose();
    },
  };
}

// Below this many screen pixels across, a ring hides under the pointer.
const LEAST_RING = 6;
// A narrower ring has no room for the sign, which sits beside the pointer.
const SIGN_ROOM = 20;
// Limit the work per pointer frame even at the highest zoom.
const PREVIEW_SIDE = 512;

export interface BrushRing {
  element: HTMLElement;
  /** The pointer is in window pixels, the clone source in stage pixels.
   * Says whether a brush this wide, in screen pixels, has a ring. */
  place(pointer: Point | undefined, stage: DOMRect, across: number, source?: Point | "center"): boolean;
  preview(draw?: (side: number) => Uint32Array<ArrayBuffer> | undefined): void;
}

export function createBrushRing(): BrushRing {
  const element = el("div", "canvas-brush-ring");
  const preview = el("canvas", "canvas-clone-preview");
  preview.setAttribute("aria-hidden", "true");
  preview.hidden = true;
  const circle = el("span", "canvas-brush-circle");
  const sign = el("span", "canvas-brush-sign");
  element.append(preview, circle, sign);
  element.hidden = true;
  let side = 0;
  let frame = 0;
  return {
    element,
    place(pointer, stage, across, source) {
      const shown = across >= LEAST_RING;
      element.hidden = !across || !pointer;
      circle.hidden = !shown;
      sign.classList.toggle("clone-source", !!source);
      if (pointer && across) {
        // Everything here is whole screen pixels. Between two, the circle's
        // line pales on one side and the sign's arms come out uneven.
        const sharp = window.devicePixelRatio || 1;
        const whole = (value: number) => Math.round(value * sharp) / sharp;
        const radius = whole(across / 2);
        side = Math.min(PREVIEW_SIDE, Math.round(radius * 2 * sharp));
        const [x, y] = [whole(pointer.x - stage.left) - radius, whole(pointer.y - stage.top) - radius];
        element.style.width = element.style.height = `${radius * 2}px`;
        element.style.transform = `translate(${x}px, ${y}px)`;
        const line = whole(1.5);
        const arm = whole(source === "center" ? Math.max(1, Math.min(6, radius - 3)) : source ? 6 : 3.25);
        sign.style.setProperty("--line", `${line}px`);
        sign.style.setProperty("--arm", `${arm}px`);
        const inside = -whole(line / 2 + arm);
        let right = radius + inside;
        let down = radius + inside;
        if (source && source !== "center") {
          right = whole(source.x) - x + inside;
          down = whole(source.y) - y + inside;
        } else if (!source && across < SIGN_ROOM) {
          right = radius + whole(11);
          down = radius + whole(10);
        }
        sign.style.transform = `translate(${right}px, ${down}px)`;
      }
      return shown;
    },
    preview(draw) {
      if (!draw) {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        if (!preview.hidden) preview.hidden = true;
        return;
      }
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const pixels = draw(side);
        const context = pixels && preview.getContext("2d");
        preview.hidden = !pixels || !context;
        if (!pixels || !context) return;
        if (preview.width !== side || preview.height !== side) preview.width = preview.height = side;
        context.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), side, side), 0, 0);
      });
    },
  };
}
