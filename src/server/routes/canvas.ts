// A canvas's flattened picture, for its gallery tile and its export: drawn
// on the server and kept in the host's cache (canvasPicture.ts). A read of
// the canvas the user asked for, so a layer in a library located for reading
// is drawn too.
import type { Hono } from "hono";
import { isCanvasFile } from "../../protocol/types.ts";
import { canvasPicture, findCanvas, UndrawableCanvas } from "../canvasPicture.ts";
import { formatWithinRoot, resolveRootedPath } from "../rootedFiles.ts";
import type { RouteContext } from "./shared.ts";

export function mountCanvasRoutes(app: Hono, { spaceRoot, canvasPictures }: RouteContext): void {
  // Answers the picture of the canvas and its images as they are now; its
  // ETag is the picture's version, which the canvas's folder listing names.
  app.get("/api/canvas/picture", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const found = await findCanvas(spaceRoot, formatWithinRoot(resolved, resolved.filePath), resolved.filePath);
    if (!found) return c.text("This file isn't a canvas", 422);
    const etag = `"${found.version}"`;
    const headers = { etag, "cache-control": "no-cache", "content-security-policy": "sandbox" };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    try {
      const data = await canvasPicture(found, resolved.rootDir, resolved.filePath, canvasPictures);
      return c.body(Buffer.from(data), 200, { ...headers, "content-type": "image/png" });
    } catch (error) {
      if (error instanceof UndrawableCanvas) return c.text(error.message, 422);
      throw error;
    }
  });
}
