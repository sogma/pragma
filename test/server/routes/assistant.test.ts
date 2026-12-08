import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serializeFlowFile } from "../../../src/protocol/flowHtml.ts";
import { createSpaceApiRoutes } from "../../../src/server/routes.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";
import { giveSpaceLibraries } from "../../support/libraries.ts";

// Every model resolves to the one a test sets, so a turn runs with no
// provider configured.
const resolvedTo = vi.hoisted(() => ({
  model: undefined as unknown,
  effortLevels: [] as string[],
  maxTokens: undefined as number | undefined,
}));
vi.mock("../../../src/protocol/modelProvider.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModel: () => ({
    languageModel: resolvedTo.model,
    effortLevels: resolvedTo.effortLevels,
    wireModel: "mock",
    connection: { maxTokens: resolvedTo.maxTokens },
  }),
  // Opening reads a key; the stand-in model needs none.
  openModel: async (model: unknown) => model,
}));

let spaceRoot: string;
let configDir: string;

beforeEach(() => {
  configDir = isolateConfig();
  spaceRoot = tempSpace("pragma-assistant-");
  resolvedTo.effortLevels = [];
  resolvedTo.maxTokens = undefined;
});

// A turn names its chat; each starts one of its own.
const newChat = () => randomBytes(16).toString("hex");

function answering(text: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start" as const, warnings: [] },
        { type: "text-start" as const, id: "text" },
        { type: "text-delta" as const, id: "text", delta: text },
        { type: "text-end" as const, id: "text" },
        {
          type: "finish" as const,
          finishReason: { unified: "stop" as const, raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
        },
      ]),
    }),
  });
}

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
        body: JSON.stringify({ chat: newChat(), scope: "", message: "hi", model: "mock/model" }),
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
      body: JSON.stringify({ chat: newChat(), scope: "", message: "hi", model: "mock/model" }),
    });

    expect(res.status).toBe(200);
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
      "## Open Knowledge Format bundle (knowledge/index.md)",
    );
  });

  // A selection is the focused tab's: the tab beside is named, never quoted.
  it("quotes the node selected on the focused Flow's canvas, never on the Flow beside", async () => {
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
        body: JSON.stringify({ chat: newChat(), scope: "", message: "hi", model: "mock/model" }),
      });
      expect(res.status).toBe(200);
      return String(model.doStreamCalls[0].prompt[0].content);
    };

    expect(await promptFor("flowPath=p.flow.html&node=prompt-1")).toContain(
      "The writer has selected the Prompt node `prompt-1` on the canvas",
    );
    expect(await promptFor("besideFlowPath=p.flow.html&node=prompt-1")).not.toContain("The writer has selected");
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
      { id: "footage", label: "Footage", path: library, access: "read-only", copilot: "read-only" },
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
        body: JSON.stringify({ chat: newChat(), scope: "", message: "hi", model: "mock/model" }),
      });
      expect(res.status, query).toBe(200);
      return String(model.doStreamCalls[0].prompt[0].content);
    };

    expect(await promptFor("folderPath=stills&selectedFile=stills%2Fa.png")).toContain(
      "The writer has selected the image `stills/a.png`.",
    );
    expect(await promptFor("folderPath=stills&selectedFile=stills%2Fa.png&previewing=1")).toContain(
      "The writer is previewing the image `stills/a.png`.",
    );
    expect(await promptFor(`selectedFile=${encodeURIComponent("lib:footage/still.png")}&previewing=1`)).toContain(
      "The writer is previewing the image `lib:footage/still.png`.",
    );
    expect(await promptFor(`selectedFile=${encodeURIComponent("lib:footage/notes.md")}`)).toContain(
      "The writer has selected the file `lib:footage/notes.md`.",
    );
    for (const dropped of [".cache/b.png", "missing.png", "../outside.png", "lib:closed/still.png", "lib:gone/x.png"]) {
      const prompt = await promptFor(`folderPath=stills&selectedFile=${encodeURIComponent(dropped)}`);
      expect(prompt, dropped).not.toMatch(/The writer (has selected|is previewing)/);
    }
  });

  // None means none: a library the copilot may not see puts nothing of its
  // own on screen, its images included.
  it("names a library's file in its own view only where the copilot may read the library", async () => {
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
        body: JSON.stringify({ chat: newChat(), scope: "", message: "hi", model: "mock/model" }),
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
      { id: "footage", label: "Footage", path: library, access: "read-only", copilot: "read-only" },
    ]);
    for (const [param, libraryPath, named] of views) {
      expect(await promptFor(param, libraryPath), param).toContain(named);
    }
  });
});
