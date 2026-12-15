// A canvas as it leaves Pragma, by download or a drag out (docs/protocol.md's
// "Writing a canvas"): its file with every image a layer links inlined, so it
// draws in any browser wherever it is saved.
import { readFile } from "node:fs/promises";
import { everyLayer, parseCanvasFile, withImageSources } from "../protocol/canvasFile.ts";
import { findLayerImages } from "./canvasPicture.ts";

/** The canvas at the rooted path `canvasPath`, stored at `absolute`, with
 * each layer's image as a `data:` URL, a library's too; undefined for a file
 * that isn't a canvas. A layer whose image isn't there keeps its `<img>`. */
export async function selfContainedCanvas(
  spaceRoot: string,
  canvasPath: string,
  absolute: string,
): Promise<string | undefined> {
  const parsed = parseCanvasFile(await readFile(absolute, "utf8"));
  if (!parsed) return undefined;
  const srcs = everyLayer(parsed.layers).flatMap((layer) => (layer.kind === "group" ? [] : [layer.src]));
  const inlined = new Map<string, string>();
  for (const [src, image] of Object.entries(findLayerImages(spaceRoot, canvasPath, srcs))) {
    const bytes = await readFile(image.filePath).catch(() => undefined);
    if (bytes) inlined.set(src, `data:${image.mediaType};base64,${bytes.toString("base64")}`);
  }
  return withImageSources(parsed, (layer) => inlined.get(layer.src));
}
