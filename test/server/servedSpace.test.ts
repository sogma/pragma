import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAgentEndpoint } from "../../src/cli/hostSpace.ts";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { SPACE_HEADER, type TextFileResponse } from "../../src/protocol/api.ts";
import type { AgentEndpoint } from "../../src/server/apiServer.ts";
import { spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { mintApiToken } from "../support/agentEndpoint.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

let first: string;
let second: string;
let endpoint: AgentEndpoint | undefined;

beforeEach(() => {
  isolateConfig();
  first = tempSpace("pragma-served-first-");
  second = tempSpace("pragma-served-second-");
  saveGlobalConfig({ ...loadGlobalConfig(), api: { enabled: true, port: 0 } });
});

afterEach(async () => {
  await endpoint?.close();
  endpoint = undefined;
  vi.restoreAllMocks();
});

describe("a switch of the served space", () => {
  it("refuses a stale editor's save even when the new space has identical content", async () => {
    const served = createServedSpace(first);
    const routes = spaceRoutes(served, { ownMachine: true, editorSandbox: true });
    const url = "/api/file?path=README.md";
    for (const root of [first, second]) writeFileSync(path.join(root, "README.md"), "same");
    const response = await routes().request(url);
    const opened = response.headers.get(SPACE_HEADER);
    if (!opened) throw new Error("Missing space identity");
    const { revision } = (await response.json()) as TextFileResponse;
    const headers = { [SPACE_HEADER]: opened, "content-type": "application/json" };
    const switched = await routes().request("/api/space/switch", {
      method: "POST",
      headers,
      body: JSON.stringify({ path: second }),
    });
    expect(switched.status).toBe(204);
    const save = {
      method: "PUT",
      headers,
      body: JSON.stringify({ path: "README.md", content: "edited", baseRevision: revision }),
    };
    expect((await routes().request(url, save)).status).toBe(412);
    for (const root of [first, second]) expect(readFileSync(path.join(root, "README.md"), "utf8")).toBe("same");
    served.switchTo(first);
    expect((await routes().request(url, save)).status).toBe(200);
    expect(readFileSync(path.join(first, "README.md"), "utf8")).toBe("edited");
    routes.close();
  });

  it("moves a CLI host's agent endpoint, tokens and all", async () => {
    const firstToken = mintApiToken(first, { label: "reader" });
    const secondToken = mintApiToken(second, { label: "reader" });
    const served = createServedSpace(first);
    vi.spyOn(console, "log").mockImplementation(() => {});
    endpoint = await openAgentEndpoint(served);
    const space = (token: string) =>
      fetch(`http://127.0.0.1:${endpoint?.port()}/space`, { headers: { authorization: `Bearer ${token}` } });

    expect(await (await space(firstToken)).json()).toMatchObject({ name: path.basename(first) });
    served.switchTo(second);
    expect(await (await space(secondToken)).json()).toMatchObject({ name: path.basename(second) });
    expect((await space(firstToken)).status).toBe(403);
  });

  it("rebuilds the routes for the new space", async () => {
    const served = createServedSpace(first);
    const routes = spaceRoutes(served, { ownMachine: true });
    const name = async () => ((await (await routes().request("/api/space/info")).json()) as { name: string }).name;

    expect(await name()).toBe(path.basename(first));
    served.switchTo(second);
    expect(await name()).toBe(path.basename(second));
  });
});
