import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { credentialStore } from "../../src/config/credentials.ts";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { JobsResponse, JobView } from "../../src/protocol/api.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { grantCapability } from "../../src/server/grants.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { type HiggsfieldStandIn, startHiggsfieldStandIn } from "../support/higgsfieldStandIn.ts";
import { startTestServer, type TestServer } from "../support/testServer.ts";

// The generation routes rebuild a request field by field, so a field they
// don't read never reaches the job: without its start id the Tools tab lists
// a starting job beside its own run, and without the model's own settings
// the provider makes the clip on its defaults. Requests shaped as the
// browser sends them show each arriving.
//
// As in the video reference contract, the configured server is the
// adapter's own host, and this process's requests to it go to the stand-in.
describe("API contract: what a job's start carries", () => {
  const FLOW = "start.flow.html";
  const HOSTED = "https://mcp.higgsfield.ai/mcp";
  let testServer: TestServer;
  let standIn: HiggsfieldStandIn;

  beforeAll(async () => {
    testServer = await startTestServer();
    standIn = await startHiggsfieldStandIn();
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      return realFetch(url.startsWith(HOSTED) ? standIn.url + url.slice(HOSTED.length) : input, init);
    });
    saveGlobalConfig({
      ...loadGlobalConfig(),
      mcpServers: [{ id: "higgsfield", label: "Higgsfield", url: HOSTED, flows: true }],
    });
    await credentialStore().set(
      { kind: "mcp-tokens", id: "higgsfield" },
      { absent: true },
      { endpoint: HOSTED, secrets: { key: "test-key" } },
    );

    const { spaceRoot } = testServer;
    await mkdir(path.join(spaceRoot, "renders"), { recursive: true });
    const folder = { outputFolderPath: "renders" };
    await writeFile(
      path.join(spaceRoot, FLOW),
      serializeFlowFile({
        version: "1.0",
        name: "Start",
        graph: {
          nodes: [
            { id: "image-1", type: "generateImage", position: { x: 0, y: 0 }, config: folder },
            { id: "video-1", type: "generateVideo", position: { x: 0, y: 0 }, config: folder },
          ],
          edges: [],
        },
      }),
    );
    const flow = await readFlowFile(path.join(spaceRoot, FLOW));
    const subject = { path: FLOW, contentHash: capabilityDigest(flow.graph) };
    await grantCapability(spaceRoot, subject, "generateImage:space:renders");
    await grantCapability(spaceRoot, subject, "generateVideo:space:renders");
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await standIn.close();
    await testServer.close();
  });

  // Starts a job through a route, and finds it as the Tools tab lists it.
  async function start(route: string, fields: Record<string, unknown>): Promise<JobView | undefined> {
    const response = await fetch(`${testServer.baseUrl}/api/sandbox/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "flow", path: FLOW, folder: "renders", take: "new", ...fields }),
    });
    expect([response.status, response.status === 200 ? "" : await response.text()]).toEqual([200, ""]);
    const { job } = (await response.json()) as { job?: string };
    expect(job).toBeTypeOf("string");
    const listed = await fetch(`${testServer.baseUrl}/api/jobs?path=${encodeURIComponent(FLOW)}`);
    const { jobs } = (await listed.json()) as JobsResponse;
    return jobs.find((each) => each.id === job);
  }

  // A take is asked for by name, never a number a node kept.
  it("refuses a generation that asks for no take, or a numbered one", async () => {
    for (const take of [undefined, "2"]) {
      const response = await fetch(`${testServer.baseUrl}/api/sandbox/generate-image`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "flow", path: FLOW, folder: "renders", prompt: "A kite", references: [], take }),
      });
      expect([response.status, await response.text()]).toEqual([400, expect.stringContaining('"new" or "newest"')]);
    }
  });

  it("hands a clip's start id back on its job", async () => {
    const job = await start("generate-video", {
      prompt: "A kite at dusk",
      model: "higgsfield/seedance_2_5",
      startId: "start-video",
    });
    expect(job).toMatchObject({ kind: "video", startId: "start-video" });
  });

  it("hands an image's start id back on its job", async () => {
    const job = await start("generate-image", {
      prompt: "A kite at dusk",
      references: [],
      model: "higgsfield/soul_2",
      startId: "start-image",
    });
    expect(job).toMatchObject({ kind: "image", startId: "start-image" });
  });

  it("starts the job all the same when the start id isn't a short token, leaving the id out", async () => {
    const job = await start("generate-video", {
      prompt: "Steam rises from the red cup",
      model: "higgsfield/seedance_2_5",
      startId: "not a token",
    });
    expect(job).toBeDefined();
    expect(job).not.toHaveProperty("startId");
  });

  // Audio is on by default in the recorded catalog, so a node stores it off.
  it("hands a clip's model settings to the provider", async () => {
    const prompt = "Rain on a tin roof";
    await start("generate-video", {
      prompt,
      model: "higgsfield/seedance_2_5",
      modelSettings: { generate_audio: false },
    });
    expect(standIn.generateCalls.find((call) => call.prompt === prompt)).toMatchObject({ generate_audio: false });
  });
});
