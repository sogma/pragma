import type { Context } from "hono";
import { isThreadId, type ThreadSummary } from "../../protocol/api.ts";
import { CHAT_IMAGE_MAX_BYTES } from "../../protocol/chatFiles.ts";
import { isHiddenPath } from "../../protocol/relativeReference.ts";
import { isWithinAddress } from "../../protocol/rootedPath.ts";
import { isCanvasFile, rasterImageMediaTypeForPath } from "../../protocol/types.ts";
import { drawCanvasFor } from "../canvasPicture.ts";
import type { CanvasPictureStore } from "../canvasPictureStore.ts";
import { PrivateDocumentError, readRasterImageWithin } from "../spaceFiles.ts";
import { threadStore } from "../threadStore.ts";
import { requireChatAgent } from "../threads.ts";
import type { EditorSandbox } from "../workArea/editorSandbox.ts";
import { address, check } from "../workArea/spaceSnapshot.ts";
import { scopeFolder, threadReadFolders } from "../workArea/threadSandbox.ts";

// The editor can preview private canvases. Prepare the snapshot separately
// through the model reader, checking each drawn asset before rendering.
export async function chatPicture(
  c: Context,
  root: string,
  sandbox: EditorSandbox,
  agent: NonNullable<ThreadSummary["agent"]>,
  pictures: CanvasPictureStore,
) {
  const site = c.req.header("sec-fetch-site");
  const origin = c.req.header("origin");
  if ((site && site !== "same-origin") || (origin && origin !== new URL(c.req.url).origin))
    return c.text("Cross-origin request blocked", 403);
  const { thread, scope, path } = c.req.query();
  if (!isThreadId(thread) || scope === undefined || !path || address(path) !== path || address(scope) !== scope)
    return c.text("A picture needs a thread, a folder and a path.", 400);
  const events = await threadStore().read(sandbox.spaceId, thread);
  if (events?.length) requireChatAgent(events, sandbox.sandboxId, agent);
  const folders = events?.length ? threadReadFolders(root, events) : [scopeFolder(root, scope)];
  const authorize = (entry: string) => {
    const target = address(entry);
    check(
      !isHiddenPath(target) && folders.some((folder) => isWithinAddress(folder, target)),
      "denied",
      "This thread can't read the picture or one of its layers.",
    );
  };
  authorize(path);
  const missing = () => c.text("This picture is unavailable to the assistant.", 404);
  const tooLarge = () => c.text(`Attach an image up to ${CHAT_IMAGE_MAX_BYTES / (1024 * 1024)} MB.`, 413);
  let picture: { mediaType: string; data: Uint8Array };
  if (isCanvasFile(path)) {
    const drawn = await drawCanvasFor(root, path, (layer) => authorize(layer.path), pictures).catch((error) => {
      if (error instanceof PrivateDocumentError) return undefined;
      throw error;
    });
    if (!drawn) return missing();
    if (drawn.data.byteLength > CHAT_IMAGE_MAX_BYTES) return tooLarge();
    picture = { mediaType: "image/png", data: drawn.data };
  } else {
    if (!rasterImageMediaTypeForPath(path)) return c.text("Attach a raster image or a canvas.", 415);
    const image = await readRasterImageWithin(root, path, CHAT_IMAGE_MAX_BYTES, CHAT_IMAGE_MAX_BYTES);
    if (typeof image === "string") return tooLarge();
    picture = image;
  }
  return c.body(Buffer.from(picture.data), 200, {
    "content-type": picture.mediaType,
    "cache-control": "no-store",
    "content-security-policy": "sandbox",
    "x-content-type-options": "nosniff",
  });
}
