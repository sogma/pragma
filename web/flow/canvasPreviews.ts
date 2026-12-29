import { isAdjustmentNode, pictureSource } from "../../src/protocol/adjustmentNodes.ts";
import type { PickedImagePayload } from "../../src/protocol/api.ts";
import type { NodeExecutionContext } from "../../src/protocol/flowExecutors.ts";
import { stepsOf } from "../../src/protocol/mediaSteps.ts";
import { inlineMedia, type Media, type MediaGraph, mediaAfter } from "../../src/protocol/mediaValue.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import { requestFlowCanvasPicture } from "../core/apiClient.ts";

// Adjustments share their source part. Two canvases with identical small
// pictures can have different originals, so key by that part, not its digest.
interface Original {
  width: number;
  height: number;
  load(): Promise<PickedImagePayload>;
}
const originals = new WeakMap<object, Original>();

export function canvasOriginal(media: MediaGraph, source = media.id): Original | undefined {
  return originals.get(media.parts[source]);
}

/** Only adjustments may pass a smaller picture along. Anything consuming
 * pixels in this pass, including another canvas or an Applet, needs the
 * original even when it shares a branch with a card. */
export function canvasPreviews(flowPath: string, graph: FlowGraph): NonNullable<NodeExecutionContext["canvasPreview"]> {
  const full = new Set<string>();
  const adjustments = new Set(graph.nodes.filter(({ type }) => isAdjustmentNode(type)).map(({ id }) => id));
  for (const { source, sourcePort, target } of graph.edges) {
    if ((sourcePort === "image" || sourcePort === "media") && !adjustments.has(target)) {
      full.add(pictureSource(graph, source));
    }
  }

  return (nodeId, path, replacements) => {
    if (full.has(nodeId)) return;
    const read = async (preview: boolean) => {
      const result = await requestFlowCanvasPicture("flow", flowPath, path, replacements, undefined, preview);
      if (result.kind !== "image" || !("data" in result)) throw new Error(`"${path}" is no longer a canvas`);
      return result;
    };
    return read(true).then(({ mediaType, data, from, canvas, metadata }) => {
      const size = canvas && { width: canvas.width, height: canvas.height };
      const picture = inlineMedia(mediaType, data, { from, ...size });
      if (canvas?.preview) {
        originals.set(picture.parts[picture.id], {
          width: canvas.width,
          height: canvas.height,
          async load() {
            const result = await read(false);
            if (result.canvas?.version !== canvas.version) {
              throw new Error(`"${path}" changed since the card was drawn.`);
            }
            return result;
          },
        });
      }
      return { picture, metadata };
    });
  };
}

/** Rebuild the displayed adjustments on the full picture, including any
 * LUT files they take. The smaller picture's step ids name different pixels. */
export function fullCanvasPicture(media: Media): Promise<Media> | undefined {
  const { source, steps } = stepsOf(media);
  const original = canvasOriginal(media, source);
  if (!original) return;
  return original.load().then(({ mediaType, data }) => {
    let picture = inlineMedia(mediaType, data, { width: original.width, height: original.height, from: media.from });
    for (const { step, settings, of } of steps) {
      const files = of.slice(1).map((id) => ({
        id,
        parts: { [id]: media.parts[id] },
        files: media.files.filter((file) => file.id === id),
      }));
      picture = mediaAfter(step, settings, [picture, ...files]);
    }
    return picture;
  });
}
