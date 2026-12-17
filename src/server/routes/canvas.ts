// A canvas's flattened picture, for its gallery tile and its export: drawn
// on the server and kept in the host's cache (canvasPicture.ts). A read of
// the canvas the user asked for, so a layer in a library located for reading
// is drawn too.
import type { Hono } from "hono";
import type { CanvasFontsResponse, CanvasImagesResponse, CanvasLayersResponse } from "../../protocol/api.ts";
import { isCanvasFile } from "../../protocol/types.ts";
import { canvasLayerReads, canvasPicture, findCanvas, layerFiles, UndrawableCanvas } from "../canvasPicture.ts";
import { formatWithinRoot, resolveRootedPath } from "../rootedFiles.ts";
import { revisionOf } from "../spaceFiles.ts";
import { systemFonts } from "../systemFonts.ts";
import type { RouteContext } from "./shared.ts";

export function mountCanvasRoutes(app: Hono, { spaceRoot, canvasPictures }: RouteContext): void {
  // Where each layer path `src` lands, read from the canvas at `path`, the
  // canvas's own unsaved layers among them: what an open canvas asks again
  // when the space changes, so a replaced image draws anew.
  app.get("/api/canvas/images", (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const canvasPath = formatWithinRoot(resolved, resolved.filePath);
    return c.json<CanvasImagesResponse>(layerFiles(spaceRoot, canvasPath, c.req.queries("src") ?? []));
  });

  // The installed font families a text layer can be set in: those the
  // picture is drawn with, not the browser's, which may list others.
  app.get("/api/canvas/fonts", async (c) => c.json<CanvasFontsResponse>({ families: await systemFonts().families() }));

  // The images the canvas at `path` draws now, each with its scope, which a
  // grant names: what a run asks for before it reads the canvas's picture.
  app.get("/api/canvas/layers", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const found = await findCanvas(spaceRoot, formatWithinRoot(resolved, resolved.filePath), resolved.filePath);
    if (!found) return c.text("This file isn't a canvas", 422);
    return c.json<CanvasLayersResponse>({ layers: canvasLayerReads(spaceRoot, found) });
  });

  // Answers the picture of the canvas and its images as they are now; its
  // ETag is the picture's version, which the canvas's folder listing names.
  app.get("/api/canvas/picture", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const found = await findCanvas(spaceRoot, formatWithinRoot(resolved, resolved.filePath), resolved.filePath);
    if (!found) return c.text("This file isn't a canvas", 422);
    const revision = c.req.query("revision");
    if (revision !== undefined && revision !== revisionOf(found.canvas.html)) return c.text("The canvas changed.", 409);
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
