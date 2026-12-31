import type { AreaShape } from "../../src/protocol/canvasArea.ts";
import type { InpaintMethod } from "./inpaint.ts";
import type { PaintedImage } from "./paint.ts";

export interface ContentFillInput {
  picture: Blob;
  width: number;
  height: number;
  area: AreaShape;
  seed: number;
  method: InpaintMethod;
}

export type ContentFillUpdate = { progress: number } | { image: PaintedImage } | { error: string };

/** One worker per preview, so cancelling can stop even a long patch search. */
export async function contentFill(
  input: ContentFillInput,
  signal: AbortSignal,
  progress: (fraction: number) => void,
): Promise<PaintedImage> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./contentFill.worker.ts", import.meta.url), { type: "module" });
  const { promise, resolve, reject } = Promise.withResolvers<PaintedImage>();
  const abort = () => reject(signal.reason);
  signal.addEventListener("abort", abort);
  try {
    worker.onmessage = ({ data }: MessageEvent<ContentFillUpdate>) => {
      if ("progress" in data) progress(data.progress);
      else if ("image" in data) resolve(data.image);
      else reject(new Error(data.error));
    };
    worker.onerror = worker.onmessageerror = () => reject(new Error("Couldn't fill the selection."));
    worker.postMessage(input);
    return await promise;
  } finally {
    signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
