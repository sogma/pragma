// A value as it leaves a run. Between nodes an image, a clip or a sound is a
// reference and the steps applied to it. A model, an Applet and a caller
// outside the app take the picture itself, and a clip or a sound as its file.
import type { ClipFacts, PickedImagePayload, SoundFacts } from "./api.ts";
import {
  clipFile,
  type MediaValue,
  type NodeExecutionContext,
  type PortValue,
  type PromptImageSource,
  type PromptValue,
} from "./flowExecutors.ts";
import { type MediaGraph, mediaGraph, ownBytes } from "./mediaValue.ts";

/** An image is its own bytes in base64, one of the types every model takes. A
 * clip or a sound names its file, from the root, with the facts its header
 * gives. */
export type WholeValue =
  | Exclude<PortValue, MediaValue | { type: "prompt" }>
  | ({ type: "image" } & PickedImagePayload)
  | ({ type: "video"; path: string } & ClipFacts)
  | ({ type: "audio"; path: string } & SoundFacts)
  | ({ type: "prompt" } & Omit<PromptValue, "images"> & { images: (PickedImagePayload & PromptImageSource)[] });

type Host = Pick<NodeExecutionContext, "access" | "flowPath">;

/** An image's bytes. One that is nothing but bytes needs no host. */
export async function imageBytes(host: Host, image: MediaGraph): Promise<PickedImagePayload> {
  const own = ownBytes(image);
  if (own) return own;
  if (!host.access.image) throw new Error("This host can't read an image passed by reference");
  return host.access.image("flow", host.flowPath, mediaGraph(image));
}

export async function wholeValue(host: Host, value: PortValue): Promise<WholeValue> {
  switch (value.type) {
    case "image":
      return { type: "image", ...(await imageBytes(host, value)) };
    case "video":
    case "audio": {
      const file = clipFile(value);
      if (!file) throw new Error("A clip or a sound that nodes changed plays on their cards, and can't leave the run");
      const { width = null, height = null, duration = null, frameRate = null, variableFrameRate = false } = value;
      if (value.type === "audio") return { type: "audio", ...file, duration };
      return { type: "video", ...file, width, height, duration, frameRate, variableFrameRate };
    }
    case "prompt": {
      const images = value.images.map(async ({ path, pin, note, ...image }) => ({
        ...(await imageBytes(host, image)),
        ...(path === undefined ? {} : { path }),
        ...(pin === undefined ? {} : { pin }),
        ...(note === undefined ? {} : { note }),
      }));
      return { ...value, images: await Promise.all(images) };
    }
    default:
      return value;
  }
}

/** Values by port, each as it leaves the run. */
export async function wholeValues(host: Host, values: Record<string, PortValue>): Promise<Record<string, WholeValue>> {
  const read = Object.entries(values).map(async ([port, value]) => [port, await wholeValue(host, value)] as const);
  return Object.fromEntries(await Promise.all(read));
}
