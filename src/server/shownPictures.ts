// The pictures the assistant may look at because the user has them on screen:
// an image, a canvas as its flattened picture, and a gallery's thumbnails.
// Every assistant looks through here, so a thread in the review sandbox and
// one outside it see the same, by the same rules.
import { APICallError } from "ai";
import { z } from "zod";
import type { CanvasLayerRead, ChatResponse, SpaceTreeNode } from "../protocol/api.ts";
import { parseRootedPath } from "../protocol/rootedPath.ts";
import {
  imageMediaTypeForPath,
  isCanvasFile,
  rasterImageMediaTypeForPath,
  thumbnailKindForPath,
} from "../protocol/types.ts";
import { drawCanvasFor } from "./canvasPicture.ts";
import type { CanvasPictureStore } from "./canvasPictureStore.ts";
import { contentFiles } from "./contentFiles.ts";
import { type InlinePicture, inlinePicture, pictureForModel } from "./imageProcessor.ts";
import { formatWithinRoot, type ResolvedRootedPath } from "./rootedFiles.ts";
import { readRasterImage } from "./spaceFiles.ts";
import { fileVersion, type ThumbnailFacts, type ThumbnailStore, thumbnailMediaType } from "./thumbnailStore.ts";
import { buildTree, filterPrivateNodes, spaceListing } from "./tree.ts";

// How many thumbnails one look at a gallery sends, and one turn at most.
// Each rides along with every later step of the turn, and a provider may
// refuse a request carrying more than 100 images.
export const GALLERY_LOOK_IMAGES = 20;
export const GALLERY_TURN_IMAGES = 40;

// Asks for a thumbnail at low detail, a flat charge per image, of the one
// provider that takes it per image. Another sets a resolution for a whole
// request only, which would blur a full image looked at in the same turn.
export const LOW_DETAIL = { openai: { imageDetail: "low" } };

/** One thing a look names: its line, and its picture when it has one. */
export type LookItem = { text: string; image?: { mediaType: string; data: Uint8Array } };

export const lookInputs = {
  look_at_image: z.strictObject({
    path: z.string().min(1).describe("Path of an image or canvas the user has on screen, as it's named to you"),
  }),
  look_at_gallery: z.strictObject({
    from: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("The position to start from, as the folder's listing numbers its entries; 1 when omitted"),
  }),
};

export function lookAtImageDescription(gallery: boolean): string {
  return (
    "See an image the user has on screen, or a canvas as its flattened picture, by the path it's named by. " +
    "Each call sends you the whole image, so call it only when the answer depends on what the image depicts: " +
    "never for what you're already told, such as its name or folder, nor for a task its content " +
    "doesn't change. You see it for this turn alone: for a later question about what it depicts, " +
    "look again." +
    (gallery ? " Every image in the gallery the user is viewing counts as on screen." : "")
  );
}

export const LOOK_AT_GALLERY_DESCRIPTION =
  "See the images and clips in the gallery the user is viewing, as its thumbnails (at most 512 px), " +
  `${GALLERY_LOOK_IMAGES} at a time in the folder's order, each after its position and path. Call it ` +
  "only when the answer depends on what they depict, and then without asking first. One turn sees at " +
  `most ${GALLERY_TURN_IMAGES}. For one image in full detail, use look_at_image.`;

/** Whether an address names a canvas in the space, which the model is shown
 * as its flattened picture. */
export function isSpaceCanvas(address: string): boolean {
  try {
    const target = parseRootedPath(address);
    return target.root === "space" && isCanvasFile(target.path);
  } catch {
    return false;
  }
}

// A canvas as the model sees it: its flattened picture, drawn only from
// images the assistant may see. A layer from a library `closed` to it refuses
// the whole picture, which would show that library's pixels.
async function canvasForModel(
  spaceRoot: string,
  address: string,
  closed: (address: string) => boolean,
  store: CanvasPictureStore,
): Promise<InlinePicture> {
  const allow = (layer: CanvasLayerRead) => {
    if (closed(layer.path)) throw new Error(`its layer "${layer.name}" draws from a library the assistant can't see`);
  };
  const drawn = await drawCanvasFor(spaceRoot, address, allow, store).catch((error: Error) => {
    throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new Error("it isn't there") : error;
  });
  if (!drawn) throw new Error("this version of Pragma can't read it as a canvas");
  return inlinePicture({ mediaType: "image/png", data: drawn.data });
}

// A folder's entries as the assistant is told them: the folder's own order,
// private files left out. A gallery look numbers them the same way, so a
// position it gives is the one in this listing. A library keeps no order.
export async function folderEntries(rootDir: string, dirPath: string, library = false): Promise<SpaceTreeNode[]> {
  return filterPrivateNodes(
    rootDir,
    await buildTree(dirPath, rootDir, library ? "library" : "space", { depth: 1, ...(library ? {} : spaceListing()) }),
  );
}

/** Leaves out some of a folder's entries, keeping their order. */
export type FolderFilter = (entries: SpaceTreeNode[]) => Promise<SpaceTreeNode[]>;

// A clip's length as the player shows it: 0:05, 1:02:03.
function clipLength(seconds: number): string {
  const whole = Math.round(seconds);
  const pad = (n: number) => String(n).padStart(2, "0");
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60)];
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

function describeThumbnail(kind: "image" | "video", { width, height, duration }: ThumbnailFacts): string {
  return kind === "video" && duration !== undefined
    ? `video, ${width} × ${height}, ${clipLength(duration)}`
    : `${kind}, ${width} × ${height}`;
}

// A look at a space gallery's `entries` from position `from`: the next images
// and clips, each with the thumbnail the gallery made of it, sending at most
// `room`. One with no thumbnail yet is named as not seen, so the model doesn't
// take the gap for the folder's end.
async function lookAtGallery(
  folder: ResolvedRootedPath,
  store: ThumbnailStore,
  entries: readonly SpaceTreeNode[],
  from: number,
  room: number,
): Promise<LookItem[]> {
  const turnLimit =
    `That's the ${GALLERY_TURN_IMAGES} thumbnails one turn may see. Answer from those; the rest can be ` +
    "seen in a later turn.";
  if (room <= 0) return [{ text: turnLimit }];
  const items: LookItem[] = [];
  let walked = 0;
  let sent = 0;
  for (let index = from - 1; index < entries.length; index++) {
    const node = entries[index];
    if (node.type !== "file") continue;
    const file = contentFiles.path(folder.filePath, node.name);
    const named = `${index + 1}. \`${formatWithinRoot(folder, file)}\``;
    const kind = thumbnailKindForPath(node.name);
    if (!kind) {
      if (imageMediaTypeForPath(node.name)) {
        items.push({ text: `${named}: a vector image; read_space_file reads its source.` });
      } else if (isCanvasFile(node.name)) {
        items.push({ text: `${named}: a canvas, not seen here; look_at_image sees its flattened picture.` });
      }
      continue;
    }
    if (sent === room) return [...items, { text: turnLimit }];
    if (walked === GALLERY_LOOK_IMAGES) {
      const next = `More follow: call look_at_gallery with from ${index + 1} for the next ${GALLERY_LOOK_IMAGES}.`;
      return [...items, { text: next }];
    }
    walked++;
    const stats = await contentFiles.stat(file).catch(() => undefined);
    if (!stats) continue;
    const key = { root: folder.rootDir, file, version: fileVersion(stats) };
    const facts = await store.facts(key);
    const data = facts && facts.thumbnail !== false ? await store.read(key) : undefined;
    const mediaType = data && thumbnailMediaType(data);
    if (!facts) {
      items.push({ text: `${named}: ${kind}, not seen: it has no thumbnail until the gallery shows its tile.` });
    } else if (!data || !mediaType) {
      items.push({ text: `${named}: ${describeThumbnail(kind, facts)}, not seen: the browser couldn't draw it.` });
    } else {
      items.push({ text: `${named}: ${describeThumbnail(kind, facts)}`, image: { mediaType, data } });
      sent++;
    }
  }
  return items.length > 0 ? items : [{ text: `There are no images or clips from position ${from} on.` }];
}

/** Whether a file is one a look shows whole: a raster image, or a canvas of
 * the space. A vector image is read as its source, and a library's canvas as
 * its file. */
export function isLookable(address: string): boolean {
  return rasterImageMediaTypeForPath(address) !== undefined || isSpaceCanvas(address);
}

export function pictureName(address: string): string {
  return `${isSpaceCanvas(address) ? "canvas" : "image"} \`${address}\``;
}

/** Why a canvas can't be shown, to end a sentence of the caller's. */
export const unshown = (error: Error) => error.message.replace(/\.$/, "");

/** One turn's looks: the pictures it may be sent, the cap its gallery looks
 * share, and what it was sent, which the user is told under the reply.
 * `closed` says which addresses belong to a library the assistant can't see.
 * Whether a picture is on screen is the caller's to check. */
export function createLooks(
  spaceRoot: string,
  {
    closed,
    thumbnails,
    canvasPictures,
  }: { closed(address: string): boolean; thumbnails?: ThumbnailStore; canvasPictures: CanvasPictureStore },
) {
  const lookedAt: string[] = [];
  let sent: ChatResponse["lookedAtGallery"];
  const canvas = (address: string) => canvasForModel(spaceRoot, address, closed, canvasPictures);
  const add = (address: string) => {
    if (!lookedAt.includes(address)) lookedAt.push(address);
  };
  return {
    add,
    canvas,
    async image(address: string): Promise<InlinePicture> {
      const picture = isSpaceCanvas(address)
        ? await canvas(address).catch((error: Error) => {
            throw new Error(`The canvas \`${address}\` can't be shown: ${unshown(error)}.`);
          })
        : await readRasterImage(spaceRoot, address);
      const image = await pictureForModel(picture);
      add(address);
      return image;
    },
    /** Absent when nothing keeps thumbnails. `listed` drops entries the
     * folder's listing leaves out too, so the two number alike. */
    gallery:
      thumbnails &&
      (async (folder: ResolvedRootedPath, from: number, listed?: FolderFilter): Promise<LookItem[]> => {
        const entries = await folderEntries(folder.rootDir, folder.filePath);
        const items = await lookAtGallery(
          folder,
          thumbnails,
          listed ? await listed(entries) : entries,
          from,
          GALLERY_TURN_IMAGES - (sent?.images ?? 0),
        );
        const images = (sent?.images ?? 0) + items.filter((item) => item.image).length;
        if (images > 0) sent = { folder: formatWithinRoot(folder, folder.filePath), images };
        return items;
      }),
    sent: (): Pick<ChatResponse, "lookedAt" | "lookedAtGallery"> => ({
      lookedAt: lookedAt.length > 0 ? [...lookedAt] : undefined,
      lookedAtGallery: sent,
    }),
  };
}

export type Looks = ReturnType<typeof createLooks>;

// A model that takes no images, or none this large, refuses the request that
// carries one; a rate limit or an outage says nothing about the image.
function refusedRequest(error: unknown): error is APICallError {
  return APICallError.isInstance(error) && [400, 413, 415, 422].includes(error.statusCode ?? 0);
}

/** A turn's failure, naming the pictures it sent when the model refused the
 * request that carried them. */
export function namingPictures(
  error: unknown,
  { lookedAt = [], lookedAtChatImages = [], lookedAtGallery }: Partial<ChatResponse>,
): unknown {
  const images = [...lookedAt, ...lookedAtChatImages];
  if ((images.length === 0 && !lookedAtGallery) || !refusedRequest(error)) return error;
  const named = [
    ...images.map((looked) => `"${looked}"`),
    ...(lookedAtGallery ? [`the thumbnails in "${lookedAtGallery.folder || "."}"`] : []),
  ].join(" and ");
  const which = images.length === 1 && !lookedAtGallery ? "the image" : images.length > 0 ? "the images" : "";
  return new Error(`This model couldn't take ${which ? `${which} ` : ""}${named}: ${error.message}`, { cause: error });
}
