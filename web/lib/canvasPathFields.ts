// A canvas path's own settings: whether it is open or closed, the selection it
// makes, and the place and kind of the point a Pen tool picked.
import type { CanvasPen, PathChange } from "./canvasPen.ts";
import { el } from "./dom.ts";
import { createNumberBox } from "./numberBox.ts";
import type { PointKind } from "./pathEdit.ts";
import { createSegmented, type SegmentedOption } from "./segmented.ts";

export interface PathFieldsOptions {
  /** Draw this change, keep nothing. */
  preview(change: PathChange): void;
  /** Keep this change. */
  change(change: PathChange): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
  /** Select what the path goes around. */
  select(): void;
}

const ENDS: SegmentedOption<"open" | "closed">[] = [
  { value: "open", label: "Open", className: "canvas-path-open" },
  { value: "closed", label: "Closed", className: "canvas-path-closed" },
];
const KINDS: SegmentedOption<PointKind>[] = [
  { value: "corner", label: "Corner", className: "canvas-point-corner" },
  { value: "smooth", label: "Smooth", className: "canvas-point-smooth" },
  { value: "mirrored", label: "Mirrored", className: "canvas-point-mirrored" },
];

export function createPathFields(options: PathFieldsOptions) {
  const ends = createSegmented("Path ends", ENDS, (value) => options.change({ closed: value === "closed" }));
  ends.setCompact(true);
  const select = el("button", "btn canvas-path-select", "Make Selection");
  select.type = "button";
  select.addEventListener("click", () => options.select());
  const path = el("div", "canvas-path-row");
  path.append(ends.element, select);

  const place = (axis: "x" | "y") =>
    createNumberBox({
      label: `Point ${axis.toUpperCase()}`,
      mark: { letter: axis.toUpperCase() },
      min: -Number.MAX_SAFE_INTEGER,
      max: Number.MAX_SAFE_INTEGER,
      step: 1,
      empty: "",
      preview: (value) => options.preview({ [axis]: value }),
      change: (value) => {
        if (value !== undefined) options.change({ [axis]: value });
      },
      cancel: () => options.cancel(),
    });
  const [x, y] = [place("x"), place("y")];
  const kind = createSegmented("Point kind", KINDS, (value) => options.change({ kind: value }));
  kind.setCompact(true);
  const kinds = [...kind.element.querySelectorAll("button")];
  const point = el("div", "canvas-path-row canvas-path-point");
  point.append(x.element, y.element, kind.element);

  return {
    /** Each row's label and its fields, in order. */
    rows: [
      ["Path", path],
      ["Point", point],
    ] as readonly (readonly [string, HTMLElement])[],
    show(closed: boolean, picked: ReturnType<CanvasPen["picked"]>, editable: boolean): void {
      ends.select(closed ? "closed" : "open");
      for (const button of ends.element.querySelectorAll("button")) button.disabled = !editable;
      x.show(picked && Math.round(picked.x));
      y.show(picked && Math.round(picked.y));
      const disabled = !editable || !picked;
      for (const box of [x, y]) box.setDisabled(disabled);
      for (const [i, button] of kinds.entries()) {
        const { value } = KINDS[i];
        button.setAttribute("aria-pressed", String(picked?.kind === value));
        // An open path's end has one handle, which mirrors nothing.
        button.disabled = disabled || (value === "mirrored" && !!picked?.isEnd);
      }
    },
  };
}
