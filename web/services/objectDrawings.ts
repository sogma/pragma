// This window's drawing of 3D objects: the one stage every canvas shares and
// the models open on it. The 3D code loads with the first model, and a stage
// whose context the browser takes away is made anew at the next use.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { CanvasLayerModel } from "../../src/protocol/api.ts";
import { MAX_MODEL_BYTES } from "../../src/protocol/canvasObject.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { rawFileUrl } from "../core/apiClient.ts";
import { UnreadableModel } from "../lib/modelFile.ts";
import type { ObjectLook, ObjectModel, ObjectStage } from "../lib/objectStage.ts";
import type { DrawnPicture } from "./paintedImages.ts";

export const NO_3D = "3D isn't available in this browser.";

/** This browser, or its graphics card, draws no 3D. */
export class No3D extends Error {}
/** The model isn't open: its file has changed since the server told of it, or
 * the browser took the graphics card away. Asking anew can open it. */
export class ModelClosed extends Error {}

export interface ObjectDrawings {
  /** Opens the model's file, once for each version of it. Rejects with an
   * `UnreadableModel` whose message names the file, a `ModelClosed` or a
   * `No3D`. */
  open(model: CanvasLayerModel): Promise<void>;
  /** Draws the model in this frame, or says it isn't open. */
  draw(target: HTMLCanvasElement, model: CanvasLayerModel, look: ObjectLook, side: number): boolean;
  /** A picture of the open model, ready to show. */
  picture(model: CanvasLayerModel, look: ObjectLook, side: number): Promise<DrawnPicture>;
  /** Gives back what the graphics card held for drawing. */
  rest(): void;
  /** Whether 3D has turned out not to be available here. */
  unavailable(): boolean;
}

export interface ObjectDrawingsDeps {
  loadStage(): Promise<() => ObjectStage>;
  fetchModel(model: CanvasLayerModel): Promise<ArrayBuffer>;
  /** The picture as an element the page can show without a wait. */
  decode(url: string): Promise<HTMLImageElement>;
  maxBytes?: number;
}

// What the open models' files may take together. The one unused longest goes
// first, and is read again when it is next needed.
const MAX_BYTES = 256 * 1024 * 1024;

const digestOf = (bytes: ArrayBuffer): string => bytesToHex(sha256(new Uint8Array(bytes))).slice(0, 32);

export function createObjectDrawings(deps: ObjectDrawingsDeps): ObjectDrawings {
  const { maxBytes = MAX_BYTES } = deps;
  // Least recently used first, by digest.
  const models = new Map<string, { model: ObjectModel; bytes: number }>();
  const opening = new Map<string, Promise<void>>();
  let stage: Promise<ObjectStage> | undefined;
  let ready: ObjectStage | undefined;
  let refused = false;

  function stageNow(): Promise<ObjectStage> {
    if (ready?.lost()) {
      ready.dispose();
      models.clear();
      stage = ready = undefined;
    }
    stage ??= deps.loadStage().then((create) => {
      try {
        ready = create();
      } catch {
        refused = true;
        throw new No3D(NO_3D);
      }
      return ready;
    });
    const made = stage;
    // A file that failed to load is asked for again the next time.
    made.catch(() => {
      if (stage === made && !refused) stage = undefined;
    });
    return made;
  }

  function used(digest: string | undefined): ObjectModel | undefined {
    const held = digest === undefined || ready?.lost() ? undefined : models.get(digest);
    if (!held || digest === undefined) return undefined;
    models.delete(digest);
    models.set(digest, held);
    return held.model;
  }

  function trim(): void {
    let bytes = [...models.values()].reduce((sum, held) => sum + held.bytes, 0);
    for (const [digest, held] of [...models].slice(0, -1)) {
      if (bytes <= maxBytes) return;
      bytes -= held.bytes;
      held.model.dispose();
      models.delete(digest);
    }
  }

  async function read(model: CanvasLayerModel, digest: string): Promise<void> {
    const at = await stageNow();
    const bytes = await deps.fetchModel(model);
    if (digestOf(bytes) !== digest) throw new ModelClosed(`“${basenameOf(model.path)}” has changed.`);
    const opened = await at.load(bytes, basenameOf(model.path));
    models.set(digest, { model: opened, bytes: bytes.byteLength });
    trim();
  }

  return {
    async open(model) {
      const { digest } = model;
      const name = basenameOf(model.path);
      if (model.bytes > MAX_MODEL_BYTES) throw new UnreadableModel(`“${name}” is larger than 64 MB.`);
      if (digest === undefined) throw new UnreadableModel(`“${name}” couldn't be read.`);
      if (used(digest)) return;
      let under = opening.get(digest);
      if (!under) {
        under = read(model, digest).finally(() => opening.delete(digest));
        opening.set(digest, under);
      }
      await under;
    },
    draw(target, model, look, side) {
      const open = used(model.digest);
      if (!open || !ready) return false;
      ready.draw(target, open, look, side);
      return !ready.lost();
    },
    async picture(model, look, side) {
      const open = used(model.digest);
      if (!open || !ready) throw new ModelClosed(`“${basenameOf(model.path)}” isn't open.`);
      const at = ready;
      const blob = await at.picture(open, look, side).catch((error: unknown) => {
        throw at.lost() ? new ModelClosed(`“${basenameOf(model.path)}” isn't open.`) : error;
      });
      const url = URL.createObjectURL(blob);
      try {
        return { blob, url, side, image: await deps.decode(url) };
      } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
      }
    },
    rest: () => ready?.rest(),
    unavailable: () => refused,
  };
}

/** This window's own. */
export const objectDrawings = createObjectDrawings({
  loadStage: async () => {
    const { createObjectStage } = await import("../lib/objectStage.ts");
    return () => createObjectStage();
  },
  async fetchModel(model) {
    const response = await fetch(`${rawFileUrl(model.path)}&v=${encodeURIComponent(model.version)}`);
    if (!response.ok) throw new UnreadableModel(`“${basenameOf(model.path)}” couldn't be read.`);
    return response.arrayBuffer();
  },
  async decode(url) {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  },
});
