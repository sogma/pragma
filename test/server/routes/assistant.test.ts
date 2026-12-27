import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  ChatResponse,
  ChatTurnProgress,
  SpaceChangesResponse,
  ThreadLogResponse,
  ThreadReviewResponse,
} from "../../../src/protocol/api.ts";
import { serializeFlowFile } from "../../../src/protocol/flowHtml.ts";
import type { ModelProvider } from "../../../src/protocol/modelProvider.ts";
import { suggestNextPrompt } from "../../../src/server/chatSuggestion.ts";
import { type ImageProcessor, installImageProcessor } from "../../../src/server/imageProcessor.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../../src/server/routes.ts";
import { createSharpImageProcessor } from "../../../src/server/sharpImageProcessor.ts";
import * as webPages from "../../../src/server/webPages.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";
import { giveSpaceLibraries } from "../../support/libraries.ts";
import { scriptedAssistant } from "../../support/scriptedAssistant.ts";

// Every model resolves to the one a test sets, so a turn runs with no
// provider configured.
const resolvedTo = vi.hoisted(() => ({
  model: undefined as unknown,
  provider: undefined as ModelProvider | undefined,
  effortLevels: [] as string[],
  maxTokens: undefined as number | undefined,
}));
vi.mock("../../../src/protocol/modelProvider.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModel: () => ({
    languageModel: resolvedTo.model,
    provider: resolvedTo.provider,
    effortLevels: resolvedTo.effortLevels,
    wireModel: "mock",
    connection: { maxTokens: resolvedTo.maxTokens },
  }),
  // Opening reads a key; the stand-in model needs none.
  openModel: async (model: unknown) => model,
}));
vi.mock("../../../src/server/chatSuggestion.ts", () => ({ suggestNextPrompt: vi.fn() }));
// The model names a new thread after the reply is sent, and that call's log
// line would bring back a config folder its test had already removed.
vi.mock("../../../src/server/threads.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  titleWith: () => async () => undefined,
}));

let spaceRoot: string;
let configDir: string;

beforeEach(() => {
  configDir = isolateConfig();
  spaceRoot = tempSpace("pragma-assistant-");
  resolvedTo.provider = undefined;
  resolvedTo.effortLevels = [];
  resolvedTo.maxTokens = undefined;
});

// A turn names its thread; each starts one of its own.
const newThreadId = () => randomBytes(16).toString("hex");

const answering = (text: string) => scriptedAssistant([], text);

it.each([false, true])("proposes a video for each selected Table row with editor sandbox %s", async (editorSandbox) => {
  const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox });
  const thread = newThreadId();
  const name = "Scenes.flow.html";
  const file = path.join(spaceRoot, name);
  const node = (type: string, column: number, config = {}) => ({
    id: type,
    type,
    position: { x: 400 * column, y: 0 },
    config,
  });
  const wire = (source: string, sourcePort: string, target: string, targetPort: string) => ({
    id: `${source}-${target}`,
    source,
    sourcePort,
    target,
    targetPort,
  });
  const button = node("button", 0, { requireSelection: "true" });
  const before = serializeFlowFile({ version: "1.0", graph: { nodes: [button], edges: [] } });
  const newContent = serializeFlowFile({
    version: "1.0",
    graph: {
      nodes: [
        button,
        node("forEach", 1),
        node("getField", 2, { field1Key: "description" }),
        node("prompt", 3),
        node("generateVideo", 4, { outputFolderPath: "Renders" }),
        node("forEachEnd", 5, { forEach: "forEach" }),
      ],
      edges: [
        wire("button", "selected_rows", "forEach", "list"),
        wire("forEach", "item", "getField", "object"),
        wire("getField", "field_1", "prompt", "text"),
        wire("prompt", "prompt", "generateVideo", "prompt"),
        wire("generateVideo", "path", "forEachEnd", "value_1"),
      ],
    },
  });
  mkdirSync(path.join(spaceRoot, "Renders"));
  writeFileSync(file, before);
  const model = scriptedAssistant([
    { name: "read_pragma_spec", input: { section: "generateVideo" } },
    { name: "read_space_file", input: { path: name } },
    { name: "propose_edit_file", input: { path: name, newContent } },
  ]);
  resolvedTo.model = model;
  const response = await app.request(`/api/chat?flowPath=${name}&node=button`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      thread,
      scope: "",
      model: "mock/model",
      mode: "suggesting",
      message: "Add a video for each selected row",
    }),
  });
  expect(response.status).toBe(200);
  expect(JSON.stringify(model.doStreamCalls[0].prompt)).toContain("selected the Button node");
  expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain("outputFolderPath");
  expect(readFileSync(file, "utf8")).toBe(before);
  const result = (await response.json()) as ChatResponse;
  if (!editorSandbox) {
    expect(result.changes).toMatchObject([{ path: name, before, newContent }]);
    return;
  }
  expect(result.changes).toBeUndefined();
  const remounted = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox });
  const review = (await (await remounted.request(`/api/threads/review?id=${thread}`)).json()) as ThreadReviewResponse;
  expect(review.changes).toMatchObject([{ path: name, before, after: newContent }]);
  expect((await remounted.request(`/api/file?path=${name}`)).status).toBe(409);
  const kept = await remounted.request("/api/threads/review", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: thread, setId: review.setId, version: review.version, action: "keep", outside: [] }),
  });
  expect(kept.status).toBe(204);
  expect(readFileSync(file, "utf8")).toBe(newContent);
  expect((await remounted.request(`/api/file?path=${name}`)).status).toBe(200);
});

describe("built-in chat activity in space changes", () => {
  const mount = (root: string, editorSandbox: boolean) =>
    createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox, changes: { version: () => "stable" } });
  const ask = (app: SpaceApp, thread: string) =>
    app.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ thread, scope: "", message: "Revise the draft", model: "mock/model", mode: "suggesting" }),
    });
  async function turns(app: SpaceApp) {
    const response = await app.request("/api/space/changes");
    expect(response.status).toBe(200);
    return ((await response.json()) as SpaceChangesResponse).turns ?? [];
  }

  it.each([false, true])(
    "reports live counts only in the turn's space and view with editor sandbox %s",
    async (sandbox) => {
      const app = mount(spaceRoot, sandbox);
      const otherSpace = mount(tempSpace(), sandbox);
      const otherView = mount(spaceRoot, !sandbox);
      const thread = newThreadId();
      const name = "Draft.md";
      writeFileSync(path.join(spaceRoot, name), "Original.");
      const seen: ChatTurnProgress[][] = [];
      const elsewhere: ChatTurnProgress[] = [];
      const poll = async () => {
        seen.push(await turns(app));
        elsewhere.push(...(await turns(otherSpace)), ...(await turns(otherView)));
      };
      const read = { name: "read_space_file", input: { path: name }, before: poll };
      resolvedTo.model = scriptedAssistant([
        { name: "list_space_files", input: sandbox ? { path: "" } : {}, before: poll },
        read,
        { name: "propose_edit_file", input: { path: name, newContent: "Revised." }, before: poll },
        read,
      ]);
      expect((await ask(app, thread)).status).toBe(200);
      const turn = seen[0]?.[0]?.turn;
      expect(turn).toEqual(expect.any(String));
      const initial = { thread, turn, phase: "working", listed: 0, read: 0, staged: 0, written: 0 };
      expect(seen).toEqual([
        [initial],
        [{ ...initial, listed: 1 }],
        [{ ...initial, listed: 1, read: 1 }],
        [{ ...initial, listed: 1, read: 1, staged: 1 }],
      ]);
      expect(elsewhere).toEqual([]);
      expect(await turns(app)).toEqual([]);
    },
  );

  it.each([false, true])("clears a failed turn with editor sandbox %s", async (sandbox) => {
    const app = mount(spaceRoot, sandbox);
    const thread = newThreadId();
    let active: ChatTurnProgress[] = [];
    const model = answering("Unused");
    vi.spyOn(model, "doStream").mockImplementation(async () => {
      active = await turns(app);
      throw new Error("provider failure");
    });
    resolvedTo.model = model;
    const response = await ask(app, thread);
    expect(response.status).toBe(500);
    expect(await response.text()).toContain("provider failure");
    expect(active).toMatchObject([{ thread, phase: "working" }]);
    expect(await turns(app)).toEqual([]);
  });
});

describe("stopping a built-in turn", () => {
  const post = (app: SpaceApp, url: string, body: object, headers: Record<string, string> = {}) =>
    app.request(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  it.each([
    { editorSandbox: true, ownMachine: true },
    { editorSandbox: false, ownMachine: true },
    { editorSandbox: false, ownMachine: false },
  ])("ends it between steps, keeps what it cost and frees the thread: %o", async (host) => {
    const app = createSpaceApiRoutes(spaceRoot, undefined, host);
    const thread = newThreadId();
    const turn = newThreadId();
    const list = { name: "list_space_files", input: {} };
    // A remote host answers plain HTTP behind an https address of its own.
    const from: Record<string, string> = host.ownMachine ? {} : { origin: "https://pragma.example" };
    const stop = async () => {
      expect((await post(app, "/api/threads/stop", { thread, turn: newThreadId() }, from)).status).toBe(409);
      expect((await post(app, "/api/threads/stop", { thread, turn }, from)).status).toBe(204);
    };
    const model = scriptedAssistant([list, { ...list, before: stop }, list]);
    resolvedTo.model = model;
    const asked = { thread, turn, scope: "", message: "List it", model: "mock/model", mode: "suggesting" };

    const response = await post(app, "/api/chat", asked);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      message: "You stopped the assistant.",
      stopped: true,
      usage: { partial: true },
    });
    expect(model.doStreamCalls).toHaveLength(2);
    expect((await post(app, "/api/threads/stop", { thread, turn }, from)).status).toBe(409);
    const log = (await (await app.request(`/api/threads/open?id=${thread}`)).json()) as ThreadLogResponse;
    expect(log.entries).toMatchObject([{ kind: "asked" }, { kind: "failed", stopped: true }]);

    resolvedTo.model = answering("Listed.");
    const next = await post(app, "/api/chat", { ...asked, turn: newThreadId(), message: "Go on" });
    expect(await next.json()).toMatchObject({ reply: "Listed." });
  });

  it.each(["suggesting", "editing"])("leaves what it had changed by then, in %s", async (mode) => {
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox: true });
    const thread = newThreadId();
    const turn = newThreadId();
    const card = { name: "propose_create_document", input: { path: "Card.md", content: "# Card\n" } };
    const stop = async () => {
      expect((await post(app, "/api/threads/stop", { thread, turn })).status).toBe(204);
    };
    resolvedTo.model = scriptedAssistant([card, { name: "list_space_files", input: {}, before: stop }]);
    const asked = { thread, turn, scope: "", message: "Make a card", model: "mock/model", mode };
    expect((await post(app, "/api/chat", asked)).status).toBe(409);

    const review = (await (await app.request(`/api/threads/review?id=${thread}`)).json()) as ThreadReviewResponse;
    const log = (await (await app.request(`/api/threads/open?id=${thread}`)).json()) as ThreadLogResponse;
    const written = log.entries.flatMap((entry) => (entry.kind === "written" ? entry.changes : []));
    const change = { path: "Card.md" };
    expect(review.changes ?? []).toMatchObject(mode === "suggesting" ? [change] : []);
    expect(written).toMatchObject(mode === "editing" ? [{ ...change, state: "made" }] : []);
  });
});

describe("next prompt suggestions", () => {
  function conversation() {
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const thread = newThreadId();
    vi.mocked(suggestNextPrompt).mockClear().mockResolvedValue("Which claims need sources?");
    const post = async (url: string, body: unknown, status = 200) => {
      const response = await app.request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status, url).toBe(status);
      return response;
    };
    const send = async (message: string, reply: string, model = "mock/model") => {
      resolvedTo.model = answering(reply);
      const response = await post("/api/chat", { thread, scope: "", message, model });
      return (await response.json()) as ChatResponse;
    };
    const suggest = async (suggestionId: string | undefined) =>
      (await post("/api/threads/suggest", { id: thread, suggestionId })).json();
    return { app, thread, post, send, suggest };
  }

  it("predicts once for the latest turn, from its model and the last two exchanges alone", async () => {
    const { app, thread, post, send, suggest } = conversation();
    await send("Start a draft", "Draft started.");
    const previous = await send("Review it", "Two claims need evidence.");
    await post("/api/threads/record", { id: thread, note: "The user accepted the change to draft.md." }, 204);
    const latest = await send("What else?", "The ending is unclear.", "mock/reviewer");
    expect(latest).toMatchObject({ reply: "The ending is unclear.", suggestionId: expect.any(String) });
    expect(await suggest(previous.suggestionId)).toEqual({});
    expect(suggestNextPrompt).not.toHaveBeenCalled();

    expect(await suggest(latest.suggestionId)).toEqual({ suggestion: "Which claims need sources?" });
    expect(await suggest(latest.suggestionId)).toEqual({});
    const log = (await (await app.request(`/api/threads/open?id=${thread}`)).json()) as ThreadLogResponse;
    expect(latest.usage).toEqual({ input: 1, output: 1 });
    expect(log.entries.at(-1)).toEqual({ kind: "answered", reply: latest.reply, usage: latest.usage });
    expect(suggestNextPrompt).toHaveBeenCalledOnce();
    expect(vi.mocked(suggestNextPrompt).mock.calls[0][0]).toEqual({
      spaceId: expect.any(String),
      thread,
      scope: "",
      model: "mock/reviewer",
      messages: [
        { role: "user", content: "Review it" },
        { role: "assistant", content: previous.reply },
        { role: "user", content: "What else?" },
        { role: "assistant", content: latest.reply },
      ],
    });
  });

  it("honors an opt-out even for a reply already shown", async () => {
    const { send, post, suggest } = conversation();
    const first = await send("Review this", "Check the sources.");
    await post("/api/chat/settings", { promptSuggestions: false }, 204);
    expect(await suggest(first.suggestionId)).toEqual({});
    expect(await send("What else?", "Nothing else.")).not.toHaveProperty("suggestionId");
    expect(suggestNextPrompt).not.toHaveBeenCalled();
  });

  it("refuses a duplicate while predicting and drops the result if another turn starts", async () => {
    const { send, suggest } = conversation();
    const { suggestionId } = await send("Review this", "Check the sources.");
    const prediction = Promise.withResolvers<string>();
    vi.mocked(suggestNextPrompt).mockReturnValueOnce(prediction.promise);
    const pending = suggest(suggestionId);
    await vi.waitFor(() => expect(suggestNextPrompt).toHaveBeenCalledOnce());
    expect(await suggest(suggestionId)).toEqual({});
    await send("Summarize it", "Here is the summary.");
    expect(vi.mocked(suggestNextPrompt).mock.calls[0][1].aborted).toBe(true);
    prediction.resolve("Which claims need sources?");
    expect(await pending).toEqual({});
    expect(suggestNextPrompt).toHaveBeenCalledOnce();
  });

  it("requires both a valid thread id and a suggestion id", async () => {
    const { thread, post, send } = conversation();
    const { suggestionId } = await send("Review this", "Check the sources.");
    await post("/api/threads/suggest", { id: "invalid", suggestionId }, 400);
    await post("/api/threads/suggest", { id: thread }, 400);
    expect(suggestNextPrompt).not.toHaveBeenCalled();
  });
});

describe("reading earlier chat attachments", () => {
  const read = (name: string) => ({ name: "read_chat_attachment", input: { name, offset: 0, length: 7 } });

  async function upload(app: SpaceApp, thread: string, name: string, body: string) {
    const res = await app.request(`/api/threads/files?id=${thread}&name=${name}`, { method: "POST", body });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name });
  }

  async function ask(
    app: SpaceApp,
    thread: string,
    message: string,
    model: ReturnType<typeof scriptedAssistant>,
    file?: string,
  ) {
    resolvedTo.model = model;
    const res = await app.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ thread, scope: "", message, model: "mock/model", attached: file ? [{ file }] : [] }),
    });
    expect(res.status, res.ok ? message : await res.text()).toBe(200);
    return (await res.json()) as ChatResponse;
  }

  it.each([false, true])(
    "sends the text once, then reads just the requested range with editor sandbox %s",
    async (editorSandbox) => {
      const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox });
      const thread = newThreadId();
      const body = "Orchard in spring";
      await upload(app, thread, "notes.md", body);
      const first = answering("Seen.");
      await ask(app, thread, "Read this.", first, "notes.md");
      expect(JSON.stringify(first.doStreamCalls[0].prompt)).toContain(body);
      expect(first.doStreamCalls[0].tools?.map((tool) => tool.name)).not.toContain("read_chat_attachment");

      const named = answering("Seen again.");
      await ask(app, thread, "Quote notes.md.", named);
      const call = named.doStreamCalls[0];
      expect(call.prompt.at(-1)).toMatchObject({
        role: "user",
        content: [{ text: expect.stringContaining(`<attached>\n${body}\n</attached>`) }],
      });
      expect(JSON.stringify(call.prompt.slice(0, -1))).not.toContain(body);
      expect(call.tools?.map((tool) => tool.name)).not.toContain("read_chat_attachment");

      const followUp = scriptedAssistant([read("notes.md")]);
      await ask(app, thread, "What was the first word?", followUp);
      const { prompt, tools } = followUp.doStreamCalls[0];
      expect(JSON.stringify(prompt.find((message) => message.role === "user"))).toContain("notes.md");
      expect(JSON.stringify(prompt)).not.toContain("Orchard");
      expect(tools?.map((tool) => tool.name)).toContain("read_chat_attachment");
      expect(followUp.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [{ output: { type: "json", value: { offset: 0, text: "Orchard", next: 7 } } }],
      });

      const later = answering("Done.");
      await ask(app, thread, "What next?", later);
      const history = JSON.stringify(later.doStreamCalls[0].prompt);
      expect(history).toContain("notes.md");
      expect(history).not.toContain("Orchard");
    },
  );

  it.each([false, true])(
    "refers back to a supplied file while keeping other attachments readable with editor sandbox %s",
    async (editorSandbox) => {
      const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox });
      const thread = newThreadId();
      const body = `Orchard in spring\n${"Keep the new trees watered. ".repeat(50)}`;
      await upload(app, thread, "notes.md", body);
      await ask(app, thread, "Read this.", answering("Seen."), "notes.md");
      await upload(app, thread, "dates.txt", "Tuesday after lunch");
      await ask(app, thread, "And this.", answering("Seen."), "dates.txt");

      const reread = { name: "read_chat_attachment", input: { name: "notes.md" } };
      const quote = scriptedAssistant([reread, reread, read("dates.txt")]);
      await ask(app, thread, "Quote notes.md.", quote);
      const [first, second, third, fourth] = quote.doStreamCalls;
      expect(first.prompt.at(-1)).toMatchObject({
        role: "user",
        content: [{ text: expect.stringContaining(`<attached>\n${body}\n</attached>`) }],
      });
      expect(JSON.stringify(first.prompt)).not.toContain("Tuesday");
      const reference = expect.stringMatching(/same text.*complete attachment/i);
      for (const { prompt } of [second, third]) {
        expect(prompt.at(-1)).toMatchObject({
          content: [{ output: { type: "json", value: { offset: 0, text: reference } } }],
        });
        expect(JSON.stringify(prompt).split("Orchard in spring")).toHaveLength(2);
      }
      expect(fourth.prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "json", value: { offset: 0, text: "Tuesday", next: 7 } } }],
      });

      const later = scriptedAssistant([reread]);
      await ask(app, thread, "Check again.", later);
      expect(JSON.stringify(later.doStreamCalls[0].prompt)).not.toMatch(
        /Orchard in spring|same text.*complete attachment/i,
      );
      expect(later.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "json", value: { offset: 0, text: body } } }],
      });
    },
  );

  it.each([false, true])(
    "includes just the named section of an earlier attachment with editor sandbox %s",
    async (editorSandbox) => {
      const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox });
      const thread = newThreadId();
      const discounts = `### Discounts\nMembers save $5.\n${"Bring your card. ".repeat(70).trim()}`;
      const pricing = `## Pricing\nA pass costs $35.\n\n${discounts}`;
      const terms = "## Terms\nRefunds until May.";
      const body = `# Brief\n\n${"Earlier notes. ".repeat(800)}\n\n${pricing}\n\n${terms}`;
      await upload(app, thread, "brief.md", body);
      await ask(app, thread, "Read this.", answering("Seen."), "brief.md");

      const name = "read_chat_attachment";
      const reread = { name, input: { name: "brief.md", section: "Pricing" } };
      const nested = { name, input: { name: "brief.md", section: "Discounts" } };
      const quote = scriptedAssistant([
        reread,
        reread,
        nested,
        { name, input: { name: "brief.md", section: "terms" } },
      ]);
      await ask(app, thread, "Quote brief.md#pricing.", quote);
      const [first, second, third, fourth, fifth] = quote.doStreamCalls;
      expect(first.prompt.at(-1)).toMatchObject({
        role: "user",
        content: [{ text: expect.stringContaining(`<attached>\n${pricing}\n</attached>`) }],
      });
      expect(JSON.stringify(first.prompt)).not.toMatch(/Earlier notes|Refunds until May/);
      expect(first.tools?.map((tool) => tool.name)).toContain(name);
      const section = /same text.*attachment section/i;
      for (const [{ prompt }, pattern] of [
        [second, section],
        [third, section],
        [fourth, /same text.*#pricing/i],
      ] as const) {
        const reference = expect.stringMatching(pattern);
        expect(prompt.at(-1)).toMatchObject({
          content: [{ output: { type: "json", value: { offset: 0, text: reference } } }],
        });
        expect(JSON.stringify(prompt).split("Members save $5.")).toHaveLength(2);
      }
      expect(fifth.prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "json", value: { offset: 0, text: terms } } }],
      });

      const later = scriptedAssistant([nested]);
      await ask(app, thread, "Continue.", later);
      expect(JSON.stringify(later.doStreamCalls[0].prompt)).not.toMatch(/A pass costs|Members save|Refunds until May/);
      expect(later.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "json", value: { offset: 0, text: discounts } } }],
      });
    },
  );

  it.each([false, true])(
    "points repeated page reads to the full result in history with editor sandbox %s",
    async (editorSandbox) => {
      const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox });
      const thread = newThreadId();
      const url = "https://site.example/guide";
      const markdown = "The guide covers lodging. ".repeat(100);
      const download = vi
        .spyOn(webPages, "fetchWebpage")
        .mockResolvedValue({ url, title: "Guide", markdown, cut: false });
      onTestFinished(() => download.mockRestore());
      const page = { name: "read_webpage", input: { urls: [url], query: "lodging" } };
      const first = await ask(app, thread, `Read ${url}`, scriptedAssistant([page]));
      const again = scriptedAssistant([page, page]);
      const response = await ask(app, thread, "Check it again.", again);
      expect(response.readPages).toEqual(first.readPages);
      expect(download).toHaveBeenCalledTimes(1);
      for (const { prompt } of again.doStreamCalls.slice(1)) {
        expect(JSON.stringify(prompt)).toContain("[Web result 1]");
        expect(JSON.stringify(prompt).split(markdown)).toHaveLength(2);
        expect(prompt.at(-1)).toMatchObject({
          role: "tool",
          content: [{ output: { type: "text", value: "[Same as web result 1]" } }],
        });
      }

      const refresh = scriptedAssistant([{ ...page, input: { ...page.input, fresh: true } }]);
      await ask(app, thread, "Fetch a fresh copy.", refresh);
      expect(download).toHaveBeenCalledTimes(2);
      expect(refresh.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "text", value: expect.stringContaining(markdown) } }],
      });
    },
  );

  it.each([false, true])(
    "reads an older web result locally by number with editor sandbox %s",
    async (editorSandbox) => {
      const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true, editorSandbox });
      const thread = newThreadId();
      const url = "https://site.example/guide";
      const markdown = `${"First. ".repeat(500)}Hidden detail.${"Last. ".repeat(500)}`;
      const download = vi
        .spyOn(webPages, "fetchWebpage")
        .mockResolvedValue({ url, title: "Guide", markdown, cut: false });
      onTestFinished(() => download.mockRestore());
      const page = { name: "read_webpage", input: { urls: [url], query: "lodging" } };
      await ask(app, thread, `Read ${url}`, scriptedAssistant([page]));
      for (let i = 0; i < 4; i++) {
        const recent = answering("OK.");
        await ask(app, thread, "Continue.", recent);
        expect(JSON.stringify(recent.doStreamCalls[0].prompt)).toContain("Hidden detail.");
        expect(recent.doStreamCalls[0].tools?.map((tool) => tool.name)).not.toContain("read_web_result");
      }
      const name = "read_web_result";
      const named = answering("Here it is.");
      const quoted = await ask(app, thread, "Quote web result 1.", named);
      expect(named.doStreamCalls).toHaveLength(1);
      expect(JSON.stringify(named.doStreamCalls[0].prompt)).toContain("Hidden detail.");
      expect(named.doStreamCalls[0].tools?.map((tool) => tool.name)).not.toContain(name);
      expect(quoted.readPages).toBeUndefined();

      const passage = { name, input: { result: 1, query: "Hidden detail.", length: 14 } };
      const model = scriptedAssistant([passage, { name, input: { result: 2 } }]);
      const response = await ask(app, thread, "Find that detail.", model);
      const [before, found, missing] = model.doStreamCalls;
      expect(before.tools?.map((tool) => tool.name)).toContain(name);
      expect(JSON.stringify(before.prompt)).toContain("read_web_result 1");
      expect(JSON.stringify(before.prompt)).not.toContain("Hidden detail.");
      expect(found.prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "json", value: { result: 1, text: "Hidden detail." } } }],
      });
      expect(missing.prompt.at(-1)).toMatchObject({ content: [{ output: { type: "error-text" } }] });
      expect(response.readPages).toBeUndefined();

      const again = scriptedAssistant([page]);
      await ask(app, thread, "Read the whole page.", again);
      expect(again.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "text", value: expect.stringContaining(markdown) } }],
      });
      expect(download).toHaveBeenCalledTimes(1);
    },
  );

  it("reuses a saved page answer without downloading it or charging for another distillation", async () => {
    const thread = newThreadId();
    const url = "https://site.example/prices";
    const query = "What does Pro cost?";
    const answer = "Pro costs $9 a month.";
    const markdown = `## Prices\n\n${answer}\n\n${"Terms. ".repeat(2_000)}`;
    const download = vi
      .spyOn(webPages, "fetchWebpage")
      .mockResolvedValue({ url, title: "Prices", markdown, cut: false });
    onTestFinished(() => download.mockRestore());
    const distill = vi.fn(async () => ({ text: answer, usage: { input: 100, output: 7 } }));
    resolvedTo.provider = { complete: distill };

    const readPage = async (message: string) => {
      const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
      const model = scriptedAssistant([{ name: "read_webpage", input: { urls: [url], query } }]);
      const response = await ask(app, thread, message, model);
      expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [{ output: { type: "text", value: expect.stringContaining(answer) } }],
      });
      return response;
    };

    const first = await readPage(`${query} See ${url}`);
    expect(first.readPages).toMatchObject([{ url, file: "Prices.md", query, answer }]);
    expect(first.usage).toEqual({ input: 102, output: 9 });
    const again = await readPage("Check that price again.");
    expect(again.readPages).toEqual(first.readPages);
    expect(again.usage).toEqual({ input: 2, output: 2 });

    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const later = answering("Done.");
    await ask(app, thread, "What next?", later);
    const history = JSON.stringify(later.doStreamCalls[0].prompt);
    expect(history.split(answer)).toHaveLength(2);
    expect(history).toContain("[Web result 1]");
    expect(history).toContain("[Same as web result 1]");
    expect(distill).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("refuses another thread's attachment, an unsent upload and a saved web page", async () => {
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const thread = newThreadId();
    const other = newThreadId();
    await upload(app, other, "other.md", "Other thread.");
    await ask(app, other, "Read this.", answering("Seen."), "other.md");
    await upload(app, thread, "unsent.md", "Unsent draft.");
    await upload(app, thread, "notes.md", "Shared with this thread.");
    const url = "https://site.example/plans";
    const download = vi
      .spyOn(webPages, "fetchWebpage")
      .mockResolvedValue({ url, title: "Plans", markdown: "Web page.", cut: false });
    onTestFinished(() => download.mockRestore());
    const first = scriptedAssistant([{ name: "read_webpage", input: { urls: [url], query: "plans" } }]);
    const result = await ask(app, thread, `Compare this with ${url}`, first, "notes.md");
    expect(result.readPages).toMatchObject([{ file: "Plans.md" }]);

    const followUp = scriptedAssistant([read("other.md"), read("unsent.md"), read("Plans.md")]);
    await ask(app, thread, "Read other.md, unsent.md and Plans.md.", followUp);
    const current = JSON.stringify(followUp.doStreamCalls[0].prompt.at(-1));
    expect(current).not.toMatch(/Other thread\.|Unsent draft\.|Web page\.|Shared with this thread\./);
    expect(followUp.doStreamCalls[0].tools?.map((tool) => tool.name)).toContain("read_chat_attachment");
    expect(followUp.doStreamCalls).toHaveLength(4);
    for (const { prompt } of followUp.doStreamCalls.slice(1)) {
      expect(prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [{ output: { type: "error-text", value: expect.stringContaining("No readable attachment") } }],
      });
    }
  });
});

describe("the chat route", () => {
  it("gives a model that takes an effort level room to think, and any other the smaller cap", async () => {
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const send = async (effortLevels: string[]): Promise<number | undefined> => {
      const model = answering("ok");
      resolvedTo.model = model;
      resolvedTo.effortLevels = effortLevels;
      const res = await app.request("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thread: newThreadId(), scope: "", message: "hi", model: "mock/model" }),
      });
      expect(res.status).toBe(200);
      return model.doStreamCalls[0].maxOutputTokens;
    };

    expect(await send(["low", "high"])).toBe(64000);
    expect(await send([])).toBe(16384);

    // A provider's own `maxTokens` raises the smaller cap.
    resolvedTo.maxTokens = 40000;
    expect(await send([])).toBe(40000);
  });

  it("hands each turn the context sources of the modules Pragma ships", async () => {
    mkdirSync(path.join(spaceRoot, "knowledge"));
    writeFileSync(path.join(spaceRoot, "knowledge", "index.md"), '---\nokf_version: "0.2"\n---\n# Knowledge\n');
    writeFileSync(path.join(spaceRoot, "knowledge", "orders.md"), "---\ntype: Table\n---\n# Orders\n");
    const model = answering("ok");
    resolvedTo.model = model;
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });

    const res = await app.request("/api/chat?path=knowledge/orders.md", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ thread: newThreadId(), scope: "", message: "hi", model: "mock/model" }),
    });

    expect(res.status).toBe(200);
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
      "## Open Knowledge Format bundle (knowledge/index.md)",
    );
  });

  // A selection is the focused tab's: the tab beside is named, never quoted.
  it("quotes the node selected on the focused Flow's graph, never on the Flow beside", async () => {
    const graph = {
      nodes: [{ id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hello there" } }],
      edges: [],
    };
    writeFileSync(path.join(spaceRoot, "p.flow.html"), serializeFlowFile({ version: "1.0", graph }));
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const promptFor = async (query: string) => {
      const model = answering("ok");
      resolvedTo.model = model;
      const res = await app.request(`/api/chat?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thread: newThreadId(), scope: "", message: "hi", model: "mock/model" }),
      });
      expect(res.status).toBe(200);
      return String(model.doStreamCalls[0].prompt[0].content);
    };

    expect(await promptFor("flowPath=p.flow.html&node=prompt-1")).toContain(
      "The user has selected the Prompt node `prompt-1` in the graph",
    );
    expect(await promptFor("besideFlowPath=p.flow.html&node=prompt-1")).not.toContain("The user has selected");
  });

  // A hint, as a selection is: what can't be named is dropped, never refused.
  it("names the file the focused pane points at, dropping one it can't name", async () => {
    mkdirSync(path.join(spaceRoot, "stills"));
    writeFileSync(path.join(spaceRoot, "stills", "a.png"), "");
    mkdirSync(path.join(spaceRoot, ".cache"));
    writeFileSync(path.join(spaceRoot, ".cache", "b.png"), "");
    const library = tempDir("pragma-assistant-library-");
    const closed = tempDir("pragma-assistant-closed-");
    giveSpaceLibraries(configDir, spaceRoot, [
      { id: "footage", label: "Footage", path: library, access: "read-only", assistant: "read-only" },
      { id: "closed", label: "Closed", path: closed, access: "read-only" },
    ]);
    writeFileSync(path.join(library, "still.png"), "");
    writeFileSync(path.join(library, "notes.md"), "# Notes\n");
    writeFileSync(path.join(closed, "still.png"), "");
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const promptFor = async (query: string) => {
      const model = answering("ok");
      resolvedTo.model = model;
      const res = await app.request(`/api/chat?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thread: newThreadId(), scope: "", message: "hi", model: "mock/model" }),
      });
      expect(res.status, query).toBe(200);
      return String(model.doStreamCalls[0].prompt[0].content);
    };

    writeFileSync(path.join(spaceRoot, "stills", "poster.canvas.html"), "");
    expect(await promptFor("canvasPath=stills%2Fposter.canvas.html")).toContain(
      "The user currently has the canvas `stills/poster.canvas.html` open in its editor",
    );
    expect(await promptFor("folderPath=stills&selectedFile=stills%2Fa.png")).toContain(
      "The user has selected the image `stills/a.png`.",
    );
    expect(await promptFor("folderPath=stills&selectedFile=stills%2Fa.png&previewing=1")).toContain(
      "The user is previewing the image `stills/a.png`.",
    );
    expect(await promptFor(`selectedFile=${encodeURIComponent("lib:footage/still.png")}&previewing=1`)).toContain(
      "The user is previewing the image `lib:footage/still.png`.",
    );
    expect(await promptFor(`selectedFile=${encodeURIComponent("lib:footage/notes.md")}`)).toContain(
      "The user has selected the file `lib:footage/notes.md`.",
    );
    for (const dropped of [".cache/b.png", "missing.png", "../outside.png", "lib:closed/still.png", "lib:gone/x.png"]) {
      const prompt = await promptFor(`folderPath=stills&selectedFile=${encodeURIComponent(dropped)}`);
      expect(prompt, dropped).not.toMatch(/The user (has selected|is previewing)/);
    }
  });

  it("names an open Class, and the other tabs open but for private and missing ones", async () => {
    writeFileSync(path.join(spaceRoot, "Cast.class.html"), "");
    writeFileSync(path.join(spaceRoot, "Poster.canvas.html"), "");
    writeFileSync(path.join(spaceRoot, "Diary.md"), "---\nvisibility: private\n---\nmine\n");
    mkdirSync(path.join(spaceRoot, "stills"));
    const closed = tempDir("pragma-assistant-closed-");
    writeFileSync(path.join(closed, "still.png"), "");
    giveSpaceLibraries(configDir, spaceRoot, [{ id: "closed", label: "Closed", path: closed, access: "read-only" }]);
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const promptFor = async (query: string, tabs: unknown) => {
      const model = answering("ok");
      resolvedTo.model = model;
      const res = await app.request(`/api/chat?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thread: newThreadId(), scope: "", message: "hi", model: "mock/model", tabs }),
      });
      expect(res.status).toBe(200);
      return String(model.doStreamCalls[0].prompt[0].content);
    };

    const tabs = ["Poster.canvas.html", "Diary.md", "Gone.md", "lib:closed/still.png", "../outside.md", 7, "stills"];
    const prompt = await promptFor("classPath=Cast.class.html", tabs);
    expect(prompt).toContain("The user currently has the Class `Cast.class.html` open as its notes");
    expect(prompt).toContain("- `Poster.canvas.html`. Its link is [[Poster.canvas.html]].\n- `stills`. Its link is ");
    expect(prompt).not.toMatch(/Diary|Gone|closed\/still|outside/);
    expect(await promptFor("besideClassPath=Cast.class.html", undefined)).toContain(
      "other editor group shows the Class `Cast.class.html` as its notes",
    );
    writeFileSync(path.join(spaceRoot, "Song.mp3"), "");
    writeFileSync(path.join(spaceRoot, "Film.cube"), "");
    const unread = await promptFor("lutPath=Film.cube&besideAudioPath=Song.mp3", undefined);
    expect(unread).toContain("the LUT `Film.cube` open in a read-only preview, which you can't read");
    expect(unread).toContain("other editor group shows the audio file `Song.mp3`, which you can't read");
    expect(await promptFor("path=Diary.md", "Poster.canvas.html")).not.toContain("Poster");
  });

  // None means none: a library the assistant may not see puts nothing of its
  // own on screen, its images included.
  it("names a library's file in its own view only where the assistant may read the library", async () => {
    const library = tempDir("pragma-assistant-library-");
    writeFileSync(path.join(library, "still.png"), "");
    writeFileSync(path.join(library, "clip.mp4"), "");
    writeFileSync(path.join(library, "notes.md"), "# Notes\n");
    const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
    const promptFor = async (param: string, libraryPath: string) => {
      const model = answering("ok");
      resolvedTo.model = model;
      const res = await app.request(`/api/chat?${param}=${encodeURIComponent(libraryPath)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thread: newThreadId(), scope: "", message: "hi", model: "mock/model" }),
      });
      expect(res.status).toBe(200);
      return String(model.doStreamCalls[0].prompt[0].content);
    };
    const views = [
      ["imagePath", "lib:footage/still.png", "the image `lib:footage/still.png` open in a read-only preview"],
      ["besideImagePath", "lib:footage/still.png", "other editor group shows the image `lib:footage/still.png`"],
      ["videoPath", "lib:footage/clip.mp4", "the video `lib:footage/clip.mp4` open in a player"],
      ["path", "lib:footage/notes.md", "The currently open document is `lib:footage/notes.md`."],
      ["folderPath", "lib:footage", "the folder `lib:footage` in the gallery"],
    ];

    giveSpaceLibraries(configDir, spaceRoot, [{ id: "footage", label: "Footage", path: library, access: "read-only" }]);
    for (const [param, libraryPath] of views) {
      const prompt = await promptFor(param, libraryPath);
      expect(prompt, param).toContain("no file open in the editor");
      expect(prompt, param).not.toContain(`\`${libraryPath}\``);
    }

    giveSpaceLibraries(configDir, spaceRoot, [
      { id: "footage", label: "Footage", path: library, access: "read-only", assistant: "read-only" },
    ]);
    for (const [param, libraryPath, named] of views) {
      expect(await promptFor(param, libraryPath), param).toContain(named);
    }
  });

  // The route rebuilds each attachment, so the handler's own tests can't
  // see a field it drops.
  it("carries a picture's regions to the model and the thread's log, and drops a folder's", async () => {
    const named = (text: string) => ({ mediaType: "image/png" as const, data: new TextEncoder().encode(text) });
    const fakeProcessor: ImageProcessor = {
      crop: async (_picture, box) => named(`crop ${box.join(" ")}`),
      markBoxes: async (_picture, boxes) => named(`marked ${boxes.map((each) => each.name).join(" ")}`),
      fit: async (_picture, longest) => named(`fit ${longest}`),
      convert: async (_picture, mediaType) => ({ ...named("converted"), mediaType }),
      flatten: async () => named("flattened"),
      readPixels: () => Promise.reject(new Error("not asked for")),
      writePng: () => Promise.reject(new Error("not asked for")),
    };
    installImageProcessor(fakeProcessor);
    try {
      writeFileSync(path.join(spaceRoot, "frame.png"), "frame");
      mkdirSync(path.join(spaceRoot, "stills.png"));
      const app = createSpaceApiRoutes(spaceRoot, undefined, { ownMachine: true });
      const thread = newThreadId();
      const upload = await app.request(`/api/threads/files?id=${thread}&name=photo.png`, {
        method: "POST",
        body: "photo",
      });
      expect(upload.status).toBe(200);
      const { name: photo } = (await upload.json()) as { name: string };
      const car = [{ label: "Car", box: [0.5, 0.5, 0.25, 0.25] }];
      const sign = [{ label: "Sign", box: [0.1, 0.2, 0.3, 0.4] }];
      const model = answering("ok");
      resolvedTo.model = model;

      const res = await app.request("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          thread,
          scope: "",
          message: "what are @car and @sign?",
          model: "mock/model",
          attached: [
            { path: "frame.png", regions: car },
            { file: photo, regions: sign },
            { path: "stills.png", regions: car },
          ],
        }),
      });

      expect(res.status).toBe(200);
      const parts = (model.doStreamCalls[0].prompt.at(-1)?.content ?? []) as Array<{
        text?: string;
        data?: { data: Uint8Array };
      }>;
      const read = parts.slice(1).map((part) => part.text ?? new TextDecoder().decode(part.data?.data));
      expect(read).toContain("marked @car");
      expect(read).toContain("crop 0.5 0.5 0.25 0.25");
      expect(read).toContain("marked @sign");
      expect(read).toContain("crop 0.1 0.2 0.3 0.4");
      const log = (await (await app.request(`/api/threads/open?id=${thread}`)).json()) as ThreadLogResponse;
      const asked = log.entries.find((entry) => entry.kind === "asked");
      expect(asked?.kind === "asked" && asked.attached).toEqual([
        { path: "frame.png", regions: car },
        { file: photo, regions: sign },
        { path: "stills.png", folder: true },
      ]);
    } finally {
      installImageProcessor(createSharpImageProcessor());
    }
  });
});
