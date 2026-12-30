import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findApiToken, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { AgentEndpoint } from "../../src/server/apiServer.ts";
import { type GrantSubject, grantCapability, setUnattended } from "../../src/server/grants.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { mintApiToken, startAgentEndpoint } from "../support/agentEndpoint.ts";
import { BROKEN_FLOW } from "../support/brokenFlow.ts";
import { hungFlow } from "../support/hungFlow.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// Over real HTTP, like the MCP suite: the point of a second encoding is that a
// caller can reach it with nothing but an HTTP client, so the test uses one.
let space: string;
let endpoint: AgentEndpoint | undefined;
let base: string;
let readOnlyToken: string;
let writeToken: string;
let flowSubject: GrantSubject;

async function call(
  route: string,
  options: { token?: string; method?: string; body?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}${route}`, {
    method: options.method ?? "GET",
    headers: { authorization: `Bearer ${options.token ?? readOnlyToken}` },
    body: options.body,
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

beforeEach(async () => {
  isolateConfig();
  space = tempSpace("pragma-rest-space-");

  writeFileSync(path.join(space, "hello.md"), "# Hello\n\nthe secret word is banana\n");
  writeFileSync(path.join(space, "secret.md"), "---\nvisibility: private\n---\nthe private word is durian\n");
  // Kept private: a block that doesn't parse can't show it isn't.
  writeFileSync(path.join(space, "broken.md"), "---\ntitle: Chapter 1: The Start\n---\nthe broken word is kumquat\n");
  mkdirSync(path.join(space, ".pragma"), { recursive: true });
  writeFileSync(path.join(space, ".pragma", "grants.json"), '{"peek":true}');
  writeFileSync(path.join(space, "note.md"), "the note body");
  writeFileSync(
    path.join(space, "run.flow.html"),
    serializeFlowFile({
      version: "1.0",
      name: "Run",
      graph: {
        nodes: [
          {
            id: "load-1",
            type: "loadNote",
            position: { x: 0, y: 0 },
            config: { notePath: "note.md" },
            exposed: ["raw"],
          },
        ],
        edges: [],
      },
    }),
  );

  readOnlyToken = mintApiToken(space, { label: "reader" });
  writeToken = mintApiToken(space, { label: "writer", access: "read-write" });
  const flowDigest = capabilityDigest((await readFlowFile(path.join(space, "run.flow.html"))).graph);
  flowSubject = { path: "run.flow.html", contentHash: flowDigest };
  await grantCapability(space, flowSubject, "readFile:space:note.md");

  endpoint = await startAgentEndpoint(() => space);
  base = `http://127.0.0.1:${endpoint.port()}`;
});

describe("the REST surface", () => {
  it("describes the space and the token's access", async () => {
    const { status, body } = await call("/space");
    expect(status).toBe(200);
    expect(body).toMatchObject({ visibleFiles: 3, access: "read-only", token: "reader", propertyTypes: {} });
  });

  it("gives each context's property types, and none from a folder opening no context", async () => {
    const types = (entries: Record<string, unknown>) => JSON.stringify({ types: entries });
    writeFileSync(path.join(space, "_properties.json"), types({ due: { type: "date" } }));
    for (const folder of ["films", "loose", ".hidden"]) mkdirSync(path.join(space, folder));
    writeFileSync(path.join(space, "films", "AGENTS.md"), "---\npragma:\n---\n");
    writeFileSync(
      path.join(space, "films", "_properties.json"),
      types({ status: { type: "select", options: ["Cut"] } }),
    );
    writeFileSync(path.join(space, "loose", "_properties.json"), types({ mood: { type: "text" } }));
    writeFileSync(path.join(space, ".hidden", "AGENTS.md"), "---\npragma:\n---\n");
    writeFileSync(path.join(space, ".hidden", "_properties.json"), types({ code: { type: "text" } }));
    expect((await call("/space")).body.propertyTypes).toEqual({
      "": { due: { type: "date" } },
      films: { status: { type: "select", options: ["Cut"] } },
    });
  });

  it("lists and searches only what is visible", async () => {
    expect((await call("/files")).body.files).toEqual(["hello.md", "note.md", "run.flow.html"]);
    expect((await call("/search?q=banana")).body.matches).toHaveLength(1);
    expect((await call("/search?q=durian")).body.matches).toEqual([]);
    expect((await call("/search?q=kumquat")).body.matches).toEqual([]);
    expect((await call("/search")).status).toBe(400);
  });

  it("ranks one passage per note in the requested folder for a read-only token", async () => {
    mkdirSync(path.join(space, "lab"));
    writeFileSync(path.join(space, "lab", "log.md"), "# Log\n\n## Trial\n\nRejected.\n\n## Trial\n\nBanana harvest.");
    const query = "harvest banana";
    const { status, body } = await call("/search/passages", {
      method: "POST",
      body: JSON.stringify({ query, folder: "lab" }),
    });
    expect(status).toBe(200);
    expect(body).toEqual({
      folder: "lab",
      matches: [
        {
          path: "lab/log.md",
          line: 7,
          heading: "Trial",
          anchor: "trial-1",
          passage: expect.stringContaining("Banana harvest."),
          score: expect.any(Number),
        },
      ],
      references: [],
    });
    expect((await call("/files/lab/log.md?section=trial-1")).body.content).toBe("## Trial\n\nBanana harvest.");
  });

  it("keeps private, malformed and preset notes out of passage search", async () => {
    mkdirSync(path.join(space, "templates"));
    writeFileSync(path.join(space, "_presets.json"), JSON.stringify({ templates: ["templates/"] }));
    writeFileSync(path.join(space, "templates", "fruit.md"), "Tangerine");
    const body = JSON.stringify({ query: "durian kumquat tangerine" });
    expect(await call("/search/passages", { method: "POST", body })).toEqual({
      status: 200,
      body: { folder: "", matches: [], references: [] },
    });
  });

  it("keeps possible references separate and ignores private notes when scoring", async () => {
    const search = () => call("/search/passages", { method: "POST", body: JSON.stringify({ query: "orchard" }) });
    for (let i = 0; i < 7; i++) writeFileSync(path.join(space, `${i}.md`), "Orchard");
    writeFileSync(path.join(space, "log.md"), "The orchard plan was rejected. See [original](0.md).");
    const { body } = await search();
    expect(body.matches).toHaveLength(7);
    expect(body.references).toMatchObject([{ path: "log.md", linksTo: "0.md" }]);
    writeFileSync(path.join(space, "private.md"), "---\nvisibility: private\n---\nOrchard\n[original](0.md)");
    expect((await search()).body).toEqual(body);
  });

  it("refuses malformed passage searches and unavailable folders", async () => {
    const post = (body: string) => call("/search/passages", { method: "POST", body });
    for (const body of ["{", "[]", "{}", '{"query":" "}', '{"query":1}', '{"query":"banana","folder":false}']) {
      expect((await post(body)).status).toBe(400);
    }
    for (const folder of [".pragma", "../outside", "secret.md", "missing", "lib:books/"]) {
      expect((await post(JSON.stringify({ query: "banana", folder }))).status).toBe(404);
    }
  });

  it("keeps the documents carrying a tag: term's tag", async () => {
    writeFileSync(path.join(space, "moth.md"), "---\ntags: [moth]\n---\nA #moth lamp\n");
    expect((await call("/search?q=tag%3Amoth")).body.matches).toEqual([
      { path: "moth.md", tag: "moth" },
      { path: "moth.md", line: 4, text: "A #moth lamp" },
    ]);
    expect((await call("/search?q=tag%3Amoth%20banana")).body.matches).toEqual([]);
  });

  it("serves Pragma's spec a section at a time", async () => {
    const listing = (await call("/spec")).body;
    expect(listing.sections).toEqual(
      expect.arrayContaining(["tables", "flows", "graph-shape", "canvases", "canvas-layers", "layer-masks"]),
    );
    expect(listing.nodeCategories).toEqual(expect.arrayContaining(["text", "ai"]));
    expect(listing.nodeCategories).not.toContain("flow-storage");
    expect((await call("/spec/flow.md%23graph-shape")).body.content).toMatch(/^### Graph shape/);
    expect((await call("/spec/layer-masks")).body.content).toMatch(/^### Layer masks/);
    const { status, body } = await call("/spec/templateVariables");
    expect(status).toBe(200);
    expect(body.content).toMatch(/^### `templateVariables`/);
    expect((await call("/spec/nope")).status).toBe(404);
  });

  it("reads a visible document", async () => {
    const { status, body } = await call("/files/hello.md");
    expect(status).toBe(200);
    expect(body.content).toContain("the secret word is banana");
  });

  it("reads a note a section at a time, naming its headings when none matches", async () => {
    writeFileSync(path.join(space, "look.md"), "# Look\n\n## Light\n\nWarm.\n\n## Camera\n\nWide.\n");
    expect((await call("/files/look.md?section=camera")).body).toEqual({
      path: "look.md",
      section: "Camera",
      content: "## Camera\n\nWide.",
    });
    const missing = await call("/files/look.md?section=Sound");
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'look.md has no section "Sound".', sections: ["Light", "Camera"] });
    expect((await call("/files/secret.md?section=x")).status).toBe(404);
  });

  it("gives what a note links to and what links to it, among what it lists", async () => {
    writeFileSync(path.join(space, "look.md"), "[Hello](hello.md) and [the secret](secret.md)\n");
    expect((await call("/links/look.md")).body).toEqual({ path: "look.md", linksTo: ["hello.md"], linkedFrom: [] });
    expect((await call("/links/hello.md")).body).toEqual({ path: "hello.md", linksTo: [], linkedFrom: ["look.md"] });
    for (const target of ["secret.md", "nope.md", ".pragma/grants.json"]) {
      expect((await call(`/links/${target}`)).status).toBe(404);
    }
  });

  it("lists one folder's files, and no folder it would not list", async () => {
    mkdirSync(path.join(space, "cast"));
    writeFileSync(path.join(space, "cast", "lina.md"), "# Lina\n");
    expect((await call("/files?folder=cast")).body.files).toEqual(["cast/lina.md"]);
    expect((await call("/files?folder=.pragma")).status).toBe(404);
    expect((await call("/files?folder=nope")).status).toBe(404);
  });

  // Unlistable means unreadable, and a private document must not be
  // distinguishable from an absent one — the refusal itself would confirm it.
  it("refuses what it would not list, identically", async () => {
    for (const target of ["secret.md", "broken.md", ".pragma/grants.json", "nope.md"]) {
      const { status, body } = await call(`/files/${target}`);
      expect(status).toBe(404);
      expect(body.error).toMatch(/No such file/);
    }
  });

  // The known escape for this class of endpoint: a percent-encoded separator
  // decoded into a whole path.
  it("rejects a malformed or traversing path before resolving it", async () => {
    for (const target of ["..%2F..%2Fetc%2Fpasswd", "%2Fetc%2Fpasswd", "../../etc/passwd"]) {
      const { status } = await call(`/files/${target}`);
      expect([400, 404]).toContain(status);
    }
  });

  it("runs a flow and returns its declared results", async () => {
    await setUnattended(space, flowSubject, true);
    const { status, body } = await call("/files/run.flow.html/run", { method: "POST", token: writeToken });
    expect(status).toBe(200);
    expect(body.results).toEqual([
      { nodeId: "load-1", nodeType: "loadNote", port: "raw", value: { type: "text", value: "the note body" } },
    ]);
    // Only what the flow exposes: every node's value would carry all it read.
    expect(Object.keys(body).sort()).toEqual(["errors", "results"]);
  });

  it("gives the generation log's runs, with what each read, to any token", async () => {
    await setUnattended(space, flowSubject, true);
    await call("/files/run.flow.html/run", { method: "POST", token: writeToken });
    const { status, body } = await call("/generations?flow=run.flow.html");
    expect(status).toBe(200);
    expect(body.keeping).toBe(true);
    expect(body.entries).toMatchObject([
      { type: "run", flow: "run.flow.html", started: "agent", outcome: "finished", reads: ["note.md"], calls: [] },
    ]);
    expect((await call("/generations?flow=other.flow.html")).body.entries).toEqual([]);

    saveGlobalConfig({ ...loadGlobalConfig(), keepGenerationLog: false });
    expect((await call("/generations")).body).toEqual({ keeping: false, entries: [] });
  });

  it("lists the flows allowed to run unattended, to any token", async () => {
    expect((await call("/runnable")).body.flows).toEqual([]);
    await setUnattended(space, flowSubject, true);
    expect((await call("/runnable")).body.flows).toEqual([
      {
        path: "run.flow.html",
        name: "Run",
        description: "",
        inputs: [],
        outputs: [{ name: "load-1.raw", label: "Load Note · raw" }],
      },
    ]);
  });

  it("refuses inputs the flow does not take, and a body that is not the run shape", async () => {
    await setUnattended(space, flowSubject, true);
    const run = (body: string) => call("/files/run.flow.html/run", { method: "POST", token: writeToken, body });

    const unknown = await run(JSON.stringify({ inputs: { "load-1.notePath": "hello.md" } }));
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatch(/takes no input "load-1\.notePath"\. It exposes no inputs/);

    for (const malformed of ["{not json", "[]", JSON.stringify({ inputs: ["x"] })]) {
      expect((await run(malformed)).status).toBe(400);
    }
    expect((await run(JSON.stringify({}))).status).toBe(200);
  });

  // Capability grants say what a run may touch, not that it may start with
  // nobody watching; that is its own grant.
  it("refuses to run a flow never allowed to run unattended", async () => {
    const { status, body } = await call("/files/run.flow.html/run", { method: "POST", token: writeToken });
    expect(status).toBe(403);
    expect(body.error).toMatch(/not allowed to run unattended/);
  });

  // Running can spend model budget and, with Write Note or Add Row nodes, change the space.
  it("refuses to run for a read-only token", async () => {
    const { status, body } = await call("/files/run.flow.html/run", { method: "POST" });
    expect(status).toBe(403);
    expect(body.error).toMatch(/read-only/);
  });

  it("refuses to run a document that is not runnable", async () => {
    const { status, body } = await call("/files/hello.md/run", { method: "POST", token: writeToken });
    expect(status).toBe(400);
    expect(body.error).toMatch(/not a runnable document/);
  });

  // Read as an empty graph, it would run nothing and answer as if it had worked.
  it("refuses to run a Flow whose graph doesn't parse", async () => {
    writeFileSync(path.join(space, "broken.flow.html"), BROKEN_FLOW);
    const { status, body } = await call("/files/broken.flow.html/run", { method: "POST", token: writeToken });
    expect(status).toBe(400);
    expect(body.error).toBe("broken.flow.html couldn't be read as a Flow, so it didn't run.");
  });

  it("answers 404 on an unknown route and 401 without a token", async () => {
    expect((await call("/nope")).status).toBe(404);
    expect((await fetch(`${base}/files`)).status).toBe(401);
  });

  // Read by the listener before either encoding sees it, so one cap holds for both.
  it("refuses a body over 4 MiB, on REST and MCP alike", async () => {
    const body = "x".repeat(4 * 1024 * 1024 + 1);
    for (const route of ["/files/run.flow.html/run", "/mcp"]) {
      const res = await call(route, { method: "POST", token: writeToken, body });
      expect(res.status).toBe(413);
      expect(res.body.error).toBe("Request body over 4 MiB");
    }
  });

  // One run at a time per flow, and a client that disconnects takes its run
  // with it, model call included.
  it("refuses a second run of a busy flow, and stops one whose client leaves", async () => {
    const model = await hungFlow(space, "hang.flow.html");
    const leaving = new AbortController();
    const first = fetch(`${base}/files/hang.flow.html/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${writeToken}` },
      signal: leaving.signal,
    }).catch(() => undefined);
    await vi.waitFor(() => expect(model.seen()).toBe(true));

    const second = await call("/files/hang.flow.html/run", { method: "POST", token: writeToken });
    expect(second.status).toBe(409);
    expect(second.body.error).toMatch(/already running/);

    leaving.abort();
    await first;
    await vi.waitFor(() => expect(model.closed()).toBe(true));
  });
});

// A request whose headers go now and whose body goes only when told, as a
// client holding a request open sends it. `status` settles with the answer,
// or fails when the connection is ended without one.
function heldOpen(token: string, port = endpoint?.port()): { send: () => Promise<number>; status: Promise<number> } {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const req = request({
    host: "127.0.0.1",
    port,
    path: "/mcp",
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "content-length": Buffer.byteLength(body),
    },
  });
  const status = new Promise<number>((resolve, reject) => {
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
  });
  req.flushHeaders();
  return {
    status,
    send: () => {
      req.end(body);
      return status;
    },
  };
}

// Long enough for the listener to have taken the headers and made its first
// check, which happens before it waits for the body.
const headersTaken = () => new Promise((resolve) => setTimeout(resolve, 150));

const tokenId = (secret: string) => findApiToken(loadGlobalConfig(), secret)?.id as string;

describe("a request held open", () => {
  it("is refused when its token is revoked while its body arrives", async () => {
    const pending = heldOpen(readOnlyToken);
    await headersTaken();
    const config = loadGlobalConfig();
    const revoked = tokenId(readOnlyToken);
    saveGlobalConfig({ ...config, apiTokens: config.apiTokens?.filter((token) => token.id !== revoked) });
    expect(await pending.send()).toBe(401);
  });

  it("is refused when the served space switches while its body arrives", async () => {
    const other = tempSpace("pragma-rest-other-");
    let served = space;
    await endpoint?.close();
    endpoint = await startAgentEndpoint(() => served);
    const pending = heldOpen(readOnlyToken, endpoint.port());
    await headersTaken();
    served = other;
    expect(await pending.send()).toBe(403);
  });

  it("ends when the endpoint is switched off, without waiting for its client", async () => {
    const pending = heldOpen(readOnlyToken);
    await headersTaken();
    const started = Date.now();
    await endpoint?.close();
    endpoint = undefined;
    expect(Date.now() - started).toBeLessThan(2000);
    await expect(pending.status).rejects.toThrow();
  });

  it("ends, run and model call included, when its token is revoked", async () => {
    const model = await hungFlow(space, "hang.flow.html");
    const running = fetch(`${base}/files/hang.flow.html/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${writeToken}` },
    });
    await vi.waitFor(() => expect(model.seen()).toBe(true));
    endpoint?.dropToken(tokenId(writeToken));
    await expect(running).rejects.toThrow();
    await vi.waitFor(() => expect(model.closed()).toBe(true));
  });
});
