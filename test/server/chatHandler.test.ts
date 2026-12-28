import { mkdir, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { APICallError, tool } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  findSpaceId,
  loadGlobalConfig,
  type ResolvedMcpServer,
  rememberSpace,
  saveGlobalConfig,
} from "../../src/config/loadConfig.ts";
import type { AssistantAccess, ChatResponse } from "../../src/protocol/api.ts";
import { waitReasons } from "../../src/protocol/assistantRules.ts";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { CHAT_PDF_MAX_BYTES } from "../../src/protocol/chatFiles.ts";
import { parseFlowFile } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { setupNeedOf } from "../../src/protocol/setupNeed.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import type { FlowGraph, MetadataEntry } from "../../src/protocol/types.ts";
import { createContextSources } from "../../src/server/assistantContext.ts";
import { createDiskCanvasPictureStore } from "../../src/server/canvasPictureStore.ts";
import { type EditorContext, runChat, runChatOn, type SelectedFile } from "../../src/server/chatHandler.ts";
import { type ImageProcessor, installImageProcessor } from "../../src/server/imageProcessor.ts";
import type { McpConnector } from "../../src/server/mcpTools.ts";
import { pdfTextReader } from "../../src/server/pdfText.ts";
import { resolveRootedPath } from "../../src/server/rootedFiles.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { ATTACHED_TEXT_CHARS } from "../../src/server/threadLog.ts";
import {
  fileVersion,
  type ThumbnailFacts,
  type ThumbnailKey,
  type ThumbnailStore,
} from "../../src/server/thumbnailStore.ts";
import { installUserFolder } from "../../src/server/userSkills.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { pdfOf } from "../support/pdf.ts";

// The assistant's loop against the AI SDK's mock model — no provider, no
// network. Pins the contract docs/architecture.md's Embedded assistant section
// states: the tool surface keys off the EditorContext, and every edit and
// create is recorded as a proposal rather than written.

// `before` runs as the step is generated: the world changing between the
// model's tool calls. `finish` is why the step's call ended, when a limit cut
// it short; `written` is how many tokens the call says it wrote, and `raw` the
// reason in the vendor's own words.
type Step = {
  text?: string;
  toolCall?: { name: string; input: object };
  finish?: "length";
  written?: number;
  raw?: string;
  before?: () => Promise<void>;
};
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer Part> ? Part : never;

// One streamed call per step, in order; the loop re-prompts after a tool call.
function scripted(steps: Step[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[index++] ?? { text: "" };
      await step.before?.();
      const id = `call_${index}`;
      const parts: StreamPart[] = [{ type: "stream-start", warnings: [] }];
      if (step.toolCall) {
        const { name, input } = step.toolCall;
        parts.push({ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) });
      } else if (step.text) {
        parts.push({ type: "text-start", id }, { type: "text-delta", id, delta: step.text }, { type: "text-end", id });
      }
      parts.push({
        type: "finish",
        finishReason: { unified: step.finish ?? (step.toolCall ? "tool-calls" : "stop"), raw: step.raw },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: step.written ?? 1, text: step.written ?? 1, reasoning: undefined },
        },
      });
      return { stream: convertArrayToReadableStream(parts) };
    },
  });
}

// The text a tool's result handed the model, read from the next call's prompt.
function toolOutput(model: MockLanguageModelV4, call: number): string {
  const message = model.doStreamCalls[call].prompt.at(-1);
  const part = message?.role === "tool" ? message.content[0] : undefined;
  return part?.type === "tool-result" && part.output.type === "text" ? part.output.value : "";
}

function offeredTools(model: MockLanguageModelV4, call = 0): string[] {
  return (model.doStreamCalls[call].tools ?? []).map((tool) => tool.name);
}

function toolDescription(model: MockLanguageModelV4, name: string) {
  const offered = model.doStreamCalls[0].tools?.find((each) => each.name === name);
  return offered && "description" in offered ? offered.description : undefined;
}

// Bytes a store hands back as a WebP thumbnail: its header is all a look reads.
const WEBP = Buffer.from("RIFF\x04\x00\x00\x00WEBPVP8 ", "latin1");

// Thumbnails kept in memory, under the keys the disk store files them by.
function memoryThumbnails(): ThumbnailStore {
  const kept = new Map<string, { facts: ThumbnailFacts; bytes: Uint8Array | null }>();
  const id = ({ root, file, version }: ThumbnailKey) => `${root}\n${file}\n${version}`;
  return {
    facts: async (key) => kept.get(id(key))?.facts,
    read: async (key) => kept.get(id(key))?.bytes ?? undefined,
    write: async (key, bytes, facts) => {
      kept.set(id(key), { facts, bytes });
    },
    usage: async () => ({ bytes: 0, count: kept.size }),
    clear: async () => kept.clear(),
  };
}

// A 1×1 PNG, so a look reads real image bytes.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

// A PNG's signature and header alone, naming a size no model reads whole: as
// much as a header reader looks at.
const largePng = (width: number, height: number) => {
  const header = Buffer.alloc(33);
  PNG.copy(header, 0, 0, 8);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header[24] = 8;
  header[25] = 2;
  return header;
};

describe("runChatOn", () => {
  let spaceRoot: string;
  let notePath: string;
  const trackActivity = () => ({ listed: vi.fn(), read: vi.fn(), staged: vi.fn() });

  beforeEach(async () => {
    spaceRoot = tempDir("pragma-chat-test-");
    notePath = path.join(spaceRoot, "note.md");
    await writeFile(notePath, "# Draft\n", "utf8");
    await writeFile(path.join(spaceRoot, "secret.md"), "---\nvisibility: private\n---\nhidden\n", "utf8");
  });

  it("offers the document-scoped tools only when a document is open", async () => {
    const onDocument = scripted([{ text: "ok" }]);
    await runChatOn(onDocument, spaceRoot, { view: "document", filePath: notePath }, [], "hi");
    expect(offeredTools(onDocument)).toEqual([
      "read_current_document",
      "edit_current_document",
      "list_space_files",
      "search_space_files",
      "search_space_passages",
      "read_space_file",
      "list_space_file_links",
      "read_generations",
      "read_pragma_spec",
      "propose_create_document",
      "propose_edits",
      "propose_edit_file",
      "propose_image",
    ]);

    const onFolder = scripted([{ text: "ok" }]);
    await runChatOn(onFolder, spaceRoot, { view: "folder", dirPath: spaceRoot }, [], "hi");
    expect(offeredTools(onFolder)).not.toContain("read_current_document");
    expect(offeredTools(onFolder)).not.toContain("edit_current_document");
    expect(toolDescription(onFolder, "propose_edits")).not.toContain("read_current_document");
    expect(toolDescription(onFolder, "propose_edit_file")).not.toContain("edit_current_document");
  });

  describe("tools offered for a turn", () => {
    const spec = "read_pragma_spec";
    const runs = "read_generations";
    const image = "propose_image";
    const all = [spec, runs, image];

    it.each([
      { message: "Summarize Notes/Plan.md.", expected: [] },
      { message: "Improve the flow of the second paragraph.", expected: [] },
      { message: "Is there a photo in the project folder?", expected: [] },
      { message: "Find the photo and create a new image like it.", expected: [image] },
      { message: "Read the Pragma Table spec.", expected: [spec] },
      { message: "How many tokens did my last model call use?", expected: [runs] },
      { message: "How much did I spend on model requests for this document?", expected: [runs] },
      { message: "Draw a fox.", expected: [image] },
      { message: "Propose a watercolor cover for my draft.", expected: [image] },
      { message: "Why did this Flow fail?", expected: [spec, runs] },
      { message: "Check the Flow run and draw a picture.", expected: all },
      { message: "What about the other one?", expected: all },
      { message: "続きをお願いします", expected: all },
    ])("selects tools and matching instructions for “$message”", async ({ message, expected }) => {
      const model = scripted([{ text: "ok" }]);
      await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], message);
      const names = offeredTools(model);
      expect(names).toEqual(expect.arrayContaining(["read_current_document", "read_space_file", "propose_edits"]));
      expect(all.filter((name) => names.includes(name))).toEqual(expected);
      expect(names.includes("load_more_tools")).toBe(expected.length < all.length);
      const system = String(model.doStreamCalls[0].prompt[0].content);
      for (const tool of [spec, image]) expect(system.includes(tool)).toBe(names.includes(tool));
    });

    it("follows the last request across continuations and lets a new topic replace it", async () => {
      const history = [
        { role: "user", content: "Explain the last Flow run." },
        { role: "assistant", content: "It succeeded." },
        { role: "user", content: "Review the draft.\n\nThen draw a fox." },
        { role: "assistant", content: "Here are my notes." },
        { role: "user", content: "Go on." },
      ] as const;
      const model = scripted([{ text: "ok" }, { text: "ok" }, { text: "ok" }]);
      for (const message of ["What else?", "Summarize the draft.", "Yes, please."]) {
        await runChatOn(model, spaceRoot, { view: "none" }, [...history], message);
      }
      const offered = (call: number) => all.filter((name) => offeredTools(model, call).includes(name));
      expect(offered(0)).toEqual([image]);
      expect(offered(1)).toEqual([]);
      expect(offered(2)).toEqual(all);
    });

    it("keeps the tools for a selected Flow and an attached picture available during a review", async () => {
      const model = scripted([{ text: "ok" }]);
      const file = "Outline.flow.html";
      await writeFile(path.join(spaceRoot, file), "Draft");
      await writeFile(path.join(spaceRoot, "fox.png"), PNG);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Review the draft.", {
        selected: { filePath: path.join(spaceRoot, file), path: file, previewing: false },
        attached: [{ path: "fox.png" }],
      });
      expect(offeredTools(model)).toEqual(expect.arrayContaining(all));
      expect(offeredTools(model)).not.toContain("load_more_tools");
    });

    it("restores tools and instructions only after a reload and counts the extra call", async () => {
      const model = scripted([
        { toolCall: { name: "read_current_document", input: {} } },
        { toolCall: { name: "load_more_tools", input: {} } },
        { toolCall: { name: spec, input: { section: "flows" } } },
        { text: "Done." },
      ]);
      const response = await runChatOn(
        model,
        spaceRoot,
        { view: "document", filePath: notePath },
        [],
        "Review the note.",
      );
      expect(offeredTools(model, 0)).toContain("load_more_tools");
      expect(offeredTools(model, 1)).toEqual(offeredTools(model, 0));
      expect(offeredTools(model, 2)).toEqual(expect.arrayContaining(all));
      expect(offeredTools(model, 2)).not.toContain("load_more_tools");
      expect(offeredTools(model, 3)).toEqual(offeredTools(model, 2));
      const systems = model.doStreamCalls.map((call) => call.prompt[0]);
      expect(systems[0]).toEqual(systems[1]);
      expect(systems[0].content).not.toContain(spec);
      expect(systems[2].content).toContain(spec);
      expect(systems[2].content).toContain(image);
      expect(systems[2]).toEqual(systems[3]);
      expect(toolOutput(model, 3)).toContain("### Flows");
      expect(response.usage).toEqual({ input: 4, output: 4 });
    });
  });

  it.each(["suggesting", "editing"] as const)(
    "keeps the edit tools' read and review guidance in %s mode",
    async (mode) => {
      const model = scripted([{ text: "ok" }]);
      await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "hi", { mode });
      const description = (name: string) => toolDescription(model, name);
      for (const name of ["propose_edits", "propose_edit_file"]) {
        expect(description(name)).toContain("read_space_file");
        expect(description(name)).toContain("path only");
        expect(description(name)).toMatch(/whole .*this turn/);
      }
      for (const name of ["propose_edits", "propose_edit_file", "propose_create_document"]) {
        expect(description(name)).toContain(mode === "editing" ? "AGENTS.md" : "until the user accepts");
        if (mode === "editing") expect(description(name)).toMatch(/skills.*dependent changes.*approval/);
      }
      expect(description("propose_edits")).toContain("read_current_document");
      expect(description("propose_edits")).toContain("build on prior edits");
      expect(description("propose_edit_file")).toContain("edit_current_document");
      expect(description("propose_edit_file")).toContain("replace prior edits");
      expect(description("edit_current_document")).toContain("propose_edits");
      expect(description("edit_current_document")).toContain("read_current_document without bounds");
      expect(description("search_space_passages")).toContain("cannot prove novelty");
      expect(description("propose_image")).toContain("@image_1");
    },
  );

  it("reads web pages in every mode, and returns what it read and what it asked the user for", async () => {
    const counted = vi.fn();
    const kept = { file: "Plans.md", url: "https://site.example/pricing", title: "Plans", readAt: 1 };
    const model = scripted([
      { toolCall: { name: "read_webpage", input: { urls: [kept.url], query: "price" } } },
      { toolCall: { name: "read_webpage", input: { urls: ["https://other.example/"], query: "price" } } },
      { text: "Pro is $9." },
    ]);
    const response = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "price?", {
      counted,
      mode: "viewing",
      pages: {
        userTexts: [`What does Pro cost? ${kept.url}`],
        read: [kept],
        readFile: async (name) => (name === "Plans.md" ? "Pro is $9 a month." : undefined),
        keepFile: async () => {
          throw new Error("nothing is downloaded");
        },
        distill: async () => {
          throw new Error("a short page isn't distilled");
        },
      },
    });
    expect(offeredTools(model)).toContain("read_webpage");
    expect(model.doStreamCalls[0].prompt[0].content).toContain("read it with read_webpage before answering");
    expect(toolOutput(model, 1)).toContain("as Markdown:\n\nPro is $9 a month.");
    expect(toolOutput(model, 2)).toContain("Pragma didn't read https://other.example/");
    expect(response.readPages).toEqual([kept]);
    expect(response.askedToRead).toEqual(["https://other.example/"]);
    expect(response.usage).toEqual({ input: 3, output: 3 });
    expect(counted).toHaveBeenCalledExactlyOnceWith({ steps: 3, usage: response.usage, finish: "stop" });
  });

  it("shortens unchanged page reads only for the same request and still checks the saved copy", async () => {
    const kept = { file: "Plans.md", url: "https://site.example/plans", title: "Plans", readAt: 1 };
    const original = `## Plans\n${"Details. ".repeat(200)}\n\n---\n\nCouldn't read the fine print.`;
    const changed = original.replace("fine", "tiny");
    const readFile = vi.fn(async () => original);
    const page = (query: string) => ({ toolCall: { name: "read_webpage", input: { urls: [kept.url], query } } });
    const read = page("price");
    const model = scripted([
      read,
      read,
      page("terms"),
      read,
      {
        ...read,
        before: async () => {
          readFile.mockResolvedValue(changed);
        },
      },
      read,
      { text: "Done." },
    ]);
    const never = async () => {
      throw new Error("A short saved page needs no download or summary.");
    };
    const response = await runChatOn(model, spaceRoot, { view: "none" }, [], "Check the plans.", {
      mode: "viewing",
      pages: { userTexts: [kept.url], read: [kept], readFile, keepFile: never, distill: never },
    });
    expect(toolOutput(model, 1)).toContain(original);
    expect(toolOutput(model, 3)).toBe(toolOutput(model, 1));
    expect(toolOutput(model, 5)).toContain(changed);
    for (const step of [2, 4, 6]) expect(toolOutput(model, step)).toMatch(/same text.*read_webpage/i);
    expect(readFile).toHaveBeenCalledTimes(6);
    expect(response.readPages).toEqual([kept]);
  });

  it("counts completed steps even when a later request fails", async () => {
    const counted = vi.fn();
    const model = scripted([
      { toolCall: { name: "read_current_document", input: {} }, written: 6 },
      {
        before: async () => {
          throw new Error("Request failed");
        },
      },
    ]);
    await expect(
      runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Read it", { counted }),
    ).rejects.toThrow("Request failed");
    expect(counted).toHaveBeenCalledExactlyOnceWith({
      steps: 1,
      usage: { input: 1, output: 6, partial: true },
      finish: "tool-calls",
    });
  });

  it("lists a folder's entries in order with their descriptions, keeping private ones from the model", async () => {
    const board = path.join(spaceRoot, "board");
    await mkdir(path.join(board, "act-one"), { recursive: true });
    await mkdir(path.join(board, "act-two"));
    await writeFile(path.join(board, "act-one", "README.md"), "---\ndescription: The first act.\n---\n", "utf8");
    await writeFile(
      path.join(board, "act-two", "README.md"),
      "---\nvisibility: private\ndescription: A secret act.\n---\n",
      "utf8",
    );
    await writeFile(path.join(board, "scene.fountain"), "= A door opens.\n\nINT. ROOM - DAY\n", "utf8");
    await writeFile(
      path.join(board, "hidden.md"),
      "---\nvisibility: private\ndescription: Not for the model.\n---\n",
      "utf8",
    );
    const order = ["scene.fountain", "hidden.md", "act-two", "act-one"].map((name) => ({ name }));
    await writeFile(path.join(board, "_structure.json"), JSON.stringify({ order }), "utf8");
    const model = scripted([{ text: "ok" }]);

    await runChatOn(model, spaceRoot, { view: "folder", dirPath: board }, [], "hi");

    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain(
      "its entries, in order, are:\n1. `scene.fountain`: A door opens.\n2. `act-two`\n3. `act-one`: The first act.",
    );
    expect(system).not.toContain("hidden.md");
    expect(system).not.toContain("Not for the model");
    expect(system).not.toContain("A secret act");
    expect(offeredTools(model)).not.toContain("list_open_folder");
  });

  it("pages both visible folders independently and refuses a library closed during the turn", async () => {
    const config = isolateConfig();
    const library = tempDir("pragma-folder-library-");
    const access = (assistant: AssistantAccess) =>
      giveSpaceLibraries(config, spaceRoot, [
        { id: "cast", label: "Cast", path: library, access: "read-only", assistant },
      ]);
    access("read-only");
    const name = (kind: string, index: number) => `${kind}-${index}-${"x".repeat(110)}.md`;
    for (const index of Array.from({ length: 40 }, (_, i) => i + 10)) {
      await writeFile(path.join(spaceRoot, name("chapter", index)), "Text.");
      await writeFile(path.join(library, name("actor", index)), "Text.");
    }
    const page = (pane: string) => ({ name: "list_open_folder", input: { pane, from: 40 } });
    const model = scripted([
      { toolCall: page("beside") },
      { toolCall: page("focused") },
      { toolCall: page("beside"), before: async () => access("none") },
      { text: "Done." },
    ]);
    const activity = trackActivity();
    await runChatOn(model, spaceRoot, { view: "folder", dirPath: spaceRoot }, [], "What else?", {
      beside: { view: "folder", path: "lib:cast/", dirPath: library },
      mode: "viewing",
      activity,
    });
    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain('pane "focused"');
    expect(system).toContain('pane "beside"');
    expect(system).not.toMatch(/chapter-49|actor-49|secret\.md/);
    expect(toolOutput(model, 1)).toContain(`40. \`${name("actor", 49)}\``);
    expect(toolOutput(model, 1)).toContain("lib:cast/actor-49-");
    expect(toolOutput(model, 2)).toContain(`40. \`${name("chapter", 49)}\``);
    expect(model.doStreamCalls[3].prompt.at(-1)).toMatchObject({
      content: [
        { output: { type: "error-text", value: expect.stringContaining("The open folder is no longer available.") } },
      ],
    });
    expect(activity.listed).toHaveBeenCalledTimes(2);
  });

  it("follows the preview and page continuations without skipping or repeating entries", async () => {
    const folder = path.join(spaceRoot, "Drafts");
    await mkdir(folder);
    const names = Array.from({ length: 36 }, (_, i) => `Scene-${i + 10}-${"x".repeat(110)}.md`);
    await Promise.all(names.map((name) => writeFile(path.join(folder, name), "Draft.")));
    const next = { pane: "focused", from: 1 };
    const toolCall = { name: "list_open_folder", input: next };
    const preview = (): string => String(model.doStreamCalls[0].prompt[0].content);
    const continueFrom = (text: string) => {
      next.from = Number(/pane "focused", from (\d+)/.exec(text)?.[1]);
    };
    const model = scripted([
      { toolCall, before: async () => continueFrom(preview()) },
      { toolCall, before: async () => continueFrom(toolOutput(model, 1)) },
      { text: "Done." },
    ]);
    await runChatOn(model, spaceRoot, { view: "folder", dirPath: folder }, [], "List everything.");
    const pages = [preview(), toolOutput(model, 1), toolOutput(model, 2)];
    const listed = pages.flatMap((text) =>
      [...text.matchAll(/^(\d+)\. `([^`]+)`/gm)].map(([, i, name]) => [Number(i), name]),
    );
    expect(listed).toEqual(names.map((name, i) => [i + 1, name]));
    expect(pages[2]).not.toContain("Continue with");
  });

  // Written by the protocol's own rule and handed over to copy, so a change
  // to the rule reaches the links the model writes.
  it("hands the model each entry's link to copy, as a document at the space root writes it", async () => {
    await mkdir(path.join(spaceRoot, "story"));
    await writeFile(path.join(spaceRoot, "story", "AGENTS.md"), "---\npragma: {}\n---\n", "utf8");
    await writeFile(path.join(spaceRoot, "story", "act.fountain"), "INT. CELLAR - NIGHT\n", "utf8");
    await mkdir(path.join(spaceRoot, "drafts"));
    await writeFile(path.join(spaceRoot, "drafts", "cellar.md"), "The cellar.\n\nA locked cellar door.\n", "utf8");
    const model = scripted([
      { toolCall: { name: "list_space_files", input: {} } },
      { toolCall: { name: "search_space_files", input: { query: "cellar" } } },
      { text: "Found it." },
    ]);
    const beside: EditorContext = { view: "document", filePath: path.join(spaceRoot, "story", "act.fountain") };
    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "where?", { beside });

    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain("The currently open document is `note.md`. Its link is [[note]].");
    expect(system).toContain("shows the document `story/act.fountain`. Its link is [[/story/act.fountain|act]].");
    expect(system).toContain("copy it exactly as a tool result gives it after `link`");

    const listed = toolOutput(model, 1).split("\n");
    expect(listed).toEqual(
      expect.arrayContaining(["drafts/ (link [[drafts/]])", "drafts/cellar.md (link [[drafts/cellar]])"]),
    );
    expect(listed.indexOf("drafts/ (link [[drafts/]])")).toBeLessThan(
      listed.indexOf("drafts/cellar.md (link [[drafts/cellar]])"),
    );
    expect(toolOutput(model, 2).split("\n")).toEqual([
      "drafts/cellar.md:1 (link [[drafts/cellar]]): The cellar.",
      "  3: A locked cellar door.",
      "story/act.fountain:1 (link [[/story/act.fountain|act]]): INT. CELLAR - NIGHT",
    ]);
  });

  it("refers back to identical grouped searches and shows changed hits in full", async () => {
    const file = path.join(spaceRoot, "lighthouse-location-report.md");
    const line = `Beacon: ${"visible from the shore. ".repeat(6).trim()}\n`;
    await writeFile(file, line.repeat(5));
    const search = { toolCall: { name: "search_space_files", input: { query: "Beacon" } } };
    const model = scripted([
      search,
      search,
      { ...search, before: () => writeFile(file, line.repeat(4) + line.replace("shore", "beach")) },
      { text: "Found it." },
    ]);
    await runChatOn(model, spaceRoot, { view: "none" }, [], "Where is the beacon?");

    const first = toolOutput(model, 1);
    expect(first.length).toBeLessThan(1_024);
    expect(first).toContain(`\n  5: ${line.trim()}`);
    expect(toolOutput(model, 2)).toMatch(/same text/i);
    expect(toolOutput(model, 3)).toBe(
      first.replace("  5: Beacon: visible from the shore", "  5: Beacon: visible from the beach"),
    );
  });

  it("refers back to repeated passage results after shortening their section labels", async () => {
    const notes = path.join(spaceRoot, "Notes");
    await mkdir(notes);
    for (let i = 1; i <= 7; i++) {
      await writeFile(
        path.join(notes, `Plan ${i}.md`),
        "# Plan\n\n## Work schedule\nBridge repairs start Monday. Bring the new permits and safety gear.\n",
      );
    }
    const search = { toolCall: { name: "search_space_passages", input: { query: "bridge" } } };
    const model = scripted([search, search, { text: "Monday." }]);
    await runChatOn(model, spaceRoot, { view: "none" }, [], "When are the repairs?");

    const first = toolOutput(model, 1);
    expect(first).toContain(" › Work schedule: Bridge repairs start Monday.");
    expect(first.length).toBeLessThan(1_024);
    expect(toolOutput(model, 2)).toMatch(/same text/i);
  });

  it("finds a related passage in one folder without treating the excerpt as a whole file read", async () => {
    await mkdir(path.join(spaceRoot, "story"));
    await writeFile(path.join(spaceRoot, "story", "notes.md"), "# Notes\n\n## Ending\nLina goes home.\n");
    await writeFile(path.join(spaceRoot, "other.md"), "Lina stays home.\n");
    const model = scripted([
      { toolCall: { name: "search_space_passages", input: { query: "home for Lina", folder: "story" } } },
      { toolCall: { name: "propose_edit_file", input: { path: "story/notes.md", newContent: "New ending.\n" } } },
      { text: "Found the ending." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "Find Lina's ending.");

    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("search_space_passages");
    const passage = toolOutput(model, 1);
    expect(passage).toContain("story/notes.md:3");
    expect(passage).toContain("(link [[story/notes]])");
    expect(passage).toContain("Ending");
    expect(passage).toContain("Lina goes home.");
    expect(passage).not.toContain("other.md");
    expect(toolOutput(model, 2)).toContain("read `story/notes.md` whole first");
    expect(result.changes).toBeUndefined();
  });

  it("shows chat the end of a long matching line without reading the document", async () => {
    const detail = "The beacon flashes twice.";
    const padding = "On the quay. ".repeat(40);
    await writeFile(path.join(spaceRoot, "scene.md"), `Beacon at dawn. ${padding}\n\n${padding}${detail}\n`);
    const model = scripted([
      { toolCall: { name: "search_space_files", input: { query: "beacon" } } },
      { text: "Twice." },
    ]);
    const activity = trackActivity();
    await runChatOn(model, spaceRoot, { view: "none" }, [], "How many flashes?", { mode: "viewing", activity });

    const [first, last] = toolOutput(model, 1).split("\n");
    expect(first).toMatch(/^scene\.md:1 \(link \[\[scene\]\]\): Beacon at dawn\. .*…$/);
    expect(last.startsWith("  3: …")).toBe(true);
    expect(last.endsWith(detail)).toBe(true);
    expect(last.slice("  3: ".length).length).toBeLessThanOrEqual(200);
    expect(activity.read).not.toHaveBeenCalled();
  });

  it("reads only the lines around a search match in another file, including after a CRLF", async () => {
    const file = "report.md";
    const padding = "Other material.\r\n".repeat(500);
    await writeFile(path.join(spaceRoot, file), `${padding}June\r\nLighthouse\r\nJuly\r\n${padding}`);
    const model = scripted([
      { toolCall: { name: "search_space_files", input: { query: "Lighthouse" } } },
      { toolCall: { name: "read_space_file", input: { path: file, startLine: 501, endLine: 503 } } },
      { text: "June and July." },
    ]);
    const activity = trackActivity();
    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "When is Lighthouse?", {
      mode: "viewing",
      activity,
    });
    expect(model.doStreamCalls[0].prompt[0].content).toContain("sections or lines around matches");
    expect(toolOutput(model, 1)).toContain("report.md:502");
    expect(toolOutput(model, 2)).toBe("June\nLighthouse\nJuly");
    expect(JSON.stringify(model.doStreamCalls[2].prompt)).not.toContain("Other material.");
    expect(activity.read).toHaveBeenCalledTimes(1);
  });

  it("rejects conflicting or missing lines and keeps private text out of range reads", async () => {
    const read = (input: object) => ({ toolCall: { name: "read_space_file", input: { path: "note.md", ...input } } });
    const activity = trackActivity();
    const model = scripted([
      read({ section: "Draft", endLine: 1 }),
      read({ startLine: 4, endLine: 2 }),
      read({ startLine: 20 }),
      read({ path: "secret.md", startLine: 4 }),
      read({ path: "missing.md", startLine: 4 }),
      { text: "Done." },
    ]);
    await runChatOn(model, spaceRoot, { view: "none" }, [], "Find the lines.", { activity });
    expect(toolOutput(model, 1)).toContain("section or a line range");
    expect(toolOutput(model, 2)).toContain("endLine");
    expect(toolOutput(model, 3)).toContain("past the end");
    expect(toolOutput(model, 4)).toBe(toolOutput(model, 5).replace("missing.md", "secret.md"));
    expect(JSON.stringify(model.doStreamCalls.at(-1)?.prompt)).not.toContain("hidden");
    expect(activity.read).not.toHaveBeenCalled();
  });

  it("adds each module's context section after the project README", async () => {
    const project = path.join(spaceRoot, "project");
    await mkdir(project);
    await writeFile(path.join(project, "README.md"), "The project.", "utf8");
    await writeFile(path.join(project, "scene.md"), "# Scene\n", "utf8");
    const contextSources = createContextSources();
    contextSources.register("probe", {
      section: async (request) => ({ title: "Probe (project)", body: `Started in ${request.folder}.` }),
    });
    const model = scripted([{ text: "ok" }]);

    await runChatOn(model, spaceRoot, { view: "document", filePath: path.join(project, "scene.md") }, [], "hi", {
      contextSources,
    });

    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
      "## Project context (project/README.md)\n\nThe project.\n\n## Probe (project)\n\nStarted in project.",
    );
  });

  it("keeps long rules intact and offers a section read for the middle of a long project README", async () => {
    const project = path.join(spaceRoot, "project");
    await mkdir(project);
    const name = "project/README.md";
    const rules = `# Rules\n${"Always keep the original names.\n".repeat(300)}Last instruction.`;
    const middle = "## Earlier decisions\nDo not move the orchard.";
    const text = [
      `${"Project start".padEnd(1_999, "a")}🌐`,
      "## Overview",
      "a".repeat(4_000),
      middle,
      "## Log",
      "b".repeat(4_000),
      `🌐${"Latest entry".padStart(999, "c")}`,
    ].join("\n\n");
    await writeFile(path.join(spaceRoot, name), text);
    await writeFile(path.join(spaceRoot, "AGENTS.md"), rules);
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: name, section: "earlier-decisions" } } },
      { toolCall: { name: "propose_edit_file", input: { path: name, newContent: "Replaced." } } },
      { toolCall: { name: "read_space_file", input: { path: name } } },
      { text: "Done." },
    ]);
    const reply = await runChatOn(model, spaceRoot, { view: "folder", dirPath: project }, [], "Review the notes.");
    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain(rules);
    expect(system).toContain(`Preview of \`${name}\`. Its link is [[`);
    expect(system).toContain("Project start");
    expect(system).toContain("Latest entry");
    expect(system).toContain("earlier-decisions");
    expect(system).toContain("[Middle omitted]");
    expect(system).not.toContain("Do not move the orchard.");
    expect(system.isWellFormed()).toBe(true);
    expect(toolOutput(model, 1)).toBe(middle);
    expect(toolOutput(model, 2)).toContain("read `project/README.md` whole first");
    expect(reply.changes).toBeUndefined();
    expect(toolOutput(model, 3)).toBe(text);
  });

  it("keeps a private project README and its parent's context out of the prompt", async () => {
    const outer = path.join(spaceRoot, "parent");
    const inner = path.join(outer, "private");
    await mkdir(inner, { recursive: true });
    await writeFile(path.join(outer, "README.md"), "Outside project.");
    await writeFile(
      path.join(inner, "README.md"),
      `---\nvisibility: private\n---\n## Secret heading\n${"x".repeat(9_000)}`,
    );
    const filePath = path.join(inner, "note.md");
    await writeFile(filePath, "A public note.");
    const model = scripted([{ text: "ok" }]);
    await runChatOn(model, spaceRoot, { view: "document", filePath }, [], "Review the note.");
    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).not.toMatch(/Project context|Outside project|Secret heading|secret-heading|Middle omitted/);
  });

  it("tells the model the types the open note's contexts give its keys, and nothing where none are", async () => {
    const films = path.join(spaceRoot, "films");
    await mkdir(films);
    await writeFile(path.join(films, "AGENTS.md"), "---\npragma:\n---\n", "utf8");
    await writeFile(path.join(spaceRoot, "_properties.json"), JSON.stringify({ types: { due: { type: "date" } } }));
    await writeFile(
      path.join(films, "_properties.json"),
      JSON.stringify({ types: { status: { type: "select", options: ["Cut", "Final"] } } }),
    );
    await writeFile(path.join(films, "cut.md"), "# Cut\n", "utf8");
    const typed = scripted([{ text: "ok" }]);
    await runChatOn(typed, spaceRoot, { view: "document", filePath: path.join(films, "cut.md") }, [], "hi");
    expect(String(typed.doStreamCalls[0].prompt[0].content)).toContain(
      "## Property types\n\nThe contexts around `films/cut.md` type these frontmatter keys. When you set one in a " +
        "note here, write its value in that format:\n\n- `due`: Date (YYYY-MM-DD)\n" +
        "- `status`: Select (one of: Cut, Final), from `films`",
    );

    await rm(path.join(spaceRoot, "_properties.json"));
    const plain = scripted([{ text: "ok" }]);
    await runChatOn(plain, spaceRoot, { view: "document", filePath: notePath }, [], "hi");
    expect(String(plain.doStreamCalls[0].prompt[0].content)).not.toContain("## Property types");
  });

  it("asks for the turn's effort level, with room for its thinking, and for none without one", async () => {
    const reasoned = scripted([{ text: "ok" }]);
    await runChatOn(reasoned, spaceRoot, { view: "none" }, [], "hi", { effort: "high", reasons: true });
    expect(reasoned.doStreamCalls[0]).toMatchObject({ reasoning: "high", maxOutputTokens: 64000 });

    const plain = scripted([{ text: "ok" }]);
    await runChatOn(plain, spaceRoot, { view: "none" }, [], "hi");
    expect(plain.doStreamCalls[0].reasoning).toBeUndefined();
    expect(plain.doStreamCalls[0].maxOutputTokens).toBe(16384);
  });

  it("raises a call's cap to the provider's own floor, never lowers it", async () => {
    const raised = scripted([{ text: "ok" }]);
    await runChatOn(raised, spaceRoot, { view: "none" }, [], "hi", { maxTokensFloor: 40000 });
    expect(raised.doStreamCalls[0].maxOutputTokens).toBe(40000);

    const kept = scripted([{ text: "ok" }]);
    await runChatOn(kept, spaceRoot, { view: "none" }, [], "hi", { reasons: true, maxTokensFloor: 40000 });
    expect(kept.doStreamCalls[0].maxOutputTokens).toBe(64000);
  });

  describe("a turn that ends without a reply", () => {
    // Nineteen steps that each call a tool, leaving the turn one last step.
    const looping = (): Step[] =>
      Array.from({ length: 24 }, () => ({ toolCall: { name: "list_space_files", input: {} } }));

    it("says a call spent its whole output limit, and how large it was", async () => {
      const reasoned = await runChatOn(
        scripted([{ finish: "length", written: 64000 }]),
        spaceRoot,
        { view: "none" },
        [],
        "hi",
        { reasons: true },
      );
      expect(reasoned.reply).toBe("");
      expect(reasoned.unanswered).toEqual({ reason: "outputLimit", outputTokens: 64000, thinking: true });

      const plain = await runChatOn(
        scripted([{ finish: "length", written: 16384 }]),
        spaceRoot,
        { view: "none" },
        [],
        "hi",
      );
      expect(plain.unanswered).toEqual({ reason: "outputLimit", outputTokens: 16384, thinking: false });
    });

    it("says the context window filled when a call stopped short of its cap", async () => {
      const result = await runChatOn(
        scripted([{ finish: "length", written: 125, raw: "length" }]),
        spaceRoot,
        { view: "none" },
        [],
        "hi",
      );
      expect(result.unanswered).toEqual({ reason: "contextLimit" });
    });

    // An SDK may hold the cap to its model's own, below the one asked for.
    it("takes a vendor's own word that its output cap ended the call", async () => {
      const result = await runChatOn(
        scripted([{ finish: "length", written: 8192, raw: "max_tokens" }]),
        spaceRoot,
        { view: "none" },
        [],
        "hi",
      );
      expect(result.unanswered).toEqual({ reason: "outputLimit", outputTokens: 16384, thinking: false });
    });

    it("still hands back what the turn changed before the limit cut it short", async () => {
      const model = scripted([
        {
          toolCall: {
            name: "propose_create_document",
            input: { parentPath: "", name: "card.md", type: "file", content: "# Card\n" },
          },
        },
        { finish: "length", written: 16384 },
      ]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make a card", { mode: "editing" });
      expect(result.changes).toMatchObject([{ kind: "create", name: "card.md", content: "# Card\n" }]);
      expect(result.unanswered?.reason).toBe("outputLimit");
    });

    it("turns the tools off for the last step, so the turn ends in an answer", async () => {
      const model = scripted([...looping(), { text: "Listed the folder; the cards are still to make." }]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make cards");

      expect(model.doStreamCalls).toHaveLength(25);
      expect(model.doStreamCalls[23].toolChoice).not.toEqual({ type: "none" });
      expect(JSON.stringify(model.doStreamCalls[23].prompt)).not.toContain("last step");
      expect(model.doStreamCalls[24].toolChoice).toEqual({ type: "none" });
      expect(model.doStreamCalls[24].prompt.at(-1)).toMatchObject({
        role: "user",
        content: [{ type: "text", text: expect.stringContaining("this is the turn's last step") }],
      });
      expect(result.reply).toBe("Listed the folder; the cards are still to make.");
      expect(result.unanswered).toBeUndefined();
      expect(result.stepLimit).toBe(25);
    });

    it("says the turn stopped at its step limit when even the last step wrote nothing", async () => {
      const result = await runChatOn(scripted(looping()), spaceRoot, { view: "none" }, [], "make cards");
      expect(result.unanswered).toEqual({ reason: "stepLimit", steps: 25 });
      expect(result.stepLimit).toBe(25);
    });

    it("leaves the limit out of a turn that ended by itself one step short of it", async () => {
      const model = scripted([...looping().slice(1), { text: "All made." }]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make cards");
      expect(model.doStreamCalls).toHaveLength(24);
      expect(result.reply).toBe("All made.");
      expect(result).not.toHaveProperty("stepLimit");
    });

    it("says the model wrote nothing, counting blank text as nothing", async () => {
      const result = await runChatOn(scripted([{ text: " \n" }]), spaceRoot, { view: "none" }, [], "hi");
      expect(result.reply).toBe("");
      expect(result.unanswered).toEqual({ reason: "empty" });
    });
  });

  describe("what a provider can reuse between requests", () => {
    const CACHED = { anthropic: { cacheControl: { type: "ephemeral" } } };
    const marked = ({ prompt }: MockLanguageModelV4["doStreamCalls"][number]) =>
      prompt.flatMap((message, at) => (message.providerOptions?.anthropic ? [at] : []));
    const bare = (prompt: MockLanguageModelV4["doStreamCalls"][number]["prompt"]) =>
      prompt.map(({ providerOptions: _, ...message }) => message);

    it("reuses project instructions across tabs and refreshes them when the space changes", async () => {
      const project = path.join(spaceRoot, "project");
      await mkdir(project);
      const readme = path.join(project, "README.md");
      const rules = path.join(spaceRoot, "AGENTS.md");
      const draft = path.join(project, "draft.md");
      const other = path.join(project, "other.md");
      await writeFile(draft, "First draft.");
      await writeFile(other, "Another note.");
      await writeFile(readme, "Our campaign.");
      await writeFile(rules, "Prefer short drafts.");
      await writeFile(path.join(spaceRoot, "_properties.json"), JSON.stringify({ types: { due: { type: "date" } } }));
      const model = new MockLanguageModelV4({ provider: "anthropic.messages", doStream: scripted([]).doStream });
      const ask = (filePath: string) => runChatOn(model, spaceRoot, { view: "document", filePath }, [], "Review this.");
      await ask(draft);
      await ask(other);
      await writeFile(readme, "---\nvisibility: private\n---\nNew campaign.");
      await writeFile(rules, "Keep every detail.");
      await ask(other);

      const [first, switched, updated] = model.doStreamCalls;
      expect(first.prompt[0].content).toContain("Our campaign.");
      expect(first.prompt[0].content).toContain("Prefer short drafts.");
      expect(switched.prompt[0]).toEqual(first.prompt[0]);
      expect(first.prompt[1].content).toContain("The contexts around `project/draft.md`");
      expect(switched.prompt[1].content).toContain("The contexts around `project/other.md`");
      expect(updated.prompt[0].content).toContain("Keep every detail.");
      expect(JSON.stringify(updated.prompt)).not.toMatch(/campaign|Prefer short drafts/);
    });

    it("marks only the latest completed preview batch and moves the last mark through tool calls", async () => {
      const history = Array.from({ length: 8 }, (_, i) => [
        { role: "user" as const, content: `Draft ${i + 1}.` },
        { role: "assistant" as const, content: "x".repeat(1_500) },
      ]).flat();
      const steps = scripted([
        { text: "OK" },
        { text: "OK" },
        { toolCall: { name: "load_more_tools", input: {} } },
        { toolCall: { name: "list_space_files", input: {} } },
        { text: "OK" },
      ]);
      const model = new MockLanguageModelV4({
        provider: "gateway",
        modelId: "anthropic/claude-sonnet-4-5",
        doStream: steps.doStream,
      });
      for (const count of [6, 7, 8]) {
        await runChatOn(model, spaceRoot, { view: "none" }, history.slice(0, count * 2), "Review the documents.");
      }
      expect(model.doStreamCalls).toHaveLength(5);
      for (const [index, call] of model.doStreamCalls.entries()) {
        const preview = index < 2 ? 5 : 9;
        expect(marked(call)).toEqual([0, 1, preview, call.prompt.length - 1]);
        expect(JSON.stringify(call.prompt[preview])).toContain(index < 2 ? "read_chat_reply 2" : "read_chat_reply 4");
      }
      const [first, , next] = model.doStreamCalls;
      expect(bare(next.prompt).slice(0, 6)).toEqual(bare(first.prompt).slice(0, 6));
      expect(offeredTools(model, 2)).toContain("load_more_tools");
      expect(offeredTools(model, 3)).not.toContain("load_more_tools");
    });

    it.each([
      ["gateway", "openai/gpt-4o"],
      ["anthropic.chat", "custom"],
    ])("keeps a single system message for %s with %s", async (provider, modelId) => {
      const model = new MockLanguageModelV4({ provider, modelId, doStream: scripted([]).doStream });
      await writeFile(path.join(spaceRoot, "AGENTS.md"), "Prefer short drafts.");
      await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Review this.");
      const [call] = model.doStreamCalls;
      expect(call.prompt.map((part) => part.role)).toEqual(["system", "user"]);
      expect(call.prompt[0].content).toMatch(/Prefer short drafts\.[\s\S]*The currently open document is `note.md`/);
    });

    it("marks the instructions and the newest message, and repeats the rest unchanged", async () => {
      const list = { toolCall: { name: "list_space_files", input: {} } };
      const model = scripted([...Array.from({ length: 6 }, () => list), { text: "Done." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "look around");

      expect(model.doStreamCalls).toHaveLength(7);
      for (const [step, call] of model.doStreamCalls.entries()) {
        expect(marked(call)).toEqual([0, call.prompt.length - 1]);
        expect(call.prompt[0].providerOptions).toEqual(CACHED);
        expect(call.prompt.at(-1)?.providerOptions).toEqual(CACHED);
        if (step === 0) continue;
        const before = model.doStreamCalls[step - 1];
        expect(call.tools).toEqual(before.tools);
        expect(bare(call.prompt).slice(0, before.prompt.length)).toEqual(bare(before.prompt));
      }
    });

    it("keeps the instructions and tools the same for the last step, and marks no message", async () => {
      const text = "A line of the report.\n".repeat(100);
      await writeFile(notePath, text);
      const read = { toolCall: { name: "read_space_file", input: { path: "note.md" } } };
      const looping = Array.from({ length: 21 }, () => ({ toolCall: { name: "list_space_files", input: {} } }));
      const model = scripted([read, read, ...looping, read, { text: "Done." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "look around");

      const [before, last] = model.doStreamCalls.slice(23);
      expect(toolOutput(model, 1)).toBe(text);
      expect(toolOutput(model, 2)).toMatch(/same text/i);
      expect(last.prompt.at(-2)).toMatchObject({ content: [{ output: { value: toolOutput(model, 2) } }] });
      expect(last.prompt[0]).toEqual(before.prompt[0]);
      expect(last.tools).toEqual(before.tools);
      expect(bare(last.prompt).slice(0, before.prompt.length)).toEqual(bare(before.prompt));
      expect(marked(last)).toEqual([0]);
    });

    it("skips a reload that would take effect only on the final answer", async () => {
      const reads = Array.from({ length: 23 }, () => ({ toolCall: { name: "list_space_files", input: {} } }));
      const model = scripted([...reads, { toolCall: { name: "load_more_tools", input: {} } }, { text: "Done." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Review the documents.");
      const [before, last] = model.doStreamCalls.slice(23);
      expect(offeredTools(model, 23)).toContain("load_more_tools");
      expect(last.toolChoice).toEqual({ type: "none" });
      expect(last.prompt[0]).toEqual(before.prompt[0]);
      expect(last.tools).toEqual(before.tools);
    });
  });

  it("runs a call that fails partway again, and fails the turn once the retries fail too", async () => {
    // A retry waits for the provider's retry-after, else 2 s and then 4 s,
    // past the test's timeout: a zero retry-after runs it at once.
    const failing = (): { stream: ReadableStream<StreamPart>; response: { headers: Record<string, string> } } => ({
      stream: convertArrayToReadableStream<StreamPart>([
        { type: "stream-start", warnings: [] },
        { type: "error", error: new Error("overloaded") },
      ]),
      response: { headers: { "retry-after-ms": "0" } },
    });
    const answered = scripted([{ text: "ok" }]);
    let calls = 0;
    const recovering = new MockLanguageModelV4({
      doStream: async (options) => (calls++ === 0 ? failing() : answered.doStream(options)),
    });
    const result = await runChatOn(recovering, spaceRoot, { view: "none" }, [], "hi");
    expect(result.reply).toBe("ok");
    expect(calls).toBe(2);

    const down = new MockLanguageModelV4({ doStream: async () => failing() });
    await expect(runChatOn(down, spaceRoot, { view: "none" }, [], "hi")).rejects.toThrow("overloaded");
    expect(down.doStreamCalls).toHaveLength(3);
  });

  it("names an open Flow without offering it as the current document", async () => {
    const flowPath = path.join(spaceRoot, "pipeline.flow.html");
    await writeFile(flowPath, "<html></html>\n", "utf8");
    const model = scripted([{ text: "ok" }]);

    await runChatOn(model, spaceRoot, { view: "flow", filePath: flowPath }, [], "what does this do?");

    expect(offeredTools(model)).not.toContain("read_current_document");
    expect(offeredTools(model)).not.toContain("edit_current_document");
    expect(offeredTools(model)).toContain("read_space_file");
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("the Flow `pipeline.flow.html`");
  });

  it("tells the model an open Table marked private is not for it, and its read refuses it", async () => {
    const tablePath = path.join(spaceRoot, "cast.table.html");
    await writeFile(
      tablePath,
      '<html data-format="table"><body><dl data-role="metadata"><dt>visibility</dt><dd>private</dd></dl>' +
        "<p>the private word is quince</p></body></html>\n",
      "utf8",
    );
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: "cast.table.html" } } },
      { text: "I can't read it." },
    ]);

    await runChatOn(model, spaceRoot, { view: "table", filePath: tablePath }, [], "what's in this?");

    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("marked `visibility: private`");
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).not.toContain("quince");
  });

  // The change reaches the Table's pane, merged with the user's edits. The
  // pane saves the name and metadata from its own copy, and changes a
  // column's id only with the Flows that name it, so a change to those is
  // refused.
  it("takes an edit to an open Table for its pane in either mode, and refuses one to a column's id", async () => {
    const tablePath = path.join(spaceRoot, "shots.table.html");
    const table = (rows: [string, string][], lens = { id: "lens", label: "Lens" }, name = "Shots") =>
      serializeTableFile({
        version: "1.0",
        name,
        columns: [
          { id: "shot", type: "text", label: "Shot" },
          { ...lens, type: "text" },
        ],
        rows: rows.map(([shot, value], index) => ({ id: `r_${index}`, values: { shot, [lens.id]: value } })),
      });
    const read = table([["1A", "35mm"]]);
    await writeFile(tablePath, read, "utf8");
    const editTo = (newContent: string) =>
      scripted([
        { toolCall: { name: "read_space_file", input: { path: "shots.table.html" } } },
        { toolCall: { name: "propose_edit_file", input: { path: "shots.table.html", newContent } } },
        { text: "Done." },
      ]);
    const focused: EditorContext = { view: "table", filePath: tablePath };
    const note: EditorContext = { view: "document", filePath: notePath };
    const system = (model: MockLanguageModelV4) => String(model.doStreamCalls[0].prompt[0].content);
    const reply = (model: MockLanguageModelV4) => JSON.stringify(model.doStreamCalls[2].prompt);

    const editing = editTo(table([["1A", "50mm"]]));
    const landed = await runChatOn(editing, spaceRoot, focused, [], "change it", { mode: "editing" });
    expect(landed.changes).toMatchObject([
      { kind: "edit", path: "shots.table.html", before: read, newContent: table([["1A", "50mm"]]) },
    ]);
    expect(system(editing)).toContain("the change lands on the user's Table, and they can undo it");
    expect(system(editing)).toContain("Keep each row's `data-id` and each column's `data-field` as they are");

    const beside = editTo(table([["1A", "50mm"]]));
    const besideOptions = { mode: "editing" as const, beside: focused };
    expect((await runChatOn(beside, spaceRoot, note, [], "change it", besideOptions)).changes).toHaveLength(1);
    expect(system(beside)).toContain("the change lands on the user's Table");

    const suggesting = editTo(table([["1A", "50mm"]]));
    const suggested = await runChatOn(suggesting, spaceRoot, focused, [], "change it", { mode: "suggesting" });
    expect(suggested.changes).toHaveLength(1);
    expect(system(suggesting)).toContain("drawn on the user's Table, for them to accept or reject whole");

    const viewing = scripted([{ text: "ok" }]);
    await runChatOn(viewing, spaceRoot, focused, [], "what is it?", { mode: "viewing" });
    expect(system(viewing)).toContain("can't be changed from chat while it's open");

    const renaming = editTo(table([["1A", "35mm"]], undefined, "Shot list"));
    expect((await runChatOn(renaming, spaceRoot, focused, [], "rename it")).changes).toBeUndefined();
    expect(reply(renaming)).toContain("Keep its name unchanged");

    const focal = { id: "focal", label: "Focal length" };
    const moving = editTo(table([["1A", "35mm"]], focal));
    expect((await runChatOn(moving, spaceRoot, focused, [], "rename the column")).changes).toBeUndefined();
    expect(reply(moving)).toContain("Keep the `lens` column's id (its `data-field`) unchanged");

    const relabeled = editTo(table([["1A", ""]], { id: "lens_2", label: "Lens" }));
    expect((await runChatOn(relabeled, spaceRoot, focused, [], "clear it")).changes).toBeUndefined();
    expect(reply(relabeled)).toContain("the `lens` column's id");

    const changeTo = (find: string, replace: string) =>
      scripted([
        { toolCall: { name: "read_space_file", input: { path: "shots.table.html" } } },
        {
          toolCall: { name: "propose_edits", input: { path: "shots.table.html", changes: [{ find, replace }] } },
        },
        { text: "Done." },
      ]);
    const lens = await runChatOn(changeTo("35mm", "50mm"), spaceRoot, focused, [], "change it");
    expect(lens.changes).toMatchObject([{ kind: "edit", before: read, newContent: table([["1A", "50mm"]]) }]);
    const retitled = changeTo("Shots</title>", "Shot list</title>");
    expect((await runChatOn(retitled, spaceRoot, focused, [], "rename it")).changes).toBeUndefined();
    expect(reply(retitled)).toContain("Keep its name unchanged");

    const swapped = editTo(table([["1A", "Rain"]], { id: "audio", label: "Audio" }));
    expect((await runChatOn(swapped, spaceRoot, focused, [], "swap the column")).changes).toHaveLength(1);
  });

  // The change reaches the graph, merged with the user's edits. The pane
  // saves the name and metadata from its own copy, so a change to them is
  // refused.
  it("takes an edit to an open Flow for its graph in either mode, and refuses one to its name", async () => {
    const flowPath = path.join(spaceRoot, "pipeline.flow.html");
    const at = { x: 0, y: 0 };
    const flow = (text: string, name = "Pipeline") =>
      serializeFlowFile({
        version: "1.0",
        name,
        graph: { nodes: [{ id: "p", type: "prompt", position: at, config: { text } }], edges: [] },
      });
    await writeFile(flowPath, flow("hi"), "utf8");
    const editTo = (newContent: string) =>
      scripted([
        { toolCall: { name: "read_space_file", input: { path: "pipeline.flow.html" } } },
        { toolCall: { name: "propose_edit_file", input: { path: "pipeline.flow.html", newContent } } },
        { text: "Done." },
      ]);
    const focused: EditorContext = { view: "flow", filePath: flowPath };
    const note: EditorContext = { view: "document", filePath: notePath };
    const system = (model: MockLanguageModelV4) => String(model.doStreamCalls[0].prompt[0].content);

    const editing = editTo(flow("hello"));
    const landed = await runChatOn(editing, spaceRoot, focused, [], "change it", { mode: "editing" });
    expect(landed.changes).toMatchObject([
      { kind: "edit", path: "pipeline.flow.html", before: flow("hi"), newContent: flow("hello") },
    ]);
    expect(system(editing)).toContain("the change lands on the user's graph");

    const beside = editTo(flow("hello"));
    const besideOptions = { mode: "editing" as const, beside: focused };
    expect((await runChatOn(beside, spaceRoot, note, [], "change it", besideOptions)).changes).toHaveLength(1);
    expect(system(beside)).toContain("the change lands on the user's graph");

    const suggesting = editTo(flow("hello"));
    const suggested = await runChatOn(suggesting, spaceRoot, focused, [], "change it", { mode: "suggesting" });
    expect(suggested.changes).toHaveLength(1);
    expect(system(suggesting)).toContain("drawn on the user's graph, for them to accept or reject whole");

    const viewing = scripted([{ text: "ok" }]);
    await runChatOn(viewing, spaceRoot, focused, [], "what is it?", { mode: "viewing" });
    expect(system(viewing)).toContain("can't be changed from chat while it's open");

    const renaming = editTo(flow("hello", "Renamed"));
    const renamed = await runChatOn(renaming, spaceRoot, focused, [], "rename it", { mode: "editing" });
    expect(renamed.changes).toBeUndefined();
    expect(JSON.stringify(renaming.doStreamCalls[2].prompt)).toContain("Keep its name unchanged");
  });

  it("names the document the other group shows for the model to read, quoting none of it", async () => {
    const besidePath = path.join(spaceRoot, "other.md");
    await writeFile(besidePath, "the beside word is medlar\n", "utf8");
    const model = scripted([{ text: "ok" }]);

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "compare them", {
      beside: { view: "document", filePath: besidePath },
    });

    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain("The currently open document is `note.md`.");
    expect(system).toContain("other editor group shows the document `other.md`");
    expect(system).toContain("Read it with read_space_file");
    expect(system).not.toContain("medlar");
  });

  it("names a private document beside as private, and its read refuses it", async () => {
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: "secret.md" } } },
      { text: "I can't read it." },
    ]);

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "what's beside?", {
      beside: { view: "document", filePath: path.join(spaceRoot, "secret.md") },
    });

    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("marked `visibility: private`");
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).not.toContain("hidden");
  });

  // The other group's pane would save its copy over an accepted rewrite, as
  // the focused one's would.
  it("refuses to propose an edit to a Table the other group has open in Viewing, and proposes one to a document there", async () => {
    const tablePath = path.join(spaceRoot, "cast.table.html");
    await writeFile(tablePath, "<table></table>\n", "utf8");
    const toTable = scripted([{ text: "Can't." }]);
    await runChatOn(toTable, spaceRoot, { view: "document", filePath: notePath }, [], "add a row", {
      beside: { view: "table", filePath: tablePath },
      mode: "viewing",
    });
    expect(String(toTable.doStreamCalls[0].prompt[0].content)).toContain("can't be changed from chat while");

    const besidePath = path.join(spaceRoot, "other.md");
    await writeFile(besidePath, "old\n", "utf8");
    const toDocument = scripted([
      { toolCall: { name: "read_space_file", input: { path: "other.md" } } },
      { toolCall: { name: "propose_edit_file", input: { path: "other.md", newContent: "new\n" } } },
      { text: "Proposed." },
    ]);
    const onDocument = await runChatOn(toDocument, spaceRoot, { view: "document", filePath: notePath }, [], "fix it", {
      beside: { view: "document", filePath: besidePath },
    });
    expect(onDocument.changes).toMatchObject([
      { kind: "edit", path: "other.md", before: "old\n", newContent: "new\n" },
    ]);
  });

  it("tells the model a change to its instructions waits for the user in Editing, and writes the rest", async () => {
    await mkdir(path.join(spaceRoot, "notes"));
    await writeFile(path.join(spaceRoot, "notes", "agents.md"), "Be brief.\n", "utf8");
    await writeFile(path.join(spaceRoot, "other.md"), "old\n", "utf8");
    const create = { parentPath: "", name: "claude.md", type: "file", content: "# Space\n" };
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: "notes/agents.md" } } },
      { toolCall: { name: "propose_edit_file", input: { path: "notes/agents.md", newContent: "Be terse.\n" } } },
      { toolCall: { name: "read_space_file", input: { path: "other.md" } } },
      { toolCall: { name: "propose_edit_file", input: { path: "other.md", newContent: "new\n" } } },
      { toolCall: { name: "propose_create_document", input: create } },
      { text: "Done." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "tidy up", { mode: "editing" });

    const waits = "A change to your instructions, an `AGENTS.md` or a skill, waits";
    expect(toolOutput(model, 2)).toContain(`Proposed the edit to \`notes/agents.md\`. ${waits}`);
    expect(toolOutput(model, 4)).toContain("Written to `other.md`");
    expect(toolOutput(model, 5)).toContain("Created `claude.md`");
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(waits);
    expect(result.changes?.map((change) => change.kind)).toEqual(["edit", "edit", "create"]);
  });

  it("reaches no skill with its file tools in a space nobody trusted", async () => {
    const skill = path.join(spaceRoot, ".agents", "skills", "review");
    await mkdir(skill, { recursive: true });
    await writeFile(path.join(skill, "SKILL.md"), "---\nname: review\n---\nCheck it.\n", "utf8");
    const at = { parentPath: ".agents/skills/review", name: "tips.md", type: "file", content: "x" };
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: ".agents/skills/review/SKILL.md" } } },
      { toolCall: { name: "propose_edit_file", input: { path: ".agents/skills/review/SKILL.md", newContent: "y" } } },
      { toolCall: { name: "propose_create_document", input: at } },
      { text: "Done." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "improve the skill", { mode: "editing" });

    expect(toolOutput(model, 1)).toContain("There's no file at .agents/skills/review/SKILL.md");
    expect(toolOutput(model, 2)).toBe("There's no file at .agents/skills/review/SKILL.md in the space.");
    expect(toolOutput(model, 3)).toContain(
      "Nothing was created: this space isn't trusted, so its skills don't reach you.",
    );
    expect(result.changes).toBeUndefined();
  });

  it("matches a spec heading, anchor and link while keeping lookup failures distinct", async () => {
    const read = (section: string) => ({ toolCall: { name: "read_pragma_spec", input: { section } } });
    const model = scripted([
      read("Document kinds"),
      read("#document-kinds"),
      read("protocol.md#document-kinds"),
      read("Missing section"),
      read("#missing-section"),
      { text: "Done." },
    ]);
    await runChatOn(model, spaceRoot, { view: "none" }, [], "Check Pragma's spec.");
    expect(toolOutput(model, 1)).toMatch(/^#+ Document kinds\b/);
    for (const step of [2, 3])
      expect(toolOutput(model, step)).toMatch(/same text.*read_pragma_spec.*for this section/i);
    expect(toolOutput(model, 4)).toContain('No section "Missing section"');
    expect(toolOutput(model, 5)).toContain('No section "#missing-section"');
  });

  it("reads Pragma's spec a section at a time, and is told to before writing a format", async () => {
    const model = scripted([
      { toolCall: { name: "read_pragma_spec", input: { section: "templateVariables" } } },
      { toolCall: { name: "read_pragma_spec", input: { section: "nope" } } },
      { text: "ok" },
    ]);

    await runChatOn(model, spaceRoot, { view: "none" }, [], "build me a flow");

    expect(offeredTools(model)).toContain("read_pragma_spec");
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("each node type it uses");
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain("### `templateVariables`");
    expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain("in Pragma's spec. Sections: ");
  });

  // The model hears what's wrong and can fix it within the turn; the user
  // sees only a file that opens as it says.
  it("returns a proposed Flow's problems to the model, then shows its fix filled in", async () => {
    const at = { x: 0, y: 0 };
    const broken = serializeFlowFile({
      version: "1.0",
      graph: { nodes: [{ id: "k", type: "kit", position: at, config: {} }], edges: [] },
    });
    const fixed = serializeFlowFile({
      version: "1.0",
      graph: {
        nodes: [
          { id: "p", type: "prompt", position: at, config: { text: "hi {{x}}" } },
          { id: "v", type: "templateVariables", position: at, config: { var2Name: "x" } },
        ],
        edges: [{ id: "e", source: "p", sourcePort: "text", target: "v", targetPort: "source" }],
      },
    });
    const propose = (content: string) => ({
      toolCall: {
        name: "propose_create_document",
        input: { parentPath: "", name: "new.flow.html", type: "file", content },
      },
    });
    const model = scripted([propose(broken), propose(fixed), { text: "Proposed." }]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make me a flow");

    expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain("Nothing was proposed");
    expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain("Pragma filled in");
    const [change] = result.changes ?? [];
    const shown = parseFlowFile(change?.kind === "create" ? (change.content ?? "") : "");
    expect(shown?.graph.nodes.find((node) => node.id === "v")?.config.varSlots).toEqual([2]);
  });

  it("records no edit to a Flow whose replacement has problems", async () => {
    await writeFile(
      path.join(spaceRoot, "old.flow.html"),
      serializeFlowFile({ version: "1.0", graph: { nodes: [], edges: [] } }),
      "utf8",
    );
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: "old.flow.html" } } },
      { toolCall: { name: "propose_edit_file", input: { path: "old.flow.html", newContent: "<html>nope</html>" } } },
      { text: "Couldn't." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "fix it");

    expect(result.changes).toBeUndefined();
    expect(toolOutput(model, 2)).toContain("isn't a Flow Pragma can read");
  });

  // `.git/config` can hold a remote's credentials, and a refusal naming the
  // file would confirm it exists, so a hidden path reads as a missing one.
  it("reads a hidden file as one that isn't there, handing the model none of it", async () => {
    await mkdir(path.join(spaceRoot, ".git"));
    await writeFile(path.join(spaceRoot, ".git", "config"), "url = https://plum-token@example.com\n", "utf8");
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: ".git/config" } } },
      { toolCall: { name: "read_space_file", input: { path: "./notes/../.git/config" } } },
      { toolCall: { name: "read_space_file", input: { path: "./note.md" } } },
      { text: "Nothing there." },
    ]);

    await runChatOn(model, spaceRoot, { view: "none" }, [], "what's in the git config?");

    const seen = JSON.stringify(model.doStreamCalls[3].prompt);
    expect(seen).not.toContain("plum-token");
    expect(seen).toContain("There's no file at .git/config in the space.");
    expect(seen).toContain("There's no file at ./notes/../.git/config in the space.");
    expect(seen).toContain("# Draft");
  });

  describe("the focused PDF", () => {
    const read = (input: object = {}) => ({ toolCall: { name: "read_current_pdf", input } });
    const passages = (model: MockLanguageModelV4) =>
      model.doStreamCalls.slice(1).map(({ prompt }) => {
        const last = prompt.at(-1);
        const part = last?.role === "tool" ? last.content[0] : undefined;
        return part?.type === "tool-result" && part.output.type === "json" ? part.output.value : undefined;
      });

    it("extracts text only on demand, reuses it for passages and reads a replacement afresh", async () => {
      const filePath = path.join(spaceRoot, "Terms.PDF");
      await writeFile(filePath, pdfOf([["First clause"], ["Second clause"]]));
      const pdf: EditorContext = { view: "pdf", filePath };
      const extract = vi.spyOn(pdfTextReader(), "read");
      try {
        const idle = scripted([{ text: "Hello." }]);
        await runChatOn(idle, spaceRoot, pdf, [], "Hi");
        expect(extract).not.toHaveBeenCalled();
        expect(offeredTools(idle)).not.toContain("read_current_document");
        expect(offeredTools(idle)).not.toContain("edit_current_document");
        expect(offeredTools(idle)).not.toContain("read_chat_attachment");

        const model = scripted([
          read(),
          read({ page: 2, length: 11 }),
          read({ page: 2, offset: 11 }),
          read({ query: "First", length: 5 }),
          { ...read(), before: () => writeFile(filePath, pdfOf([["New terms"]])) },
        ]);
        const activity = trackActivity();
        await runChatOn(model, spaceRoot, pdf, [], "Summarize this.", { mode: "viewing", activity });
        expect(offeredTools(model)).toContain("read_current_pdf");
        const initial = JSON.stringify(model.doStreamCalls[0].prompt);
        expect(initial).toContain("read_current_pdf");
        expect(initial).not.toMatch(/clause|attaches it to a message/);
        expect(passages(model)).toEqual([
          { availablePages: 2, offset: 0, text: "## Page 1\n\nFirst clause\n\n## Page 2\n\nSecond clause\n" },
          { availablePages: 2, offset: 0, text: "## Page 2\n\n", next: 11 },
          { availablePages: 2, offset: 11, text: "Second clause" },
          { availablePages: 2, offset: 11, text: "First", next: 16 },
          { availablePages: 1, offset: 0, text: "## Page 1\n\nNew terms\n" },
        ]);
        expect(activity.read).toHaveBeenCalledTimes(5);
        const followUp = scripted([read({ page: 1 })]);
        await runChatOn(followUp, spaceRoot, pdf, [], "Check the first page.");
        expect(passages(followUp)).toEqual([{ availablePages: 1, offset: 0, text: "## Page 1\n\nNew terms" }]);
        expect(extract).toHaveBeenCalledTimes(2);
      } finally {
        extract.mockRestore();
      }
    });

    it("reads longer passages for summaries while keeping page, lookup and explicit ranges small", async () => {
      const filePath = path.join(spaceRoot, "manual.pdf");
      await writeFile(filePath, pdfOf([["Manual"]]));
      const content = `Manual ${"a".repeat(45_000)}`;
      const extract = vi.spyOn(pdfTextReader(), "read").mockResolvedValue({ pages: [content], pageCount: 1 });
      try {
        const model = scripted([
          read({ summary: true }),
          read({ summary: true, offset: 20_000 }),
          read({ summary: true, query: "Manual" }),
          read({ summary: true, page: 1 }),
          read({ summary: true, length: 100 }),
          read(),
          read({ summary: false, length: 8_000 }),
        ]);
        await runChatOn(model, spaceRoot, { view: "pdf", filePath }, [], "Summarize this.");
        expect(toolDescription(model, "read_current_pdf")).toContain("summary=true");
        const text = `## Page 1\n\n${content}`;
        expect(passages(model)).toEqual([
          { availablePages: 1, offset: 0, text: text.slice(0, 20_000), next: 20_000 },
          { availablePages: 1, offset: 20_000, text: text.slice(20_000, 40_000), next: 40_000 },
          { availablePages: 1, offset: 0, text: text.slice(0, 2_000), next: 2_000 },
          { availablePages: 1, offset: 0, text: text.slice(0, 8_000), next: 8_000 },
          { availablePages: 1, offset: 0, text: text.slice(0, 100), next: 100 },
          { availablePages: 1, offset: 0, text: text.slice(0, 8_000), next: 8_000 },
          { availablePages: 1, offset: 0, text: expect.stringMatching(/same text/i), next: 8_000 },
        ]);
        expect(extract).toHaveBeenCalledTimes(1);
      } finally {
        extract.mockRestore();
      }
    });

    it("keeps selected, adjacent and background PDFs out of the tool", async () => {
      const file = { filePath: path.join(spaceRoot, "Terms.pdf"), path: "Terms.pdf" };
      await writeFile(file.filePath, pdfOf([["Private terms"]]));
      const model = scripted([{ text: "Ok." }]);
      await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Summarize this.", {
        selected: { ...file, previewing: true },
        beside: { view: "pdf", ...file },
        tabs: [file],
      });
      expect(offeredTools(model)).not.toContain("read_current_pdf");
      expect(JSON.stringify(model.doStreamCalls[0].prompt)).not.toContain("Private terms");
    });

    it("refuses a different path and rechecks library access even for a cached page", async () => {
      const config = isolateConfig();
      const folder = tempDir("pragma-pdf-library-");
      const give = (assistant: AssistantAccess) =>
        giveSpaceLibraries(config, spaceRoot, [
          { id: "refs", label: "Refs", path: folder, access: "read-only", assistant },
        ]);
      give("read-only");
      const filePath = path.join(folder, "terms.pdf");
      await writeFile(filePath, pdfOf([["First clause"], ["Second clause"]]));
      await writeFile(path.join(spaceRoot, "other.pdf"), pdfOf([["Other terms"]]));
      const model = scripted([
        read({ path: "other.pdf" }),
        read({ page: 1 }),
        { ...read({ page: 1 }), before: async () => give("none") },
      ]);
      await runChatOn(model, spaceRoot, { view: "pdf", filePath, path: "lib:refs/terms.pdf" }, [], "Read this.");
      const results = model.doStreamCalls.slice(1).map(({ prompt }) => JSON.stringify(prompt.at(-1)));
      expect(results[0]).not.toMatch(/Other terms|clause/);
      expect(results[1]).toContain("First clause");
      expect(results[2]).toContain("unavailable");
      expect(results[2]).not.toContain("First clause");
      expect(results[2]).not.toContain(folder);
      expect(results.join("")).not.toMatch(/Other terms|Second clause/);
    });

    it("explains scans and oversized files without failing the reply", async () => {
      const filePath = path.join(spaceRoot, "scan.pdf");
      await writeFile(filePath, pdfOf([[]]));
      const model = scripted([read(), { ...read(), before: () => truncate(filePath, CHAT_PDF_MAX_BYTES + 1) }]);
      await runChatOn(model, spaceRoot, { view: "pdf", filePath }, [], "Read this.");
      expect(JSON.stringify(model.doStreamCalls[1].prompt.at(-1))).toContain("scanned pictures");
      expect(JSON.stringify(model.doStreamCalls[2].prompt.at(-1))).toContain("32 MB");
    });
  });

  describe("an image on screen", () => {
    let frame: EditorContext;

    beforeEach(async () => {
      const filePath = path.join(spaceRoot, "frame.png");
      await writeFile(filePath, PNG);
      frame = { view: "image", filePath, path: "frame.png" };
    });

    it("offers look_at_image only while a raster image is on screen, in either group", async () => {
      const focused = scripted([{ text: "ok" }]);
      await runChatOn(focused, spaceRoot, frame, [], "hi");
      expect(offeredTools(focused)).toContain("look_at_image");
      expect(String(focused.doStreamCalls[0].prompt[0].content)).toContain(
        "the image `frame.png` open in a read-only preview",
      );

      const beside = scripted([{ text: "ok" }]);
      await runChatOn(beside, spaceRoot, { view: "document", filePath: notePath }, [], "hi", {
        beside: frame,
      });
      expect(offeredTools(beside)).toContain("look_at_image");
      expect(String(beside.doStreamCalls[0].prompt[0].content)).toContain(
        "other editor group shows the image `frame.png`. Its link is [[frame.png]]. You know its name and folder, " +
          "not what it depicts: " +
          "call look_at_image only when",
      );

      const none = scripted([{ text: "ok" }]);
      await runChatOn(none, spaceRoot, { view: "document", filePath: notePath }, [], "hi");
      expect(offeredTools(none)).not.toContain("look_at_image");
    });

    it("points the model at a vector image's source instead", async () => {
      const logoPath = path.join(spaceRoot, "logo.svg");
      await writeFile(logoPath, '<svg xmlns="http://www.w3.org/2000/svg"/>', "utf8");
      const model = scripted([{ text: "ok" }]);

      await runChatOn(model, spaceRoot, { view: "image", filePath: logoPath, path: "logo.svg" }, [], "hi");

      expect(offeredTools(model)).not.toContain("look_at_image");
      const system = String(model.doStreamCalls[0].prompt[0].content);
      expect(system).toContain("It's a vector image: read_space_file reads its source.");
      expect(system).toContain("never a raster image, video, or PDF");
    });

    it("shows the image in the tool's result to a provider that takes one there", async () => {
      const model = scripted([
        { toolCall: { name: "look_at_image", input: { path: "frame.png" } } },
        { text: "A red dot." },
      ]);

      const result = await runChatOn(model, spaceRoot, frame, [], "what is it?", {
        imagesInToolResults: true,
      });

      expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [
          {
            type: "tool-result",
            output: {
              type: "content",
              value: [
                { type: "text", text: "The image `frame.png`:" },
                { type: "file", mediaType: "image/png", data: { type: "data", data: PNG } },
              ],
            },
          },
        ],
      });
      expect(result.lookedAt).toEqual(["frame.png"]);
    });

    it("shows an image larger than any model reads, on screen or the thread's, shrunk to fit", async () => {
      const fitted = new TextEncoder().encode("fit 2576");
      installImageProcessor({
        ...createSharpImageProcessor(),
        fit: async () => ({ mediaType: "image/png", data: fitted }),
      });
      try {
        const filePath = path.join(spaceRoot, "wide.png");
        await writeFile(filePath, largePng(1000, 3000));
        const model = scripted([
          { toolCall: { name: "look_at_image", input: { path: "wide.png" } } },
          { toolCall: { name: "look_at_chat_image", input: { name: "tall.png" } } },
          { text: "Both tall." },
        ]);
        await runChatOn(model, spaceRoot, { view: "image", filePath, path: "wide.png" }, [], "what are they?", {
          chatImages: {
            names: ["tall.png"],
            read: async () => ({ mediaType: "image/png" as const, data: largePng(1000, 3000) }),
          },
          imagesInToolResults: true,
        });
        const shown = (call: number) => {
          const result = model.doStreamCalls[call].prompt.at(-1)?.content as Array<{ output: { value: unknown[] } }>;
          return result[0].output.value[1];
        };
        expect(shown(1)).toMatchObject({ type: "file", data: { type: "data", data: fitted } });
        expect(shown(2)).toMatchObject({ type: "file", data: { type: "data", data: fitted } });
      } finally {
        installImageProcessor(createSharpImageProcessor());
      }
    });

    // OpenAI-compatible tool results carry text only.
    it("shows the image in a message after the tool's text to any other provider, once", async () => {
      const model = scripted([
        { toolCall: { name: "look_at_image", input: { path: "frame.png" } } },
        { toolCall: { name: "read_space_file", input: { path: "note.md" } } },
        { text: "A red dot, beside a draft." },
      ]);

      const result = await runChatOn(model, spaceRoot, frame, [], "what is it?");

      const afterLook = model.doStreamCalls[1].prompt;
      expect(afterLook.at(-2)).toMatchObject({
        role: "tool",
        content: [{ output: { type: "text", value: "The image `frame.png` follows, in the next message." } }],
      });
      expect(afterLook.at(-1)).toMatchObject({
        role: "user",
        content: [
          { type: "text", text: "The image `frame.png` you asked to look at:" },
          { type: "file", mediaType: "image/png" },
        ],
      });
      const imageMessages = model.doStreamCalls[2].prompt.filter(
        (message) => message.role === "user" && JSON.stringify(message).includes("you asked to look at"),
      );
      expect(imageMessages).toHaveLength(1);
      expect(result.lookedAt).toEqual(["frame.png"]);
    });

    it("refuses an image the user doesn't have on screen", async () => {
      await writeFile(path.join(spaceRoot, "other.png"), PNG);
      const model = scripted([
        { toolCall: { name: "look_at_image", input: { path: "other.png" } } },
        { text: "I can't see that one." },
      ]);

      const result = await runChatOn(model, spaceRoot, frame, [], "and other.png?");

      expect(JSON.stringify(model.doStreamCalls[1].prompt.at(-1))).toContain(
        "`other.png` isn't an image or canvas the user has on screen.",
      );
      expect(result.lookedAt).toBeUndefined();
    });

    it("reads a hidden image as one that isn't there", async () => {
      await mkdir(path.join(spaceRoot, ".cache"));
      const hiddenPath = path.join(spaceRoot, ".cache", "frame.png");
      await writeFile(hiddenPath, PNG);
      const model = scripted([
        { toolCall: { name: "look_at_image", input: { path: ".cache/frame.png" } } },
        { text: "Nothing there." },
      ]);
      const hidden: EditorContext = { view: "image", filePath: hiddenPath, path: ".cache/frame.png" };

      const result = await runChatOn(model, spaceRoot, hidden, [], "what is it?", { imagesInToolResults: true });

      expect(JSON.stringify(model.doStreamCalls[1].prompt.at(-1))).toContain("ENOENT: no such file or directory");
      expect(result.lookedAt).toBeUndefined();
    });

    it("names the image when the model refuses the request it went in", async () => {
      const model = scripted([
        { toolCall: { name: "look_at_image", input: { path: "frame.png" } } },
        {
          before: async () => {
            throw new APICallError({
              message: "Model does not support images.",
              url: "http://localhost:1234/v1/chat/completions",
              requestBodyValues: {},
              statusCode: 400,
            });
          },
        },
      ]);

      await expect(runChatOn(model, spaceRoot, frame, [], "what is it?")).rejects.toThrow(
        'This model couldn\'t take the image "frame.png": Model does not support images.',
      );
    });

    describe("from a library", () => {
      let configDir: string;
      let library: string;

      // A library's folder sits in the config, so this points
      // PRAGMA_CONFIG_DIR at a throwaway config naming one.
      beforeEach(async () => {
        configDir = isolateConfig();
        library = tempDir("pragma-chat-library-");
        giveSpaceLibraries(configDir, spaceRoot, [
          { id: "footage", label: "Footage", path: library, access: "read-only", assistant: "read-only" },
        ]);
        await mkdir(path.join(library, "shots"));
        await writeFile(path.join(library, "shots", "still.png"), PNG);
      });

      // A library's README is no project around its file.
      it("looks at one by its library path, and says what the library lets it do", async () => {
        await writeFile(path.join(library, "shots", "README.md"), "# Shot notes\n");
        const still: EditorContext = {
          view: "image",
          filePath: path.join(library, "shots", "still.png"),
          path: "lib:footage/shots/still.png",
        };
        const model = scripted([
          { toolCall: { name: "look_at_image", input: { path: "lib:footage/shots/still.png" } } },
          { text: "A red dot." },
        ]);

        const result = await runChatOn(model, spaceRoot, still, [], "what is it?", { imagesInToolResults: true });

        const system = String(model.doStreamCalls[0].prompt[0].content);
        expect(system).toContain("the image `lib:footage/shots/still.png` open in a read-only preview");
        expect(system).toContain('It\'s in the library "Footage", which you may read but not change.');
        expect(system).not.toContain("Shot notes");
        expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
          role: "tool",
          content: [
            {
              output: {
                type: "content",
                value: [
                  { type: "text", text: "The image `lib:footage/shots/still.png`:" },
                  { type: "file", mediaType: "image/png", data: { type: "data", data: PNG } },
                ],
              },
            },
          ],
        });
        expect(result.lookedAt).toEqual(["lib:footage/shots/still.png"]);
      });

      it("reads a hidden one as one that isn't there", async () => {
        await mkdir(path.join(library, ".cache"));
        await writeFile(path.join(library, ".cache", "still.png"), PNG);
        const hidden: EditorContext = {
          view: "image",
          filePath: path.join(library, ".cache", "still.png"),
          path: "lib:footage/.cache/still.png",
        };
        const model = scripted([
          { toolCall: { name: "look_at_image", input: { path: "lib:footage/.cache/still.png" } } },
          { text: "Nothing there." },
        ]);

        const result = await runChatOn(model, spaceRoot, hidden, [], "what is it?", { imagesInToolResults: true });

        expect(JSON.stringify(model.doStreamCalls[1].prompt.at(-1))).toContain("ENOENT: no such file or directory");
        expect(result.lookedAt).toBeUndefined();
      });

      it("looks at one the focused pane points at, with no file of its own open", async () => {
        const selected: SelectedFile = {
          filePath: path.join(library, "shots", "still.png"),
          path: "lib:footage/shots/still.png",
          previewing: true,
        };
        const model = scripted([
          { toolCall: { name: "look_at_image", input: { path: "lib:footage/shots/still.png" } } },
          { text: "A red dot." },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "what is it?", {
          selected,
          imagesInToolResults: true,
        });

        const system = String(model.doStreamCalls[0].prompt[0].content);
        expect(system).toContain("The user is previewing the image `lib:footage/shots/still.png`.");
        expect(system).toContain('`lib:footage/` "Footage". You may read it, but not change it.');
        expect(result.lookedAt).toEqual(["lib:footage/shots/still.png"]);
      });
    });
  });

  describe("a gallery's thumbnails", () => {
    let shots: string;
    let store: ReturnType<typeof memoryThumbnails>;
    const gallery = (): EditorContext => ({ view: "folder", dirPath: shots });
    const keep = async (relative: string, facts: ThumbnailFacts, bytes: Uint8Array | null = WEBP) => {
      const { rootDir, filePath } = resolveRootedPath(spaceRoot, relative, "read");
      await store.write({ root: rootDir, file: filePath, version: fileVersion(await stat(filePath)) }, bytes, facts);
    };
    // The content a look handed the model, read from the next call's prompt.
    const lookOutput = (model: MockLanguageModelV4, call: number) => {
      const part = model.doStreamCalls[call].prompt.at(-1)?.content[0];
      return part && typeof part === "object" && part.type === "tool-result" ? part.output : undefined;
    };
    const texts = (output: ReturnType<typeof lookOutput>) =>
      output?.type === "content" ? output.value.flatMap((part) => (part.type === "text" ? [part.text] : [])) : [];
    const files = (output: ReturnType<typeof lookOutput>) =>
      output?.type === "content" ? output.value.filter((part) => part.type === "file") : [];

    beforeEach(async () => {
      store = memoryThumbnails();
      shots = path.join(spaceRoot, "shots");
      await mkdir(shots);
    });

    it("offers look_at_gallery in a space gallery, beside look_at_image for its images", async () => {
      await writeFile(path.join(shots, "a.png"), PNG);
      const withStore = scripted([{ text: "ok" }]);
      await runChatOn(withStore, spaceRoot, gallery(), [], "hi", { thumbnails: store });
      expect(offeredTools(withStore)).toEqual(expect.arrayContaining(["look_at_image", "look_at_gallery"]));
      expect(String(withStore.doStreamCalls[0].prompt[0].content)).toContain(
        "You know its images' names, not what they depict: call look_at_gallery when",
      );

      const withoutStore = scripted([{ text: "ok" }]);
      await runChatOn(withoutStore, spaceRoot, gallery(), [], "hi");
      expect(offeredTools(withoutStore)).toContain("look_at_image");
      expect(offeredTools(withoutStore)).not.toContain("look_at_gallery");

      const onDocument = scripted([{ text: "ok" }]);
      await runChatOn(onDocument, spaceRoot, { view: "document", filePath: notePath }, [], "hi", { thumbnails: store });
      expect(offeredTools(onDocument)).not.toContain("look_at_gallery");
    });

    it("shows the gallery beside the focused tab as it shows the focused one", async () => {
      await writeFile(path.join(shots, "a.png"), PNG);
      await keep("shots/a.png", { width: 300, height: 200 });
      const model = scripted([
        { toolCall: { name: "look_at_gallery", input: {} } },
        { toolCall: { name: "look_at_image", input: { path: "shots/a.png" } } },
        { text: "One landscape." },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "what's beside?", {
        beside: gallery(),
        thumbnails: store,
        imagesInToolResults: true,
      });

      const system = String(model.doStreamCalls[0].prompt[0].content);
      expect(system).toContain("other editor group shows the folder `shots` in the gallery");
      expect(system).toContain("entries come in the folder's own order: a.png.");
      expect(result.lookedAtGallery).toEqual({ folder: "shots", images: 1 });
      expect(result.lookedAt).toEqual(["shots/a.png"]);
    });

    it("leaves a library's gallery out", async () => {
      const model = scripted([{ text: "ok" }]);
      await runChatOn(model, spaceRoot, { view: "folder", dirPath: shots, path: "lib:footage/shots" }, [], "hi", {
        thumbnails: store,
      });
      expect(offeredTools(model)).not.toContain("look_at_gallery");
    });

    it("keeps manual order and thumbnail positions when a single description overflows the preview", async () => {
      const description = `${"a".repeat(159)}🌐${"b".repeat(2838)}🌐${"c".repeat(1500)}`;
      await writeFile(path.join(shots, "notes.md"), `---\ndescription: ${description}\n---\n`);
      await writeFile(path.join(shots, "diary.md"), "---\nvisibility: private\n---\n");
      await writeFile(path.join(shots, "a.png"), PNG);
      await keep("shots/a.png", { width: 100, height: 100 });
      const order = ["notes.md", "diary.md", "a.png"].map((name) => ({ name }));
      await writeFile(path.join(shots, "_structure.json"), JSON.stringify({ order }));
      const model = scripted([
        { toolCall: { name: "list_open_folder", input: { pane: "focused", from: 1 } } },
        { toolCall: { name: "look_at_gallery", input: { from: 2 } } },
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, gallery(), [], "What is second?", {
        thumbnails: store,
        imagesInToolResults: true,
      });
      const system = String(model.doStreamCalls[0].prompt[0].content);
      expect(system).toContain(`1. \`notes.md\` (link [[shots/notes]]): ${"a".repeat(159)}…\n2. \`a.png\``);
      expect(system).not.toContain("diary.md");
      expect(toolOutput(model, 1)).toContain(`${"b".repeat(2838)}…\n2. \`a.png\``);
      expect(toolOutput(model, 1)).not.toContain("diary.md");
      expect(texts(lookOutput(model, 2))[0]).toContain("2. `shots/a.png`");
    });

    it("sends each thumbnail after its position and path, at low detail, naming what it can't show", async () => {
      await writeFile(path.join(shots, "0-notes.md"), "---\nvisibility: private\n---\nmine\n", "utf8");
      for (const name of ["a-wide.png", "b-clip.mp4", "c-new.png", "e-broken.mov"]) {
        await writeFile(path.join(shots, name), PNG);
      }
      await writeFile(path.join(shots, "d-logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>', "utf8");
      await keep("shots/a-wide.png", { width: 1920, height: 1080 });
      await keep("shots/b-clip.mp4", { width: 1280, height: 720, duration: 65.2 });
      await keep("shots/e-broken.mov", { width: 3840, height: 2160, duration: 3, thumbnail: false }, null);
      const model = scripted([
        { toolCall: { name: "look_at_gallery", input: {} } },
        { text: "A wide shot and a clip." },
      ]);

      const result = await runChatOn(model, spaceRoot, gallery(), [], "what's in here?", {
        thumbnails: store,
        imagesInToolResults: true,
      });

      const output = lookOutput(model, 1);
      expect(texts(output)).toEqual([
        "1. `shots/a-wide.png`: image, 1920 × 1080",
        "2. `shots/b-clip.mp4`: video, 1280 × 720, 1:05",
        "3. `shots/c-new.png`: image, not seen: it has no thumbnail until the gallery shows its tile.",
        "4. `shots/d-logo.svg`: a vector image; read_space_file reads its source.",
        "5. `shots/e-broken.mov`: video, 3840 × 2160, 0:03, not seen: the browser couldn't draw it.",
      ]);
      expect(files(output)).toEqual([
        expect.objectContaining({ mediaType: "image/webp", providerOptions: { openai: { imageDetail: "low" } } }),
        expect.objectContaining({ mediaType: "image/webp", providerOptions: { openai: { imageDetail: "low" } } }),
      ]);
      expect(result.lookedAtGallery).toEqual({ folder: "shots", images: 2 });
      expect(result.lookedAt).toBeUndefined();
    });

    it("pages 20 at a time and sees at most 40 a turn", async () => {
      for (let n = 1; n <= 45; n++) {
        const name = `${String(n).padStart(2, "0")}.png`;
        await writeFile(path.join(shots, name), PNG);
        await keep(`shots/${name}`, { width: 512, height: 512 });
      }
      const model = scripted([
        { toolCall: { name: "look_at_gallery", input: {} } },
        { toolCall: { name: "look_at_gallery", input: { from: 21 } } },
        { toolCall: { name: "look_at_gallery", input: { from: 41 } } },
        { text: "Forty squares." },
      ]);

      const result = await runChatOn(model, spaceRoot, gallery(), [], "describe them all", {
        thumbnails: store,
        imagesInToolResults: true,
      });

      expect(files(lookOutput(model, 1))).toHaveLength(20);
      expect(texts(lookOutput(model, 1)).at(-1)).toBe(
        "More follow: call look_at_gallery with from 21 for the next 20.",
      );
      expect(texts(lookOutput(model, 2))[0]).toBe("21. `shots/21.png`: image, 512 × 512");
      expect(files(lookOutput(model, 2))).toHaveLength(20);
      const turnLimit =
        "That's the 40 thumbnails one turn may see. Answer from those; the rest can be seen in a later turn.";
      expect(texts(lookOutput(model, 2)).at(-1)).toBe(turnLimit);
      expect(texts(lookOutput(model, 3))).toEqual([turnLimit]);
      expect(files(lookOutput(model, 3))).toHaveLength(0);
      expect(result.lookedAtGallery).toEqual({ folder: "shots", images: 40 });
    });

    it("shows the thumbnails in a message after the tool's text to any other provider", async () => {
      await writeFile(path.join(shots, "a.png"), PNG);
      await writeFile(path.join(shots, "b.png"), PNG);
      await keep("shots/a.png", { width: 300, height: 200 });
      const model = scripted([{ toolCall: { name: "look_at_gallery", input: {} } }, { text: "One landscape." }]);

      await runChatOn(model, spaceRoot, gallery(), [], "what's here?", { thumbnails: store });

      const afterLook = model.doStreamCalls[1].prompt;
      expect(afterLook.at(-2)).toMatchObject({
        role: "tool",
        content: [
          {
            output: {
              type: "text",
              value:
                "1. `shots/a.png`: image, 300 × 200\n" +
                "2. `shots/b.png`: image, not seen: it has no thumbnail until the gallery shows its tile.\n" +
                "The 1 thumbnails follow, in the next message.",
            },
          },
        ],
      });
      expect(afterLook.at(-1)).toMatchObject({
        role: "user",
        content: [
          { type: "text", text: "1. `shots/a.png`: image, 300 × 200" },
          { type: "file", mediaType: "image/webp", providerOptions: { openai: { imageDetail: "low" } } },
        ],
      });
    });

    it("looks at one of the gallery's images in full by its path, and at nothing outside it", async () => {
      await writeFile(path.join(shots, "frame.png"), PNG);
      await writeFile(path.join(spaceRoot, "elsewhere.png"), PNG);
      const model = scripted([
        { toolCall: { name: "look_at_image", input: { path: "elsewhere.png" } } },
        { toolCall: { name: "look_at_image", input: { path: "shots/frame.png" } } },
        { text: "A red dot." },
      ]);

      const result = await runChatOn(model, spaceRoot, gallery(), [], "what's frame.png?", {
        thumbnails: store,
        imagesInToolResults: true,
      });

      expect(JSON.stringify(model.doStreamCalls[1].prompt.at(-1))).toContain(
        "`elsewhere.png` isn't an image or canvas the user has on screen.",
      );
      expect(result.lookedAt).toEqual(["shots/frame.png"]);
    });

    it("names the thumbnails when the model refuses the request they went in", async () => {
      await writeFile(path.join(shots, "a.png"), PNG);
      await keep("shots/a.png", { width: 300, height: 200 });
      const model = scripted([
        { toolCall: { name: "look_at_gallery", input: {} } },
        {
          before: async () => {
            throw new APICallError({
              message: "Model does not support images.",
              url: "http://localhost:1234/v1/chat/completions",
              requestBodyValues: {},
              statusCode: 400,
            });
          },
        },
      ]);

      await expect(runChatOn(model, spaceRoot, gallery(), [], "what's here?", { thumbnails: store })).rejects.toThrow(
        'This model couldn\'t take the thumbnails in "shots": Model does not support images.',
      );
    });
  });

  // A gallery's selected tile, or the file a preview shows over its pane.
  describe("a file the focused pane points at", () => {
    const at = (relative: string, previewing = false): SelectedFile => ({
      filePath: path.join(spaceRoot, ...relative.split("/")),
      path: relative,
      previewing,
    });
    const turnWith = async (selected: SelectedFile, context: EditorContext = { view: "none" }) => {
      const model = scripted([{ text: "ok" }]);
      await runChatOn(model, spaceRoot, context, [], "hi", { selected });
      return { system: String(model.doStreamCalls[0].prompt[0].content), tools: offeredTools(model) };
    };

    it("names a selected image, previewed or not, and lets look_at_image see it", async () => {
      await mkdir(path.join(spaceRoot, "stills"));
      await writeFile(path.join(spaceRoot, "stills", "a.png"), PNG);
      const gallery: EditorContext = { view: "folder", dirPath: path.join(spaceRoot, "stills") };

      const selected = await turnWith(at("stills/a.png"), gallery);
      expect(selected.system).toContain("The user has selected the image `stills/a.png`.");
      expect(selected.system).toContain(
        "You know its name and folder, not what it depicts: call look_at_image only when the answer depends on " +
          "what it depicts, and then without asking first. This may or may not be what they're asking about.",
      );
      expect(selected.tools).toContain("look_at_image");

      const model = scripted([
        { toolCall: { name: "look_at_image", input: { path: "stills/a.png" } } },
        { text: "A red dot." },
      ]);
      const result = await runChatOn(model, spaceRoot, gallery, [], "what is it?", {
        selected: at("stills/a.png", true),
        imagesInToolResults: true,
      });
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
        "The user is previewing the image `stills/a.png`.",
      );
      expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [{ output: { type: "content", value: [{ text: "The image `stills/a.png`:" }, { type: "file" }] } }],
      });
      expect(result.lookedAt).toEqual(["stills/a.png"]);
    });

    it("names any other file by what the assistant can do with it, and offers no look", async () => {
      await mkdir(path.join(spaceRoot, "stills"));
      await writeFile(path.join(spaceRoot, "draft.md"), "# Draft\n");
      await writeFile(path.join(spaceRoot, "secret.md"), "---\nvisibility: private\n---\nThe hidden plot.\n");
      await writeFile(path.join(spaceRoot, "take.mp4"), "");
      await writeFile(path.join(spaceRoot, "terms.pdf"), "%PDF-1.4");
      await writeFile(path.join(spaceRoot, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
      const expected: Array<[string, string]> = [
        ["stills", "The user has selected the folder `stills`."],
        ["draft.md", "the file `draft.md`. Its link is [[draft]]. Read it with read_space_file when answering"],
        ["secret.md", "the file `secret.md`. Its link is [[secret]]. It's marked `visibility: private`"],
        ["take.mp4", "The user has selected the video `take.mp4`, which you can't read."],
        [
          "terms.pdf",
          "The user has selected the PDF `terms.pdf`, whose text you can read if the user focuses its tab or attaches it to a message.",
        ],
        ["logo.svg", "the image `logo.svg`. Its link is [[logo.svg]]. It's a vector image: read_space_file reads"],
      ];
      for (const [relative, sentence] of expected) {
        const { system, tools } = await turnWith(at(relative));
        expect(system, relative).toContain(sentence);
        expect(system, relative).not.toContain("The hidden plot.");
        expect(tools, relative).not.toContain("look_at_image");
      }
    });

    it("names nothing for a file gone since the pane pointed at it", async () => {
      const { system, tools } = await turnWith(at("gone.png", true));
      expect(system).not.toContain("gone.png");
      expect(tools).not.toContain("look_at_image");
    });
  });

  it("answers with no file open", async () => {
    const model = scripted([{ text: "ok" }]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "hi");

    expect(result.reply).toBe("ok");
    expect(offeredTools(model)).not.toContain("read_current_document");
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("no file open in the editor");
  });

  it("withholds the document tools when the open document is private", async () => {
    const model = scripted([{ text: "ok" }]);
    await runChatOn(model, spaceRoot, { view: "document", filePath: path.join(spaceRoot, "secret.md") }, [], "hi");
    expect(offeredTools(model)).not.toContain("read_current_document");
    expect(offeredTools(model)).not.toContain("edit_current_document");
  });

  it("runs the tool loop: an edit to the open document is proposed, not written", async () => {
    const model = scripted([
      { toolCall: { name: "read_current_document", input: {} } },
      { toolCall: { name: "edit_current_document", input: { newContent: "# Draft\n\nMore.\n" } } },
      { text: "Added a line." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "add a line");

    expect(result.reply).toBe("Added a line.");
    expect(result.changes).toEqual([
      {
        kind: "edit",
        path: "note.md",
        before: "# Draft\n",
        newContent: "# Draft\n\nMore.\n",
        revision: revisionOf("# Draft\n"),
      },
    ]);
    expect(await readFile(notePath, "utf8")).toBe("# Draft\n");
    expect(model.doStreamCalls).toHaveLength(3);
  });

  it("bases the proposal on the model's last full read, not on the file as it is by then", async () => {
    const model = scripted([
      { toolCall: { name: "read_current_document", input: {} } },
      {
        // The user's autosave lands between the model's read and its edit.
        before: () => writeFile(notePath, "# Draft\n\nTyped meanwhile.\n", "utf8"),
        toolCall: { name: "edit_current_document", input: { newContent: "# Draft\n\nMore.\n" } },
      },
      { text: "Added a line." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "add a line");

    expect(result.changes).toMatchObject([{ kind: "edit", before: "# Draft\n", revision: revisionOf("# Draft\n") }]);
  });

  it("refuses an edit to the open document the model hasn't read whole this turn", async () => {
    const model = scripted([
      { toolCall: { name: "read_current_document", input: { startLine: 1, endLine: 1 } } },
      { toolCall: { name: "edit_current_document", input: { newContent: "# Draft\n\nMore.\n" } } },
      { text: "Added a line." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "add a line");

    expect(result.changes).toBeUndefined();
    expect(toolOutput(model, 2)).toBe(
      "Nothing was proposed: read the whole document first, with read_current_document and no line " +
        "numbers, so your edit is based on all of it.",
    );
  });

  it("compares both whole-document tools with the last read, even when the text changes back", async () => {
    const first = "Low tide. ".repeat(160);
    const second = "High tide. ".repeat(160);
    await writeFile(notePath, first);
    const current = { toolCall: { name: "read_current_document", input: {} } };
    const file = { toolCall: { name: "read_space_file", input: { path: "note.md" } } };
    const model = scripted([
      current,
      file,
      file,
      { ...file, before: () => writeFile(notePath, second) },
      { ...current, before: () => writeFile(notePath, first) },
      { ...file, before: () => writeFile(notePath, second) },
      current,
      { toolCall: { name: "edit_current_document", input: { newContent: "Done." } } },
      { text: "Done." },
    ]);
    const activity = trackActivity();
    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Edit it.", {
      activity,
    });

    expect(toolOutput(model, 1)).toBe(first);
    for (const step of [2, 3, 7]) expect(toolOutput(model, step)).toMatch(/same text.*open document/i);
    expect(toolOutput(model, 4)).toBe(second);
    expect(toolOutput(model, 5)).toBe(first);
    expect(toolOutput(model, 6)).toBe(second);
    expect(activity.read).toHaveBeenCalledTimes(7);
    expect(result.changes).toMatchObject([{ kind: "edit", before: second, revision: revisionOf(second) }]);
  });

  it("shares line ranges across the open document and file readers until the text changes", async () => {
    const first = "Low tide. ".repeat(160);
    const second = "High tide. ".repeat(160);
    await writeFile(notePath, first);
    const current = { toolCall: { name: "read_current_document", input: { endLine: 1 } } };
    const file = { toolCall: { name: "read_space_file", input: { path: "note.md", startLine: 1, endLine: 1 } } };
    const model = scripted([
      current,
      file,
      { ...file, before: () => writeFile(notePath, second) },
      current,
      { ...current, before: () => writeFile(notePath, first) },
      { toolCall: { name: "edit_current_document", input: { newContent: "Done." } } },
      { text: "Done." },
    ]);
    const activity = trackActivity();
    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Edit it.", {
      activity,
    });

    expect(toolOutput(model, 1)).toBe(first);
    for (const step of [2, 4]) expect(toolOutput(model, step)).toMatch(/same text.*line range.*open document/i);
    expect(toolOutput(model, 3)).toBe(second);
    expect(toolOutput(model, 5)).toBe(first);
    expect(toolOutput(model, 6)).toContain("read the whole document first");
    expect(activity.read).toHaveBeenCalledTimes(5);
    expect(result.changes).toBeUndefined();
  });

  it("distinguishes a repeated line range from a whole read and shows each changed revision in full", async () => {
    const first = `June. ${"A long line. ".repeat(200)}`;
    const second = first.replace("June", "July");
    await writeFile(notePath, first);
    const range = { toolCall: { name: "read_current_document", input: { startLine: 1, endLine: 1 } } };
    const whole = { toolCall: { name: "read_current_document", input: {} } };
    const edit = { toolCall: { name: "edit_current_document", input: { newContent: "Done." } } };
    const model = scripted([
      range,
      { toolCall: { name: "read_current_document", input: { endLine: 1 } } },
      edit,
      whole,
      whole,
      { ...whole, before: () => writeFile(notePath, second) },
      { ...whole, before: () => writeFile(notePath, first) },
      edit,
      { text: "Done." },
    ]);
    const activity = trackActivity();
    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Edit it.", {
      activity,
    });

    expect(toolOutput(model, 1)).toBe(first);
    expect(toolOutput(model, 2)).toMatch(/same text.*for this line range/i);
    expect(toolOutput(model, 3)).toContain("read the whole document first");
    expect(toolOutput(model, 4)).toBe(first);
    expect(toolOutput(model, 5)).toMatch(/same text/i);
    expect(toolOutput(model, 6)).toBe(second);
    expect(toolOutput(model, 7)).toBe(first);
    expect(activity.read).toHaveBeenCalledTimes(6);
    expect(result.changes).toMatchObject([{ kind: "edit", before: first, revision: revisionOf(first) }]);
  });

  it("records a create proposal without writing anything", async () => {
    const model = scripted([
      { toolCall: { name: "propose_create_document", input: { parentPath: "", name: "aria.md", type: "file" } } },
      { text: "Proposed aria.md." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "new note");

    expect(result.changes).toEqual([{ kind: "create", parentPath: "", name: "aria.md", type: "file" }]);
    await expect(readFile(path.join(spaceRoot, "aria.md"), "utf8")).rejects.toThrow();
  });

  it("quotes a short selection into the prompt, named by its range in whole-file numbering", async () => {
    await writeFile(notePath, "# Draft\n\nfirst\nsecond\nthird\n", "utf8");
    const model = scripted([{ text: "ok" }]);
    const selection = { startLine: 3, startColumn: 1, endLine: 4, endColumn: 7 };

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath, selection }, [], "tighten this");

    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain("The user has `note.md:3:1-4:7` selected:\n\n```\nfirst\nsecond\n```");
    expect(system).not.toContain("third");
    expect(system).not.toContain("It's part of line");
  });

  it("quotes just the highlighted words of a line, and the whole line for context", async () => {
    await writeFile(notePath, "# Draft\n\nthese install methods still work\n", "utf8");
    const model = scripted([{ text: "ok" }]);
    const selection = { startLine: 3, startColumn: 7, endLine: 3, endColumn: 22 };

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath, selection }, [], "the right words?");

    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
      "The user has `note.md:3:7-3:22` selected:\n\n```\ninstall methods\n```\n\n" +
        "It's part of line 3:\n\n```\nthese install methods still work\n```\n\n" +
        "This may or may not be what they're asking about.",
    );
  });

  it("leaves out the line around a selection when the two won't both fit", async () => {
    await writeFile(notePath, `# Draft\n${"a".repeat(2000)} word\n`, "utf8");
    const model = scripted([{ text: "ok" }]);
    const selection = { startLine: 2, startColumn: 2002, endLine: 2, endColumn: 2006 };

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath, selection }, [], "define this");

    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain("`note.md:2:2002-2:2006` selected:\n\n```\nword\n```");
    expect(system).not.toContain("It's part of line");
  });

  it("counts a CRLF file's lines and columns as the editor does", async () => {
    await writeFile(notePath, "# Draft\r\n\r\nfirst line\r\nsecond line\r\n", "utf8");
    const model = scripted([{ text: "ok" }]);
    const selection = { startLine: 3, startColumn: 7, endLine: 4, endColumn: 7 };

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath, selection }, [], "hi");

    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("```\nline\nsecond\n```");
  });

  it("names a long selection's range instead of quoting it", async () => {
    await writeFile(notePath, `# Draft\n${"a".repeat(3000)}\n`, "utf8");
    const model = scripted([{ text: "ok" }]);
    const selection = { startLine: 2, startColumn: 1, endLine: 2, endColumn: 3001 };

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath, selection }, [], "summarize this");

    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).toContain("`note.md:2:1-2:3001` selected, too much to quote here");
    expect(system).toContain("read_current_document with startLine 2 and endLine 2");
    expect(system).not.toContain("a".repeat(3000));
  });

  it("withholds the selection when the open document is private", async () => {
    const model = scripted([{ text: "ok" }]);

    await runChatOn(
      model,
      spaceRoot,
      {
        view: "document",
        filePath: path.join(spaceRoot, "secret.md"),
        selection: { startLine: 4, startColumn: 1, endLine: 4, endColumn: 7 },
      },
      [],
      "what is this",
    );

    const system = String(model.doStreamCalls[0].prompt[0].content);
    expect(system).not.toContain("hidden");
    expect(system).not.toContain("selected");
  });

  it("drops a selection whose range is past the end of the file", async () => {
    const model = scripted([{ text: "ok" }]);
    const selection = { startLine: 40, startColumn: 1, endLine: 50, endColumn: 1 };

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath, selection }, [], "hi");

    expect(String(model.doStreamCalls[0].prompt[0].content)).not.toContain("selected");
  });

  it("drops a selection whose columns run past its line", async () => {
    const model = scripted([{ text: "ok" }]);
    const selection = { startLine: 1, startColumn: 3, endLine: 1, endColumn: 40 };

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath, selection }, [], "hi");

    expect(String(model.doStreamCalls[0].prompt[0].content)).not.toContain("selected");
  });

  // The Flow's file as its pane last saved it, and the prompt one turn
  // gets with one of its nodes selected.
  async function promptWithNodeSelected(graph: FlowGraph, node: string, metadata?: MetadataEntry[]): Promise<string> {
    const flowPath = path.join(spaceRoot, "pipeline.flow.html");
    await writeFile(flowPath, serializeFlowFile({ version: "1.0", graph, metadata }), "utf8");
    const model = scripted([{ text: "ok" }]);
    await runChatOn(model, spaceRoot, { view: "flow", filePath: flowPath, node }, [], "what does this do?");
    return String(model.doStreamCalls[0].prompt[0].content);
  }

  it("quotes the node selected on a Flow's graph without its layout, with its wires and spec section", async () => {
    const system = await promptWithNodeSelected(
      {
        nodes: [
          {
            id: "prompt-1",
            type: "prompt",
            position: { x: 40, y: 80 },
            size: { width: 300, height: 200 },
            color: "#123456",
            collapsed: true,
            label: "Opening",
            config: { text: "Write a hook" },
          },
          { id: "showText-2", type: "showText", position: { x: 400, y: 0 }, config: {} },
        ],
        edges: [{ id: "e1", source: "prompt-1", sourcePort: "text", target: "showText-2", targetPort: "text" }],
      },
      "prompt-1",
    );

    expect(system).toContain(
      'The user has selected the Prompt node `prompt-1` in the graph, labelled "Opening":\n\n' +
        '```json\n{"id":"prompt-1","type":"prompt","config":{"text":"Write a hook"},"label":"Opening"}\n```\n\n' +
        "Nothing is wired in. Wired out: `text` → `showText-2.text`.\n\n" +
        "Its type's rules are in the spec section `prompt`.\n\n" +
        "This may or may not be what they're asking about.",
    );
    expect(system).not.toContain("#123456");
  });

  it("quotes a selected Button's node name and toolkit label without its icon", async () => {
    const button = {
      id: "button-1",
      type: "button",
      position: { x: 0, y: 0 },
      config: {},
      label: "Shorten the passage",
      buttonLabel: "Tighten",
      buttonIcon: "scissors",
    };
    const system = await promptWithNodeSelected({ nodes: [button], edges: [] }, button.id);
    expect(system).toContain('"label":"Shorten the passage"');
    expect(system).toContain('"buttonLabel":"Tighten"');
    expect(system).not.toContain('"buttonIcon"');
  });

  it("names a selected node too long to quote instead of quoting it", async () => {
    const at = { x: 0, y: 0 };
    const long = "a".repeat(3000);
    const system = await promptWithNodeSelected(
      { nodes: [{ id: "prompt-1", type: "prompt", position: at, config: { text: long } }], edges: [] },
      "prompt-1",
    );

    expect(system).toContain(
      "The user has selected the Prompt node `prompt-1` in the graph. It's too long to quote here: " +
        "read it in the Flow's file with read_space_file when the answer needs it.\n\nIt has no wires.",
    );
    expect(system).not.toContain(long);
  });

  it("withholds the selected node of a private Flow", async () => {
    const at = { x: 0, y: 0 };
    const system = await promptWithNodeSelected(
      {
        nodes: [{ id: "prompt-1", type: "prompt", position: at, config: { text: "the private word is quince" } }],
        edges: [],
      },
      "prompt-1",
      [{ key: "visibility", values: ["private"] }],
    );

    expect(system).toContain("marked `visibility: private`");
    expect(system).not.toContain("quince");
    expect(system).not.toContain("The user has selected");
    expect(system).not.toContain("generation log");
  });

  it("points to an open Flow's runs in the generation log, by the selected node when it has one", async () => {
    isolateConfig();
    const at = { x: 0, y: 0 };
    const graph: FlowGraph = { nodes: [{ id: "gen-1", type: "generateText", position: at, config: {} }], edges: [] };
    const asked =
      "When asked why it failed or gave what it gave, read them first with read_generations, passing flow " +
      "`pipeline.flow.html`";

    expect(await promptWithNodeSelected(graph, "gen-1")).toContain(
      `${asked} and node \`gen-1\` for the selected node's calls.`,
    );
    expect(await promptWithNodeSelected(graph, "gen-9")).toContain(`${asked}.`);
    saveGlobalConfig({ ...loadGlobalConfig(), keepGenerationLog: false });
    expect(await promptWithNodeSelected(graph, "gen-1")).not.toContain("generation log");
  });

  // Its save failed, or the Flow on disk was changed under the pane.
  it("drops a selected node the saved Flow doesn't have", async () => {
    const at = { x: 0, y: 0 };
    const system = await promptWithNodeSelected(
      { nodes: [{ id: "prompt-1", type: "prompt", position: at, config: {} }], edges: [] },
      "prompt-9",
    );

    expect(system).not.toContain("The user has selected");
  });

  it("points an Applet node to its spec section, and names a type this version lacks", async () => {
    const at = { x: 0, y: 0 };
    const graph: FlowGraph = {
      nodes: [
        { id: "applet-1", type: "applet", position: at, config: { path: "tools/dials.applet.html" } },
        { id: "old-1", type: "retired", position: at, config: {} },
      ],
      edges: [{ id: "e1", source: "old-1", sourcePort: "out", target: "applet-1", targetPort: "in" }],
    };

    const applet = await promptWithNodeSelected(graph, "applet-1");
    expect(applet).toContain("The user has selected the Applet node `applet-1` in the graph:");
    expect(applet).toContain("Wired in: `old-1.out` → `in`. Nothing is wired out.");
    expect(applet).toContain("Its type's rules are in the spec section `applet-nodes`.");

    const retired = await promptWithNodeSelected(graph, "old-1");
    expect(retired).toContain(
      "The user has selected the node `old-1` in the graph, of type `retired`, which this version of " +
        "Pragma doesn't have:",
    );
    expect(retired).not.toContain("Its type's rules");
  });

  it("reads back just the requested line range", async () => {
    await writeFile(notePath, "# Draft\n\nfirst\nsecond\nthird\n", "utf8");
    const model = scripted([
      { toolCall: { name: "read_current_document", input: { startLine: 3, endLine: 4 } } },
      { text: "done" },
    ]);

    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "read lines 3-4");

    const toolResult = model.doStreamCalls[1].prompt.at(-1);
    expect(JSON.stringify(toolResult)).toContain("first\\nsecond");
    expect(JSON.stringify(toolResult)).not.toContain("third");
  });

  it("carries the history ahead of the new turn", async () => {
    const model = scripted([{ text: "ok" }]);
    await runChatOn(
      model,
      spaceRoot,
      { view: "document", filePath: notePath },
      [
        { role: "user", content: "earlier" },
        { role: "assistant", content: "reply" },
      ],
      "now",
    );
    const roles = model.doStreamCalls[0].prompt.map((message) => message.role);
    expect(roles).toEqual(["system", "user", "assistant", "user"]);
  });

  it("offers MCP tools under their namespaced names, describes them, and closes the connection", async () => {
    const close = vi.fn(async () => {});
    const connect: McpConnector = async () => ({
      tools: {
        search: tool({
          description: "Search issues",
          inputSchema: z.object({ q: z.string() }),
          execute: async ({ q }) => `issue for ${q}`,
        }),
      },
      close,
    });
    const model = scripted([{ toolCall: { name: "mcp_linear_search", input: { q: "aria" } } }, { text: "Found it." }]);
    const linear: ResolvedMcpServer = { id: "linear", label: "Linear", url: "http://x", assistant: true, flows: false };

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "look", {
      external: { servers: [linear], connect },
    });

    expect(result.reply).toBe("Found it.");
    expect(offeredTools(model)).toContain("mcp_linear_search");
    const system = model.doStreamCalls[0].prompt[0];
    expect(system.role).toBe("system");
    expect(String(system.content)).toContain("External tools");
    expect(String(system.content)).toContain("Server `linear` offers `mcp_linear_search`");
    expect(String(system.content)).toContain("Say what you'll do before calling one.");
    expect(String(system.content)).toContain("Never send space file contents unless the user explicitly asks");
    expect(String(system.content)).not.toContain("Search issues");
    expect(model.doStreamCalls[0].tools).toContainEqual(
      expect.objectContaining({ name: "mcp_linear_search", description: "Search issues" }),
    );
    // The tool result reached the second step.
    const secondPrompt = JSON.stringify(model.doStreamCalls[1].prompt);
    expect(secondPrompt).toContain("issue for aria");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("notes an unreachable MCP server in the prompt and still answers", async () => {
    const connect: McpConnector = async () => {
      throw new Error("ECONNREFUSED");
    };
    const model = scripted([{ text: "ok" }]);
    const down: ResolvedMcpServer = { id: "down", label: "Down", url: "http://x", assistant: true, flows: false };

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "hi", {
      external: { servers: [down], connect },
    });

    expect(result.reply).toBe("ok");
    expect(offeredTools(model).some((name) => name.startsWith("mcp_"))).toBe(false);
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("`down` couldn't be reached");
  });

  describe("loading connected tools during a turn", () => {
    const external = (ids = ["issues"]) => ({
      servers: ids.map((id) => ({ id, label: `Team (${id})`, url: "http://x", assistant: true, flows: false })),
      connect: async () => {
        const action = tool({
          description: "Private schema details",
          inputSchema: z.object({}),
          execute: async () => "Action ran.",
        });
        return { tools: { search: action, list: action, view: action }, close: async () => {} };
      },
    });
    const load = (...names: string[]) => ({ toolCall: { name: "load_mcp_tools", input: { names } } });
    const connected = (model: MockLanguageModelV4, step: number) =>
      offeredTools(model, step).filter((name) => name.startsWith("mcp_"));

    it.each([true, false])("loads native and external tools independently, native first %s", async (nativeFirst) => {
      const native = { toolCall: { name: "load_more_tools", input: {} } };
      const search = load("mcp_issues_search");
      const model = scripted([
        ...(nativeFirst ? [native, search] : [search, native]),
        { toolCall: { name: "mcp_issues_search", input: {} } },
        load("mcp_issues_view", "mcp_issues_list"),
        { text: "Done." },
      ]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "Review this draft.", {
        external: external(),
      });

      expect(connected(model, 0)).toEqual([]);
      expect(offeredTools(model)).toContain("load_mcp_tools");
      expect(JSON.stringify(model.doStreamCalls[0])).not.toContain("Private schema details");
      expect(connected(model, 1)).toEqual(nativeFirst ? [] : ["mcp_issues_search"]);
      expect(offeredTools(model, 1).includes("read_pragma_spec")).toBe(nativeFirst);
      expect(connected(model, 2)).toEqual(["mcp_issues_search"]);
      expect(offeredTools(model, 2)).toContain("read_pragma_spec");
      expect(offeredTools(model, 2)).not.toContain("load_more_tools");
      expect(model.doStreamCalls[3].tools).toEqual(model.doStreamCalls[2].tools);
      expect(toolOutput(model, 3)).toBe("Action ran.");
      expect(connected(model, 4)).toEqual(["mcp_issues_search", "mcp_issues_list", "mcp_issues_view"]);
      expect(offeredTools(model, 4)).not.toContain("load_mcp_tools");
      for (const { prompt } of model.doStreamCalls) {
        expect(prompt[0].content).toContain("Server `issues` offers `mcp_issues_search`");
        expect(prompt[0].content).toContain("Never send space file contents unless the user explicitly asks");
      }
      expect(result.usage).toEqual({ input: 5, output: 5 });
    });

    it("recognizes literal labels and complete IDs and bounds the combined set of named tools", async () => {
      const servers = external(["ac", "ac_box", "tasks", "news"]);
      servers.servers[1].label = "Work (US)";
      const initial = async (message: string) => {
        const model = scripted([{ text: "OK" }]);
        await runChatOn(model, spaceRoot, { view: "none" }, [], message, { external: servers });
        return connected(model, 0);
      };
      const box = ["mcp_ac_box_search", "mcp_ac_box_list", "mcp_ac_box_view"];
      expect(await initial("Search AC_BOX.")).toEqual(box);
      expect(await initial("Find a record in Work (US).")).toEqual(box);
      expect(await initial("Search Work US for a newscast.")).toEqual([]);
      expect(await initial("Read ac, ac_box, tasks and news.")).toEqual([]);
    });

    it("keeps the last offer unchanged when a load would only affect the final answer", async () => {
      const reads = Array.from({ length: 23 }, () => ({ toolCall: { name: "list_space_files", input: {} } }));
      const model = scripted([...reads, load("mcp_issues_search"), { text: "Done." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Review my notes.", { external: external() });
      const [before, last] = model.doStreamCalls.slice(23);
      expect(last.toolChoice).toEqual({ type: "none" });
      expect(last.tools).toEqual(before.tools);
      expect(connected(model, 24)).toEqual([]);
    });

    it("sends a new large MCP result in full when the last step cannot request passages", async () => {
      const body = `${"a".repeat(12_000)}middle${"b".repeat(12_000)}`;
      const execute = vi.fn(async () => body);
      const search = tool({ inputSchema: z.object({}), execute });
      const reads = Array.from({ length: 23 }, () => ({ toolCall: { name: "list_space_files", input: {} } }));
      const model = scripted([...reads, { toolCall: { name: "mcp_issues_search", input: {} } }, { text: "Done." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Review my notes.", {
        external: { servers: external().servers, connect: async () => ({ tools: { search }, close: async () => {} }) },
      });
      const last = model.doStreamCalls[24];
      expect(last.toolChoice).toEqual({ type: "none" });
      expect(last.prompt.at(-2)).toMatchObject({ content: [{ output: { type: "text", value: body } }] });
      expect(offeredTools(model, 24)).not.toContain("read_mcp_result");
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });

  it("closes MCP connections when the provider call throws", async () => {
    const close = vi.fn(async () => {});
    const connect: McpConnector = async () => ({ tools: {}, close });
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error("boom");
      },
    });
    const srv: ResolvedMcpServer = { id: "s", label: "S", url: "http://x", assistant: true, flows: false };
    await expect(
      runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "hi", {
        external: { servers: [srv], connect },
      }),
    ).rejects.toThrow("boom");
    expect(close).toHaveBeenCalledTimes(1);
  });

  describe("a thread's images", () => {
    const shown = "Card shown to the user, who decides whether to generate the image. Don't call this again this turn.";

    it("offers propose_image in Suggesting and Editing, never in Viewing, and shows its card", async () => {
      for (const mode of ["suggesting", "editing"] as const) {
        const model = scripted([
          { toolCall: { name: "propose_image", input: { prompt: "a red fox in snow", aspectRatio: "16:9" } } },
          { text: "Here's a card for a fox." },
        ]);
        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "draw a fox", { mode });
        expect(offeredTools(model)).toContain("propose_image");
        expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
          "If the user asks for an image, call propose_image: they pick the model on its card and generate it there.",
        );
        expect(toolOutput(model, 1)).toBe(shown);
        expect(result.proposedImage).toEqual({ prompt: "a red fox in snow", aspectRatio: "16:9" });
      }

      const viewing = scripted([{ text: "ok" }]);
      await runChatOn(viewing, spaceRoot, { view: "none" }, [], "draw a fox", { mode: "viewing" });
      expect(offeredTools(viewing)).not.toContain("propose_image");
      expect(String(viewing.doStreamCalls[0].prompt[0].content)).not.toContain("propose_image");
    });

    it("leaves the aspect ratio to the card when the model names none", async () => {
      const model = scripted([{ toolCall: { name: "propose_image", input: { prompt: "a fox" } } }, { text: "Here." }]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "draw a fox", {});
      expect(result.proposedImage).toEqual({ prompt: "a fox" });
    });

    const kept = {
      names: ["red fox 1.png"],
      read: async (name: string) =>
        name === "red fox 1.png" ? { mediaType: "image/png" as const, data: PNG } : undefined,
    };

    it("passes references the assistant could look at, numbered in its order, and refuses any other", async () => {
      const filePath = path.join(spaceRoot, "frame.png");
      await writeFile(filePath, PNG);
      const frame: EditorContext = { view: "image", filePath, path: "frame.png" };
      const both = [{ path: "frame.png" }, { chatImage: "red fox 1.png" }];
      const model = scripted([
        { toolCall: { name: "propose_image", input: { prompt: "@image_1 by night", references: both } } },
        { text: "Here." },
      ]);
      const result = await runChatOn(model, spaceRoot, frame, [], "a night one", { chatImages: kept });
      expect(result.proposedImage).toEqual({
        prompt: "@image_1 by night",
        references: [
          { path: "frame.png", pin: 1 },
          { image: "red fox 1.png", pin: 2 },
        ],
      });

      const refusals: [object, string][] = [
        [{ path: "elsewhere.png" }, "`elsewhere.png` isn't an image the user has on screen or added to this thread."],
        [{ chatImage: "gone 1.png" }, 'This thread keeps no image named "gone 1.png".'],
        [{ path: "frame.png", chatImage: "red fox 1.png" }, "Give each reference either `path` or `chatImage`."],
      ];
      for (const [reference, message] of refusals) {
        const refused = scripted([
          { toolCall: { name: "propose_image", input: { prompt: "x", references: [reference] } } },
          { text: "Sorry." },
        ]);
        const turn = await runChatOn(refused, spaceRoot, frame, [], "x", { chatImages: kept });
        expect(turn.proposedImage).toBeUndefined();
        expect(JSON.stringify(refused.doStreamCalls[1].prompt.at(-1))).toContain(message.replaceAll('"', '\\"'));
      }
    });

    it("passes a picture the user added to the thread on an earlier turn, no longer on screen", async () => {
      await writeFile(path.join(spaceRoot, "costume.png"), PNG);
      const model = scripted([
        {
          toolCall: {
            name: "propose_image",
            input: { prompt: "@image_1 worn", references: [{ path: "costume.png" }] },
          },
        },
        { text: "Here." },
      ]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make it", {
        addedPictures: ["costume.png"],
      });
      expect(result.proposedImage?.references).toEqual([{ path: "costume.png", pin: 1 }]);
      expect(toolDescription(model, "propose_image")).toContain(
        "The pictures the user added to this thread, to pass by `path` exactly as written: `costume.png`.",
      );

      const misnamed = scripted([
        { toolCall: { name: "propose_image", input: { prompt: "x", references: [{ path: "costum.png" }] } } },
        { text: "Sorry." },
      ]);
      await runChatOn(misnamed, spaceRoot, { view: "none" }, [], "make it", { addedPictures: ["costume.png"] });
      expect(JSON.stringify(misnamed.doStreamCalls[1].prompt.at(-1))).toContain(
        "`costum.png` isn't an image the user has on screen or added to this thread. " +
          "Pass one of these exactly as written: `costume.png`.",
      );
    });

    it("looks at an image the thread keeps by its name, offered only once the thread keeps one", async () => {
      const none = scripted([{ text: "ok" }]);
      await runChatOn(none, spaceRoot, { view: "none" }, [], "hi", {
        chatImages: { names: [], read: async () => undefined },
      });
      expect(offeredTools(none)).not.toContain("look_at_chat_image");

      const model = scripted([
        { toolCall: { name: "look_at_chat_image", input: { name: "red fox 1.png" } } },
        { text: "A red dot." },
      ]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "what's in it?", {
        chatImages: kept,
        imagesInToolResults: true,
        mode: "viewing",
      });
      expect(offeredTools(model)).toContain("look_at_chat_image");
      expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [
          {
            output: {
              type: "content",
              value: [{ text: 'The image "red fox 1.png":' }, { type: "file", mediaType: "image/png" }],
            },
          },
        ],
      });
      expect(result.lookedAtChatImages).toEqual(["red fox 1.png"]);
      expect(result.lookedAt).toBeUndefined();
    });

    it("shows a thread's image in a message after the tool's text to any other provider", async () => {
      const model = scripted([
        { toolCall: { name: "look_at_chat_image", input: { name: "red fox 1.png" } } },
        { text: "A red dot." },
      ]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "what's in it?", { chatImages: kept });
      const afterLook = model.doStreamCalls[1].prompt;
      expect(afterLook.at(-2)).toMatchObject({
        role: "tool",
        content: [{ output: { type: "text", value: 'The image "red fox 1.png" follows, in the next message.' } }],
      });
      expect(afterLook.at(-1)).toMatchObject({
        role: "user",
        content: [
          { type: "text", text: 'The image "red fox 1.png" you asked to look at:' },
          { type: "file", mediaType: "image/png" },
        ],
      });
    });
  });

  it("in Viewing offers no tool that changes a file, and says why", async () => {
    const model = scripted([{ text: "ok" }]);
    await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "hi", { mode: "viewing" });

    const offered = offeredTools(model);
    expect(offered).toEqual(expect.arrayContaining(["read_current_document", "read_space_file"]));
    for (const name of ["edit_current_document", "propose_create_document", "propose_edits", "propose_edit_file"]) {
      expect(offered).not.toContain(name);
    }
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("Viewing mode");
  });

  it("in Viewing keeps only the MCP tools that claim to change nothing", async () => {
    const connect: McpConnector = async () => ({
      tools: {
        search: tool({
          description: "Search the web",
          inputSchema: z.object({ q: z.string() }),
          metadata: { annotations: { readOnlyHint: true } },
          execute: async () => "results",
        }),
        post: tool({
          description: "Post a message",
          inputSchema: z.object({ text: z.string() }),
          execute: async () => "posted",
        }),
      },
      close: async () => {},
    });
    const web: ResolvedMcpServer = { id: "web", label: "Web", url: "http://x", assistant: true, flows: false };

    const viewing = scripted([{ text: "ok" }]);
    await runChatOn(viewing, spaceRoot, { view: "none" }, [], "hi", {
      mode: "viewing",
      external: { servers: [web], connect },
    });
    expect(offeredTools(viewing).filter((name) => name.startsWith("mcp_"))).toEqual(["mcp_web_search"]);
    expect(String(viewing.doStreamCalls[0].prompt[0].content)).not.toContain("mcp_web_post");

    const suggesting = scripted([{ text: "ok" }]);
    await runChatOn(suggesting, spaceRoot, { view: "none" }, [], "hi", { external: { servers: [web], connect } });
    expect(
      offeredTools(suggesting)
        .filter((name) => name.startsWith("mcp_"))
        .sort(),
    ).toEqual(["mcp_web_post", "mcp_web_search"]);
  });

  it("in Editing records the same changes, telling the model they're already made", async () => {
    const model = scripted([
      { toolCall: { name: "read_current_document", input: {} } },
      { toolCall: { name: "edit_current_document", input: { newContent: "# Draft\n\nMore.\n" } } },
      { text: "Added a line." },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "add a line", {
      mode: "editing",
    });

    expect(result.changes).toMatchObject([{ kind: "edit", newContent: "# Draft\n\nMore.\n" }]);
    expect(await readFile(notePath, "utf8")).toBe("# Draft\n");
    expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("Editing mode");
    expect(JSON.stringify(model.doStreamCalls[2].prompt.at(-1))).toContain("Changes applied to the document");
  });

  it("records the revision of the file a proposed edit was read from", async () => {
    await writeFile(path.join(spaceRoot, "other.md"), "old\n", "utf8");
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: "other.md" } } },
      { toolCall: { name: "propose_edit_file", input: { path: "other.md", newContent: "new\n" } } },
      { text: "done" },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "fix it");

    expect(result.changes).toEqual([
      { kind: "edit", path: "other.md", before: "old\n", newContent: "new\n", revision: revisionOf("old\n") },
    ]);
  });

  it("bases an edit to another file on the model's whole read of it, not on the file as it is by then", async () => {
    const other = path.join(spaceRoot, "other.md");
    await writeFile(other, "old\n", "utf8");
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: "other.md" } } },
      {
        // The user's save lands between the model's read and its edit.
        before: () => writeFile(other, "old\nTyped meanwhile.\n", "utf8"),
        toolCall: { name: "propose_edit_file", input: { path: "other.md", newContent: "new\n" } },
      },
      { text: "done" },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "fix it");

    expect(result.changes).toMatchObject([{ kind: "edit", before: "old\n", revision: revisionOf("old\n") }]);
  });

  it("refuses an edit to another file the model hasn't read whole this turn", async () => {
    await writeFile(path.join(spaceRoot, "other.md"), "# Old\n\ntext\n", "utf8");
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: "other.md", section: "Old" } } },
      { toolCall: { name: "propose_edit_file", input: { path: "other.md", newContent: "new\n" } } },
      { text: "done" },
    ]);

    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "fix it");

    expect(result.changes).toBeUndefined();
    expect(toolOutput(model, 2)).toBe(
      "Nothing was proposed: read `other.md` whole first, with read_space_file and just the path, so your " +
        "edit is based on all of it.",
    );
  });

  it("shortens equivalent section reads but needs a whole read to edit the same text", async () => {
    const file = "other.md";
    const target = path.join(spaceRoot, file);
    const original = `## Pricing Details\n${"A pass costs $35. ".repeat(90).trim()}`;
    const changed = original.replaceAll("$35", "$40");
    await writeFile(target, original);
    const read = (section: string) => ({ toolCall: { name: "read_space_file", input: { path: file, section } } });
    const edit = { toolCall: { name: "propose_edit_file", input: { path: file, newContent: "Revised." } } };
    const model = scripted([
      read("Pricing Details"),
      read("#pricing-details"),
      { ...read("other.md#pricing-details"), before: () => writeFile(target, changed) },
      { ...read("Pricing Details"), before: () => writeFile(target, original) },
      edit,
      { toolCall: { name: "read_space_file", input: { path: file } } },
      edit,
      { text: "Done." },
    ]);
    const activity = trackActivity();
    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "Revise the rates.", { activity });
    expect(toolOutput(model, 1)).toBe(original);
    expect(toolOutput(model, 2)).toMatch(/same text.*read_space_file.*for this section/i);
    expect(toolOutput(model, 3)).toBe(changed);
    expect(toolOutput(model, 4)).toBe(original);
    expect(toolOutput(model, 5)).toContain("read `other.md` whole first");
    expect(toolOutput(model, 6)).toBe(original);
    expect(activity.read).toHaveBeenCalledTimes(5);
    expect(result.changes).toMatchObject([{ kind: "edit", before: original, revision: revisionOf(original) }]);
  });

  it("requires a whole read before editing even if a line range returned every character", async () => {
    const file = "other.md";
    const text = "Draft. ".repeat(300);
    await writeFile(path.join(spaceRoot, file), text);
    const edit = { toolCall: { name: "propose_edit_file", input: { path: file, newContent: "Revised." } } };
    const model = scripted([
      { toolCall: { name: "read_space_file", input: { path: file, endLine: 1 } } },
      { toolCall: { name: "read_space_file", input: { path: file, startLine: 1, endLine: 1 } } },
      edit,
      { toolCall: { name: "read_space_file", input: { path: file } } },
      edit,
      { text: "Done." },
    ]);
    const activity = trackActivity();
    const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "Revise the draft.", { activity });
    expect(toolOutput(model, 1)).toBe(text);
    expect(toolOutput(model, 2)).toMatch(/same text.*for this line range/i);
    expect(toolOutput(model, 3)).toContain("read `other.md` whole first");
    expect(toolOutput(model, 4)).toBe(text);
    expect(activity.read).toHaveBeenCalledTimes(3);
    expect(result.changes).toMatchObject([{ kind: "edit", before: text, revision: revisionOf(text) }]);
  });

  // What the user added to a turn is in its message before the model
  // starts, so it never has to choose to read it.
  describe("what the user attached", () => {
    it("refers every identical whole read to this turn's attachment and bases edits on the latest read", async () => {
      const original = `## Scene\n${"Low tide. ".repeat(160)}June.`;
      const changed = original.replace("June", "July");
      await writeFile(notePath, original);
      await writeFile(path.join(spaceRoot, "other.md"), original);
      const current = { toolCall: { name: "read_current_document", input: {} } };
      const read = (path: string, input = {}) => ({ toolCall: { name: "read_space_file", input: { path, ...input } } });
      const model = scripted([
        read("note.md"),
        read("note.md"),
        current,
        read("note.md", { startLine: 1 }),
        read("note.md", { section: "Scene" }),
        read("other.md"),
        { ...current, before: () => writeFile(notePath, changed) },
        { toolCall: { name: "edit_current_document", input: { newContent: "August." } } },
        { text: "Done." },
      ]);
      const activity = trackActivity();
      const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Revise it.", {
        attached: [{ path: "note.md" }],
        activity,
      });
      expect(model.doStreamCalls[0].prompt.at(-1)?.content).toEqual([
        { type: "text", text: expect.stringContaining(original) },
      ]);
      for (const step of [1, 2, 3]) {
        expect(toolOutput(model, step)).toMatch(/same text.*attachment/i);
        expect(toolOutput(model, step).length).toBeLessThan(150);
      }
      for (const step of [4, 5, 6]) expect(toolOutput(model, step)).toBe(original);
      expect(toolOutput(model, 7)).toBe(changed);
      expect(activity.read).toHaveBeenCalledTimes(7);
      expect(result.changes).toMatchObject([{ kind: "edit", before: changed, revision: revisionOf(changed) }]);
    });

    it("only refers back to a file that fit completely in the message", async () => {
      const exact = "x".repeat(ATTACHED_TEXT_CHARS);
      const longer = `${exact}Required ending.`;
      await writeFile(notePath, exact);
      await writeFile(path.join(spaceRoot, "long.md"), longer);
      const model = scripted([
        { toolCall: { name: "read_space_file", input: { path: "note.md" } } },
        { toolCall: { name: "read_space_file", input: { path: "long.md" } } },
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Check the ending.", {
        attached: [{ path: "note.md" }, { path: "long.md" }],
      });
      expect(toolOutput(model, 1)).toMatch(/same text.*attachment/i);
      expect(toolOutput(model, 2)).toBe(longer);
    });

    it("gives inventories the attached folder's allowance and continues in the same order", async () => {
      const folder = "Reports";
      const dir = path.join(spaceRoot, folder);
      await mkdir(dir);
      const names = Array.from({ length: 60 }, (_, i) => `Report ${99 - i} ${"x".repeat(90)}.md`);
      const order = [names[0], "hidden.md", ...names.slice(1)].map((name) => ({ name }));
      await writeFile(path.join(dir, "_structure.json"), JSON.stringify({ order }));
      await writeFile(path.join(dir, "hidden.md"), "---\nvisibility: private\n---\n");
      const description = "Location report. ".repeat(11).trim();
      await Promise.all(
        names.map((name) => writeFile(path.join(dir, name), `---\ndescription: ${description}\n---\n`)),
      );

      const tail = { folder, from: 1, inventory: true };
      const model = scripted([
        { toolCall: { name: "list_space_files", input: { folder } } },
        { toolCall: { name: "list_space_files", input: { folder, inventory: true } } },
        {
          toolCall: { name: "list_space_files", input: tail },
          before: async () => {
            tail.from = Number(/same folder, from (\d+), inventory=true/.exec(toolOutput(model, 2))?.[1]);
          },
        },
        { toolCall: { name: "list_space_files", input: { folder, inventory: true, from: 1 } } },
        { toolCall: { name: "list_space_files", input: { folder, inventory: false } } },
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Show the reports.", {
        attached: [{ path: folder, folder: true }],
      });
      const part = model.doStreamCalls[0].prompt.at(-1)?.content[0];
      const attached = typeof part === "object" && part.type === "text" ? part.text : "";
      const first = toolOutput(model, 1);
      expect(first).toContain("Entries 1–");
      expect(first.length).toBeLessThan(6_100);
      expect(attached).toContain(first.slice(0, first.lastIndexOf("\n")));
      expect(attached).not.toContain(names.at(-1));
      const inventory = toolOutput(model, 2);
      expect(inventory.length).toBeGreaterThan(19_000);
      expect(inventory.length).toBeLessThan(20_150);
      const rows = (text: string) => text.split("\n").filter((line) => line.startsWith("Reports/"));
      expect(rows(inventory)).toEqual(rows(attached));
      expect(attached).toContain(`same folder, from ${tail.from}.`);
      const all = [inventory, toolOutput(model, 3)].join("\n");
      expect(all).not.toContain("hidden.md");
      expect([...all.matchAll(/^Reports\/(.+?\.md) \(link /gm)].map(([, name]) => name)).toEqual(names);
      for (const step of [4, 5]) expect(toolOutput(model, step)).toMatch(/same text.*for this page/i);
    });

    it("hands the model a document, a folder's list, a thread's text file and each image with the message", async () => {
      await mkdir(path.join(spaceRoot, "cast"), { recursive: true });
      await writeFile(path.join(spaceRoot, "cast", "lina.md"), "# Lina\n\nCopper hair.\n");
      await writeFile(path.join(spaceRoot, "frame.png"), PNG);
      const kept = {
        names: ["photo.png"],
        read: async (name: string) =>
          name === "photo.png" ? { mediaType: "image/png" as const, data: PNG } : undefined,
      };
      const model = scripted([{ text: "Seen." }]);
      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "use these", {
        chatImages: kept,
        attached: [
          { path: "cast/lina.md" },
          { path: "cast", folder: true },
          { path: "frame.png" },
          { file: "scene.md" },
          { file: "photo.png" },
        ],
        fileText: (name) => (name === "scene.md" ? "INT. KITCHEN" : undefined),
      });
      const asked = model.doStreamCalls[0].prompt.at(-1);
      expect(asked?.role).toBe("user");
      const parts = asked?.content as Array<{ type: string; text?: string; mediaType?: string }>;
      expect(parts[0]?.text).toBe(
        [
          "use these",
          "The user attached `cast/lina.md`. Its link is [[cast/lina]].\n<attached>\n# Lina\n\nCopper hair.\n\n</attached>",
          "The user attached the folder `cast`. Its link is [[cast/]]. It holds:\n" +
            "<attached>\ncast/lina.md (link [[cast/lina]])\n</attached>",
          'The file "scene.md" the user added to this thread:\n<attached>\nINT. KITCHEN\n</attached>',
        ].join("\n\n"),
      );
      expect(parts.slice(1).map((part) => part.text ?? part.mediaType)).toEqual([
        "The user attached the image `frame.png`, @image_1 in the message. Its link is [[frame.png]].",
        "image/png",
        'The image "photo.png" the user added to this thread, @image_2 in the message:',
        "image/png",
      ]);
      expect(result.lookedAt).toEqual(["frame.png"]);
      expect(result.lookedAtChatImages).toEqual(["photo.png"]);
    });

    it("hands the model a PDF of the space as the text the thread keeps of it", async () => {
      const model = scripted([{ text: "Read." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "sum it up", {
        attached: [
          { path: "docs/terms.pdf", text: "terms.pdf.md" },
          { path: "docs/gone.pdf", text: "gone.pdf.md" },
        ],
        fileText: (name) => (name === "terms.pdf.md" ? "## Page 1\n\nClause one" : undefined),
      });
      expect(model.doStreamCalls[0].prompt.at(-1)?.content).toEqual([
        {
          type: "text",
          text: [
            "sum it up",
            "The user attached the PDF `docs/terms.pdf`. Its link is [[docs/terms.pdf]]. Its text, as read when it " +
              "was attached, with a heading for each page:\n<attached>\n## Page 1\n\nClause one\n</attached>",
            "(The user attached the PDF `docs/gone.pdf`. Its link is [[docs/gone.pdf]]. This thread no longer keeps " +
              "its text.)",
          ].join("\n\n"),
        },
      ]);
    });

    it("supplies only the named snapshots and keeps the attachment reader for the others", async () => {
      const files = new Map([
        ["notes.md", "Old notes."],
        ["terms.pdf 2.md", "## Page 1\n\nOld terms."],
        ["other.txt", "Another file."],
      ]);
      const read = { name: "read_chat_attachment", input: { name: "other.txt" } };
      const model = scripted([{ toolCall: read }, { text: "Done." }]);
      const activity = trackActivity();
      await runChatOn(model, spaceRoot, { view: "none" }, [], 'Compare "terms.pdf 2.md" and notes.md.', {
        attachmentNames: [...files.keys()],
        fileText: (name) => files.get(name),
        activity,
      });
      const [first, second] = model.doStreamCalls;
      expect(first.tools?.map((tool) => tool.name)).toContain("read_chat_attachment");
      const text = JSON.stringify(first.prompt.at(-1));
      expect(text).toContain("Old terms.");
      expect(text).toContain("Old notes.");
      expect(text).not.toContain("Another file.");
      expect(second.prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "json", value: { text: "Another file." } } }],
      });
      expect(activity.read).toHaveBeenCalledTimes(1);
    });

    it("leaves an open document's namesake on demand and sends a reattached file only once", async () => {
      const fileText = vi.fn((name: string) => (name === "note.md" ? "Old version." : "Uploaded notes."));
      const model = scripted([{ text: "Done." }]);
      await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "Compare note.md and new.txt.", {
        attached: [{ file: "new.txt" }],
        attachmentNames: ["note.md", "new.txt"],
        fileText,
      });
      const [call] = model.doStreamCalls;
      expect(call.tools?.map((tool) => tool.name)).toContain("read_chat_attachment");
      expect(fileText.mock.calls).toEqual([["new.txt"]]);
      expect(JSON.stringify(call.prompt)).not.toContain("Old version.");
      expect(JSON.stringify(call.prompt).split("Uploaded notes.")).toHaveLength(2);
    });

    function attachmentResults(model: MockLanguageModelV4) {
      return model.doStreamCalls.slice(1).map(({ prompt }) => {
        const last = prompt.at(-1);
        const part = last?.role === "tool" ? last.content[0] : undefined;
        return part?.type === "tool-result" && part.output.type === "json" ? part.output.value : undefined;
      });
    }

    it("rereads a thread attachment and shows the passage again if its text or continuation changes", async () => {
      const name = "dates.txt";
      const first = "a".repeat(1_024);
      const changed = "b".repeat(1_024);
      let body = first;
      const read = { toolCall: { name: "read_chat_attachment", input: { name, length: first.length } } };
      const fromStart = { toolCall: { ...read.toolCall, input: { ...read.toolCall.input, offset: 0 } } };
      const replace = (text: string) => ({
        ...fromStart,
        before: async () => {
          body = text;
        },
      });
      const model = scripted([
        read,
        fromStart,
        replace(`${first}More`),
        replace(`${changed}More`),
        read,
        { text: "Done." },
      ]);
      const activity = trackActivity();
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Check the dates.", {
        attachmentNames: [name],
        fileText: () => body,
        activity,
      });
      const reference = expect.stringMatching(/same text/i);
      expect(attachmentResults(model)).toEqual([
        { offset: 0, text: first },
        { offset: 0, text: reference },
        { offset: 0, text: first, next: first.length },
        { offset: 0, text: changed, next: first.length },
        { offset: 0, text: reference, next: first.length },
      ]);
      expect(activity.read).toHaveBeenCalledTimes(5);
    });

    it.each([
      { name: "guide.md", title: "Café Rates", anchor: "café-rates", prefix: "" },
      { name: "terms.pdf 2.md", title: "Page 2", anchor: "page-2", prefix: "## Page 1\n\nIntro\n\n" },
    ])("matches a heading, anchor and link to the same passage in $name", async ({ name, title, anchor, prefix }) => {
      const text = `## ${title}\n\n${"a".repeat(2_100)}`;
      const read = (section: string, offset = 0) => ({
        toolCall: { name: "read_chat_attachment", input: { name, section, offset, length: 1_200 } },
      });
      const model = scripted([
        read(title),
        read(anchor),
        read(`${name}#${anchor}`),
        read(`#${anchor}`, 1_200),
        { text: "Done." },
      ]);
      const activity = trackActivity();
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Check the rates.", {
        attachmentNames: [name],
        fileText: () => prefix + text,
        activity,
      });
      const reference = expect.stringMatching(/same text.*for this passage/i);
      expect(attachmentResults(model)).toEqual([
        { offset: 0, text: text.slice(0, 1_200), next: 1_200 },
        { offset: 0, text: reference, next: 1_200 },
        { offset: 0, text: reference, next: 1_200 },
        { offset: 1_200, text: text.slice(1_200) },
      ]);
      expect(activity.read).toHaveBeenCalledTimes(4);
    });

    it.each([
      { source: "file", section: undefined, pattern: /same text.*complete attachment/i },
      { source: "section", section: "#pricing", pattern: /same text.*attachment section/i },
    ])("only refers to the supplied $source on a complete match", async ({ section, pattern }) => {
      const name = "brief.md";
      const original = `## Pricing\n${"a".repeat(1_024)}`;
      const changed = `## Pricing\n${"b".repeat(1_024)}`;
      const prefix = "## Pricing\nSee ";
      let body: string | undefined = original;
      const read = (text: string | undefined, offset = 0) => ({
        toolCall: {
          name: "read_chat_attachment",
          input: { name, section, offset, length: original.length },
        },
        before: async () => {
          body = text;
        },
      });
      const model = scripted([
        read(original),
        read(`${original}More`),
        read(prefix + original, prefix.length),
        read(changed),
        read(original),
        read(undefined),
        { text: "Done." },
      ]);
      const activity = trackActivity();
      await runChatOn(model, spaceRoot, { view: "none" }, [], `Quote ${name}${section ?? ""}.`, {
        attachmentNames: [name, "other.md"],
        fileText: (file) => (file === name ? body : "Other content."),
        activity,
      });
      const reference = expect.stringMatching(pattern);
      expect(attachmentResults(model).slice(0, 5)).toEqual([
        { offset: 0, text: reference },
        { offset: 0, text: original, next: original.length },
        { offset: prefix.length, text: original },
        { offset: 0, text: changed },
        { offset: 0, text: reference },
      ]);
      expect(model.doStreamCalls.at(-1)?.prompt.at(-1)).toMatchObject({
        content: [{ output: { type: "error-text", value: expect.stringContaining("No readable attachment") } }],
      });
      expect(activity.read).toHaveBeenCalledTimes(5);
    });

    it("keeps identical text from another file or a section distinct from a supplied file", async () => {
      const text = `## !!!\n${"a".repeat(1_024)}`;
      const read = (name: string, section?: string) => ({
        toolCall: { name: "read_chat_attachment", input: { name, section } },
      });
      const model = scripted([read("other.md"), read("brief.md", "!!!"), read("brief.md", ""), { text: "Done." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Quote brief.md.", {
        attachmentNames: ["brief.md", "other.md"],
        fileText: () => text,
      });
      expect(attachmentResults(model)).toEqual([
        { offset: 0, text },
        { offset: 0, text },
        { offset: 0, text: expect.stringMatching(/same text.*complete attachment/i) },
      ]);
    });

    it("distinguishes identical sections by attachment name and anchor", async () => {
      const text = `## Pricing\n${"a".repeat(1_024)}`;
      const read = (name: string, section: string) => ({
        toolCall: { name: "read_chat_attachment", input: { name, section } },
      });
      const model = scripted([
        read("brief.md", "pricing"),
        read("other.md", "pricing-1"),
        read("brief.md", "pricing-1"),
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Quote brief.md#pricing-1.", {
        attachmentNames: ["brief.md", "other.md"],
        fileText: () => `${text}\n\n${text}`,
      });
      expect(attachmentResults(model)).toEqual([
        { offset: 0, text },
        { offset: 0, text },
        { offset: 0, text: expect.stringMatching(/same text.*attachment section/i) },
      ]);
    });

    it("refers to sections already covered by a whole attachment or a parent in the prompt", async () => {
      const fees = `### Fees\n${"The price includes tax. ".repeat(50).trim()}`;
      const body = `## Intro\n${fees}\n\n## Pricing\n${fees}\n\n## Terms\n${fees}`;
      const read = (name: string, section: string) => ({
        toolCall: { name: "read_chat_attachment", input: { name, section } },
      });
      const model = scripted([
        read("brief.md", "Fees"),
        read("brief.md", "#fees-1"),
        read("brief.md", "fees-2"),
        read("full.md", "Fees"),
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Compare brief.md#pricing and full.md.", {
        attachmentNames: ["brief.md", "full.md"],
        fileText: () => body,
      });
      expect(attachmentResults(model)).toEqual([
        { offset: 0, text: fees },
        { offset: 0, text: expect.stringMatching(/same text.*#pricing/i) },
        { offset: 0, text: fees },
        { offset: 0, text: expect.stringMatching(/same text.*complete attachment/i) },
      ]);
    });

    it("keeps a subsection reference short and returns the passage again if it changes", async () => {
      const name = "brief.md";
      const parent = "qwtixjvkz".repeat(100);
      const original = `### Fees\n${"a".repeat(1_100)}`;
      const changed = `### Fees\n${"b".repeat(1_100)}`;
      let fees = original;
      const toolCall = { name: "read_chat_attachment", input: { name, section: "Fees" } };
      const model = scripted([
        { toolCall },
        {
          toolCall,
          before: async () => {
            fees = changed;
          },
        },
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], `Quote ${name}#${parent}.`, {
        attachmentNames: [name],
        fileText: () => `## ${parent}\n${fees}`,
      });
      expect(attachmentResults(model)).toEqual([
        { offset: 0, text: expect.stringMatching(/^Same text.{1,100}$/) },
        { offset: 0, text: changed },
      ]);
    });

    it.each([
      ["short section", "pricing", "A pass costs $35."],
      ["short file", undefined, "A pass costs $35."],
      ["section over budget", "pricing", "1,2,3,".repeat(250)],
      ["file over budget", undefined, "1,2,3,".repeat(250)],
    ])("returns the full passage for a %s", async (_, section, body) => {
      const text = `## Pricing\n${body}`;
      const input = { name: "brief.md", section };
      const model = scripted([{ toolCall: { name: "read_chat_attachment", input } }, { text: "Done." }]);
      const request = section ? "Quote brief.md#pricing." : "Quote brief.md.";
      await runChatOn(model, spaceRoot, { view: "none" }, [], request, {
        attachmentNames: [input.name, "other.md"],
        fileText: () => text,
      });
      expect(attachmentResults(model)).toEqual([{ offset: 0, text }]);
    });

    it("lets the model read past a PDF's initial cut by the snapshot's exact name", async () => {
      const name = "terms.pdf 2.md";
      const snapshot = `## Page 1\n\n${"x".repeat(ATTACHED_TEXT_CHARS)}\n\n## Page 2\n\nLast clause`;
      const model = scripted([
        { toolCall: { name: "read_chat_attachment", input: { name, section: "Page 2" } } },
        { text: "Seen." },
      ]);
      const reply = await runChatOn(model, spaceRoot, { view: "none" }, [], "How does it end?", {
        attached: [{ path: "docs/terms.pdf", text: name }],
        attachmentNames: [name],
        fileText: (file) => (file === name ? snapshot : undefined),
      });
      const prompt = model.doStreamCalls[0].prompt.at(-1)?.content;
      expect(prompt).toEqual([
        { type: "text", text: expect.stringContaining(`name "${name}" and offset ${ATTACHED_TEXT_CHARS}`) },
      ]);
      expect(JSON.stringify(prompt)).not.toContain("Last clause");
      expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [{ output: { type: "json", value: { offset: 0, text: "## Page 2\n\nLast clause" } } }],
      });
      expect(reply.usage).toEqual({ input: 2, output: 2 });
    });

    // A fake processor names what it made in its bytes, so the test reads
    // which picture each part is.
    const named = (text: string) => ({ mediaType: "image/png" as const, data: new TextEncoder().encode(text) });
    const fakeProcessor: ImageProcessor = {
      crop: async (_picture, box) => named(`crop ${box.join(" ")}`),
      markBoxes: async (_picture, boxes, longest) =>
        named(`marked ${boxes.map((each) => each.name).join(" ")} ${longest}`),
      fit: async (_picture, longest) => named(`fit ${longest}`),
      convert: async (_picture, mediaType) => ({ ...named("converted"), mediaType }),
      flatten: async () => named("flattened"),
      readPixels: () => Promise.reject(new Error("not asked for")),
      writePng: () => Promise.reject(new Error("not asked for")),
    };
    const partsOf = (model: ReturnType<typeof scripted>) =>
      ((model.doStreamCalls[0].prompt.at(-1)?.content ?? []) as Array<{ text?: string; data?: { data: Uint8Array } }>)
        .slice(1)
        .map((part) => part.text ?? new TextDecoder().decode(part.data?.data));

    it("hands the model a picture's regions drawn and named on a copy, then each cut out whole", async () => {
      installImageProcessor(fakeProcessor);
      try {
        await writeFile(path.join(spaceRoot, "frame.png"), PNG);
        const kept = {
          names: ["photo.png"],
          read: async (name: string) =>
            name === "photo.png" ? { mediaType: "image/png" as const, data: PNG } : undefined,
        };
        const model = scripted([{ text: "Seen." }]);
        await runChatOn(model, spaceRoot, { view: "none" }, [], "compare @red_car and @red_car_2", {
          chatImages: kept,
          attached: [
            {
              path: "frame.png",
              regions: [{ label: "Red car", box: [0.5, 0.5, 0.25, 0.25] }, { box: [0, 0, 0.1, 0.1] }],
            },
            { file: "photo.png", regions: [{ label: "red car!", box: [0.2, 0.2, 0.5, 0.5] }] },
          ],
        });
        expect(partsOf(model)).toEqual([
          "The user attached the image `frame.png`, @image_1 in the message. Its link is [[frame.png]]. The " +
            "regions the user selected, @red_car, @region_2, are drawn on it, each named under its box:",
          "marked @red_car @region_2 1568",
          "@red_car, cut from it at full resolution:",
          "crop 0.5 0.5 0.25 0.25",
          "@region_2, cut from it at full resolution:",
          "crop 0 0 0.1 0.1",
          'The image "photo.png" the user added to this thread, @image_2 in the message: The regions the user ' +
            "selected, @red_car_2, are drawn on it, each named under its box:",
          "marked @red_car_2 1568",
          "@red_car_2, cut from it at full resolution:",
          "crop 0.2 0.2 0.5 0.5",
        ]);
      } finally {
        installImageProcessor(createSharpImageProcessor());
      }
    });

    it("hands the model a picture larger than any model reads shrunk to fit", async () => {
      installImageProcessor(fakeProcessor);
      try {
        await writeFile(path.join(spaceRoot, "wide.png"), largePng(3000, 1000));
        const kept = {
          names: ["wide.png"],
          read: async (name: string) =>
            name === "wide.png" ? { mediaType: "image/png" as const, data: largePng(3000, 1000) } : undefined,
        };
        const model = scripted([{ text: "Seen." }]);
        await runChatOn(model, spaceRoot, { view: "none" }, [], "what are these", {
          chatImages: kept,
          attached: [{ path: "wide.png" }, { file: "wide.png" }],
        });
        expect(partsOf(model).filter((part) => !part.startsWith("The "))).toEqual(["fit 2576", "fit 2576"]);
      } finally {
        installImageProcessor(createSharpImageProcessor());
      }
    });

    it("hands the model the picture as it is, its regions in words, when it can't be worked on", async () => {
      installImageProcessor({ ...fakeProcessor, crop: async () => Promise.reject(new Error("no library")) });
      try {
        await writeFile(path.join(spaceRoot, "frame.png"), PNG);
        const model = scripted([{ text: "Seen." }]);
        await runChatOn(model, spaceRoot, { view: "none" }, [], "what is @car", {
          attached: [{ path: "frame.png", regions: [{ label: "Car", box: [0.5, 0.5, 0.25, 0.25] }] }],
        });
        const parts = partsOf(model);
        expect(parts[0]).toBe(
          "The user attached the image `frame.png`, @image_1 in the message. Its link is [[frame.png]]. The " +
            "user selected regions on it: @car [0.500, 0.500, 0.250, 0.250]. Each box is [x, y, width, height] " +
            "in fractions of the picture's width and height from its top left corner.",
        );
        expect(parts).toHaveLength(2);
      } finally {
        installImageProcessor(createSharpImageProcessor());
      }
    });

    it("hands over no private document, and says what a thread no longer keeps", async () => {
      await writeFile(path.join(spaceRoot, "secret.md"), "---\nvisibility: private\n---\nThe vault code.\n");
      const model = scripted([{ text: "Ok." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "read these", {
        attached: [{ path: "secret.md" }, { file: "gone.md" }, { file: "gone.png" }],
      });
      const text = JSON.stringify(model.doStreamCalls[0].prompt.at(-1)?.content);
      expect(text).not.toContain("vault code");
      expect(text).toContain("There's no file at secret.md");
      expect(text).toContain(`(The user added \\"gone.md\\", which this thread doesn't keep.)`);
      expect(text).toContain(
        `(The user added the image \\"gone.png\\", @image_1 in the message, which this thread doesn't keep.)`,
      );
    });
  });

  // A canvas reaches the model as its flattened image, drawn only from
  // images the assistant may see, whether the user attached it or has it on
  // screen; its file, which lists its layers, is read as any file is.
  describe("a canvas", () => {
    const CANVAS = "art/poster.canvas.html";
    let canvasPath: string;
    let configDir: string;
    let canvasPictures: ReturnType<typeof createDiskCanvasPictureStore>;
    const solid = (background: string) =>
      sharp({ create: { width: 4, height: 4, channels: 4, background } })
        .png()
        .toBuffer();
    const poster = (layers: { name: string; src: string }[], metadata?: MetadataEntry[]) =>
      newCanvasHtml(
        {
          name: "Poster",
          width: 4,
          height: 4,
          metadata,
          layers: layers.map((layer) => ({ ...layer, x: 0, y: 0, opacity: 1 })),
        },
        CANVAS,
      );
    const open = (): EditorContext => ({ view: "canvas", filePath: canvasPath });
    const system = (model: MockLanguageModelV4) => String(model.doStreamCalls[0].prompt[0].content);
    const look = () =>
      scripted([{ toolCall: { name: "look_at_image", input: { path: CANVAS } } }, { text: "A red square." }]);

    beforeEach(async () => {
      configDir = isolateConfig();
      canvasPictures = createDiskCanvasPictureStore(tempDir("pragma-chat-canvas-pictures-"));
      await mkdir(path.join(spaceRoot, "art"));
      await writeFile(path.join(spaceRoot, "art", "sun.png"), await solid("#ff0000"));
      canvasPath = path.join(spaceRoot, "art", "poster.canvas.html");
      await writeFile(canvasPath, poster([{ name: "Sun", src: "sun.png" }]));
    });

    it("names an open canvas, offers its picture, and takes a checked change to it", async () => {
      const model = scripted([{ text: "ok" }]);
      await runChatOn(model, spaceRoot, open(), [], "hi", { canvasPictures });

      expect(offeredTools(model)).toContain("look_at_image");
      expect(offeredTools(model)).not.toContain("edit_current_document");
      expect(system(model)).toContain(`the canvas \`${CANVAS}\` open in its editor`);
      expect(system(model)).toContain("Its file lists its layers, which read_space_file reads.");
      expect(system(model)).toContain("call look_at_image for its flattened image");
      expect(system(model)).toContain("the change is drawn on the user's canvas, for them to accept or reject whole");

      const viewing = scripted([{ text: "ok" }]);
      await runChatOn(viewing, spaceRoot, open(), [], "hi", { mode: "viewing", canvasPictures });
      expect(system(viewing)).toContain("It can't be changed from chat while it's open");

      const editing = scripted([
        { toolCall: { name: "read_space_file", input: { path: CANVAS } } },
        { toolCall: { name: "propose_edit_file", input: { path: CANVAS, newContent: "<p>gone</p>" } } },
        {
          toolCall: {
            name: "propose_edits",
            input: { path: CANVAS, changes: [{ find: 'data-name="Sun"', replace: 'data-name="Sun" data-x="2"' }] },
          },
        },
        { text: "Done." },
      ]);
      const edited = await runChatOn(editing, spaceRoot, open(), [], "move it", { mode: "editing", canvasPictures });
      expect(JSON.stringify(editing.doStreamCalls[2].prompt.at(-1))).toContain("isn't a canvas Pragma can read");
      expect(edited.changes).toMatchObject([{ kind: "edit", path: CANVAS }]);
      const [change] = edited.changes ?? [];
      expect(change.kind === "edit" && change.newContent).toContain("left: 2px");
    });

    it("shows an open canvas as its flattened image", async () => {
      const model = look();
      const result = await runChatOn(model, spaceRoot, open(), [], "what is it?", {
        imagesInToolResults: true,
        canvasPictures,
      });

      const shown = JSON.parse(JSON.stringify(model.doStreamCalls[1].prompt.at(-1))).content[0].output.value;
      expect(shown[0]).toEqual({ type: "text", text: `The canvas \`${CANVAS}\`:` });
      expect(shown[1]).toMatchObject({ type: "file", mediaType: "image/png" });
      const output = model.doStreamCalls[1].prompt.at(-1);
      const part = output?.role === "tool" ? output.content[0] : undefined;
      const file = part?.type === "tool-result" && part.output.type === "content" ? part.output.value[1] : undefined;
      const data = file?.type === "file" && file.data.type === "data" ? file.data.data : undefined;
      const { data: pixels, info } = await sharp(data as Uint8Array)
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([4, 4]);
      expect([...pixels.subarray(0, 3)]).toEqual([255, 0, 0]);
      expect(result.lookedAt).toEqual([CANVAS]);
    });

    it("counts a selected canvas as on screen, and names one in a gallery", async () => {
      const selected = scripted([{ text: "ok" }]);
      await runChatOn(selected, spaceRoot, { view: "none" }, [], "hi", {
        selected: { filePath: canvasPath, path: CANVAS, previewing: false },
        canvasPictures,
      });
      expect(offeredTools(selected)).toContain("look_at_image");
      expect(system(selected)).toContain(`The user has selected the canvas \`${CANVAS}\`.`);

      const gallery = scripted([
        { toolCall: { name: "look_at_gallery", input: {} } },
        { toolCall: { name: "look_at_image", input: { path: CANVAS } } },
        { text: "A red square." },
      ]);
      const looked = await runChatOn(
        gallery,
        spaceRoot,
        { view: "folder", dirPath: path.join(spaceRoot, "art") },
        [],
        "what's here?",
        { thumbnails: memoryThumbnails(), canvasPictures },
      );
      expect(JSON.stringify(gallery.doStreamCalls[1].prompt.at(-1))).toContain(
        `\`${CANVAS}\`: a canvas, not seen here; look_at_image sees its flattened image.`,
      );
      expect(looked.lookedAt).toEqual([CANVAS]);
    });

    it("refuses its picture when a layer draws from a library the assistant can't see", async () => {
      const shelf = tempDir("pragma-chat-shelf-");
      await writeFile(path.join(shelf, "moon.png"), await solid("#0000ff"));
      giveSpaceLibraries(configDir, spaceRoot, [{ id: "shelf", label: "Shelf", path: shelf, access: "read-only" }]);
      await writeFile(
        canvasPath,
        poster([
          { name: "Moon", src: "lib:shelf/moon.png" },
          { name: "Sun", src: "sun.png" },
        ]),
      );

      const looking = look();
      const result = await runChatOn(looking, spaceRoot, open(), [], "what is it?", { canvasPictures });
      expect(JSON.stringify(looking.doStreamCalls[1].prompt.at(-1))).toContain(
        `The canvas \`${CANVAS}\` can't be shown: its layer \\"Moon\\" draws from a library the assistant can't see.`,
      );
      expect(result.lookedAt).toBeUndefined();

      giveSpaceLibraries(configDir, spaceRoot, [
        { id: "shelf", label: "Shelf", path: shelf, access: "read-only", assistant: "read-only" },
      ]);
      const allowed = look();
      expect((await runChatOn(allowed, spaceRoot, open(), [], "and now?", { canvasPictures })).lookedAt).toEqual([
        CANVAS,
      ]);
    });

    it("sends an attached canvas as its picture and its path, regions and all", async () => {
      const model = scripted([{ text: "Seen." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "what is @sun", {
        attached: [{ path: CANVAS, regions: [{ label: "Sun", box: [0, 0, 0.5, 0.5] }] }],
        canvasPictures,
      });

      const content = model.doStreamCalls[0].prompt.at(-1)?.content as Array<{ type: string; text?: string }>;
      const texts = content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []));
      expect(texts[1]).toBe(
        `The user attached the canvas \`${CANVAS}\`, @image_1 in the message, as its flattened image. Its link ` +
          "is [[art/poster.canvas.html]]. Its file lists its layers, which read_space_file reads. The regions the " +
          "user selected, @sun, are drawn on it, each named under its box:",
      );
      expect(texts[2]).toBe("@sun, cut from it at full resolution:");
      expect(content.filter((part) => part.type === "file")).toHaveLength(2);
    });

    it("says why an attached canvas can't be shown, never showing a private one", async () => {
      await writeFile(
        canvasPath,
        poster([{ name: "Sun", src: "sun.png" }], [{ key: "visibility", values: ["private"] }]),
      );
      const model = scripted([{ text: "Ok." }]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "look", {
        attached: [{ path: CANVAS }],
        canvasPictures,
      });

      const content = model.doStreamCalls[0].prompt.at(-1)?.content as Array<{ type: string; text?: string }>;
      expect(content.map((part) => part.type)).toEqual(["text"]);
      expect(content[0].text).toContain(
        `(The user attached the canvas \`${CANVAS}\`, @image_1 in the message, which can't be shown: This ` +
          "document is marked `visibility: private` and can't be read this way.)",
      );
    });
  });

  describe("a turn that changes several files", () => {
    const call = (name: string, input: object) => ({ toolCall: { name, input } });
    const create = (parentPath: string, name: string, type = "file", content?: string) =>
      call("propose_create_document", { parentPath, name, type, ...(content !== undefined && { content }) });

    it("reports successful tool calls before the reply, excluding attachments and replacement proposals", async () => {
      await mkdir(path.join(spaceRoot, "empty"));
      await writeFile(notePath, "# Scene\n\n## Draft\nA room.\n");
      const activity = trackActivity();
      const model = scripted([
        call("list_space_files", { folder: "missing" }),
        call("list_space_files", { folder: "empty" }),
        call("list_space_files", {}),
        call("read_space_file", { path: "secret.md" }),
        call("read_space_file", { path: "note.md", section: "missing" }),
        call("read_space_file", { path: "note.md", section: "Draft" }),
        call("read_space_file", { path: "note.md" }),
        call("read_current_document", { startLine: 100 }),
        call("read_current_document", { startLine: 1, endLine: 1 }),
        call("read_current_document", {}),
        call("edit_current_document", { newContent: "# Revised" }),
        create("", "note.md"),
        create("", "jon.md"),
        create("", "Jon.md"),
        {
          text: "Done.",
          before: async () => {
            expect(activity.listed).toHaveBeenCalledTimes(2);
            expect(activity.read).toHaveBeenCalledTimes(4);
            expect(activity.staged.mock.calls).toEqual([[1], [2]]);
          },
        },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "revise", {
        activity,
        attached: [{ path: "note.md" }, { path: "empty", folder: true }],
      });
      expect(result.reply).toBe("Done.");
    });

    it("hands back every change, a file's new folders made with it", async () => {
      await writeFile(path.join(spaceRoot, "outline.md"), "# Outline\n", "utf8");
      const model = scripted([
        create("cast/leads", "mara.md", "file", "# Mara\n"),
        create("", "props", "directory"),
        create("props", "list.md", "file", "# Props\n"),
        create("", "jon.md", "file", "# Jon\n"),
        call("read_space_file", { path: "outline.md" }),
        call("propose_edit_file", { path: "outline.md", newContent: "# Outline\n\n[[cast/leads/mara]]\n" }),
        { text: "Proposed the sheets and the link." },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make the sheets");

      expect(result.changes?.map((change) => (change.kind === "create" ? change.name : change.path))).toEqual([
        "mara.md",
        "props",
        "list.md",
        "jon.md",
        "outline.md",
      ]);
      expect(toolOutput(model, 1)).toBe("Proposed `cast/leads/mara.md`.");
      // A file in a folder proposed this turn needs the folder.
      expect(result.changes?.map((change) => change.needs)).toEqual([undefined, undefined, [1], undefined, undefined]);
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("call the tool once for each");
    });

    it("keeps one change to a path, the later in the earlier's place", async () => {
      const model = scripted([
        create("", "mara.md", "file", "# Mara\n"),
        create("", "jon.md", "file", "# Jon\n"),
        create("", "Mara.md", "file", "# Mara, again\n"),
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make the sheets");

      expect(result.changes).toMatchObject([
        { kind: "create", name: "Mara.md", content: "# Mara, again\n" },
        { kind: "create", name: "jon.md" },
      ]);
      expect(toolOutput(model, 3)).toBe(
        "Proposed `Mara.md`. It takes the place of your earlier proposal for that path.",
      );
    });

    it("gives a file it's creating the text an edit to it gives", async () => {
      const model = scripted([
        create("", "mara.md", "file", "# Mara\n"),
        call("propose_edit_file", { path: "mara.md", newContent: "# Mara\n\nA climber.\n" }),
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make the sheet");

      expect(result.changes).toEqual([
        { kind: "create", parentPath: "", name: "mara.md", type: "file", content: "# Mara\n\nA climber.\n" },
      ]);
    });

    const change = (file: string, find: string, replace: string) =>
      call("propose_edits", { path: file, changes: [{ find, replace }] });

    // The user's save between the two edits isn't in the first one's text, so
    // the later read's revision would let the write undo it.
    it("adds a small edit to the earlier one, on the read that one was based on", async () => {
      const other = path.join(spaceRoot, "other.md");
      await writeFile(other, "One “two” three.\n", "utf8");
      const model = scripted([
        change("other.md", "One", "1"),
        call("read_space_file", { path: "other.md" }),
        change("other.md", "One", "1"),
        {
          before: () => writeFile(other, "One “two” three.\nTyped meanwhile.\n", "utf8"),
          ...call("read_space_file", { path: "other.md" }),
        },
        change("other.md", '"two" three', '"two" 3'),
        change("other.md", "One", "Uno"),
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "use digits");

      const before = "One “two” three.\n";
      expect(result.changes).toEqual([
        { kind: "edit", path: "other.md", before, newContent: "1 “two” 3.\n", revision: revisionOf(before) },
      ]);
      expect(toolOutput(model, 1)).toContain("read `other.md` whole first");
      expect(toolOutput(model, 3)).toBe("Proposed the edit to `other.md`.");
      expect(toolOutput(model, 5)).toBe("Proposed the edit to `other.md`. It adds to your earlier edit to that file.");
      expect(toolOutput(model, 6)).toBe(
        "The passage to find isn't in the document. Nothing changed. Copy it exactly, punctuation, spacing and line " +
          "breaks included. Changes are made in the text your earlier change gives this file, not in the file as " +
          "you read it.",
      );
    });

    it("replaces small edits with a whole new text", async () => {
      await writeFile(path.join(spaceRoot, "other.md"), "One.\n", "utf8");
      const model = scripted([
        call("read_space_file", { path: "other.md" }),
        change("other.md", "One", "1"),
        call("propose_edit_file", { path: "other.md", newContent: "Two.\n" }),
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "rewrite it");

      expect(result.changes).toMatchObject([{ before: "One.\n", newContent: "Two.\n" }]);
      expect(toolOutput(model, 3)).toContain("It takes the place of your earlier edit to that file.");
    });

    it.each(["suggesting", "editing"] as const)("changes parts of the open document in %s", async (mode) => {
      const model = scripted([
        call("read_current_document", { startLine: 1, endLine: 1 }),
        change("note.md", "Draft", "Draft 2"),
        call("read_current_document", {}),
        change("note.md", "Draft", "Draft 2"),
        change("note.md", "Draft 2\n", "Draft 2\n\nMore.\n"),
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "go on", { mode });

      const before = "# Draft\n";
      expect(result.changes).toEqual([
        { kind: "edit", path: "note.md", before, newContent: "# Draft 2\n\nMore.\n", revision: revisionOf(before) },
      ]);
      expect(toolOutput(model, 2)).toContain("read `note.md` whole first");
      expect(toolOutput(model, 4)).toBe(
        mode === "editing" ? "Written to `note.md`; the user can undo it." : "Proposed the edit to `note.md`.",
      );
      expect(await readFile(notePath, "utf8")).toBe(before);
    });

    it("keeps a private open document from an edit to its parts", async () => {
      const model = scripted([
        call("read_space_file", { path: "secret.md" }),
        change("secret.md", "hidden", "shown"),
        { text: "ok" },
      ]);
      const secret: EditorContext = { view: "document", filePath: path.join(spaceRoot, "secret.md") };

      const result = await runChatOn(model, spaceRoot, secret, [], "show it");

      expect(result.changes).toBeUndefined();
      expect(toolOutput(model, 2)).toContain("read `secret.md` whole first");
    });

    it("changes parts of a file it's creating, with no read", async () => {
      const model = scripted([
        create("", "mara.md", "file", "# Mara\n"),
        change("mara.md", "# Mara\n", "# Mara\n\nA climber.\n"),
        change("mara.md", "sailor", "diver"),
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make the sheet");

      expect(result.changes).toMatchObject([{ kind: "create", content: "# Mara\n\nA climber.\n" }]);
      expect(toolOutput(model, 2)).toBe("Proposed `mara.md` with these changes to what you gave it before.");
      expect(toolOutput(model, 3)).toContain("isn't in the document. Nothing changed.");
    });

    it("names a new file as the create route will, and refuses one it would refuse", async () => {
      await writeFile(path.join(spaceRoot, "jon.md"), "# Jon\n", "utf8");
      await mkdir(path.join(spaceRoot, "Kits"));
      const model = scripted([
        create("", "Mara"),
        create("", "JON.md"),
        create("", "a:b.md"),
        create("kits/a", "x.md"),
        create("note.md", "x.md"),
        create("note.md/sub", "x.md"),
        create("kits", "y.md"),
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make the sheets");

      // A folder there in another case is named as it is, since the create
      // route refuses any other spelling.
      expect(result.changes).toEqual([
        { kind: "create", parentPath: "", name: "Mara.md", type: "file" },
        { kind: "create", parentPath: "Kits", name: "y.md", type: "file" },
      ]);
      expect(toolOutput(model, 7)).toContain("Proposed `Kits/y.md`.");
      expect(toolOutput(model, 2)).toBe(
        "Nothing was proposed: `jon.md` already exists. To change it, use propose_edits or propose_edit_file.",
      );
      expect(toolOutput(model, 3)).toBe(
        "Nothing was proposed: A name can't contain < > : \" | ? * or control characters.",
      );
      expect(toolOutput(model, 4)).toBe(
        "Nothing was proposed: `Kits` is already there, spelled that way: put the entry in it.",
      );
      expect(toolOutput(model, 5)).toBe("Nothing was proposed: `note.md` is a file, not a folder.");
      // Windows finds nothing under a file where other systems fail to look.
      expect(toolOutput(model, 6)).toMatch(
        /^Nothing was proposed: (there's no folder at note\.md\/sub in the space|`note\.md` is a file, not a folder)\.$/,
      );
    });

    // A Flow, Table or Applet is checked against the turn's other proposals
    // before the space, and is written after the ones it names.
    describe("and the files they name", () => {
      const at = { x: 0, y: 0 };
      const table = (...columns: string[]) =>
        serializeTableFile({
          version: "1.0",
          columns: columns.map((id) => ({ id, type: "text", label: id })),
          rows: [],
        });
      const usingTable = (tablePath: string) =>
        serializeFlowFile({
          version: "1.0",
          graph: { nodes: [{ id: "add", type: "makeObject", position: at, config: { tablePath } }], edges: [] },
        });
      const applet = (manifest: object) =>
        `<!DOCTYPE html><html><head><script type="application/json" data-role="manifest">${JSON.stringify(manifest)}</script></head><body></body></html>\n`;
      const named = (result: ChatResponse) =>
        (result.changes ?? []).map((change) => (change.kind === "create" ? change.name : change.path));
      const columnsOf = (result: ChatResponse, name: string) => {
        const change = result.changes?.find((candidate) => candidate.kind === "create" && candidate.name === name);
        const text = change?.kind === "create" ? (change.content ?? "") : "";
        return parseFlowFile(text)?.graph.nodes.find((node) => node.id === "add")?.config.columns;
      };

      it("checks a Flow against the Table proposed before it, and refuses one proposed before its Table", async () => {
        const model = scripted([
          create("", "story.flow.html", "file", usingTable("crew.table.html")),
          create("", "crew.table.html", "file", table("name")),
          create("", "story.flow.html", "file", usingTable("crew.table.html")),
          { text: "ok" },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make the crew list");

        expect(toolOutput(model, 1)).toContain('"crew.table.html" isn\'t there.');
        expect(named(result)).toEqual(["crew.table.html", "story.flow.html"]);
        expect(columnsOf(result, "story.flow.html")).toEqual([{ id: "name", type: "text", label: "name" }]);
      });

      it("fills a Flow in again when a Table it names changes, and writes the Table first", async () => {
        await writeFile(path.join(spaceRoot, "cast.table.html"), table("name"), "utf8");
        const model = scripted([
          create("", "story.flow.html", "file", usingTable("cast.table.html")),
          call("read_space_file", { path: "cast.table.html" }),
          call("propose_edit_file", { path: "cast.table.html", newContent: table("name", "role") }),
          { text: "ok" },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "add a role column");

        expect(named(result)).toEqual(["cast.table.html", "story.flow.html"]);
        expect(result.changes?.map((change) => change.needs)).toEqual([undefined, [0]]);
        expect(columnsOf(result, "story.flow.html")).toEqual([
          { id: "name", type: "text", label: "name" },
          { id: "role", type: "text", label: "role" },
        ]);
      });

      it("withdraws a Flow a later change leaves with problems, and tells the model why", async () => {
        const dials = (port: string) => applet({ ports: { outputs: [{ id: port, type: "text" }] } });
        const story = serializeFlowFile({
          version: "1.0",
          graph: {
            nodes: [
              { id: "dials", type: "applet", position: at, config: { appletPath: "dials.applet.html" } },
              { id: "s", type: "showText", position: at, config: {} },
            ],
            edges: [{ id: "e", source: "dials", sourcePort: "direction", target: "s", targetPort: "text" }],
          },
        });
        const model = scripted([
          create("", "dials.applet.html", "file", dials("direction")),
          create("", "story.flow.html", "file", story),
          create("", "dials.applet.html", "file", dials("mood")),
          { text: "ok" },
        ]);

        const activity = trackActivity();
        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "make the dials", { activity });

        expect(activity.staged.mock.calls).toEqual([[1], [2], [1]]);
        expect(toolOutput(model, 2)).not.toContain("withdrawn");
        expect(named(result)).toEqual(["dials.applet.html"]);
        expect(toolOutput(model, 3)).toContain(
          "\n\nYour proposal for `story.flow.html` was withdrawn: this leaves it with problems. Fix them, then propose it again.\n- ",
        );
        expect(toolOutput(model, 3)).toContain('a wire comes out of "direction", a pin it doesn\'t have.');
      });

      it("writes an edited import before the Applet that imports it", async () => {
        await writeFile(path.join(spaceRoot, "helper.js"), "export const tone = 2;\n", "utf8");
        const model = scripted([
          create("", "dials.applet.html", "file", applet({ imports: { helper: "helper.js" } })),
          call("read_space_file", { path: "helper.js" }),
          call("propose_edit_file", { path: "helper.js", newContent: "export const tone = 3;\n" }),
          { text: "ok" },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "turn the tone up");

        expect(named(result)).toEqual(["helper.js", "dials.applet.html"]);
      });
    });

    describe("from a folder's thread", () => {
      const scope = { scope: "projects/mara" };
      const marks = (result: ChatResponse) =>
        result.changes?.map((change) => [change.kind === "create" ? change.name : change.path, change.outside]);
      const KAI_RULES = '---\npragma: ""\n---\n\nKai rules.\n';

      beforeEach(async () => {
        await mkdir(path.join(spaceRoot, "projects", "mara", "notes"), { recursive: true });
        await mkdir(path.join(spaceRoot, "projects", "kai", "drafts"), { recursive: true });
        await writeFile(path.join(spaceRoot, "projects", "mara", "outline.md"), "# Mara\n", "utf8");
        await writeFile(path.join(spaceRoot, "projects", "kai", "AGENTS.md"), KAI_RULES, "utf8");
        await writeFile(path.join(spaceRoot, "outline.md"), "# Outline\n", "utf8");
      });

      it("marks a change outside its folder with the scope it falls in, a folder or scope inside it included", async () => {
        const model = scripted([
          create("projects/mara", "scene.md", "file", "# Scene\n"),
          create("projects/mara/notes", "a.md"),
          create("projects/mara", "cast", "directory"),
          create("projects/mara/cast", "jon.md"),
          create("projects", "b.md"),
          create("projects/mara/..", "c.md"),
          call("read_space_file", { path: "outline.md" }),
          call("propose_edit_file", { path: "outline.md", newContent: "# Outline\n\nMore.\n" }),
          call("read_space_file", { path: "projects/mara/outline.md" }),
          call("propose_edit_file", { path: "projects/mara/outline.md", newContent: "# Mara\n\nMore.\n" }),
          { text: "ok" },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go", scope);

        expect(marks(result)).toEqual([
          ["scene.md", undefined],
          ["a.md", undefined],
          ["cast", undefined],
          ["jon.md", undefined],
          ["b.md", ""],
          ["outline.md", ""],
          ["projects/mara/outline.md", undefined],
        ]);
        expect(toolOutput(model, 5)).toBe(
          "Proposed `projects/b.md`. It's outside what this thread may change, in the space's own scope, so it " +
            "waits for the user: they may accept it, and may let this thread change the whole space from now on. " +
            "Say so in your reply.",
        );
        // A `..` never passes for a path inside the thread's folder.
        expect(toolOutput(model, 6)).toBe("Nothing was proposed: there's no folder at projects/mara/.. in the space.");
        const system = String(model.doStreamCalls[0].prompt[0].content);
        expect(system).toContain("This thread belongs to the folder `projects/mara`.");
        expect(system).toContain(
          "You can create and change files inside it. You may read the whole space. A change anywhere else in " +
            "the space waits for the user: propose it all the same, rather than asking first, and say in your " +
            "reply that it waits. The user may accept it, and may let this thread change that scope from now on.",
        );
      });

      it("waits in Editing for a change outside its folder, and gives the rules around it once a turn", async () => {
        const model = scripted([
          create("projects/kai/drafts", "x.md", "file", "# X\n"),
          create("projects/kai", "y.md", "file", "# Y\n"),
          create("projects/mara", "z.md", "file", "# Z\n"),
          { text: "ok" },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go", { ...scope, mode: "editing" });

        expect(marks(result)).toEqual([
          ["x.md", "projects/kai"],
          ["y.md", "projects/kai"],
          ["z.md", undefined],
        ]);
        expect(waitReasons(result.changes ?? [], "editing")).toEqual(["outside", "outside", undefined]);
        expect(toolOutput(model, 1)).toContain(
          "Proposed `projects/kai/drafts/x.md`. It's outside what this thread may change, in the scope " +
            "`projects/kai`, so it waits for the user, in Editing too: they may accept it, and may let this " +
            "thread change `projects/kai` from now on. Say so in your reply.\n\nThe folder `projects/kai` gives " +
            "rules of its own (projects/kai/AGENTS.md), which apply inside it and win over the space's where the " +
            "two differ:\n\n",
        );
        expect(toolOutput(model, 1)).toContain("Kai rules.");
        expect(toolOutput(model, 2)).not.toContain("Kai rules.");
        expect(toolOutput(model, 3)).toBe("Created `projects/mara/z.md`; the user can undo it.");
        expect(String(model.doStreamCalls[0].prompt[0].content)).not.toContain("Kai rules.");
      });

      it("works in a folder the user allowed as in its own, the scopes inside it included", async () => {
        const drafts = path.join(spaceRoot, "projects", "kai", "drafts");
        await writeFile(path.join(drafts, "AGENTS.md"), '---\npragma: ""\n---\n', "utf8");
        await writeFile(path.join(drafts, "notes.md"), "# Notes\n", "utf8");
        const model = scripted([
          create("projects/kai/drafts", "x.md", "file", "# X\n"),
          call("read_space_file", { path: "outline.md" }),
          call("propose_edit_file", { path: "outline.md", newContent: "# Outline\n\nMore.\n" }),
          { text: "ok" },
        ]);
        const filePath = path.join(drafts, "notes.md");

        const result = await runChatOn(model, spaceRoot, { view: "document", filePath }, [], "go", {
          ...scope,
          allowed: ["projects/kai"],
          mode: "editing",
        });

        expect(marks(result)).toEqual([
          ["x.md", undefined],
          ["outline.md", ""],
        ]);
        expect(toolOutput(model, 1)).toBe("Created `projects/kai/drafts/x.md`; the user can undo it.");
        expect(offeredTools(model)).toContain("edit_current_document");
        const system = String(model.doStreamCalls[0].prompt[0].content);
        expect(system).toContain("The user let this thread change files in `projects/kai` too.");
        expect(system).toContain("## Operating rules for `projects/kai` (projects/kai/AGENTS.md)");
        expect(system).toContain("Kai rules.");
      });

      it("lets no tool allow a folder", async () => {
        const model = scripted([{ text: "ok" }]);

        await runChatOn(model, spaceRoot, { view: "none" }, [], "hi", { ...scope, mode: "editing" });

        expect(offeredTools(model).filter((name) => /allow|permi|grant/i.test(name))).toEqual([]);
      });

      it("keeps edit_current_document from an open document outside its folder, whose change waits", async () => {
        const model = scripted([
          call("read_current_document", {}),
          call("propose_edit_file", { path: "note.md", newContent: "# Note\n\nMore.\n" }),
          { text: "ok" },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "hi", {
          ...scope,
          mode: "editing",
        });

        expect(offeredTools(model)).toContain("read_current_document");
        expect(offeredTools(model)).not.toContain("edit_current_document");
        expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
          "It's outside what this thread may change, so edit_current_document isn't offered: propose a change to " +
            "it with propose_edits or propose_edit_file, and it waits for the user.",
        );
        expect(marks(result)).toEqual([["note.md", ""]]);
      });

      it("edits an open document inside its folder", async () => {
        const filePath = path.join(spaceRoot, "projects", "mara", "outline.md");
        const model = scripted([{ text: "ok" }]);

        await runChatOn(model, spaceRoot, { view: "document", filePath }, [], "hi", scope);

        expect(offeredTools(model)).toContain("edit_current_document");
      });

      it("leaves the space's own thread free to change any file", async () => {
        const model = scripted([
          call("read_space_file", { path: "outline.md" }),
          call("propose_edit_file", { path: "outline.md", newContent: "# Outline\n\nMore.\n" }),
          { text: "ok" },
        ]);

        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go", { scope: "" });

        expect(result.changes).toMatchObject([{ kind: "edit", path: "outline.md" }]);
        expect(String(model.doStreamCalls[0].prompt[0].content)).not.toContain("This thread belongs to the folder");
      });
    });
  });

  // runChat names the provider, which this loop is never told.
  it("lets a provider's 401 through unchanged", async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new APICallError({ message: "bad key", url: "https://x", requestBodyValues: {}, statusCode: 401 });
      },
    });
    await expect(
      runChatOn(model, spaceRoot, { view: "document", filePath: notePath }, [], "hi"),
    ).rejects.toBeInstanceOf(APICallError);
  });

  // A library reaches the model only as far as the user let the assistant in
  // its Properties. The route keeps a file of one it may not see off screen.
  describe("a library", () => {
    let configDir: string;
    let library: string;
    const NOTE = "lib:footage/day 1/notes.md";
    const give = (assistant: AssistantAccess) =>
      giveSpaceLibraries(configDir, spaceRoot, [
        { id: "footage", label: "Footage", path: library, access: "read-write", assistant },
      ]);
    const openNote = (): EditorContext => ({
      view: "document",
      filePath: path.join(library, "day 1", "notes.md"),
      path: NOTE,
    });

    beforeEach(async () => {
      configDir = isolateConfig();
      library = tempDir("pragma-chat-library-");
      await mkdir(path.join(library, "day 1"));
      await writeFile(path.join(library, "day 1", "notes.md"), "# Day one\nThe tunnel shot.\n");
      await writeFile(path.join(library, "day 1", "tunnel-wide.png"), PNG);
      await writeFile(path.join(library, "secret.md"), "---\nvisibility: private\n---\nhidden\n");
    });

    it("passes a picture added to the thread from it as a card's reference while the assistant may see it", async () => {
      const picture = "lib:footage/day 1/tunnel-wide.png";
      const propose = () =>
        scripted([
          {
            toolCall: { name: "propose_image", input: { prompt: "@image_1 at dusk", references: [{ path: picture }] } },
          },
          { text: "Here." },
        ]);
      give("read-only");
      const seen = await runChatOn(propose(), spaceRoot, { view: "none" }, [], "make it", { addedPictures: [picture] });
      expect(seen.proposedImage?.references).toEqual([{ path: picture, pin: 1 }]);

      give("none");
      const shut = propose();
      const refused = await runChatOn(shut, spaceRoot, { view: "none" }, [], "make it", { addedPictures: [picture] });
      expect(refused.proposedImage).toBeUndefined();
      expect(JSON.stringify(shut.doStreamCalls[1].prompt.at(-1))).toContain(
        "isn't an image the user has on screen or added to this thread.",
      );
    });

    it("in a thread of its own, proposes inside that thread's folder, and past it only as a change that waits", async () => {
      give("read-write");
      await writeFile(path.join(spaceRoot, "outline.md"), "# Outline\n", "utf8");
      const model = scripted([
        {
          toolCall: {
            name: "propose_create_document",
            input: { parentPath: "lib:footage/day 1", name: "b.md", type: "file" },
          },
        },
        {
          toolCall: {
            name: "propose_create_document",
            input: { parentPath: "lib:footage", name: "c.md", type: "file" },
          },
        },
        { toolCall: { name: "read_space_file", input: { path: "outline.md" } } },
        { toolCall: { name: "propose_edit_file", input: { path: "outline.md", newContent: "# Outline\n\nMore.\n" } } },
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go", { scope: "lib:footage/day 1" });

      expect(result.changes).toMatchObject([
        { kind: "create", name: "b.md" },
        { kind: "create", name: "c.md", outside: "lib:footage" },
        { kind: "edit", path: "outline.md", outside: "" },
      ]);
      expect(result.changes?.[0].outside).toBeUndefined();
      expect(toolOutput(model, 2)).toContain("It's outside what this thread may change, in the scope `lib:footage`");
      expect(toolOutput(model, 4)).toContain("It's outside what this thread may change, in the space's own scope");
    });

    it("in a thread of its own, follows its library's rules and each scope's around the thread, after the space's", async () => {
      give("read-only");
      await writeFile(path.join(spaceRoot, "AGENTS.md"), "Space rules.\n", "utf8");
      await writeFile(path.join(library, "AGENTS.md"), "Footage rules.\n", "utf8");
      await writeFile(path.join(library, "day 1", "AGENTS.md"), '---\npragma: ""\n---\n\nDay rules.\n', "utf8");
      const model = scripted([{ text: "ok" }]);

      await runChatOn(model, spaceRoot, { view: "none" }, [], "hi", { scope: "lib:footage/day 1" });

      const system = String(model.doStreamCalls[0].prompt[0].content);
      const order = [
        "Space rules.",
        "## Operating rules for `lib:footage` (lib:footage/AGENTS.md)",
        "Footage rules.",
        "## Operating rules for `lib:footage/day 1` (lib:footage/day 1/AGENTS.md)",
        "Day rules.",
      ].map((text) => system.indexOf(text));
      expect(order).not.toContain(-1);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it("refuses a turn in a thread of its own while its assistant can't see it", async () => {
      give("none");
      await expect(
        runChatOn(scripted([{ text: "ok" }]), spaceRoot, { view: "none" }, [], "hi", { scope: "lib:footage" }),
      ).rejects.toThrow("The assistant can't see this library");
    });

    it("lists each library the space declares, and what the assistant may do there", async () => {
      const closed = tempDir("pragma-chat-library-closed-");
      giveSpaceLibraries(configDir, spaceRoot, [
        {
          id: "footage",
          label: "Footage",
          description: "Raw takes",
          path: library,
          access: "read-write",
          assistant: "read-write",
        },
        { id: "stills", label: "Stills", path: closed, access: "read-write", assistant: "read-only" },
        { id: "closed", label: "Closed", path: closed, access: "read-only" },
      ]);
      const declared = JSON.parse(await readFile(path.join(spaceRoot, "_libraries.json"), "utf8"));
      declared.libraries.push({ id: "elsewhere", label: "Elsewhere" });
      await writeFile(path.join(spaceRoot, "_libraries.json"), JSON.stringify(declared));
      const model = scripted([{ text: "ok" }]);

      await runChatOn(model, spaceRoot, { view: "none" }, [], "which libraries can you read?");

      const system = String(model.doStreamCalls[0].prompt[0].content);
      expect(system).toContain("## Libraries");
      expect(system).toContain('- `lib:footage/` "Footage": Raw takes. You may read it and change its files.');
      expect(system).toContain('- `lib:stills/` "Stills". You may read it, but not change it.');
      expect(system).toContain(
        '- `lib:closed/` "Closed". You may not see it: the user can let you in the library\'s Properties, under Assistant.',
      );
      expect(system).toContain(
        '- `lib:elsewhere/` "Elsewhere". It isn\'t on this computer, so nothing in it can be read.',
      );
      expect(system).toContain("propose_create_document, propose_edits and propose_edit_file take a library's paths");
    });

    it("lists, searches and reads a library it may read, by address, and never a private note in it", async () => {
      give("read-only");
      const model = scripted([
        { toolCall: { name: "read_space_file", input: { path: NOTE } } },
        { toolCall: { name: "list_space_files", input: { folder: "lib:footage/" } } },
        { toolCall: { name: "search_space_files", input: { query: "tunnel", folder: "lib:footage/" } } },
        { toolCall: { name: "read_space_file", input: { path: "lib:footage/secret.md" } } },
        { text: "Done." },
      ]);

      await runChatOn(model, spaceRoot, { view: "none" }, [], "what's in the footage?");

      expect(toolOutput(model, 1)).toBe("# Day one\nThe tunnel shot.\n");
      const listed = toolOutput(model, 2);
      expect(listed).toContain("lib:footage/day 1/");
      expect(listed).toContain("lib:footage/day 1/notes.md");
      expect(listed).toContain("lib:footage/day 1/tunnel-wide.png");
      expect(listed).not.toContain("secret.md");
      const found = toolOutput(model, 3);
      expect(found).toContain("lib:footage/day 1/tunnel-wide.png");
      expect(found).toContain("lib:footage/day 1/notes.md:2");
      expect(toolOutput(model, 4)).toBe("There's no file at lib:footage/secret.md in the space.");
    });

    it("counts a library's visible folders and files and rechecks access on the next page", async () => {
      give("read-only");
      const page = { name: "list_space_files", input: { folder: "lib:footage/", from: 3, inventory: true } };
      const model = scripted([
        { toolCall: page },
        { toolCall: page, before: async () => give("none") },
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, { view: "none" }, [], "Find the shot.");
      expect(toolOutput(model, 1)).toContain("lib:footage/day 1/tunnel-wide.png (link [[lib:footage/");
      expect(toolOutput(model, 1)).not.toMatch(/notes\.md|secret\.md/);
      expect(toolOutput(model, 2)).toBe("There's no folder at lib:footage/ in the space.");
    });

    it("reads nothing of a library it may not see", async () => {
      give("none");
      const model = scripted([{ toolCall: { name: "read_space_file", input: { path: NOTE } } }, { text: "No." }]);

      await runChatOn(model, spaceRoot, { view: "none" }, [], "read the notes");

      expect(toolOutput(model, 1)).toBe(`There's no file at ${NOTE} in the space.`);
    });

    it("checks library access again before referring to an attached document", async () => {
      give("read-only");
      await writeFile(path.join(library, "day 1", "notes.md"), "A long tunnel shot. ".repeat(100));
      const read = { name: "read_space_file", input: { path: NOTE } };
      const current = { name: "read_current_document", input: {} };
      const model = scripted([
        { toolCall: read },
        { toolCall: current },
        { toolCall: read, before: async () => give("none") },
        { toolCall: current },
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, openNote(), [], "Check the notes.", { attached: [{ path: NOTE }] });
      for (const step of [1, 2]) expect(toolOutput(model, step)).toMatch(/same text.*attachment/i);
      for (const step of [3, 4]) expect(toolOutput(model, step)).toBe(`There's no file at ${NOTE} in the space.`);
    });

    it("returns the open library range in full after the other reader loses access", async () => {
      give("read-only");
      const text = "A long tunnel shot. ".repeat(100);
      await writeFile(path.join(library, "day 1", "notes.md"), `Title\n${text}`);
      const file = { name: "read_space_file", input: { path: NOTE, startLine: 2 } };
      const current = { name: "read_current_document", input: { startLine: 2 } };
      const model = scripted([
        { toolCall: file },
        { toolCall: current },
        { toolCall: current, before: async () => give("none") },
        { toolCall: file, before: async () => give("read-only") },
        { text: "Done." },
      ]);
      await runChatOn(model, spaceRoot, openNote(), [], "Check the notes.");
      expect(toolOutput(model, 1)).toBe(text);
      expect(toolOutput(model, 2)).toMatch(/same text.*line range.*open document/i);
      expect(toolOutput(model, 3)).toBe(`There's no file at ${NOTE} in the space.`);
      expect(toolOutput(model, 4)).toBe(text);
    });

    it("reads an open note in a library it may only read, and offers no edit to it", async () => {
      give("read-only");
      const model = scripted([{ toolCall: { name: "read_current_document", input: {} } }, { text: "It's a day log." }]);

      await runChatOn(model, spaceRoot, openNote(), [], "what is this?");

      expect(offeredTools(model)).toContain("read_current_document");
      expect(offeredTools(model)).not.toContain("edit_current_document");
      expect(toolOutput(model, 1)).toBe("# Day one\nThe tunnel shot.\n");
      const system = String(model.doStreamCalls[0].prompt[0].content);
      expect(system).toContain(`The currently open document is \`${NOTE}\`.`);
      expect(system).toContain('It\'s in the library "Footage", which you may read but not change.');
      expect(system).toContain("document, which you can read with read_current_document.");
    });

    it("edits an open note in a library it may change once the user allowed it there, by its address", async () => {
      give("read-write");
      const model = scripted([
        { toolCall: { name: "read_current_document", input: {} } },
        { toolCall: { name: "edit_current_document", input: { newContent: "# Day one\nThe wide tunnel shot.\n" } } },
        { text: "Changed." },
      ]);

      const result = await runChatOn(model, spaceRoot, openNote(), [], "say it's wide", { allowed: ["lib:footage"] });

      expect(result.changes).toMatchObject([
        {
          kind: "edit",
          path: NOTE,
          before: "# Day one\nThe tunnel shot.\n",
          newContent: "# Day one\nThe wide tunnel shot.\n",
        },
      ]);
      expect(result.changes?.[0].outside).toBeUndefined();
    });

    it("keeps edit_current_document from an open note in a library the user hasn't allowed", async () => {
      give("read-write");
      const model = scripted([{ text: "ok" }]);

      await runChatOn(model, spaceRoot, openNote(), [], "hi", { mode: "editing" });

      expect(offeredTools(model)).not.toContain("edit_current_document");
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
        "It's outside what this thread may change, so edit_current_document isn't offered",
      );
    });

    it("proposes a change or a new file in a library only where it may change one", async () => {
      const edit = { path: NOTE, newContent: "# Day one\n" };
      // The last call's answer is the one checked.
      const run = async (...calls: { name: string; input: object }[]) => {
        const model = scripted([...calls.map((toolCall) => ({ toolCall })), { text: "ok" }]);
        const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go");
        return { result, output: toolOutput(model, calls.length) };
      };
      const read = { name: "read_space_file", input: { path: NOTE } };

      give("read-only");
      const refused = await run(read, { name: "propose_edit_file", input: edit });
      expect(refused.output).toContain('The library "Footage" lets you read it, not change it');
      expect(refused.result.changes).toBeUndefined();

      give("none");
      expect((await run({ name: "propose_edit_file", input: edit })).output).toBe(
        `There's no file at ${NOTE} in the space.`,
      );

      give("read-write");
      const edited = await run(read, { name: "propose_edit_file", input: edit });
      expect(edited.result.changes).toMatchObject([
        { kind: "edit", path: NOTE, before: "# Day one\nThe tunnel shot.\n", outside: "lib:footage" },
      ]);
      const created = await run({
        name: "propose_create_document",
        input: { parentPath: "lib:footage/day 1", name: "plan.md", type: "file", content: "# Plan\n" },
      });
      expect(created.result.changes).toMatchObject([
        { kind: "create", parentPath: "lib:footage/day 1", name: "plan.md", outside: "lib:footage" },
      ]);
      const flow = await run({
        name: "propose_create_document",
        input: { parentPath: "lib:footage", name: "x.flow.html", type: "file" },
      });
      expect(flow.output).toBe("A library holds no Flows or Applets: make it in the space instead.");
      expect(flow.result.changes).toBeUndefined();
    });

    it("leaves a change in a library for the user, in Editing too, in the scope it falls in", async () => {
      give("read-write");
      await writeFile(path.join(library, "day 1", "AGENTS.md"), '---\npragma: ""\n---\n\nDay rules.\n', "utf8");
      const model = scripted([
        { toolCall: { name: "read_space_file", input: { path: NOTE } } },
        { toolCall: { name: "propose_edit_file", input: { path: NOTE, newContent: "# Day one\n" } } },
        {
          toolCall: {
            name: "propose_create_document",
            input: { parentPath: "lib:footage", name: "a.md", type: "file" },
          },
        },
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go", { mode: "editing" });

      expect(result.changes).toMatchObject([
        { kind: "edit", path: NOTE, outside: "lib:footage/day 1" },
        { kind: "create", name: "a.md", outside: "lib:footage" },
      ]);
      expect(toolOutput(model, 2)).toContain(
        "It's outside what this thread may change, in the scope `lib:footage/day 1`, so it waits for the user, in Editing too",
      );
      expect(toolOutput(model, 2)).toContain("Day rules.");
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
        "A change in a library past this thread's own folder waits for the user, in Editing too",
      );
    });

    it("writes in a library folder the user allowed, never through the whole space's allowance", async () => {
      give("read-write");
      const model = scripted([
        {
          toolCall: {
            name: "propose_create_document",
            input: { parentPath: "lib:footage", name: "a.md", type: "file" },
          },
        },
        {
          toolCall: {
            name: "propose_create_document",
            input: { parentPath: "lib:footage/day 1", name: "b.md", type: "file" },
          },
        },
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go", {
        scope: "projects",
        allowed: ["", "lib:footage/day 1"],
        mode: "editing",
      });

      expect(result.changes).toMatchObject([
        { kind: "create", name: "a.md", outside: "lib:footage" },
        { kind: "create", name: "b.md" },
      ]);
      expect(result.changes?.[1].outside).toBeUndefined();
      expect(toolOutput(model, 2)).toBe("Created `lib:footage/day 1/b.md`; the user can undo it.");
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
        "You can create and change files inside it. The user let this thread change anything in the space, and " +
          "files in `lib:footage/day 1`.",
      );
    });

    it("holds an allowance in a library to that library's Assistant setting", async () => {
      give("read-only");
      const model = scripted([
        { toolCall: { name: "read_space_file", input: { path: NOTE } } },
        { toolCall: { name: "propose_edit_file", input: { path: NOTE, newContent: "# Day one\n" } } },
        { text: "ok" },
      ]);

      const result = await runChatOn(model, spaceRoot, { view: "none" }, [], "go", {
        scope: "projects",
        allowed: ["lib:footage"],
        mode: "editing",
      });

      expect(result.changes).toBeUndefined();
      expect(toolOutput(model, 2)).toContain('The library "Footage" lets you read it, not change it');
      expect(String(model.doStreamCalls[0].prompt[0].content)).not.toContain("`lib:footage` too");
    });
  });

  // A scope's AGENTS.md gives the rules for its folder, so a thread follows
  // those of every scope around its own, the closest winning.
  describe("each scope's rules", () => {
    const scoped = (body: string) => `---\npragma: ""\n---\n\n${body}`;
    const systemOf = (model: MockLanguageModelV4) => String(model.doStreamCalls[0].prompt[0].content);

    beforeEach(async () => {
      await mkdir(path.join(spaceRoot, "projects", "mara", "act-one"), { recursive: true });
      await writeFile(path.join(spaceRoot, "AGENTS.md"), "Root rules.\n", "utf8");
      await writeFile(path.join(spaceRoot, "projects", "AGENTS.md"), "Plain rules.\n", "utf8");
      await writeFile(path.join(spaceRoot, "projects", "mara", "agents.md"), scoped("# Mara\n\nMara rules.\n"));
      await writeFile(path.join(spaceRoot, "projects", "mara", "act-one", "AGENTS.md"), scoped("# Act one\n"));
      await writeFile(path.join(spaceRoot, "projects", "mara", "scene.md"), "# Scene\n", "utf8");
    });

    it("hands a thread the rules of each scope around its own after the space's, the closest last", async () => {
      const model = scripted([{ text: "ok" }]);

      await runChatOn(model, spaceRoot, { view: "none" }, [], "hi", { scope: "projects/mara/act-one" });

      const system = systemOf(model);
      expect(system).toContain(
        "## Operating rules for `projects/mara` (projects/mara/agents.md)\n\nThe folder `projects/mara` gives rules of its own.",
      );
      expect(system).toContain(
        "They apply inside it, and win over the rules above where the two differ.\n\n# Mara\n\nMara rules.",
      );
      expect(system.indexOf("Root rules.")).toBeLessThan(system.indexOf("Mara rules."));
      // A plain AGENTS.md opens no scope, and a new scope's first gives nothing to follow.
      expect(system).not.toContain("Plain rules.");
      expect(system).not.toContain("Operating rules for `projects/mara/act-one`");
    });

    it("follows the thread's scope, never the open file's", async () => {
      const model = scripted([{ text: "ok" }]);
      const scene: EditorContext = { view: "document", filePath: path.join(spaceRoot, "projects", "mara", "scene.md") };

      await runChatOn(model, spaceRoot, scene, [], "hi", { scope: "" });

      expect(systemOf(model)).toContain("Root rules.");
      expect(systemOf(model)).not.toContain("Mara rules.");
    });
  });

  // A skill steers the assistant, so it reaches the assistant only in a space
  // the user trusted.
  describe("the space's skills", () => {
    const folder = (): EditorContext => ({ view: "folder", dirPath: spaceRoot });
    const trust = (trusted: boolean) => {
      const config = rememberSpace(loadGlobalConfig(), spaceRoot);
      const id = findSpaceId(config, spaceRoot);
      if (id === undefined) throw new Error("The space isn't registered");
      saveGlobalConfig({
        ...config,
        spaces: { ...config.spaces, [id]: { ...config.spaces?.[id], path: spaceRoot, trusted } },
      });
    };

    beforeEach(async () => {
      isolateConfig();
      await mkdir(path.join(spaceRoot, ".agents", "skills", "review"), { recursive: true });
      await writeFile(
        path.join(spaceRoot, ".agents", "skills", "review", "SKILL.md"),
        "---\nname: review\ndescription: Reviews a draft.\n---\n\nQuokka steps.\n",
      );
    });

    it("are neither listed nor offered in a space nobody trusted", async () => {
      for (const trusted of [undefined, false]) {
        if (trusted !== undefined) trust(trusted);
        const model = scripted([{ text: "ok" }]);
        await runChatOn(model, spaceRoot, folder(), [], "hi");
        expect(offeredTools(model)).not.toContain("read_skill");
        expect(String(model.doStreamCalls[0].prompt[0].content)).not.toContain("## Skills\n\n");
      }
    });

    it("are listed in a trusted space, and each one read is named on the answer", async () => {
      trust(true);
      const model = scripted([
        { toolCall: { name: "read_skill", input: { skill: "review" } } },
        { toolCall: { name: "read_skill", input: { skill: "review", file: "none.md" } } },
        { text: "Reviewed." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "review my draft");

      expect(offeredTools(model)).toContain("read_skill");
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("## Skills\n\n");
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain("- `review`: Reviews a draft.");
      expect(toolOutput(model, 1)).toContain("Quokka steps.");
      expect(toolOutput(model, 2)).toBe('The skill "review" has no file "none.md".');
      expect(result.usedSkills).toEqual(["review"]);
    });

    // They are the user's own, not the space's, so trust doesn't hold them.
    it("include the user's own in a space nobody trusted, while the setting is on", async () => {
      const root = tempDir("pragma-chat-user-skills-");
      const home = path.join(root, ".agents", "skills");
      await mkdir(path.join(home, "outline"), { recursive: true });
      await writeFile(
        path.join(home, "outline", "SKILL.md"),
        `---\nname: outline\ndescription: Outlines a draft.\n---\n\n${"Pangolin steps.\n".repeat(80)}`,
      );
      installUserFolder(() => root);
      saveGlobalConfig({ ...loadGlobalConfig(), userSkills: true });
      const model = scripted([
        { toolCall: { name: "read_skill", input: { skill: "outline" } } },
        { toolCall: { name: "read_space_file", input: { path: "user:.agents/skills/outline/SKILL.md" } } },
        { text: "Done." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "outline this");

      const instructions = String(model.doStreamCalls[0].prompt[0].content);
      expect(instructions).toContain("- `outline`: Outlines a draft.");
      expect(instructions).not.toContain("- `review`");
      expect(toolOutput(model, 1)).toContain("Pangolin steps.");
      expect(toolOutput(model, 2)).toMatch(/same text.*for this skill\./i);
      expect(result.usedSkills).toEqual(["outline"]);
    });

    it("name none on an answer that read none", async () => {
      trust(true);
      const model = scripted([{ text: "ok" }]);
      expect((await runChatOn(model, spaceRoot, folder(), [], "hi")).usedSkills).toBeUndefined();
    });

    it("named with /name are read into the turn before it starts, once each", async () => {
      trust(true);
      const activity = trackActivity();
      const model = scripted([
        { toolCall: { name: "read_skill", input: { skill: "review" } } },
        { toolCall: { name: "read_skill", input: { skill: "review", file: "none.md" } } },
        { toolCall: { name: "read_space_file", input: { path: ".agents/skills/review/SKILL.md" } } },
        { text: "Done." },
      ]);
      const message = "/review this, then /review again and /outline";
      const result = await runChatOn(model, spaceRoot, folder(), [], message, { activity });
      const instructions = String(model.doStreamCalls[0].prompt[0].content);
      expect(instructions).toContain("## Skills the user named\n\n");
      expect(instructions).toContain("The skill `review`:\n\n---\nname: review");
      expect(instructions.match(/Quokka steps\./g)).toHaveLength(1);
      for (const step of [1, 3]) expect(toolOutput(model, step)).toContain("Quokka steps.");
      expect(activity.read).toHaveBeenCalledTimes(2);
      expect(result.usedSkills).toEqual(["review"]);
    });

    it("compares both readers with the latest skill response, including its file list", async () => {
      trust(true);
      const directory = ".agents/skills/review";
      const skill = `${directory}/SKILL.md`;
      const file = path.join(spaceRoot, skill);
      const original = (await readFile(file, "utf8")) + "Check the verbs. ".repeat(100);
      const changed = original.replace("Quokka", "Numbat");
      await writeFile(file, original);
      const read = { toolCall: { name: "read_skill", input: { skill: "review" } } };
      const byPath = { toolCall: { name: "read_space_file", input: { path: skill } } };
      const model = scripted([
        byPath,
        read,
        { toolCall: { name: "read_skill", input: { skill: "review", file: "SKILL.md" } } },
        { ...read, before: () => writeFile(file, changed) },
        { ...byPath, before: () => writeFile(file, original) },
        { ...read, before: () => writeFile(path.join(spaceRoot, directory, "tips.md"), "Tips.") },
        { toolCall: { name: "read_space_file", input: { path: `space:${directory}/` } } },
        { toolCall: { name: "propose_edit_file", input: { path: skill, newContent: changed } } },
        { text: "Done." },
      ]);
      const activity = trackActivity();
      const result = await runChatOn(model, spaceRoot, folder(), [], "Update the review skill", { activity });
      expect(toolOutput(model, 1)).toContain(original);
      for (const step of [2, 7]) expect(toolOutput(model, step)).toMatch(/same text.*for this skill\./i);
      expect(toolOutput(model, 3)).toContain("`SKILL.md` from the skill");
      expect(toolOutput(model, 4)).toContain(changed);
      expect(toolOutput(model, 5)).toBe(toolOutput(model, 1));
      expect(toolOutput(model, 6)).toContain("tips.md");
      expect(activity.read).toHaveBeenCalledTimes(7);
      expect(result.usedSkills).toEqual(["review"]);
      expect(result.changes).toMatchObject([{ path: skill, before: original, revision: revisionOf(original) }]);
    });

    it("refers back to a named skill and bases edits on the latest read", async () => {
      trust(true);
      const skill = ".agents/skills/review/SKILL.md";
      const file = path.join(spaceRoot, skill);
      const original = (await readFile(file, "utf8")) + "Check the verbs. ".repeat(100);
      const changed = original.replace("Quokka", "Numbat");
      await writeFile(file, original);
      const answer = `The skill \`review\`:\n\n${original}`;
      await writeFile(notePath, answer);
      const read = { toolCall: { name: "read_skill", input: { skill: "review" } } };
      const byPath = { toolCall: { name: "read_space_file", input: { path: skill } } };
      const model = scripted([
        read,
        byPath,
        { toolCall: { name: "read_space_file", input: { path: "note.md" } } },
        { toolCall: { name: "read_skill", input: { skill: "review", file: "SKILL.md" } } },
        { ...read, before: () => writeFile(file, changed) },
        { toolCall: { name: "propose_edit_file", input: { path: skill, newContent: original } } },
        { text: "Done." },
      ]);
      const activity = trackActivity();
      const result = await runChatOn(model, spaceRoot, folder(), [], "/review this", { activity });

      expect(model.doStreamCalls[0].prompt[0].content).toContain(answer);
      for (const step of [1, 2]) expect(toolOutput(model, step)).toMatch(/same text.*skill.*system prompt/i);
      expect(toolOutput(model, 3)).toBe(answer);
      expect(toolOutput(model, 4)).toContain(original);
      expect(toolOutput(model, 5)).toContain(changed);
      expect(activity.read).toHaveBeenCalledTimes(5);
      expect(result.usedSkills).toEqual(["review"]);
      expect(result.changes).toMatchObject([{ path: skill, before: changed, revision: revisionOf(changed) }]);
    });

    // A skill is the whole space's, so any thread may propose a change to one;
    // being the assistant's own instructions, it always waits for the user.
    it("change by a proposal based on a whole read, from any thread, waiting in Editing too", async () => {
      trust(true);
      const SKILL = ".agents/skills/review/SKILL.md";
      const next = "---\nname: review\ndescription: Reviews a draft.\n---\n\nQuokka steps, twice.\n";
      const model = scripted([
        { toolCall: { name: "read_skill", input: { skill: "review" } } },
        { toolCall: { name: "propose_edit_file", input: { path: SKILL, newContent: next } } },
        { text: "Proposed." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "improve the review skill", {
        mode: "editing",
        scope: "projects",
      });

      expect(toolOutput(model, 2)).toBe(
        `Proposed the edit to \`${SKILL}\`. A change to your instructions, an \`AGENTS.md\` or a skill, waits for ` +
          "the user to accept it in Editing too, and so does a change that needs one: nothing is written until they do.",
      );
      expect(result.changes).toEqual([
        {
          kind: "edit",
          path: SKILL,
          before: "---\nname: review\ndescription: Reviews a draft.\n---\n\nQuokka steps.\n",
          newContent: next,
          revision: expect.any(String),
        },
      ]);
      expect(String(model.doStreamCalls[0].prompt[0].content)).toContain(
        "Any thread may propose a new skill, or a change to one of yours.",
      );
    });

    it("refuse a change to a skill not read whole, one that breaks its SKILL.md, a script and a user skill", async () => {
      trust(true);
      const SKILL = ".agents/skills/review/SKILL.md";
      const renamed = "---\nname: critique\ndescription: Reviews a draft.\n---\n\nQuokka steps.\n";
      const model = scripted([
        { toolCall: { name: "propose_edit_file", input: { path: SKILL, newContent: renamed } } },
        { toolCall: { name: "read_skill", input: { skill: "review" } } },
        { toolCall: { name: "propose_edit_file", input: { path: SKILL, newContent: renamed } } },
        { toolCall: { name: "propose_edit_file", input: { path: ".agents/skills/review/run.py", newContent: "x" } } },
        {
          toolCall: {
            name: "propose_edit_file",
            input: { path: "user:.agents/skills/outline/SKILL.md", newContent: "x" },
          },
        },
        { text: "Done." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "change the skill");

      expect(toolOutput(model, 1)).toBe(
        `Nothing was proposed: read \`${SKILL}\` whole first, with read_skill or read_space_file, so your edit is based on all of it.`,
      );
      expect(toolOutput(model, 3)).toBe(
        "Nothing was proposed: this leaves the skill's SKILL.md with problems. Fix them, then propose it again.\n" +
          "- It's named “critique”, not after its folder",
      );
      expect(toolOutput(model, 4)).toContain("Nothing was proposed: only a skill's Markdown files change from chat.");
      expect(toolOutput(model, 5)).toBe(
        "A user skill is only read in Pragma: describe the change for the user to make.",
      );
      expect(result.changes).toBeUndefined();
    });

    it("change in part, each edit adding to the last and checked as a whole", async () => {
      trust(true);
      const SKILL = ".agents/skills/review/SKILL.md";
      const change = (find: string, replace: string) => ({
        toolCall: { name: "propose_edits", input: { path: SKILL, changes: [{ find, replace }] } },
      });
      const model = scripted([
        change("Quokka", "Numbat"),
        { toolCall: { name: "read_skill", input: { skill: "review" } } },
        change("Quokka", "Numbat"),
        change("name: review", "name: other"),
        change("steps.", "steps, twice."),
        { text: "Proposed." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "improve the review skill", { mode: "editing" });

      expect(toolOutput(model, 1)).toContain("whole first, with read_skill or read_space_file");
      expect(toolOutput(model, 4)).toContain("this leaves the skill's SKILL.md with problems");
      expect(toolOutput(model, 5)).toContain("It adds to your earlier edit to that file.");
      expect(result.changes).toMatchObject([
        {
          before: "---\nname: review\ndescription: Reviews a draft.\n---\n\nQuokka steps.\n",
          newContent: "---\nname: review\ndescription: Reviews a draft.\n---\n\nNumbat steps, twice.\n",
        },
      ]);
    });

    // A new skill is the assistant's instructions too, so it waits as an edit
    // to one does; its SKILL.md comes first, and its other files need it.
    it("are proposed new, SKILL.md first, from any thread, waiting in Editing too", async () => {
      trust(true);
      const at = ".agents/skills/critique";
      const head = "---\nname: critique\ndescription: Critiques a draft.\n---\n\nPangolin steps.\n";
      const create = (parentPath: string, name: string, content: string) => ({
        toolCall: { name: "propose_create_document", input: { parentPath, name, type: "file", content } },
      });
      const model = scripted([
        create(at, "notes.md", "Notes."),
        create(at, "SKILL.md", "---\nname: crit\n---\n"),
        create(at, "SKILL.md", head),
        create(`${at}/refs`, "notes.md", "Notes."),
        { toolCall: { name: "propose_edit_file", input: { path: `${at}/refs/notes.md`, newContent: "More notes." } } },
        { text: "Proposed." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "make a critique skill", {
        mode: "editing",
        scope: "projects",
      });

      const waits = "A change to your instructions, an `AGENTS.md` or a skill, waits for the user";
      expect(toolOutput(model, 1)).toBe(
        `Nothing was created: there's no skill \`critique\`. Propose its \`${at}/SKILL.md\` first, then its other files.`,
      );
      expect(toolOutput(model, 2)).toBe(
        "Nothing was created: a new skill's SKILL.md must name it and say when to use it, in its frontmatter. " +
          "Fix these, then propose it again.\n- It's named “crit”, not after its folder\n- Its frontmatter has no description",
      );
      expect(toolOutput(model, 3)).toContain(`Proposed \`${at}/SKILL.md\`. ${waits}`);
      expect(toolOutput(model, 4)).toContain(`Proposed \`${at}/refs/notes.md\`. ${waits}`);
      expect(toolOutput(model, 5)).toContain(
        `Proposed \`${at}/refs/notes.md\` with this text in place of what you gave it before. ${waits}`,
      );
      expect(result.changes).toEqual([
        { kind: "create", parentPath: at, name: "SKILL.md", type: "file", content: head },
        {
          kind: "create",
          parentPath: `${at}/refs`,
          name: "notes.md",
          type: "file",
          content: "More notes.",
          needs: [0],
        },
      ]);
      expect(waitReasons(result.changes ?? [], "editing")).toEqual(["skill", "skill"]);
    });

    it("take a new Markdown file, refusing a folder, a script, a taken name and a skill it can't read", async () => {
      trust(true);
      await mkdir(path.join(spaceRoot, ".agents", "skills", "secret"), { recursive: true });
      await writeFile(
        path.join(spaceRoot, ".agents", "skills", "secret", "SKILL.md"),
        "---\nname: secret\ndescription: Kept.\nvisibility: private\n---\n",
      );
      const create = (parentPath: string, name: string, type = "file") => ({
        toolCall: { name: "propose_create_document", input: { parentPath, name, type, content: "Tips." } },
      });
      const model = scripted([
        create(".agents/skills/review", "tips.md"),
        create(".agents/skills/", "critique", "directory"),
        create(".agents/skills/review", "run.py"),
        create(".agents/skills/review", "skill.md"),
        create(".agents/skills/Review", "more.md"),
        create(".agents/skills/secret", "more.md"),
        { text: "Done." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "add to the skill");

      expect(toolOutput(model, 1)).toBe("Proposed `.agents/skills/review/tips.md`.");
      expect(toolOutput(model, 2)).toContain("Nothing was proposed: a skill's folders come with the files in them.");
      expect(toolOutput(model, 3)).toContain("Nothing was proposed: only Markdown files are added to a skill");
      expect(toolOutput(model, 4)).toContain(
        "Nothing was proposed: `.agents/skills/review/SKILL.md` already exists. To change it,",
      );
      expect(toolOutput(model, 5)).toContain("that skill's folder is `review`, so name the file");
      expect(toolOutput(model, 6)).toContain("a skill `secret` is already here and you can't read it");
      expect(result.changes).toEqual([
        { kind: "create", parentPath: ".agents/skills/review", name: "tips.md", type: "file", content: "Tips." },
      ]);
    });

    it("read with read_space_file by their address, a read an edit may be based on", async () => {
      trust(true);
      const SKILL = ".agents/skills/review/SKILL.md";
      const next = "---\nname: review\ndescription: Reviews a draft.\n---\n\nQuokka steps, twice.\n";
      const model = scripted([
        { toolCall: { name: "read_space_file", input: { path: SKILL } } },
        { toolCall: { name: "propose_edit_file", input: { path: SKILL, newContent: next } } },
        { text: "Proposed." },
      ]);

      const result = await runChatOn(model, spaceRoot, folder(), [], "improve the review skill");

      expect(toolOutput(model, 1)).toContain("Quokka steps.");
      expect(toolOutput(model, 2)).toBe(`Proposed the edit to \`${SKILL}\`.`);
      expect(result.changes).toMatchObject([{ kind: "edit", path: SKILL, newContent: next }]);
      expect(result.usedSkills).toEqual(["review"]);
    });

    // Open in a tab, a skill's file is the open document, for any thread.
    it("open in a tab are read and changed with the document's tools, and are no file untrusted", async () => {
      const SKILL = ".agents/skills/review/SKILL.md";
      const open: EditorContext = { view: "document", filePath: path.join(spaceRoot, SKILL) };
      const next = "---\nname: review\ndescription: Reviews a draft.\n---\n\nQuokka steps, twice.\n";
      trust(true);
      const model = scripted([
        { toolCall: { name: "read_current_document", input: {} } },
        { toolCall: { name: "edit_current_document", input: { newContent: next } } },
        { text: "Proposed." },
      ]);

      const result = await runChatOn(model, spaceRoot, open, [], "improve this skill", {
        mode: "editing",
        scope: "projects",
      });

      expect(String(model.doStreamCalls[0].prompt[0].content).split("\n")).toContain(
        `The currently open document is \`${SKILL}\`.`,
      );
      expect(toolOutput(model, 1)).toContain("Quokka steps.");
      expect(toolOutput(model, 2)).toContain(
        "Changes shown to the user for review; nothing is applied until they accept. A change to your instructions",
      );
      expect(result.changes).toMatchObject([{ kind: "edit", path: SKILL, newContent: next }]);

      trust(false);
      const untrusted = scripted([{ text: "ok" }]);
      await runChatOn(untrusted, spaceRoot, open, [], "improve this skill", { mode: "editing" });
      expect(offeredTools(untrusted)).not.toContain("read_current_document");
      expect(String(untrusted.doStreamCalls[0].prompt[0].content)).not.toContain(SKILL);
    });

    it("named in a space nobody trusted are left as text", async () => {
      const model = scripted([{ text: "ok" }]);
      const result = await runChatOn(model, spaceRoot, folder(), [], "/review this");
      expect(String(model.doStreamCalls[0].prompt[0].content)).not.toContain("Quokka steps.");
      expect(result.usedSkills).toBeUndefined();
    });
  });
});

describe("runChat", () => {
  let configDir: string;

  // Which wording the refusal takes depends on the providers config.json
  // lists, so this points PRAGMA_CONFIG_DIR at a throwaway one.
  beforeEach(() => {
    configDir = isolateConfig();
  });

  const refusal = () =>
    runChat("/nowhere", { view: "folder", dirPath: "/nowhere" }, [], "hi", undefined).catch((error: unknown) => error);

  it("refuses a turn with no model and no default, naming the default as the fix", async () => {
    const modelProviders = [{ id: "anthropic", kind: "anthropic", textModels: ["claude-sonnet-5"] }];
    await writeFile(path.join(configDir, "config.json"), JSON.stringify({ modelProviders }));
    const refused = await refusal();
    expect((refused as Error).message).toBe("No model selected. Pick one, or set a default text model in Settings.");
    expect(setupNeedOf(refused)).toEqual({ kind: "defaultModel", output: "text" });
  });

  it("says to add a provider while none offers a text model, as there is nothing to pick", async () => {
    const refused = await refusal();
    expect((refused as Error).message).toBe("No models yet. Add a provider in Settings.");
    expect(setupNeedOf(refused)).toEqual({ kind: "defaultModel", output: "text" });
  });
});
