import type { Hono } from "hono";
import { z } from "zod";
import {
  type AgentAction,
  type AgentSettings,
  type AgentSetupResult,
  isAgentModelId,
  SETUP_AGENTS,
} from "../../protocol/agentSetup.ts";
import type { AgentHosts } from "./shared.ts";

export interface AgentSetup {
  hosts(): AgentHosts & { editorSandbox: boolean };
  settings(): Promise<AgentSettings>;
  run(action: AgentAction, signal?: AbortSignal): Promise<AgentSetupResult>;
  close(): void;
}

export type AgentSetupFactory = (root: string, changed: () => void) => AgentSetup | undefined;

const space = z.string().min(1);
const agent = z.enum(SETUP_AGENTS);
const provider = z.uuidv4();
const action = z.union([
  z.strictObject({
    space,
    action: z.literal("connect"),
    agent,
    approval: z.uuidv4(),
    firstUse: z.literal(true).optional(),
  }),
  z.strictObject({ space, action: z.literal("disconnect"), agent }),
  z.strictObject({ space, action: z.literal("remove"), agent, provider }),
  z.strictObject({ space, action: z.literal("sign-out"), agent: z.literal("antigravity"), provider }),
  z.strictObject({ space, action: z.literal("discover-models"), agent }),
  z.strictObject({
    space,
    action: z.literal("select-models"),
    agent,
    provider,
    enabled: z.array(z.string().refine(isAgentModelId)).max(512),
  }),
  z.strictObject({ space, action: z.enum(["poll", "cancel"]), id: z.uuidv4() }),
]);

export function mountAgentSetup(app: Hono, setup: AgentSetup) {
  app.all("/api/agents", async (c) => {
    c.header("cache-control", "no-store");
    const url = new URL(c.req.url);
    if (url.search) return c.text("Unexpected query parameters.", 400);
    const site = c.req.header("sec-fetch-site");
    const origin = c.req.header("origin");
    if ((site && site !== "same-origin") || (origin && origin !== url.origin))
      return c.text("Cross-origin request blocked", 403);
    if (c.req.method === "GET") return c.json(await setup.settings());
    if (c.req.method !== "POST") return c.body(null, 405);
    if (origin !== url.origin) return c.text("Open Settings on this computer.", 403);
    if (c.req.header("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      return c.text("Agent setup requires JSON.", 415);
    const request = action.safeParse(await c.req.json().catch(() => undefined));
    if (!request.success) return c.text("Invalid agent setup request.", 400);
    return c.json(await setup.run(request.data, c.req.raw.signal));
  });
}
