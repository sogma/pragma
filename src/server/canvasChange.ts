// A canvas the assistant writes, checked and then written as the editor
// writes one: `data-*` says what a layer is, and everything derived from it
// is Pragma's to fill in, so the model never has to get it right. An edit is
// laid over the text it was made from, which keeps every other byte.
import { takesLight } from "../protocol/canvasExtrusion.ts";
import {
  CANVAS_FORMAT_VERSION,
  type CanvasLayer,
  canvasPaths,
  canvasVersionAge,
  drawsSource,
  everyLayer,
  layerAddress,
  newCanvasHtml,
  type ParsedCanvas,
  parseCanvasFile,
  sourcePath,
  writeCanvas,
  writeCanvasMetadata,
} from "../protocol/canvasFile.ts";
import { brokenLocks, mergeCanvasChange, type ObjectToDraw, objectsToDraw } from "../protocol/canvasMerge.ts";
import { DEFAULT_LIGHT, lightValue, type ObjectLight } from "../protocol/canvasObject.ts";
import { formatRootedPath } from "../protocol/rootedPath.ts";
import { fontMediaTypeForPath, imageMediaTypeForPath, isLutFile } from "../protocol/types.ts";

const ROOT_TAG = `<html data-format="canvas" data-format-version="${CANVAS_FORMAT_VERSION}">`;

/** What the model is told of the format before it changes a canvas. */
export const CANVAS_GUIDE =
  `A canvas (.canvas.html) opens with \`${ROOT_TAG}\` and is a stack of layers: ` +
  'each `<li>` in `<ol data-role="layers">` is one, top layer first, ' +
  "and its `data-*` attributes say all of it. Write only those, and a text layer's text: Pragma fills in every " +
  "`style`, `<img>`, `<svg>`, font face and filter from them. Keep each layer's `data-id` as it is, and give a new " +
  "layer none. Every layer takes `data-name`, `data-opacity` (0 to 1), `data-blend` and `data-visibility` " +
  "(`visible` or `hidden`). An image layer names its file in `data-src`, one that is there already; a text layer is " +
  '`data-type="text"` with `data-size`, `data-color` (`#rrggbb`), `data-align`, `data-line-height`, `data-font` or ' +
  "`data-font-family`, `data-weight` (as CSS counts one: `700` is bold), and `data-width` to wrap; a shape is " +
  '`data-type="shape"` with `data-shape` (`rectangle`, ' +
  "`ellipse`, `triangle`, `polygon`, `star`, `line` or `path`), `data-width`, `data-height` and `data-color`. These sit " +
  "at `data-x` and `data-y`, whole pixels from the canvas's top left, turned by `data-rotation`. A line has no rotation: " +
  "`data-direction` (`right`, `left`, `up`, `down`, or two as in `down-right`) says which way it runs through its box, " +
  "from corner to corner or straight through a side of 1, `data-thickness` how thick it is, and " +
  '`data-arrowheads="none triangle"` puts a head on its end. A path is drawn by `data-path`, an SVG path in percent of ' +
  "its box, as in `M0 100 C20 40 60 0 100 0 L100 100 Z`: an M, then L and C, and a Z to close it. One color over the " +
  "whole canvas, as " +
  'for a background, is `data-type="solid"` with `data-color`. A group is ' +
  '`data-type="group"` holding an `<ol>` of its own. An adjustment, over everything beneath it, is a type of its own ' +
  'with its values in `data-settings`, such as `data-type="grayscale"` with `data-settings="100%"`; one of type `lut` ' +
  'names its LUT file in `data-src` or a look in `data-look` instead. Pragma keeps `data-src-digest`. The user locks a layer with `data-lock="locked"` ' +
  "to hold it: leave one, and everything in a locked group, exactly as it is, and if the request needs it changed, " +
  "ask them to unlock it. A layer's `data-mask` names a picture that hides part of it, and `data-mask-box` (`x y " +
  "width height`, whole pixels of the canvas) is the mask's own place: move it with the layer, unless " +
  '`data-mask-link` is `unlinked`. A 3D object is `data-type="object"`, shown through a picture that only the editor ' +
  "can draw. Move, name, order, blend, hide, mask or adjust one as you would any layer, or delete it, but leave its " +
  "`data-src`, `data-view`, `data-light`, `data-ground-shadow`, `data-width`, `data-height`, `data-rotation`, " +
  "`data-snapshot` and `data-snapshot-mark` as they are, and `data-light` on the list. To change those, or to add an " +
  "object, ask the user to do it in the editor. `data-extrusion` makes text, image and shape layers 3D. " +
  "Leave it and the layer's text, type, file, shape, fill, shape stroke, size and rotation as they are, or write `hidden` as " +
  "`data-extrusion`'s last word to draw the layer flat, when those can change. The list's `data-width` and " +
  "`data-height` are " +
  "the canvas's size. Effects, the other looks and what else a layer takes are in read_pragma_spec's Canvas layers " +
  "section; an attribute it doesn't define is refused.";

export interface CheckedCanvas {
  /** The canvas as Pragma writes it; as given while it has a problem. */
  content: string;
  problems: string[];
}

/** `before` is the text the canvas was read as, when it was there. `missing`
 * says why the file at an address can't be named by a layer, or nothing. */
export async function checkCanvas(
  content: string,
  canvasPath: string,
  before: string | undefined,
  missing: (address: string) => string | undefined | Promise<string | undefined>,
): Promise<CheckedCanvas> {
  const refuse = (...problems: string[]): CheckedCanvas => ({ content, problems });
  const was = before === undefined ? undefined : parseCanvasFile(before);
  // Said apart from what is wrong in the new text, so a caller that forgives
  // the problems a file already had never forgives this one.
  if (before !== undefined && !was) return refuse("Pragma can't read this canvas, so it can't be changed from chat.");
  if (was?.problems.length) return refuse(`This canvas can't be changed from chat. ${was.problems[0]}`);

  const wants = parseCanvasFile(content);
  if (!wants?.source || canvasVersionAge(wants.version) !== "current") {
    return refuse(`It isn't a canvas Pragma can read: it needs ${ROOT_TAG} and an <ol data-role="layers">.`);
  }
  if (wants.problems.length) return refuse(...wants.problems);
  keepDigests(was, wants);
  if (was?.source && wants.name !== was.name) return refuse("A canvas's <title> can't be changed. Keep it as it was.");
  const ids = everyLayer(wants.layers).flatMap(({ id }) => (id === undefined ? [] : [id]));
  const twice = ids.find((id, index) => ids.indexOf(id) !== index);
  if (twice !== undefined) return refuse(`Two layers have the data-id "${twice}". Leave it out of the new one.`);
  const locked = was ? brokenLocks(was.layers, wants.layers) : [];
  if (locked.length) return refuse(...locked.map(lockedProblem));
  const objects = objectsToDraw(was?.layers ?? [], wants.layers).map(objectProblem);
  if (was && lightOf(was) !== lightOf(wants) && everyLayer(wants.layers).some(takesLight))
    objects.push(
      "The light of everything 3D on the canvas, data-light on the layer list, can only be changed in the editor. " +
        "Leave it as it was, or ask the user to change it there.",
    );
  if (objects.length) return refuse(...objects);
  const problems = await fileProblems(wants, canvasPath, new Set(was ? canvasPaths(was) : []), missing);
  if (problems.length) return refuse(...problems);

  const written = was?.source ? laidOver(was, wants, canvasPath) : newCanvasHtml(wants, canvasPath);
  const unread = parseCanvasFile(written)?.problems[0];
  return unread ? refuse(unread) : { content: written, problems: [] };
}

// A digest says which contents of a file the user has accepted. The model can't
// read one from the file, so a layer keeps what the canvas had for its file: a
// new file's is left out, and a change nobody accepted stays one.
function keepDigests(was: ParsedCanvas | undefined, wants: ParsedCanvas): void {
  const held = everyLayer(was?.layers ?? []).filter(drawsSource);
  for (const layer of everyLayer(wants.layers).filter(drawsSource)) {
    const same = held.filter((each) => sourcePath(each) === sourcePath(layer));
    if (!same.some(({ srcDigest }) => srcDigest === layer.srcDigest)) layer.srcDigest = same[0]?.srcDigest;
  }
}

const lightOf = ({ light }: { light?: ObjectLight }): string => lightValue(light ?? DEFAULT_LIGHT);

function objectProblem({ layer, how }: ObjectToDraw): string {
  const { name } = layer;
  if (layer.kind !== "object" && how !== "converted") {
    if (how === "added")
      return `"${name}" is made 3D by data-extrusion, which only the editor can do. Leave it out, or ask the user to add 3D to the layer.`;
    const source = layer.kind === "shape" ? "shape, fill, stroke" : "text, type, color, file";
    return (
      `"${name}" is 3D, and only the editor can draw a new picture of it. Leave its ${source}, size, ` +
      "rotation, data-extrusion and picture as they were, or ask the user to change them there."
    );
  }
  if (how === "added") return `"${name}" is a new 3D object. Only the editor can add one, so ask the user to add it.`;
  if (how === "converted")
    return `"${name}" is a 3D object, and only the editor can convert it to an image. Leave it as it was, or ask the user to convert it.`;
  return (
    `"${name}" is a 3D object, and only the editor can draw a new picture of it. Leave its 3D file, view, light, ` +
    "ground shadow, size and rotation as they were, or ask the user to change them there."
  );
}

function lockedProblem({ kind, name }: CanvasLayer): string {
  const [what, holds] = kind === "group" ? ["group", "it and every layer in it"] : ["layer", "it"];
  return `The ${what} "${name}" is locked: leave ${holds} exactly as it was, or ask the user to unlock it.`;
}

// What the layers' own files come to, but for the ones the canvas already
// named: a link broken before the change is the user's to mend.
async function fileProblems(
  canvas: ParsedCanvas,
  canvasPath: string,
  known: ReadonlySet<string>,
  missing: (address: string) => string | undefined | Promise<string | undefined>,
): Promise<string[]> {
  const problems: string[] = [];
  for (const written of new Set(canvasPaths(canvas))) {
    if (known.has(written)) continue;
    const found = layerAddress(written, canvasPath);
    const address = found && formatRootedPath(found.target);
    const drawn =
      address !== undefined &&
      (imageMediaTypeForPath(address) !== undefined ||
        fontMediaTypeForPath(address) !== undefined ||
        isLutFile(address));
    const why = drawn ? await missing(address) : `"${written}" isn't an image, a font or a LUT.`;
    if (why) problems.push(`A layer names a file it can't draw: ${why}`);
  }
  return problems;
}

function laidOver(was: ParsedCanvas, wants: ParsedCanvas, canvasPath: string): string {
  const { canvas } = mergeCanvasChange(was, wants, was);
  // Only the editor measures text, so an infinite canvas takes the bounds it
  // is given till the editor next saves it.
  const { width, height } = canvas.infinite ? wants : canvas;
  const edit = { width, height, ppi: canvas.ppi ?? null, infinite: canvas.infinite === true, layers: canvas.layers };
  const content = writeCanvas(was, edit, canvasPath);
  if (JSON.stringify(canvas.metadata) === JSON.stringify(was.metadata)) return content;
  const read = parseCanvasFile(content);
  return read ? writeCanvasMetadata(read, canvas.metadata, canvasPath) : content;
}
