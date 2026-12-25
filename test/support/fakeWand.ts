// The Magic wand's reader as the pane asks it, without a worker or a picture:
// a press takes a square around it, as wide as the tolerance.
import type { AreaShape } from "../../src/protocol/canvasArea.ts";
import { joined, selectionOf } from "../../web/lib/areaParts.ts";
import type { CanvasWandDeps } from "../../web/lib/canvasWand.ts";
import { Emitter } from "../../web/lib/emitter.ts";
import type { WandReader } from "../../web/lib/wandReader.ts";
import { WAND_DEFAULTS } from "../../web/lib/wandSettings.ts";
import type { WandLook, WandPress } from "../../web/lib/wandTaker.ts";

export interface FakeWand extends CanvasWandDeps {
  /** Every picture read, by its key. */
  reads: string[];
  /** Every layer asked for: its canvas, that canvas's revision and its place. */
  layers: [path: string, revision: string, at: readonly number[]][];
  presses: WandPress[];
  /** The looks taken in full. */
  taken: WandLook[];
  /** Holds each answer back until it is called. */
  hold(): () => void;
}

export function fakeWand(): FakeWand {
  const settings = new Emitter<WandLook>(WAND_DEFAULTS);
  const reads: string[] = [];
  const layers: FakeWand["layers"] = [];
  const presses: WandPress[] = [];
  const taken: WandLook[] = [];
  let held: Promise<void> | undefined;
  const area = ({ tolerance }: WandLook) => {
    const { at, parts, takes } = presses[presses.length - 1];
    const half = tolerance / 2;
    const shape: AreaShape = { kind: "rectangle", x: at.x - half, y: at.y - half, width: tolerance, height: tolerance };
    return joined(selectionOf(parts), { shape, press: at, ...(takes && { takes: true }) });
  };
  const reader: WandReader = {
    async read(key, _size, picture) {
      if (reads.at(-1) !== key) {
        reads.push(key);
        await picture();
      }
      await held;
      return true;
    },
    async press(press) {
      presses.push(press);
    },
    async show(look) {
      await held;
      return area(look)?.shape;
    },
    async take(look) {
      await held;
      taken.push(look);
      return area(look);
    },
    rest() {},
    dispose() {},
  };
  return {
    settings,
    reader: () => reader,
    async picture(...asked) {
      layers.push(asked);
      return new Blob();
    },
    reads,
    layers,
    presses,
    taken,
    hold() {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = undefined;
        release();
      };
    },
  };
}
