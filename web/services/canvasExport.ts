// A canvas's Export…, and a layer's: the flattened image, drawn and encoded on
// the server from the saved file, written to the space or a library as a new
// image and never over a file, or downloaded to the device Pragma is open on.
// Before it asks where, it names every layer the picture leaves out and every
// 3D object whose picture is out of date.
import type { SpaceTreeNode } from "../../src/protocol/api.ts";
import {
  CANVAS_EXPORTS,
  type CanvasExport,
  type CanvasExportSettings,
  EXPORT_DEPTHS,
  EXPORT_TYPES,
  holdsTransparency,
  isCanvasExport,
  takesQuality,
} from "../../src/protocol/canvasExports.ts";
import type { CanvasLayer } from "../../src/protocol/canvasFile.ts";
import {
  basenameOf,
  dirnameOf,
  formatRootedPath,
  isLibraryRoot,
  parseRootedPath,
} from "../../src/protocol/rootedPath.ts";
import { savedImageName } from "../../src/protocol/savedMedia.ts";
import { stripExtension } from "../core/paths.ts";
import { readPngSize } from "../lib/pictureSize.ts";
import { createSegmented, type SegmentedOption } from "../lib/segmented.ts";
import { createQualityField, keepLastPicture } from "./canvasExportQuality.ts";
import type { DialogService, FormField } from "./dialog.ts";
import { frameFileName, frameNameRefusal } from "./saveFrame.ts";
import { createFolderField } from "./treePicker.ts";

export interface CanvasExportDeps {
  dialog(): DialogService;
  /** The canvas's flattened image as `settings` ask for it; throws with the
   * reason it can't be made. */
  fetchPicture(path: string, settings: CanvasExportSettings): Promise<Blob>;
  /** The canvas the image is drawn from: another object once any of it changed,
   * as the dialog leaves the canvas's settings open beside it. */
  drawnFrom(): { width: number; height: number } | undefined;
  upload(folder: string, name: string, picture: Blob): Promise<unknown>;
  /** Hands the picture to the device, which says nothing back. */
  download(name: string, picture: Blob): void;
  /** Each of the space's libraries, and whether an export can go to it. */
  libraries(): Promise<readonly { id: string; writable: boolean }[]>;
  /** The folders an export can go to, as a picker's rows: the space's, or
   * those of its libraries that can be written to. */
  roots(target: "space" | "library"): Promise<SpaceTreeNode[]>;
  namesIn(folder: string): Promise<string[]>;
}

/** A layer the picture leaves out: its image, its mask, its LUT file or an
 * object's picture missing, its LUT file unreadable, or one this host can't
 * draw. */
export interface LeftOutLayer {
  name: string;
  why: "missing" | "missing picture" | "missing mask" | "missing LUT" | "unreadable LUT" | "undrawn";
}

const LEFT_OUT_BECAUSE: Record<LeftOutLayer["why"], string> = {
  missing: "its image isn't in the space",
  "missing picture": "its picture isn't in the space",
  "missing mask": "its mask isn't in the space",
  "missing LUT": "its LUT file isn't in the space",
  "unreadable LUT": "its LUT file can't be read",
  undrawn: "Pragma can't draw it",
};

const typeOf = ({ type }: Record<string, string>): CanvasExport => (isCanvasExport(type) ? type : "png");

/** What the dialog's values ask for: a control its type doesn't show says
 * nothing. */
function settingsOf(values: Record<string, string>): CanvasExportSettings {
  const type = typeOf(values);
  const settings: CanvasExportSettings = { type };
  if (type === "png" || type === "exr") {
    const depths = EXPORT_DEPTHS[type];
    const depth = depths.find((bits) => String(bits) === values[`${type}Depth`]) ?? depths[0];
    if (depth !== 8) settings.depth = depth;
  }
  if (takesQuality(type)) settings.quality = Number(values.quality);
  if (holdsTransparency(type) && values.transparency === "false") settings.opaque = true;
  if (values.extent === "trimmed") settings.trimmed = true;
  return settings;
}

function descriptionOf(values: Record<string, string>): string {
  const { type, opaque } = settingsOf(values);
  const white = opaque || !holdsTransparency(type) ? "Transparent areas turn white." : "";
  if (!takesQuality(type)) return white;
  return white ? `A smaller file. ${white}` : "A smaller file that keeps transparency.";
}

/** Where an export goes: a folder of the space or of a library, or the device
 * Pragma is open on, which may not be the computer it runs on. */
export type ExportTarget = "space" | "library" | "device";

function segmentedField<T extends string>(
  label: string,
  options: readonly SegmentedOption<T>[],
  start = options[0].value,
) {
  let value = start;
  const choice = createSegmented(label, options, (picked) => {
    value = picked;
    choice.select(picked);
    choice.element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  choice.select(value);
  return { ...choice, value: () => value };
}

// Give each format its own field so switching back restores its last choice.
function depthField(type: "png" | "exr"): FormField {
  const label = "Bit depth";
  const control = segmentedField(
    label,
    EXPORT_DEPTHS[type].map((bits) => ({
      value: String(bits),
      label: `${bits}-bit${type === "exr" ? " float" : ""}`,
      className: "export-option",
    })),
  );
  return { id: `${type}Depth`, label, control, when: (values) => values.type === type };
}

/** A layer exported by itself. */
export interface ExportedLayer extends Pick<CanvasLayer, "name" | "kind"> {
  /** Whether trimming its picture seems to change it. The dialog opens on this,
   * as only the picture itself can tell and a large one takes a second. */
  trims: boolean;
}

// How much of the canvas one layer's picture spans, offered only where that
// makes a difference. The picture it checks is the one the dialog starts on, so
// an export right away has it.
function createExtentField(
  { trims }: ExportedLayer,
  pictureFor: (settings: CanvasExportSettings) => Promise<Blob>,
  drawnFrom: CanvasExportDeps["drawnFrom"],
) {
  const label = "Size";
  const control = segmentedField(label, [
    { value: "trimmed", label: "Trimmed", className: "export-option" },
    { value: "canvas", label: "Full canvas", className: "export-option" },
  ]);
  const field: FormField = { id: "extent", label, control, when: () => trims };
  let checked: ReturnType<typeof drawnFrom>;
  return {
    field,
    /** Finds out whether to offer it, again only once the canvas changed. */
    async check(): Promise<void> {
      const canvas = drawnFrom();
      if (!canvas || canvas === checked) return;
      checked = canvas;
      // One that can't be made has nothing to trim to, unlike the whole canvas.
      const size = await pictureFor({ type: "png", trimmed: true })
        .then(readPngSize)
        .catch(() => undefined);
      const now = size?.width !== canvas.width || size.height !== canvas.height;
      if (canvas !== checked || now === trims) return;
      trims = now;
      control.element.dispatchEvent(new Event("input", { bubbles: true }));
    },
    dispose() {
      checked = undefined;
    },
  };
}

// Library is offered in a space that has one, and says why while none of them
// can be written to.
function createTargetField(
  start: ExportTarget,
  libraries: "none" | "unwritable" | "writable",
): { element: HTMLElement; value(): ExportTarget } {
  const choice = segmentedField<ExportTarget>(
    "Save to",
    [
      { value: "space", label: "Space", className: "export-to-space" },
      ...(libraries === "none"
        ? []
        : [{ value: "library", label: "Library", className: "export-to-library" } as const]),
      { value: "device", label: "This device", className: "export-to-device" },
    ],
    start,
  );
  if (libraries === "unwritable") choice.setUnavailable("library", "Pragma can't save to any library on this computer");
  choice.element.classList.add("export-target");
  return choice;
}

/** The rooted folder the values name, or undefined for the device. */
const folderOf = ({ target, folder, library }: Record<string, string>): string | undefined =>
  target === "device" ? undefined : target === "library" ? library : folder;

const listed = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");

/** What the confirmation says of the layers left out. */
export function leftOutText(layers: readonly LeftOutLayer[]): string {
  const named = layers.map(({ name, why }) => `"${name}" (${LEFT_OUT_BECAUSE[why]})`);
  return `The export will leave out ${named.length === 1 ? "one layer" : `${named.length} layers`}: ${listed(named)}.`;
}

/** What the confirmation says of the 3D objects whose picture is out of date. */
export function outOfDateText(names: readonly string[]): string {
  const list = listed(names.map((name) => `"${name}"`));
  return names.length === 1
    ? `The picture of ${list} is out of date, and the export shows it as it is.`
    : `The pictures of ${list} are out of date, and the export shows them as they are.`;
}

/** Exports the saved canvas at `path`, or one `layer` of it; the name it was
 * written or downloaded as and where it went, or undefined when the user
 * stopped. */
export async function exportCanvas(
  deps: CanvasExportDeps,
  path: string,
  leftOut: readonly LeftOutLayer[],
  outOfDate: readonly string[] = [],
  layer?: ExportedLayer,
): Promise<{ name: string; target: ExportTarget } | undefined> {
  const dialog = deps.dialog();
  const title = layer ? `Export ${layer.kind === "group" ? "group" : "layer"}` : "Export";
  if (leftOut.length || outOfDate.length) {
    const go = await dialog.confirm({
      title,
      message: [
        ...(leftOut.length ? [leftOutText(leftOut)] : []),
        ...(outOfDate.length ? [outOfDateText(outOfDate)] : []),
      ].join(" "),
      confirmLabel: "Export",
    });
    if (!go) return undefined;
  }
  // It starts beside the canvas, or in the space for one in a library that
  // can't be written to. Each place keeps its own folder, so going from one to
  // another and back loses nothing.
  const libraries = await deps.libraries();
  const writable = libraries.filter((library) => library.writable).map(({ id }) => id);
  const { root } = parseRootedPath(path);
  const home = isLibraryRoot(root) ? root.library : undefined;
  const beside = home !== undefined && writable.includes(home);
  const folders = {
    space: home === undefined ? dirnameOf(path) : "",
    library: beside ? dirnameOf(path) : writable[0] && formatRootedPath({ root: { library: writable[0] }, path: "" }),
  };
  const folderField = (id: string, target: "space" | "library", value: string): FormField => ({
    id,
    label: "Folder",
    labelHidden: true,
    control: createFolderField({ value, roots: () => deps.roots(target), label: "Choose a folder" }),
    when: (values) => values.target === target,
  });
  const pictureFor = keepLastPicture((settings) => deps.fetchPicture(path, settings), deps.drawnFrom);
  const quality = createQualityField(pictureFor);
  const extent = layer && createExtentField(layer, pictureFor, deps.drawnFrom);
  let exported: { name: string; target: ExportTarget } | undefined;
  await dialog.form({
    title,
    fields: [
      {
        id: "name",
        label: "Name",
        value: stripExtension((layer && savedImageName(layer.name, "png")) || basenameOf(path)),
        suffix: (values) => EXPORT_TYPES[typeOf(values)].extension,
      },
      ...(extent ? [extent.field] : []),
      {
        id: "type",
        label: "Format",
        choices: CANVAS_EXPORTS.map((type) => ({ value: type, label: EXPORT_TYPES[type].label })),
        description: descriptionOf,
      },
      depthField("png"),
      depthField("exr"),
      {
        id: "transparency",
        label: "Preserve transparency",
        toggle: true,
        value: "true",
        when: (values) => holdsTransparency(typeOf(values)),
      },
      { id: "quality", control: quality, when: (values) => takesQuality(typeOf(values)) },
      {
        id: "target",
        control: createTargetField(
          beside ? "library" : "space",
          writable.length ? "writable" : libraries.length ? "unwritable" : "none",
        ),
      },
      folderField("folder", "space", folders.space),
      ...(folders.library === undefined ? [] : [folderField("library", "library", folders.library)]),
    ],
    onOpen({ panel }) {
      // Back from the canvas's settings, which may have changed it.
      for (const back of ["pointerenter", "focusin"]) panel.addEventListener(back, () => void extent?.check());
    },
    onChange(values) {
      quality.showSize(takesQuality(typeOf(values)) ? settingsOf(values) : undefined);
      void extent?.check();
    },
    submitLabel: "Export",
    busyLabel: "Exporting…",
    submit: async (values) => {
      const name = frameFileName(values.name, EXPORT_TYPES[typeOf(values)].extension);
      // What the device's own folder holds is for it to look after.
      const folder = folderOf(values);
      const refusal = frameNameRefusal(name, folder === undefined ? [] : await deps.namesIn(folder));
      if (refusal) return refusal;
      let picture: Blob;
      try {
        picture = await pictureFor(settingsOf(values));
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      if (folder === undefined) deps.download(name, picture);
      else await deps.upload(folder, name, picture);
      exported = { name, target: values.target as ExportTarget };
      return undefined;
    },
  });
  quality.dispose();
  extent?.dispose();
  return exported;
}
