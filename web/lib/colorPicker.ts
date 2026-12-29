// An anchored color-picker popover: a grid of preset swatches over a custom
// hex entry, kept standalone so any surface can use it (the `.table.html`
// `color` column is one). It is created on open and opens through flyout.ts,
// which places and dismisses it, so a call site adds no markup of its own.

import { normalizeHexColor } from "../../src/protocol/types.ts";
import { type Hsb, hexToHsb, hexToRgb, hsbToHex, hsbToHsl, hslToHsb, rgbToHex } from "./color.ts";
import { createColorWheel } from "./colorWheel.ts";
import { el, iconButton } from "./dom.ts";
import { openFlyout } from "./flyout.ts";
import { LOGO_COLORS } from "./logoColors.ts";
import { createSegmented } from "./segmented.ts";

export interface ColorPickerOptions {
  /** The element the popover points at — placed just below it, flipped
   * above when there isn't room. */
  anchor: HTMLElement;
  /** Current value: a hex string (`#rgb`/`#rrggbb`, any case) or "". A value
   * matching a preset shows that swatch selected; any other non-empty value
   * pre-fills (and auto-expands) the custom field. */
  value: string;
  /** For targets with different colors, leave every swatch unpressed and
   * restore the individual values on Escape after a settled edit. */
  restoreMixed?: () => void;
  /** The color the target shows with none of its own, as any CSS color. The
   * first swatch then shows it and is named "Default" instead of "No
   * color"; either way it picks "". */
  fallback?: string;
  /** Fired with each pick: a canonical lowercase `#rrggbb` string, or "" for
   * the first swatch. A swatch closes the popover. The custom section fires
   * as each change settles (a drag let go, a field left) and stays open;
   * Escape fires once more with the value it opened with. */
  onPick: (value: string) => void;
  /** Fired with each change the custom section makes before it settles: a
   * drag's every move, each keystroke that reads as a color. The target may
   * show it, keeping only what `onPick` hears; `onPreviewEnd` hears a preview
   * no pick replaced, as the popover closes. */
  onPreview?: (value: string) => void;
  onPreviewEnd?: () => void;
  /** Hears every way the popover closes, after `onPreviewEnd`. */
  onClose?: () => void;
}

interface Preset {
  name: string;
  hex: string;
}

// The logo's colors as the strong row, under a pale row that keeps each
// strong hue at one shared lightness, column by column. The logo's teal is
// left out because it shares cyan's hue; Purple fills the logo's gap between
// blue and crimson; Light crimson leans pink to stay apart from Light red.
// 9 per row — see COLUMNS, which the arrow-key navigation below also reads.
const COLUMNS = 9;
const PRESET_COLORS: Preset[] = [
  { name: "Light red", hex: "#fcd5ce" },
  { name: "Light orange", hex: "#fee0c9" },
  { name: "Light yellow", hex: "#fcedc1" },
  { name: "Light green", hex: "#ceecd5" },
  { name: "Light cyan", hex: "#c8eff3" },
  { name: "Light blue", hex: "#cae3f9" },
  { name: "Light purple", hex: "#e6d9f8" },
  { name: "Light crimson", hex: "#f9d4e3" },
  { name: "Gray", hex: "#9b9a97" },
  { name: "Red", hex: LOGO_COLORS.red },
  { name: "Orange", hex: LOGO_COLORS.orange },
  { name: "Yellow", hex: LOGO_COLORS.yellow },
  { name: "Green", hex: LOGO_COLORS.green },
  { name: "Cyan", hex: LOGO_COLORS.cyan },
  { name: "Blue", hex: LOGO_COLORS.blue },
  { name: "Purple", hex: "#9751d7" },
  { name: "Crimson", hex: LOGO_COLORS.crimson },
];

function isPreset(hex: string): boolean {
  return PRESET_COLORS.some((preset) => preset.hex === hex);
}

/** Opens the popover anchored to `anchor`, closing any other popover. */
export function openColorPicker({
  anchor,
  value,
  restoreMixed,
  fallback,
  onPick,
  onPreview,
  onPreviewEnd,
  onClose,
}: ColorPickerOptions): void {
  const current = restoreMixed ? undefined : normalizeHexColor(value);

  const popover = document.createElement("div");
  popover.className = "popover color-picker";
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", "Choose a color");

  // The value the target holds now: every settled custom change reaches it.
  let committed = current;
  // Whether the target shows a preview that no pick has replaced.
  let previewing = false;
  // Set by Escape: the field it leaves settles as the popover closes, a
  // change that must not reach the target.
  let escaping = false;
  const pick = (next: string): void => {
    previewing = false;
    onPick(next);
  };
  const endPreview = (): void => {
    if (!previewing) return;
    previewing = false;
    onPreviewEnd?.();
  };

  const commit = (next: string): void => {
    pick(normalizeHexColor(next));
    flyout.close();
  };

  // --- Preset grid -----------------------------------------------------------
  const grid = document.createElement("div");
  grid.className = "color-picker-grid";
  const swatches: HTMLButtonElement[] = [];
  const swatchValues: string[] = [];
  const markPressed = (next: string): void => {
    swatches.forEach((swatch, index) => {
      if (swatchValues[index] === next) swatch.setAttribute("aria-pressed", "true");
      else swatch.removeAttribute("aria-pressed");
    });
  };

  const addSwatch = (opts: { value: string; label: string; fill?: string }): void => {
    const fill = opts.fill ?? opts.value;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "color-picker-swatch";
    if (!fill) button.classList.add("is-empty");
    button.style.setProperty("--swatch", fill || "transparent");
    button.setAttribute("aria-label", opts.label);
    if (current === opts.value) button.setAttribute("aria-pressed", "true");
    button.addEventListener("click", () => commit(opts.value));
    swatches.push(button);
    swatchValues.push(opts.value);
    grid.appendChild(button);
  };

  addSwatch(fallback ? { value: "", label: "Default", fill: fallback } : { value: "", label: "No color" });
  for (const preset of PRESET_COLORS) addSwatch({ value: preset.hex, label: preset.name });

  grid.addEventListener("keydown", (event) => {
    const index = swatches.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const delta =
      event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowLeft"
          ? -1
          : event.key === "ArrowDown"
            ? COLUMNS
            : event.key === "ArrowUp"
              ? -COLUMNS
              : 0;
    if (delta === 0) return;
    event.preventDefault();
    const next = index + delta;
    if (next >= 0 && next < swatches.length) swatches[next].focus();
  });

  popover.appendChild(grid);

  // --- Custom color ----------------------------------------------------------
  const footer = el("div", "color-picker-footer");
  const toggle = el("button", "color-picker-custom-toggle", "Set custom color");
  toggle.type = "button";
  const custom = createCustom({
    original: current ?? "",
    onInput: (next) => {
      if (!onPreview) return;
      previewing = true;
      onPreview(next);
    },
    onSettle: (next) => {
      if (escaping) return;
      if (next === committed) {
        endPreview();
        return;
      }
      committed = next;
      markPressed(next);
      pick(next);
    },
    onDone: () => flyout.close(),
  });

  const expandCustom = (): void => {
    toggle.hidden = true;
    custom.element.hidden = false;
  };
  toggle.addEventListener("click", () => {
    expandCustom();
    custom.redraw();
    flyout.reposition();
    custom.focusHex();
  });

  // An already-custom color opens on the custom section, editable without a click.
  if (current && !isPreset(current)) expandCustom();
  else custom.element.hidden = true;

  footer.append(toggle, custom.element);
  popover.appendChild(footer);

  // Escape puts back the color the popover opened with, as every change
  // here has already reached the target. Caught before the app's own Escape,
  // which closes a popover and keeps what it holds.
  popover.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    escaping = true;
    if (committed !== current) {
      if (current === undefined) restoreMixed?.();
      else pick(current);
    }
    flyout.close();
  });

  // --- Mount, focus --------------------------------------------------------
  const flyout = openFlyout(anchor, popover, () => {
    endPreview();
    onClose?.();
  });
  custom.redraw();
  const selected = swatches.find((swatch) => swatch.getAttribute("aria-pressed") === "true");
  (selected ?? swatches[0]).focus();
}

type FieldModel = "hsb" | "hsl" | "rgb";

interface FieldSpec {
  label: string;
  unit: string;
  max: number;
  read: (color: Hsb) => number;
  write: (color: Hsb, value: number) => Hsb;
}

// The fields a popover opens with: the set last chosen in this window.
let fieldModel: FieldModel = "hsb";

// A gray or black from RGB has lost its hue, and black its saturation too:
// the wheel keeps its own, so the knobs don't jump.
const holding = (next: Hsb, previous: Hsb): Hsb => ({
  h: next.s === 0 || next.b === 0 ? previous.h : next.h,
  s: next.b === 0 ? previous.s : next.s,
  b: next.b,
});

const HUE: FieldSpec = { label: "Hue", unit: "°", max: 360, read: (c) => c.h, write: (c, n) => ({ ...c, h: n % 360 }) };
const hslField = (label: string, index: 0 | 1): FieldSpec => ({
  label,
  unit: "%",
  max: 100,
  read: (c) => hsbToHsl(c.s, c.b)[index] * 100,
  write: (c, n) => {
    const hsl = hsbToHsl(c.s, c.b);
    hsl[index] = n / 100;
    const [s, b] = hslToHsb(hsl[0], hsl[1]);
    return { ...c, s, b };
  },
});
const rgbField = (label: string, index: number): FieldSpec => ({
  label,
  unit: "",
  max: 255,
  read: (c) => hexToRgb(hsbToHex(c))[index],
  write: (c, n) => {
    const rgb = hexToRgb(hsbToHex(c));
    rgb[index] = n;
    return holding(hexToHsb(rgbToHex(rgb)), c);
  },
});
const FIELDS: Record<FieldModel, FieldSpec[]> = {
  hsb: [
    HUE,
    { label: "Saturation", unit: "%", max: 100, read: (c) => c.s * 100, write: (c, n) => ({ ...c, s: n / 100 }) },
    { label: "Brightness", unit: "%", max: 100, read: (c) => c.b * 100, write: (c, n) => ({ ...c, b: n / 100 }) },
  ],
  hsl: [HUE, hslField("Saturation", 0), hslField("Lightness", 1)],
  rgb: [rgbField("Red", 0), rgbField("Green", 1), rgbField("Blue", 2)],
};

interface EyeDropperApi {
  open(): Promise<{ sRGBHex: string }>;
}

// The wheel, a Before and New swatch, three fields and the hex. `onInput`
// hears each change as it is made, `onSettle` each settled one, `onDone` an
// Enter that keeps it and closes.
function createCustom(opts: {
  original: string;
  onInput: (value: string) => void;
  onSettle: (value: string) => void;
  onDone: () => void;
}) {
  const { original, onInput, onSettle, onDone } = opts;
  const element = el("div", "color-picker-custom");
  let hsb: Hsb = original ? hexToHsb(original) : { h: 0, s: 0, b: 1 };

  const wheel = createColorWheel(
    (next) => show(next, "wheel"),
    () => settle(),
  );

  const readout = el("div", "color-picker-readout");
  const compare = el("div", "color-picker-compare");
  const fresh = el("span", "color-picker-new");
  const before = el("button", original ? "color-picker-before" : "color-picker-before is-empty");
  before.type = "button";
  before.style.background = original || "";
  before.setAttribute("aria-label", original ? `Back to ${original}` : "Back to no color");
  before.dataset.tooltip = "Before";
  before.addEventListener("click", () => {
    if (original) show(holding(hexToHsb(original), hsb));
    onSettle(original);
  });
  compare.append(fresh, before);

  const fields = el("div", "color-picker-fields");
  const rows = [0, 1, 2].map((index) => {
    const label = el("span", "color-picker-scrub");
    label.dataset.tooltip = "Drag to change";
    const input = el("input", "form-input color-picker-number");
    input.type = "text";
    input.inputMode = "decimal";
    input.spellcheck = false;
    const unit = el("span", "color-picker-unit");
    fields.append(label, input, unit);
    const spec = () => FIELDS[fieldModel][index];

    input.addEventListener("input", () => {
      const n = parseFloat(input.value);
      if (Number.isFinite(n)) show(spec().write(hsb, Math.min(spec().max, Math.max(0, n))), input);
    });
    input.addEventListener("change", () => {
      showField(index);
      settle();
    });

    let scrub: { x: number; value: number } | null = null;
    label.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      label.setPointerCapture?.(event.pointerId);
      scrub = { x: event.clientX, value: spec().read(hsb) };
    });
    label.addEventListener("pointermove", (event) => {
      if (!scrub) return;
      const step = spec().max === 100 ? 0.5 : 1;
      show(spec().write(hsb, Math.min(spec().max, Math.max(0, scrub.value + (event.clientX - scrub.x) * step))));
    });
    const release = (): void => {
      if (!scrub) return;
      scrub = null;
      settle();
    };
    label.addEventListener("pointerup", release);
    label.addEventListener("pointercancel", release);
    return { label, input, unit };
  });
  readout.append(compare, fields);

  const hexRow = el("div", "color-picker-hex-row");
  const hexInput = el("input", "form-input color-picker-hex");
  hexInput.type = "text";
  hexInput.spellcheck = false;
  hexInput.placeholder = "#rrggbb";
  hexInput.setAttribute("aria-label", "Hex color");
  hexInput.addEventListener("input", () => {
    const hex = normalizeHexColor(hexInput.value);
    if (hex) show(holding(hexToHsb(hex), hsb), hexInput);
  });
  hexInput.addEventListener("change", () => {
    hexInput.value = hsbToHex(hsb);
    settle();
  });

  const models = createSegmented<FieldModel>(
    "Fields",
    [
      { value: "hsb", label: "HSB", className: "" },
      { value: "hsl", label: "HSL", className: "" },
      { value: "rgb", label: "RGB", className: "" },
    ],
    (model) => {
      fieldModel = model;
      models.select(model);
      for (const index of rows.keys()) showField(index);
    },
  );
  models.select(fieldModel);
  hexRow.append(hexInput, models.element);

  // Only where the platform can sample the screen: Chromium, so the desktop app.
  const EyeDropper = (window as { EyeDropper?: new () => EyeDropperApi }).EyeDropper;
  if (EyeDropper) {
    const dropper = iconButton("color-picker-dropper", "Pick a color from the screen");
    dropper.addEventListener("click", async () => {
      try {
        const hex = normalizeHexColor((await new EyeDropper().open()).sRGBHex);
        if (!hex) return;
        show(holding(hexToHsb(hex), hsb));
        settle();
      } catch {
        // Escape or a click away dismissed it: nothing was picked.
      }
    });
    hexRow.append(dropper);
  }

  // Enter in a field keeps the color and closes; in the hex field only once
  // it reads as a color.
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (event.target === hexInput && !normalizeHexColor(hexInput.value)) return;
    settle();
    onDone();
  });

  element.append(wheel.element, readout, hexRow);

  function showField(index: number): void {
    const spec = FIELDS[fieldModel][index];
    const row = rows[index];
    row.label.textContent = spec.label;
    row.input.setAttribute("aria-label", spec.label);
    row.input.value = String(Math.round(spec.read(hsb)));
    row.unit.textContent = spec.unit;
  }

  // `source` is what the change came from, left as the user has it.
  function show(next: Hsb, source?: "wheel" | HTMLInputElement): void {
    draw(next, source);
    onInput(hsbToHex(hsb));
  }

  function draw(next: Hsb, source?: "wheel" | HTMLInputElement): void {
    hsb = next;
    const hex = hsbToHex(hsb);
    if (source !== "wheel") wheel.set(hsb);
    fresh.style.background = hex;
    if (source !== hexInput) hexInput.value = hex;
    rows.forEach((row, index) => {
      if (row.input !== source) showField(index);
    });
  }

  function settle(): void {
    onSettle(hsbToHex(hsb));
  }

  draw(hsb);
  return {
    element,
    redraw: () => wheel.redraw(),
    focusHex: () => {
      hexInput.focus();
      hexInput.select();
    },
  };
}
