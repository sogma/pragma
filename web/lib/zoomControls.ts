// A pane's zoom controls, floating in its bottom-right corner: the zoom as a
// number field with a slider and Reset to 100% (sliderField.ts), and Fit
// view. Every pane that pans and zooms draws them from here, so no two drift
// apart in look or wording.
import { el, iconButton } from "./dom.ts";
import { createSliderField } from "./sliderField.ts";

/** What the controls do, each zoom a scale, 1 being 100%. */
export interface ZoomActions {
  /** The slider moved, or a zoom was typed. */
  zoom(scale: number): void;
  reset(): void;
  fit(): void;
}

/** The slider's ends, as scales. A logarithmic slider multiplies the zoom
 * alike for equal travel, for a range spanning tenfold and more, where a
 * linear one would crowd everything under 100% into its first steps. */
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
  /** A scale past the slider's ends pins its thumb, while the field says
   * the true zoom. */
  show(scale: number): void;
  isOpen(): boolean;
  /** Closes the slider. */
  close(): void;
  /** Closes the slider and hands focus back to the zoom's field. */
  dismiss(): void;
  dispose(): void;
}

export function createZoomControls(range: ZoomRange): ZoomControls {
  let actions: ZoomActions | undefined;
  const element = el("div", "zoom-controls floating-toolbar");
  const field = createSliderField({
    label: "Zoom",
    min: range.min * 100,
    max: range.max * 100,
    logarithmic: range.logarithmic,
    reset: 100,
    look: "flat",
  });
  field.connect({
    preview: (percent) => actions?.zoom(percent / 100),
    change: (percent) => actions?.zoom(percent / 100),
    reset: () => actions?.reset(),
  });
  const fit = iconButton("zoom-controls-fit", "Fit view");
  fit.append(el("span", "zoom-controls-fit-icon"));
  fit.addEventListener("click", () => actions?.fit());
  element.append(field.element, fit);
  field.show(100);

  return {
    element,
    connect(next) {
      actions = next;
    },
    show: (scale) => field.show(scale * 100),
    isOpen: field.isOpen,
    close: field.close,
    dismiss: field.dismiss,
    dispose: field.dispose,
  };
}
