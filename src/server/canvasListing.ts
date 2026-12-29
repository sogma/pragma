// A canvas as a listing names it: its picture's version, its size, and the
// tile copy the host holds, which a folder's listing and the space's recent
// canvases both give.
import type { FolderEntry, RecentCanvas } from "../protocol/api.ts";
import { isCanvasFile } from "../protocol/types.ts";
import { findCanvas } from "./canvasPicture.ts";
import type { CanvasCopyStores } from "./canvasPictureStore.ts";
import { recentFiles } from "./recentFiles.ts";

/** What the canvas at the rooted path `canvasPath`, stored at `file` under
 * `rootDir`, lists its picture by. Nothing for one that can't be read, which
 * lists as a file of no kind does. */
export async function canvasFacts(
  spaceRoot: string,
  canvasPath: string,
  { rootDir, file }: { rootDir: string; file: string },
  copies: CanvasCopyStores,
): Promise<Pick<FolderEntry, "canvasPicture" | "canvasTile" | "width" | "height">> {
  const found = await findCanvas(spaceRoot, canvasPath, file).catch(() => undefined);
  if (!found) return {};
  const { version, canvas } = found;
  const tile = await copies.tile.held({ root: rootDir, file, version });
  return {
    canvasPicture: version,
    width: canvas.width,
    height: canvas.height,
    ...(tile ? { canvasTile: { version: tile.version, ...tile.facts } } : {}),
  };
}

/** The space's canvases edited last, newest first. */
export async function recentCanvases(spaceRoot: string, copies: CanvasCopyStores): Promise<RecentCanvas[]> {
  const newest = await recentFiles(spaceRoot, isCanvasFile);
  return Promise.all(
    newest.map(async ({ path, file, stats }) => ({
      path,
      modified: stats.mtime.toISOString(),
      ...(await canvasFacts(spaceRoot, path, { rootDir: spaceRoot, file }, copies)),
    })),
  );
}
