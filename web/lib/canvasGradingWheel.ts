import { DEFAULT_WHEEL, type GradingRange, type GradingWheel } from "../../src/protocol/colorGrading.ts";
import { el, iconButton } from "./dom.ts";
import { closeTooltip } from "./tooltip.ts";

const DEGREE = Math.PI / 180;
const RED = 120 * DEGREE;
const ARC = 55 * DEGREE;
const ARC_INSET = 3.5;
const RING_INSET = 11;
const RING_WIDTH = 4;
const PIXELS_PER_PERCENT = 4;

const angleOf = (hue: number) => RED + hue * DEGREE;
const hueOf = (angle: number) => (Math.round((angle - RED) / DEGREE) + 360) % 360;
const signed = (n: number) => Math.max(-1, Math.min(1, n));

function offset(start: GradingWheel, dx: number, dy: number, holdHue = false, holdStrength = false): GradingWheel {
  if (!dx && !dy) return start;
  const angle = angleOf(start.hue);
  const x = start.strength * Math.cos(angle) + dx;
  const y = start.strength * Math.sin(angle) + dy;
  const radius = Math.min(100, Math.round(Math.hypot(x, y)));
  return {
    ...start,
    hue: holdHue || !radius ? start.hue : hueOf(Math.atan2(y, x)),
    strength: holdStrength ? start.strength : radius,
  };
}

// Only the two white points move. Keep the spectrum and the scale on a
// single backing canvas so dragging doesn't rasterize either one again.
function drawWheel(canvas: HTMLCanvasElement, size: number, selected: boolean) {
  const scale = Math.max(2, window.devicePixelRatio);
  canvas.width = canvas.height = Math.round(size * scale);
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
  const ring = size / 2 - RING_INSET;
  const inner = ring - RING_WIDTH;
  const spectrum = context.createConicGradient(-RED, 0, 0);
  for (let step = 0; step <= 12; step++) spectrum.addColorStop(step / 12, `hsl(${360 - 30 * step} 98% 56%)`);
  context.beginPath();
  context.arc(0, 0, ring, 0, 2 * Math.PI);
  context.fillStyle = spectrum;
  context.fill();
  context.strokeStyle = "rgba(0,0,0,.35)";
  context.lineWidth = 0.85;
  context.stroke();

  const shade = context.createRadialGradient(0, 0, 0, 0, 0, inner);
  shade.addColorStop(0, "rgb(60,60,62)");
  shade.addColorStop(0.65, "rgba(35,35,38,.78)");
  shade.addColorStop(1, "rgba(16,16,18,.58)");
  context.beginPath();
  context.arc(0, 0, inner, 0, 2 * Math.PI);
  context.fillStyle = shade;
  context.fill();
  if (!selected) {
    context.fillStyle = "rgba(0,0,0,.55)";
    context.fill();
  }
  context.strokeStyle = "rgba(0,0,0,.25)";
  context.lineWidth = 0.75;
  context.stroke();
  context.beginPath();
  context.moveTo(-inner, 0);
  context.lineTo(inner, 0);
  context.moveTo(0, -inner);
  context.lineTo(0, inner);
  context.strokeStyle = "rgba(255,255,255,.29)";
  context.stroke();

  const radius = size / 2 - ARC_INSET;
  const span = radius * Math.sin(ARC);
  const track = context.createLinearGradient(0, -span, 0, span);
  track.addColorStop(0, "white");
  track.addColorStop(0.5, "#8c8c8c");
  track.addColorStop(1, "#111");
  context.beginPath();
  context.arc(0, 0, radius, -ARC, ARC);
  context.lineCap = "round";
  context.strokeStyle = "rgba(128,128,128,.34)";
  context.lineWidth = 4.5;
  context.stroke();
  context.strokeStyle = track;
  context.lineWidth = 3;
  context.stroke();
}

interface WheelOptions {
  select(): void;
  mask(): void;
  preview(wheel: GradingWheel): void;
  change(wheel: GradingWheel): void;
  cancel(): void;
}

export function createGradingWheel(range: GradingRange, name: string, options: WheelOptions) {
  const element = el("div", "canvas-grading-zone");
  element.dataset.range = range;
  const caption = el("div", "canvas-grading-caption");
  const dot = iconButton(
    "canvas-grading-dot",
    `Preview ${range}`,
    `Hold to preview ${range === "global" ? "the entire image" : range}`,
  );
  dot.ariaPressed = "false";
  dot.setAttribute(
    "aria-description",
    "Hold Space or Enter to see which areas this wheel affects. Release to return to the image.",
  );
  const label = el("button", "flat-button", name);
  label.type = "button";
  label.addEventListener("click", options.select);
  caption.append(dot, label);
  const target = el("button", "color-wheel canvas-grading-wheel");
  target.type = "button";
  target.ariaLabel = `${name} color wheel`;
  target.dataset.tooltip =
    "Drag anywhere inside to move the point\nDrag the ring for hue only\nDrag the outer arc for luminance\nDouble-click to reset";
  target.dataset.tooltipHint = "";
  target.dataset.tooltipWait = "";
  const canvas = el("canvas", "color-wheel-canvas");
  const knob = el("span", "color-wheel-knob is-tone");
  const light = el("span", "color-wheel-knob is-tone");
  target.append(canvas, knob, light);
  element.append(caption, target);
  let shown = DEFAULT_WHEEL;
  let size = 0;
  function place(point: HTMLElement, angle: number, radius: number) {
    point.style.left = `calc(50% + ${radius * Math.cos(angle)}px)`;
    point.style.top = `calc(50% - ${radius * Math.sin(angle)}px)`;
  }
  function position() {
    const inner = size / 2 - RING_INSET - RING_WIDTH;
    place(knob, angleOf(shown.hue), ((inner - 5) * shown.strength) / 100);
    place(light, (ARC * shown.luminance) / 100, size / 2 - ARC_INSET);
  }
  function resize() {
    const width = target.clientWidth;
    if (width <= 2 * (RING_INSET + RING_WIDTH)) return;
    size = width;
    drawWheel(canvas, size, target.ariaPressed === "true");
    position();
  }
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
  observer?.observe(target);

  let cancelHold: (() => void) | undefined;
  function hold(
    button: HTMLButtonElement,
    press: PointerEvent | KeyboardEvent,
    end: (keep: boolean) => void,
    move?: (event: PointerEvent) => void,
  ) {
    press.preventDefault();
    button.focus({ preventScroll: true });
    closeTooltip();
    const events = new AbortController();
    const { signal } = events;
    const finish = (keep: boolean) => {
      events.abort();
      cancelHold = undefined;
      if ("pointerId" in press && button.hasPointerCapture?.(press.pointerId))
        button.releasePointerCapture(press.pointerId);
      end(keep);
    };
    cancelHold = () => finish(false);
    window.addEventListener("blur", cancelHold, { signal });
    button.addEventListener("blur", cancelHold, { signal });
    button.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      },
      { signal },
    );
    if ("pointerId" in press) {
      const { pointerId } = press;
      button.setPointerCapture?.(pointerId);
      if (move)
        button.addEventListener(
          "pointermove",
          (event) => {
            if (event.pointerId === pointerId) move(event);
          },
          { signal },
        );
      const release = (event: PointerEvent) => {
        if (event.pointerId === pointerId) finish(event.type === "pointerup");
      };
      button.addEventListener("pointerup", release, { signal });
      button.addEventListener("pointercancel", release, { signal });
      // A wheel removed during a drag loses capture on the document.
      document.addEventListener("lostpointercapture", release, { capture: true, signal });
    } else {
      button.addEventListener(
        "keyup",
        (event) => {
          if (event.key === press.key) finish(false);
        },
        { signal },
      );
    }
  }

  function previewRange(event: PointerEvent | KeyboardEvent) {
    if (cancelHold) return;
    hold(dot, event, () => {
      dot.ariaPressed = "false";
      options.cancel();
    });
    dot.ariaPressed = "true";
    options.mask();
  }
  dot.addEventListener("pointerdown", (event) => {
    if (event.button === 0) previewRange(event);
  });
  dot.addEventListener("keydown", (event) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (!event.repeat) previewRange(event);
  });
  dot.addEventListener("contextmenu", (event) => event.preventDefault());

  // A zoomed Flow node scales the hit areas. Measure the relative drag in
  // screen pixels so zooming doesn't change its sensitivity.
  function point(event: MouseEvent) {
    const box = target.getBoundingClientRect();
    const radius = (target.clientWidth || box.width) / 2;
    const scale = (2 * radius) / box.width;
    const x = (event.clientX - box.left) * scale - radius;
    const y = radius - (event.clientY - box.top) * scale;
    const distance = Math.hypot(x, y),
      angle = Math.atan2(y, x);
    const arc = distance > radius - RING_INSET + 2 && Math.abs(angle) <= ARC + 0.12;
    return { y, radius, distance, angle, arc };
  }

  target.addEventListener("pointerdown", (press) => {
    if (cancelHold || target.disabled || press.button !== 0) return;
    const { radius, distance, arc } = point(press);
    if (!radius || distance > radius + 2) return;
    target.focus({ preventScroll: true });
    options.select();
    const start = shown;
    const rim = distance >= radius - RING_INSET - RING_WIDTH;
    let next: GradingWheel | undefined;
    function move(event: PointerEvent) {
      const previous = next;
      if (arc || rim) {
        const { y, radius, distance, angle } = point(event);
        if (arc) {
          const phi = Math.asin(signed(y / (radius - ARC_INSET)));
          next = { ...start, luminance: Math.round(100 * signed(phi / ARC)) };
        } else {
          next = { ...start, hue: distance < 1 || event.shiftKey ? start.hue : hueOf(angle) };
        }
      } else {
        const dx = (event.clientX - press.clientX) / PIXELS_PER_PERCENT;
        const dy = (press.clientY - event.clientY) / PIXELS_PER_PERCENT;
        if (!next && Math.hypot(dx, dy) < 1) return;
        next = offset(start, dx, dy, event.shiftKey, event.ctrlKey || event.metaKey);
      }
      if (previous?.hue === next.hue && previous.strength === next.strength && previous.luminance === next.luminance)
        return;
      options.preview(next);
    }
    hold(
      target,
      press,
      (keep) => {
        document.documentElement.classList.remove("dragging-grading-wheel");
        if (!next) return;
        if (keep) options.change(next);
        else options.cancel();
      },
      move,
    );
    document.documentElement.classList.add("dragging-grading-wheel");
    if (arc || rim) move(press);
  });
  target.addEventListener("click", (event) => {
    if (!event.detail) options.select();
  });
  target.addEventListener("dblclick", (event) => {
    if (target.disabled || cancelHold) return;
    options.select();
    options.change(point(event).arc ? { ...shown, luminance: 0 } : DEFAULT_WHEEL);
  });
  target.addEventListener("keydown", (event) => {
    if (cancelHold || target.disabled || event.metaKey || event.ctrlKey) return;
    const step = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
    if (!step && event.key !== "Home") return;
    event.preventDefault();
    options.select();
    if (!step) return options.change(DEFAULT_WHEEL);
    const n = event.shiftKey ? 10 : 1;
    const [x, y] = step;
    options.change(
      event.altKey
        ? { ...shown, luminance: Math.max(-100, Math.min(100, shown.luminance + n * (x + y))) }
        : offset(shown, n * x, n * y),
    );
  });
  return {
    element,
    show(wheel: GradingWheel, selected: boolean, editable: boolean) {
      const selectionChanged = target.ariaPressed !== String(selected);
      if (wheel === shown && !selectionChanged && target.disabled === !editable) return;
      shown = wheel;
      label.ariaPressed = target.ariaPressed = String(selected);
      target.disabled = !editable;
      target.setAttribute(
        "aria-description",
        `${wheel.hue}°, ${wheel.strength}% tint strength, ${wheel.saturation}% saturation, ${wheel.luminance} luminance. Move the point with arrow keys, Alt and arrows for luminance, Home to reset.`,
      );
      if (size) {
        if (selectionChanged) drawWheel(canvas, size, selected);
        position();
      }
    },
    cancel() {
      cancelHold?.();
    },
    dispose() {
      cancelHold?.();
      observer?.disconnect();
    },
  };
}
