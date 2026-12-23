import { describe, expect, it, vi } from "vitest";
import {
  type AgentAdapter,
  type AgentCommand,
  type AgentGrants,
  type AgentRequest,
  createAgentHost,
} from "../../src/server/workArea/agentHost.ts";
import type { SpaceFS } from "../../src/server/workArea/spaceFS.ts";
import type { StagingBackend } from "../../src/server/workArea/stagingBackend.ts";
import { type SetupWorkArea, workAreas } from "../support/workAreaFixtures.ts";

const plan = "Notes/Plan.md";
const library = "lib:reference/Notes/Plan.md";
const hidden = "---\nvisibility: private\n---\nSecret";
const read = (path = plan): AgentCommand => ({ name: "read_space_file", arguments: { path } });
const search = (query: string, folder?: string): AgentCommand => ({
  name: "search_space_passages",
  arguments: { query, folder },
});
const edit = (path = plan): AgentCommand => ({ name: "propose_edit_file", arguments: { path, newContent: "revised" } });

const change = (find: string, replace: string, path = plan): AgentCommand => ({
  name: "propose_edits",
  arguments: { path, changes: [{ find, replace }] },
});

type Script = (request: AgentRequest) => Promise<void>;

function builtIn(script: Script): AgentAdapter {
  return {
    async run(request) {
      await script(request);
      return { status: "completed", sessionId: "agent-session" };
    },
  };
}

function privateMcp(script: Script): AgentAdapter {
  return builtIn(async (request) => {
    async function callTool(input: AgentCommand) {
      const result = await request.invoke(JSON.parse(JSON.stringify(input)));
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    await script({
      ...request,
      async invoke(command) {
        const result = await callTool(command);
        return JSON.parse(result.content[0].text);
      },
    });
  });
}

function revision(view: SpaceFS, path: string) {
  const entry = view.stat(path);
  if (!entry) throw new Error(`Missing fixture file ${path}`);
  return entry.revision;
}

async function fixture(create: SetupWorkArea, sandboxId?: string) {
  const backend = await create(
    {
      [plan]: "kept",
      [library]: "library",
      "Notes/Private.md": hidden,
      "Notes/Draft.md": "public",
      "Notes/Agents.MD": "instructions",
      "Notes-old/Plan.md": "outside",
      "Notes/Broken.md": "---\ninvalid: [\n---\nSecret",
    },
    { sandboxIds: sandboxId ? [sandboxId] : [] },
  );
  const thread = backend.thread("A", sandboxId);
  const set = backend.begin(thread);
  const controller = new AbortController();
  const access: { current?: AgentGrants } = { current: { read: ["", "lib:reference"], edit: ["Notes"] } };
  const turn = { turnId: "turn", prompt: "Revise the plan", signal: controller.signal, grants: () => access.current };
  async function seed(path = plan, content = "working") {
    await backend.stage(
      { set, turnId: "previous", callId: path },
      [{ kind: "replace", path, expected: revision(backend.working(sandboxId), path), content }],
      () => {},
    );
  }
  return { backend, thread, set, turn, controller, access, seed };
}

describe.each(
  workAreas.flatMap((area) => [
    { ...area, name: "built-in", adapter: builtIn },
    { ...area, name: "private MCP", adapter: privateMcp },
  ]),
)("$storage $name editor commands", ({ adapter, create }) => {
  it("lists and creates visible documents without treating a concurrent read as an edit base", async () => {
    const { backend, thread, set, turn } = await fixture(create);
    const path = "Notes/New.md";
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        const [prior, blind] = await Promise.all([invoke(read()), invoke(edit())]);
        expect(prior).toMatchObject({ kind: "read" });
        expect(blind).toEqual({ kind: "refused", code: "invalid" });
        expect(await invoke({ name: "propose_create_document", arguments: { path, content: "new" } })).toMatchObject({
          kind: "staged",
          receipt: { paths: [path] },
        });
        expect(await invoke({ name: "list_space_files", arguments: { path: "Notes" } })).toEqual({
          kind: "list",
          paths: ["Notes/Draft.md", path, plan],
          more: false,
        });
        expect(await invoke(edit(path))).toEqual({ kind: "refused", code: "invalid" });
        expect(await invoke(read(path))).toEqual({ kind: "read", path, content: "new" });
      }),
    );
    await host.prompt(turn);
    expect(backend.review(set).operations).toHaveLength(1);
  });

  it("runs the host's own readers in turn with the changes, a document read whole ready to edit", async () => {
    const { backend, thread, turn, seed, access } = await fixture(create);
    await seed();
    const seen = (path: string, content?: string) => async () => {
      const text = backend.working().readText(path);
      return { text, whole: { path, content: content ?? text } };
    };
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke, consult }) => {
        // Text the host doesn't hold bases no edit, nor does a private file.
        expect(await consult(seen(plan, "older"))).toBe("working");
        expect(await invoke(edit())).toEqual({ kind: "refused", code: "invalid" });
        expect(await consult(seen("Notes/Private.md"))).toBe(hidden);
        expect(await invoke(edit("Notes/Private.md"))).toMatchObject({ kind: "refused", code: "unavailable" });
        const [text, blind] = await Promise.all([consult(seen(plan)), invoke(edit())]);
        expect(text).toBe("working");
        expect(blind).toEqual({ kind: "refused", code: "invalid" });
        const [changed, after] = await Promise.all([invoke(edit()), consult(seen(plan))]);
        expect(changed).toMatchObject({ kind: "staged" });
        expect(after).toBe("revised");
        await expect(consult(() => Promise.reject(new Error("unreadable")))).rejects.toThrow("unreadable");
        const reader = vi.fn(seen(plan));
        access.current = undefined;
        await expect(consult(reader)).rejects.toMatchObject({ code: "denied" });
        expect(reader).not.toHaveBeenCalled();
      }),
    );
    await host.prompt(turn);
  });

  it("reads the working predecessor and credits one replacement to the bound call", async () => {
    const { backend, thread, set, turn, seed } = await fixture(create);
    await seed();
    const before = backend.working();
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        expect(await invoke(read())).toEqual({ kind: "read", path: plan, content: "working" });
        const result = await invoke(edit());
        expect(result).toMatchObject({ kind: "staged", receipt: { paths: [plan] } });
        if (result.kind !== "staged") throw new Error("Expected a staged edit");
        const review = backend.review(set);
        expect(review.operations).toHaveLength(2);
        expect(review.operations[1]).toMatchObject({
          by: { kind: "assistant", turn: turn.turnId, call: result.callId },
          changes: [
            {
              path: plan,
              base: backend.kept().stat(plan),
              before: before.stat(plan),
              after: backend.working().stat(plan),
            },
          ],
        });
      }),
    );
    await host.prompt(turn);
    expect(backend.working().readText(plan)).toBe("revised");
    expect(backend.kept().readText(plan)).toBe("kept");
  });

  it("adds up changes to passages after one read, each kept as an edit of its own", async () => {
    const { backend, thread, set, turn } = await fixture(create);
    const path = "Notes/New.md";
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        expect(await invoke(change("kept", "x"))).toEqual({ kind: "refused", code: "invalid" });
        await invoke(read());
        const both = await Promise.all([invoke(change("kept", "kept safe")), invoke(change("safe", "dry"))]);
        expect(both).toMatchObject([{ kind: "staged" }, { kind: "staged" }]);
        expect(await invoke(edit())).toEqual({ kind: "refused", code: "conflict" });
        await invoke({ name: "propose_create_document", arguments: { path, content: "new" } });
        expect(await invoke(change("new", "newer", path))).toMatchObject({ kind: "staged" });
      }),
    );
    await host.prompt(turn);
    expect(backend.working().readText(plan)).toBe("kept dry");
    expect(backend.working().readText(path)).toBe("newer");
    expect(backend.kept().readText(plan)).toBe("kept");
    expect(backend.review(set).operations).toHaveLength(4);
  });

  it("makes all of a call's changes or none, and says which passage it couldn't place", async () => {
    const { backend, thread, set, turn, seed } = await fixture(create);
    await seed(plan, "The bell. The bell.");
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        await invoke(read());
        const changes = [
          { find: "The bell. The", replace: "The" },
          { find: "gull", replace: "tern" },
        ];
        expect(await invoke({ name: "propose_edits", arguments: { path: plan, changes } })).toMatchObject({
          kind: "refused",
          code: "invalid",
          problems: [expect.stringContaining("Change 2: the passage to find isn't in the document.")],
        });
        expect(await invoke(change("The bell.", "A gull."))).toMatchObject({
          kind: "refused",
          problems: [expect.stringContaining("appears 2 times")],
        });
      }),
    );
    await host.prompt(turn);
    expect(backend.review(set).operations).toHaveLength(1);
    expect(backend.working().readText(plan)).toBe("The bell. The bell.");
  });

  it("refuses to change a passage once the user has saved over the turn's own edit", async () => {
    const { backend, thread, set, turn } = await fixture(create);
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        await invoke(read());
        await invoke(change("kept", "revised"));
        await backend.save(set.sandboxId, plan, revision(backend.working(), plan), "revised by hand");
        expect(await invoke(change("revised", "undone"))).toEqual({ kind: "refused", code: "conflict" });
        await invoke(read());
        expect(await invoke(change("by hand", "again"))).toMatchObject({ kind: "staged" });
      }),
    );
    await host.prompt(turn);
    expect(backend.working().readText(plan)).toBe("revised again");
  });

  it("asks for a fresh read before changing a passage an earlier turn edited", async () => {
    const { backend, thread, turn, seed } = await fixture(create);
    await seed();
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        expect(await invoke(change("working", "x"))).toEqual({ kind: "refused", code: "invalid" });
        for (const [text, path] of [
          ["instructions", "Notes/Agents.MD"],
          ["outside", "Notes-old/Plan.md"],
        ]) {
          expect(await invoke(change(text, "x", path))).toEqual({ kind: "refused", code: "invalid" });
        }
        expect(await invoke(change("Secret", "x", "Notes/Private.md"))).toEqual({
          kind: "refused",
          code: "unavailable",
        });
      }),
    );
    await host.prompt(turn);
    expect(backend.working().readText(plan)).toBe("working");
  });

  it("ranks granted folders together once, omitting presets, libraries and instructions", async () => {
    const backend = await create({
      [plan]: "Ocean",
      [library]: "Ocean",
      "_presets.json": JSON.stringify({ templates: ["Notes/Templates/"] }),
      "Notes/Templates/Page.md": "Ocean",
      "Notes/AGENTS.md": "Ocean",
      "Notes/Sub/Wave.md": "Ocean waves",
      "Notes/Scene.fountain": "Ocean",
      "Other/Sea.md": "Ocean",
    });
    const thread = backend.thread("A");
    let grants = ["Notes", "Notes/Sub", "Other", "lib:reference"];
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        const initial = await invoke(search("ocean"));
        expect(initial).toMatchObject({
          kind: "passages",
          data: { matches: [{ path: plan }, { path: "Other/Sea.md" }, { path: "Notes/Sub/Wave.md" }] },
        });
        expect(await invoke(edit())).toEqual({ kind: "refused", code: "invalid" });
        expect(await invoke(search("ocean", "Notes/Sub/"))).toMatchObject({
          data: { folders: ["Notes/Sub"], matches: [{ path: "Notes/Sub/Wave.md" }] },
        });
        grants = ["Notes"];
        const missing = { kind: "refused", code: "unavailable" };
        for (const folder of ["", "Other", "Notes/Missing", "lib:reference"]) {
          expect(await invoke(search("ocean", folder))).toEqual(missing);
        }
        expect(await invoke(search("ocean"))).toMatchObject({
          data: { folders: ["Notes"], matches: [{ path: plan }, { path: "Notes/Sub/Wave.md" }] },
        });
      }),
    );
    await host.prompt({
      turnId: "turn",
      prompt: "Find the ocean",
      signal: new AbortController().signal,
      grants: () => ({ read: grants, edit: ["Notes"] }),
    });
  });

  it("withholds a long search when the turn is revoked during the scan", async () => {
    const notes = Object.fromEntries(Array.from({ length: 128 }, (_, i) => [`Notes/${i}.md`, "ocean"]));
    const backend = await create(notes);
    const host = createAgentHost(
      backend,
      backend.thread("A"),
      adapter(async ({ invoke, revoke }) => {
        const result = invoke(search("ocean"));
        setImmediate(revoke);
        expect(await result).toEqual({ kind: "refused", code: "denied" });
      }),
    );
    await host.prompt({
      turnId: "turn",
      prompt: "Find the ocean",
      signal: new AbortController().signal,
      grants: () => ({ read: ["Notes"] }),
    });
  });

  it("preserves a user save between the full read and the edit", async () => {
    const { backend, thread, set, turn, seed } = await fixture(create);
    await seed();
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        await invoke(read());
        await backend.save(set.sandboxId, plan, revision(backend.working(), plan), "manual");
        expect(await invoke(edit())).toEqual({ kind: "refused", code: "conflict" });
      }),
    );
    await host.prompt(turn);
    expect(backend.working().readText(plan)).toBe("manual");
    expect(backend.review(set).operations.map((op) => op.by.kind)).toEqual(["assistant", "user"]);
  });

  it("lets another thread read pending work without taking ownership", async () => {
    const { backend, set, turn, seed } = await fixture(create);
    await seed();
    const host = createAgentHost(
      backend,
      backend.thread("B"),
      adapter(async ({ invoke }) => {
        expect(await invoke(search("working"))).toMatchObject({ data: { matches: [{ path: plan }] } });
        expect(await invoke(search("kept"))).toMatchObject({ data: { matches: [] } });
        expect(await invoke(read())).toMatchObject({ content: "working" });
        expect(await invoke(edit())).toEqual({ kind: "blocked", path: plan, thread: "A" });
      }),
    );
    await host.prompt(turn);
    expect(backend.review(set).operations).toHaveLength(1);
    expect(backend.working().readText(plan)).toBe("working");
  });

  it("hides both private versions and refuses access outside the current grants", async () => {
    const { backend, thread, set, turn, access, seed } = await fixture(create);
    await seed("Notes/Private.md", "pending removal of the private marker");
    await seed("Notes/Draft.md", hidden);
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        expect(await invoke(search("secret pending public"))).toMatchObject({ data: { matches: [], references: [] } });
        const missing = await invoke(read("Notes/Missing.md"));
        expect(missing).toEqual({ kind: "refused", code: "unavailable" });
        for (const path of ["Notes/Private.md", "Notes/Draft.md", "Notes/Broken.md", ".pragma/settings.json"]) {
          expect(await invoke(read(path))).toEqual(missing);
          expect(await invoke(edit(path))).toEqual(missing);
        }
        for (const path of ["Notes/Agents.MD", "Notes-old/Plan.md"]) {
          expect(await invoke(read(path))).toMatchObject({ kind: "read" });
          expect(await invoke(edit(`space:${path}`))).toMatchObject({ kind: "staged", receipt: { paths: [path] } });
        }
        expect(await invoke(read(library))).toMatchObject({ content: "library" });
        expect(await invoke(edit(library))).toEqual({ kind: "refused", code: "denied" });
        access.current = { read: [""] };
        expect(await invoke(read(library))).toEqual(missing);
        expect(await invoke(read())).toMatchObject({ content: "kept" });
        expect(await invoke(edit())).toEqual({ kind: "refused", code: "denied" });
      }),
    );
    await host.prompt(turn);
    expect(backend.review(set).operations).toHaveLength(4);
  });

  it("keeps privacy and scope checks across pending moves and extension changes", async () => {
    const { backend, set, turn, access, seed } = await fixture(create);
    await seed("Notes/Private.md", "pending removal of the private marker");
    await seed("Notes/Draft.md", hidden);
    async function move(path: string, to: string) {
      await backend.stage(
        { set, turnId: "move", callId: to },
        [{ kind: "move", path, expected: revision(backend.working(), path), to }],
        () => {},
      );
    }
    await move("Notes/Private.md", "Notes/First.txt");
    await move("Notes/First.txt", "Notes/Second.txt");
    await backend.save(set.sandboxId, "Notes/Second.txt", revision(backend.working(), "Notes/Second.txt"), "manual");
    await move("Notes/Draft.md", "Notes/Draft.txt");
    await move("Notes-old/Plan.md", "Notes/Other.md");
    const host = createAgentHost(
      backend,
      backend.thread("B"),
      adapter(async ({ invoke }) => {
        expect(await invoke(read("Notes/Other.md"))).toMatchObject({ content: "outside" });
        access.current = { read: ["Notes"], edit: ["Notes"] };
        expect(await invoke(search("outside"))).toMatchObject({ data: { matches: [], references: [] } });
        for (const path of ["Notes/Second.txt", "Notes/Draft.txt", "Notes/Other.md"]) {
          expect(backend.working().stat(path)?.kind).toBe("file");
          expect(await invoke(read(path))).toEqual({ kind: "refused", code: "unavailable" });
          // A kind no thread changes is told by its name alone.
          const code = path.endsWith(".txt") ? "invalid" : "unavailable";
          expect(await invoke(edit(path))).toMatchObject({ kind: "refused", code });
        }
      }),
    );
    await host.prompt(turn);
  });

  it("accepts only whole reads and refuses forged authority and user-only actions", async () => {
    const { backend, thread, set, turn } = await fixture(create);
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke }) => {
        const invalid = { kind: "refused", code: "invalid" };
        expect(await invoke(read(library))).toMatchObject({ content: "library" });
        const partial = { ...read(), arguments: { path: plan, section: "Part" } };
        expect(await invoke(partial as AgentCommand)).toEqual(invalid);
        expect(await invoke(edit())).toEqual(invalid);
        expect(await invoke(read())).toMatchObject({ content: "kept" });
        for (const request of [
          { ...edit(), callId: "spoofed", threadId: "B", actor: "user" },
          { ...edit(), arguments: { ...edit().arguments, set, scope: "", view: "kept" } },
          { ...edit(), arguments: { path: plan, newContent: 4 } },
          read("/etc/passwd"),
          read("../Plan.md"),
          ...["keep", "discard", "allow_scope"].map((name) => ({ name, arguments: {} })),
        ]) {
          expect(await invoke(request as AgentCommand)).toEqual(invalid);
        }
      }),
    );
    await host.prompt(turn);
    expect(backend.review(set).operations).toEqual([]);
  });

  it.each(["revoke", "cancel"] as const)("rechecks authority at commit after %s", async (event) => {
    const { backend, thread, set, turn, access, controller } = await fixture(create);
    const delayed: StagingBackend = {
      ...backend,
      stage(call, mutations, authorize) {
        if (event === "cancel") controller.abort();
        else access.current = undefined;
        return backend.stage(call, mutations, authorize);
      },
    };
    const host = createAgentHost(
      delayed,
      thread,
      adapter(async ({ invoke }) => {
        await invoke(read());
        expect(await invoke(edit())).toEqual({ kind: "refused", code: "denied" });
      }),
    );
    const result = await host.prompt(turn);
    if (event === "cancel") expect(result.status).toBe("cancelled");
    expect(backend.review(set).operations).toEqual([]);
    expect(backend.working().readText(plan)).toBe("kept");
  });

  it("leaves a committed edit in its bound sandbox when cancellation follows", async () => {
    const { backend, thread, set, turn, controller, seed } = await fixture(create, "project");
    await seed();
    const messages: string[] = [];
    const host = createAgentHost(
      backend,
      thread,
      adapter(async ({ invoke, progress }) => {
        progress("Reading");
        expect(await invoke(read())).toMatchObject({ content: "working" });
        expect(await invoke(edit())).toMatchObject({ kind: "staged" });
        controller.abort();
        progress("Late update");
        expect(await invoke(read())).toEqual({ kind: "refused", code: "denied" });
      }),
    );
    expect(await host.prompt({ ...turn, progress: (text) => messages.push(text) })).toMatchObject({
      status: "cancelled",
    });
    expect(messages).toEqual(["Reading"]);
    expect(backend.working().readText(plan)).toBe("kept");
    expect(backend.working(set.sandboxId).readText(plan)).toBe("revised");
    expect(backend.review(set).operations).toHaveLength(2);
  });

  it("resumes a session with fresh authority and no reads from the last turn", async () => {
    const { backend, thread, set, turn } = await fixture(create);
    const requests: AgentRequest[] = [];
    const host = createAgentHost(
      backend,
      thread,
      adapter(async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          expect(request.sessionId).toBeUndefined();
          await request.invoke(read());
          return;
        }
        expect(request.sessionId).toBe("agent-session");
        expect(await requests[0].invoke(read())).toEqual({ kind: "refused", code: "denied" });
        expect(await request.invoke(edit())).toEqual({ kind: "refused", code: "invalid" });
        await backend.decide(backend.review(set), "discard", () => {});
        expect(await request.invoke(read())).toEqual({ kind: "refused", code: "closed" });
      }),
    );
    await host.prompt(turn);
    await host.prompt({ ...turn, turnId: "next" });
  });
});
