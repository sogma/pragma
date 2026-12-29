/// <reference types="vite/client" />
// PDF.js's icons for a PDF's comments and attached files, all in one SVG.
// PDF.js puts an icon's file name after the folder it is given, and the frame
// can reach no folder: after this SVG's address and a "#", the name picks the
// icon.
//
// The name is the PDF's own, so one that matches no icon shows the note.
import { basenameOf } from "../../src/protocol/rootedPath.ts";

const FILES = import.meta.glob<string>("../../node_modules/pdfjs-dist/web/images/annotation-*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

const STYLE = `svg > svg { display: none }
svg > svg:target, svg:not(:has(> :target)) > [id="annotation-note.svg"] { display: inline }`;

// Some are drawn at 40 and some at 64: without a size of its own, each fills
// the SVG. A license notice at the top of a file stays with it.
const icons = Object.entries(FILES).map(([path, svg]) =>
  svg.replace(/<\?xml[^>]*>/, "").replace(/<svg[^>]*(viewBox="[^"]*")[^>]*>/, `<svg id="${basenameOf(path)}" $1>`),
);

export const PDF_ICONS = `<svg xmlns="http://www.w3.org/2000/svg"><style>${STYLE}</style>${icons.join("")}</svg>`;
