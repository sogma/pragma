// A file the page holds, handed to the device it is open on.
import { el } from "./dom.ts";

// The address is let go only once the download has surely started: some
// browsers read it after the click returns, and save nothing if it is gone.
const HOLD_MS = 60_000;

/** Downloads `file` as `name`: into the browser's downloads, or where the
 * user picks in the desktop app's Save dialog. Nothing says whether it was
 * saved. */
export function downloadFile(name: string, file: Blob): void {
  const url = URL.createObjectURL(file);
  const link = el("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), HOLD_MS);
}
