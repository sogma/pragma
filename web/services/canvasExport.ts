// A canvas's Export as PNG…: its flattened picture, drawn on the server from
// the saved file, written as a new PNG and never over a file. Before it asks
// where, it names every layer the picture leaves out.
import type { SpaceTreeNode } from "../../src/protocol/api.ts";
import { basenameOf, dirnameOf } from "../../src/protocol/rootedPath.ts";
import { stripExtension } from "../core/paths.ts";
import type { DialogService } from "./dialog.ts";
import { frameFileName, frameNameRefusal } from "./saveFrame.ts";
import { createFolderField } from "./treePicker.ts";

export interface CanvasExportDeps {
  dialog(): DialogService;
  /** The canvas's flattened picture; throws with the reason it can't be drawn. */
  fetchPicture(path: string): Promise<Blob>;
  upload(folder: string, name: string, picture: Blob): Promise<unknown>;
  roots(): Promise<SpaceTreeNode[]>;
  namesIn(folder: string): Promise<string[]>;
}

/** A layer the picture leaves out: its image or LUT file missing, its LUT
 * file unreadable, or one this host can't draw. */
export interface LeftOutLayer {
  name: string;
  why: "missing" | "missing LUT" | "unreadable LUT" | "undrawn";
}

const LEFT_OUT_BECAUSE: Record<LeftOutLayer["why"], string> = {
  missing: "its image isn't in the space",
  "missing LUT": "its LUT file isn't in the space",
  "unreadable LUT": "its LUT file can't be read",
  undrawn: "Pragma can't draw it",
};

/** What the confirmation says of the layers left out. */
export function leftOutText(layers: readonly LeftOutLayer[]): string {
  const named = layers.map(({ name, why }) => `"${name}" (${LEFT_OUT_BECAUSE[why]})`);
  const list = named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : named[0];
  return `The PNG will leave out ${named.length === 1 ? "one layer" : `${named.length} layers`}: ${list}.`;
}

/** Exports the saved canvas at `path`; the name it was written as, or
 * undefined when the user stopped. */
export async function exportCanvasPng(
  deps: CanvasExportDeps,
  path: string,
  leftOut: readonly LeftOutLayer[],
): Promise<string | undefined> {
  const dialog = deps.dialog();
  if (leftOut.length > 0) {
    const go = await dialog.confirm({
      title: "Export as PNG",
      message: leftOutText(leftOut),
      confirmLabel: "Export",
    });
    if (!go) return undefined;
  }
  const field = createFolderField({ value: dirnameOf(path), roots: deps.roots, label: "Choose a folder" });
  let written: string | undefined;
  await dialog.form({
    title: "Export as PNG",
    fields: [
      { id: "name", label: "Name", value: stripExtension(basenameOf(path)), suffix: ".png" },
      { id: "folder", label: "Folder", control: field },
    ],
    submitLabel: "Export",
    busyLabel: "Exporting…",
    submit: async (values) => {
      const name = frameFileName(values.name);
      const refusal = frameNameRefusal(name, await deps.namesIn(values.folder));
      if (refusal) return refusal;
      let picture: Blob;
      try {
        picture = await deps.fetchPicture(path);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      await deps.upload(values.folder, name, picture);
      written = name;
      return undefined;
    },
  });
  return written;
}
