// The generative fills this window has going and the ones that ended, each by
// the canvas it is for. They are the window's, not a pane's: a fill goes on
// while its canvas is out of view, and its picture waits here until the canvas
// is on screen again to take it as a layer.
import type { CanvasFillResponse } from "../../src/protocol/api.ts";
import type { AreaPoint, AreaShape } from "../../src/protocol/canvasArea.ts";
import { type SetupNeed, setupNeedOf } from "../../src/protocol/setupNeed.ts";
import { Emitter } from "../lib/emitter.ts";

/** A layer by its id, and by its place for one with no id or gone since. */
export interface LayerSpot {
  id?: string;
  at: readonly number[];
}

export interface FillAsk {
  prompt: string;
  /** A "<providerId>/<model>" ref, or "" for the default image model. */
  model: string;
  /** Images of the space, by path. */
  references: readonly string[];
  area: AreaShape;
  /** How far the canvas had moved its layers in all as the area was taken: an
   * infinite one moves them as it grows, and the area with them. */
  origin: AreaPoint;
  /** The layer the new one goes above. */
  above: LayerSpot;
  /** The layer an earlier try added, by id, which this one hides. */
  replaces?: string;
}

export type FillState =
  | { stage: "running" }
  /** Made, and waiting for its canvas to take it. */
  | { stage: "made"; made: CanvasFillResponse }
  | { stage: "added"; layer: string; name: string; file?: string }
  | { stage: "failed"; message: string; need?: SetupNeed }
  | { stage: "cancelled" };

export interface CanvasFill {
  readonly id: number;
  readonly path: string;
  readonly ask: FillAsk;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly state: FillState;
}

/** Whether a fill has still to add its layer. */
export const isGoing = ({ state }: CanvasFill) => state.stage === "running" || state.stage === "made";

export interface CanvasFills {
  /** A canvas's fills, newest first. */
  of(path: string): readonly CanvasFill[];
  get(id: number): CanvasFill | undefined;
  /** Starts one: `make` sends it, and stops when its signal does. */
  start(path: string, ask: FillAsk, make: (signal: AbortSignal) => Promise<CanvasFillResponse>): number;
  /** Ends one that is going, its picture dropped if it came. */
  cancel(id: number): void;
  /** How a made one ended: the layer it added, or why it couldn't be. */
  settle(id: number, state: Extract<FillState, { stage: "added" | "failed" }>): void;
  /** A canvas, or the folder around it, was moved or renamed. */
  move(from: string, to: string): void;
  /** Fires now, then at every change. */
  subscribe(listener: () => void): () => void;
}

function failure(error: unknown): FillState {
  const message = error instanceof Error && error.message ? error.message : "Failed to fill the selection.";
  return { stage: "failed", message, need: setupNeedOf(error) };
}

export function createCanvasFills(): CanvasFills {
  const fills = new Emitter<readonly CanvasFill[]>([]);
  const stops = new Map<number, AbortController>();
  let last = 0;

  const get = (id: number) => fills.get().find((fill) => fill.id === id);

  function change(id: number, state: FillState): void {
    const ended = state.stage !== "made" && { endedAt: Date.now() };
    fills.set(fills.get().map((fill) => (fill.id === id ? { ...fill, state, ...ended } : fill)));
  }

  return {
    of: (path) => fills.get().filter((fill) => fill.path === path),
    get,
    start(path, ask, make) {
      const id = ++last;
      const stop = new AbortController();
      stops.set(id, stop);
      fills.set([{ id, path, ask, startedAt: Date.now(), state: { stage: "running" } }, ...fills.get()]);
      // A cancelled one has ended already, whatever its request then says.
      const answered = (state: FillState) => {
        stops.delete(id);
        if (get(id)?.state.stage === "running") change(id, state);
      };
      make(stop.signal).then(
        (made) => answered({ stage: "made", made }),
        (error: unknown) => answered(failure(error)),
      );
      return id;
    },
    cancel(id) {
      const fill = get(id);
      if (!fill || !isGoing(fill)) return;
      change(id, { stage: "cancelled" });
      stops.get(id)?.abort();
    },
    settle(id, state) {
      if (get(id)?.state.stage === "made") change(id, state);
    },
    move(from, to) {
      const moved = (path: string) => path === from || path.startsWith(`${from}/`);
      if (!fills.get().some(({ path }) => moved(path))) return;
      fills.set(
        fills.get().map((fill) => (moved(fill.path) ? { ...fill, path: to + fill.path.slice(from.length) } : fill)),
      );
    },
    subscribe: (listener) => fills.subscribe(() => listener()),
  };
}

let shared: CanvasFills | undefined;

/** This window's fills. */
export function canvasFills(): CanvasFills {
  shared ??= createCanvasFills();
  return shared;
}
