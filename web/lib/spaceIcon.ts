/// <reference types="vite/client" />

import brain from "../styles/space-icon.svg?raw";
import { must } from "./dom.ts";

// The rail and dialogs draw the same artwork that menus use as a mask.
// Strip the gaps between tags so they don't become part of a dialog title.
export const SPACE_ICON = brain.trim().replace(/>\s+</g, "><");

/** The Space icon as an element, for a surface that takes a node. */
export function createSpaceIcon(): SVGSVGElement {
  const template = document.createElement("template");
  template.innerHTML = SPACE_ICON;
  return must<SVGSVGElement>("svg", template.content);
}
