// Canvas pictures as host state, beside the thumbnails and under the same
// rules (thumbnailStore.ts): a rebuildable cache outside every root, keyed by
// the canvas and the version of its picture, never written into the root.
import path from "node:path";
import { globalCacheDir } from "../config/loadConfig.ts";
import { createDiskStore, type DecodedFacts, type DerivedStore, parseDecoded } from "./thumbnailStore.ts";

/** A flattened picture, with its width and height as kept. */
export type CanvasPictureStore = DerivedStore<DecodedFacts>;

export function createDiskCanvasPictureStore(dir = path.join(globalCacheDir(), "canvas-pictures")): CanvasPictureStore {
  return createDiskStore(dir, parseDecoded);
}
