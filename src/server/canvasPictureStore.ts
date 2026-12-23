// Canvas pictures as host state, beside the thumbnails and under the same
// rules (thumbnailStore.ts): a rebuildable cache outside every root, keyed by
// the canvas and the version of its picture, never written into the root.
import path from "node:path";
import { globalCacheDir } from "../config/loadConfig.ts";
import type { CanvasCopy } from "../protocol/canvasCopies.ts";
import {
  createDiskStore,
  type DecodedFacts,
  type DerivedStore,
  type HeldStore,
  parseDecoded,
} from "./thumbnailStore.ts";

/** A flattened picture, with its width and height as kept. */
export type CanvasPictureStore = DerivedStore<DecodedFacts>;

export function createDiskCanvasPictureStore(dir = path.join(globalCacheDir(), "canvas-pictures")): CanvasPictureStore {
  return createDiskStore(dir, parseDecoded);
}

/** The copies made of flattened pictures (canvasCopies.ts), each kind in a
 * store of its own: a store keeps one version of a file. Their facts are the
 * canvas's own size, not the copy's. */
export type CanvasCopyStores = Record<CanvasCopy, HeldStore<DecodedFacts>>;

export function createDiskCanvasCopyStores(cache = globalCacheDir()): CanvasCopyStores {
  const store = (copy: CanvasCopy) => createDiskStore(path.join(cache, "canvas-copies", copy), parseDecoded);
  return { tile: store("tile"), preview: store("preview") };
}
