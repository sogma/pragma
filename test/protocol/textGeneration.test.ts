import { APICallError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ModelProvider } from "../../src/protocol/modelProvider.ts";
import { setupNeedOf } from "../../src/protocol/setupNeed.ts";
import {
  dispatchGenerate,
  dispatchGenerateObjects,
  dispatchGenerateOptions,
  generationEffort,
} from "../../src/protocol/textGeneration.ts";
import { usageOf, withUsage } from "../../src/protocol/tokenUsage.ts";
import { isolateConfig } from "../support/isolation.ts";

// What a generation sends, read off the provider's one completion call.
const { complete } = vi.hoisted(() => ({
  complete: vi.fn<ModelProvider["complete"]>(async () => ({ text: '["a", "b"]' })),
}));
vi.mock("../../src/protocol/modelProvider.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/protocol/modelProvider.ts")>()),
  resolveModel: () => ({
    provider: { complete },
    providerId: "test",
    wireModel: "wire",
    effortLevels: ["low", "medium", "high"],
  }),
  // Opening reads a key; the stand-in model needs none.
  openModel: async (model: unknown) => model,
}));

const sentPrompt = () => (complete.mock.calls.at(-1) as unknown as [{ content: string }])[0].content;
const context = [
  { path: "/projects/story/README.md", content: "# Story\n" },
  { path: "/projects/story/world/Lina.md", content: "# Lina\n" },
];
const files =
  "Files from the user's space, for reference:\n\n" +
  '<file path="/projects/story/README.md">\n# Story\n\n</file>\n\n' +
  '<file path="/projects/story/world/Lina.md">\n# Lina\n\n</file>\n\n';

beforeEach(() => complete.mockClear());

describe("a generation's effort", () => {
  const sentEffort = () => (complete.mock.calls.at(-1) as unknown as [{ effort?: string }])[0].effort;
  // A call naming no model reads the default and its effort from config.json.
  beforeEach(() => {
    isolateConfig();
  });

  it("runs at the model's own level nearest the one picked, and says which", async () => {
    complete.mockResolvedValueOnce({ text: "Reply." });
    const reply = await dispatchGenerate(
      { instruction: "Go.", values: {}, images: {} },
      "test/model",
      undefined,
      undefined,
      "xhigh",
    );
    expect(sentEffort()).toBe("high");
    expect(reply).toEqual({ reply: "Reply.", model: "test/model", effort: "high" });

    const options = await dispatchGenerateOptions(
      { instruction: "Two.", values: {}, images: {}, numOptions: 2 },
      "test/model",
      undefined,
      undefined,
      "low",
    );
    expect(sentEffort()).toBe("low");
    expect(options.effort).toBe("low");
  });

  it("leaves the model at its own default when none is picked", async () => {
    const options = await dispatchGenerateOptions(
      { instruction: "Two.", values: {}, images: {}, numOptions: 2 },
      "test/model",
    );
    expect(sentEffort()).toBeUndefined();
    expect(options).toEqual({ options: ["a", "b"], model: "test/model" });
  });

  it("names the level a pick runs at, which a look reaches by", () => {
    expect(generationEffort("test/model", "xhigh")).toBe("high");
    expect(generationEffort("test/model", undefined)).toBeUndefined();
    expect(generationEffort(undefined, "low")).toBeUndefined();
  });

  // Settings' default effort is kept as Extra high, which this model runs as High.
  it("runs a call naming no model at the default's effort, unless it picks its own", async () => {
    saveGlobalConfig({
      ...loadGlobalConfig(),
      modelProviders: [{ id: "test", kind: "anthropic", label: "Test", textModels: ["model"] }],
      defaultTextModel: "test/model",
      defaultTextEffort: "xhigh",
    });
    const ask = { instruction: "Two.", values: {}, images: {}, numOptions: 2 };
    expect(await dispatchGenerateOptions(ask, undefined)).toEqual({
      options: ["a", "b"],
      model: "test/model",
      effort: "high",
    });
    expect(sentEffort()).toBe("high");
    expect(generationEffort(undefined, undefined)).toBe("high");

    await dispatchGenerateOptions(ask, undefined, undefined, undefined, "low");
    expect(sentEffort()).toBe("low");
    await dispatchGenerateOptions(ask, "test/model");
    expect(sentEffort()).toBeUndefined();
  });
});

describe("a generation's context in its prompt", () => {
  it("goes first, each file tagged with its path, so the instruction comes last", async () => {
    await dispatchGenerate({ instruction: "List the shots.", values: {}, images: {}, context }, "test/model");
    expect(sentPrompt().startsWith(`${files}List the shots.\n\n`)).toBe(true);
  });

  it("goes first in an options call too", async () => {
    await dispatchGenerateOptions(
      { instruction: "Two titles.", values: {}, images: {}, context, numOptions: 2 },
      "test/model",
    );
    expect(sentPrompt().startsWith(`${files}Two titles.\n\n`)).toBe(true);
  });

  it("tags a section with the heading it was read under", async () => {
    const section = { path: "/look.md", section: 'Camera "Language"', content: "## Camera" };
    await dispatchGenerate({ instruction: "Go.", values: {}, images: {}, context: [section] }, "test/model");
    expect(sentPrompt()).toContain('<file path="/look.md" section="Camera &quot;Language&quot;">\n## Camera\n</file>');
  });

  it("leaves a prompt with none, or with no file in it, as it was", async () => {
    await dispatchGenerate({ instruction: "List the shots.", values: {}, images: {} }, "test/model");
    const without = sentPrompt();
    await dispatchGenerate({ instruction: "List the shots.", values: {}, images: {}, context: [] }, "test/model");
    expect(sentPrompt()).toBe(without);
    expect(without.startsWith("List the shots.\n\n")).toBe(true);
  });
});

describe("a generation that may look further", () => {
  const found = { path: "/projects/story/notes/arc.md", content: "Lina goes home.\n" };
  const look = {
    tools: { set: {}, guidance: "You may look.", mustStop: () => false },
    found: async () => [found],
  };
  type Sent = [{ content: string; tools?: unknown }];
  const sent = (call: number) => (complete.mock.calls[call] as unknown as Sent)[0];

  it("keeps the model's answer when it needed nothing more: one call, the tools offered", async () => {
    complete.mockResolvedValueOnce({ text: "Shot 1", usage: { input: 700, output: 4 } });
    const result = await dispatchGenerate(
      { instruction: "Go.", values: {}, images: {}, context },
      "test/model",
      undefined,
      look,
    );
    expect(result.reply).toBe("Shot 1");
    expect(result.inputEstimate).toBeUndefined();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(sent(0).tools).toBe(look.tools);
  });

  it("once it has looked, asks again without tools, with what it read after the starting files", async () => {
    complete
      .mockResolvedValueOnce({ text: "", looked: true, usage: { input: 30, output: 9, cachedInput: 7, reasoning: 3 } })
      .mockResolvedValueOnce({ text: "Shot 2", usage: { input: 10, output: 4, cachedInput: 2, reasoning: 1 } });
    const result = await dispatchGenerate(
      { instruction: "Go.", values: {}, images: {}, context },
      "test/model",
      undefined,
      look,
    );
    expect(result.reply).toBe("Shot 2");
    expect(result.usage).toEqual({ input: 40, output: 13, cachedInput: 9, reasoning: 4 });
    expect(Object.values(result.inputEstimate ?? {}).reduce((sum, count) => sum + count, 0)).toBe(10);
    expect(result.inputEstimate?.context).toBeGreaterThan(0);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(sent(1).tools).toBeUndefined();
    expect(sent(1).content).toContain(
      '<file path="/projects/story/world/Lina.md">\n# Lina\n\n</file>\n\n<file path="/projects/story/notes/arc.md">\nLina goes home.\n\n</file>',
    );
  });

  it("does the same for an options call, parsing the answer it asks for again", async () => {
    complete
      .mockResolvedValueOnce({ text: "", looked: true })
      .mockResolvedValueOnce({ text: '["x", "y"]', usage: { input: 9, output: 5 } });
    const result = await dispatchGenerateOptions(
      { instruction: "Two.", values: {}, images: {}, context, numOptions: 2 },
      "test/model",
      undefined,
      look,
    );
    expect(result.options).toEqual(["x", "y"]);
    expect(result.usage).toEqual({ input: 9, output: 5, partial: true });
    expect(sent(1).content).toContain('<file path="/projects/story/notes/arc.md">');
  });

  it("counts both calls when the second fails after spending tokens", async () => {
    const failure = withUsage(new Error("Empty reply"), { input: 7, output: 2 });
    complete
      .mockResolvedValueOnce({ text: "", looked: true, usage: { input: 6, output: 1 } })
      .mockRejectedValueOnce(failure);
    await expect(
      dispatchGenerate({ instruction: "Go.", values: {}, images: {}, context }, "test/model", undefined, look),
    ).rejects.toBe(failure);
    expect(usageOf(failure)).toEqual({ input: 13, output: 3 });
  });
});

describe("an objects call", () => {
  const ask = { instruction: "List the shots.", values: {}, images: {} };
  const sentSystem = () => (complete.mock.calls.at(-1) as unknown as [{ system: string }])[0].system;

  it("asks for a JSON array of objects and hands back the records, in order", async () => {
    complete.mockResolvedValueOnce({
      text: 'Here: [{"name": "111A", "duration": 4, "insert": false}, {"name": "111B", "lens": null},]',
    });
    const result = await dispatchGenerateObjects({ ...ask, context }, "test/model");
    expect(result).toEqual({
      objects: [
        { name: "111A", duration: 4, insert: false },
        { name: "111B", lens: null },
      ],
      model: "test/model",
    });
    expect(sentSystem()).toContain("JSON array of objects");
    expect(sentPrompt().startsWith(`${files}List the shots.\n\nReturn the objects as a JSON array`)).toBe(true);
  });

  it("asks for exactly the count it's given, and keeps no more", async () => {
    complete.mockResolvedValueOnce({ text: '[{"a": 1}, {"a": 2}, {"a": 3}]', usage: { input: 7, output: 9 } });
    const result = await dispatchGenerateObjects({ ...ask, numObjects: 2 }, "test/model");
    expect(sentPrompt()).toContain("Return exactly 2 objects as a JSON array");
    expect(result.objects).toEqual([{ a: 1 }, { a: 2 }]);
    expect(result.usage).toEqual({ input: 7, output: 9 });
  });

  it("keeps the model's usage even when parsing fails", async () => {
    complete.mockResolvedValueOnce({ text: "[bad json]", usage: { input: 5, output: 3 } });
    const error = await dispatchGenerateObjects(ask, "test/model").catch((error: unknown) => error);
    expect(error).toBeInstanceOf(SyntaxError);
    expect(usageOf(error)).toEqual({ input: 5, output: 3 });
  });

  it("fails on an item that isn't an object, or a field holding a list or an object", async () => {
    complete.mockResolvedValueOnce({ text: '[{"a": 1}, "b"]' });
    await expect(dispatchGenerateObjects(ask, "test/model")).rejects.toThrow(
      "Model response was not a JSON array of objects",
    );
    complete.mockResolvedValueOnce({ text: '[{"a": 1}, {"lines": ["x", "y"]}]' });
    await expect(dispatchGenerateObjects(ask, "test/model")).rejects.toThrow(
      'Object 2 of the model\'s response holds a list or an object in "lines"',
    );
    complete.mockResolvedValueOnce({ text: "No shots here." });
    await expect(dispatchGenerateObjects(ask, "test/model")).rejects.toThrow(
      "Model response did not contain a JSON array",
    );
  });
});

describe("a refusal a setting fixes", () => {
  const ask = { instruction: "List the shots.", values: {}, images: {} };

  // The no-model refusal's wording depends on the providers config.json
  // lists, so this points PRAGMA_CONFIG_DIR at a throwaway one, with none.
  beforeEach(() => {
    isolateConfig();
  });

  it("needs a default text model when the call names none", async () => {
    const refused = await dispatchGenerate(ask, undefined).catch((error: unknown) => error);
    expect((refused as Error).message).toBe("No models yet. Add a provider in Settings.");
    expect(setupNeedOf(refused)).toEqual({ kind: "defaultModel", output: "text" });
    expect(complete).not.toHaveBeenCalled();
  });

  it("names the provider whose key was rejected", async () => {
    const rejection = new APICallError({
      message: "bad key",
      url: "https://x",
      requestBodyValues: {},
      statusCode: 401,
    });
    complete.mockRejectedValueOnce(rejection);
    const refused = await dispatchGenerate(ask, "test/model").catch((error: unknown) => error);
    expect((refused as Error).message).toBe('The provider rejected the API key configured for model "test/model".');
    expect(setupNeedOf(refused)).toEqual({ kind: "providerKey", provider: "test" });
  });
});

describe("the pictures a context's files show", () => {
  const picture = {
    pin: 2,
    path: "/projects/story/world/Lina.png",
    note: "/projects/story/world/Lina.md",
    mediaType: "image/png" as const,
    data: "AAAA",
  };
  const pictured = [
    { path: "/projects/story/world/Lina.md", content: "# Lina\n\n![Lina](Lina.png)\n", pictures: [picture] },
  ];
  type Block = { type: string; text?: string; data?: string };
  const sentBlocks = () => (complete.mock.calls.at(-1) as unknown as [{ content: Block[] }])[0].content;

  it("go after the node's own images, each after its label and the file showing it", async () => {
    complete.mockResolvedValueOnce({ text: "Done.", usage: { input: 640, output: 10 } });
    const result = await dispatchGenerate(
      {
        instruction: "Write @image_1's shot.",
        values: {},
        images: { image_1: { mediaType: "image/png", data: "BBBB" } },
        context: pictured,
      },
      "test/model",
    );
    expect(result.inputEstimate).toBeUndefined();
    const blocks = sentBlocks();
    expect(blocks.slice(0, 4).map((block) => block.text ?? block.data)).toEqual([
      "@image_1",
      "BBBB",
      "@image_2 (/projects/story/world/Lina.png, shown in /projects/story/world/Lina.md)",
      "AAAA",
    ]);
    expect(blocks.at(-1)?.text).toContain(
      "The pictures these files show are attached, each after its label, such as @image_2: write the label to name one.",
    );
  });

  it("go back with the reply that names them, and stay home when it names none", async () => {
    complete.mockResolvedValueOnce({ text: "@image_2 waits by the lamp." });
    const named = await dispatchGenerate(
      { instruction: "Go.", values: {}, images: {}, context: pictured },
      "test/model",
    );
    expect(named.pictures).toEqual([picture]);
    complete.mockResolvedValueOnce({ text: "She waits by the lamp." });
    const unnamed = await dispatchGenerate(
      { instruction: "Go.", values: {}, images: {}, context: pictured },
      "test/model",
    );
    expect(unnamed.pictures).toBeUndefined();
  });
});
