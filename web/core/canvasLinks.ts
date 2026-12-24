// The files a canvas draws from outside itself, for its Links tab: every
// image, font and LUT file its layers name. An image the canvas owns is part
// of the canvas, so it is no link.
import type { CanvasLayerFont, CanvasLayerImage, CanvasLayerLut } from "../../src/protocol/api.ts";
import type { AdjustmentLook } from "../../src/protocol/canvasFile.ts";
import { isLutFile } from "../../src/protocol/types.ts";
import type { LayerNode, LayerPath } from "./canvasLayerTree.ts";
import type { ListedLinks } from "./spaceTree.ts";

/** Where each path a layer holds lands, by the path as written. One that
 * names no file has no entry. */
export interface CanvasFiles {
  images: Record<string, CanvasLayerImage>;
  fonts: Record<string, CanvasLayerFont>;
  luts: Record<string, CanvasLayerLut>;
}

/** A layer using a file, and which of its own adjustments does, by its place
 * in the layer's list, when one of them names it. */
export interface FileUse {
  at: LayerPath;
  adjust?: number;
}

interface NamedFile extends FileUse {
  written: string;
  path: string | undefined;
}

function filesOf({ layer, path: at }: LayerNode, { images, fonts, luts }: CanvasFiles): NamedFile[] {
  const lutOf = (look: AdjustmentLook, adjust?: number): NamedFile[] =>
    look.filter === "lut" && isLutFile(look.lut) ? [{ at, adjust, written: look.lut, path: luts[look.lut]?.path }] : [];
  if (layer.kind === "adjustment") return lutOf(layer);
  if (layer.kind === "gradient") return [];
  const own = (layer.adjustments ?? []).flatMap(lutOf);
  if (layer.kind === "text") {
    return layer.font ? [{ at, written: layer.font, path: fonts[layer.font]?.path }, ...own] : own;
  }
  if (layer.kind === "shape" || layer.kind === "group") return own;
  const image = images[layer.src];
  return image?.owned ? own : [{ at, written: layer.src, path: image?.path }, ...own];
}

/** Each file once, however its paths are written, counted where more than
 * one layer uses it. */
export function canvasLinks(nodes: readonly LayerNode[], files: CanvasFiles): ListedLinks {
  const layers = new Map<string, Set<LayerPath>>();
  const missing = new Set<string>();
  for (const { at, written, path } of nodes.flatMap((node) => filesOf(node, files))) {
    if (path === undefined) missing.add(written);
    else layers.set(path, (layers.get(path) ?? new Set()).add(at));
  }
  return {
    found: [...layers].map(([path, { size }]) => (size > 1 ? { path, count: size } : { path })),
    missing: [...missing],
  };
}

/** The topmost layer using the file at `file`. */
export function layerUsing(nodes: readonly LayerNode[], files: CanvasFiles, file: string): FileUse | undefined {
  return nodes.flatMap((node) => filesOf(node, files)).find(({ path }) => path === file);
}
