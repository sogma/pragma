// A canvas as it leaves Pragma, by download or a drag out (docs/protocol.md's
// "Writing a canvas"): its file with every image and mask a layer links and
// every font file its text is set in inlined, so it draws in any browser wherever
// it is saved.
import { everyLayer, layerPictures, parseCanvasFile, withInlinedFiles } from "../protocol/canvasFile.ts";
import { findLayerFonts, findLayerImages } from "./canvasPicture.ts";
import { contentFiles } from "./contentFiles.ts";

/** The canvas at the rooted path `canvasPath`, stored at `absolute`, with
 * each layer's image and font file as a `data:` URL, a library's too;
 * undefined for a file that isn't a canvas. A layer whose image isn't there
 * keeps its `<img>`, and a font that isn't there its derived URL. */
export async function selfContainedCanvas(
  spaceRoot: string,
  canvasPath: string,
  absolute: string,
): Promise<string | undefined> {
  const parsed = parseCanvasFile(await contentFiles.readText(absolute));
  if (!parsed) return undefined;
  const layers = everyLayer(parsed.layers).filter((layer) => layer.kind !== "unsupported");
  const srcs = layers.flatMap(layerPictures);
  const fonts = layers.flatMap((layer) => (layer.kind === "text" && layer.font ? [layer.font] : []));
  const inlined = new Map<string, string>();
  const files = [
    ...Object.entries(findLayerImages(spaceRoot, canvasPath, srcs)),
    ...Object.entries(findLayerFonts(spaceRoot, canvasPath, fonts)).map(
      ([font, file]) => [`font:${font}`, file] as const,
    ),
  ];
  for (const [key, file] of files) {
    const bytes = await contentFiles.readBytes(file.filePath).catch(() => undefined);
    if (bytes) inlined.set(key, `data:${file.mediaType};base64,${bytes.toString("base64")}`);
  }
  return withInlinedFiles(
    parsed,
    canvasPath,
    (src) => inlined.get(src),
    (font) => inlined.get(`font:${font}`),
    (mask) => inlined.get(mask),
  );
}
