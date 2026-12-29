// A Load Canvas replacement in 3D uses only the outlines and images the
// server resolved for this Flow. No canvas pane or editor file read is needed.
import { type FlowCanvasSolid, type FlowSolidPicture, MAX_FLOW_SOLID_DATA } from "../../src/protocol/api.ts";
import { bytesToBase64 } from "../../src/protocol/base64.ts";
import { noSolidRenderer } from "../../src/protocol/loadCanvasNode.ts";
import { UnreadableModel } from "../lib/modelFile.ts";
import { layerSolids, solidLetters } from "../services/layerSolids.ts";
import { ModelClosed, No3D, objectDrawings, type SolidSource } from "../services/objectDrawings.ts";

function sourceOf(solid: FlowCanvasSolid): SolidSource {
  const { name, look, flat } = solid;
  const key = `flow/${solid.key}`;
  if ("outlines" in solid) {
    return { key, like: key, name, flat, read: async () => solidLetters(solid.outlines, flat, solid.size) };
  }
  const { mediaType, data } = solid.image;
  const image = { version: key, from: `data:${mediaType};base64,${data}`, vector: solid.vector };
  return layerSolids.image(name, image, flat, Math.min(look.bevel, look.depth / 2));
}

async function pictureOf(solid: FlowCanvasSolid, remaining: number, signal?: AbortSignal): Promise<FlowSolidPicture> {
  const source = sourceOf(solid);
  try {
    await objectDrawings.openSolid(source, solid.look.light);
    signal?.throwIfAborted();
    const { picture, box } = await objectDrawings.pictureSolid(source, solid.look);
    try {
      signal?.throwIfAborted();
      if (4 * Math.ceil(picture.blob.size / 3) > remaining)
        throw new UnreadableModel(`Too much picture data for “${solid.name}”.`);
      const data = bytesToBase64(new Uint8Array(await picture.blob.arrayBuffer()));
      return { id: solid.id, box, data };
    } finally {
      URL.revokeObjectURL(picture.url);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof UnreadableModel) throw error;
    if (error instanceof No3D || error instanceof ModelClosed) throw new Error(noSolidRenderer(solid.name));
    throw new Error(`Couldn't draw “${solid.name}” in 3D.`, { cause: error });
  }
}

/** Only one layer's decoded PNG needs to be held at a time. */
export async function drawFlowSolids(
  solids: readonly FlowCanvasSolid[],
  signal?: AbortSignal,
): Promise<FlowSolidPicture[]> {
  const pictures: FlowSolidPicture[] = [];
  let remaining = MAX_FLOW_SOLID_DATA;
  try {
    for (const solid of solids) {
      signal?.throwIfAborted();
      const picture = await pictureOf(solid, remaining, signal);
      remaining -= picture.data.length;
      pictures.push(picture);
    }
    return pictures;
  } finally {
    objectDrawings.rest();
  }
}
