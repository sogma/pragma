import type { Media } from "../../../src/protocol/mediaValue.ts";
import { imageUrl } from "../../../web/flow/imageUrl.ts";

// What each canvas was last asked to show, drawn by nothing.
interface Shown {
  media?: Media;
  settled?: (problem?: string) => void;
}
const canvases = new WeakMap<Element, Shown>();

/** `web/flow/livePictures.ts` with nothing to draw on, for `vi.mock`. */
export const fakeLivePictures = () => ({
  livePicture(settled?: (problem?: string) => void) {
    const el = document.createElement("canvas");
    const shown: Shown = { settled };
    canvases.set(el, shown);
    return {
      el,
      show(media: Media | undefined) {
        shown.media = media;
      },
    };
  },
  pictureElement(image: string | Media) {
    const url = typeof image === "string" ? image : imageUrl(image);
    if (!url) return document.createElement("canvas");
    const img = document.createElement("img");
    img.src = url;
    return img;
  },
  mediaName: ({ files }: Media, id: string) => `"${files.find((file) => file.id === id)?.path}"`,
});

/** The id of the picture a canvas was asked to show, or none. */
export const askedOf = (canvas: Element | null | undefined): string | undefined =>
  canvas ? canvases.get(canvas)?.media?.id : undefined;

/** The files that picture is read from, by their addresses. */
export const readsOf = (canvas: Element | null | undefined): string[] =>
  (canvas && canvases.get(canvas)?.media?.files.map(({ path }) => path)) || [];

const pictureOn = (card: HTMLElement | undefined) => card?.querySelector<HTMLElement>(".flow-card-picture");

/** The id of the picture a card shows, or none. */
export function shownOn(card: HTMLElement | undefined): string | undefined {
  const canvas = pictureOn(card);
  return canvas?.closest("[hidden]") ? undefined : askedOf(canvas);
}

/** The picture a card asked for couldn't be drawn. */
export function failOn(card: HTMLElement | undefined, problem: string): void {
  const canvas = pictureOn(card);
  if (canvas) canvases.get(canvas)?.settled?.(problem);
}
