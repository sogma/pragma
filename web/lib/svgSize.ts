// An SVG that sets neither a width nor a height has a shape, from its
// viewBox, but no size, and a frame that hugs its picture draws it at
// nothing. It is shown at its viewBox's extent instead, the size a design
// app opens it at, and fitted from there like any picture.
//
// Its text is parsed, never shown: a parsed document runs and loads nothing.
// The picture stays on the raw-file route. A blob: URL of these bytes,
// opened in a tab of its own, would run their scripts on the app's origin.

import { DEFAULT_SVG_SIZE, type SvgSize, svgLength, viewBoxSize } from "../../src/protocol/svgSize.ts";

export type { SvgSize };

const SVG_NS = "http://www.w3.org/2000/svg";

/** The size an SVG with none of its own is shown at. Undefined for one that
 * sets its own, which the browser sizes, and for text that isn't an SVG. */
export function svgStandInSize(text: string): SvgSize | undefined {
  const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.localName !== "svg" || root.namespaceURI !== SVG_NS) return undefined;
  if (parsed.getElementsByTagName("parsererror").length > 0) return undefined;
  const own = [root.getAttribute("width"), root.getAttribute("height")];
  if (own.some((value) => svgLength(value) !== undefined)) return undefined;
  return viewBoxSize(root.getAttribute("viewBox")) ?? DEFAULT_SVG_SIZE;
}

/** The same, read through `fetchFile`, a GET against the raw-file route. A
 * failed read is no answer, and leaves the picture to the browser. */
export async function readSvgStandInSize(
  fetchFile: (path: string) => Promise<Response>,
  path: string,
): Promise<SvgSize | undefined> {
  try {
    const response = await fetchFile(path);
    return response.ok ? svgStandInSize(await response.text()) : undefined;
  } catch {
    return undefined;
  }
}

/** Lays `img` out at `size`, whatever the size of the picture in it: for one
 * that sets none, or a small copy standing in for a large one. */
export function layOutAt(img: HTMLImageElement | HTMLCanvasElement, { width, height }: SvgSize): void {
  img.classList.add("is-unsized");
  img.style.setProperty("--still-width", `${width}px`);
  img.style.setProperty("--still-ratio", String(width / height));
}

/** Calls `describe` with the size `img` counts as once it has loaded: its
 * own, or the stand-in from an SVG's `standIn` lookup, which also sizes the
 * picture (web/styles/media-panes.css). An SVG waits for that answer rather
 * than report the default size the browser decodes an unsized one at. */
export function describeLoaded(
  img: HTMLImageElement,
  standIn: Promise<SvgSize | undefined> | undefined,
  describe: (width: number, height: number) => void,
): void {
  void standIn?.then((size) => size && layOutAt(img, size));
  img.addEventListener("load", () => {
    if (!standIn) {
      describe(img.naturalWidth, img.naturalHeight);
      return;
    }
    void standIn.then((size) =>
      describe(Math.round(size?.width ?? img.naturalWidth), Math.round(size?.height ?? img.naturalHeight)),
    );
  });
}
