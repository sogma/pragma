// A hue ring around a saturation and brightness triangle: the color picker's
// custom section. It takes its size from its box, so the popover sets it.
// The fields beside it are the keyboard's way in, so the wheel is pointer only.

import { type Hsb, hsbToHex } from "./color.ts";
import { el } from "./dom.ts";

// The ring's gap from the box edge and its band.
const RING_INSET = 3;
const RING_WIDTH = 16;
// Between the ring's inner edge and the triangle's corners.
const TRIANGLE_GAP = 6;

export interface ColorWheel {
  readonly element: HTMLElement;
  /** Shows `hsb` without telling the caller. */
  set(hsb: Hsb): void;
  /** Draws again at the box's size, once it is laid out. */
  redraw(): void;
}

type Point = [number, number];

/** `onInput` hears every move of a drag, `onSettle` its release. */
export function createColorWheel(onInput: (hsb: Hsb) => void, onSettle: () => void): ColorWheel {
  const element = el("div", "color-wheel");
  element.setAttribute("aria-hidden", "true");
  const canvas = el("canvas", "color-wheel-canvas");
  const ringKnob = el("span", "color-wheel-knob is-hue");
  const triangleKnob = el("span", "color-wheel-knob is-tone");
  element.append(canvas, ringKnob, triangleKnob);

  let hsb: Hsb = { h: 0, s: 0, b: 1 };
  let drawn = "";
  let dragging: "ring" | "triangle" | null = null;

  const geometry = () => {
    const size = element.clientWidth;
    const radius = size / 2;
    const outer = radius - RING_INSET;
    const inner = outer - RING_WIDTH;
    return { size, radius, outer, inner, triangle: inner - TRIANGLE_GAP };
  };
  const at = (degrees: number, distance: number, radius: number): Point => {
    const angle = (degrees * Math.PI) / 180;
    return [radius + distance * Math.cos(angle), radius - distance * Math.sin(angle)];
  };
  // The pure hue points right, white sits top left and black bottom left.
  const corners = (): [Point, Point, Point] => {
    const { radius, triangle } = geometry();
    return [at(0, triangle, radius), at(120, triangle, radius), at(240, triangle, radius)];
  };
  // How much of the hue, white and black corner a point holds.
  const weights = ([x, y]: Point, [hue, white, black]: [Point, Point, Point]): [number, number, number] => {
    const span = (white[1] - black[1]) * (hue[0] - black[0]) + (black[0] - white[0]) * (hue[1] - black[1]);
    const a = ((white[1] - black[1]) * (x - black[0]) + (black[0] - white[0]) * (y - black[1])) / span;
    const b = ((black[1] - hue[1]) * (x - black[0]) + (hue[0] - black[0]) * (y - black[1])) / span;
    return [a, b, 1 - a - b];
  };

  function place(): void {
    const { size, radius, outer, inner } = geometry();
    if (!size) return;
    const [hueX, hueY] = at(hsb.h, (outer + inner) / 2, radius);
    ringKnob.style.left = `${hueX}px`;
    ringKnob.style.top = `${hueY}px`;
    ringKnob.style.rotate = `${-hsb.h}deg`;
    ringKnob.style.background = hsbToHex({ h: hsb.h, s: 1, b: 1 });
    const [hue, white, black] = corners();
    const share = [hsb.s * hsb.b, hsb.b * (1 - hsb.s), 1 - hsb.b];
    triangleKnob.style.left = `${share[0] * hue[0] + share[1] * white[0] + share[2] * black[0]}px`;
    triangleKnob.style.top = `${share[0] * hue[1] + share[1] * white[1] + share[2] * black[1]}px`;
    triangleKnob.style.background = hsbToHex(hsb);
  }

  // The triangle is filled pixel by pixel, each the corners' colors mixed by
  // its weights, then clipped to its path so its edges are smoothed. The ring
  // takes its colors from the same conversion the knobs and fields read.
  function draw(): void {
    const { size, radius, outer, inner } = geometry();
    const key = `${size}:${hsb.h}`;
    if (!size || key === drawn) return;
    const scale = window.devicePixelRatio || 1;
    const pixels = Math.round(size * scale);
    canvas.width = pixels;
    canvas.height = pixels;
    const context = canvas.getContext("2d");
    const buffer = document.createElement("canvas");
    buffer.width = pixels;
    buffer.height = pixels;
    const bufferContext = buffer.getContext("2d");
    if (!context || !bufferContext) return;
    drawn = key;
    const points = corners();
    const image = bufferContext.createImageData(pixels, pixels);
    const hue = [5, 3, 1].map((n) => {
      const k = (n + hsb.h / 60) % 6;
      return 255 - 255 * Math.max(0, Math.min(k, 4 - k, 1));
    });
    for (let row = 0; row < pixels; row++) {
      for (let column = 0; column < pixels; column++) {
        const [a, b, c] = weights([(column + 0.5) / scale, (row + 0.5) / scale], points).map((w) => Math.max(0, w));
        const total = a + b + c;
        const offset = (row * pixels + column) * 4;
        for (let channel = 0; channel < 3; channel++)
          image.data[offset + channel] = (a * hue[channel] + b * 255) / total;
        image.data[offset + 3] = 255;
      }
    }
    bufferContext.putImageData(image, 0, 0);
    context.clearRect(0, 0, pixels, pixels);
    context.save();
    context.beginPath();
    context.moveTo(points[0][0] * scale, points[0][1] * scale);
    context.lineTo(points[1][0] * scale, points[1][1] * scale);
    context.lineTo(points[2][0] * scale, points[2][1] * scale);
    context.closePath();
    context.clip();
    context.drawImage(buffer, 0, 0);
    context.restore();

    // Hue rises counterclockwise from red at the right; a conic gradient
    // runs clockwise, so its stops count down.
    const spectrum = context.createConicGradient(0, radius * scale, radius * scale);
    for (let step = 0; step <= 6; step++) {
      spectrum.addColorStop(step / 6, hsbToHex({ h: (360 - step * 60) % 360, s: 1, b: 1 }));
    }
    context.beginPath();
    context.arc(radius * scale, radius * scale, ((outer + inner) / 2) * scale, 0, 2 * Math.PI);
    context.lineWidth = RING_WIDTH * scale;
    context.strokeStyle = spectrum;
    context.stroke();
  }

  // A point outside the triangle takes the nearest point on its edge.
  function toneAt(point: Point): Hsb {
    const points = corners();
    let [a, b, c] = weights(point, points);
    if (a < 0 || b < 0 || c < 0) {
      let nearest = point;
      let best = Number.POSITIVE_INFINITY;
      for (const [from, to] of [
        [points[0], points[1]],
        [points[1], points[2]],
        [points[2], points[0]],
      ]) {
        const dx = to[0] - from[0];
        const dy = to[1] - from[1];
        const t = Math.min(
          1,
          Math.max(0, ((point[0] - from[0]) * dx + (point[1] - from[1]) * dy) / (dx * dx + dy * dy)),
        );
        const candidate: Point = [from[0] + t * dx, from[1] + t * dy];
        const distance = (candidate[0] - point[0]) ** 2 + (candidate[1] - point[1]) ** 2;
        if (distance < best) {
          best = distance;
          nearest = candidate;
        }
      }
      [a, b, c] = weights(nearest, points).map((w) => Math.max(0, w));
    }
    const brightness = Math.min(1, (a + b) / (a + b + c));
    // At black every saturation is the same color: the old one holds.
    return { h: hsb.h, s: brightness > 0.0001 ? Math.min(1, a / (a + b)) : hsb.s, b: brightness };
  }

  function pointAt(event: PointerEvent): Point {
    const box = element.getBoundingClientRect();
    const zoom = element.clientWidth / box.width;
    return [(event.clientX - box.left) * zoom, (event.clientY - box.top) * zoom];
  }

  function move(point: Point): void {
    const { radius } = geometry();
    if (dragging === "ring") {
      const degrees = (Math.atan2(radius - point[1], point[0] - radius) * 180) / Math.PI;
      hsb = { ...hsb, h: (degrees + 360) % 360 };
      draw();
    } else {
      hsb = toneAt(point);
    }
    place();
    onInput(hsb);
  }

  // The press is held from becoming a mousedown, so focus stays in the
  // field it was in and the popover keeps it.
  element.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const point = pointAt(event);
    const { radius, outer, inner } = geometry();
    const distance = Math.hypot(point[0] - radius, point[1] - radius);
    if (distance > outer + RING_INSET) return;
    event.preventDefault();
    element.setPointerCapture?.(event.pointerId);
    dragging = distance >= inner - 2 ? "ring" : "triangle";
    move(point);
  });
  element.addEventListener("pointermove", (event) => {
    if (dragging) move(pointAt(event));
  });
  const release = (): void => {
    if (!dragging) return;
    dragging = null;
    onSettle();
  };
  element.addEventListener("pointerup", release);
  element.addEventListener("pointercancel", release);

  return {
    element,
    set(next) {
      hsb = next;
      draw();
      place();
    },
    redraw() {
      drawn = "";
      draw();
      place();
    },
  };
}
