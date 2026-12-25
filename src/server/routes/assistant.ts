import type { Context, Hono } from "hono";
import { z } from "zod";
import { loadGlobalConfig, saveGlobalConfig, suggestsNextPrompt } from "../../config/loadConfig.ts";
import { isAgentModelId, isAgentModelRef } from "../../protocol/agentSetup.ts";
import {
  besideParam,
  CHAT_MODES,
  type ChatAttachment,
  type ChatFileResponse,
  type ChatImageRequestBody,
  type ChatImageResponse,
  type ChatImageSaveRequestBody,
  type ChatImageSaveResponse,
  type ChatRequestBody,
  type ChatResponse,
  type ChatSettings,
  type ChatSuggestionRequestBody,
  type ChatSuggestionResponse,
  type EffortLevel,
  type ErrorBody,
  isChatAgent,
  isChatCardRows,
  isChatSentence,
  isPageId,
  isThreadId,
  isTurnId,
  type SelectedRange,
  type ThreadAllowRequestBody,
  type ThreadAllowResponse,
  type ThreadCloseRequestBody,
  type ThreadDeleteRequestBody,
  type ThreadListResponse,
  type ThreadLogResponse,
  type ThreadNamedResponse,
  type ThreadPinRequestBody,
  type ThreadRecordRequestBody,
  type ThreadRenameRequestBody,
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
import { basenameOf, formatRootedPath, hasPathScheme } from "../../protocol/rootedPath.ts";
import { parseSelectedRange } from "../../protocol/selectedRange.ts";
import { setupNeedOf } from "../../protocol/setupNeed.ts";
import { sumUsage, type TokenUsage, usageOf, withUsage } from "../../protocol/tokenUsage.ts";
import { linksFrom } from "../assistantReading.ts";
import {
  type EditorContext,
  EffortLevelError,
  type OpenTab,
  runChat,
  type SelectedFile,
  type TurnCounts,
} from "../chatHandler.ts";
import { ChatImageError, makeChatImage } from "../chatImages.ts";
import { keepChatPdf, UnreadablePdf } from "../chatPdfs.ts";
import { contentFiles } from "../contentFiles.ts";
import { type CallFacts, recordCall, spaceIdOf } from "../generationLog.ts";
import { isClosedLibraryPath } from "../libraries.ts";
import { distillerOn } from "../readWebpage.ts";
import { PathAccessError, resolveRootedPath, resolveWithinSpace } from "../rootedFiles.ts";
import { isChatAttachments, isChatImageReferences } from "../threadLog.ts";
import { isChatFileName, isChatImageName, threadStore } from "../threadStore.ts";
import {
  allowInThread,
  ChatImageSaveError,
  ChatUploadError,
  cancelChatSuggestions,
  chatSuggestion,
  closeThread,
  deleteThread,
  keepChatFile,
  listThreads,
  newTurnId,
  openThread,
  pinThread,
  readChatImage,
  recordInThread,
  renameThread,
  requireChatAgent,
  runChatTurn,
  saveChatImage,
  ThreadBusyError,
  TurnSentError,
  TurnStoppedError,
  threadNamed,
  titleWith,
  UnfinishedReplyError,
} from "../threads.ts";
import { type AgentSnapshot, agentSnapshots } from "../workArea/agentImages.ts";
import { createAssistantTurn } from "../workArea/assistantTurn.ts";
import { type ChatActivity, startChatActivity, stopChatTurn } from "../workArea/chatProgress.ts";
import { documentWriter } from "../workArea/directWrites.ts";
import { AgentTurnBusyError } from "../workArea/sandboxStore.ts";
import { openScreen } from "../workArea/screen.ts";
import { WorkAreaError } from "../workArea/spaceFS.ts";
import { address } from "../workArea/spaceSnapshot.ts";
import { openThreadSandbox, stageChatImage } from "../workArea/threadSandbox.ts";
import { chatPicture } from "./chatPicture.ts";
import { AgentModelUnavailableError, acpHost, checkAgentRequest, type Incoming, type RouteContext } from "./shared.ts";
import { mountThreadReviewRoutes } from "./threadReview.ts";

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
  ["audioPath", "audio"],
  ["lutPath", "lut"],
  ["pdfPath", "pdf"],
  ["appletPath", "applet"],
  ["flowPath", "flow"],
  ["tablePath", "table"],
  ["classPath", "class"],
  ["canvasPath", "canvas"],
] as const;

// A path the editor sent, against whichever root it names, as its pane
// resolves it, with the address the assistant names it by. One that isn't
// there to see, a hidden one included, leaves the assistant nothing on screen
// rather than failing the thread.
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

// Each tab named costs a look at its file, to leave a private one out.
const TABS_CHECKED = 200;

// The tabs open behind those on screen: hints, so one that doesn't resolve is
// dropped rather than failing the turn.
function parseOpenTabs(spaceRoot: string, named: unknown): OpenTab[] {
  if (!Array.isArray(named)) return [];
  return named.slice(0, TABS_CHECKED).flatMap((tab) => {
    if (typeof tab !== "string") return [];
    try {
      return shownFile(spaceRoot, tab) ?? [];
    } catch {
      return [];
    }
  });
}

// The editor pane shows one thing at a time, so every view's own parameter
// wins over `path`, which may be a stale one left over from whatever was
// open before. A request naming none is a turn with no file open — sent,
// never refused, so the thread answers whatever the editor is showing. A
// library's file counts only in a library the assistant may read.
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
// the disk rather than the client; or why one can't go. An entry the assistant
// may not see, a hidden one included, is refused as one that isn't there.
//
// Each is rebuilt, so a field left out here never reaches the assistant: a
// picture's regions are copied across, and a folder named like a picture
// drops them. A PDF is read here, before the turn is recorded, and carries
// the name of the file in `thread` that keeps its text.
async function attachedEntries(
  spaceRoot: string,
  thread: string,
  given: readonly ChatAttachment[],
  signal: AbortSignal,
  sandboxId: string | undefined,
): Promise<ChatAttachment[] | string> {
  const entries: ChatAttachment[] = [];
  for (const each of given) {
    const selected = each.regions ? { regions: each.regions } : {};
    if ("file" in each) {
      if (!isChatFileName(each.file)) return `"${each.file}" isn't a file a thread keeps.`;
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
        return `"${name}" is over the ${CHAT_PDF_MAX_BYTES / (1024 * 1024)} MB the assistant takes of a PDF.`;
      }
      try {
        const bytes = await contentFiles.readBytes(found.filePath);
        const text = await keepChatPdf(spaceRoot, thread, name, bytes, signal, sandboxId);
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
  return c.json<ErrorBody>(
    { message: (error as Error).message, need, usage: usageOf(error) },
    need.kind === "providerKey" ? 401 : 400,
  );
}

// An assistant turn as the generation log keeps it: how its calls went and what
// they came to. Its words stay in the thread's own log.
async function loggedTurn(
  spaceRoot: string,
  turn: Promise<ChatResponse>,
  counts: () => TurnCounts | undefined,
  pageCalls: readonly (TokenUsage | undefined)[],
  origin: { thread: string; scope: string; model: string; effort?: EffortLevel },
): Promise<ChatResponse> {
  const calledAt = Date.now();
  const logged = (facts: Pick<CallFacts, "outcome"> & Partial<CallFacts>) => {
    const counted = counts();
    return recordCall(spaceIdOf(spaceRoot), {
      media: "turn",
      thread: origin.thread,
      scope: origin.scope,
      model: origin.model,
      ...(origin.effort ? { effort: origin.effort } : {}),
      ...counted,
      ms: Date.now() - calledAt,
      ...facts,
    });
  };
  let response: ChatResponse;
  try {
    response = await turn;
  } catch (error) {
    await logged({ outcome: "failed", error: error instanceof Error ? error.message : String(error) });
    if (error instanceof Error) withUsage(error, sumUsage([counts()?.usage, ...pageCalls]));
    throw error;
  }
  const unanswered = response.unanswered;
  await logged({
    outcome: unanswered ? "failed" : "answered",
    ...(unanswered ? { error: `No reply: ${unanswered.reason}` } : {}),
  });
  // Page summaries have separate log entries. The reply includes their cost
  // once, alongside the steps that asked for them.
  const usage = sumUsage([response.usage, ...pageCalls]);
  return usage ? { ...response, usage } : response;
}

const stopRequest = z.strictObject({ thread: z.string().refine(isThreadId), turn: z.string().refine(isTurnId) });

const hintText = z.string().refine((s) => s.isWellFormed() && !s.includes("\0"));
const editorHint = z
  .strictObject({
    focused: hintText.optional(),
    beside: hintText.optional(),
    selectedFile: hintText.optional(),
    selection: hintText.transform(parseSelectedRange).optional(),
    node: hintText.optional(),
    tabs: z
      .array(hintText)
      .transform((tabs) => tabs.slice(0, TABS_CHECKED))
      .optional(),
  })
  .optional();

// Editor hints hold coordinates, never document contents. Explicit image
// attachments are snapshots and grant no access to their original files.
async function acpTurn(c: Context, body: ChatRequestBody, routes: RouteContext) {
  if (!isChatAgent(body.agent)) return c.text("Unknown agent.", 400);
  const { spaceRoot, editorSandbox, thumbnails, canvasPictures } = routes;
  const label = body.agent === "antigravity" ? "Antigravity" : body.agent === "codex" ? "Codex" : "Claude Code";
  const turnLabel = body.agent === "antigravity" ? "An Antigravity turn" : `A ${label} turn`;
  const rejected = checkAgentRequest(c, turnLabel);
  if (rejected) return rejected;
  const { thread, turn, page, scope, message, mode, agentModel } = body;
  const editor = editorHint.safeParse(body.editor);
  if (
    Object.keys(body).some(
      (key) =>
        ![
          "agent",
          "agentModel",
          "agentImages",
          "thread",
          "turn",
          "page",
          "scope",
          "message",
          "mode",
          "editor",
        ].includes(key),
    ) ||
    (agentModel !== undefined && !isAgentModelId(agentModel)) ||
    !editor.success ||
    (turn !== undefined && !isTurnId(turn)) ||
    (page !== undefined && !isPageId(page)) ||
    !mode ||
    !CHAT_MODES.includes(mode) ||
    !message.trim() ||
    !message.isWellFormed() ||
    message.includes("\0") ||
    hasPathScheme(scope) ||
    !scope.isWellFormed() ||
    address(scope) !== scope
  )
    return c.text(`${turnLabel} takes a thread, a space folder, a mode and a text message.`, 400);
  const host = acpHost(routes, body.agent);
  if (!editorSandbox || !host?.available(spaceRoot, editorSandbox))
    return c.text(`${label} is unavailable in this space.`, 403);
  if (agentModel && !host.modelList) return c.text(`${label} does not offer model selection.`, 400);
  const events = await threadStore().read(editorSandbox.spaceId, thread);
  if (events?.length) requireChatAgent(events, editorSandbox.sandboxId, body.agent);
  const controller = new AbortController();
  const signal = AbortSignal.any([c.req.raw.signal, controller.signal]);
  let images: AgentSnapshot[] | undefined;
  if (body.agentImages !== undefined) {
    if (isAgentCommand(message))
      return c.json({ message: "Remove the images before sending an agent command.", imageRejected: true }, 400);
    try {
      images = await agentSnapshots(body.agentImages, signal, body.agent);
    } catch (error) {
      if (error instanceof WorkAreaError) return c.json({ message: error.message, imageRejected: true }, 400);
      throw error;
    }
  }
  try {
    signal.throwIfAborted();
    const input = {
      thread,
      turn,
      page,
      scope,
      message,
      mode,
      agentModel,
      images,
      editor: editor.data,
      pictures: { thumbnails, canvasPictures },
      stop: () => controller.abort(),
    };
    const result = await host.run(spaceRoot, editorSandbox, input, signal);
    return c.json<ChatResponse>(result);
  } catch (error) {
    // Other conflicts can follow a paid prompt. Only a rejected start
    // tells the composer that this text is still an unsent draft.
    if (error instanceof AgentTurnBusyError || error instanceof ThreadBusyError)
      return c.json({ message: error.message, threadBusy: true }, 409);
    if (error instanceof AgentModelUnavailableError)
      return c.json({ message: error.message, modelUnavailable: true }, 409);
    if (error instanceof TurnSentError) return c.json({ message: error.message }, 409);
    if (error instanceof ChatUploadError) return c.json({ message: error.message, imageRejected: true }, 500);
    if (error instanceof UnfinishedReplyError && error.reply)
      return c.json({ message: error.message, reply: error.reply }, 409);
    throw error;
  }
}

export function mountAssistantRoutes(app: Hono, routes: RouteContext): void {
  const { spaceRoot, contextSources, thumbnails, canvasPictures, editorSandbox } = routes;
  const sandboxId = editorSandbox?.sandboxId;
  if (editorSandbox) mountThreadReviewRoutes(app, spaceRoot, editorSandbox);
  if (editorSandbox && (routes.claudeCode || routes.codex || routes.antigravity)) {
    app.get("/api/chat/picture", async (c) => {
      const agent = c.req.query("agent");
      if (!isChatAgent(agent) || !acpHost(routes, agent)?.available(spaceRoot, editorSandbox))
        return c.text("This agent is unavailable.", 403);
      return chatPicture(c, spaceRoot, editorSandbox, agent, canvasPictures);
    });
  }
  app.post("/api/threads/stop", async (c) => {
    // A remote host's own address can be https in front of plain HTTP, which
    // only the check every request passes knows.
    const rejected = routes.ownMachine ? checkAgentRequest(c, "Stopping a turn") : undefined;
    if (rejected) return rejected;
    const parsed = stopRequest.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.text("Stop needs a thread and a turn ID.", 400);
    const stopped = stopChatTurn(
      spaceRoot,
      editorSandbox,
      parsed.data,
      (agent) => !!editorSandbox && !!acpHost(routes, agent)?.available(spaceRoot, editorSandbox),
    );
    return stopped ? c.body(null, 204) : c.text("This turn can no longer be stopped.", 409);
  });
  app.all("/api/chat", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    try {
      const body = await c.req.json<ChatRequestBody>().catch(() => undefined);
      if (!body || !isThreadId(body.thread)) return c.text("A turn names its thread by id.", 400);
      if (typeof body.scope !== "string" || typeof body.message !== "string") {
        return c.text("A turn names its scope and its message.", 400);
      }
      if (body.turn !== undefined && !isTurnId(body.turn)) return c.text("A turn's id is 32 hex digits.", 400);
      if (body.page !== undefined && !isPageId(body.page)) return c.text("A window's id is 32 hex digits.", 400);
      const turn = body.turn ?? newTurnId();
      if (body.agent !== undefined || c.req.query("agent") !== undefined) return await acpTurn(c, body, routes);
      if (body.agentModel !== undefined) return c.text("Choose an agent for that model.", 400);
      if (body.agentImages !== undefined) return c.text("Choose an agent for these images.", 400);
      const context = parseEditorContext(spaceRoot, (name) => c.req.query(name));
      const beside = parseEditorContext(spaceRoot, (name) => c.req.query(besideParam(name)));
      // Same precedence as every generation call: the chat panel's own pick,
      // else the default and its effort. With neither, the turn is refused,
      // never guessed.
      const { model, effort } = textCallOf(body.model || undefined, body.effort);
      if (isAgentModelRef(model))
        return c.text(
          "Choose a built-in model for this thread or start a new thread with the connected provider.",
          400,
        );
      if (body.mode !== undefined && !CHAT_MODES.includes(body.mode)) {
        return c.text(`Unknown assistant mode "${body.mode}".`, 400);
      }
      if (body.attached !== undefined && !isChatAttachments(body.attached)) {
        return c.text("Each thing a turn carries is a path or a file the thread keeps.", 400);
      }
      // An entry that waits for review is there to attach.
      const attach = () => attachedEntries(spaceRoot, body.thread, body.attached ?? [], c.req.raw.signal, sandboxId);
      const attached = await (editorSandbox ? editorSandbox.assistantViewing(attach) : attach());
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
      // Losing the page ends a turn in the sandbox alone. Stop ends either.
      const stopping = new AbortController();
      const signal = AbortSignal.any([c.req.raw.signal, stopping.signal]);
      const answer = () =>
        runChatTurn(
          spaceRoot,
          { ...body, turn, attached },
          async ({ history, noteStarts, images, addedPictures, attachmentNames, fileText, pages, scope, allowed }) => {
            const managed = editorSandbox ? await openThreadSandbox(spaceRoot, editorSandbox, body.thread) : undefined;
            const place = { thread: body.thread, turn };
            activity = startChatActivity(spaceRoot, editorSandbox, place, signal, undefined, () =>
              stopping.abort(new TurnStoppedError()),
            );
            let counts: TurnCounts | undefined;
            const pageCalls: (TokenUsage | undefined)[] = [];
            const answering = runChat(spaceRoot, context, history, body.message, model, {
              ...(managed &&
                editorSandbox && {
                  sandbox: createAssistantTurn({
                    backend: managed.backend,
                    thread: managed.thread,
                    turn,
                    signal,
                    grants: managed.grants,
                    viewing: editorSandbox.assistantViewing,
                    open: (editor) => openScreen(spaceRoot, editorSandbox, editor, { thumbnails, canvasPictures }),
                    write: documentWriter({
                      root: spaceRoot,
                      panes: editorSandbox.panes,
                      backend: managed.backend,
                      thread: managed.thread,
                      turn,
                      signal,
                      page: body.page,
                      model,
                    }),
                    activity,
                  }),
                }),
              activity,
              signal: stopping.signal,
              effort,
              mode: body.mode,
              scope,
              allowed,
              beside: beside.view === "none" ? undefined : beside,
              selected,
              tabs: parseOpenTabs(spaceRoot, body.tabs),
              chatImages: images,
              addedPictures,
              noteStarts,
              attachmentNames,
              attached,
              fileText,
              ...(model && {
                pages: {
                  ...pages,
                  distill: distillerOn(model, { spaceRoot, thread: body.thread, scope }, pageCalls),
                },
              }),
              contextSources,
              thumbnails,
              canvasPictures,
              counted: (given) => {
                counts = given;
              },
            });
            try {
              return await (model === undefined
                ? answering
                : loggedTurn(spaceRoot, answering, () => counts, pageCalls, {
                    thread: body.thread,
                    scope,
                    model,
                    effort,
                  }));
            } catch (error) {
              // A provider or a tool words a stop in its own way.
              if (stopping.signal.aborted) throw withUsage(new TurnStoppedError(), usageOf(error));
              throw error;
            } finally {
              activity.settle();
            }
          },
          { title: titleWith(model), linkTo, suggestionModel: model, sandboxId },
        );
      // The lease keeps a Keep or a Discard, from any window, out of a turn that
      // is still editing. A tool of the turn takes the space lock itself, so the
      // turn can't hold that one.
      const result = await (editorSandbox ? editorSandbox.withAgentTurn(body.thread, answer) : answer()).finally(() =>
        activity?.finish(),
      );
      return c.json<ChatResponse>(result);
    } catch (error) {
      const setup = setupRefusal(c, error);
      if (setup) return setup;
      if (error instanceof UnresolvedModelError) return c.text(error.message, 400);
      if (error instanceof EffortLevelError) return c.text(error.message, 400);
      if (error instanceof ThreadBusyError || error instanceof TurnSentError) return c.text(error.message, 409);
      if (error instanceof TurnStoppedError)
        return c.json({ message: error.message, usage: usageOf(error), stopped: true }, 409);
      throw error;
    }
  });

  // A card's Generate: waits for the image, which a closed window's request
  // stops waiting for, never making.
  app.post("/api/threads/images", async (c) => {
    const { id, card, prompt, model, aspectRatio, resolution, references } =
      (await c.req.json()) as Incoming<ChatImageRequestBody>;
    if (!isThreadId(id) || typeof card !== "string" || !card) return c.text("An image names its thread and card.", 400);
    if (typeof prompt !== "string" || !prompt.trim()) return c.text("An image needs a prompt.", 400);
    if (model !== undefined && typeof model !== "string") return c.text("model must be a string", 400);
    if (aspectRatio !== undefined && !IMAGE_ASPECT_RATIOS.some((ratio) => ratio === aspectRatio)) {
      return c.text(`Unknown aspect ratio "${String(aspectRatio)}".`, 400);
    }
    if (resolution !== undefined && typeof resolution !== "string") return c.text("resolution must be a string", 400);
    if (references !== undefined && !isChatImageReferences(references)) {
      return c.text("Each reference is a path or a thread's image, under a pin of its own.", 400);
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

  // A file the user drops or pastes into the composer, kept with the thread
  // as the turn that carries it is sent, a PDF as its text. The extension
  // decides, as an upload to the space's does, and the bytes are never
  // sniffed.
  app.post("/api/threads/files", async (c) => {
    const id = c.req.query("id");
    const name = uploadedFileName(c.req.query("name") ?? "");
    if (!isThreadId(id)) return c.text("A file names its thread.", 400);
    const pdf = isChatPdf(name);
    if (!isChatFileName(pdf ? chatPdfTextName(name) : name))
      return c.text(`The assistant takes ${CHAT_FILE_KINDS}.`, 415);
    const max = chatFileMaxBytes(name);
    const data = await bodyUpTo(c.req.raw, max);
    if (!data) return c.text(`The assistant takes at most ${max / (1024 * 1024)} MB of such a file.`, 413);
    if (data.length === 0) return c.text("Empty file", 400);
    if (!pdf) return c.json<ChatFileResponse>({ name: await keepChatFile(spaceRoot, id, name, data, sandboxId) });
    try {
      return c.json<ChatFileResponse>({
        name: await keepChatPdf(spaceRoot, id, name, data, c.req.raw.signal, sandboxId),
      });
    } catch (error) {
      if (error instanceof UnreadablePdf) return c.text(error.message, 422);
      throw error;
    }
  });

  // A name is never reused within its thread, nor a thread's id, so a copy the
  // browser keeps stays right. Its length is said outright, so a HEAD, which
  // answers through this route with no body, still gives an image's size.
  app.get("/api/threads/images", async (c) => {
    const id = c.req.query("id");
    const name = c.req.query("name");
    const image =
      isThreadId(id) && isChatImageName(name) ? await readChatImage(spaceRoot, id, name, sandboxId) : undefined;
    if (!image) return c.text("No such image", 404);
    return c.body(new Uint8Array(image.data), 200, {
      "content-type": image.mediaType,
      "content-length": String(image.data.length),
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox",
    });
  });

  app.post("/api/threads/images/save", async (c) => {
    const { id, image, folder } = (await c.req.json()) as Incoming<ChatImageSaveRequestBody>;
    if (!isThreadId(id) || !isChatFileName(image) || typeof folder !== "string") {
      return c.text("A copy names its thread, its file and the folder it goes to.", 400);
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

  app.get("/api/threads", async (c) =>
    c.json<ThreadListResponse>({ threads: await listThreads(spaceRoot, sandboxId) }),
  );

  app.get("/api/threads/open", async (c) => {
    const id = c.req.query("id");
    const thread = isThreadId(id) ? await openThread(spaceRoot, id, editorSandbox) : undefined;
    return thread ? c.json<ThreadLogResponse>(thread) : c.text("No such thread", 404);
  });

  // Answers once the model has named the thread after its first reply, so the
  // page can read the list again for its title.
  app.get("/api/threads/named", async (c) => {
    const id = c.req.query("id");
    if (!isThreadId(id)) return c.text("A thread is waited on by id.", 400);
    return c.json<ThreadNamedResponse>({ waited: await threadNamed(spaceRoot, id, sandboxId) });
  });

  app.post("/api/threads/suggest", async (c) => {
    const body = await c.req.json<Incoming<ChatSuggestionRequestBody>>().catch(() => null);
    if (!isThreadId(body?.id) || typeof body.suggestionId !== "string" || !body.suggestionId) {
      return c.text("A suggestion needs its thread and reply.", 400);
    }
    const { id, suggestionId } = body;
    const suggestion = await chatSuggestion(spaceRoot, { id, suggestionId }, c.req.raw.signal, sandboxId);
    return c.json<ChatSuggestionResponse>({ suggestion });
  });

  app.post("/api/threads/record", async (c) => {
    const body = (await c.req.json()) as ThreadRecordRequestBody;
    const { card, note } = body;
    const cardOk =
      card === undefined ||
      (typeof card?.id === "string" &&
        card.id !== "" &&
        isChatSentence(card.text) &&
        (card.rows === undefined || isChatCardRows(card.rows)));
    if (!isThreadId(body.id) || !cardOk || (note !== undefined && typeof note !== "string")) {
      return c.text("A record names its thread and holds a card or a note.", 400);
    }
    return (await recordInThread(spaceRoot, body, sandboxId)) ? c.body(null, 204) : c.text("No such thread", 404);
  });

  app.post("/api/threads/rename", async (c) => {
    const body = (await c.req.json()) as ThreadRenameRequestBody;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!isThreadId(body.id) || !title) return c.text("A thread is renamed by id, to a title with words in it.", 400);
    return (await renameThread(spaceRoot, body.id, title, sandboxId))
      ? c.body(null, 204)
      : c.text("No such thread", 404);
  });

  app.all("/api/chat/settings", async (c) => {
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

  // Only the page reaches this, never the assistant's tools nor an agent's
  // token, so what a thread may change is the user's word alone.
  app.post("/api/threads/allow", async (c) => {
    const body = (await c.req.json()) as Incoming<ThreadAllowRequestBody>;
    if (!isThreadId(body.id) || typeof body.folder !== "string" || typeof body.allow !== "boolean") {
      return c.text("An allowance names its thread, a folder and whether it's given.", 400);
    }
    try {
      const allowed = await allowInThread(
        spaceRoot,
        { id: body.id, folder: body.folder, allow: body.allow },
        sandboxId,
      );
      return allowed ? c.json<ThreadAllowResponse>({ allowed }) : c.text("No such thread", 404);
    } catch (error) {
      if (error instanceof PathAccessError) return c.text(error.message, error.status);
      throw error;
    }
  });

  app.post("/api/threads/close", async (c) => {
    const body = (await c.req.json()) as Incoming<ThreadCloseRequestBody>;
    if (!isThreadId(body.id) || typeof body.closed !== "boolean") {
      return c.text("A thread is closed or reopened by id.", 400);
    }
    return (await closeThread(spaceRoot, body.id, body.closed, sandboxId))
      ? c.body(null, 204)
      : c.text("No such thread", 404);
  });

  app.post("/api/threads/pin", async (c) => {
    const body = (await c.req.json()) as Incoming<ThreadPinRequestBody>;
    if (!isThreadId(body.id) || typeof body.pinned !== "boolean") {
      return c.text("A thread is pinned or unpinned by id.", 400);
    }
    return (await pinThread(spaceRoot, body.id, body.pinned, sandboxId))
      ? c.body(null, 204)
      : c.text("No such thread", 404);
  });

  app.post("/api/threads/delete", async (c) => {
    const body = (await c.req.json()) as ThreadDeleteRequestBody;
    if (!isThreadId(body.id)) return c.text("A thread is deleted by id.", 400);
    await deleteThread(spaceRoot, body.id, sandboxId);
    return c.body(null, 204);
  });
}
