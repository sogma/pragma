// Canvas and Flow share the zoom field and Fit view. Each pane decides
// which viewport counts as fitted, since the content can change under it.
import { el, iconButton } from "./dom.ts";
import { createNumberBox } from "./numberBox.ts";

/** What the controls do, each zoom a scale, 1 being 100%. */
export interface ZoomActions {
  zoom(scale: number): void;
  reset(): void;
  fit(): void;
  /** Whether the view is the one `fit` frames. */
  fitted(): boolean;
}

/** The field's limits as scales. For wide ranges, equal drags multiply the
 * zoom by the same factor so the low end stays precise. */
export interface ZoomRange {
  min: number;
  max: number;
  logarithmic?: boolean;
}

export interface ZoomControls {
  /** The floating box, which a pane may give controls of its own. */
  element: HTMLDivElement;
  /** What the controls do; until then they do nothing. */
  connect(actions: ZoomActions): void;
  /** Fit and pinch can go beyond the field's limits. Show the true zoom. */
  show(scale: number): void;
}

const FIT = "Fit view";
const HUNDRED = "Zoom to 100%";
const STEPS_TO_DOUBLE = 50;

export function createZoomControls(range: ZoomRange): ZoomControls {
  let actions: ZoomActions | undefined;
  let scale = 1;
  let beforePreview: number | undefined;
  const element = el("div", "zoom-controls floating-toolbar fades-when-away");
  const field = createNumberBox({
    label: "Zoom",
    mark: { glyph: "var(--icon-zoom-in)" },
    min: range.min * 100,
    max: range.max * 100,
    step: 1,
    unit: "%",
    selectOnFocus: true,
    drag: range.logarithmic ? (from, steps) => from * 2 ** (steps / STEPS_TO_DOUBLE) : undefined,
    reset: 100,
    preview(percent) {
      beforePreview ??= scale;
      actions?.zoom(percent / 100);
    },
    change(percent) {
      beforePreview = undefined;
      if (percent === undefined) return;
      field.show(percent);
      if (percent / 100 === scale) return;
      if (percent === 100) actions?.reset();
      else actions?.zoom(percent / 100);
    },
    cancel() {
      const restore = beforePreview;
      beforePreview = undefined;
      if (restore !== undefined && restore !== scale) actions?.zoom(restore);
    },
  });
  const fit = iconButton("zoom-controls-fit", FIT);
  fit.append(el("span", "zoom-controls-fit-icon"));
  // The button is named for what a click would do, asked of the pane as it
  // is pointed at or focused: a view stops being fitted with nothing here
  // told (a node moved, the pane resized).
  const name = (fitted: boolean) => fit.setAttribute("aria-label", fitted ? HUNDRED : FIT);
  fit.addEventListener("pointerenter", () => name(actions?.fitted() ?? false));
  fit.addEventListener("focus", () => name(actions?.fitted() ?? false));
  fit.addEventListener("click", () => {
    if (!actions) return;
    const fitted = actions.fitted();
    if (fitted) actions.reset();
    else actions.fit();
    name(!fitted);
  });
  element.append(field.element, fit);
  field.show(100);

  return {
    element,
    connect(next) {
      actions = next;
    },
    show(next) {
      scale = next;
      // The pane reports every preview back. Keep the field's starting
      // value until release so a cancelled drag can restore it.
      if (beforePreview === undefined) field.show(Math.round(next * 100));
    },
  };
}
