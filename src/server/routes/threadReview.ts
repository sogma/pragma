import { Readable } from "node:stream";
import type { Hono } from "hono";
import { z } from "zod";
import {
  type HandedAnswerRequestBody,
  type HandedWrite,
  isPageId,
  isThreadId,
  type ThreadRecoveryDeleteRequestBody,
  type ThreadReviewOriginalResponse,
  type ThreadReviewRequestBody,
  type ThreadReviewResponse,
  type ThreadUndoRequestBody,
  type WrittenChange,
} from "../../protocol/api.ts";
import { undoWrite } from "../workArea/directWrites.ts";
import type { EditorSandbox } from "../workArea/editorSandbox.ts";
import { boundThread, decideThread, withOutside } from "../workArea/threadSandbox.ts";

const decision = z.strictObject({
  id: z.string().refine(isThreadId),
  setId: z.string().min(1),
  version: z.number().int().positive(),
  action: z.enum(["keep", "discard"]),
  outside: z.array(z.string()),
}) satisfies z.ZodType<ThreadReviewRequestBody>;

const removal = z.strictObject({
  id: z.string().refine(isThreadId),
  revisions: z.array(z.string().min(1)).min(1),
}) satisfies z.ZodType<ThreadRecoveryDeleteRequestBody>;

const undo = z.strictObject({
  id: z.string().refine(isThreadId),
  operation: z.string().min(1),
}) satisfies z.ZodType<ThreadUndoRequestBody>;

const answer = z.strictObject({
  operation: z.string().min(1),
  answer: z.enum(["take", "leave", "changed", "refuse"]),
}) satisfies z.ZodType<HandedAnswerRequestBody>;

export function mountThreadReviewRoutes(app: Hono, root: string, host: EditorSandbox) {
  app.get("/api/threads/review", async (c) => {
    const id = c.req.query("id");
    if (!isThreadId(id)) return c.text("A review needs a thread.", 400);
    const events = await boundThread(host, id);
    c.header("cache-control", "no-store");
    return c.json<ThreadReviewResponse>(withOutside(root, events, await host.review(id)));
  });
  app.get("/api/threads/review/original", async (c) => {
    const id = c.req.query("id");
    const path = c.req.query("path");
    if (!isThreadId(id) || !path) return c.text("An original needs a thread and a path.", 400);
    await boundThread(host, id);
    c.header("cache-control", "no-store");
    return c.json<ThreadReviewOriginalResponse>(await host.original(id, path));
  });
  app.post("/api/threads/review", async (c) => {
    const parsed = decision.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.text("A decision needs the whole reviewed set and version.", 400);
    await decideThread(root, host, parsed.data);
    return c.body(null, 204);
  });
  app.post("/api/threads/undo", async (c) => {
    const parsed = undo.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.text("An undo needs a thread and one of its changes.", 400);
    const { id, operation } = parsed.data;
    return c.json<WrittenChange[]>(await undoWrite(root, host, id, operation));
  });
  app.get("/api/threads/handed", async (c) => {
    const page = c.req.query("page");
    if (!isPageId(page)) return c.text("The next change needs the window it is for.", 400);
    const write = await host.panes.next(page, c.req.raw.signal);
    c.header("cache-control", "no-store");
    return write ? c.json<HandedWrite>(write) : c.body(null, 204);
  });
  app.post("/api/threads/handed", async (c) => {
    const parsed = answer.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.text("An answer needs the change it is about.", 400);
    await host.panes.answer(parsed.data.operation, parsed.data.answer);
    return c.body(null, 204);
  });
  app.get("/api/threads/recovery", async (c) => {
    const id = c.req.query("id");
    const revision = c.req.query("revision");
    if (!isThreadId(id) || !revision) return c.text("A recovery needs a thread and revision.", 400);
    await boundThread(host, id);
    const stream = await host.recovery(id, revision);
    return c.body(Readable.toWeb(stream) as ReadableStream, 200, {
      "cache-control": "no-store",
      "content-disposition": 'attachment; filename="recovered.txt"',
      "content-type": "application/octet-stream",
      "content-security-policy": "sandbox",
      "x-content-type-options": "nosniff",
    });
  });
  app.post("/api/threads/recovery/delete", async (c) => {
    const parsed = removal.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.text("Deleting recovered edits needs a thread and their revisions.", 400);
    const { id, revisions } = parsed.data;
    await boundThread(host, id);
    await host.forget(id, revisions);
    return c.body(null, 204);
  });
}
