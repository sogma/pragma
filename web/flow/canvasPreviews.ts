import { isAdjustmentNode, pictureSource } from "../../src/protocol/adjustmentNodes.ts";
import type { AccessKind, CanvasReplacement, FlowReadResult, PickedImagePayload } from "../../src/protocol/api.ts";
import type { NodeExecutionContext } from "../../src/protocol/flowExecutors.ts";
import { stepsOf } from "../../src/protocol/mediaSteps.ts";
import { inlineMedia, type Media, type MediaGraph, mediaAfter } from "../../src/protocol/mediaValue.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import { requestFlowCanvasPicture } from "../core/apiClient.ts";

/** A card and a run draw the same replacements. Only a replacement needing
 * new geometry brings the 3D renderer into a Flow. */
export async function flowCanvasPicture(
  kind: AccessKind,
  path: string,
  targetPath: string,
  replacements: readonly CanvasReplacement<MediaGraph>[],
  { run, preview, signal }: { run?: string; preview?: boolean; signal?: AbortSignal } = {},
): Promise<FlowReadResult> {
  const body = { kind, path, targetPath, replacements: [...replacements], run, preview };
  const asked = await requestFlowCanvasPicture(body, signal);
  if (asked.kind !== "solids") return asked;
  signal?.throwIfAborted();
  const { drawFlowSolids } = await import("./canvasSolids.ts");
  const pictures = await drawFlowSolids(asked.solids, signal);
  signal?.throwIfAborted();
  const drawn = { request: asked.request, pictures };
  const result = await requestFlowCanvasPicture({ ...body, drawn }, signal);
  if (result.kind === "solids") throw new Error(`"${targetPath}" changed while drawing its 3D layers.`);
  return result;
}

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
export function canvasPreviews(
  flowPath: string,
  graph: FlowGraph,
  signal?: AbortSignal,
): NonNullable<NodeExecutionContext["canvasPreview"]> {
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
      // Opening a card can happen long after the refresh that drew it ended.
      const result = await flowCanvasPicture("flow", flowPath, path, replacements, preview ? { preview, signal } : {});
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
