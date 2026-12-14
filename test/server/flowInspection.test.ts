import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSpaceId, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import type { AgentEndpoint } from "../../src/server/apiServer.ts";
import { grantStore } from "../../src/server/grantStore.ts";
import { type GrantSubject, grantCapability, setUnattended } from "../../src/server/grants.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { mintApiToken, startAgentEndpoint } from "../support/agentEndpoint.ts";
import { BROKEN_FLOW } from "../support/brokenFlow.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// Every case through both encodings, over real HTTP, with a read-only token
// and no leave to run unattended: inspecting reads, so neither is needed.
let space: string;
let endpoint: AgentEndpoint | undefined;
let base: string;
let token: string;
let client: Client;

const at = { x: 0, y: 0 };

// A Join whose text a Write Note would write; an image wired into a text pin;
// a node of a type this version lacks; and, behind a disabled node, a wire
// into a pin its target lacks.
const CHECKED: FlowGraph = {
  nodes: [
    {
      id: "join-1",
      type: "joinText",
      position: at,
      config: { text_1: "saved", text_2: "", text_3: "", separator: " " },
      exposed: ["text_1", "text"],
    },
    { id: "write-1", type: "writeNote", position: at, config: { notePath: "out.md" } },
    { id: "img-1", type: "loadImage", position: at, config: {} },
    { id: "show-1", type: "showText", position: at, config: {} },
    { id: "ghost-1", type: "futureNode", position: at, config: {} },
    { id: "off-1", type: "showText", position: at, config: {}, mode: "disabled" },
    { id: "off-2", type: "showText", position: at, config: {} },
  ],
  edges: [
    { id: "e1", source: "join-1", sourcePort: "text", target: "write-1", targetPort: "text" },
    { id: "e2", source: "img-1", sourcePort: "image", target: "show-1", targetPort: "text" },
    { id: "e3", source: "off-1", sourcePort: "text", target: "off-2", targetPort: "nope" },
  ],
};

function writeFlow(file: string, graph: FlowGraph, visibility?: string): void {
  writeFileSync(
    path.join(space, file),
    serializeFlowFile({
      version: "1.0",
      name: "Checked",
      metadata: visibility ? [{ key: "visibility", values: [visibility] }] : [],
      graph,
    }),
  );
}

async function subjectOf(file: string): Promise<GrantSubject> {
  return { path: file, contentHash: capabilityDigest((await readFlowFile(path.join(space, file))).graph) };
}

async function rest(file: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}/files/${file}/inspect`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function mcp(file: string, inputs?: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const result = (await client.callTool({ name: "inspect_flow", arguments: { path: file, inputs } })) as {
    content: { text: string }[];
    isError?: boolean;
  };
  return { text: result.content[0].text, isError: result.isError };
}

// One answer, the same in both encodings.
async function inspect(file: string, inputs?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const overRest = await rest(file, inputs === undefined ? undefined : { inputs });
  const overMcp = await mcp(file, inputs);
  expect(overRest.status).toBe(200);
  expect(overMcp.isError).toBeFalsy();
  expect(JSON.parse(overMcp.text)).toEqual(overRest.body);
  return overRest.body;
}

beforeEach(async () => {
  isolateConfig();
  space = tempSpace("pragma-inspect-space-");
  writeFileSync(path.join(space, "hello.md"), "# Hello\n");
  writeFlow("checked.flow.html", CHECKED);
  writeFlow("empty.flow.html", { nodes: [], edges: [] });
  writeFlow("secret.flow.html", CHECKED, "private");
  writeFileSync(path.join(space, "broken.flow.html"), BROKEN_FLOW);

  token = mintApiToken(space, { label: "reader" });
  endpoint = await startAgentEndpoint(() => space);
  base = `http://127.0.0.1:${endpoint.port()}`;
  client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
});

afterEach(async () => {
  await client?.close();
});

describe("inspecting a flow over MCP and REST", () => {
  it("reports each problem with its code and place, marking what a run never reaches", async () => {
    const inspection = await inspect("checked.flow.html");
    expect(inspection).toMatchObject({
      path: "checked.flow.html",
      nodes: 7,
      inputs: [{ name: "join-1.text_1", label: "Join Text · text_1", type: "text" }],
      outputs: [{ name: "join-1.text", label: "Join Text · text" }],
    });
    expect(inspection.problems).toEqual([
      {
        code: "typeMismatch",
        node: "show-1",
        wire: { source: "img-1", sourcePort: "image", target: "show-1", targetPort: "text" },
        pin: "text",
        message: expect.stringMatching(/^Show Text "show-1": Load Image's image is wired into text/),
        appliesToRun: true,
      },
      {
        code: "unknownType",
        node: "ghost-1",
        message: '"ghost-1" is a futureNode node, a type this version of Pragma doesn\'t have.',
        appliesToRun: true,
      },
      {
        code: "missingInput",
        node: "off-2",
        wire: { source: "off-1", sourcePort: "text", target: "off-2", targetPort: "nope" },
        pin: "nope",
        message: 'Show Text "off-2": a wire goes into "nope", a pin it doesn\'t have.',
        appliesToRun: false,
      },
    ]);
  });

  it("says what a run would still be checked for, as the grants stand", async () => {
    const before = (await inspect("checked.flow.html")).run;
    expect(before).toEqual({
      unattended: { allowed: false },
      capabilities: [{ node: "write-1", type: "writeDocument", path: expect.any(String), granted: false }],
      needsUser: [{ node: "img-1", need: "pickedImage" }],
    });

    const subject = await subjectOf("checked.flow.html");
    const [need] = (before as { capabilities: { type: string; path: string }[] }).capabilities;
    await grantCapability(space, subject, `${need.type}:${need.path}`);
    await setUnattended(space, subject, true, "2999-01-01");
    expect((await inspect("checked.flow.html")).run).toEqual({
      unattended: { allowed: true, until: "2999-01-01" },
      capabilities: [{ ...need, node: "write-1", granted: true }],
      needsUser: [{ node: "img-1", need: "pickedImage" }],
    });
  });

  it("names each node that needs what only a user gives", async () => {
    writeFlow("toolkit.flow.html", {
      nodes: [
        { id: "doc-1", type: "currentDocument", position: at, config: {} },
        { id: "show-1", type: "showText", position: at, config: {} },
      ],
      edges: [{ id: "e1", source: "doc-1", sourcePort: "selection", target: "show-1", targetPort: "text" }],
    });
    expect((await inspect("toolkit.flow.html")).run).toMatchObject({
      needsUser: [{ node: "doc-1", need: "document" }],
    });
  });

  it("validates inputs as a run would, and says so rather than refusing", async () => {
    expect((await inspect("checked.flow.html", { "join-1.text_1": "given" })).run).not.toHaveProperty("inputError");
    expect((await inspect("checked.flow.html", { "join-1.text_1": 5 })).run).toMatchObject({
      inputError: 'Input "join-1.text_1" takes a string.',
    });
    expect((await inspect("checked.flow.html", { "join-1.separator": "-" })).run).toMatchObject({
      inputError: 'This flow takes no input "join-1.separator". It takes: join-1.text_1.',
    });
  });

  it("keeps the findings when an input is a value no input takes", async () => {
    const int = { id: "int-1", type: "int", position: at, config: { value: "1" }, exposed: ["value"] };
    writeFlow("counted.flow.html", { ...CHECKED, nodes: [...CHECKED.nodes, int] });
    for (const value of [1.5, null, ["a"]]) {
      const inspection = await inspect("counted.flow.html", { "int-1.value": value });
      expect(inspection.run).toMatchObject({ inputError: 'Input "int-1.value" takes a whole number.' });
      expect(inspection.problems).toContainEqual(expect.objectContaining({ code: "unknownType", node: "ghost-1" }));
    }
  });

  it("tells an empty Flow from one whose graph doesn't parse", async () => {
    expect(await inspect("empty.flow.html")).toEqual({
      path: "empty.flow.html",
      nodes: 0,
      inputs: [],
      outputs: [],
      problems: [],
      run: { unattended: { allowed: false }, capabilities: [], needsUser: [] },
    });
    expect(await inspect("broken.flow.html")).toEqual({
      path: "broken.flow.html",
      problems: [{ code: "unreadable", message: "broken.flow.html couldn't be read as a Flow." }],
    });
  });

  it("answers a private Flow as it answers a missing one", async () => {
    for (const file of ["secret.flow.html", "gone.flow.html"]) {
      expect(await rest(file)).toEqual({ status: 404, body: { error: `No such file: ${file}` } });
      expect(await mcp(file)).toEqual({ text: `No such flow: ${file}`, isError: true });
    }
  });

  it("refuses a document that isn't a Flow, and a body that isn't a run's", async () => {
    expect(await rest("hello.md")).toEqual({ status: 400, body: { error: "hello.md is not a Flow." } });
    expect(await mcp("hello.md")).toEqual({ text: "No such flow: hello.md", isError: true });
    expect((await rest("checked.flow.html", "{not json")).status).toBe(400);
  });

  it("starts nothing, writes nothing, records no run and grants nothing", async () => {
    const spaceId = findSpaceId(loadGlobalConfig(), space) as string;
    await inspect("checked.flow.html", { "join-1.text_1": "given" });
    await inspect("empty.flow.html");

    expect(existsSync(path.join(space, "out.md"))).toBe(false);
    for (const file of ["checked.flow.html", "empty.flow.html"]) {
      expect(await grantStore().get(spaceId, file)).toBeUndefined();
    }
    const log = await fetch(`${base}/generations`, { headers: { authorization: `Bearer ${token}` } });
    expect(((await log.json()) as { entries: unknown[] }).entries).toEqual([]);
  });
});
