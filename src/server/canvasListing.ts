// A canvas as a listing names it: its picture's version, its size, and the
// tile copy the host holds, which a folder's listing and the space's recent
// canvases both give.
import type { FolderEntry, RecentCanvas } from "../protocol/api.ts";
import { isCanvasFile } from "../protocol/types.ts";
import { findCanvas } from "./canvasPicture.ts";
import type { CanvasCopyStores } from "./canvasPictureStore.ts";
import { contentFiles } from "./contentFiles.ts";
import { presetPaths } from "./presets.ts";
import { walkSpace } from "./spaceWalk.ts";

const RECENT = 20;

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

/** The space's canvases edited last, newest first. A preset is no document
 * of the space's, so one in a folder of them is left out. */
export async function recentCanvases(spaceRoot: string, copies: CanvasCopyStores): Promise<RecentCanvas[]> {
  const isPreset = presetPaths(spaceRoot);
  const { files } = await walkSpace(spaceRoot, "skip");
  const dated = await Promise.all(
    files
      .filter((path) => isCanvasFile(path) && !isPreset(path))
      .map(async (path) => {
        const file = contentFiles.path(spaceRoot, path);
        const stats = await contentFiles.stat(file).catch(() => undefined);
        return stats ? [{ path, file, edited: stats.mtime }] : [];
      }),
  );
  const newest = dated
    .flat()
    .sort((a, b) => b.edited.getTime() - a.edited.getTime() || (a.path < b.path ? -1 : 1))
    .slice(0, RECENT);
  return Promise.all(
    newest.map(async ({ path, file, edited }) => ({
      path,
      modified: edited.toISOString(),
      ...(await canvasFacts(spaceRoot, path, { rootDir: spaceRoot, file }, copies)),
    })),
  );
}
