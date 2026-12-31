import type { AreaShape } from "../../src/protocol/canvasArea.ts";
import { contentFill } from "./contentFill.ts";
import { el, iconButton } from "./dom.ts";
import { createInlineError } from "./inlineError.ts";
import type { InpaintMethod } from "./inpaint.ts";
import type { PaintedImage } from "./paint.ts";

export interface RepairTarget {
  area: AreaShape;
  width: number;
  height: number;
  current(): boolean;
  picture(): Promise<Blob>;
  /** Compare with the original without tinting it. Clear restores the selection. */
  preview(image: PaintedImage | "original" | undefined): void;
  apply(image: PaintedImage): void;
}

interface Attempt {
  target: RepairTarget;
  method: InpaintMethod;
  controller: AbortController;
  image?: PaintedImage;
}

const NEXT_METHOD: Record<InpaintMethod, InpaintMethod> = { full: "texture", texture: "classic", classic: "full" };

export function createCanvasRepair(changed: () => void, close: () => void, compute = contentFill) {
  const element = el("div", "canvas-repair");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Content-Aware Fill preview");
  const row = el("div", "canvas-fill-row");
  const status = el("span", "canvas-fill-status");
  status.setAttribute("role", "status");
  const preview = iconButton("canvas-fill-square icon-toggle canvas-repair-preview", "Preview fill");
  const retry = iconButton("canvas-fill-square canvas-repair-retry", "Try again");
  const cancel = el("button", "btn", "Cancel");
  const apply = el("button", "btn primary", "Apply");
  cancel.type = apply.type = "button";
  row.append(status, preview, retry, cancel, apply);
  element.append(row);

  let active: Attempt | undefined;
  let problem: HTMLElement | undefined;
  let seed = 0;

  function clear(): void {
    const was = active;
    active = undefined;
    was?.controller.abort();
    if (was?.image) was.target.preview(undefined);
    problem?.remove();
    problem = undefined;
  }

  function current(run: Attempt | undefined): run is Attempt {
    if (!run || run !== active) return false;
    if (run.target.current()) return true;
    clear();
    changed();
    return false;
  }

  async function start(target: RepairTarget, method: InpaintMethod = "full") {
    clear();
    const run: Attempt = { target, method, controller: new AbortController() };
    active = run;
    preview.hidden = retry.hidden = true;
    apply.disabled = true;
    status.textContent = "Reading layer…";
    changed();
    cancel.focus({ preventScroll: true });
    try {
      const picture = await target.picture();
      if (!current(run)) return;
      const { area, width, height } = target;
      status.textContent = "Filling…";
      const input = { picture, area, width, height, seed: ++seed, method };
      const image = await compute(input, run.controller.signal, (fraction) => {
        if (active === run) status.textContent = `Filling… ${Math.round(fraction * 100)}%`;
      });
      if (!current(run)) return;
      run.image = image;
      target.preview(image);
      preview.setAttribute("aria-pressed", "true");
      preview.hidden = false;
      apply.disabled = false;
      status.textContent = "New layer";
      if (document.activeElement === cancel) apply.focus({ preventScroll: true });
    } catch (error) {
      if (!current(run)) return;
      status.textContent = "Fill failed";
      problem = createInlineError({ message: error instanceof Error ? error.message : "Couldn't fill the selection." });
      row.before(problem);
    }
    retry.hidden = false;
    changed();
  }

  preview.addEventListener("click", () => {
    if (!current(active) || !active.image) return;
    const show = preview.getAttribute("aria-pressed") !== "true";
    preview.setAttribute("aria-pressed", String(show));
    active.target.preview(show ? active.image : "original");
    status.textContent = show ? "New layer" : "Original";
  });
  retry.addEventListener("click", () => {
    if (current(active)) void start(active.target, NEXT_METHOD[active.method]);
  });
  cancel.addEventListener("click", close);
  apply.addEventListener("click", () => {
    if (!current(active) || !active.image) return;
    const { target, image } = active;
    close();
    target.apply(image);
  });

  return {
    element,
    start,
    clear,
    isOpen: () => active !== undefined,
    follow() {
      if (active && !active.target.current()) clear();
    },
  };
}
