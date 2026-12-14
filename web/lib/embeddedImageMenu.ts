// The menu a right-click on an image a rendered page embeds puts above the
// text menu's items, in reading view and in a chat reply alike.
import type { TextMenuLead } from "./textMenu.ts";

/** Its argument is the image's `{ file }`. */
export const EMBEDDED_IMAGE_MENU = "editor.embeddedImage";

/** The lead for a right-click on `target` when it lands on an embedded space
 * image: the image's menu, never a link's, whose clicks a click on the image
 * doesn't make. */
export function embeddedImageLead(target: EventTarget | null): TextMenuLead | undefined {
  const path = target instanceof HTMLImageElement ? target.dataset.spacePath : undefined;
  return path === undefined
    ? undefined
    : { menu: EMBEDDED_IMAGE_MENU, arg: { file: path }, ariaLabel: "Image actions" };
}
