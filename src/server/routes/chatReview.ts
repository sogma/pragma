import { Readable } from "node:stream";
import type { Hono } from "hono";
import { z } from "zod";
import { type ChatReviewOriginalResponse, type ChatReviewResponse, isChatId } from "../../protocol/api.ts";
import { boundChat, decideChat } from "../workArea/chatSandbox.ts";
import type { EditorSandbox } from "../workArea/editorSandbox.ts";

const decision = z.strictObject({
  id: z.string().refine(isChatId),
  setId: z.string().min(1),
  version: z.number().int().positive(),
  action: z.enum(["keep", "discard"]),
});

export function mountChatReviewRoutes(app: Hono, root: string, host: EditorSandbox) {
  app.get("/api/chats/review", async (c) => {
    const id = c.req.query("id");
    if (!isChatId(id)) return c.text("A review needs a thread.", 400);
    await boundChat(host, id);
    c.header("cache-control", "no-store");
    return c.json<ChatReviewResponse>(await host.review(id));
  });
  app.get("/api/chats/review/original", async (c) => {
    const id = c.req.query("id");
    const path = c.req.query("path");
    if (!isChatId(id) || !path) return c.text("An original needs a thread and a path.", 400);
    await boundChat(host, id);
    c.header("cache-control", "no-store");
    return c.json<ChatReviewOriginalResponse>(await host.original(id, path));
  });
  app.post("/api/chats/review", async (c) => {
    const parsed = decision.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.text("A decision needs the whole reviewed set and version.", 400);
    await decideChat(root, host, parsed.data);
    return c.body(null, 204);
  });
  app.get("/api/chats/recovery", async (c) => {
    const id = c.req.query("id");
    const revision = c.req.query("revision");
    if (!isChatId(id) || !revision) return c.text("A recovery needs a thread and revision.", 400);
    await boundChat(host, id);
    const stream = await host.recovery(id, revision);
    return c.body(Readable.toWeb(stream) as ReadableStream, 200, {
      "cache-control": "no-store",
      "content-disposition": 'attachment; filename="recovered.txt"',
      "content-type": "application/octet-stream",
      "content-security-policy": "sandbox",
      "x-content-type-options": "nosniff",
    });
  });
}
