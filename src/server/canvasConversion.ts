// TODO(0.7.3): remove this file, its test and the call that runs it.
// Turns canvases saved before 0.7.1 into the current format.
import type { Hono } from "hono";
import { type HTMLElement, parse } from "node-html-parser";
import { convertsOlderFiles, findSpaceId, loadGlobalConfig } from "../config/loadConfig.ts";
import type { CanvasConversionResponse } from "../protocol/api.ts";
import { CANVAS_FORMAT_VERSION, canvasVersionAge, parseCanvasFile } from "../protocol/canvasFile.ts";
import { isBuiltInLook } from "../protocol/looks.ts";
import { type Attribute, readStartTag } from "../protocol/startTag.ts";
import { isCanvasFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { keepVersion, writeDocument } from "./history.ts";
import { migrationStore } from "./migrationStore.ts";
import { withFileLock } from "./spaceFiles.ts";
import { walkSpace } from "./spaceWalk.ts";

interface Edit {
  start: number;
  end: number;
  text: string;
}

const LOOKS: Record<string, string> = {
  "data-hue-saturation": "hue-saturation",
  "data-levels": "levels",
  "data-curves": "curves",
  "data-vignette": "vignette",
  "data-film": "film",
};

/** The canvas in the current format, every byte that says nothing of it as
 * written. The text itself when it holds nothing to convert, and undefined
 * when the result would be read-only. */
export function convertCanvas(html: string): string | undefined {
  let root: HTMLElement;
  try {
    root = parse(html);
  } catch {
    return undefined;
  }
  const page = root.querySelector("html");
  if (page?.getAttribute("data-format") !== "canvas") return html;
  const age = canvasVersionAge(page.getAttribute("data-format-version") || "1.0");
  if (age === "newer") return html;

  const edits: Edit[] = [];
  for (const item of root.querySelectorAll('ol[data-role="layers"] li')) {
    const layer = layerEdits(html, item.range[0]);
    if (!layer) return undefined;
    edits.push(...layer);
  }
  if (!edits.length && age === "current") return html;

  const tag = readStartTag(html, page.range[0]);
  const version = tag.attributes.find(({ name }) => name === "data-format-version");
  const written = `data-format-version="${CANVAS_FORMAT_VERSION}"`;
  if (age === "older")
    edits.push(
      version ? { ...version, text: written } : { start: tag.insertAt, end: tag.insertAt, text: ` ${written}` },
    );
  const kind = 'li[data-kind="text"]';
  for (const style of root.querySelectorAll("style")) {
    const [start, end] = style.range;
    for (let at = html.indexOf(kind, start); at !== -1 && at < end; at = html.indexOf(kind, at + 1))
      edits.push({ start: at, end: at + kind.length, text: 'li[data-type="text"]' });
  }

  let converted = html;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start))
    converted = converted.slice(0, start) + text + converted.slice(end);
  // A layer whose values can't be drawn is no reason to leave the canvas: it
  // keeps them, and the rest stays editable.
  const read = parseCanvasFile(converted);
  return read?.source && read.readOnly === undefined ? converted : undefined;
}

// What turns one layer's start tag into the current format, or undefined for
// an adjustment that says none or several, or one it can't tell.
function layerEdits(html: string, start: number): Edit[] | undefined {
  const { attributes } = readStartTag(html, start);
  const kind = attributes.find(({ name }) => name === "data-kind");
  if (!kind) return [];
  const renamed = (attribute: Attribute, name: string): Edit => ({
    start: attribute.start,
    end: attribute.start + attribute.name.length,
    text: name,
  });
  if (kind.value.trim() !== "adjustment") return [renamed(kind, "data-type")];

  const looks = attributes.filter(({ name }) => name in LOOKS || name === "data-filter" || name === "data-lut");
  if (looks.length !== 1) return undefined;
  const [look] = looks;
  const typed = (type: string): Edit => ({ ...kind, text: `data-type="${type}"` });
  if (look.name in LOOKS) return [typed(LOOKS[look.name]), renamed(look, "data-settings")];
  if (look.name === "data-lut") {
    const lut = look.value.trim();
    if (lut) return [typed("lut"), renamed(look, isBuiltInLook(lut) ? "data-look" : "data-src")];
    const before = html.slice(0, look.start).trimEnd().length;
    return [typed("lut"), { start: before, end: look.end, text: "" }];
  }
  const settings = (text: string): Edit => ({ ...look, text: `data-settings="${text}"` });
  const pair = /^\s*brightness\(([^()"]*)\)\s+contrast\(([^()"]*)\)\s*$/.exec(look.value);
  if (pair) return [typed("brightness-contrast"), settings(`${pair[1].trim()} ${pair[2].trim()}`)];
  const one = /^\s*(grayscale|sepia|invert)\(([^()"]*)\)\s*$/.exec(look.value);
  return one ? [typed(one[1]), settings(one[2].trim())] : undefined;
}

async function scanCanvases(spaceRoot: string, converts: boolean): Promise<CanvasConversionResponse> {
  const [converted, unkept, left, waiting]: string[][] = [[], [], [], []];
  const { files } = await walkSpace(spaceRoot, "fail");
  for (const canvas of files.filter(isCanvasFile).sort()) {
    const filePath = contentFiles.path(spaceRoot, canvas);
    await withFileLock(filePath, async () => {
      const html = await contentFiles.readText(filePath);
      const next = convertCanvas(html);
      if (next === html) return;
      if (next === undefined) {
        left.push(canvas);
        return;
      }
      if (!converts) {
        waiting.push(canvas);
        return;
      }
      // A version of its own, even minutes after an edit, whose version would
      // otherwise stand for this change too.
      const kept = await keepVersion(spaceRoot, filePath, next, { source: "edit" }, true);
      await writeDocument(spaceRoot, filePath, next, { source: "edit" });
      converted.push(canvas);
      if (kept === undefined) unkept.push(canvas);
    }).catch(() => left.push(canvas));
  }
  return { converted, unkept, left, waiting };
}

const emptyReport = (): CanvasConversionResponse => ({ converted: [], unkept: [], left: [], waiting: [] });

export async function convertCanvases(spaceRoot: string): Promise<CanvasConversionResponse> {
  let report = emptyReport();
  const run = async () => {
    const enabled = convertsOlderFiles(loadGlobalConfig());
    report = await scanCanvases(spaceRoot, enabled);
    return enabled && report.left.length === 0;
  };
  try {
    const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
    if (spaceId === undefined) await run();
    else await migrationStore().runIfPending(spaceId, "canvas-0.5", run);
  } catch (error) {
    // If saving the completion failed, still tell the user which files changed.
    console.warn("Couldn't finish the canvas migration", error);
  }
  return report;
}

// What each space's conversion came to, till a window has said so. Kept by
// space, not by app: a change of the assistant's settings rebuilds the app.
const untold = new Map<string, CanvasConversionResponse>();

/** Converts the space's canvases as `app` opens, and holds every request till
 * that is done, so nothing reads one in the old format. */
export function mountCanvasConversion(app: Hono, spaceRoot: string): void {
  const done = convertCanvases(spaceRoot).then((outcome) => {
    const count = outcome.converted.length;
    if (count) console.log(`Updated ${count} ${count === 1 ? "canvas" : "canvases"} to the new format`);
    // A retry replaces the warnings, but a window still needs to hear about
    // every file changed before it could ask.
    const prior = untold.get(spaceRoot);
    if (prior?.converted.length) {
      outcome.converted = [...new Set([...prior.converted, ...outcome.converted])];
      outcome.unkept = [...new Set([...prior.unkept, ...outcome.unkept])];
    }
    if (outcome.converted.length || outcome.left.length || outcome.waiting.length) untold.set(spaceRoot, outcome);
    else untold.delete(spaceRoot);
  });
  app.use(async (_, next) => {
    await done;
    await next();
  });
  app.post("/api/canvas/conversion", (c) => {
    const told = untold.get(spaceRoot) ?? emptyReport();
    untold.delete(spaceRoot);
    return c.json<CanvasConversionResponse>(told);
  });
}
