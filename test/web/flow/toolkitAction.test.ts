// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { agentModelRef } from "../../../src/protocol/agentSetup.ts";
import type { FlowFileResponse } from "../../../src/protocol/api.ts";
import { setupNeedOf } from "../../../src/protocol/setupNeed.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { requestFlowDependencies } from "../../../web/core/apiClient.ts";
import { acceptAll, editProposal, hasProposal } from "../../../web/editProposal.ts";
import { runToolkitAction, type ToolkitAsk } from "../../../web/flow/toolkitAction.ts";
import { createDocumentAccess } from "../../../web/services/documentAccess.ts";
import type { TableAtClick } from "../../../web/services/documentBinding.ts";
import type { Permissions, PromptCapability } from "../../../web/services/permissions.ts";
import { polyfillRangeRects } from "../support/codemirrorJsdom.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";

vi.mock("../../../web/core/apiClient.ts", async (original) => ({
  ...(await original<object>()),
  requestFlowDependencies: vi.fn(async () => []),
}));

polyfillRangeRects();

function node(id: string, type: string, y: number, extra: Partial<FlowNodeInstance> = {}): FlowNodeInstance {
  return { id, type, position: { x: 0, y }, config: {}, ...extra };
}

function edge(source: string, sourcePort: string, target: string, targetPort: string) {
  return { id: `${source}-${target}`, source, sourcePort, target, targetPort };
}

// Two buttons, each prefixing the selection its own way, and one with
// nothing wired from it. Each Join Text is exposed, so what ran shows in the
// results.
const graph: FlowGraph = {
  nodes: [
    node("btn-a", "button", 0, { label: "Prefix A", buttonLabel: "Add prefix" }),
    node("btn-b", "button", 200, { label: "Prefix B" }),
    node("join-a", "joinText", 0, { config: { text_1: "A: ", separator: "" }, exposed: ["text"] }),
    node("join-b", "joinText", 200, { config: { text_1: "B: ", separator: "" }, exposed: ["text"] }),
    node("put-a", "replaceSelection", 0),
    node("put-b", "replaceSelection", 200),
    node("loose", "button", 400, { label: "Loose" }),
  ],
  edges: [
    edge("btn-a", "selection", "join-a", "text_2"),
    edge("btn-b", "selection", "join-b", "text_2"),
    edge("join-a", "text", "put-a", "text"),
    edge("join-b", "text", "put-b", "text"),
  ],
};

function setup(options: { granted?: boolean; refused?: boolean; isPrivate?: boolean; reading?: boolean } = {}) {
  const view = new EditorView({
    state: EditorState.create({
      doc: "one two three",
      selection: { anchor: 4, head: 7 },
      // Reading view makes the editor read-only.
      extensions: [
        editProposal({ controls: document.createElement("div") }),
        EditorState.readOnly.of(options.reading ?? false),
      ],
    }),
    parent: document.body,
  });
  const access = createDocumentAccess({
    getView: () => view,
    getActivePath: () => "draft.md",
    getActiveDocument: () => ({ isPrivate: () => options.isPrivate ?? false, frontmatterError: () => undefined }),
    getContent: () => "# Draft\n\none two three",
  });
  const file: FlowFileResponse = {
    kind: "flow",
    path: "tools/prefix.flow.html",
    revision: "r1",
    version: "1.0",
    name: "Prefix",
    graph,
    capabilities: [{ type: "readCurrentDocument" }],
    grantedCapabilities: [],
    runsUnattended: false,
  };
  const permissions = {
    mount: vi.fn(),
    unmount: vi.fn(),
    ensure: vi.fn(async () => options.granted ?? true),
    // A run's ask up front; a node's own ask during the run is `ensure`.
    ensureAll: vi.fn(async (needs: readonly PromptCapability[]) => ({
      allowed: !options.refused,
      asked: needs.map((need) => need.key),
    })),
  } as unknown as Permissions;
  const deps = {
    permissions,
    ensureAgent: vi.fn(async () => true),
    loadFile: vi.fn(async () => file),
    modelLists: emptyModelLists(),
    modelConsole: { logLlmCall: vi.fn(), logEntry: vi.fn() },
    work: { callStarted: vi.fn(), callEnded: vi.fn() },
    notices: { begin: vi.fn(), add: vi.fn() },
  };
  const invocation = {
    flow: { path: file.path, name: "Prefix" },
    path: "draft.md",
    source: { kind: "text" as const, access },
    openToSide: vi.fn(async () => {}),
    wrote: vi.fn(),
  };
  const run = (actionId: string) => runToolkitAction(invocation, actionId, deps, new AbortController().signal);
  return { view, deps, permissions, file, run, invocation };
}

// The host's one answer to every call in the test, but a route's own from `routes`.
function answer(status: number, body: unknown, routes: Record<string, unknown> = {}): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string) =>
        new Response(JSON.stringify(url in routes ? routes[url] : body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
}

// A button whose selection a Generate Text answers, its reply proposed in
// the selection's place.
const asking: FlowGraph = {
  nodes: [
    node("ask", "button", 0, { label: "Ask" }),
    node("say", "prompt", 0),
    node("gen", "generateText", 0, { label: "Answer", config: { model: "anthropic/claude-haiku-4-5" } }),
    node("put", "replaceSelection", 0),
  ],
  edges: [
    edge("ask", "selection", "say", "text"),
    edge("say", "prompt", "gen", "prompt"),
    edge("gen", "text", "put", "text"),
  ],
};

describe("runToolkitAction", () => {
  it("checks only the clicked branch and refuses it before proposing a change", async () => {
    const { view, run } = setup();
    const check = vi.mocked(requestFlowDependencies).mockClear();
    check.mockResolvedValueOnce([{ nodeId: "btn-a", message: "Grant revoked" }]);
    await expect(run("btn-a")).rejects.toThrow("Grant revoked");
    expect(check.mock.calls[0]?.[1]).toEqual(["btn-a"]);
    expect(hasProposal(view.state)).toBe(false);
  });

  it("runs only the clicked button's part and proposes its result over the selection", async () => {
    const { view, run } = setup();

    const rows = await run("btn-a");

    expect(rows).toEqual({ lines: ["Join Text · text: A: two"], warnings: [] });
    expect(view.state.doc.toString()).toBe("one two three");
    expect(hasProposal(view.state)).toBe(true);
    acceptAll(view);
    expect(view.state.doc.toString()).toBe("one A: two three");
  });

  it("tells the run's row the nodes running, by label, as each starts and finishes", async () => {
    const { deps, invocation } = setup();
    const running = vi.fn((_nodes: readonly string[]) => undefined);
    await runToolkitAction(invocation, "btn-a", deps, new AbortController().signal, { running });
    expect(running.mock.calls.map(([nodes]) => nodes)).toEqual([
      ["Prefix A"],
      [],
      ["Join Text"],
      [],
      ["Replace Selection"],
      [],
    ]);
  });

  it("asks for readCurrentDocument through the permissions, as this flow", async () => {
    const { permissions, run } = setup();
    await run("btn-b");
    expect(permissions.ensure).toHaveBeenCalledWith(
      { key: "readCurrentDocument", type: "readCurrentDocument" },
      expect.objectContaining({ kind: "flow", path: "tools/prefix.flow.html" }),
    );
    expect(permissions.unmount).toHaveBeenCalled();
  });

  it("acts on the selection as it was at the click, wherever it moves during the run", async () => {
    const { view, deps, file, run } = setup();
    deps.loadFile.mockImplementationOnce(async () => {
      view.dispatch({ selection: { anchor: 0 } });
      return file;
    });

    await run("btn-a");
    acceptAll(view);
    expect(view.state.doc.toString()).toBe("one A: two three");
  });

  it("asks for the click's grants together, before the Button runs", async () => {
    const { permissions, run } = setup();
    await run("btn-b");
    expect(permissions.ensureAll).toHaveBeenCalledWith(
      [{ key: "readCurrentDocument", type: "readCurrentDocument" }],
      expect.objectContaining({ kind: "flow", path: "tools/prefix.flow.html" }),
      { folders: false },
    );
    expect(vi.mocked(permissions.ensureAll).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(permissions.ensure).mock.invocationCallOrder[0],
    );
  });

  it("runs nothing when the click's grants are refused", async () => {
    const { view, permissions, run } = setup({ refused: true });
    await expect(run("btn-a")).rejects.toThrow("Permission denied, so nothing ran.");
    expect(permissions.ensure).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe("one two three");
    expect(permissions.unmount).toHaveBeenCalled();
  });

  it("names the node that failed, not everything downstream of it", async () => {
    const { run } = setup({ granted: false });
    await expect(run("btn-a")).rejects.toThrow(/^Prefix A: Permission denied/);
  });

  it("refuses a button with nothing wired from it, and one the flow no longer has", async () => {
    const { run } = setup();
    await expect(run("loose")).rejects.toThrow("Loose: Nothing is wired from it, so a click would run nothing");
    await expect(run("gone")).rejects.toThrow("no longer has that button");
  });

  it("refuses, in reading view, a button whose click proposes an edit, before anything runs or asks", async () => {
    const { view, permissions, run } = setup({ reading: true });
    await expect(run("btn-a")).rejects.toThrow(
      "Replace Selection requires editing. Switch the document to editing mode.",
    );
    expect(permissions.ensure).not.toHaveBeenCalled();
    expect(permissions.mount).not.toHaveBeenCalled();
    expect(hasProposal(view.state)).toBe(false);
  });

  it("runs a Show Result button in reading view, which proposes nothing", async () => {
    const { deps, file, run } = setup({ reading: true });
    deps.loadFile.mockResolvedValueOnce({
      ...file,
      graph: {
        nodes: [node("go", "button", 0, { label: "Show" }), node("show", "showResult", 0)],
        edges: [edge("go", "selection", "show", "text")],
      },
    });
    expect(await run("go")).toEqual({ lines: ["two"], warnings: [] });
  });

  // A Button that hands on just its path reads nothing, and opening a file
  // only shows it: the click asks for no grant at all.
  it("opens a file beside the document's group, asking for nothing", async () => {
    const { deps, permissions, file, run, invocation } = setup();
    deps.loadFile.mockResolvedValueOnce({
      ...file,
      graph: {
        nodes: [
          node("open", "button", 0, { label: "Open guide" }),
          node("beside", "resolvePath", 0, { config: { path: "style-guide.md" } }),
          node("show", "openToSide", 0),
        ],
        edges: [edge("open", "path", "beside", "base"), edge("beside", "path", "show", "path")],
      },
    });

    await run("open");
    expect(invocation.openToSide).toHaveBeenCalledWith("style-guide.md");
    expect(permissions.ensure).not.toHaveBeenCalled();
  });

  it("never reads a private document", async () => {
    const { view, run } = setup({ isPrivate: true });
    await expect(run("btn-a")).rejects.toThrow("visibility: private");
    expect(hasProposal(view.state)).toBe(false);
  });

  it("logs each generation to the Console under the flow, the node and the document", async () => {
    answer(200, { reply: "2", model: "m" });
    try {
      const { view, deps, file, run } = setup();
      deps.loadFile.mockResolvedValueOnce({ ...file, graph: asking });

      await run("ask");

      expect(deps.modelConsole.logLlmCall).toHaveBeenCalledWith("Prefix · Answer on draft.md", {
        failed: false,
        model: "m",
        options: ["2"],
      });
      expect(deps.work.callStarted).toHaveBeenCalledWith("anthropic/claude-haiku-4-5");
      expect(deps.work.callEnded).toHaveBeenCalledWith("anthropic/claude-haiku-4-5");
      acceptAll(view);
      expect(view.state.doc.toString()).toBe("one 2 three");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a toolkit run's token total once, alongside the calls that made it", async () => {
    answer(200, { reply: "2", model: "m", usage: { input: 6, output: 1 } });
    try {
      const { deps, file, run } = setup();
      const graph = structuredClone(asking);
      graph.nodes.push(node("next", "generateText", 0));
      graph.edges.push(edge("gen", "prompt", "next", "prompt"));
      deps.loadFile.mockResolvedValueOnce({ ...file, graph });
      await run("ask");
      expect(deps.modelConsole.logLlmCall).toHaveBeenCalledTimes(2);
      expect(deps.modelConsole.logEntry.mock.calls).toEqual([
        ["info", "LLM", "Prefix on draft.md · Run total", "12 tokens in · 2 out"],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("includes just the default agent in the toolkit's up-front grants", async () => {
    const model = agentModelRef("claude-subscription", "opus");
    answer(200, { reply: "2", model });
    try {
      const { deps, file, run, permissions } = setup();
      const graph = structuredClone(asking);
      graph.nodes[2].config = {};
      deps.loadFile.mockResolvedValueOnce({ ...file, graph });
      deps.modelLists.defaultOf = () => model;
      await run("ask");
      const grants = vi.mocked(permissions.ensureAll).mock.calls[0][0].map((cap) => cap.type);
      expect(grants).toContain("useClaudeCode");
      expect(grants).not.toContain("useCodex");
      expect(deps.ensureAgent).toHaveBeenCalledExactlyOnceWith("claude-subscription");
      expect(deps.work.callStarted).toHaveBeenCalledWith(model);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("logs what a generation sent as context to the Console, and hands back only its warnings", async () => {
    const sent = {
      path: "/draft.md",
      files: ["/AGENTS.md"],
      searches: [],
      messages: [
        { level: "info", text: "Cut /AGENTS.md to its first 8,000 characters." },
        { level: "warn", text: "Left out /secret.md: it's private." },
      ],
    };
    answer(200, { reply: "Shot 1", model: "m", context: sent }, { "/api/flow/context-scopes": { scopes: ["space:"] } });
    try {
      const { deps, permissions, file, run } = setup();
      deps.loadFile.mockResolvedValueOnce({
        ...file,
        graph: {
          nodes: [
            node("ask", "button", 0, { label: "Ask" }),
            node("say", "prompt", 0),
            node("gen", "generateText", 0),
            node("show", "showResult", 0),
          ],
          edges: [
            edge("ask", "selection", "say", "text"),
            edge("say", "prompt", "gen", "prompt"),
            edge("ask", "path", "gen", "context"),
            edge("gen", "text", "show", "text"),
          ],
        },
      });

      expect(await run("ask")).toEqual({ lines: ["Shot 1"], warnings: ["Left out /secret.md: it's private."] });
      const asked = vi.mocked(permissions.ensureAll).mock.calls.map(([needs]) => needs.map((need) => need.key));
      expect(asked).toContainEqual(["sendContext:space:"]);
      expect(deps.modelConsole.logLlmCall).toHaveBeenCalledWith("Prefix · Generate Text (AI) on draft.md", {
        failed: false,
        model: "m",
        options: ["Shot 1"],
        context: [
          "Sent as context:",
          "/AGENTS.md",
          "Cut /AGENTS.md to its first 8,000 characters.",
          "Left out /secret.md: it's private.",
        ],
        warn: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("counts a failed call as an error on the document, keeping the tokens already spent", async () => {
    answer(500, { message: "The model refused.", usage: { input: 21, output: 0 } });
    try {
      const { deps, file, run } = setup();
      deps.loadFile.mockResolvedValueOnce({ ...file, graph: asking });

      await expect(run("ask")).rejects.toThrow("The model refused.");
      expect(deps.notices.begin).toHaveBeenCalledWith("draft.md", "toolkit");
      expect(deps.notices.add).toHaveBeenCalledWith("draft.md", "toolkit", {
        level: "error",
        count: 1,
        kind: "LLM",
        label: "Prefix · Answer on draft.md",
        content: "21 tokens in · 0 out\n\nThe model refused.",
        need: undefined,
      });
      expect(deps.modelConsole.logLlmCall).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("names the setting a refused model call needs, on its error and on the document's notice", async () => {
    const need = { kind: "defaultModel", output: "text" } as const;
    answer(500, { message: "No model selected.", need });
    try {
      const { deps, file, run } = setup();
      deps.loadFile.mockResolvedValueOnce({ ...file, graph: asking });

      const refused = await run("ask").catch((error: unknown) => error);
      expect((refused as Error).message).toMatch(/: No model selected\.$/);
      expect(setupNeedOf(refused)).toEqual(need);
      expect(deps.notices.add).toHaveBeenCalledWith("draft.md", "toolkit", expect.objectContaining({ need }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("records nothing of a generation the run stopped", async () => {
    const stop = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        stop.abort();
        throw new DOMException("The operation was aborted.", "AbortError");
      }),
    );
    try {
      const { deps, file, invocation } = setup();
      deps.loadFile.mockResolvedValueOnce({ ...file, graph: asking });

      await expect(runToolkitAction(invocation, "ask", deps, stop.signal)).rejects.toThrow();
      expect(deps.modelConsole.logLlmCall).not.toHaveBeenCalled();
      expect(deps.notices.add).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("runs the Lyrics shape: options from the model, stepped through in the proposal", async () => {
    answer(200, { options: ["deux", "zwei"], model: "m" });
    try {
      const { view, deps, file, run } = setup();
      deps.loadFile.mockResolvedValueOnce({
        ...file,
        graph: {
          nodes: [
            node("rhyme", "button", 0, { label: "Rhyme match", config: { requireSelection: "true" } }),
            node("say", "prompt", 0),
            node("opts", "generateOptions", 0, { config: { count: "2" } }),
            node("put", "replaceSelection", 0),
          ],
          edges: [
            edge("rhyme", "selection", "say", "text"),
            edge("say", "prompt", "opts", "prompt"),
            edge("opts", "options", "put", "options"),
          ],
        },
      });

      await run("rhyme");

      expect(deps.modelConsole.logLlmCall).toHaveBeenCalledWith("Prefix · Generate Options (AI) on draft.md", {
        failed: false,
        model: "m",
        options: ["deux", "zwei"],
      });
      expect(view.dom.querySelector(".cm-proposal-position")?.textContent).toBe("1/2");
      view.dom.querySelector<HTMLButtonElement>(".cm-proposal-next")?.click();
      acceptAll(view);
      expect(view.state.doc.toString()).toBe("one zwei three");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // A side input with a grant of its own, the style guide a Load Note reads,
  // never runs either: the Button runs before anything else.
  it("with Require a selection on the Button, a click with nothing selected runs and asks nothing", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { view, deps, permissions, file, run } = setup();
      view.dispatch({ selection: { anchor: 0 } });
      deps.loadFile.mockResolvedValueOnce({
        ...file,
        graph: {
          nodes: [
            node("rhyme", "button", 0, { label: "Rhyme match", config: { requireSelection: "true" } }),
            node("guide", "loadNote", 0, { config: { notePath: "space:style-guide.md" } }),
            node("ask", "joinText", 0, { config: { separator: "" } }),
            node("say", "prompt", 0),
            node("opts", "generateOptions", 0),
            node("put", "replaceSelection", 0),
          ],
          edges: [
            edge("guide", "body", "ask", "text_1"),
            edge("rhyme", "selection", "ask", "text_2"),
            edge("ask", "text", "say", "text"),
            edge("say", "prompt", "opts", "prompt"),
            edge("opts", "options", "put", "options"),
          ],
        },
      });

      await expect(run("rhyme")).rejects.toThrow("Rhyme match: Select some text first");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(permissions.ensure).not.toHaveBeenCalled();
      expect(permissions.ensureAll).not.toHaveBeenCalled();
      expect(hasProposal(view.state)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("runToolkitAction in a Table", () => {
  // The rows a click hands on, through a zone, into one exposed line.
  const perRow: FlowGraph = {
    nodes: [
      node("go", "button", 0, { label: "Titles" }),
      node("each", "forEach", 0),
      node("field", "getField", 0, { config: { field1Key: "title" } }),
      node("end", "forEachEnd", 0, { config: { forEach: "each" } }),
      node("join", "joinText", 0, { config: { separator: ", " }, exposed: ["text"] }),
    ],
    edges: [
      edge("go", "selected_rows", "each", "list"),
      edge("each", "item", "field", "object"),
      edge("field", "field_1", "end", "value_1"),
      edge("end", "list_1", "join", "list"),
    ],
  };

  function inTable(graph: FlowGraph, at: Partial<TableAtClick> = {}) {
    const ran = setup();
    ran.deps.loadFile.mockResolvedValueOnce({ ...ran.file, graph });
    const invocation = {
      flow: { path: ran.file.path, name: "Prefix" },
      path: "shots.table.html",
      source: {
        kind: "table" as const,
        at: {
          content: "<table></table>",
          columns: [{ id: "title", label: "Title", type: "text" as const }],
          rows: [{ values: { title: "Dawn" } }, { values: { title: "Dusk" } }],
          places: [0, 3],
          private: false,
          ...at,
        },
      },
      openToSide: vi.fn(async () => {}),
      wrote: vi.fn(),
    };
    const row = {
      ask: vi.fn(async (_ask: ToolkitAsk, _signal: AbortSignal) => false),
      running: vi.fn((_nodes: readonly string[]) => undefined),
    };
    const run = (id: string) => runToolkitAction(invocation, id, ran.deps, new AbortController().signal, row);
    return { ...ran, run, row, invocation };
  }

  const focus = { row: { values: { title: "Noon" } }, place: 1 };
  const onFocus: FlowGraph = {
    nodes: [
      node("focus", "activeRow", 0),
      node("name", "getField", 1, { config: { field1Key: "title" } }),
      node("show", "showResult", 2),
    ],
    edges: [edge("focus", "row", "name", "object"), edge("name", "field_1", "show", "text")],
  };

  it("uses a separate row snapshot and only asks for a grant on explicit review", async () => {
    const { invocation, deps, permissions, file } = inTable(onFocus, { activeRow: focus });
    const run = (activeRow: "review" | "follow") =>
      runToolkitAction({ ...invocation, activeRow }, "focus", deps, new AbortController().signal);
    await expect(run("follow")).rejects.toThrow("Allow this Flow");
    expect(permissions.ensureAll).not.toHaveBeenCalled();
    deps.loadFile.mockResolvedValueOnce({ ...file, graph: onFocus });
    expect(await run("review")).toEqual({ lines: ["Noon"], warnings: [] });
    expect(permissions.ensureAll).toHaveBeenCalledOnce();
  });

  it.each(["selected", "index"])("refuses a write fed by %s even with another guarded writer", async (port) => {
    const graph = {
      nodes: [
        ...onFocus.nodes,
        node("choose", "selectItem", 3),
        node("bad", "updateRow", 4),
        node("good", "updateRow", 5),
      ],
      edges: [
        ...onFocus.edges,
        edge("focus", "row", "choose", "list"),
        edge("choose", "item", "good", "row"),
        edge("choose", port, "bad", "row"),
      ],
    };
    const { invocation, deps, permissions } = inTable(graph, { activeRow: focus });
    await expect(
      runToolkitAction({ ...invocation, activeRow: "review" }, "focus", deps, new AbortController().signal),
    ).rejects.toThrow("cannot run on row focus");
    expect(permissions.ensureAll).not.toHaveBeenCalled();
  });

  it("a stale row trigger cannot start a Button that took its id", async () => {
    const { invocation, deps, permissions } = inTable(perRow, { activeRow: focus });
    await expect(
      runToolkitAction({ ...invocation, activeRow: "follow" }, "go", deps, new AbortController().signal),
    ).rejects.toThrow("trigger changed");
    expect(permissions.ensureAll).not.toHaveBeenCalled();
  });

  it("hands the Button the rows selected at the click, keyed by column id", async () => {
    const { run } = inTable(perRow);
    expect(await run("go")).toEqual({ lines: ["Join Text · text: Dawn, Dusk"], warnings: [] });
  });

  it("stops a click with no row selected before asking anything", async () => {
    const { run, permissions } = inTable(perRow, { rows: [] });
    await expect(run("go")).rejects.toThrow("Titles: Select some rows first");
    expect(permissions.ensureAll).not.toHaveBeenCalled();
  });

  it("never reads a private Table's rows", async () => {
    const { run } = inTable(perRow, { private: true });
    await expect(run("go")).rejects.toThrow("visibility: private");
  });

  // Each write is told as it lands, so the Table the click was made in reads
  // it again under the user's ticks.
  it("writes back into each selected row, telling the window of every write", async () => {
    answer(200, { path: "shots.table.html" });
    try {
      const status = [{ id: "status", label: "Status", type: "text" }];
      const { run, invocation } = inTable(
        {
          nodes: [
            node("go", "button", 0, { label: "Mark done" }),
            node("each", "forEach", 0),
            node("set", "updateRow", 0, { config: { columns: status, values: { status: "Done" } } }),
            node("end", "forEachEnd", 0, { config: { forEach: "each" } }),
          ],
          edges: [
            edge("go", "selected_rows", "each", "list"),
            edge("each", "item", "set", "row"),
            edge("go", "path", "set", "path"),
          ],
        },
        {
          rows: [{ id: "r_000000d1", values: { title: "Dawn" } }, { values: { title: "Dusk" } }],
        },
      );
      await run("go");
      const sent = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith("/api/flow/update-row"))
        .map(([, init]) => JSON.parse(String(init?.body)));
      // Each row is found at its place in the Table clicked in, and by its
      // id where it has one.
      expect(sent.map(({ targetPath, match, place, id, values }) => [targetPath, match, place, id, values])).toEqual([
        ["space:shots.table.html", { title: "Dawn" }, 0, "r_000000d1", { status: "Done" }],
        ["space:shots.table.html", { title: "Dusk" }, 3, undefined, { status: "Done" }],
      ]);
      expect(invocation.wrote.mock.calls).toEqual([["shots.table.html"], ["shots.table.html"]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Rows go through a zone side by side, so its node is still running for
  // one row when it finishes another.
  it("names a zone's node until the last row it runs for finishes", async () => {
    const answers: (() => void)[] = [];
    const reply = () =>
      new Response(JSON.stringify({ path: "shots.table.html" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    // The run's own log lines are answered at once: only the rows wait.
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        String(url).endsWith("/api/generations/runs")
          ? Promise.resolve(new Response(null, { status: 204 }))
          : new Promise<Response>((resolve) => answers.push(() => resolve(reply()))),
      ),
    );
    try {
      const status = [{ id: "status", label: "Status", type: "text" }];
      const { run, row, invocation } = inTable({
        nodes: [
          node("go", "button", 0, { label: "Mark done" }),
          node("each", "forEach", 0),
          node("set", "updateRow", 0, { config: { columns: status, values: { status: "Done" } } }),
          node("end", "forEachEnd", 0, { config: { forEach: "each" } }),
        ],
        edges: [
          edge("go", "selected_rows", "each", "list"),
          edge("each", "item", "set", "row"),
          edge("go", "path", "set", "path"),
        ],
      });
      const told = () => row.running.mock.calls.map(([nodes]) => nodes);
      const ran = run("go");
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      expect(told().at(-1)).toEqual(["For Each", "Update Row"]);

      answers[0]();
      await vi.waitFor(() => expect(invocation.wrote).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(told().at(-1)).toEqual(["For Each", "Update Row"]);

      answers[1]();
      await ran;
      expect(told()).toEqual([["Mark done"], [], ["For Each"], ["For Each", "Update Row"], ["For Each"], []]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses a button that proposes text, before anything runs or asks", async () => {
    const { run, permissions } = inTable(graph);
    await expect(run("btn-a")).rejects.toThrow(
      "Replace Selection needs a text document, and this button is a Table's.",
    );
    expect(permissions.ensureAll).not.toHaveBeenCalled();
  });

  it("asks once for a column whose paths a zone reads, on the Table clicked in", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    try {
      const { run, permissions } = inTable(
        {
          nodes: [
            node("go", "button", 0, { label: "Notes" }),
            node("each", "forEach", 0),
            node("field", "getField", 0, { config: { field1Key: "script" } }),
            node("load", "loadNote", 0),
            node("end", "forEachEnd", 0, { config: { forEach: "each" } }),
          ],
          edges: [
            edge("go", "selected_rows", "each", "list"),
            edge("each", "item", "field", "object"),
            edge("field", "field_1", "load", "path"),
            edge("load", "raw", "end", "value_1"),
          ],
        },
        { columns: [{ id: "script", label: "Script", type: "path" }], rows: [{ values: { script: "a.md" } }] },
      );
      await run("go").catch(() => undefined);
      const [asked, , options] = vi.mocked(permissions.ensureAll).mock.calls[0];
      expect(asked.map((capability) => capability.key)).toContain("readColumn:space:shots.table.html#script");
      // The column's grant covers every file it names, so none is left to find.
      expect(options).toEqual({ folders: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("asks in the run's row once the first row generated, and runs no other on Stop", async () => {
    answer(200, { reply: "made", model: "m" });
    try {
      const { run, row } = inTable({
        nodes: [
          node("go", "button", 0, { label: "Write" }),
          node("each", "forEach", 0),
          node("field", "getField", 0, { config: { field1Key: "title" } }),
          node("say", "prompt", 0),
          node("gen", "generateText", 0, { config: { model: "anthropic/claude-haiku-4-5" } }),
          node("end", "forEachEnd", 0, { config: { forEach: "each" } }),
        ],
        edges: [
          edge("go", "selected_rows", "each", "list"),
          edge("each", "item", "field", "object"),
          edge("field", "field_1", "say", "text"),
          edge("say", "prompt", "gen", "prompt"),
          edge("gen", "text", "end", "value_1"),
        ],
      });
      await run("go");
      expect(row.ask).toHaveBeenCalledTimes(1);
      expect(row.ask.mock.calls[0][0]).toEqual({ title: "Row 1 done", files: [], rest: 1 });
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("generate"))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
