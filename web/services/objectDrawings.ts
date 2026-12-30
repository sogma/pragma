// This window's 3D drawing: the one stage every canvas shares, and the models
// and the solids open on it. The 3D code loads with the first of them, and a
// stage whose context the browser takes away is made anew at the next use.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { CanvasLayerModel } from "../../src/protocol/api.ts";
import type { SnapshotBox } from "../../src/protocol/canvasExtrusion.ts";
import { MAX_MODEL_BYTES } from "../../src/protocol/canvasObject.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { rawFileUrl } from "../core/apiClient.ts";
import { UnreadableModel } from "../lib/modelFile.ts";
import type { ObjectLook, ObjectModel, ObjectRegion, ObjectStage, SolidLook, SolidModel } from "../lib/objectStage.ts";
import type { SolidShape } from "../lib/solidBody.ts";
import { TooDetailed } from "../lib/solidLimits.ts";
import type { DrawnPicture } from "./paintedImages.ts";

export const NO_3D = "3D isn't available in this browser.";

/** This browser, or its graphics card, draws no 3D. */
export class No3D extends Error {}
/** The model isn't open: its file has changed since the server told of it, or
 * the browser took the graphics card away. Asking anew can open it. */
export class ModelClosed extends Error {}

type Size = SolidLook["flat"];

/** A layer's shape as it was read, and the size its flat layer had. */
export interface ReadSolid {
  shape: SolidShape;
  flat: Size;
}

/** What a layer is made solid from. */
export interface SolidSource {
  /** Changes with its shape and with what covers it. */
  key: string;
  /** Alike for sources that differ in size alone, one of which stands in for
   * another till that one is read. */
  like: string;
  /** The layer's name, for what can't be drawn. */
  name: string;
  /** The size its flat layer has. A text's is only known once it is read, and
   * goes with the size of its letters. */
  flat: Size | { letters: number };
  read(): Promise<ReadSolid>;
}

/** A solid with no picture so far has only this look. */
export type FormedLook = Omit<SolidLook, "flat">;

export interface ObjectDrawings {
  /** Opens the model's file, once for each version of it. Rejects with an
   * `UnreadableModel` whose message names the file, a `ModelClosed` or a
   * `No3D`. */
  open(model: CanvasLayerModel, look: ObjectLook): Promise<void>;
  /** Draws the model in this frame, or says it isn't open. */
  draw(target: HTMLCanvasElement, model: CanvasLayerModel, look: ObjectLook, side: number): boolean;
  /** A picture of the open model, ready to show. */
  picture(model: CanvasLayerModel, look: ObjectLook, side: number): Promise<DrawnPicture>;
  /** Reads the source and makes it solid. Rejects with an `UnreadableModel`
   * whose message names the layer, or a `No3D`. */
  openSolid(source: SolidSource, look: FormedLook): Promise<void>;
  /** Draws the solid in this frame, with this many pixels to one of the
   * canvas's, and answers the box it takes. `exact` is false for one that only
   * stands in for it. Undefined while neither is open. */
  drawSolid(
    target: HTMLCanvasElement,
    source: SolidSource,
    look: FormedLook,
    scale: number,
  ): { box: SnapshotBox; exact: boolean } | undefined;
  /** A picture of the open solid, ready to show, and the box it takes. */
  pictureSolid(source: SolidSource, look: FormedLook): Promise<{ picture: DrawnPicture; box: SnapshotBox }>;
  /** A region at screen resolution, only from an exact model or solid. */
  detail(
    subject: { model: CanvasLayerModel; look: ObjectLook } | { source: SolidSource; look: FormedLook },
    region: ObjectRegion,
  ): HTMLCanvasElement | undefined;
  onLoss(listener: () => void): () => void;
  /** Gives back what the graphics card held for drawing. */
  rest(): void;
  /** Whether 3D has turned out not to be available here. */
  unavailable(): boolean;
}

export interface ObjectDrawingsDeps {
  loadStage(): Promise<(onLoss: () => void) => ObjectStage>;
  fetchModel(model: CanvasLayerModel): Promise<ArrayBuffer>;
  /** The picture as an element the page can show without a wait. */
  decode(url: string): Promise<HTMLImageElement>;
  maxBytes?: number;
  maxSolids?: number;
}

// What the open models' files may take together. The one unused longest goes
// first, and is read again when it is next needed.
const MAX_BYTES = 256 * 1024 * 1024;
// How many solids stay open. Each is made in a moment, but for the one a drag
// is on.
const MAX_SOLIDS = 12;

const digestOf = (bytes: ArrayBuffer): string => bytesToHex(sha256(new Uint8Array(bytes))).slice(0, 32);

export function createObjectDrawings(deps: ObjectDrawingsDeps): ObjectDrawings {
  const { maxBytes = MAX_BYTES, maxSolids = MAX_SOLIDS } = deps;
  // Least recently used first, by digest.
  const models = new Map<string, { model: ObjectModel; bytes: number }>();
  // The same, by key.
  const solids = new Map<
    string,
    { solid: SolidModel; source: Pick<SolidSource, "key" | "like" | "flat">; flat: Size }
  >();
  const lossListeners = new Set<() => void>();
  const opening = new Map<string, Promise<void>>();
  let stage: Promise<ObjectStage> | undefined;
  let ready: ObjectStage | undefined;
  let refused = false;

  function stageNow(): Promise<ObjectStage> {
    if (ready?.lost()) {
      ready.dispose();
      models.clear();
      solids.clear();
      stage = ready = undefined;
    }
    stage ??= deps.loadStage().then((create) => {
      try {
        ready = create(() => {
          for (const listener of lossListeners) listener();
        });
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

  // The solid itself, or else the last one like it that was used.
  function usedSolid({ key, like }: SolidSource) {
    if (ready?.lost()) return undefined;
    const at = solids.has(key) ? key : [...solids.keys()].findLast((held) => solids.get(held)?.source.like === like);
    const held = at === undefined ? undefined : solids.get(at);
    if (at === undefined || !held) return undefined;
    solids.delete(at);
    solids.set(at, held);
    return held;
  }

  // The size the flat layer has now, from the one it had when it was read.
  function flatNow({ flat }: SolidSource, held: { source: Pick<SolidSource, "flat">; flat: Size }): Size {
    if ("width" in flat) return flat;
    const by = "letters" in held.source.flat ? flat.letters / held.source.flat.letters : 1;
    return { width: held.flat.width * by, height: held.flat.height * by };
  }

  // Geometry is shared even when each layer needs a different light.
  function openOnce(key: string, read: () => Promise<void>): Promise<void> {
    const under = opening.get(key) ?? read().finally(() => opening.delete(key));
    opening.set(key, under);
    return under;
  }

  async function readSolid(at: ObjectStage, source: SolidSource): Promise<void> {
    const refused = (why: string) => new UnreadableModel(`“${source.name}” ${why}`);
    const { shape, flat } = await source.read().catch(() => {
      throw refused("couldn't be read.");
    });
    let solid: SolidModel;
    try {
      solid = at.solid(shape);
    } catch (error) {
      throw error instanceof TooDetailed ? refused("has too much detail to draw in 3D.") : error;
    }
    // A source's reader can hold the entire input image of a run.
    const { key, like } = source;
    solids.set(key, { solid, source: { key, like, flat: source.flat }, flat });
    for (const [key, held] of solids) {
      if (solids.size <= maxSolids) return;
      held.solid.dispose();
      solids.delete(key);
    }
  }

  async function shown(blob: Blob, size: Size): Promise<DrawnPicture> {
    const url = URL.createObjectURL(blob);
    try {
      return { blob, url, ...size, image: await deps.decode(url) };
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  }

  async function read(at: ObjectStage, model: CanvasLayerModel, digest: string): Promise<void> {
    const bytes = await deps.fetchModel(model);
    if (digestOf(bytes) !== digest) throw new ModelClosed(`“${basenameOf(model.path)}” has changed.`);
    const opened = await at.load(bytes, basenameOf(model.path));
    models.set(digest, { model: opened, bytes: bytes.byteLength });
    trim();
  }

  return {
    async open(model, { light, unlit }) {
      const { digest } = model;
      const name = basenameOf(model.path);
      if (model.bytes > MAX_MODEL_BYTES) throw new UnreadableModel(`“${name}” is larger than 64 MB.`);
      if (digest === undefined) throw new UnreadableModel(`“${name}” couldn't be read.`);
      const at = await stageNow();
      const geometry = used(digest) ? undefined : openOnce(digest, () => read(at, model, digest));
      await Promise.all([geometry, unlit ? undefined : at.prepareLight(light)]);
    },
    draw(target, model, look, side) {
      const open = used(model.digest);
      if (!open || !ready || (!look.unlit && !ready.lightReady(look.light))) return false;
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
      return shown(blob, { width: side, height: side });
    },
    async openSolid(source, { light, unlit }) {
      const at = await stageNow();
      const geometry = solids.has(source.key)
        ? undefined
        : openOnce(`solid ${source.key}`, () => readSolid(at, source));
      await Promise.all([geometry, unlit ? undefined : at.prepareLight(light)]);
    },
    drawSolid(target, source, look, scale) {
      const held = usedSolid(source);
      if (!held || !ready || (!look.unlit && !ready.lightReady(look.light))) return undefined;
      const box = ready.drawSolid(target, held.solid, { ...look, flat: flatNow(source, held) }, scale);
      return ready.lost() ? undefined : { box, exact: held.source.key === source.key };
    },
    async pictureSolid(source, look) {
      const held = usedSolid(source);
      const closed = () => new ModelClosed(`“${source.name}” isn't open.`);
      if (held?.source.key !== source.key || !ready) throw closed();
      const at = ready;
      const { blob, box } = await at
        .pictureSolid(held.solid, { ...look, flat: flatNow(source, held) })
        .catch((error: unknown) => {
          throw at.lost() ? closed() : error;
        });
      return { picture: await shown(blob, { width: box.width, height: box.height }), box };
    },
    detail(subject, region) {
      if (!ready || ready.lost()) return;
      let drawn: HTMLCanvasElement;
      if ("model" in subject) {
        const model = used(subject.model.digest);
        if (!model) return;
        drawn = ready.detail({ model, look: subject.look }, region);
      } else {
        const held = usedSolid(subject.source);
        if (held?.source.key !== subject.source.key) return;
        const look = { ...subject.look, flat: flatNow(subject.source, held) };
        drawn = ready.detail({ solid: held.solid, look }, region);
      }
      return ready.lost() ? undefined : drawn;
    },
    onLoss(listener) {
      lossListeners.add(listener);
      return () => lossListeners.delete(listener);
    },
    rest: () => ready?.rest(),
    unavailable: () => refused,
  };
}

/** This window's own. */
export const objectDrawings = createObjectDrawings({
  loadStage: async () => {
    const { createObjectStage } = await import("../lib/objectStage.ts");
    return (onLoss) => createObjectStage({ onLoss });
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
