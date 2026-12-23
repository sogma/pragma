import { Readable } from "node:stream";
import type { Hono } from "hono";
import { z } from "zod";
import {
  isThreadId,
  type ThreadRecoveryDeleteRequestBody,
  type ThreadReviewOriginalResponse,
  type ThreadReviewResponse,
} from "../../protocol/api.ts";
import type { EditorSandbox } from "../workArea/editorSandbox.ts";
import { boundThread, decideThread } from "../workArea/threadSandbox.ts";

const decision = z.strictObject({
  id: z.string().refine(isThreadId),
  setId: z.string().min(1),
  version: z.number().int().positive(),
  action: z.enum(["keep", "discard"]),
});

const removal = z.strictObject({
  id: z.string().refine(isThreadId),
  revisions: z.array(z.string().min(1)).min(1),
}) satisfies z.ZodType<ThreadRecoveryDeleteRequestBody>;

export function mountThreadReviewRoutes(app: Hono, root: string, host: EditorSandbox) {
  app.get("/api/threads/review", async (c) => {
    const id = c.req.query("id");
    if (!isThreadId(id)) return c.text("A review needs a thread.", 400);
    await boundThread(host, id);
    c.header("cache-control", "no-store");
    return c.json<ThreadReviewResponse>(await host.review(id));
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
