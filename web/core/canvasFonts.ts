// The faces a canvas's text is set in on the stage, which must be the ones
// its flattened picture is drawn with: a font file the layer links, an
// installed family the server lists, and behind either the default font
// the server sets missing characters in.
//
// A font file's face is named here, never by its path as the file names it:
// two canvases in different folders may write one relative path for two
// files, and a face added to the page is the whole app's.
import { cssFamily } from "../lib/fontPicker.ts";

// The server's default text font, served with the app.
const DEFAULT_URL = "/fonts/dinish/DINish-Regular.woff2";
const DEFAULT_FAMILY = "pragma-canvas-default";

const families = new Map<string, string>();

// The face for the font at `url`, added to the page on first use. One that
// fails to load leaves its text to the default face, as the picture does.
function faceFor(url: string): string {
  let family = families.get(url);
  if (family) return family;
  family = url === DEFAULT_URL ? DEFAULT_FAMILY : `pragma-canvas-font-${families.size + 1}`;
  families.set(url, family);
  // A page with no font loading (a test's) sets the text in its own faces.
  const faces: FontFaceSet | undefined = document.fonts;
  if (faces && typeof FontFace === "function") faces.add(new FontFace(family, `url(${JSON.stringify(url)})`));
  return family;
}

/** The CSS font-family list a text layer is drawn in on the stage: the font
 * file at `fileUrl`, else the installed `family`, then the default face. */
export function stageFontFamily(fileUrl: string | undefined, family: string | undefined): string {
  const own = fileUrl ? [faceFor(fileUrl)] : family ? [family] : [];
  return [...own, faceFor(DEFAULT_URL)].map(cssFamily).join(", ");
}

/** The name the default font goes by in Pragma. */
export const DEFAULT_FONT_NAME = "DINish";
