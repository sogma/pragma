// The space's trash: what Delete moved into `.trash/`, listed, moved back out
// or removed for good, and whether Delete offers the trash at all. Entries are
// named bare, never as a rooted path — the rooted resolver refuses every
// hidden segment for a write, and only the space's own trash is reachable
// here, never a library's.
import type { Hono } from "hono";
import { loadGlobalConfig, saveGlobalConfig } from "../../config/loadConfig.ts";
import type {
  DeleteFromTrashRequestBody,
  MoveFromTrashRequestBody,
  MoveFromTrashResponse,
  TrashFileResponse,
  TrashResponse,
  TrashSettings,
} from "../../protocol/api.ts";
import { parseTableFile } from "../../protocol/tableFile.ts";
import {
  documentLockFor,
  documentTypeFor,
  emptyTable,
  isFountainFile,
  isMarkdownFile,
  isTableFile,
  mediaTypeForPath,
} from "../../protocol/types.ts";
import { restoreCanvas } from "../canvasTrash.ts";
import { contentFiles } from "../contentFiles.ts";
import { formatWithinRoot, isSpaceTarget, resolveRootedPath } from "../rootedFiles.ts";
import { trashedSkill } from "../skills.ts";
import {
  deleteFromTrash,
  emptyTrash,
  isTrashedCanvas,
  listTrash,
  moveFromTrash,
  revisionOf,
  trashEntryPath,
} from "../spaceFiles.ts";
import { writeKeptEntries } from "../workArea/editorSandbox.ts";
import { answerPixelFormat, answerVideoFormat, serveRawFile } from "./file.ts";
import type { RouteContext } from "./shared.ts";

export function mountTrashRoutes(app: Hono, { spaceRoot, editorSandbox }: RouteContext): void {
  // Install-global, not per space: it decides what happens to the host's
  // files, so every browser on the host offers the same.
  app.all("/api/trash-settings", async (c) => {
    if (c.req.method === "GET") {
      return c.json<TrashSettings>({ moveToTrash: loadGlobalConfig().moveToTrash !== false });
    }
    if (c.req.method !== "POST") return c.body(null, 405);
    const { moveToTrash } = (await c.req.json()) as Partial<TrashSettings>;
    if (typeof moveToTrash !== "boolean") return c.text("moveToTrash must be true or false", 400);
    saveGlobalConfig({ ...loadGlobalConfig(), moveToTrash: moveToTrash ? undefined : false });
    return c.body(null, 204);
  });

  app.all("/api/space/trash", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const entries = await listTrash(spaceRoot);
    const marked = await Promise.all(
      entries.map(async (entry) => {
        const skill = await trashedSkill(spaceRoot, entry);
        return skill ? { ...entry, skill } : entry;
      }),
    );
    return c.json<TrashResponse>({ entries: marked });
  });

  // A preview's reads, of a file the listing shows and never a link, are the
  // file routes' own. Nothing here notes the text as known or keeps a
  // version, since nothing ever saves it back.
  async function trashedFile(name: string): Promise<string | undefined> {
    const filePath = trashEntryPath(spaceRoot, name);
    return (await contentFiles.lstat(filePath)).isFile() ? filePath : undefined;
  }
  const notAFile = (name: string) => `"${name}" is not a file`;

  // The kinds a link's preview draws.
  app.all("/api/space/trash/file", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const name = c.req.query("name") ?? "";
    const filePath = await trashedFile(name);
    if (!filePath) return c.text(notAFile(name), 400);
    if (!isMarkdownFile(filePath) && !isFountainFile(filePath) && !isTableFile(filePath)) {
      return c.text("Only a note, a Table or a screenplay shows from the trash", 400);
    }
    const bytes = await contentFiles.readBytes(filePath);
    const text = bytes.toString("utf8");
    const base = { path: name, revision: revisionOf(bytes) };
    if (isTableFile(filePath)) {
      const parsed = parseTableFile(text);
      const table = parsed ?? emptyTable();
      const locked = documentLockFor(parsed);
      return c.json<TrashFileResponse>({
        kind: "table",
        ...base,
        version: table.version,
        name: table.name,
        metadata: table.metadata,
        columns: table.columns,
        rows: table.rows,
        layout: table.layout,
        ...(table.rowHeight === undefined ? {} : { rowHeight: table.rowHeight }),
        ...(table.card ? { card: table.card } : {}),
        ...(table.smallCard ? { smallCard: table.smallCard } : {}),
        toolkits: [],
        ...(locked ? { locked } : {}),
      });
    }
    return c.json<TrashFileResponse>({
      kind: "text",
      ...base,
      content: text,
      documentType: documentTypeFor(filePath),
      toolkits: [],
      classLinks: [],
      fields: [],
    });
  });

  // A picture's, a clip's or a PDF's bytes, as the raw-file route serves
  // them, ranges included.
  app.all("/api/space/trash/raw", async (c) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return c.body(null, 405);
    const name = c.req.query("name") ?? "";
    const filePath = await trashedFile(name);
    if (!filePath) return c.text(notAFile(name), 400);
    if (!mediaTypeForPath(filePath)) return c.text("Only a picture, a video or a PDF shows from the trash", 400);
    return serveRawFile(c, filePath);
  });

  app.get("/api/space/trash/pixel-format", async (c) => {
    const name = c.req.query("name") ?? "";
    const filePath = await trashedFile(name);
    return filePath ? answerPixelFormat(c, filePath) : c.text(notAFile(name), 400);
  });

  app.get("/api/space/trash/video-format", async (c) => {
    const name = c.req.query("name") ?? "";
    const filePath = await trashedFile(name);
    return filePath ? answerVideoFormat(c, filePath) : c.text(notAFile(name), 400);
  });

  app.all("/api/space/trash/delete", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json()) as DeleteFromTrashRequestBody;
    await deleteFromTrash(spaceRoot, body.name);
    return c.body(null, 204);
  });

  // The destination resolves through the doorway, as any write's does. A
  // library is refused, as the tree's move refuses one: a move stays inside
  // one root.
  app.all("/api/space/trash/move", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json()) as Partial<MoveFromTrashRequestBody>;
    if (typeof body.dir !== "string") return c.text("dir must be a folder of the space", 400);
    const destination = resolveRootedPath(spaceRoot, body.dir, "write");
    if (!isSpaceTarget(destination)) return c.text("The trash moves only into the space", 400);
    const landed = await writeKeptEntries(editorSandbox, [destination.rooted.path], () => {
      const source = trashEntryPath(spaceRoot, body.name);
      return isTrashedCanvas(source)
        ? restoreCanvas(source, destination)
        : moveFromTrash(spaceRoot, body.name, destination.filePath);
    });
    return c.json<MoveFromTrashResponse>({ path: formatWithinRoot(destination, landed) });
  });

  app.all("/api/space/trash/empty", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    await emptyTrash(spaceRoot);
    return c.body(null, 204);
  });
}
