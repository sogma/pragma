import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../../src/config/loadConfig.ts";
import type { SpaceChangesResponse } from "../../../src/protocol/api.ts";
import { registeredSpaceId } from "../../../src/server/chats.ts";
import { createSpaceApiRoutes, type SpaceApp, spaceRoutes } from "../../../src/server/routes.ts";
import { createServedSpace } from "../../../src/server/servedSpace.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";

const route = "/api/models/chat-default";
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
  return ((await response.json()) as SpaceChangesResponse).chatDefault;
}

beforeEach(() => {
  isolateConfig();
  saveGlobalConfig({
    modelProviders: [{ id: "local", kind: "openai", textModels: ["other", "team/model"], imageModels: ["image"] }],
    defaultTextModel: "local/other",
    defaultTextEffort: "high",
  });
});

describe("default model for new chats", () => {
  it("scopes the choice to the registered space and leaves global defaults intact", async () => {
    const first = tempSpace();
    const space = registeredSpaceId(first);
    const second = tempSpace();
    const served = createServedSpace(first);
    const app = spaceRoutes(served, local);
    const original = loadGlobalConfig();
    expect(await read(app())).toEqual({ space, choice: null });
    expect((await post(app(), { space, choice: text })).status).toBe(204);
    expect(await read(app())).toEqual({ space, choice: text });
    served.switchTo(second);
    expect((await post(app(), { space, choice: null })).status).toBe(409);
    expect(await read(app())).toEqual({ space: registeredSpaceId(second), choice: null });
    served.switchTo(first);
    expect(await read(app())).toEqual({ space, choice: text });
    expect((await post(app(), { space, choice: null })).status).toBe(204);
    expect(await read(app())).toEqual({ space, choice: null });
    expect(loadGlobalConfig()).toEqual(original);
    served.switchTo(tempDir());
    expect(await read(app())).toBeUndefined();
    expect((await post(app(), { space, choice: text })).status).toBe(409);
  });

  it("requires an enabled text model with an explicit provider and a same-origin JSON request", async () => {
    const root = tempSpace();
    const space = registeredSpaceId(root);
    const app = createSpaceApiRoutes(root, undefined, local);
    const body = { space, choice: text };
    expect((await app.request(route)).status).toBe(405);
    expect((await post(app, body, { origin: "https://elsewhere.invalid" })).status).toBe(403);
    expect((await post(app, body, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post(app, body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(app, body, {}, "?agent=codex")).status).toBe(400);
    expect((await post(app, { ...body, extra: true })).status).toBe(400);
    for (const choice of [
      undefined,
      {},
      { model: "" },
      { model: "other" },
      { model: "local/gone" },
      { model: "local/image" },
      { model: "unknown/other" },
      { ...text, agent: "codex" },
      { agent: "claude" },
      { agent: "codex", agentModel: "" },
      { agent: "codex", agentModel: "line\nbreak" },
    ]) {
      expect((await post(app, { space, choice })).status).toBe(400);
    }
    expect(await read(app)).toEqual({ space, choice: null });
  });

  it.each(["claude-subscription", "codex"])("saves only connected %s choices without a turn", async (agent) => {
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
      ...(agent === "codex" ? { codex: host } : { claudeCode: { ...host, subscription: true as const } }),
    };
    const app = createSpaceApiRoutes(root, undefined, options);
    const fallback = { space, choice: { agent } };
    const named = (agentModel: string) => ({ space, choice: { agent, agentModel } });
    expect((await post(app, fallback)).status).toBe(204);
    expect(await read(app)).toEqual(fallback);
    expect((await post(app, named("tier/model"))).status).toBe(204);
    expect((await post(app, named("other"))).status).toBe(409);
    expect((await post(app, named("unknown"))).status).toBe(409);
    expect((await post(app, { space, choice: { agent: "claude-code" } })).status).toBe(403);
    const remote = createSpaceApiRoutes(root, undefined, { ...options, ownMachine: false });
    expect((await post(remote, fallback)).status).toBe(403);
    available.mockReturnValue(false);
    expect((await post(app, fallback)).status).toBe(403);
    expect(await read(app)).toEqual(named("tier/model"));
    expect((await post(app, { space, choice: null })).status).toBe(204);
    expect(host.run).not.toHaveBeenCalled();
  });
});
