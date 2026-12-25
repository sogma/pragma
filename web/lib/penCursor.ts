// The pen as the pointer over a canvas, its nib's tip where a press lands and a
// mark beside it for what that does. Drawn from the Pen tool's own glyph, light
// around dark so it shows on any picture.
import type { PenMark } from "./canvasPen.ts";

const MARKS: Partial<Record<PenMark, string>> = {
  free: "M14 20.5c1.5-3 3-3 3.5-1.5s1.5 1.5 3-1",
  add: "M18.5 15.5v6M15.5 18.5h6",
  delete: "M15.5 18.5h6",
  close: "M15.9 18.5a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0z",
  convert: "m15.75 20.5 2.75-4.5 2.75 4.5",
  continue: "m16.25 21 4.5-5",
};
const TIP = "3 20";

const drawn = new Map<PenMark, string>();

/** A CSS `cursor` for the pen with `mark`. */
export function penCursor(mark: PenMark): string {
  if (mark === "none") return "default";
  const kept = drawn.get(mark);
  if (kept) return kept;
  const token = getComputedStyle(document.documentElement).getPropertyValue("--icon-pen");
  const [, image] = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(token.trim()) ?? [];
  const [, nib] = /<svg[^>]*>(.*)<\/svg>/.exec(decodeURIComponent(image ?? "")) ?? [];
  // Before the stylesheet is there, as in a test.
  if (!nib) return "crosshair";
  const sign = MARKS[mark] ? `<path d='${MARKS[mark]}'/>` : "";
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke-linecap='round' stroke-linejoin='round'>" +
    `<g stroke='white' stroke-width='4'><g fill='white'>${nib}</g>${sign}</g>` +
    `<g stroke='black' stroke-width='1.5'>${nib}${sign}</g></svg>`;
  const cursor = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${TIP}, crosshair`;
  drawn.set(mark, cursor);
  return cursor;
}
