import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../../src/config/loadConfig.ts";
import { agentModelRef } from "../../../src/protocol/agentSetup.ts";
import type { SpaceChangesResponse } from "../../../src/protocol/api.ts";
import { createSpaceApiRoutes, type SpaceApp, spaceRoutes } from "../../../src/server/routes.ts";
import { createServedSpace } from "../../../src/server/servedSpace.ts";
import { registeredSpaceId } from "../../../src/server/threads.ts";
import { isolateConfig, tempSpace } from "../../support/isolation.ts";

const route = "/api/models/default";
const local = { ownMachine: true, changes: { version: () => "stable" } };
const text = { model: "local/team/model" };

function post(app: SpaceApp, body: unknown, headers: Record<string, string> = {}, query = "") {
  return app.request(route + query, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", ...headers },
    body: JSON.stringify(body),
  });
}

async function read(app: SpaceApp) {
  const response = await app.request("/api/space/changes");
  expect(response.status).toBe(200);
  return (await response.json()) as SpaceChangesResponse;
}

beforeEach(() => {
  isolateConfig();
  saveGlobalConfig({
    modelProviders: [{ id: "local", kind: "openai", textModels: ["other", "team/model"], imageModels: ["image"] }],
    defaultTextModel: "local/other",
    defaultTextEffort: "high",
  });
});

describe("global default text model", () => {
  it("lets a local editor choose a shared model without giving the provider access", async () => {
    const root = tempSpace();
    const space = registeredSpaceId(root);
    const configuredModels = vi.fn((agent: string) =>
      agent === "codex" ? { models: [{ id: "gpt", name: "Shared" }] } : undefined,
    );
    const settings = { ...local, configuredModels };
    const app = createSpaceApiRoutes(root, undefined, settings);
    const body = { space, model: agentModelRef("codex", "gpt") };
    expect((await post(app, body)).status).toBe(204);
    const listing = await read(app);
    expect(listing).toMatchObject({ pendingAgents: ["codex"], agentSpace: space, textDefault: body.model });
    expect(listing.codex).toBeUndefined();
    expect(listing.flowAgents).toBeUndefined();
    expect(listing.sandbox).toBeUndefined();
    expect((await post(app, { space, model: agentModelRef("codex", "unknown") })).status).toBe(409);
    configuredModels.mockClear();
    const remote = createSpaceApiRoutes(root, undefined, { ...settings, ownMachine: false });
    expect((await read(remote)).agentModels).toBeUndefined();
    expect((await post(remote, body)).status).toBe(403);
    expect(configuredModels).not.toHaveBeenCalled();
  });

  it("uses a single preference across spaces and clears it without a separate chat setting", async () => {
    const first = tempSpace();
    const second = tempSpace();
    const served = createServedSpace(first);
    const app = spaceRoutes(served, local);
    expect(await read(app())).toMatchObject({ textDefault: "local/other", textDefaultEffort: "high" });
    expect((await post(app(), text)).status).toBe(204);
    served.switchTo(second);
    expect((await read(app())).textDefault).toBe(text.model);
    expect((await app().request("/api/models/chat-default", { method: "POST" })).status).toBe(404);
    expect((await post(app(), { model: "" })).status).toBe(204);
    served.switchTo(first);
    expect((await read(app())).textDefault).toBeNull();
    expect(loadGlobalConfig().defaultTextModel).toBeUndefined();
    expect(loadGlobalConfig().defaultTextEffort).toBe("high");
  });

  it("validates the originating space and refuses malformed, cross-site or cross-provider choices", async () => {
    const first = tempSpace();
    const space = registeredSpaceId(first);
    const served = createServedSpace(first);
    const codex = { available: () => true, run: vi.fn() };
    const app = spaceRoutes(served, { ...local, codex, editorSandbox: true });
    const model = agentModelRef("codex", "gpt");
    const body = { space, model };
    expect((await post(app(), body, { origin: "https://elsewhere.invalid" })).status).toBe(403);
    expect((await post(app(), body, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post(app(), body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(app(), body, {}, "?agent=codex")).status).toBe(400);
    expect((await post(app(), { ...body, extra: true })).status).toBe(400);
    expect((await post(app(), { model })).status).toBe(400);
    for (const invalid of [null, 5, "/acp/bogus/model", "/acp/codex/", "/acp/codex", "/acp/codex/line\nbreak"]) {
      expect((await post(app(), { space, model: invalid })).status).toBe(400);
    }
    served.switchTo(tempSpace());
    expect((await post(app(), body)).status).toBe(409);
    expect(loadGlobalConfig().defaultTextModel).toBe("local/other");
    expect(codex.run).not.toHaveBeenCalled();
  });

  it.each(["claude-subscription", "codex", "antigravity"] as const)(
    "saves only connected %s choices without a turn",
    async (agent) => {
      const root = tempSpace();
      const space = registeredSpaceId(root);
      const available = vi.fn(() => true);
      const host = {
        available,
        modelList: () => ({
          models: [
            { id: "tier/model", name: "Enabled" },
            { id: "other", name: "Disabled" },
          ],
          enabled: ["tier/model"],
        }),
        run: vi.fn(),
      };
      const options = {
        ...local,
        editorSandbox: true,
        ...(agent === "claude-subscription"
          ? { claudeCode: { ...host, subscription: true as const } }
          : { [agent]: host }),
      };
      const app = createSpaceApiRoutes(root, undefined, options);
      const named = (model: string) => ({ space, model: agentModelRef(agent, model) });
      const fallback = named("tier/model");
      expect((await post(app, fallback)).status).toBe(204);
      expect(await read(app)).toMatchObject({ textDefault: fallback.model, agentSpace: space });
      expect((await (await app.request("/api/models")).json()).defaultModel).toBe(fallback.model);
      expect((await post(app, named("default"))).status).toBe(409);
      expect((await post(app, named("other"))).status).toBe(409);
      expect((await post(app, named("unknown"))).status).toBe(409);
      expect((await post(app, { space, model: agentModelRef("claude-code", "opus") })).status).toBe(403);
      const remote = createSpaceApiRoutes(root, undefined, { ...options, ownMachine: false });
      expect((await post(remote, fallback)).status).toBe(403);
      available.mockReturnValue(false);
      expect((await post(app, fallback)).status).toBe(403);
      expect((await read(app)).textDefault).toBe(fallback.model);
      expect((await read(app)).agentSpace).toBeUndefined();
      for (const model of [undefined, fallback.model]) {
        const response = await app.request("/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model, scope: "", message: "Hi", thread: "a".repeat(32) }),
        });
        expect(response.status).toBe(400);
        expect(await response.text()).toContain("built-in model");
      }
      expect((await post(app, { model: "" })).status).toBe(204);
      expect(host.run).not.toHaveBeenCalled();
    },
  );
});
