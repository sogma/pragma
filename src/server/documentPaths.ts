// The paths each kind of space document holds, rewritten in place for a
// move: a Table's `media` and `path` values, drop folders and links, a
// Class's links, drop folders and Folder values, a Canvas's layers, and an
// AGENTS.md's folder settings.
//
// A Flow's and an Applet's paths are left as written: grants are pinned to
// that code, and a rewrite no one made there would leave them behind.

import {
  canvasPaths,
  everyLayer,
  mapLayerPaths,
  parseCanvasFile,
  unsupportedPaths,
  writeCanvas,
} from "../protocol/canvasFile.ts";
import { isFolderRule } from "../protocol/class.ts";
import { parseClassFile } from "../protocol/classFile.ts";
import { serializeClassFile } from "../protocol/classHtml.ts";
import { editFrontmatter, parseFrontmatter } from "../protocol/frontmatter.ts";
import { isSettingsBlock, SCOPE_SETTINGS, settingValue, writeSetting } from "../protocol/scopeSettings.ts";
import { isAgentsFile } from "../protocol/scopes.ts";
import { parseTableFile } from "../protocol/tableFile.ts";
import { serializeTableFile } from "../protocol/tableHtml.ts";
import type { ClassRule, TableColumn } from "../protocol/types.ts";
import { holdsPath, isCanvasFile, isClassFile, isTableFile } from "../protocol/types.ts";

/** A path's replacement, or undefined to leave it as written. */
export type PathRewrite = (written: string) => string | undefined;

/** Rewrites the paths `docPath`'s own content holds by `rewrite`, and a
 * Class's Folder values, written from its scope rather than its folder, by
 * `rewriteFolder`: the new content, or undefined when no path changed or
 * the kind holds none here. Markdown links are the caller's, being edits at
 * offsets in the text. `moved` says the document itself moved. */
export function rewriteDocumentPaths(
  docPath: string,
  content: string,
  rewrite: PathRewrite,
  rewriteFolder: PathRewrite = () => undefined,
  moved = false,
  skipped?: (path: string, readOnly: boolean) => void,
): string | undefined {
  let changed = false;
  const by =
    (each: PathRewrite) =>
    (value: string | undefined): string | undefined => {
      if (value === undefined || value.trim() === "") return value;
      const replacement = each(value);
      if (replacement === undefined || replacement === value) return value;
      changed = true;
      return replacement;
    };
  const next = by(rewrite);
  const folder = by(rewriteFolder);
  const folders = (rules: readonly ClassRule[]) =>
    rules.map((rule) =>
      isFolderRule(rule) ? { ...rule, values: rule.values.map((value) => folder(value) ?? value) } : rule,
    );
  const written = (serialized: string | undefined) => (changed ? serialized : undefined);

  if (isTableFile(docPath)) {
    const file = parseTableFile(content);
    if (!file) return undefined;
    const paths = new Set(file.columns.filter((column) => holdsPath(column.type)).map((column) => column.id));
    const columns = file.columns.map((column) => withMediaFolder(column, next));
    const rows = file.rows.map((row) => ({
      ...row,
      values: Object.fromEntries(
        Object.entries(row.values).map(([id, value]) => [id, paths.has(id) ? (next(value) ?? value) : value]),
      ),
    }));
    const links = file.links?.map((each) => next(each) ?? each);
    return written(serializeTableFile({ ...file, columns, rows, ...(links ? { links } : {}) }));
  }
  if (isClassFile(docPath)) {
    const file = parseClassFile(content);
    if (!file) return undefined;
    const filter = folders(file.filter);
    const views = file.views.map((view) => ({ ...view, filter: folders(view.filter) }));
    const fields = file.fields.map((each) => withMediaFolder(each, next));
    const links = file.links.map((each) => next(each) ?? each);
    return written(serializeClassFile({ ...file, filter, views, fields, links }));
  }
  // A layer's `src`, and a font face's URL, are derived from its path and the
  // canvas's place, so a moved canvas needs them again though its paths
  // still name their files. A canvas read as read-only can't be patched, and
  // a blank one holds none.
  if (isCanvasFile(docPath)) {
    const canvas = parseCanvasFile(content);
    if (!canvas?.source) return undefined;
    if (canvas.readOnly) {
      if (skipped) for (const held of canvasPaths(canvas)) skipped(held, true);
      return undefined;
    }
    if (skipped && canvas.undrawn.length) {
      for (const layer of everyLayer(canvas.layers)) {
        if (layer.kind === "unsupported") for (const held of unsupportedPaths(layer)) skipped(held, false);
      }
    }
    const layers = mapLayerPaths(canvas.layers, (held) => next(held) ?? held);
    if (!changed && !moved) return undefined;
    const patched = writeCanvas(canvas, { width: canvas.width, height: canvas.height, layers }, docPath);
    return patched === content ? undefined : patched;
  }
  if (isAgentsFile(docPath)) {
    let data: Record<string, unknown>;
    try {
      data = parseFrontmatter(content).data;
    } catch {
      return undefined;
    }
    if (!isSettingsBlock(data.pragma)) return undefined;
    const settings = { ...data };
    for (const setting of SCOPE_SETTINGS) {
      const value = settingValue(settings.pragma, setting);
      if (typeof value === "string") writeSetting(settings, setting, next(value));
    }
    return changed ? editFrontmatter(content, settings) : undefined;
  }
  return undefined;
}

function withMediaFolder(each: TableColumn, next: (value: string | undefined) => string | undefined): TableColumn {
  return each.type === "media" && each.mediaFolder ? { ...each, mediaFolder: next(each.mediaFolder) } : each;
}

/** Whether a move's rewrite reads `docPath` at all. */
export function holdsPaths(docPath: string): boolean {
  return isTableFile(docPath) || isClassFile(docPath) || isCanvasFile(docPath);
}
