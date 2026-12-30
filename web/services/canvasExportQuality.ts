// The Export dialog's quality: a slider over the size of the file it makes.
// The size is read off the file itself, which the dialog then writes, so what
// it says is what the user gets.
import { type CanvasExportSettings, canvasExportQuery, EXPORT_QUALITY } from "../../src/protocol/canvasExports.ts";
import { el, formatFileSize } from "../lib/dom.ts";
import { createSliderRow } from "../lib/sliderRow.ts";

type MakePicture = (settings: CanvasExportSettings) => Promise<Blob>;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `make`, asked once for equal settings in a row while `drawnFrom` stays the
 * same. A picture that couldn't be made is asked for again. */
export function keepLastPicture(make: MakePicture, drawnFrom: () => unknown): MakePicture {
  let last: { query: string; from: unknown; picture: Promise<Blob> } | undefined;
  return (settings) => {
    const query = canvasExportQuery(settings);
    const from = drawnFrom();
    if (last?.query === query && last.from === from) return last.picture;
    const asked = { query, from, picture: make(settings) };
    last = asked;
    asked.picture.catch(() => {
      if (last === asked) last = undefined;
    });
    return asked.picture;
  };
}

// How long a value stands before its file is made.
const SETTLE_MS = 200;

export interface QualityField {
  element: HTMLElement;
  value(): string;
  /** Shows the size of the file `settings` make, or nothing for a type
   * without a quality. */
  showSize(settings: CanvasExportSettings | undefined): void;
  dispose(): void;
}

export function createQualityField(make: MakePicture): QualityField {
  let quality: number = EXPORT_QUALITY.start;
  let applied = quality;
  const element = el("div", "export-quality");
  const changed = () => element.dispatchEvent(new Event("input", { bubbles: true }));
  const row = createSliderRow({
    filled: true,
    label: "Quality",
    min: EXPORT_QUALITY.min,
    max: EXPORT_QUALITY.max,
    reset: EXPORT_QUALITY.start,
    unit: "",
    // The slider's own `input` tells the form.
    preview: (value) => {
      quality = value;
    },
    change: (value) => {
      quality = applied = value;
      changed();
    },
    cancel: () => {
      quality = applied;
      changed();
    },
  });
  row.show(quality);
  const size = el("p", "caption export-size");
  size.setAttribute("role", "status");
  element.append(row.element, size);

  let wanted: CanvasExportSettings | undefined;
  let shown: string | undefined;
  let timer = 0;
  let due = false;
  let making = false;

  const busy = (on: boolean) => size.setAttribute("aria-busy", String(on));

  // One file is made at a time, however fast the slider moves: the host
  // finishes each it starts, and only the last is of use.
  async function measure(): Promise<void> {
    if (making || !due || !wanted) return;
    due = false;
    making = true;
    const asked = canvasExportQuery(wanted);
    let text: string;
    let failed = false;
    try {
      text = `File size: ${formatFileSize((await make(wanted)).size)}`;
    } catch (error) {
      text = reasonOf(error);
      failed = true;
    }
    making = false;
    if (wanted && canvasExportQuery(wanted) === asked) {
      size.textContent = text;
      shown = failed ? undefined : asked;
      busy(false);
    }
    void measure();
  }

  return {
    element,
    value: () => String(quality),
    showSize(settings) {
      const query = settings && canvasExportQuery(settings);
      if (query === (wanted && canvasExportQuery(wanted))) return;
      wanted = settings;
      window.clearTimeout(timer);
      due = false;
      if (!settings || query === shown) {
        busy(false);
        return;
      }
      if (!size.textContent) size.textContent = "File size: …";
      busy(true);
      timer = window.setTimeout(() => {
        due = true;
        void measure();
      }, SETTLE_MS);
    },
    dispose() {
      window.clearTimeout(timer);
      wanted = undefined;
    },
  };
}
