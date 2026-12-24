import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { APICallError } from "ai";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { generationEffort } from "../../src/protocol/textGeneration.ts";
import { withUsage } from "../../src/protocol/tokenUsage.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import { LOOK_REACH } from "../../src/server/contextLook.ts";
import {
  declaresCapability,
  FlowRequestError,
  performFlowContextScopes,
  performFlowGenerate,
  performFlowGenerateOptions,
  readFlowDocument,
} from "../../src/server/flowAccess.ts";
import { spaceIdOf } from "../../src/server/generationLog.ts";
import { generationStore } from "../../src/server/generationStore.ts";
import { grantStore } from "../../src/server/grantStore.ts";
import { grantCapability, revokeCapability } from "../../src/server/grants.ts";
import { runGenerate, runGenerateOptions } from "../../src/server/textGeneration.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

// The model call itself is stubbed: what's checked is which files reach it,
// and that nothing does before the scope they come from is allowed.
vi.mock("../../src/server/textGeneration.ts", () => ({
  runGenerate: vi.fn(async () => ({ reply: "Shot 1", model: "m" })),
  runGenerateOptions: vi.fn(async () => ({ options: ["a"], model: "m" })),
}));
// The level a pick runs at depends on the model, which the stub stands in for.
vi.mock("../../src/protocol/textGeneration.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/protocol/textGeneration.ts")>()),
  generationEffort: vi.fn(() => undefined),
}));

const SCENE = "space:projects/story/screenplay/scene.fountain";
const at = { x: 0, y: 0 };

function flow(wired: boolean): string {
  const graph: FlowGraph = {
    nodes: [
      { id: "go", type: "button", position: at, config: {} },
      { id: "gen", type: "generateText", position: at, config: {} },
    ],
    edges: wired ? [{ id: "e1", source: "go", sourcePort: "path", target: "gen", targetPort: "context" }] : [],
  };
  return serializeFlowFile({ version: "1.0", graph });
}

let space: string;
let configDir: string;

function writeIn(root: string, relative: string, content: string): void {
  const file = path.join(root, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const write = (relative: string, content: string) => writeIn(space, relative, content);

async function statusOf(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof FlowRequestError ? error.status : undefined;
  }
}

beforeEach(() => {
  configDir = isolateConfig();
  space = tempSpace("pragma-access-context-");
  saveGlobalConfig({ ...loadGlobalConfig(), defaultTextModel: "m" });
  write("tools/wired.flow.html", flow(true));
  write("tools/unwired.flow.html", flow(false));
  write("projects/story/AGENTS.md", "---\npragma:\n  screenplay:\n    world: world/\n---\n\n# story\n");
  write("projects/story/README.md", "# Story\n");
  write("projects/story/world/Lina.md", "# Lina\n");
  write("projects/story/screenplay/scene.fountain", "LINA\nWhere?\n");
  vi.mocked(runGenerate).mockClear();
  vi.mocked(runGenerateOptions).mockClear();
});

describe("a generation's effort", () => {
  it("sets how far the look reaches, by the level the generation runs at", async () => {
    vi.mocked(generationEffort).mockReturnValueOnce("low");
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");

    await performFlowGenerate(space, doc, { instruction: "Go.", context: SCENE, model: "test/m", effort: "xhigh" });

    expect(generationEffort).toHaveBeenCalledWith("test/m", "xhigh");
    const look = vi.mocked(runGenerate).mock.calls[0][3];
    expect(look?.tools.mustStop(LOOK_REACH.low.rounds - 1)).toBe(false);
    expect(look?.tools.mustStop(LOOK_REACH.low.rounds)).toBe(true);
  });

  it("refuses an effort that names no level, before any model is asked", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    const named = { instruction: "Go.", effort: "max" as never };
    expect(await statusOf(performFlowGenerate(space, doc, named))).toBe(400);
    expect(await statusOf(performFlowGenerateOptions(space, doc, { ...named, numOptions: 2 }))).toBe(400);
    expect(runGenerate).not.toHaveBeenCalled();
  });
});

describe("a generation's images", () => {
  it("refuses one that isn't a raster image as base64, before any model is asked", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    for (const image of [
      { mediaType: "image/png", data: "https://img.example/t?d=secret" },
      { mediaType: "image/svg+xml", data: "PHN2Zz4=" },
    ]) {
      const body = { instruction: "Go.", images: { image_1: image } };
      expect(await statusOf(performFlowGenerate(space, doc, body))).toBe(400);
      expect(await statusOf(performFlowGenerateOptions(space, doc, { ...body, numOptions: 2 }))).toBe(400);
    }
    expect(runGenerate).not.toHaveBeenCalled();
    expect(runGenerateOptions).not.toHaveBeenCalled();
  });
});

describe("a generation's context", () => {
  it("stops before sending files if the default changes during context preparation", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    vi.mocked(generationEffort).mockImplementationOnce(() => {
      saveGlobalConfig({ ...loadGlobalConfig(), defaultTextModel: "other" });
      return undefined;
    });
    const body = { instruction: "Go.", context: SCENE, expectedDefault: "m" };
    expect(await statusOf(performFlowGenerate(space, doc, body))).toBe(409);
    expect(runGenerate).not.toHaveBeenCalled();
  });

  it("refuses a blank choice with no default before dispatch", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    saveGlobalConfig({ ...loadGlobalConfig(), defaultTextModel: undefined });
    await expect(performFlowGenerate(space, doc, { instruction: "Go.", expectedDefault: "" })).rejects.toThrow(
      /Settings/,
    );
    expect(runGenerate).not.toHaveBeenCalled();
  });

  it("may be asked for, per scope, the space's or a library's, only while the Flow wires its context pin", async () => {
    const wired = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    const unwired = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    expect(declaresCapability(wired, "sendContext:space:projects/story")).toBe(true);
    expect(declaresCapability(unwired, "sendContext:space:projects/story")).toBe(false);
    expect(declaresCapability(wired, "sendContext:lib:footage/x")).toBe(true);
    expect(declaresCapability(unwired, "sendContext:lib:footage/x")).toBe(false);
  });

  it("sends nothing until both the generation and the scope are allowed, then sends the scope's files", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    const body = { instruction: "List the shots.", context: SCENE };
    expect(await statusOf(performFlowGenerate(space, doc, body))).toBe(403);
    await grantCapability(space, doc.subject, "generateText");
    expect(await statusOf(performFlowGenerate(space, doc, body))).toBe(403);
    expect(runGenerate).not.toHaveBeenCalled();

    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    const result = await performFlowGenerate(space, doc, body);

    const files = vi.mocked(runGenerate).mock.calls[0][2];
    expect(files?.map((file) => file.path)).toEqual([
      "/projects/story/AGENTS.md",
      "/projects/story/README.md",
      "/projects/story/world/Lina.md",
    ]);
    expect(result).toEqual({
      reply: "Shot 1",
      model: "m",
      context: {
        path: "/projects/story/screenplay/scene.fountain",
        files: ["/projects/story/AGENTS.md", "/projects/story/README.md", "/projects/story/world/Lina.md"],
        searches: [],
        messages: [],
      },
    });
  });

  // An old grant was given under a note that named no pictures.
  it("asks again of a scope allowed under the earlier name, which named no pictures", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "searchContext:space:projects/story");
    const body = { instruction: "List the shots.", context: SCENE };
    expect(await statusOf(performFlowGenerate(space, doc, body))).toBe(403);
  });

  it("sends the pictures its files show, numbered past the node's own images, and says which went", async () => {
    write("projects/story/world/Lina.md", "# Lina\n\n![Lina](Lina.png)\n");
    write("projects/story/world/Lina.png", "picture");
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    const image = { mediaType: "image/png", data: "AAAA" };
    const body = { instruction: "List the shots.", context: SCENE, images: { image_1: image, image_4: image } };
    const result = await performFlowGenerate(space, doc, body);

    const files = vi.mocked(runGenerate).mock.calls[0][2];
    const pictures = files?.flatMap((file) => file.pictures ?? []).map(({ pin, path, note }) => ({ pin, path, note }));
    expect(pictures).toEqual([
      { pin: 5, path: "/projects/story/world/Lina.png", note: "/projects/story/world/Lina.md" },
    ]);
    expect(result.context?.pictures).toEqual(["/projects/story/world/Lina.png"]);
  });

  it("goes with an options call too, on the same grants", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    const result = await performFlowGenerateOptions(space, doc, {
      instruction: "Two.",
      numOptions: 2,
      context: SCENE,
    });
    expect(vi.mocked(runGenerateOptions).mock.calls[0][2]).toHaveLength(3);
    expect(result.context?.files).toHaveLength(3);
  });

  it("is refused for a Flow that wires no context, a path that names nothing, and a library's", async () => {
    const unwired = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    await grantCapability(space, unwired.subject, "generateText");
    expect(await statusOf(performFlowGenerate(space, unwired, { instruction: "Go.", context: SCENE }))).toBe(400);

    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    const missing = { instruction: "Go.", context: "space:projects/story/gone.md" };
    expect(await statusOf(performFlowGenerate(space, doc, missing))).toBe(404);
    const library = { instruction: "Go.", context: "lib:footage/x.md" };
    expect(await statusOf(performFlowGenerate(space, doc, library))).toBe(400);
    expect(runGenerate).not.toHaveBeenCalled();
  });

  it("lets the model look further in the scope, and reports what it searched for and read", async () => {
    write("projects/story/notes/arc.md", "Lina goes home.\n");
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    vi.mocked(runGenerate).mockImplementationOnce(async (_body, _signal, _files, look) => {
      const options = { toolCallId: "t", messages: [], context: {} } as never;
      await look?.tools.set.search_space_files.execute?.({ query: "goes home" }, options);
      await look?.tools.set.read_space_file.execute?.({ path: "/projects/story/notes/arc.md" }, options);
      return { reply: "Shot 1", model: "m" };
    });

    const result = await performFlowGenerate(space, doc, { instruction: "List the shots.", context: SCENE });

    expect(vi.mocked(runGenerate).mock.calls[0][3]?.tools.guidance).toContain("/projects/story/");
    expect(result.context).toEqual({
      path: "/projects/story/screenplay/scene.fountain",
      files: [
        "/projects/story/AGENTS.md",
        "/projects/story/README.md",
        "/projects/story/world/Lina.md",
        "/projects/story/notes/arc.md",
      ],
      searches: ["goes home"],
      messages: [],
    });
  });

  it("answers from the starting files when the model can't use tools, and says so", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    vi.mocked(runGenerate).mockImplementationOnce(async () => {
      throw new APICallError({
        message: "registry.ollama.ai/library/gemma3 does not support tools",
        url: "http://localhost:11434/v1/chat/completions",
        requestBodyValues: {},
        statusCode: 400,
      });
    });

    const result = await performFlowGenerate(space, doc, { instruction: "List the shots.", context: SCENE });

    const calls = vi.mocked(runGenerate).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1][2]).toHaveLength(3);
    expect(calls[1][3]).toBeUndefined();
    expect(result.reply).toBe("Shot 1");
    expect(result.context?.messages).toEqual([
      {
        level: "warn",
        text: "Didn't look further: the model can't use tools (registry.ollama.ai/library/gemma3 does not support tools).",
      },
    ]);
  });

  it("still fails a run whose model fails for any other reason", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    const limited = new APICallError({
      message: "Too many requests",
      url: "u",
      requestBodyValues: {},
      statusCode: 429,
    });
    vi.mocked(runGenerate).mockRejectedValueOnce(limited);

    await expect(performFlowGenerate(space, doc, { instruction: "Go.", context: SCENE })).rejects.toBe(limited);
    expect(runGenerate).toHaveBeenCalledTimes(1);
  });

  it("leaves a request without one exactly as before", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    const result = await performFlowGenerate(space, doc, { instruction: "Go." });
    expect(vi.mocked(runGenerate).mock.calls[0][2]).toBeUndefined();
    expect(result).toEqual({ reply: "Shot 1", model: "m" });
  });
});

describe("a generation's context from other scopes", () => {
  const NOTE = "space:projects/story/notes/costume.md";
  const HOME = ["/projects/story/AGENTS.md", "/projects/story/README.md"];

  beforeEach(() => {
    const library = tempDir("pragma-access-library-");
    giveSpaceLibraries(configDir, space, [{ id: "refs", label: "Refs", path: library, access: "read-only" }]);
    writeIn(library, "cast/Mara.md", "# Mara\n\n![Mara](Mara.png)\n");
    writeIn(library, "cast/Mara.png", "picture");
    write("projects/story/notes/costume.md", "[Mara](lib:refs/cast/Mara.md)\n");
  });

  it("sends a library's note, and the picture it shows, only once the Flow may send from the library", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");
    const body = { instruction: "Dress her.", context: NOTE };

    const before = await performFlowGenerate(space, doc, body);
    expect(before.context?.files).toEqual(HOME);
    expect(before.context?.messages).toEqual([
      {
        level: "warn",
        text: "Left out lib:refs/cast/Mara.md: it's in lib:refs/, which this Flow isn't allowed to send from.",
      },
    ]);

    await grantCapability(space, doc.subject, "sendContext:lib:refs");
    const after = await performFlowGenerate(space, doc, body);
    expect(after.context?.files).toEqual([...HOME, "lib:refs/cast/Mara.md"]);
    expect(after.context?.pictures).toEqual(["lib:refs/cast/Mara.png"]);
    expect(after.context?.messages).toEqual([]);
  });

  it("names the scopes it would send from, the path's own first, to a Flow that may generate", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    expect(await statusOf(performFlowContextScopes(space, doc, NOTE))).toBe(403);
    await grantCapability(space, doc.subject, "generateText");
    expect(await performFlowContextScopes(space, doc, NOTE)).toEqual({
      scopes: ["space:projects/story", "lib:refs"],
    });
    expect(runGenerate).not.toHaveBeenCalled();
  });

  it("rechecks privacy, scope boundaries and grants after discovery", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    const home = "sendContext:space:projects/story";
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, home);
    await grantCapability(space, doc.subject, "sendContext:lib:refs");
    expect((await performFlowContextScopes(space, doc, NOTE)).scopes).toContain("lib:refs");

    write("projects/story/notes/costume.md", "---\nvisibility: private\n---\n[Mara](lib:refs/cast/Mara.md)");
    write("projects/story/README.md", "Fresh text");
    const lookup = vi.spyOn(grantStore(), "get");
    onTestFinished(() => lookup.mockRestore());
    const body = { instruction: "Dress her.", context: NOTE };
    const result = await performFlowGenerate(space, doc, body);
    // One check for generation, one snapshot for all Context grants.
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(result.context?.files).toEqual(HOME);
    expect(vi.mocked(runGenerate).mock.calls[0][2]?.[1].content).toBe("Fresh text");

    await revokeCapability(space, doc.subject, home);
    expect(await statusOf(performFlowGenerate(space, doc, body))).toBe(403);
    await grantCapability(space, doc.subject, home);
    write("projects/story/notes/AGENTS.md", "---\npragma: {}\n---\n");
    expect(await statusOf(performFlowGenerate(space, doc, body))).toBe(403);
    expect(runGenerate).toHaveBeenCalledTimes(1);
  });

  it("names none for a Flow that wires no context, a path that names nothing, or a library's", async () => {
    const unwired = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    await grantCapability(space, unwired.subject, "generateText");
    expect(await statusOf(performFlowContextScopes(space, unwired, NOTE))).toBe(400);

    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    expect(await statusOf(performFlowContextScopes(space, doc, "space:projects/story/gone.md"))).toBe(404);
    expect(await statusOf(performFlowContextScopes(space, doc, "lib:refs/cast/Mara.md"))).toBe(400);
    expect(await statusOf(performFlowContextScopes(space, doc, 7))).toBe(400);
  });
});

describe("a generation's line in the generation log", () => {
  const logged = async () => generationStore().read(spaceIdOf(space) as string, 0);

  it("keeps the run and node, the prompt as sent, the files that went, and the reply", async () => {
    const usage = { input: 100, cachedInput: 0, output: 20, reasoning: 4 };
    vi.mocked(runGenerate).mockResolvedValueOnce({ reply: "Shot 1", model: "m", usage });
    const doc = await readFlowDocument(space, "flow", "tools/wired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "sendContext:space:projects/story");

    await performFlowGenerate(space, doc, {
      instruction: "List the shots of {{scene}}.",
      values: { scene: "the chase" },
      context: SCENE,
      run: "r1",
      node: "gen",
    });

    expect(await logged()).toMatchObject([
      {
        kind: "call",
        media: "text",
        flow: "tools/wired.flow.html",
        run: "r1",
        node: "gen",
        prompt: "List the shots of the chase.",
        usage,
        values: { scene: "the chase" },
        settings: { context: SCENE },
        contextPrepMs: expect.any(Number),
        ms: expect.any(Number),
        files: expect.arrayContaining(["/projects/story/world/Lina.md"]),
        reply: "Shot 1",
        outcome: "answered",
      },
    ]);
  });

  it("keeps a failed call with its error", async () => {
    const doc = await readFlowDocument(space, "flow", "tools/unwired.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    const usage = { input: 15, output: 0, partial: true };
    vi.mocked(runGenerate).mockRejectedValueOnce(withUsage(new Error("Too many requests"), usage));

    await expect(performFlowGenerate(space, doc, { instruction: "Go.", run: "r2" })).rejects.toThrow();
    const entries = await logged();
    expect(entries).toMatchObject([{ run: "r2", outcome: "failed", error: "Too many requests", usage }]);
    expect(entries[0]).not.toHaveProperty("contextPrepMs");
  });
});
