import { type RequestOptions, request } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import * as protocol from "../../src/server/protocolSpec.ts";
import {
  type AgentRequest,
  type CommandResult,
  createAgentHost,
  RULES_NOT_IN_FORCE,
} from "../../src/server/workArea/agentHost.ts";
import { openPrivateMcp } from "../../src/server/workArea/privateMcp.ts";
import { workAreas } from "../support/workAreaFixtures.ts";

type Connection = Awaited<ReturnType<typeof openPrivateMcp>>;
const plan = "Notes/Plan.md";
const read = { name: "read_space_file", arguments: { path: plan } };
const edit = { name: "propose_edit_file", arguments: { path: plan, newContent: "revised" } };

async function open(invoke: AgentRequest["invoke"], writable = true, signal = new AbortController().signal) {
  const connection = await openPrivateMcp({ signal, invoke }, writable);
  onTestFinished(connection.close);
  return connection;
}

async function connect({ server }: Connection) {
  const client = new Client({ name: "test", version: "1" });
  onTestFinished(() => client.close());
  const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]));
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }));
  return client;
}

async function call(client: Client, command: { name: string; arguments: Record<string, unknown> }) {
  const result = await client.callTool(command);
  assert(Array.isArray(result.content) && result.content[0]?.type === "text");
  return { error: !!result.isError, text: result.content[0].text as string };
}

function send(
  { server }: Connection,
  options: RequestOptions = {},
  body: unknown = { jsonrpc: "2.0", id: 1, method: "tools/list" },
) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(
      server.url,
      {
        method: "POST",
        ...options,
        headers: {
          authorization: server.headers[0].value,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...options.headers,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end(options.method ? undefined : JSON.stringify(body));
  });
}

describe.each(workAreas)("private MCP on $storage", ({ create }) => {
  it("requires a Flow read even after looking up its spec, then returns validation feedback and stages a repair", async () => {
    const path = "Scene.flow.html";
    const flow = (text: string, name = "Scene") =>
      serializeFlowFile({
        version: "1.0",
        name,
        graph: { nodes: [{ id: "p", type: "prompt", position: { x: 0, y: 0 }, config: { text } }], edges: [] },
      });
    const backend = await create({ [path]: flow("Original") });
    const thread = backend.thread("private-thread");
    const host = createAgentHost(backend, thread, {
      async run({ invoke, writable, signal }) {
        const client = await connect(await open(invoke, writable, signal));
        const replace = (newContent: string) =>
          call(client, { name: "propose_edit_file", arguments: { path, newContent } });
        expect((await call(client, { name: "read_pragma_spec", arguments: { section: "flows" } })).error).toBe(false);
        expect((await replace(flow("Blind"))).error).toBe(true);
        expect((await call(client, { name: "read_space_file", arguments: { path } })).text).toContain("Original");
        expect(await replace(flow("Wrong", "Renamed"))).toMatchObject({
          error: true,
          text: expect.stringContaining("name and metadata"),
        });
        expect((await replace(flow("Revised"))).error).toBe(false);
        const change = (find: string, text: string) =>
          call(client, { name: "propose_edits", arguments: { path, changes: [{ find, replace: text }] } });
        expect(await change("Missing", "x")).toMatchObject({
          error: true,
          text: expect.stringMatching(/^The passage to find isn't in the document\. Nothing changed\./),
        });
        expect(await change('"name": "Scene"', '"name": "Renamed"')).toMatchObject({ error: true });
        expect((await change("Revised", "Revised twice")).error).toBe(false);
        return { status: "completed" };
      },
    });
    await host.prompt({
      turnId: "flow-turn",
      prompt: "Revise the prompt",
      signal: new AbortController().signal,
      grants: () => ({ read: [""], edit: [""] }),
    });
    expect(backend.working().readText(path)).toContain("Revised twice");
    expect(backend.kept().readText(path)).toBe(flow("Original"));
  });

  it("says that instructions an agent reads back aren't in force until the user keeps them", async () => {
    const path = "Notes/AGENTS.md";
    const backend = await create({ [path]: "Kept rules." });
    const thread = backend.thread("private-thread");
    const host = createAgentHost(backend, thread, {
      async run({ invoke, writable, signal }) {
        const client = await connect(await open(invoke, writable, signal));
        const rules = async () =>
          JSON.parse((await call(client, { name: "read_space_file", arguments: { path } })).text);
        expect(await rules()).toEqual({ path, content: "Kept rules." });
        const next = { path, newContent: "Waiting rules." };
        expect((await call(client, { name: "propose_edit_file", arguments: next })).error).toBe(false);
        expect(await rules()).toEqual({ path, content: "Waiting rules.", note: RULES_NOT_IN_FORCE });
        return { status: "completed" };
      },
    });
    const { signal } = new AbortController();
    const grants = () => ({ read: [""], edit: [""] });
    await host.prompt({ turnId: "rules-turn", prompt: "Revise", signal, grants });
  });

  it("invokes the bound host and returns only visible results and paths", async () => {
    const backend = await create({
      [plan]: "draft",
      "Notes/Secret.md": "---\nvisibility: private\n---\nsecret",
      "Other.md": "outside",
    });
    const thread = backend.thread("private-thread");
    const set = backend.begin(thread);
    let allowed = true;
    const host = createAgentHost(backend, thread, {
      async run({ invoke, signal }) {
        const connection = await openPrivateMcp({ invoke, signal, scope: "Notes" }, true);
        onTestFinished(connection.close);
        const client = await connect(connection);
        const listing = await client.listTools();
        expect(listing.tools[0].description).toContain('"Notes"');
        expect(listing.tools.map((tool) => tool.name)).toEqual([
          "list_space_files",
          "read_space_file",
          "search_space_passages",
          "read_pragma_spec",
          "propose_create_document",
          "propose_edits",
          "propose_edit_file",
        ]);
        expect(listing.tools.find((tool) => tool.name === "propose_edit_file")?.description).toContain(".flow.html");
        expect((await call(client, { name: "list_space_files", arguments: { path: "" } })).error).toBe(true);
        const listed = await call(client, { name: "list_space_files", arguments: { path: "Notes" } });
        expect(JSON.parse(listed.text)).toEqual({ paths: [plan], truncated: false });
        const found = await call(client, {
          name: "search_space_passages",
          arguments: { query: "draft secret outside" },
        });
        expect(JSON.parse(found.text)).toMatchObject({
          folders: ["Notes"],
          matches: [{ path: plan, line: 1, passage: "draft" }],
          references: [],
        });
        const secret = await call(client, { name: "read_space_file", arguments: { path: "Notes/Secret.md" } });
        expect(secret.error).toBe(true);
        expect(await call(client, { name: "read_space_file", arguments: { path: "Notes/Missing.md" } })).toEqual(
          secret,
        );
        expect((await call(client, edit)).error).toBe(true);
        expect(JSON.parse((await call(client, read)).text)).toEqual({ path: plan, content: "draft" });
        const changed = await call(client, edit);
        expect(changed.error).toBe(false);
        expect(changed.text).toContain("Staged");
        expect(changed.text).toContain(plan);
        const { by, operationId } = backend.review(set).operations[0];
        assert(by.kind === "assistant");
        for (const id of [operationId, by.call, set.threadId, set.setId, by.turn]) {
          assert(id);
          expect(changed.text).not.toContain(id);
        }
        const name = "Notes/New.md";
        expect(
          (await call(client, { name: "propose_create_document", arguments: { path: name, content: "new" } })).error,
        ).toBe(false);
        expect(JSON.parse((await call(client, read)).text).content).toBe("revised");
        allowed = false;
        expect((await call(client, read)).error).toBe(true);
        await connection.close();
        return { status: "completed" };
      },
    });
    await host.prompt({
      turnId: "private-turn",
      prompt: "Revise",
      signal: new AbortController().signal,
      grants: () => (allowed ? { read: ["Notes"], edit: ["Notes"] } : undefined),
    });
    expect(backend.kept().readText(plan)).toBe("draft");
    expect(backend.review(set).operations).toHaveLength(2);
  });
});

describe("per-turn MCP transport", () => {
  it("restricts the listener to one token, IPv4 loopback authority and exact POST path", async () => {
    const invoke = vi.fn<AgentRequest["invoke"]>();
    const first = await open(invoke);
    const second = await open(invoke);
    expect(first.server).toMatchObject({
      type: "http",
      name: "pragma",
      headers: [{ name: "Authorization", value: expect.stringMatching(/^Bearer \S+$/) }],
    });
    expect(first.server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const token = first.server.headers[0].value;
    expect(second.server.headers[0].value).not.toBe(token);
    expect(await send(first)).toBe(200);
    expect(await send(second, { headers: { authorization: token } })).toBe(401);
    expect(await send(first, { headers: { authorization: "", cookie: token } })).toBe(401);
    expect(await send(first, { headers: { Authorization: [token, token] } })).toBe(401);
    for (const headers of [
      { origin: "null" },
      { origin: new URL(first.server.url).origin },
      { host: "localhost" },
      { host: "127.0.0.1:1" },
      { "sec-fetch-site": "same-origin" },
    ]) {
      expect(await send(first, { headers })).toBe(403);
    }
    for (const path of ["/api/file", "/mcp/", "/mcp?token=abc", "/"]) {
      expect(await send(first, { path })).toBe(404);
    }
    for (const method of ["GET", "DELETE", "OPTIONS"]) expect(await send(first, { method })).toBe(405);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("reads only installed spec sections during a prompt, without granting a document read", async () => {
    const invoke = vi.fn<AgentRequest["invoke"]>();
    let prompting = false;
    const connection = await openPrivateMcp(
      { signal: new AbortController().signal, invoke, prompting: () => prompting },
      false,
    );
    onTestFinished(connection.close);
    const client = await connect(connection);
    const spec = (section: string) => call(client, { name: "read_pragma_spec", arguments: { section } });
    expect((await spec("flows")).error).toBe(true);
    prompting = true;
    expect((await spec("generateVideo")).text).toMatch(/^### `generateVideo`/);
    expect((await spec("flows")).error).toBe(false);
    expect((await spec("../Notes/Plan.md")).error).toBe(true);
    prompting = false;
    expect((await spec("flows")).error).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("omits the spec from MCP and adapter permissions when the installed docs are missing", async () => {
    const unavailable = vi.spyOn(protocol, "loadProtocolSpec").mockResolvedValueOnce(undefined);
    onTestFinished(() => unavailable.mockRestore());
    const connection = await open(vi.fn());
    const client = await connect(connection);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(Object.keys(connection.inputs));
    expect(names).not.toContain("read_pragma_spec");
  });

  it("omits writes when read-only and rejects unknown tools and forged arguments before dispatch", async () => {
    const invoke = vi.fn<AgentRequest["invoke"]>();
    const readonly = await connect(await open(invoke, false));
    expect((await readonly.listTools()).tools.map((t) => t.name)).toEqual([
      "list_space_files",
      "read_space_file",
      "search_space_passages",
      "read_pragma_spec",
    ]);
    expect((await call(readonly, edit)).error).toBe(true);
    const connection = await open(invoke);
    const client = await connect(connection);
    for (const command of [
      { name: "keep", arguments: {} },
      { name: "run_flow", arguments: { path: "Unsafe.flow.html" } },
      { name: "read_pragma_spec", arguments: { section: "flows", path: plan } },
      { name: "search_space_passages", arguments: { query: " " } },
      { name: "search_space_passages", arguments: { query: "draft", folder: "lib:test/" } },
      { name: "search_space_passages", arguments: { query: "draft", scope: "" } },
      { ...read, arguments: { path: plan, scope: "", threadId: "spoofed" } },
      { ...edit, arguments: { ...edit.arguments, actor: "user" } },
      { ...edit, arguments: { path: plan, newContent: 42 } },
      ...["/host/notes.md", "../Secret.md", "lib:test/Note.md", "C:\\Space\\Note.md", ".private/Note.md"].map(
        (path) => ({ name: "read_space_file", arguments: { path } }),
      ),
    ])
      expect((await call(client, command)).error).toBe(true);
    const envelope = { jsonrpc: "2.0", id: 2, method: "tools/call", params: edit };
    for (const body of [
      [envelope],
      { ...envelope, sandboxId: "spoofed" },
      { ...envelope, params: { ...edit, threadId: "spoofed" } },
      { ...envelope, params: { ...edit, arguments: { ...edit.arguments, ["__proto__"]: {} } } },
    ]) {
      expect(await send(connection, {}, body)).toBe(400);
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("withholds disk paths from errors and unexpected host responses", async () => {
    const invoke = vi
      .fn<AgentRequest["invoke"]>()
      .mockRejectedValueOnce(new Error("IO error on /host/secret"))
      .mockResolvedValueOnce({ kind: "read", path: "/host/secret", content: "bad" })
      .mockResolvedValueOnce({ kind: "list", paths: [plan, "../secret"], more: false });
    const client = await connect(await open(invoke));
    for (const command of [read, read, { name: "list_space_files", arguments: { path: "" } }]) {
      const result = await call(client, command);
      expect(result.error).toBe(true);
      expect(result.text).not.toMatch(/secret|bad|host/);
    }
  });

  it.each(["abort", "close"])("cuts off outstanding calls and refuses fresh requests on %s", async (action) => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const done = Promise.withResolvers<CommandResult>();
    const connection = await open(
      async () => {
        started.resolve();
        return done.promise;
      },
      true,
      controller.signal,
    );
    const client = await connect(connection);
    const pending = client.callTool(read).then(
      () => false,
      () => true,
    );
    await started.promise;
    if (action === "abort") controller.abort();
    else await connection.close();
    done.resolve({ kind: "read", path: plan, content: "late result" });
    expect(await pending).toBe(true);
    await expect(send(connection)).rejects.toThrow();
    await connection.close();
    await connection.close();
  });

  it("does not open an already cancelled turn", async () => {
    const signal = AbortSignal.abort();
    await expect(openPrivateMcp({ signal, invoke: vi.fn() }, true)).rejects.toThrow();
  });
});
