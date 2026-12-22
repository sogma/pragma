import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  findSpaceId,
  loadGlobalConfig,
  resolveProviders,
  saveGlobalConfig,
  suggestsNextPrompt,
} from "../../config/loadConfig.ts";
import { hasAgentModel, isAgentModelId } from "../../protocol/agentSetup.ts";
import {
  besideParam,
  CHAT_MODES,
  type ChatAllowRequestBody,
  type ChatAllowResponse,
  type ChatAttachment,
  type ChatCloseRequestBody,
  type ChatDefault,
  type ChatDeleteRequestBody,
  type ChatFileResponse,
  type ChatImageRequestBody,
  type ChatImageResponse,
  type ChatImageSaveRequestBody,
  type ChatImageSaveResponse,
  type ChatListResponse,
  type ChatLogResponse,
  type ChatNamedResponse,
  type ChatRecordRequestBody,
  type ChatRenameRequestBody,
  type ChatRequestBody,
  type ChatResponse,
  type ChatSettings,
  type ChatSuggestionRequestBody,
  type ChatSuggestionResponse,
  type EffortLevel,
  type ErrorBody,
  isChatAgent,
  isChatCardRows,
  isChatId,
  isChatSentence,
  type SelectedRange,
} from "../../protocol/api.ts";
import { IMAGE_ASPECT_RATIOS } from "../../protocol/aspectRatio.ts";
import {
  CHAT_FILE_KINDS,
  CHAT_PDF_MAX_BYTES,
  chatFileMaxBytes,
  chatPdfTextName,
  isAgentCommand,
  isChatPdf,
} from "../../protocol/chatFiles.ts";
import { uploadedFileName } from "../../protocol/entryName.ts";
import { textCallOf, UnresolvedModelError } from "../../protocol/modelProvider.ts";
import { isHiddenPath } from "../../protocol/relativeReference.ts";
import {
  basenameOf,
  formatRootedPath,
  hasPathScheme,
  isLibraryRoot,
  parseRootedPath,
} from "../../protocol/rootedPath.ts";
import { parseSelectedRange } from "../../protocol/selectedRange.ts";
import { setupNeedOf } from "../../protocol/setupNeed.ts";
import {
  type EditorContext,
  EffortLevelError,
  linksFrom,
  runChat,
  type SelectedFile,
  type TurnCounts,
} from "../chatHandler.ts";
import { ChatImageError, makeChatImage } from "../chatImages.ts";
import { isChatAttachments, isChatImageReferences } from "../chatLog.ts";
import { keepChatPdf, UnreadablePdf } from "../chatPdfs.ts";
import { chatStore, isChatFileName, isChatImageName } from "../chatStore.ts";
import {
  allowInChat,
  ChatBusyError,
  ChatImageSaveError,
  ChatUploadError,
  cancelChatSuggestions,
  chatNamed,
  chatSuggestion,
  closeChat,
  deleteChat,
  keepChatFile,
  listChats,
  openChat,
  readChatImage,
  recordInChat,
  renameChat,
  requireChatAgent,
  runChatTurn,
  saveChatImage,
  titleWith,
} from "../chats.ts";
import { contentFiles } from "../contentFiles.ts";
import { type CallFacts, recordCall, spaceIdOf } from "../generationLog.ts";
import { readLibraries } from "../libraries.ts";
import { distillerOn } from "../readWebpage.ts";
import { PathAccessError, resolveRootedPath, resolveWithinSpace } from "../rootedFiles.ts";
import { type AgentSnapshot, agentSnapshots } from "../workArea/agentImages.ts";
import { createAssistantTurn } from "../workArea/assistantTurn.ts";
import { type ChatActivity, startChatActivity, stopAcpActivity } from "../workArea/chatProgress.ts";
import { openChatSandbox, stageChatImage } from "../workArea/chatSandbox.ts";
import { AgentTurnBusyError } from "../workArea/sandboxStore.ts";
import { WorkAreaError } from "../workArea/spaceFS.ts";
import { address } from "../workArea/spaceSnapshot.ts";
import { chatPicture } from "./chatPicture.ts";
import { mountChatReviewRoutes } from "./chatReview.ts";
import { AgentModelUnavailableError, type Incoming, type RouteContext } from "./shared.ts";

// The range the user has selected, when the editor sent one.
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
  ["canvasPath", "canvas"],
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

// What a turn carries, each entry as it stands on disk, a folder said so by
// the disk rather than the client; or why one can't go. An entry the copilot
// may not see, a hidden one included, is refused as one that isn't there.
//
// Each is rebuilt, so a field left out here never reaches the copilot: a
// picture's regions are copied across, and a folder named like a picture
// drops them. A PDF is read here, before the turn is recorded, and carries
// the name of the file in `chat` that keeps its text.
async function attachedEntries(
  spaceRoot: string,
  chat: string,
  given: readonly ChatAttachment[],
  signal: AbortSignal,
): Promise<ChatAttachment[] | string> {
  const entries: ChatAttachment[] = [];
  for (const each of given) {
    const selected = each.regions ? { regions: each.regions } : {};
    if ("file" in each) {
      if (!isChatFileName(each.file)) return `"${each.file}" isn't a file a chat keeps.`;
      entries.push({ file: each.file, ...selected });
      continue;
    }
    const missing = `"${each.path}" can't be added: it isn't there.`;
    if (isClosedLibraryPath(spaceRoot, each.path)) return missing;
    let found: { filePath: string; path: string; folder: boolean; size: number };
    try {
      const { filePath, rooted } = resolveRootedPath(spaceRoot, each.path, "read");
      const facts = isHiddenPath(rooted.path) ? undefined : contentFiles.statSync(filePath, { throwIfNoEntry: false });
      if (!facts) return missing;
      found = { filePath, path: formatRootedPath(rooted), folder: facts.isDirectory(), size: facts.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof PathAccessError) return missing;
      throw error;
    }
    if (found.folder) {
      entries.push({ path: found.path, folder: true });
    } else if (isChatPdf(found.path)) {
      const name = basenameOf(found.path);
      if (!isChatFileName(chatPdfTextName(name))) return `"${name}" can't be added: its name is too long.`;
      if (found.size > CHAT_PDF_MAX_BYTES) {
        return `"${name}" is over the ${CHAT_PDF_MAX_BYTES / (1024 * 1024)} MB the copilot takes of a PDF.`;
      }
      try {
        const text = await keepChatPdf(spaceRoot, chat, name, await contentFiles.readBytes(found.filePath), signal);
        entries.push({ path: found.path, text });
      } catch (error) {
        if (error instanceof UnreadablePdf) return error.message;
        throw error;
      }
    } else {
      entries.push({ path: found.path, ...selected });
    }
  }
  return entries;
}

// The request's body, or undefined once it passes `max`, a body that claims
// no length included. Past the cap the rest is read and dropped rather than
// the stream cut, which would lose the refusal with the connection.
async function bodyUpTo(request: Request, max: number): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("content-length")) > max) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size <= max) chunks.push(chunk);
  }
  return size > max ? undefined : Buffer.concat(chunks);
}

// A refusal a setting fixes, as JSON with the setting it needs: a key the
// provider refused is the user's to fix, as 401; anything else as 400.
function setupRefusal(c: Context, error: unknown): Response | undefined {
  const need = setupNeedOf(error);
  if (!need) return undefined;
  return c.json<ErrorBody>({ message: (error as Error).message, need }, need.kind === "providerKey" ? 401 : 400);
}

// A copilot turn as the generation log keeps it: how its calls went and what
// they came to. Its words stay in the chat's own log.
async function loggedTurn(
  spaceRoot: string,
  turn: Promise<ChatResponse>,
  counts: () => TurnCounts | undefined,
  origin: { chat: string; scope: string; model: string; effort?: EffortLevel },
): Promise<ChatResponse> {
  const calledAt = Date.now();
  const logged = (facts: Pick<CallFacts, "outcome"> & Partial<CallFacts>) => {
    const counted = counts();
    return recordCall(spaceIdOf(spaceRoot), {
      media: "turn",
      chat: origin.chat,
      scope: origin.scope,
      model: origin.model,
      ...(origin.effort ? { effort: origin.effort } : {}),
      ...(counted
        ? {
            steps: counted.steps,
            usage: { input: counted.input, output: counted.output },
            ...(counted.finish ? { finish: counted.finish } : {}),
          }
        : {}),
      ms: Date.now() - calledAt,
      ...facts,
    });
  };
  let response: ChatResponse;
  try {
    response = await turn;
  } catch (error) {
    await logged({ outcome: "failed", error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
  const unanswered = response.unanswered;
  await logged({
    outcome: unanswered ? "failed" : "answered",
    ...(unanswered ? { error: `No reply: ${unanswered.reason}` } : {}),
  });
  return response;
}

function checkChatRequest(c: Context, action: string, local = true) {
  const url = new URL(c.req.url);
  const origin = c.req.header("origin");
  const site = c.req.header("sec-fetch-site");
  // For a proxied remote host the dispatcher checks the external origin.
  if ((local && origin !== undefined && origin !== url.origin) || site === "cross-site" || site === "same-site")
    return c.text("Cross-origin request blocked", 403);
  if (c.req.header("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return c.text(`${action} requires JSON.`, 415);
  if (url.search) return c.text("Unexpected query parameters.", 400);
}

function acpHost({ claudeCode, codex }: RouteContext, agent: NonNullable<ChatRequestBody["agent"]>) {
  const claudeAgent = claudeCode?.subscription ? "claude-subscription" : "claude-code";
  return agent === "codex" ? codex : agent === claudeAgent ? claudeCode : undefined;
}

const stopRequest = z.strictObject({ chat: z.string().refine(isChatId), turn: z.uuidv4() });

const chatDefault: z.ZodType<ChatDefault> = z.strictObject({
  space: z.string().min(1),
  choice: z.union([
    z.null(),
    z.strictObject({ model: z.string().min(1) }),
    z.strictObject({ agent: z.string().refine(isChatAgent), agentModel: z.string().refine(isAgentModelId).optional() }),
  ]),
});

const hintText = z.string().refine((s) => s.isWellFormed() && !s.includes("\0"));
const editorHint = z
  .strictObject({
    focused: hintText.optional(),
    beside: hintText.optional(),
    selectedFile: hintText.optional(),
    selection: hintText.transform(parseSelectedRange).optional(),
    node: hintText.optional(),
  })
  .optional();

// Editor hints hold coordinates, never document contents. Explicit image
// attachments are snapshots and grant no access to their original files.
async function acpTurn(c: Context, body: ChatRequestBody, routes: RouteContext) {
  if (!isChatAgent(body.agent)) return c.text("Unknown agent.", 400);
  const { spaceRoot, editorSandbox } = routes;
  const label = body.agent === "codex" ? "Codex" : "Claude Code";
  const rejected = checkChatRequest(c, `A ${label} turn`);
  if (rejected) return rejected;
  const { chat, scope, message, mode, agentModel } = body;
  const editor = editorHint.safeParse(body.editor);
  if (
    Object.keys(body).some(
      (key) => !["agent", "agentModel", "agentImages", "chat", "scope", "message", "mode", "editor"].includes(key),
    ) ||
    (agentModel !== undefined && !isAgentModelId(agentModel)) ||
    !editor.success ||
    !mode ||
    !CHAT_MODES.includes(mode) ||
    !message.trim() ||
    !message.isWellFormed() ||
    message.includes("\0") ||
    hasPathScheme(scope) ||
    !scope.isWellFormed() ||
    address(scope) !== scope
  )
    return c.text(`A ${label} turn takes a thread, a space folder, a mode and a text message.`, 400);
  const host = acpHost(routes, body.agent);
  if (!editorSandbox || !host?.available(spaceRoot, editorSandbox))
    return c.text(`${label} is unavailable in this space.`, 403);
  if (agentModel && !host.modelList) return c.text(`${label} does not offer model selection.`, 400);
  const events = await chatStore().read(editorSandbox.spaceId, chat);
  if (events?.length) requireChatAgent(events, editorSandbox.sandboxId, body.agent);
  const controller = new AbortController();
  const signal = AbortSignal.any([c.req.raw.signal, controller.signal]);
  let images: AgentSnapshot[] | undefined;
  if (body.agentImages !== undefined) {
    if (isAgentCommand(message))
      return c.json({ message: "Remove the images before sending an agent command.", imageRejected: true }, 400);
    try {
      images = await agentSnapshots(body.agentImages, signal);
    } catch (error) {
      if (error instanceof WorkAreaError) return c.json({ message: error.message, imageRejected: true }, 400);
      throw error;
    }
  }
  try {
    signal.throwIfAborted();
    const input = {
      chat,
      scope,
      message,
      mode,
      agentModel,
      images,
      editor: editor.data,
      stop: () => controller.abort(),
    };
    const result = await host.run(spaceRoot, editorSandbox, input, signal);
    return c.json<ChatResponse>(result);
  } catch (error) {
    // Other conflicts can follow a paid prompt. Only a rejected start
    // tells the composer that this text is still an unsent draft.
    if (error instanceof AgentTurnBusyError || error instanceof ChatBusyError)
      return c.json({ message: error.message, threadBusy: true }, 409);
    if (error instanceof AgentModelUnavailableError)
      return c.json({ message: error.message, modelUnavailable: true }, 409);
    if (error instanceof ChatUploadError) return c.json({ message: error.message, imageRejected: true }, 500);
    throw error;
  }
}

export function mountAssistantRoutes(app: Hono, routes: RouteContext): void {
  const { spaceRoot, contextSources, thumbnails, canvasPictures, editorSandbox } = routes;
  const sandboxId = editorSandbox?.sandboxId;
  if (editorSandbox) mountChatReviewRoutes(app, spaceRoot, editorSandbox);
  if (editorSandbox && (routes.claudeCode || routes.codex)) {
    app.get("/api/chat/picture", async (c) => {
      const agent = c.req.query("agent");
      if (!isChatAgent(agent) || !acpHost(routes, agent)?.available(spaceRoot, editorSandbox))
        return c.text("This agent is unavailable.", 403);
      return chatPicture(c, spaceRoot, editorSandbox, agent, canvasPictures);
    });
    app.post("/api/chats/stop", async (c) => {
      const rejected = checkChatRequest(c, "Stopping a turn");
      if (rejected) return rejected;
      const parsed = stopRequest.safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success) return c.text("Stop needs a thread and a turn ID.", 400);
      const stopped = stopAcpActivity(
        spaceRoot,
        editorSandbox,
        parsed.data,
        (agent) => !!acpHost(routes, agent)?.available(spaceRoot, editorSandbox),
      );
      return stopped ? c.body(null, 204) : c.text("This turn can no longer be stopped.", 409);
    });
  }
  app.all("/api/chat", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    try {
      const body = await c.req.json<ChatRequestBody>().catch(() => undefined);
      if (!body || !isChatId(body.chat)) return c.text("A turn names its chat by id.", 400);
      if (typeof body.scope !== "string" || typeof body.message !== "string") {
        return c.text("A turn names its scope and its message.", 400);
      }
      if (body.agent !== undefined || c.req.query("agent") !== undefined) return await acpTurn(c, body, routes);
      if (body.agentModel !== undefined) return c.text("Choose an agent for that model.", 400);
      if (body.agentImages !== undefined) return c.text("Choose an agent for these images.", 400);
      const context = parseEditorContext(spaceRoot, (name) => c.req.query(name));
      const beside = parseEditorContext(spaceRoot, (name) => c.req.query(besideParam(name)));
      // Same precedence as every generation call: the chat panel's own pick,
      // else the default and its effort. With neither, the turn is refused,
      // never guessed.
      const { model, effort } = textCallOf(body.model || undefined, body.effort);
      if (body.mode !== undefined && !CHAT_MODES.includes(body.mode)) {
        return c.text(`Unknown copilot mode "${body.mode}".`, 400);
      }
      if (body.attached !== undefined && !isChatAttachments(body.attached)) {
        return c.text("Each thing a turn carries is a path or a file the chat keeps.", 400);
      }
      if (editorSandbox && body.attached?.length)
        return c.text("A sandbox turn can read space documents by path. Remove the attachments to continue.", 400);
      const attached = await attachedEntries(spaceRoot, body.chat, body.attached ?? [], c.req.raw.signal);
      if (typeof attached === "string") return c.text(attached, 400);
      const selected = parseSelectedFile(spaceRoot, (name) => c.req.query(name));
      // Read only for a history naming a saved copy, since each read looks
      // through the space for its scopes.
      let links: ReturnType<typeof linksFrom> | undefined;
      const linkTo = (rootedPath: string) => {
        links ??= linksFrom(spaceRoot);
        return links(rootedPath);
      };
      let activity: ChatActivity | undefined;
      const result = await runChatTurn(
        spaceRoot,
        { ...body, attached },
        async ({ history, images, addedPictures, fileText, pages, scope, allowed }) => {
          const managed = editorSandbox ? await openChatSandbox(spaceRoot, editorSandbox, body.chat) : undefined;
          activity = startChatActivity(spaceRoot, editorSandbox, body.chat, c.req.raw.signal);
          let counts: TurnCounts | undefined;
          const turn = runChat(spaceRoot, context, history, body.message, model, {
            ...(managed && {
              sandbox: createAssistantTurn(managed.backend, managed.thread, c.req.raw.signal, managed.grants, activity),
            }),
            activity,
            effort,
            mode: body.mode,
            scope,
            allowed,
            beside: beside.view === "none" ? undefined : beside,
            selected,
            chatImages: images,
            addedPictures,
            attached,
            fileText,
            ...(model && { pages: { ...pages, distill: distillerOn(model, { spaceRoot, chat: body.chat, scope }) } }),
            contextSources,
            thumbnails,
            canvasPictures,
            counted: (given) => {
              counts = given;
            },
          });
          return model === undefined
            ? turn
            : loggedTurn(spaceRoot, turn, () => counts, { chat: body.chat, scope, model, effort });
        },
        { title: titleWith(model), linkTo, suggestionModel: model, sandboxId },
      ).finally(() => activity?.finish());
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
    const { id, card, prompt, model, aspectRatio, resolution, references } =
      (await c.req.json()) as Incoming<ChatImageRequestBody>;
    if (!isChatId(id) || typeof card !== "string" || !card) return c.text("An image names its chat and card.", 400);
    if (typeof prompt !== "string" || !prompt.trim()) return c.text("An image needs a prompt.", 400);
    if (model !== undefined && typeof model !== "string") return c.text("model must be a string", 400);
    if (aspectRatio !== undefined && !IMAGE_ASPECT_RATIOS.some((ratio) => ratio === aspectRatio)) {
      return c.text(`Unknown aspect ratio "${String(aspectRatio)}".`, 400);
    }
    if (resolution !== undefined && typeof resolution !== "string") return c.text("resolution must be a string", 400);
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
          ...(resolution && { resolution }),
          ...(references?.length && { references }),
        },
        c.req.raw.signal,
        { sandboxId },
      );
      return c.json<ChatImageResponse>(made);
    } catch (error) {
      const setup = setupRefusal(c, error);
      if (setup) return setup;
      if (error instanceof ChatImageError) return c.text(error.message, error.status);
      throw error;
    }
  });

  // A file the user drops or pastes into the composer, kept with the chat
  // as the turn that carries it is sent, a PDF as its text. The extension
  // decides, as an upload to the space's does, and the bytes are never
  // sniffed.
  app.post("/api/chats/files", async (c) => {
    const id = c.req.query("id");
    if (editorSandbox) return c.text("Sandbox turns take space documents by path.", 400);
    const name = uploadedFileName(c.req.query("name") ?? "");
    if (!isChatId(id)) return c.text("A file names its chat.", 400);
    const pdf = isChatPdf(name);
    if (!isChatFileName(pdf ? chatPdfTextName(name) : name))
      return c.text(`The copilot takes ${CHAT_FILE_KINDS}.`, 415);
    const max = chatFileMaxBytes(name);
    const data = await bodyUpTo(c.req.raw, max);
    if (!data) return c.text(`The copilot takes at most ${max / (1024 * 1024)} MB of such a file.`, 413);
    if (data.length === 0) return c.text("Empty file", 400);
    if (!pdf) return c.json<ChatFileResponse>({ name: await keepChatFile(spaceRoot, id, name, data) });
    try {
      return c.json<ChatFileResponse>({ name: await keepChatPdf(spaceRoot, id, name, data, c.req.raw.signal) });
    } catch (error) {
      if (error instanceof UnreadablePdf) return c.text(error.message, 422);
      throw error;
    }
  });

  // A name is never reused within its chat, nor a chat's id, so a copy the
  // browser keeps stays right. Its length is said outright, so a HEAD, which
  // answers through this route with no body, still gives an image's size.
  app.get("/api/chats/images", async (c) => {
    const id = c.req.query("id");
    const name = c.req.query("name");
    const image =
      isChatId(id) && isChatImageName(name) ? await readChatImage(spaceRoot, id, name, sandboxId) : undefined;
    if (!image) return c.text("No such image", 404);
    return c.body(new Uint8Array(image.data), 200, {
      "content-type": image.mediaType,
      "content-length": String(image.data.length),
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox",
    });
  });

  app.post("/api/chats/images/save", async (c) => {
    const { id, image, folder } = (await c.req.json()) as Incoming<ChatImageSaveRequestBody>;
    if (!isChatId(id) || !isChatFileName(image) || typeof folder !== "string") {
      return c.text("A copy names its chat, its file and the folder it goes to.", 400);
    }
    try {
      if (editorSandbox) {
        const path = await stageChatImage(spaceRoot, editorSandbox, { id, image, folder });
        return c.json<ChatImageSaveResponse>({ path, pending: true });
      }
      const saved = await saveChatImage(spaceRoot, { id, image, folder });
      return saved === undefined ? c.text("No such image", 404) : c.json<ChatImageSaveResponse>({ path: saved });
    } catch (error) {
      if (error instanceof ChatImageSaveError || error instanceof PathAccessError) {
        return c.text(error.message, error.status);
      }
      throw error;
    }
  });

  app.get("/api/chats", async (c) => c.json<ChatListResponse>({ chats: await listChats(spaceRoot, sandboxId) }));

  app.get("/api/chats/open", async (c) => {
    const id = c.req.query("id");
    const chat = isChatId(id) ? await openChat(spaceRoot, id, editorSandbox) : undefined;
    return chat ? c.json<ChatLogResponse>(chat) : c.text("No such chat", 404);
  });

  // Answers once the model has named the chat after its first reply, so the
  // page can read the list again for its title.
  app.get("/api/chats/named", async (c) => {
    const id = c.req.query("id");
    if (!isChatId(id)) return c.text("A chat is waited on by id.", 400);
    return c.json<ChatNamedResponse>({ waited: await chatNamed(spaceRoot, id, sandboxId) });
  });

  app.post("/api/chats/suggest", async (c) => {
    const body = await c.req.json<Incoming<ChatSuggestionRequestBody>>().catch(() => null);
    if (!isChatId(body?.id) || typeof body.suggestionId !== "string" || !body.suggestionId) {
      return c.text("A suggestion needs its chat and reply.", 400);
    }
    const { id, suggestionId } = body;
    const suggestion = await chatSuggestion(spaceRoot, { id, suggestionId }, c.req.raw.signal, sandboxId);
    return c.json<ChatSuggestionResponse>({ suggestion });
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
    return (await recordInChat(spaceRoot, body, sandboxId)) ? c.body(null, 204) : c.text("No such chat", 404);
  });

  app.post("/api/chats/rename", async (c) => {
    const body = (await c.req.json()) as ChatRenameRequestBody;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!isChatId(body.id) || !title) return c.text("A chat is renamed by id, to a title with words in it.", 400);
    return (await renameChat(spaceRoot, body.id, title, sandboxId)) ? c.body(null, 204) : c.text("No such chat", 404);
  });

  app.all("/api/models/chat-default", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const rejected = checkChatRequest(c, "Setting the default chat model", routes.ownMachine);
    if (rejected) return rejected;
    const parsed = chatDefault.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ message: "Choose a chat model for this space." }, 400);
    const { space, choice } = parsed.data;
    const config = loadGlobalConfig();
    const record = config.spaces?.[space];
    if (!record || findSpaceId(config, spaceRoot) !== space)
      return c.json({ message: "The space changed. Reopen Settings." }, 409);
    if (choice && "agent" in choice) {
      const host = acpHost(routes, choice.agent);
      if (editorSandbox?.spaceId !== space || !host?.available(spaceRoot, editorSandbox))
        return c.json({ message: "This provider is unavailable in this space." }, 403);
      if (choice.agentModel && !hasAgentModel(host.modelList?.(), choice.agentModel))
        return c.json({ message: "Choose an enabled model or refresh the provider’s models." }, 409);
    } else if (choice) {
      const listed = resolveProviders(config).some((p) =>
        p.textModels.some((model) => `${p.id}/${model}` === choice.model),
      );
      if (!listed) return c.json({ message: "Choose an enabled text model." }, 400);
    }
    saveGlobalConfig({
      ...config,
      spaces: { ...config.spaces, [space]: { ...record, defaultChatModel: choice ?? undefined } },
    });
    return c.body(null, 204);
  });

  app.all("/api/chats/settings", async (c) => {
    if (c.req.method === "GET") {
      return c.json<ChatSettings>({ promptSuggestions: suggestsNextPrompt(loadGlobalConfig()) });
    }
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = await c.req.json<Incoming<ChatSettings>>().catch(() => null);
    if (typeof body?.promptSuggestions !== "boolean") return c.text("promptSuggestions must be true or false", 400);
    saveGlobalConfig({ ...loadGlobalConfig(), promptSuggestions: body.promptSuggestions ? undefined : false });
    if (!body.promptSuggestions) cancelChatSuggestions();
    return c.body(null, 204);
  });

  // Only the page reaches this, never the copilot's tools nor an agent's
  // token, so what a chat may change is the user's word alone.
  app.post("/api/chats/allow", async (c) => {
    const body = (await c.req.json()) as Incoming<ChatAllowRequestBody>;
    if (!isChatId(body.id) || typeof body.folder !== "string" || typeof body.allow !== "boolean") {
      return c.text("An allowance names its chat, a folder and whether it's given.", 400);
    }
    try {
      const allowed = await allowInChat(spaceRoot, { id: body.id, folder: body.folder, allow: body.allow }, sandboxId);
      return allowed ? c.json<ChatAllowResponse>({ allowed }) : c.text("No such chat", 404);
    } catch (error) {
      if (error instanceof PathAccessError) return c.text(error.message, error.status);
      throw error;
    }
  });

  app.post("/api/chats/close", async (c) => {
    const body = (await c.req.json()) as Incoming<ChatCloseRequestBody>;
    if (!isChatId(body.id) || typeof body.closed !== "boolean") {
      return c.text("A chat is closed or reopened by id.", 400);
    }
    return (await closeChat(spaceRoot, body.id, body.closed, sandboxId))
      ? c.body(null, 204)
      : c.text("No such chat", 404);
  });

  app.post("/api/chats/delete", async (c) => {
    const body = (await c.req.json()) as ChatDeleteRequestBody;
    if (!isChatId(body.id)) return c.text("A chat is deleted by id.", 400);
    await deleteChat(spaceRoot, body.id, sandboxId);
    return c.body(null, 204);
  });
}
