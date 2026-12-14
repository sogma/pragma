// A pane's zoom controls, floating in its bottom-right corner: a button
// naming the zoom, which opens a slider with Reset to 100%, and Fit view.
// Every pane that pans and zooms draws them from here, so no two drift apart
// in look or wording.
import { el, iconButton } from "./dom.ts";

const RESET_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 4v6h6" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg>';

// A logarithmic slider's steps, end to end.
const LOG_STEPS = 1000;

/** What the controls do, each zoom a scale, 1 being 100%. */
export interface ZoomActions {
  /** The slider moved. */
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
  /** A scale past the slider's ends pins its thumb, while the button says
   * the true zoom. */
  show(scale: number): void;
  isOpen(): boolean;
  /** Closes the popover. */
  close(): void;
  /** Closes the popover and hands focus back to its button. */
  dismiss(): void;
  dispose(): void;
}

const percentOf = (scale: number) => `${Math.round(scale * 100)}%`;

export function createZoomControls(range: ZoomRange): ZoomControls {
  let actions: ZoomActions | undefined;
  const element = el("div", "zoom-controls floating-toolbar");
  const button = el("button", "flat-button zoom-controls-button", "100%");
  button.type = "button";
  button.dataset.tooltip = "Zoom";
  button.setAttribute("aria-label", "Zoom");
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute("aria-expanded", "false");
  const fit = iconButton("zoom-controls-fit", "Fit view");
  fit.append(el("span", "zoom-controls-fit-icon"));

  const popover = el("div", "floating-toolbar zoom-controls-popover");
  popover.hidden = true;
  const reset = iconButton("zoom-controls-reset", "Reset zoom to 100%", "Reset to 100%");
  reset.innerHTML = RESET_ICON;
  const value = el("span", "zoom-controls-value", "100%");
  const row = el("div", "zoom-controls-popover-row");
  row.append(reset, value);
  const slider = el("input", "settings-slider zoom-controls-slider");
  slider.type = "range";
  slider.step = "1";
  slider.setAttribute("aria-label", "Zoom percentage");
  popover.append(row, slider);
  element.append(button, fit, popover);

  const ratio = Math.log(range.max / range.min);
  const toSlider = (scale: number) =>
    range.logarithmic ? Math.round((LOG_STEPS * Math.log(scale / range.min)) / ratio) : Math.round(scale * 100);
  const fromSlider = (position: number) =>
    range.logarithmic ? range.min * Math.exp((position / LOG_STEPS) * ratio) : position / 100;
  slider.min = String(toSlider(range.min));
  slider.max = String(toSlider(range.max));

  function show(scale: number): void {
    const percent = percentOf(scale);
    button.textContent = percent;
    value.textContent = percent;
    slider.value = String(toSlider(scale));
    slider.setAttribute("aria-valuetext", percent);
  }
  show(1);

  function close(): void {
    popover.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const opening = popover.hidden;
    popover.hidden = !opening;
    button.setAttribute("aria-expanded", String(opening));
  });
  // An outside click closes it, never a blur: the slider keeps focus while
  // it is dragged, and a click on Fit view, outside the popover and its
  // button, must close it like any other.
  const onOutside = (event: MouseEvent) => {
    if (popover.hidden) return;
    const target = event.target as Node;
    if (!popover.contains(target) && !button.contains(target)) close();
  };
  document.addEventListener("click", onOutside);

  slider.addEventListener("input", () => {
    const scale = fromSlider(Number(slider.value));
    value.textContent = percentOf(scale);
    actions?.zoom(scale);
  });
  reset.addEventListener("click", () => actions?.reset());
  fit.addEventListener("click", () => actions?.fit());

  return {
    element,
    connect(next) {
      actions = next;
    },
    show,
    isOpen: () => !popover.hidden,
    close,
    dismiss() {
      close();
      button.focus();
    },
    dispose() {
      document.removeEventListener("click", onOutside);
    },
  };
}
