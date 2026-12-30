// TODO(0.7.3): remove this migration and its registration.
import { type HTMLElement, parse } from "node-html-parser";
import { canvasVersionAge, parseCanvasFileAtVersion } from "../../protocol/canvasFile.ts";
import { type Attribute, readStartTag } from "../../protocol/startTag.ts";
import { isCanvasFile } from "../../protocol/types.ts";
import type { FileMigration, MigrationResult } from "./runner.ts";

const TARGET = "0.5";

export const canvasMigration: FileMigration = {
  id: `canvas-${TARGET}`,
  display: { label: "Canvas", singular: "canvas", plural: "canvases" },
  matches: isCanvasFile,
  migrate,
};

interface Edit {
  start: number;
  end: number;
  text: string;
}

const LOOKS: Record<string, string> = {
  "data-hue-saturation": "hue-saturation",
  "data-levels": "levels",
  "data-curves": "curves",
  "data-solid-color": "solid-color",
  "data-vignette": "vignette",
  "data-film": "film",
};

function migrate(html: string): MigrationResult {
  let root: HTMLElement;
  try {
    root = parse(html);
  } catch {
    return { kind: "unsupported", reason: "The canvas HTML could not be parsed." };
  }
  const page = root.querySelector("html");
  if (page?.getAttribute("data-format") !== "canvas") return { kind: "unchanged" };
  const age = canvasVersionAge(page.getAttribute("data-format-version") || "1.0", TARGET);
  if (age === "newer") return { kind: "unchanged" };

  // An older editor can add a legacy layer without changing the file version.
  const edits: Edit[] = [];
  for (const item of root.querySelectorAll('ol[data-role="layers"] li')) {
    const layer = layerEdits(html, item.range[0]);
    if (typeof layer === "string") return { kind: "unsupported", reason: layer };
    edits.push(...layer);
  }
  if (!edits.length && age === "current") return { kind: "unchanged" };

  const tag = readStartTag(html, page.range[0]);
  const version = tag.attributes.find(({ name }) => name === "data-format-version");
  const written = `data-format-version="${TARGET}"`;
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
  const read = parseCanvasFileAtVersion(converted, TARGET);
  if (!read?.source || read.readOnly !== undefined)
    return { kind: "unsupported", reason: read?.readOnly ?? "The migrated canvas could not be read." };
  return { kind: "updated", content: converted };
}

function layerEdits(html: string, start: number): Edit[] | string {
  const { attributes } = readStartTag(html, start);
  const kind = attributes.find(({ name }) => name === "data-kind");
  if (!kind) return [];
  const adjustment = kind.value.trim() === "adjustment";
  if (
    attributes.some(
      ({ name }) => name === "data-type" || (adjustment && ["data-settings", "data-look", "data-src"].includes(name)),
    )
  )
    return "A layer mixes old and new attributes for the same setting.";
  const renamed = (attribute: Attribute, name: string): Edit => ({
    start: attribute.start,
    end: attribute.start + attribute.name.length,
    text: name,
  });
  if (!adjustment) return [renamed(kind, "data-type")];

  const looks = attributes.filter(
    ({ name }) => Object.hasOwn(LOOKS, name) || name === "data-filter" || name === "data-lut",
  );
  if (looks.length !== 1) return "An adjustment layer needs exactly one adjustment.";
  const [look] = looks;
  const typed = (type: string): Edit => ({ ...kind, text: `data-type="${type}"` });
  if (Object.hasOwn(LOOKS, look.name)) return [typed(LOOKS[look.name]), renamed(look, "data-settings")];
  if (look.name === "data-lut") {
    const lut = look.value.trim();
    // Only the names reserved in the source format are built in. A look
    // added later could share a name with an existing file.
    const builtIn = lut === "panchromatic" || lut === "orthochromatic";
    if (lut) return [typed("lut"), renamed(look, builtIn ? "data-look" : "data-src")];
    const before = html.slice(0, look.start).trimEnd().length;
    return [typed("lut"), { start: before, end: look.end, text: "" }];
  }
  const settings = (text: string): Edit => ({ ...look, text: `data-settings="${text}"` });
  const pair = /^\s*brightness\(([^()"]*)\)\s+contrast\(([^()"]*)\)\s*$/.exec(look.value);
  if (pair) return [typed("brightness-contrast"), settings(`${pair[1].trim()} ${pair[2].trim()}`)];
  const one = /^\s*(grayscale|sepia|invert)\(([^()"]*)\)\s*$/.exec(look.value);
  return one ? [typed(one[1]), settings(one[2].trim())] : "An adjustment layer uses an unrecognized filter.";
}
