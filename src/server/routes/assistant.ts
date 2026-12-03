import type { Context, Hono } from "hono";
import {
  besideParam,
  CHAT_MODES,
  type ChatDeleteRequestBody,
  type ChatImageRequestBody,
  type ChatImageResponse,
  type ChatImageSaveRequestBody,
  type ChatImageSaveResponse,
  type ChatListResponse,
  type ChatLogResponse,
  type ChatRecordRequestBody,
  type ChatRenameRequestBody,
  type ChatRequestBody,
  type ChatResponse,
  type ErrorBody,
  type FindContextRequestBody,
  type FindContextResponse,
  isChatCardRows,
  isChatId,
  isChatSentence,
  type SelectedRange,
} from "../../protocol/api.ts";
import { IMAGE_ASPECT_RATIOS } from "../../protocol/aspectRatio.ts";
import { defaultTextModel, UnresolvedModelError } from "../../protocol/modelProvider.ts";
import { formatRootedPath, hasPathScheme, isLibraryRoot, parseRootedPath } from "../../protocol/rootedPath.ts";
import { parseSelectedRange } from "../../protocol/selectedRange.ts";
import { setupNeedOf } from "../../protocol/setupNeed.ts";
import { type EditorContext, EffortLevelError, linksFrom, runChat, type SelectedFile } from "../chatHandler.ts";
import { ChatImageError, makeChatImage } from "../chatImages.ts";
import { isChatImageReferences } from "../chatLog.ts";
import { isChatImageName } from "../chatStore.ts";
import {
  ChatBusyError,
  ChatImageSaveError,
  deleteChat,
  listChats,
  openChat,
  readChatImage,
  recordInChat,
  renameChat,
  runChatTurn,
  saveChatImage,
  titleWith,
} from "../chats.ts";
import { runFindContext } from "../findContextHandler.ts";
import { readLibraries } from "../libraries.ts";
import { PathAccessError, resolveRootedPath } from "../rootedFiles.ts";
import { resolveWithinSpace } from "../spaceFiles.ts";
import type { Incoming, RouteContext } from "./shared.ts";

// The range the writer has selected, when the editor sent one.
// Dropped rather than rejected when it doesn't parse: the selection is a
// hint about the open document, and no hint is worth failing a turn over.
function parseSelection(value: string | undefined): SelectedRange | undefined {
  return value === undefined ? undefined : parseSelectedRange(value);
}

// Each non-document view's own query parameter, in the order they're tried.
const FILE_VIEW_PARAMS = [
  ["imagePath", "image"],
  ["videoPath", "video"],
  ["pdfPath", "pdf"],
  ["appletPath", "applet"],
  ["flowPath", "flow"],
  ["tablePath", "table"],
] as const;

// Whether a path names a file of a library the copilot may not read, or one
// that doesn't parse. Such a library puts nothing of its own on screen, its
// images included: None means none.
function isClosedLibraryPath(spaceRoot: string, named: string): boolean {
  let root: ReturnType<typeof parseRootedPath>["root"];
  try {
    ({ root } = parseRootedPath(named));
  } catch {
    return true;
  }
  if (!isLibraryRoot(root)) return false;
  const library = readLibraries(spaceRoot).find((entry) => entry.id === root.library);
  return library === undefined || library.copilot === "none";
}

// A path the editor sent, against whichever root it names, as its pane
// resolves it, with the address the copilot names it by. One that isn't
// there to see, a hidden one included, leaves the copilot nothing on screen
// rather than failing the chat.
function shownFile(spaceRoot: string, named: string): { filePath: string; path: string } | undefined {
  if (isClosedLibraryPath(spaceRoot, named)) return undefined;
  try {
    const { filePath, rooted } = resolveRootedPath(spaceRoot, named, "read");
    return { filePath, path: formatRootedPath(rooted) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof PathAccessError) return undefined;
    throw error;
  }
}

// The file the focused pane points at, resolved as an open file's path is. A
// hint, as a selection is, so one that doesn't resolve is dropped rather than
// failing the turn.
function parseSelectedFile(spaceRoot: string, query: (name: string) => string | undefined): SelectedFile | undefined {
  const named = query("selectedFile");
  if (!named) return undefined;
  try {
    const shown = shownFile(spaceRoot, named);
    return shown && { ...shown, previewing: query("previewing") === "1" };
  } catch {
    return undefined;
  }
}

// The editor pane shows one thing at a time, so every view's own parameter
// wins over `path`, which may be a stale one left over from whatever was
// open before. A request naming none is a turn with no file open — sent,
// never refused, so the chat answers whatever the editor is showing. A
// library's file counts only in a library the copilot may read.
function parseEditorContext(spaceRoot: string, query: (name: string) => string | undefined): EditorContext {
  const folderPath = query("folderPath");
  if (folderPath !== undefined) {
    if (!folderPath || !hasPathScheme(folderPath)) {
      return { view: "folder", dirPath: resolveWithinSpace(spaceRoot, folderPath || ".") };
    }
    const shown = shownFile(spaceRoot, folderPath);
    return shown ? { view: "folder", dirPath: shown.filePath, path: shown.path } : { view: "none" };
  }
  for (const [param, view] of FILE_VIEW_PARAMS) {
    const named = query(param);
    if (!named) continue;
    if (view !== "image" && !hasPathScheme(named)) {
      const filePath = resolveWithinSpace(spaceRoot, named);
      if (view === "flow") return { view, filePath, node: query("node") || undefined };
      return { view, filePath };
    }
    const shown = shownFile(spaceRoot, named);
    if (!shown) return { view: "none" };
    if (view === "flow") return { view, ...shown, node: query("node") || undefined };
    return { view, ...shown };
  }
  const named = query("path");
  if (!named) return { view: "none" };
  const selection = parseSelection(query("selection"));
  if (!hasPathScheme(named)) return { view: "document", filePath: resolveWithinSpace(spaceRoot, named), selection };
  const shown = shownFile(spaceRoot, named);
  return shown ? { view: "document", ...shown, selection } : { view: "none" };
}

// A refusal a setting fixes, as JSON with the setting it needs: a key the
// provider refused is the person's to fix, as 401; anything else as 400.
function setupRefusal(c: Context, error: unknown): Response | undefined {
  const need = setupNeedOf(error);
  if (!need) return undefined;
  return c.json<ErrorBody>({ message: (error as Error).message, need }, need.kind === "providerKey" ? 401 : 400);
}

export function mountAssistantRoutes(app: Hono, { spaceRoot, contextSources, thumbnails }: RouteContext): void {
  app.all("/api/find-context", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);

    const body = (await c.req.json()) as FindContextRequestBody;
    const result = await runFindContext(spaceRoot, relativePath, body.query);
    return c.json<FindContextResponse>(result);
  });

  app.all("/api/chat", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    try {
      const context = parseEditorContext(spaceRoot, (name) => c.req.query(name));
      const beside = parseEditorContext(spaceRoot, (name) => c.req.query(besideParam(name)));
      const body = (await c.req.json()) as ChatRequestBody;
      if (!isChatId(body.chat)) return c.text("A turn names its chat by id.", 400);
      if (typeof body.scope !== "string" || typeof body.message !== "string") {
        return c.text("A turn names its scope and its message.", 400);
      }
      // Same precedence as every generation call: the chat panel's own pick,
      // else the default. With neither, the turn is refused, never guessed.
      const model = body.model || defaultTextModel();
      if (body.mode !== undefined && !CHAT_MODES.includes(body.mode)) {
        return c.text(`Unknown copilot mode "${body.mode}".`, 400);
      }
      const selected = parseSelectedFile(spaceRoot, (name) => c.req.query(name));
      // Read only for a history naming a saved copy, since each read looks
      // through the space for its scopes.
      let links: ReturnType<typeof linksFrom> | undefined;
      const linkTo = (rootedPath: string) => {
        links ??= linksFrom(spaceRoot);
        return links(rootedPath);
      };
      const result = await runChatTurn(
        spaceRoot,
        body,
        ({ history, images, scope }) =>
          runChat(spaceRoot, context, history, body.message, model, {
            effort: body.effort,
            mode: body.mode,
            scope,
            beside: beside.view === "none" ? undefined : beside,
            selected,
            chatImages: images,
            contextSources,
            thumbnails,
          }),
        { title: titleWith(model), linkTo },
      );
      return c.json<ChatResponse>(result);
    } catch (error) {
      const setup = setupRefusal(c, error);
      if (setup) return setup;
      if (error instanceof UnresolvedModelError) return c.text(error.message, 400);
      if (error instanceof EffortLevelError) return c.text(error.message, 400);
      if (error instanceof ChatBusyError) return c.text(error.message, 409);
      throw error;
    }
  });

  // A card's Generate: waits for the image, which a closed window's request
  // stops waiting for, never making.
  app.post("/api/chats/images", async (c) => {
    const { id, card, prompt, model, aspectRatio, references } = (await c.req.json()) as Incoming<ChatImageRequestBody>;
    if (!isChatId(id) || typeof card !== "string" || !card) return c.text("An image names its chat and card.", 400);
    if (typeof prompt !== "string" || !prompt.trim()) return c.text("An image needs a prompt.", 400);
    if (model !== undefined && typeof model !== "string") return c.text("model must be a string", 400);
    if (aspectRatio !== undefined && !IMAGE_ASPECT_RATIOS.some((ratio) => ratio === aspectRatio)) {
      return c.text(`Unknown aspect ratio "${String(aspectRatio)}".`, 400);
    }
    if (references !== undefined && !isChatImageReferences(references)) {
      return c.text("Each reference is a path or a chat's image, under a pin of its own.", 400);
    }
    try {
      const made = await makeChatImage(
        spaceRoot,
        {
          id,
          card,
          prompt: prompt.trim(),
          model,
          aspectRatio: aspectRatio as string | undefined,
          ...(references?.length && { references }),
        },
        c.req.raw.signal,
      );
      return c.json<ChatImageResponse>(made);
    } catch (error) {
      const setup = setupRefusal(c, error);
      if (setup) return setup;
      if (error instanceof ChatImageError) return c.text(error.message, error.status);
      throw error;
    }
  });

  // A name is never reused within its chat, nor a chat's id, so a copy the
  // browser keeps stays right.
  app.get("/api/chats/images", async (c) => {
    const id = c.req.query("id");
    const name = c.req.query("name");
    const image = isChatId(id) && isChatImageName(name) ? await readChatImage(spaceRoot, id, name) : undefined;
    if (!image) return c.text("No such image", 404);
    return c.body(new Uint8Array(image.data), 200, {
      "content-type": image.mediaType,
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox",
    });
  });

  app.post("/api/chats/images/save", async (c) => {
    const { id, image, folder } = (await c.req.json()) as Incoming<ChatImageSaveRequestBody>;
    if (!isChatId(id) || !isChatImageName(image) || typeof folder !== "string") {
      return c.text("A copy names its chat, its image and the folder it goes to.", 400);
    }
    try {
      const saved = await saveChatImage(spaceRoot, { id, image, folder });
      return saved === undefined ? c.text("No such image", 404) : c.json<ChatImageSaveResponse>({ path: saved });
    } catch (error) {
      if (error instanceof ChatImageSaveError || error instanceof PathAccessError) {
        return c.text(error.message, error.status);
      }
      throw error;
    }
  });

  app.get("/api/chats", async (c) => c.json<ChatListResponse>({ chats: await listChats(spaceRoot) }));

  app.get("/api/chats/open", async (c) => {
    const id = c.req.query("id");
    const chat = isChatId(id) ? await openChat(spaceRoot, id) : undefined;
    return chat ? c.json<ChatLogResponse>(chat) : c.text("No such chat", 404);
  });

  app.post("/api/chats/record", async (c) => {
    const body = (await c.req.json()) as ChatRecordRequestBody;
    const { card, note } = body;
    const cardOk =
      card === undefined ||
      (typeof card?.id === "string" &&
        card.id !== "" &&
        isChatSentence(card.text) &&
        (card.rows === undefined || isChatCardRows(card.rows)));
    if (!isChatId(body.id) || !cardOk || (note !== undefined && typeof note !== "string")) {
      return c.text("A record names its chat and holds a card or a note.", 400);
    }
    return (await recordInChat(spaceRoot, body)) ? c.body(null, 204) : c.text("No such chat", 404);
  });

  app.post("/api/chats/rename", async (c) => {
    const body = (await c.req.json()) as ChatRenameRequestBody;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!isChatId(body.id) || !title) return c.text("A chat is renamed by id, to a title with words in it.", 400);
    return (await renameChat(spaceRoot, body.id, title)) ? c.body(null, 204) : c.text("No such chat", 404);
  });

  app.post("/api/chats/delete", async (c) => {
    const body = (await c.req.json()) as ChatDeleteRequestBody;
    if (!isChatId(body.id)) return c.text("A chat is deleted by id.", 400);
    await deleteChat(spaceRoot, body.id);
    return c.body(null, 204);
  });
}
