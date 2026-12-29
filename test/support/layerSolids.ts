import { vi } from "vitest";
import { shapeAppearance } from "../../src/protocol/canvasExtrusion.ts";
import type { LayerSolids } from "../../web/services/layerSolids.ts";
import type { SolidSource } from "../../web/services/objectDrawings.ts";

const read = () => Promise.reject(new Error("No outline is read here."));

/** Stands in for what layers are made solid from, told apart as the
 * window's own are, with nothing in them to read. */
export function fakeLayerSolids() {
  return {
    text: vi.fn<LayerSolids["text"]>((_canvas, { name, text, size, width, align }, font): SolidSource => {
      const like = [font?.version, text, align].join("/");
      return { key: `${size}/${width}/${like}`, like, name, flat: { letters: size }, read };
    }),
    image: vi.fn<LayerSolids["image"]>((name, { version }, flat): SolidSource => {
      return { key: `${flat.width}x${flat.height}/${version}`, like: version, name, flat, read };
    }),
    shape: vi.fn<LayerSolids["shape"]>((layer): SolidSource => {
      const { name, width, height } = layer;
      const like = `shape/${shapeAppearance(layer)}`;
      return { key: `${like}/${width}x${height}`, like, name, flat: { width, height }, read };
    }),
  } satisfies LayerSolids;
}
