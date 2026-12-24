// A canvas's Export…: its flattened picture, drawn and encoded on the server
// from the saved file, written as a new image and never over a file, or
// downloaded to the device Pragma is open on. Before it asks where, it names
// every layer the picture leaves out.
import type { SpaceTreeNode } from "../../src/protocol/api.ts";
import {
  CANVAS_EXPORTS,
  type CanvasExport,
  type CanvasExportSettings,
  holdsTransparency,
  isCanvasExport,
  takesQuality,
} from "../../src/protocol/canvasExports.ts";
import { basenameOf, dirnameOf } from "../../src/protocol/rootedPath.ts";
import { stripExtension } from "../core/paths.ts";
import { createSegmented } from "../lib/segmented.ts";
import { createQualityField, keepLastPicture } from "./canvasExportQuality.ts";
import type { DialogService } from "./dialog.ts";
import { frameFileName, frameNameRefusal } from "./saveFrame.ts";
import { createFolderField } from "./treePicker.ts";

export interface CanvasExportDeps {
  dialog(): DialogService;
  /** The canvas's flattened picture as `settings` ask for it; throws with the
   * reason it can't be made. */
  fetchPicture(path: string, settings: CanvasExportSettings): Promise<Blob>;
  upload(folder: string, name: string, picture: Blob): Promise<unknown>;
  /** Hands the picture to the device, which says nothing back. */
  download(name: string, picture: Blob): void;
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

const TYPES: Record<CanvasExport, { label: string; extension: string }> = {
  png: { label: "PNG", extension: ".png" },
  jpeg: { label: "JPEG", extension: ".jpg" },
  webp: { label: "WebP", extension: ".webp" },
};

const typeOf = ({ type }: Record<string, string>): CanvasExport => (isCanvasExport(type) ? type : "png");

/** What the dialog's values ask for: a control its type doesn't show says
 * nothing. */
function settingsOf(values: Record<string, string>): CanvasExportSettings {
  const type = typeOf(values);
  return {
    type,
    ...(takesQuality(type) ? { quality: Number(values.quality) } : {}),
    ...(holdsTransparency(type) && values.transparency === "false" ? { opaque: true } : {}),
  };
}

function descriptionOf(values: Record<string, string>): string {
  const { type, opaque } = settingsOf(values);
  const white = opaque || !holdsTransparency(type) ? "Transparent areas turn white." : "";
  if (!takesQuality(type)) return white;
  return white ? `A smaller file. ${white}` : "A smaller file that keeps transparency.";
}

/** Where an export goes: a folder of the space or a library, or the device
 * Pragma is open on, which may not be the computer it runs on. */
export type ExportTarget = "space" | "device";

function createTargetField(): { element: HTMLElement; value(): ExportTarget } {
  let target: ExportTarget = "space";
  const choice = createSegmented<ExportTarget>(
    "Save to",
    [
      { value: "space", label: "Space", className: "export-to-space" },
      { value: "device", label: "This device", className: "export-to-device" },
    ],
    (picked) => {
      target = picked;
      choice.select(picked);
      choice.element.dispatchEvent(new Event("input", { bubbles: true }));
    },
  );
  choice.select(target);
  choice.element.classList.add("export-target");
  return { element: choice.element, value: () => target };
}

const toDevice = (values: Record<string, string>) => values.target === "device";

/** What the confirmation says of the layers left out. */
export function leftOutText(layers: readonly LeftOutLayer[]): string {
  const named = layers.map(({ name, why }) => `"${name}" (${LEFT_OUT_BECAUSE[why]})`);
  const list = named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : named[0];
  return `The export will leave out ${named.length === 1 ? "one layer" : `${named.length} layers`}: ${list}.`;
}

/** Exports the saved canvas at `path`; the name it was written or downloaded
 * as and where it went, or undefined when the user stopped. */
export async function exportCanvas(
  deps: CanvasExportDeps,
  path: string,
  leftOut: readonly LeftOutLayer[],
): Promise<{ name: string; target: ExportTarget } | undefined> {
  const dialog = deps.dialog();
  if (leftOut.length > 0) {
    const go = await dialog.confirm({
      title: "Export",
      message: leftOutText(leftOut),
      confirmLabel: "Export",
    });
    if (!go) return undefined;
  }
  const field = createFolderField({ value: dirnameOf(path), roots: deps.roots, label: "Choose a folder" });
  const pictureFor = keepLastPicture((settings) => deps.fetchPicture(path, settings));
  const quality = createQualityField(pictureFor);
  let exported: { name: string; target: ExportTarget } | undefined;
  await dialog.form({
    title: "Export",
    fields: [
      {
        id: "name",
        label: "Name",
        value: stripExtension(basenameOf(path)),
        suffix: (values) => TYPES[typeOf(values)].extension,
      },
      {
        id: "type",
        label: "Format",
        choices: CANVAS_EXPORTS.map((type) => ({ value: type, label: TYPES[type].label })),
        description: descriptionOf,
      },
      {
        id: "transparency",
        label: "Preserve transparency",
        toggle: true,
        value: "true",
        when: (values) => holdsTransparency(typeOf(values)),
      },
      { id: "quality", control: quality, when: (values) => takesQuality(typeOf(values)) },
      { id: "target", control: createTargetField() },
      {
        id: "folder",
        label: "Folder",
        labelHidden: true,
        control: field,
        when: (values) => !toDevice(values),
      },
    ],
    onChange: (values) => quality.showSize(takesQuality(typeOf(values)) ? settingsOf(values) : undefined),
    submitLabel: "Export",
    busyLabel: "Exporting…",
    submit: async (values) => {
      const name = frameFileName(values.name, TYPES[typeOf(values)].extension);
      // What the device's own folder holds is for it to look after.
      const refusal = frameNameRefusal(name, toDevice(values) ? [] : await deps.namesIn(values.folder));
      if (refusal) return refusal;
      let picture: Blob;
      try {
        picture = await pictureFor(settingsOf(values));
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      if (toDevice(values)) deps.download(name, picture);
      else await deps.upload(values.folder, name, picture);
      exported = { name, target: toDevice(values) ? "device" : "space" };
      return undefined;
    },
  });
  quality.dispose();
  return exported;
}
