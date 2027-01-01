import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatWrittenPaths, WRITTEN_HEADER } from "../../../src/protocol/api.ts";
import { setupNeedOf } from "../../../src/protocol/setupNeed.ts";
import {
  ApiError,
  fetchAgentPicture,
  fetchAgentSettings,
  fetchFile,
  fetchLibraryFolder,
  fetchLibraryTree,
  fetchSiteSettings,
  fetchSpacePaths,
  fetchSpaceSearch,
  fetchTree,
  fileFailure,
  mediaReads,
  postAgentChat,
  postAgentSetup,
  postCanvasImport,
  postChat,
  postChatStop,
  postCreateEntry,
  postDefaultModel,
  postDiscoverProviderModels,
  postResetSpaceGrants,
  postSaveProvider,
  postSiteSettings,
  postSwitchSpace,
  postUploadFile,
  putFile,
  requestFlowGenerate,
  SaveConflictError,
  trashMediaReads,
} from "../../../web/core/apiClient.ts";
import { documentLockOf, onDocumentLocks } from "../../../web/core/documentLocks.ts";
import { onWritten } from "../../../web/core/written.ts";

// This module is meant to stay a leaf (fetch, types and the notice of what a
// request wrote), so these tests mock global.fetch rather than spinning up a
// server, exercising exactly the logic that lives here: URL and body
// construction, response.ok handling, and the error-shape parsing the server
// contract tests don't cover from this side.
function jsonResponse(body: unknown, init?: { status?: number; ok?: boolean }): Response {
  const status = init?.status ?? 200;
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("fetchFile", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Each read says whether the file may be saved; the tabs' locks follow the
  // latest one, by the path the tab asked for.
  it("notes a read's lock against saving for the path asked, and a later read's lifting of it", async () => {
    const table = { kind: "table", path: "shots.table.html", revision: "r", version: "9.0", columns: [], rows: [] };
    const fetchMock = vi.fn(async () => jsonResponse({ ...table, locked: "newer-format" }));
    vi.stubGlobal("fetch", fetchMock);
    const told = vi.fn();
    const stop = onDocumentLocks(told);

    await fetchFile("shots.table.html");
    expect(documentLockOf("shots.table.html")).toBe("newer-format");
    await fetchFile("shots.table.html");
    expect(told).toHaveBeenCalledTimes(1);

    fetchMock.mockImplementation(async () => jsonResponse(table));
    await fetchFile("shots.table.html");
    expect(documentLockOf("shots.table.html")).toBeUndefined();
    expect(told).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("postCanvasImport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends only the extension from the desktop name and gives each import a different path", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const file = new File(["image"], "Private.client draft.JPEG", { type: "image/jpeg" });
    await postCanvasImport("poster.canvas.html", file, "r1");
    await postCanvasImport("poster.canvas.html", file, "r2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const names = new Set<string>();
    for (const [url, options] of fetchMock.mock.calls) {
      const request = new Request(new URL(url, "http://localhost"), options);
      expect(request.url).not.toContain("Private");
      const name = new URL(request.url).searchParams.get("name") ?? "";
      expect(name).toMatch(/^[a-f0-9]{32}\.JPEG$/);
      names.add(name);
      expect(await request.text()).toBe("image");
    }
    expect(names.size).toBe(2);
  });
});

describe("fetchTree", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("GETs /api/space/tree and returns the parsed body, with the version it was read at", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify([{ name: "a", path: "a", type: "file" }]), {
        status: 200,
        headers: { "X-Pragma-Changes": "1.4" },
      }),
    );
    const read = await fetchTree();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/space/tree");
    expect(read).toEqual({ tree: [{ name: "a", path: "a", type: "file" }], changes: "1.4" });
  });

  it("throws with the status code when the response isn't ok", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    await expect(fetchTree()).rejects.toThrow("Failed to load space tree: 500");
  });

  it("keeps the paths response's own change version alongside its names and scopes", async () => {
    const paths = { files: ["a.md"], folders: [], scopes: [] };
    fetchMock.mockResolvedValue(Response.json(paths, { headers: { "X-Pragma-Changes": "1.5" } }));
    expect(await fetchSpacePaths()).toEqual({ ...paths, changes: "1.5" });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/space/paths");
  });

  it("passes the search cancellation signal to the scoped request", async () => {
    const { signal } = new AbortController();
    fetchMock.mockResolvedValue(Response.json({ files: [], truncated: false }));
    await fetchSpaceSearch("tag:fox", "a b", signal);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/space/search?q=tag%3Afox&dir=a+b",
      expect.objectContaining({ signal }),
    );
  });
});

describe("fetchLibraryFolder", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for one folder's own entries, and returns them with the version they were read at", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify([{ name: "a.png", path: "shots/a.png", type: "file" }]), {
        status: 200,
        headers: { "X-Pragma-Changes": "2.7" },
      }),
    );
    const listing = await fetchLibraryFolder("footage", "shots");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/space/libraries/footage/tree?depth=1&dir=shots");
    expect(listing).toEqual({ entries: [{ name: "a.png", path: "shots/a.png", type: "file" }], changes: "2.7" });
  });
});

describe("fetchLibraryTree", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for the whole library, or with a folder everything inside it", async () => {
    await fetchLibraryTree("footage");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/space/libraries/footage/tree");
    await fetchLibraryTree("footage", "shots/day 1");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/space/libraries/footage/tree?dir=shots%2Fday+1");
  });
});

describe("postCreateEntry", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("omits the content field entirely when content is undefined", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ path: "notes/x.md", type: "file" }));
    await postCreateEntry("notes", "x.md", "file");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ parentPath: "notes", name: "x.md", type: "file" });
  });

  it("includes content when provided", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ path: "notes/x.md", type: "file" }));
    await postCreateEntry("notes", "x.md", "file", "hello");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      parentPath: "notes",
      name: "x.md",
      type: "file",
      content: "hello",
    });
  });
});

describe("putFile", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => jsonResponse({ revision: "rev-2" }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("saves a skill's file through the skills' route, a space file through the file route", async () => {
    await putFile(".agents/skills/review/SKILL.md", "text", "rev-1");
    await putFile("notes/a.md", "text");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/space/skills/file?address=.agents%2Fskills%2Freview%2FSKILL.md",
      "/api/file?path=notes%2Fa.md",
    ]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([init.method, JSON.parse(init.body as string)]).toEqual(["PUT", { content: "text", baseRevision: "rev-1" }]);
  });

  it("throws a conflict for a skill's stale save as for any file's", async () => {
    fetchMock.mockResolvedValueOnce(new Response("changed", { status: 409 }));
    await expect(putFile(".agents/skills/review/SKILL.md", "text", "rev-0")).rejects.toBeInstanceOf(SaveConflictError);
  });
});

// Every request passes the one helper, so what any response names as written
// reaches the views from there; an upload, sent another way, tells it too.
describe("written entries", () => {
  const told: string[][] = [];
  const stop = onWritten((paths) => told.push([...paths]));
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const naming = (paths: string[]) => ({ [WRITTEN_HEADER]: formatWrittenPaths(paths) });

  beforeEach(() => {
    told.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(stop);

  it("tells the views what a response names as written, and nothing for one that failed", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: "notes/x.md", type: "file" }, { headers: naming(["notes"]) }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await postCreateEntry("notes", "x.md", "file");
    await tick();
    expect(told).toEqual([["notes"]]);

    fetchMock.mockResolvedValueOnce(new Response("taken", { status: 409, headers: naming(["notes"]) }));
    await expect(postCreateEntry("notes", "x.md", "file")).rejects.toThrow("taken");
    await tick();
    expect(told).toHaveLength(1);
  });

  it("tells the views what an upload's response names as written", async () => {
    class FakeRequest {
      status = 200;
      responseText = JSON.stringify({ path: "lib:refs/a.png", name: "a.png" });
      upload = { addEventListener: () => {} };
      private onLoad = () => {};
      open() {}
      setRequestHeader() {}
      getResponseHeader(name: string) {
        return name.toLowerCase() === WRITTEN_HEADER.toLowerCase() ? formatWrittenPaths(["lib:refs"]) : null;
      }
      addEventListener(type: string, listener: () => void) {
        if (type === "load") this.onLoad = listener;
      }
      send() {
        this.onLoad();
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeRequest);
    await postUploadFile("lib:refs", "a.png", new Blob(["x"], { type: "image/png" }));
    await tick();
    expect(told).toEqual([["lib:refs"]]);
  });
});

describe("site settings", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a site's settings by path", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ siteName: "My blog", publisherLabel: "Sogma CMS", fields: [], skipped: 0 }),
    );
    const settings = await fetchSiteSettings("sites/blog");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/space/site/settings?path=sites%2Fblog");
    expect(settings.siteName).toBe("My blog");
  });

  it("POSTs only what changed", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ siteName: "Field notes", assetsFolder: "" }));
    const saved = await postSiteSettings("sites/blog", { edits: { "/analytics/ga_id": null }, name: "Field notes" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/space/site/settings");
    expect(JSON.parse(init.body as string)).toEqual({
      path: "sites/blog",
      edits: { "/analytics/ga_id": null },
      name: "Field notes",
    });
    expect(saved.siteName).toBe("Field notes");
  });

  it("carries the rejected field's pointer off the error body", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ message: "Not a valid GA4 measurement id.", field: "/analytics/ga_id" }, { status: 400 }),
    );
    await expect(postSiteSettings("sites/blog", { edits: { "/analytics/ga_id": "nope" } })).rejects.toMatchObject({
      message: "Not a valid GA4 measurement id.",
      field: "/analytics/ga_id",
    });
  });
});

describe("agent setup", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the setup ID in the POST body and out of every URL", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ phase: "checking" }));
    vi.stubGlobal("fetch", fetchMock);
    await fetchAgentSettings();
    const poll = { action: "poll", space: "space", id: "attempt" } as const;
    await expect(postAgentSetup(poll)).resolves.toEqual({ phase: "checking" });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/agents", "/api/agents"]);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(poll),
    });
  });
});

describe("postChat", () => {
  const thread = "0123456789abcdef0123456789abcdef";
  const turn = (message: string) => ({ thread, turn: "b".repeat(32), scope: "", message });
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("includes the connected space when saving an ACP default and reports rejected choices", async () => {
    const selection = { space: "spc_test", model: "/acp/claude-subscription/opus" } as const;
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await postDefaultModel(selection.model, selection.space);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/models/default");
    expect(request.method).toBe("POST");
    expect(JSON.parse(request.body)).toEqual(selection);
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "No such model" }, { status: 409 }));
    await expect(postDefaultModel(selection.model, selection.space)).rejects.toThrow("No such model");
  });

  it("maps each view kind to its own query param", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ reply: "hi" }));
    await postChat({ view: "folder", path: "projects/x" }, turn("hello"));
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("/api/chat?folderPath=projects%2Fx");
  });

  it.each(["claude-code", "claude-subscription", "codex", "antigravity"] as const)(
    "sends only the %s turn's explicit fields and cancellation signal",
    async (agent) => {
      const { signal } = new AbortController();
      const message = {
        ...turn("Read the draft"),
        agent,
        mode: "viewing" as const,
        attached: [],
        effort: "high",
        model: "default",
      };
      fetchMock.mockResolvedValue(jsonResponse({ reply: "Done." }));
      await postAgentChat(message, signal);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("/api/chat");
      expect(init.signal).toBe(signal);
      expect(JSON.parse(init.body)).toEqual({ ...turn("Read the draft"), mode: "viewing", agent });
    },
  );

  it("sends the ACP option value separately from provider model references", async () => {
    const body = { ...turn("Read"), agent: "codex" as const, mode: "viewing" as const, agentModel: "fast" };
    fetchMock.mockResolvedValue(jsonResponse({ reply: "Done." }));
    const request = { ...body, model: "provider/text" };
    await postAgentChat(request, new AbortController().signal);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(body);
  });

  it("keeps paths in the authorized local read, sending only image data and names with an ACP turn", async () => {
    const target = { thread, scope: "Act 1", agent: "claude-subscription" as const };
    const { signal } = new AbortController();
    const image = { name: "dawn.png", data: btoa("pixels") };
    fetchMock
      .mockResolvedValueOnce(new Response("pixels"))
      .mockResolvedValueOnce(new Response("copy"))
      .mockResolvedValueOnce(jsonResponse({ reply: "Done.", attached: [{ file: "dawn 2.png" }] }));
    const entry = { path: "Act 1/dawn.canvas.html" };
    await fetchAgentPicture(target, entry, signal);
    await fetchAgentPicture(target, { file: "dawn 2.png" }, signal);
    const body = { ...target, turn: "b".repeat(32), message: "Compare", mode: "viewing" as const };
    const agentImages = [{ ...image, ...entry }];
    const response = await postAgentChat({ ...body, agentImages }, signal);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `/api/chat/picture?thread=${thread}&scope=Act+1&agent=claude-subscription&path=Act+1%2Fdawn.canvas.html`,
      `/api/threads/images?id=${thread}&name=dawn%202.png`,
      "/api/chat",
    ]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: "no-store", redirect: "error", signal });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ ...body, agentImages: [image] });
    expect(response.attached).toEqual([{ file: "dawn 2.png" }]);
  });

  it.each(["claude-code", "claude-subscription", "codex", "antigravity"] as const)(
    "sends only %s editor hints in the request body, keeping the URL free of paths",
    async (agent) => {
      const { signal } = new AbortController();
      const body = { ...turn("Read this"), agent, mode: "viewing" as const };
      const editor = {
        focused: "a b.flow.html",
        node: "gen text&1",
        beside: "rows.table.html",
        selectedFile: "a.md",
        tabs: ["Poster.canvas.html"],
      };
      const extra = { scopes: ["secret"], text: "file contents", previewing: true };
      fetchMock.mockImplementation(async () => jsonResponse({ reply: "Done." }));
      await postAgentChat({ ...body, editor: { ...editor, ...extra } }, signal);
      await postAgentChat({ ...body, editor: { focused: "a.md", selection: "3:7-4:2", beside: "" } }, signal);
      await postAgentChat({ ...body, editor: { selection: "1:1-2:1" } }, signal);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/chat", "/api/chat", "/api/chat"]);
      expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
        { ...body, editor },
        { ...body, editor: { focused: "a.md", selection: "3:7-4:2", beside: "" } },
        body,
      ]);
    },
  );

  it("sends only the observed IDs for Stop and leaves a stale request rejected", async () => {
    const target = { thread, turn: crypto.randomUUID() };
    const observation = { ...target, phase: "working", read: 2, staged: 1 };
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await postChatStop(observation);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/threads/stop");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(target);
    fetchMock.mockResolvedValueOnce(new Response("This turn can no longer be stopped.", { status: 409 }));
    await expect(postChatStop(observation)).rejects.toMatchObject({ status: 409 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends a document's selection as its line:column range", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ reply: "hi" }));
    const selection = { startLine: 3, startColumn: 7, endLine: 4, endColumn: 2 };
    await postChat({ view: "document", path: "notes/a b.md", selection }, turn("hello"));
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("/api/chat?path=notes%2Fa%20b.md&selection=3:7-4:2");
  });

  it("sends the node a Flow's graph has selected, by its id", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ reply: "hi" }));
    await postChat({ view: "flow", path: "a b.flow.html", node: "gen text&1" }, turn("hello"));
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("/api/chat?flowPath=a%20b.flow.html&node=gen%20text%261");
  });

  it("sends the file the pane points at with any view, saying when its preview shows it", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ reply: "hi" }));
    await postChat({ view: "folder", path: "stills", file: { path: "stills/a b.png", previewing: false } }, turn("hi"));
    await postChat(
      { view: "folder", path: "stills", file: { path: "stills/a b.png", previewing: true } },
      turn("hi"),
      {},
      { view: "document", path: "c.md" },
    );
    await postChat({ view: "none", file: { path: "lib:footage/x&y.png", previewing: true } }, turn("hi"));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/chat?folderPath=stills&selectedFile=stills%2Fa%20b.png",
      "/api/chat?folderPath=stills&selectedFile=stills%2Fa%20b.png&previewing=1&besidePath=c.md",
      "/api/chat?selectedFile=lib%3Afootage%2Fx%26y.png&previewing=1",
    ]);
  });

  it("names the other group's tab by the same parameters, prefixed, with no selection", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ reply: "hi" }));
    const selection = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 4 };
    await postChat(
      { view: "document", path: "a.md", selection },
      turn("hello"),
      {},
      { view: "flow", path: "b c.flow.html", node: "prompt-1" },
    );
    await postChat({ view: "none" }, turn("hello"), {}, { view: "folder", path: "" });
    const urls = fetchMock.mock.calls.map(([url]) => url);
    expect(urls).toEqual([
      "/api/chat?path=a.md&selection=1:1-1:4&besideFlowPath=b%20c.flow.html",
      "/api/chat?besideFolderPath=",
    ]);
  });

  it("names no view parameter when no file is open", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ reply: "hi" }));
    await postChat({ view: "none" }, turn("hello"));
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("/api/chat");
  });

  it("sends the turn by its thread, with the chat model pick, and never the conversation", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ reply: "hi" }));
    await postChat({ view: "document", path: "a.md" }, turn("hello"), { model: "lm/q" });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      thread,
      turn: "b".repeat(32),
      scope: "",
      message: "hello",
      model: "lm/q",
    });
  });

  it("keeps the setting a refused turn names, beside its message", async () => {
    const need = { kind: "providerKey", provider: "anthropic" };
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message: "no key set", need }), { status: 401 }));
    const refused = await postChat({ view: "document", path: "a.md" }, turn("hi")).catch((error: unknown) => error);
    expect((refused as Error).message).toBe("no key set");
    expect(setupNeedOf(refused)).toEqual(need);
  });

  it("names no setting for any other failure, nor for a need it doesn't know", async () => {
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    expect(setupNeedOf(await postChat({ view: "folder", path: "" }, turn("hi")).catch((error: unknown) => error))).toBe(
      undefined,
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "?", need: { kind: "providerKey" } }), { status: 400 }),
    );
    expect(setupNeedOf(await postChat({ view: "folder", path: "" }, turn("hi")).catch((error: unknown) => error))).toBe(
      undefined,
    );
  });
});

describe("requestFlowGenerate", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts the kind, the document path, and the request to /api/flow/generate", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ reply: "r", model: "m" })));
    const body = { instruction: "x", values: { a: "1" }, images: {}, model: "anthropic/c" };
    await expect(requestFlowGenerate("flow", "tools/rewrite.flow.html", body)).resolves.toEqual({
      reply: "r",
      model: "m",
    });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/flow/generate");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      kind: "flow",
      path: "tools/rewrite.flow.html",
      instruction: "x",
      values: { a: "1" },
      images: {},
      model: "anthropic/c",
    });
  });

  it("keeps a refused generation's setting on the error the call throws", async () => {
    const need = { kind: "defaultModel", output: "text" };
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message: "No model selected.", need }), { status: 500 }));
    const body = { instruction: "x", values: {}, images: {}, model: undefined };
    const refused = await requestFlowGenerate("flow", "a.flow.html", body).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect(setupNeedOf(refused)).toEqual(need);
  });

  it("hands the run's signal to the request, so a Stop closes it", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ reply: "r", model: "m" })));
    const stop = new AbortController();
    const body = { instruction: "x", values: {}, images: {}, model: undefined };
    await requestFlowGenerate("flow", "a.flow.html", body, stop.signal);
    expect(fetchMock.mock.calls[0][1].signal).toBe(stop.signal);
  });
});

describe("postDiscoverProviderModels", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the discovered models on success", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ textModels: ["a", "b"], imageModels: ["gpt-image-1"], videoModels: ["seedance"] }),
    );
    await expect(postDiscoverProviderModels("openai")).resolves.toEqual({
      textModels: ["a", "b"],
      imageModels: ["gpt-image-1"],
      videoModels: ["seedance"],
    });
  });

  it("reads a list the answer leaves out as empty", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ textModels: ["a"] }));
    await expect(postDiscoverProviderModels("lmstudio")).resolves.toEqual({
      textModels: ["a"],
      imageModels: [],
      videoModels: [],
    });
  });
});

describe("postSaveProvider", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resolves silently on success", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    await expect(
      postSaveProvider({ id: "anthropic", kind: "anthropic", label: undefined, baseURL: "" }),
    ).resolves.toBeUndefined();
  });

  it("falls back to a generic message when the reply carries no body", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    await expect(
      postSaveProvider({ id: "anthropic", kind: "anthropic", label: undefined, baseURL: "" }),
    ).rejects.toThrow("Couldn't save the provider: 500");
  });
});

// The shared failure reader. Every wrapper routes through it, so what it
// keeps and what it drops is the whole module's error behavior.
describe("request failures", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("surfaces a c.text route's message instead of the status code", async () => {
    fetchMock.mockResolvedValue(new Response("Not a known space", { status: 400 }));
    await expect(postResetSpaceGrants("v1")).rejects.toThrow("Not a known space");
  });

  it("prefers a JSON ErrorBody's message over the raw body", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ message: "Space is busy" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(postResetSpaceGrants("v1")).rejects.toThrow("Space is busy");
  });

  it("names the call and the status when the reply carries no message", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    await expect(postResetSpaceGrants("v1")).rejects.toThrow("Failed to reset permissions: 500");
  });

  it("carries the status and parsed body on the thrown ApiError", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ message: "nope", detail: "x" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(postResetSpaceGrants("v1")).rejects.toMatchObject({
      message: "nope",
      status: 403,
      body: { message: "nope", detail: "x" },
    });
  });

  it("parses a JSON body that arrives without the content-type header", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message: "still read" }), { status: 400 }));
    await expect(postResetSpaceGrants("v1")).rejects.toThrow("still read");
  });

  it("sends a JSON envelope for a call with a body", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await postSwitchSpace("/spaces/two");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/space/switch");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ path: "/spaces/two" });
  });

  it("throws an ApiError by default", async () => {
    fetchMock.mockResolvedValue(new Response("boom", { status: 500 }));
    await expect(postSwitchSpace("/spaces/two")).rejects.toBeInstanceOf(ApiError);
  });
});

// What a tab, a cell or a card tells of a file it couldn't read.
describe("fileFailure", () => {
  it.each([
    [new ApiError("Not found", 404), "This file isn't there any more. It may have been moved or deleted."],
    [new ApiError('No library "takes" is registered', 404), 'No library "takes" is registered'],
    [
      new ApiError("This library's folder can't be reached right now.", 503),
      "This library's folder can't be reached right now.",
    ],
    [new TypeError("Failed to fetch"), "Pragma isn't answering."],
  ])("words %s", (error, words) => {
    expect(fileFailure(error)).toBe(words);
  });
});

describe("mediaReads", () => {
  const AWAY = "This library's folder can't be reached right now.";
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a file's size without its bytes, in the space or the trash", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { headers: { "content-length": "3686" } }));
    expect(await mediaReads.fileSize("lib:takes/one.mp4")).toBe(3686);
    expect(await trashMediaReads.fileSize("one.mp4")).toBe(3686);
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      ["/api/file/raw?path=lib%3Atakes%2Fone.mp4", "HEAD"],
      ["/api/space/trash/raw?name=one.mp4", "HEAD"],
    ]);

    fetchMock.mockResolvedValue(new Response(null));
    expect(await mediaReads.fileSize("lib:takes/one.mp4")).toBeUndefined();
  });

  it("rejects with the server's words for a file it refuses, which a HEAD's refusal has none of", async () => {
    fetchMock.mockImplementation(
      async (_url: string, init?: RequestInit) => new Response(init?.method === "HEAD" ? null : AWAY, { status: 503 }),
    );
    await expect(mediaReads.fileSize("lib:takes/one.mp4")).rejects.toMatchObject({ message: AWAY, status: 503 });
    await expect(mediaReads.fetchFile("lib:takes/one.mp4")).rejects.toMatchObject({ message: AWAY, status: 503 });
  });

  // The file is back between the two: a clip's bytes aren't read for it.
  it("takes the size from the second answer when only the first was refused", async () => {
    const cancel = vi.fn();
    const clip = new ReadableStream({ cancel });
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "HEAD"
        ? new Response(null, { status: 503 })
        : new Response(clip, { headers: { "content-length": "3686" } }),
    );
    expect(await mediaReads.fileSize("lib:takes/one.mp4")).toBe(3686);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
