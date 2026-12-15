// The dotted ground under a Flow and an infinite canvas follows the view: the
// dots ride the pan, spread as it zooms in, and thin out or fill in by halves
// so their on-screen spacing stays readable. dot-grid.css draws them from the
// variables set here.
import type { Viewport } from "@xyflow/system";

// The spacing at 100%, in screen pixels.
const STEP = 24;
// Below this spacing every other dot has faded away.
const DENSEST = 12;
// Past this spacing new dots start between the others.
const SPARSEST = 96;

export interface DotGridLayout {
  /** Screen pixels between neighboring dots, faded ones counted. */
  step: number;
  /** Where one kept dot sits, within two steps of the box's corner. */
  x: number;
  y: number;
  /** How far the dots between the kept ones show, 0 to 1. */
  fade: number;
}

export function dotGridLayout(viewport: Viewport): DotGridLayout {
  let step = STEP * viewport.zoom;
  // Halving and doubling keep one dot of every level on a dot of the next,
  // so a level change draws the same dots it replaces.
  let added = false;
  while (step >= SPARSEST) {
    step /= 2;
    added = true;
  }
  while (step < DENSEST) step *= 2;
  // The dots between the kept ones fade over the first third of their
  // range: in from nothing when they arrive, out to nothing as they leave.
  const lowest = added ? SPARSEST / 2 : DENSEST;
  const fade = Math.min(1, (step - lowest) / (lowest / 3));
  const period = step * 2;
  const wrap = (offset: number) => ((offset % period) + period) % period;
  return { step, x: wrap(viewport.x), y: wrap(viewport.y), fade };
}

export function moveDotGrid(element: HTMLElement, viewport: Viewport): void {
  const { step, x, y, fade } = dotGridLayout(viewport);
  element.style.setProperty("--dot-step", `${step}px`);
  element.style.setProperty("--dot-x", `${x}px`);
  element.style.setProperty("--dot-y", `${y}px`);
  element.style.setProperty("--dot-fade", String(fade));
}
