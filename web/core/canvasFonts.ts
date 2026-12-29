// The faces a canvas's text is set in on the stage, which must be the ones
// its flattened image is drawn with: a font file the layer links, an
// installed family the server lists, and behind either the default font
// the server sets missing characters in.
//
// A font file's face is named here, never by its path as the file names it:
// two canvases in different folders may write one relative path for two
// files, and a face added to the page is the whole app's.
import { DEFAULT_FONT_WEIGHTS, defaultFontFile } from "../../src/protocol/textWeight.ts";
import { cssFamily } from "../lib/fontPicker.ts";

const DEFAULT_FAMILY = "pragma-canvas-default";

const families = new Map<string, string>();

function addFace(family: string, url: string, weight: string): void {
  // A page with no font loading (a test's) sets the text in its own faces.
  const faces: FontFaceSet | undefined = document.fonts;
  if (!faces || typeof FontFace !== "function") return;
  faces.add(new FontFace(family, `url(${JSON.stringify(url)})`, { weight }));
}

// The face for the font at `url`, added to the page on first use, which loads
// it once a text is set in it. One that fails to load leaves its text to the
// default face, as the picture does. It takes every weight, or a variable font
// would draw them all at 400.
function faceFor(url: string): string {
  let family = families.get(url);
  if (family) return family;
  family = `pragma-canvas-font-${families.size + 1}`;
  families.set(url, family);
  addFace(family, url, "1 1000");
  return family;
}

// The server's default text font, served with the app: a face for each weight.
let hasDefault = false;
function defaultFace(): string {
  if (!hasDefault) {
    for (const { weight } of DEFAULT_FONT_WEIGHTS.named) {
      addFace(DEFAULT_FAMILY, `/${defaultFontFile(weight)}`, String(weight));
    }
  }
  hasDefault = true;
  return DEFAULT_FAMILY;
}

/** The CSS font-family list a text layer is drawn in on the stage: the font
 * file at `fileUrl`, else the installed `family`, then the default face. */
export function stageFontFamily(fileUrl: string | undefined, family: string | undefined): string {
  const own = fileUrl ? [faceFor(fileUrl)] : family ? [family] : [];
  return [...own, defaultFace()].map(cssFamily).join(", ");
}

/** The name the default font goes by in Pragma. */
export const DEFAULT_FONT_NAME = "DINish";
