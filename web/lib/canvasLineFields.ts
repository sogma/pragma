// A canvas line's own settings: its thickness and style, a row for each end
// with its place and arrowhead, and the size its heads share.
import type { CanvasShapeLayer } from "../../src/protocol/canvasFile.ts";
import {
  ARROWHEADS,
  type ArrowheadName,
  LINE_DEFAULTS,
  LINE_LIMITS,
  LINE_STYLES,
  type LineSettings,
} from "../../src/protocol/canvasLine.ts";
import type { LineEnd } from "./canvasGradientLine.ts";
import { ARROWHEAD_NAMES, LINE_STYLE_NAMES, SHAPE_FIELDS } from "./canvasLayerFields.ts";
import { arrowheadsOf, endsOf, type LineLayer, movedEnd } from "./canvasLine.ts";
import { el } from "./dom.ts";
import { createNumberBox, type NumberBox, type NumberBoxOptions } from "./numberBox.ts";
import { type PickerMenus, wireChoicePicker } from "./picker.ts";
import { createSegmented } from "./segmented.ts";

export type LineChange = Partial<CanvasShapeLayer>;

export interface LineFieldsOptions {
  menus: PickerMenus;
  /** The farthest a line may reach along either side, in pixels. */
  most: number;
  current(): LineLayer | undefined;
  /** Draw this change, keep nothing. */
  preview(change: LineChange): void;
  /** Keep this change. */
  change(change: LineChange): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
}

const STYLES = LINE_STYLES.map((value) => ({
  value,
  label: LINE_STYLE_NAMES[value],
  className: `canvas-line-${value}`,
}));
const HEADS = ARROWHEADS.map((value) => ({
  value,
  label: ARROWHEAD_NAMES[value],
  glyph: value === "none" ? "var(--icon-line-solid)" : `var(--icon-arrowhead-${value})`,
}));
const ENDS = [
  { end: "from", side: "start", name: "Start" },
  { end: "to", side: "end", name: "End" },
] as const;

// A setting at its default stays out of the layer, as it does out of the file.
const withHeads = (layer: LineLayer, next: Partial<NonNullable<LineSettings["arrowheads"]>>): LineChange => {
  const arrowheads = { ...arrowheadsOf(layer), ...next };
  const usual = LINE_DEFAULTS.arrowheads;
  const plain = arrowheads.start === usual.start && arrowheads.end === usual.end && arrowheads.size === usual.size;
  return { arrowheads: plain ? undefined : arrowheads };
};

export function createLineFields(options: LineFieldsOptions) {
  const { current } = options;
  const number = (
    shape: Pick<NumberBoxOptions, "label" | "mark" | "min" | "max" | "unit" | "reset" | "filled">,
    set: (layer: LineLayer, value: number) => LineChange,
  ): NumberBox =>
    createNumberBox({
      ...shape,
      step: 1,
      preview(value) {
        const layer = current();
        if (layer) options.preview(set(layer, value));
      },
      change(value) {
        const layer = current();
        if (layer && value !== undefined) options.change(set(layer, value));
      },
      cancel: () => options.cancel(),
    });

  const { label, glyph, unit } = SHAPE_FIELDS.thickness;
  const usual = LINE_DEFAULTS.thickness;
  const thickness = number(
    { label, mark: { glyph }, ...LINE_LIMITS.thickness, unit, reset: usual, filled: true },
    (_, value) => ({ thickness: value === usual ? undefined : value }),
  );
  const style = createSegmented("Line style", STYLES, (value) =>
    options.change({ lineStyle: value === LINE_DEFAULTS.lineStyle ? undefined : value }),
  );
  style.setCompact(true);
  const drawn = el("div", "canvas-line-row canvas-line-drawn");
  drawn.append(thickness.element, style.element);

  const ends = ENDS.map(({ end, side, name }) => {
    const place = (axis: "x" | "y") => {
      const held = (layer: LineLayer, value: number) => {
        const other = endsOf(layer)[end === "from" ? "to" : "from"][axis];
        return Math.min(other + options.most, Math.max(other - options.most, value));
      };
      return number(
        {
          label: `${name} ${axis.toUpperCase()}`,
          mark: { letter: axis.toUpperCase() },
          min: -Number.MAX_SAFE_INTEGER,
          max: Number.MAX_SAFE_INTEGER,
        },
        (layer, value) => movedEnd(layer, end, { ...endsOf(layer)[end], [axis]: held(layer, value) }),
      );
    };
    const [x, y] = [place("x"), place("y")];
    const button = el("button", "form-input settings-select canvas-line-head");
    const headed = (value: string): LineChange => {
      const layer = current();
      return layer ? withHeads(layer, { [side]: value as ArrowheadName }) : {};
    };
    if (side === "start") button.classList.add("canvas-line-starts");
    const head = wireChoicePicker(button, HEADS, {
      role: `${name} arrowhead`,
      contextMenu: options.menus,
      align: "end",
      className: side === "start" ? "canvas-line-starts" : undefined,
      pick: (value) => options.change(headed(value)),
      preview: { show: (value) => options.preview(headed(value)), end: () => options.cancel() },
    });
    const element = el("div", "canvas-line-row canvas-line-end");
    element.append(x.element, y.element, button);
    return {
      name,
      element,
      show(layer: LineLayer, editable: boolean): void {
        const at = endsOf(layer)[end];
        x.show(at.x);
        y.show(at.y);
        head.show(arrowheadsOf(layer)[side]);
        for (const box of [x, y]) box.setDisabled(!editable);
        button.disabled = !editable;
      },
    };
  });

  const size = number(
    {
      label: "Arrowhead size",
      mark: { glyph: "var(--icon-arrowhead-size)" },
      filled: true,
      ...LINE_LIMITS.arrowheadSize,
      unit: "%",
      reset: LINE_DEFAULTS.arrowheads.size,
    },
    (layer, value) => withHeads(layer, { size: value }),
  );

  return {
    /** Each row's label and its fields, in order. */
    rows: [
      ["Thickness", drawn],
      ...ends.map(({ name, element }) => [name, element] as const),
      ["Head size", size.element],
    ] as readonly (readonly [string, HTMLElement])[],
    show(layer: LineLayer, editable: boolean): void {
      thickness.show(layer.thickness ?? usual);
      thickness.setDisabled(!editable);
      style.select(layer.lineStyle ?? LINE_DEFAULTS.lineStyle);
      for (const button of style.element.querySelectorAll("button")) button.disabled = !editable;
      for (const end of ends) end.show(layer, editable);
      const { start, end, size: share } = arrowheadsOf(layer);
      size.show(share);
      size.setDisabled(!editable || (start === "none" && end === "none"));
    },
  };
}

/** The handles at a line's two ends, in canvas pixels from its outline's
 * corner. */
export function createLineHandles(press: (end: LineEnd, event: PointerEvent) => void) {
  const handles = ENDS.map(({ end, name }) => {
    const element = el("div", "canvas-handle canvas-line-handle nopan");
    element.dataset.end = end;
    element.dataset.tooltip = `${name} · Hold Shift for 45° steps`;
    element.addEventListener("pointerdown", (event) => press(end, event));
    return { end, element };
  });
  return {
    elements: handles.map(({ element }) => element),
    /** Puts them on `layer`, or hides them. */
    show(layer: LineLayer | undefined, corner: { x: number; y: number }): void {
      const ends = layer && endsOf(layer);
      for (const { end, element } of handles) {
        element.hidden = !ends;
        if (!ends) continue;
        element.style.left = `${ends[end].x - corner.x}px`;
        element.style.top = `${ends[end].y - corner.y}px`;
      }
    },
  };
}
