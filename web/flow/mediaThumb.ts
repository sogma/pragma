// A media file's thumbnail on a Flow card: the whole picture in a frame of
// one size, or its kind's icon where there is no picture to show, with its
// number in the corner. Each kind is numbered from 1, as mentions are.
import type { Media } from "../../src/protocol/mediaValue.ts";
import { el } from "../lib/dom.ts";
import { pictureElement } from "./livePictures.ts";

export interface MediaThumb {
  kind: "image" | "video" | "audio";
  index: number;
  picture?: string | Media;
  missing?: boolean;
  // What a screen reader says after the mention.
  name?: string;
  // Absent, the thumbnail is a picture alone.
  open?(): void;
}

export function createMediaThumb({ kind, index, picture, missing, name, open }: MediaThumb): HTMLElement {
  const frame = el(open ? "button" : "span", "flow-media-thumb");
  frame.classList.toggle("missing", missing === true);
  const label = [`@${kind}_${index}`, name].filter(Boolean).join(" · ");
  if (frame instanceof HTMLButtonElement) {
    frame.type = "button";
    frame.setAttribute("aria-label", `Preview ${label}`);
    frame.addEventListener("click", () => open?.());
  } else {
    frame.setAttribute("role", "img");
    frame.setAttribute("aria-label", label);
  }
  const icon = el("span", "flow-media-thumb-icon");
  icon.dataset.kind = kind;
  if (picture) {
    // Its file may be gone since the run that read it.
    const shown = pictureElement(picture, () => shown.replaceWith(icon));
    shown.draggable = false;
    frame.append(shown);
  } else {
    frame.append(icon);
  }
  frame.append(el("span", "flow-media-thumb-index", String(index)));
  return frame;
}
