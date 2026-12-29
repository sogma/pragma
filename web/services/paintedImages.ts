// The pixels of every image painted in this window, by file name, and the
// finished PNG of each picture drawn of a 3D object. A name is
// one version's for good: a stroke makes a new one, and the canvas's text
// names it. So Undo and Redo need only put a text back, and a save sends
// whichever images its text names that the disk doesn't hold.
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { isCanvasFile } from "../../src/protocol/types.ts";
import { postPaintedImage, type putFile } from "../core/apiClient.ts";
import { addedBytes, type PaintedImage } from "../lib/paint.ts";
import { encodePainted } from "../lib/paintedCanvas.ts";
import { randomId } from "../lib/randomId.ts";

// What the versions behind Undo may take together. The oldest go first, and
// the Undo steps that need them with them.
const MAX_BYTES = 512 * 1024 * 1024;
const PAINTED_NAME = /[0-9a-f]{32}\.png/g;

/** A finished PNG, kept as one because nothing paints on it. */
export interface DrawnPicture {
  blob: Blob;
  /** Where the page shows it from until its file is on disk. */
  url: string;
  /** Its side, in pixels. */
  side: number;
  /** It as an element, decoded: a stage that shows this one draws it in the
   * same frame. */
  image: HTMLImageElement;
}

export interface PaintedImages {
  /** The image a layer's `src` names, when it was painted in this window. */
  of(src: string): PaintedImage | undefined;
  /** The picture `src` names, when it was drawn in this window. */
  picture(src: string): DrawnPicture | undefined;
  /** Keeps `image` under a new file name, which it answers. */
  add(image: PaintedImage, before?: PaintedImage): string;
  addPicture(picture: DrawnPicture): string;
  /** The file changed on disk: what is there shows from now on. */
  outdate(src: string): void;
  /** The text the canvas at `path` has now, whose images are kept. */
  use(path: string, text: string): void;
  /** What the canvas's file held when it was read: its images are on disk. */
  loaded(path: string, text: string): void;
  /** Hears each file name whose pixels are gone. */
  onGone(listener: (name: string) => void): () => void;
  /** Sends the images a canvas's save needs ahead of it. */
  withImages(write: typeof putFile): typeof putFile;
}

export interface PaintedImagesDeps {
  encode(image: PaintedImage): Promise<Blob>;
  send: typeof postPaintedImage;
  maxBytes?: number;
}

type Held = { bytes: number; outdated?: true } & (
  | { image: PaintedImage; picture?: undefined }
  | { picture: DrawnPicture; image?: undefined }
);

export function createPaintedImages({ encode, send, maxBytes = MAX_BYTES }: PaintedImagesDeps): PaintedImages {
  // Oldest first.
  const held = new Map<string, Held>();
  const texts = new Map<string, string>();
  // The images each canvas's last save left on disk.
  const written = new Map<string, ReadonlySet<string>>();
  const listeners = new Set<(name: string) => void>();
  let bytes = 0;

  const namesIn = (text: string) => new Set((text.match(PAINTED_NAME) ?? []).filter((name) => held.has(name)));

  function trim(): void {
    if (bytes <= maxBytes) return;
    const used = [...texts.values()];
    for (const name of [...held.keys()]) {
      if (bytes <= maxBytes) return;
      if (used.some((text) => text.includes(name))) continue;
      const gone = held.get(name);
      bytes -= gone?.bytes ?? 0;
      held.delete(name);
      if (gone?.picture) URL.revokeObjectURL(gone.picture.url);
      for (const listener of listeners) listener(name);
    }
  }

  function keep(entry: Held): string {
    const name = `${randomId()}.png`;
    held.set(name, entry);
    bytes += entry.bytes;
    return name;
  }
  function shown(src: string): Held | undefined {
    const found = held.get(basenameOf(src));
    return found?.outdated ? undefined : found;
  }

  return {
    of: (src) => shown(src)?.image,
    picture: (src) => shown(src)?.picture,
    add: (image, before) => keep({ image, bytes: addedBytes(image, before) }),
    addPicture: (picture) => keep({ picture, bytes: picture.blob.size }),
    // Still kept: an Undo can need it after the file is gone.
    outdate(src) {
      const found = held.get(basenameOf(src));
      if (found) found.outdated = true;
    },
    use(path, text) {
      texts.set(path, text);
      trim();
    },
    loaded(path, text) {
      written.set(path, namesIn(text));
    },
    onGone(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    withImages: (write) => async (path, content, baseRevision, source) => {
      // The host brings a restored version's own images back, and holds
      // those of a change it handed over.
      const brings = source?.source === "restored" || source?.operation !== undefined;
      const names = isCanvasFile(path) && !brings ? namesIn(content) : new Set<string>();
      const there = written.get(path);
      const missing = [...names].filter((name) => !there?.has(name));
      for (const name of missing) {
        const entry = held.get(name);
        if (entry) await send(path, name, entry.picture?.blob ?? (await encode(entry.image as PaintedImage)));
      }
      try {
        const reply = await write(
          path,
          content,
          baseRevision,
          missing.length ? { ...source, canvasPixels: [...names] } : source,
        );
        if (isCanvasFile(path)) written.set(path, names);
        return reply;
      } catch (error) {
        // Whatever refused it, the next try sends them all again.
        written.delete(path);
        throw error;
      }
    },
  };
}

/** This window's own. */
export const paintedImages = createPaintedImages({ encode: encodePainted, send: postPaintedImage });
