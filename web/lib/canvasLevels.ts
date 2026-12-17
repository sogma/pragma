import { CURVE_CHANNELS, type CurveChannel } from "../../src/protocol/curves.ts";
import {
  DEFAULT_LEVELS,
  isDefaultLevels,
  type LevelSettings,
  type Levels,
  levelTables,
  MAX_GAMMA,
  MIN_GAMMA,
} from "../../src/protocol/levels.ts";
import { createCurveChannels } from "./canvasCurves.ts";
import { el, iconButton } from "./dom.ts";
import { createNumberBox, type NumberBox } from "./numberBox.ts";

type Setting = keyof LevelSettings;
const LABELS = {
  black: "Input black",
  gamma: "Gamma",
  white: "Input white",
  outBlack: "Output black",
  outWhite: "Output white",
};

function limits(key: Setting, { black, white }: LevelSettings) {
  if (key === "gamma") return { min: MIN_GAMMA, max: MAX_GAMMA, step: 0.01 };
  return { min: key === "white" ? black + 1 : 0, max: key === "black" ? white - 1 : 255, step: 1 };
}

// The gray handle marks the input that maps halfway between the two outputs.
function position(key: Setting, settings: LevelSettings): number {
  const { black, white, gamma } = settings;
  return key === "gamma" ? black + (white - black) * 0.5 ** gamma : settings[key];
}

function histogram(pixels: Uint8ClampedArray) {
  const bins = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256) };
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    bins.r[pixels[i]] += alpha;
    bins.g[pixels[i + 1]] += alpha;
    bins.b[pixels[i + 2]] += alpha;
  }
  return bins;
}

export function createLevelsEditor(options: {
  preview(levels: Levels): void;
  change(levels: Levels): void;
  cancel(): void;
}) {
  let editable = false;
  let channel: CurveChannel = "rgb";
  let levels: Levels = {};
  let draft: LevelSettings | undefined;
  let drag: { id: number; key: Setting; offset: number } | undefined;
  let typing = false;
  let bins: ReturnType<typeof histogram> | undefined;
  const saved = () => levels[channel] ?? DEFAULT_LEVELS;
  const edited = (key: CurveChannel) => !isDefaultLevels(levels[key] ?? DEFAULT_LEVELS);
  const element = el("div", "canvas-levels");
  element.addEventListener(
    "input",
    () => {
      typing = true;
    },
    true,
  );
  const toolbar = el("div", "canvas-levels-toolbar");
  const channels = createCurveChannels("Levels channel", (value) => {
    if (channel === value) return;
    discard();
    channel = value;
    draw();
  });
  const reset = iconButton("canvas-slider-reset", "Reset all channels");
  reset.append(el("span", "canvas-slider-reset-glyph"));
  reset.addEventListener("click", () => {
    if (!drag && editable) commit({});
  });
  toolbar.append(channels.element, reset);
  const graph = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  graph.setAttribute("viewBox", "0 0 256 100");
  graph.setAttribute("preserveAspectRatio", "none");
  graph.setAttribute("aria-hidden", "true");
  const bars = document.createElementNS("http://www.w3.org/2000/svg", "path");
  graph.append(bars);
  const controls = new Map<Setting, { handle: HTMLButtonElement; box: NumberBox }>();
  element.append(
    toolbar,
    range("Input levels", ["black", "gamma", "white"], graph),
    range("Output levels", ["outBlack", "outWhite"]),
  );

  function drawHistogram() {
    if (!bins) return;
    let counts: Uint32Array;
    if (channel === "rgb") {
      // The master sees the results of the individual channel mappings.
      const { r, g, b } = levels;
      const tables = levelTables({ r, g, b });
      counts = new Uint32Array(256);
      [bins.r, bins.g, bins.b].forEach((source, i) => {
        source.forEach((count, byte) => {
          counts[tables[i][byte]] += count;
        });
      });
    } else counts = bins[channel];
    const peak = Math.max(...counts);
    const heights = Array.from(counts, (n) => (n ? Math.ceil(100 * Math.sqrt(n / peak)) : 0));
    bars.setAttribute("d", peak ? `M0 100${heights.map((height) => `V${100 - height}h1`).join("")}V100Z` : "");
  }

  function draw() {
    const settings = draft ?? saved();
    if (!draft) {
      channels.show(channel, edited);
      graph.dataset.channel = channel;
      reset.disabled = !editable || !CURVE_CHANNELS.some(edited);
      drawHistogram();
    }
    for (const [key, { handle, box }] of controls) {
      const { min, max } = limits(key, settings);
      handle.disabled = !editable;
      handle.style.left = `${(position(key, settings) / 255) * 100}%`;
      handle.setAttribute("aria-valuemin", String(min));
      handle.setAttribute("aria-valuemax", String(max));
      handle.setAttribute("aria-valuenow", String(settings[key]));
      if (!draft || drag) box.show(settings[key]);
      box.setDisabled(!editable);
    }
  }

  function commit(next: Levels) {
    typing = false;
    drag = draft = undefined;
    levels = next;
    draw();
    options.change(next);
  }

  function cancel() {
    typing = false;
    const pending = draft;
    drag = draft = undefined;
    draw();
    if (pending) options.cancel();
  }

  function update(key: Setting, value: number, keep: boolean) {
    const { min, max } = limits(key, saved());
    const clipped = Math.max(min, Math.min(max, value));
    const n = key === "gamma" ? Number(clipped.toFixed(2)) : Math.round(clipped);
    if (keep && saved()[key] === n) return cancel();
    const settings = { ...saved(), [key]: n };
    const next = { ...levels };
    if (isDefaultLevels(settings)) delete next[channel];
    else next[channel] = settings;
    if (keep) return commit(next);
    if (draft?.[key] === n) return;
    draft = settings;
    draw();
    options.preview(next);
  }

  function number(key: Setting) {
    const active = () => editable && !drag && controls.get(key)?.box === box;
    const box = createNumberBox({
      label: LABELS[key],
      mark: { letter: key === "gamma" ? "γ" : "" },
      ...limits(key, DEFAULT_LEVELS),
      preview(value) {
        if (active()) update(key, value, false);
      },
      change(value) {
        if (active() && value !== undefined) update(key, value, true);
      },
      cancel() {
        if (active()) cancel();
      },
    });
    box.element.dataset.level = key;
    return box;
  }

  // Retire pending fields so a delayed blur or drag release can't write to
  // a different channel or undo a history step.
  function discard() {
    if (typing || (draft && !drag)) {
      for (const [key, control] of controls) {
        const old = control.box;
        control.box = number(key);
        old.element.replaceWith(control.box.element);
      }
    }
    if (typing || draft || drag) cancel();
  }

  function range(label: string, keys: Setting[], chart?: SVGElement) {
    const group = el("div", "canvas-levels-group");
    const track = el("div", "canvas-levels-track");
    const fields = el("div", "canvas-levels-fields");
    group.append(el("span", "canvas-field-label", label));
    if (chart) group.append(chart);
    group.append(track, fields);
    for (const key of keys) {
      const handle = el("button", "canvas-levels-handle");
      handle.type = "button";
      handle.dataset.level = key;
      handle.setAttribute("role", "slider");
      handle.setAttribute("aria-label", LABELS[key]);
      handle.addEventListener("keydown", (event) => {
        if (!editable || drag || event.ctrlKey || event.metaKey || event.altKey) return;
        const { min, max, step } = limits(key, saved());
        const delta = step * (event.shiftKey ? 10 : 1);
        const current = saved()[key];
        let next: number;
        if (event.key === "Home") next = min;
        else if (event.key === "End") next = max;
        else if (event.key === "ArrowUp" || event.key === (key === "gamma" ? "ArrowLeft" : "ArrowRight"))
          next = current + delta;
        else if (event.key === "ArrowDown" || event.key === (key === "gamma" ? "ArrowRight" : "ArrowLeft"))
          next = current - delta;
        else return;
        event.preventDefault();
        event.stopPropagation();
        update(key, next, true);
      });
      const box = number(key);
      controls.set(key, { handle, box });
      track.append(handle);
      fields.append(box.element);
    }

    function input(event: PointerEvent) {
      const bounds = track.getBoundingClientRect();
      return ((event.clientX - bounds.left) / bounds.width) * 255;
    }
    function move(event: PointerEvent, keep: boolean) {
      if (!drag || event.pointerId !== drag.id) return;
      const { key, offset } = drag;
      const x = input(event) + offset;
      const { black, white } = saved();
      update(key, key === "gamma" ? -Math.log2(Math.max(0, x - black) / (white - black)) : x, keep);
    }
    track.addEventListener("pointerdown", (event) => {
      if (!editable || drag || event.button !== 0) return;
      event.preventDefault();
      if (document.activeElement instanceof HTMLInputElement && element.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      const x = input(event);
      const hit = keys.find((key) => event.target === controls.get(key)?.handle);
      const distance = (key: Setting) => Math.abs(position(key, saved()) - x);
      const key = hit ?? keys.reduce((a, b) => (distance(a) < distance(b) ? a : b));
      controls.get(key)?.handle.focus({ preventScroll: true });
      track.setPointerCapture?.(event.pointerId);
      drag = { id: event.pointerId, key, offset: hit ? position(key, saved()) - x : 0 };
      if (!hit) move(event, false);
    });
    track.addEventListener("pointermove", (event) => move(event, false));
    track.addEventListener("pointerup", (event) => move(event, true));
    const lost = (event: PointerEvent) => {
      if (drag?.id === event.pointerId) cancel();
    };
    track.addEventListener("pointercancel", lost);
    track.addEventListener("lostpointercapture", lost);
    return group;
  }

  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !drag) return;
    event.stopPropagation();
    event.preventDefault();
    cancel();
  });

  return {
    element,
    sample(pixels: Uint8ClampedArray) {
      bins = histogram(pixels);
      drawHistogram();
    },
    show(next: Levels, canEdit: boolean) {
      if (next !== levels || !canEdit) discard();
      levels = next;
      editable = canEdit;
      draw();
    },
    dispose() {
      editable = false;
      if (drag || draft) cancel();
    },
  };
}
