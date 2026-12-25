// The Magic wand's worker: reads a canvas's picture and answers for it, so a
// large one never holds up the page.
import type { AreaShape } from "../../src/protocol/canvasArea.ts";
import type { SelectedArea } from "./areaParts.ts";
import type { Pixels } from "./wand.ts";
import { createWandTaker, type WandLook, type WandPress, type WandTaker } from "./wandTaker.ts";

export type WandCall =
  | { kind: "read"; picture: Blob; width: number; height: number }
  | ({ kind: "press" } & WandPress)
  | ({ kind: "show" } & WandLook)
  | ({ kind: "take" } & WandLook);
export type WandAnswer = { shape?: AreaShape; area?: SelectedArea };
export type ToWand = { id: number; call: WandCall };
export type FromWand = { id: number; answer?: WandAnswer };

// The pixels flooded as a drag moves, and the most read for the edges.
const COPY = 2.1e6;
const FULL = 24e6;

let taker: WandTaker | undefined;

function drawn(picture: ImageBitmap, most: number): Pixels {
  const scale = Math.min(1, Math.sqrt(most / (picture.width * picture.height)));
  const width = Math.max(1, Math.round(picture.width * scale));
  const height = Math.max(1, Math.round(picture.height * scale));
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("No canvas to read the picture with.");
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, 0, width, height);
  return { data: context.getImageData(0, 0, width, height).data, width, height };
}

async function answer(call: WandCall): Promise<WandAnswer> {
  if (call.kind === "read") {
    taker = undefined;
    const picture = await createImageBitmap(call.picture);
    const copy = drawn(picture, COPY);
    const full = picture.width > copy.width ? drawn(picture, FULL) : undefined;
    picture.close();
    taker = createWandTaker({ copy, full, width: call.width, height: call.height });
    return {};
  }
  if (!taker) throw new Error("No picture was read.");
  if (call.kind === "press") taker.press(call);
  else if (call.kind === "show") return { shape: taker.show(call) };
  else return { area: taker.take(call) };
  return {};
}

const post = (message: FromWand) => postMessage(message);
addEventListener("message", ({ data: { id, call } }: MessageEvent<ToWand>) => {
  answer(call).then(
    (answer) => post({ id, answer }),
    (error) => {
      console.error(error);
      post({ id });
    },
  );
});
