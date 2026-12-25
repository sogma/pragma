// The Magic wand's worker as the page asks it (wand.worker.ts): one picture
// at a time, and nothing held once the wand is put down for a while.
import type { AreaShape } from "../../src/protocol/canvasArea.ts";
import type { SelectedArea } from "./areaParts.ts";
import type { FromWand, ToWand, WandAnswer, WandCall } from "./wand.worker.ts";
import type { WandLook, WandPress } from "./wandTaker.ts";

export interface WandReader {
  /** Reads `picture`, which covers a canvas this large, unless it holds the
   * one `key` names. False when another was asked for meanwhile, which it holds then. */
  read(key: string, size: { width: number; height: number }, picture: () => Promise<Blob>): Promise<boolean>;
  press(press: WandPress): Promise<void>;
  /** What the press would select, fast enough to follow a drag. */
  show(look: WandLook): Promise<AreaShape | undefined>;
  take(look: WandLook): Promise<SelectedArea | undefined>;
  /** Lets go of the picture in a while, unless it is asked for again. */
  rest(): void;
  dispose(): void;
}

const REST_MS = 60_000;

export function createWandReader(): WandReader {
  let worker: Worker | undefined;
  let held: { key: string; read: Promise<boolean> } | undefined;
  let asked = 0;
  let resting = 0;
  const waiting = new Map<number, { answered(answer: WandAnswer): void; failed(error: Error): void }>();

  function stop(): void {
    window.clearTimeout(resting);
    worker?.terminate();
    worker = undefined;
    held = undefined;
    for (const { failed } of waiting.values()) failed(new Error("The wand was put down."));
    waiting.clear();
  }

  function start(): Worker {
    const started = new Worker(new URL("./wand.worker.ts", import.meta.url), { type: "module" });
    started.onmessage = ({ data: { id, answer } }: MessageEvent<FromWand>) => {
      const call = waiting.get(id);
      waiting.delete(id);
      if (answer) call?.answered(answer);
      else call?.failed(new Error("The wand couldn't read the layer."));
    };
    started.onerror = stop;
    return started;
  }

  function ask(call: WandCall): Promise<WandAnswer> {
    window.clearTimeout(resting);
    worker ??= start();
    const id = ++asked;
    const message: ToWand = { id, call };
    worker.postMessage(message);
    return new Promise((answered, failed) => waiting.set(id, { answered, failed }));
  }

  return {
    read(key, { width, height }, picture) {
      window.clearTimeout(resting);
      if (held?.key === key) return held.read;
      const now = { key, read: Promise.resolve(false) };
      held = now;
      now.read = (async () => {
        try {
          const blob = await picture();
          if (held === now) await ask({ kind: "read", picture: blob, width, height });
          return held === now;
        } catch (error) {
          if (held === now) held = undefined;
          throw error;
        }
      })();
      return now.read;
    },
    async press(press) {
      await ask({ kind: "press", ...press });
    },
    show: async (look) => (await ask({ kind: "show", ...look })).shape,
    take: async (look) => (await ask({ kind: "take", ...look })).area,
    rest() {
      window.clearTimeout(resting);
      resting = window.setTimeout(stop, REST_MS);
    },
    dispose: stop,
  };
}
