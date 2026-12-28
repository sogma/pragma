import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { FlowEdgeInstance, FlowNodeInstance } from "../../src/protocol/types.ts";
import type { WholeValue } from "../../src/protocol/wholeValue.ts";
import {
  declaresCapability,
  performFlowRead,
  performFlowReferenceNotes,
  readFlowDocument,
} from "../../src/server/flowAccess.ts";
import { runFlowHeadless } from "../../src/server/flowRun.ts";
import { spaceIdOf } from "../../src/server/generationLog.ts";
import { generationStore } from "../../src/server/generationStore.ts";
import { grantCapability } from "../../src/server/grants.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { isoVideo, trackHeader } from "../support/videoFixtures.ts";

let space: string;
const flowPath = "tools/references.flow.html";
const text = "Rory and Lina's arrival. Lina, Kai, Marcus and Stone. Future. Draft.";
const query = {
  filters: [{ property: "scene", test: "at-most", values: ["160"] }],
  sort: { property: "scene", order: "desc" as const },
};
const config = {
  folderPath: "../world",
  text,
  includeChildren: true,
  filters: [{ ...query.filters[0], id: 1 }],
  sortBy: "scene",
  sortOrder: "desc",
};

function write(file: string, content: string) {
  mkdirSync(path.dirname(path.join(space, file)), { recursive: true });
  writeFileSync(path.join(space, file), content);
}

function flow(config: Record<string, unknown>, template?: string) {
  const position = { x: 0, y: 0 };
  const nodes: FlowNodeInstance[] = [{ id: "refs", type: "resolveReferences", position, config }];
  const edges: FlowEdgeInstance[] = [];
  if (template !== undefined) {
    nodes.push({ id: "template", type: "text", position, config: { text: template } });
    edges.push({ id: "e", source: "template", sourcePort: "text", target: "refs", targetPort: "template" });
  }
  write(flowPath, serializeFlowFile({ version: "1.0", graph: { nodes, edges } }));
  return readFlowDocument(space, "flow", flowPath);
}

const refsIn = (run: Awaited<ReturnType<typeof runFlowHeadless>>) =>
  run.outputs.find(({ nodeId }) => nodeId === "refs")?.values as Record<string, WholeValue>;

beforeEach(() => {
  const configDir = isolateConfig();
  space = tempSpace();
  const library = tempDir();
  giveSpaceLibraries(configDir, space, [{ id: "studio", label: "Studio", path: library, access: "read-only" }]);
  writeFileSync(path.join(library, "sheet.png"), "sheet");
  writeFileSync(path.join(library, "voice #1.mp3"), "speech");
  write("AGENTS.md", "---\npragma:\n  screenplay:\n    world: world/\n---\n");
  write("world/Rory.md", "# Rory\n\n![Rory, present: sheet](lib:studio/sheet.png)");
  write("world/Rory/inside.md", "---\nscene: 160\n---\n![Same picture](lib:studio/sheet.png)");
  write("world/Lina.md", '<img alt="Face" src="face%20photo%23.png">');
  write("world/face photo#.png", "face");
  write("world/Lina/arrival.md", "---\nscene: '90'\n---\nEarlier");
  write("world/Lina/look.md", "---\nscene: 150\n---\nRed coat\n\n![Costume](coat.png)");
  write("world/Lina/coat.png", "coat");
  write("world/Lina/Future.md", "---\nscene: 161\n---\nLater");
  write("world/Lina/private.md", "---\nscene: 159\nvisibility: private\n---\nSecret");
  write("world/Lina/draft.md", "A draft");
  write("world/Kai.md", "Keeper");
  write("world/Marcus.md", "---\nvisibility: private\nsecret: 99\n---\nSecret");
  write("world/props/Stone.md", "One");
  write("world/Stone.md", "Two");
  write("elsewhere/Kai.md", "Another");
  write(
    "tools/world.class.html",
    serializeClassFile({
      version: "1.0",
      fields: [
        { id: "scene", type: "text", label: "Scene" },
        { id: "region", type: "text", label: "Region" },
      ],
      filter: [{ property: "file.folder", test: "within", values: ["world"] }],
      views: [],
      links: [],
    }),
  );
});

it.each([
  [{ folderPath: "../world/" }, "readDocuments:space:world"],
  [{ classPath: "world.class.html" }, "readClass:space:tools/world.class.html"],
] as const)("queries children separately for every named note in the granted collection %j", async (source, grant) => {
  const doc = await flow(source);
  const resolve = (limit: number) =>
    performFlowReferenceNotes(space, doc, "refs", { text, children: { ...query, limit } });
  await expect(resolve(1)).rejects.toMatchObject({ status: 403 });
  await grantCapability(space, doc.subject, grant);
  await expect(performFlowReferenceNotes(space, doc, "other", { text })).rejects.toMatchObject({ status: 400 });
  const result = await resolve(1);
  expect(result.keys).toEqual([{ key: "scene", list: false }]);
  expect(result.types.map((field) => field.id)).toEqual(["scene"]);
  if ("classPath" in source) expect(result.fields.map((field) => field.label)).toEqual(["Scene", "Region"]);
  expect(result.notes).toMatchObject([
    { name: "Rory", children: [{ name: "inside", path: "/world/Rory/inside.md", properties: { scene: "160" } }] },
    {
      name: "Lina",
      children: [
        {
          name: "look",
          body: expect.stringContaining("Red coat"),
          properties: { scene: "150", "file.path": "/world/Lina/look.md" },
        },
      ],
    },
    { name: "Kai", children: [] },
  ]);
  expect((await resolve(2)).notes.map((note) => note.children.map((child) => child.properties.scene))).toEqual([
    ["160"],
    ["150", "90"],
    [],
  ]);
  expect((await performFlowReferenceNotes(space, doc, "refs", { text: "they" })).notes).toEqual([]);
});

it("excludes children from name matching before applying filters, only with child queries enabled", async () => {
  const doc = await flow({ folderPath: "../world/" });
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  const text = "Future. Draft. Lina.";
  const plain = await performFlowReferenceNotes(space, doc, "refs", { text });
  expect(plain.notes.map(({ name, children }) => [name, children])).toEqual([
    ["Future", []],
    ["draft", []],
    ["Lina", []],
  ]);
  const result = await performFlowReferenceNotes(space, doc, "refs", {
    text,
    children: {
      filters: [
        { property: "scene", test: "above", values: ["100"] },
        { property: "file.name", test: "is", values: ["look"] },
      ],
    },
  });
  expect(result.notes).toMatchObject([{ name: "Lina", children: [{ name: "look" }] }]);
});

it("finds the next matching child in the world while keeping nested folder notes independent", async () => {
  write("world/Lina/Outfits/index.md", "---\nscene: 151\n---\nOutfits");
  write("world/Lina/Outfits/coat.md", "---\nscene: 152\n---\nCoat");
  write("world/Lina/Next.md", "---\nscene: 170\n---\nNext");
  const doc = await flow({ folderPath: "../world/" });
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  const result = await performFlowReferenceNotes(space, doc, "refs", {
    text: "Lina and Outfits",
    children: {
      filters: [
        { property: "file.folder", test: "within", values: ["world"] },
        { property: "scene", test: "above", values: ["150"] },
      ],
      sort: { property: "scene", order: "asc" },
      limit: 1,
    },
  });
  expect(result.notes).toMatchObject([
    { name: "Lina", children: [{ name: "Future" }] },
    { name: "Outfits", children: [{ name: "coat" }] },
  ]);
});

it("checks the child query at the route and records every selected note as a read", async () => {
  const doc = await flow({ classPath: "world.class.html" });
  await grantCapability(space, doc.subject, "readClass:space:tools/world.class.html");
  const app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
  const resolve = (children: unknown) =>
    app.request("/api/flow/reference-notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "flow", path: flowPath, node: "refs", run: "r", text: "Lina", children }),
    });
  expect((await resolve({ filters: [{ property: "scene", test: "above", values: [90] }] })).status).toBe(400);
  const result = await resolve(query);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ notes: [{ children: [{ name: "look" }, { name: "arrival" }] }] });
  const lines = await generationStore().read(spaceIdOf(space) as string, 0);
  expect(lines.filter((line) => line.kind === "read").map((line) => line.path)).toEqual([
    "tools/world.class.html",
    "world/Lina.md",
    "world/Lina/look.md",
    "world/Lina/arrival.md",
  ]);
});

it("takes the media in an entity's folder as variants, each read under its own grant", async () => {
  write("world/Kai.png", "not an entity");
  write("world/Lina.md", "---\ndescription: A courier\n---\n![](face%20photo%23.png)");
  write("world/Lina/more/deep.png", "deeper");
  const config = {
    folderPath: "../world/",
    text: "Lina and Kai",
    includeChildren: true,
    filters: [{ id: 1, property: "file.kind", test: "is", values: ["image"] }],
    limit: "",
  };
  const doc = await flow(config);
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  await grantCapability(space, doc.subject, "readFile:space:world/face photo#.png");
  expect((await runFlowHeadless(space, flowPath)).errors[0].message).toContain("world/Lina/coat.png");
  expect(declaresCapability(doc, "readFile:space:world/Lina/coat.png")).toBe(true);
  await grantCapability(space, doc.subject, "readFile:space:world/Lina/coat.png");
  const result = await runFlowHeadless(space, flowPath, { everyNode: true });
  expect(result.errors).toEqual([]);
  const { notes, prompt } = refsIn(result);
  expect(notes).toMatchObject({
    value: [
      { name: "Lina", description: "A courier", children: [{ name: "coat", path: "/world/Lina/coat.png", body: "" }] },
      { name: "Kai", path: "/world/Kai.md", children: [] },
    ],
  });
  expect(prompt).toMatchObject({
    text: "# Entities\n\n- Lina: @image_1 A courier. @image_2 Coat.\n\n# Prompt\n\nLina and Kai",
    images: [{ path: "/world/face photo#.png", note: "/world/Lina.md" }, { path: "/world/Lina/coat.png" }],
  });
  const lines = await generationStore().read(spaceIdOf(space) as string, 0);
  const reads = lines.filter((line) => line.kind === "read").map((line) => line.path);
  expect(reads.filter((path) => path === "world/Lina/coat.png")).toHaveLength(1);
});

it("names a folder by its index note and keeps the last child on the day", async () => {
  write("world/High Street/index.md", "Main location");
  write("world/High Street/one.md", "---\nchanged: '2026-11-26'\n---\nDry");
  write("world/High Street/two.md", "---\nchanged: '2026-11-27T15:30:00Z'\n---\nWet");
  write("world/High Street/three.md", "---\nchanged: '2026-11-28'\n---\nSunny");
  const doc = await flow({ folderPath: "../world" });
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  const result = await performFlowReferenceNotes(space, doc, "refs", {
    text: "HIGH STREET",
    children: {
      filters: [{ property: "changed", test: "at-most", values: ["2026-11-27"] }],
      sort: { property: "changed", order: "desc" },
      limit: 1,
    },
  });
  expect(result.types).toContainEqual(expect.objectContaining({ id: "changed", type: "date" }));
  expect(result.notes).toMatchObject([
    { name: "High Street", path: "/world/High Street/index.md", children: [{ body: "Wet" }] },
  ]);
});

it("takes an exposed Int into a filter through a Number to Text, and applies a blank limit to all matching children", async () => {
  write("world/Lina.md", "Main");
  write("world/Lina/look.md", "---\nscene: 150\n---\nRed coat");
  const position = { x: 0, y: 0 };
  write(
    flowPath,
    serializeFlowFile({
      version: "1.0",
      graph: {
        nodes: [
          { id: "scene", type: "int", position, config: { value: "120" }, exposed: ["value"] },
          { id: "spelled", type: "numberToText", position, config: {} },
          { id: "refs", type: "resolveReferences", position, config: { ...config, text: "Lina", limit: "" } },
        ],
        edges: [
          { id: "number", source: "scene", sourcePort: "int", target: "spelled", targetPort: "number" },
          { id: "cutoff", source: "spelled", sourcePort: "text", target: "refs", targetPort: "filter_1" },
        ],
      },
    }),
  );
  const doc = await readFlowDocument(space, "flow", flowPath);
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  const run = async (scene: number) => {
    const outcome = await runFlowHeadless(space, flowPath, { everyNode: true, inputs: { "scene.value": scene } });
    expect(outcome.errors).toEqual([]);
    return outcome.outputs.find(({ nodeId }) => nodeId === "refs")?.values.notes;
  };
  expect(await run(120)).toMatchObject({ value: [{ children: [{ name: "arrival" }] }] });
  expect(await run(160)).toMatchObject({ value: [{ children: [{ name: "look" }, { name: "arrival" }] }] });
});

it("reads media in main and selected child order with separate file grants and per-kind numbers", async () => {
  write(
    "world/Lina.md",
    [
      "[Voice](lib:studio/voice%20%231.mp3) ![Face](face%20photo%23.png)",
      "[Only a link](unused.png) [Reel](https://example.org/unused.mp4) `![Example](example.wav)`",
      "[unused]: missing.mp3",
      "![External](https://example.org/movie.mp4) ![Document](copy.pdf)",
    ].join("\n\n"),
  );
  write(
    "world/Lina/look.md",
    "---\nscene: 150\n---\n[[walk.mp4|Movement]] [[lib:studio/voice #1.mp3]] ![Coat](coat.png) ![Laugh](laugh.wav)\n\nRed coat",
  );
  write("world/Lina/Future.md", "---\nscene: 161\n---\n![Future](future.wav)");
  write("world/Lina/arrival.md", "---\nscene: 90\n---\n![Past](past.mp4)");
  write("world/Lina/laugh.wav", "laugh");
  const video = isoVideo({ tkhd: trackHeader(640, 480), movie: [600, 1200] });
  writeFileSync(path.join(space, "world/Lina/walk.mp4"), video);
  const doc = await flow({ ...config, text: "Lina" }, "{{entities}}\n\n{{notes:Look}}");
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  await expect(performFlowRead(space, doc, "lib:studio/voice%20%231.mp3")).rejects.toMatchObject({ status: 403 });
  await expect(performFlowRead(space, doc, "/world/Lina/walk.mp4")).rejects.toMatchObject({ status: 403 });
  for (const address of [
    "lib:studio/voice #1.mp3",
    "space:world/face photo#.png",
    "space:world/Lina/walk.mp4",
    "space:world/Lina/coat.png",
    "space:world/Lina/laugh.wav",
  ]) {
    const key = `readFile:${address}`;
    expect(declaresCapability(doc, key)).toBe(true);
    await grantCapability(space, doc.subject, key);
  }
  expect(declaresCapability(doc, "readFile:space:world/.private/walk.mp4")).toBe(false);
  expect(declaresCapability(doc, "readFile:space:world/copy.pdf")).toBe(false);
  const result = await runFlowHeadless(space, flowPath, { everyNode: true });
  expect(result.errors).toEqual([]);
  const { media, prompt } = refsIn(result);
  expect(media).toMatchObject({
    value: [
      { type: "audio", label: "@audio_1", caption: "Voice", filename: "voice #1.mp3", note: "/world/Lina.md" },
      { type: "image", label: "@image_1", filename: "face photo#.png" },
      { type: "video", label: "@video_1", caption: "Movement", filename: "walk.mp4", note: "/world/Lina/look.md" },
      { type: "image", label: "@image_2", filename: "coat.png" },
      { type: "audio", label: "@audio_2", filename: "laugh.wav" },
    ],
  });
  if (prompt.type !== "prompt") throw new Error("Expected a prompt");
  expect(prompt.text.match(/@\w+_\d+/g)).toEqual(["@audio_1", "@image_1", "@video_1", "@image_2", "@audio_2"]);
  expect(prompt.text).toContain("Red coat");
  expect(prompt.text).not.toContain("voice #1");
  expect(prompt.text.match(/Movement/g)).toHaveLength(1);
  expect(prompt.images.map((image) => image.path)).toEqual(["/world/face photo#.png", "/world/Lina/coat.png"]);
  expect(prompt.audio?.map((clip) => clip.mediaType)).toEqual(["audio/mpeg", "audio/wav"]);
  expect(prompt.audio?.[0].digest).toBe(createHash("sha256").update("speech").digest("hex"));
  expect(prompt.videos).toEqual([
    {
      path: "/world/Lina/walk.mp4",
      note: "/world/Lina/look.md",
      mediaType: "video/mp4",
      digest: createHash("sha256").update(video).digest("hex"),
    },
  ]);
});

it("runs unwatched on a folder and a library allowed whole, pictures added later included", async () => {
  const doc = await flow(config);
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  await grantCapability(space, doc.subject, "readFolder:space:world");
  expect((await runFlowHeadless(space, flowPath)).errors[0].message).toContain("sheet.png");
  expect(declaresCapability(doc, "readFolder:lib:studio")).toBe(true);
  await grantCapability(space, doc.subject, "readFolder:lib:studio");
  expect((await runFlowHeadless(space, flowPath)).errors).toEqual([]);

  write("world/Lina/look.md", "---\nscene: 150\n---\n![Scarf](new/scarf.png)");
  write("world/Lina/new/scarf.png", "scarf");
  const { errors, outputs } = await runFlowHeadless(space, flowPath, { everyNode: true });
  expect(errors).toEqual([]);
  const { prompt } = outputs[0].values;
  if (prompt.type !== "prompt") throw new Error("Expected a prompt");
  expect(prompt.images.map((image) => image.path)).toContain("/world/Lina/new/scarf.png");
});

it("checks each image separately and passes the ledger and pictures on in the same order", async () => {
  const doc = await flow(config, "{{entities}}\n\n{{notes:Look}}");
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  expect(declaresCapability(doc, "readFile:space:elsewhere/Kai.md")).toBe(false);
  expect(declaresCapability(doc, "readFile:space:.hidden/x.png")).toBe(false);
  await expect(performFlowRead(space, doc, "lib:studio/sheet.png")).rejects.toMatchObject({ status: 403 });
  expect((await runFlowHeadless(space, flowPath)).errors[0].message).toContain("sheet.png");
  for (const address of ["lib:studio/sheet.png", "space:world/face photo#.png", "space:world/Lina/coat.png"]) {
    const key = `readFile:${address}`;
    expect(declaresCapability(doc, key)).toBe(true);
    await grantCapability(space, doc.subject, key);
  }
  const result = await runFlowHeadless(space, flowPath, { everyNode: true });
  expect(result.errors).toEqual([]);
  const { media, prompt } = refsIn(result);
  expect(media).toMatchObject({
    type: "object",
    value: [
      { index: 1, name: "Rory", label: "@image_1", filename: "sheet.png", caption: "Rory, present: sheet" },
      { index: 2, name: "Lina", label: "@image_2", filename: "face photo#.png", caption: "Face" },
      {
        index: 3,
        name: "Lina",
        label: "@image_3",
        filename: "coat.png",
        caption: "Costume",
        note: "/world/Lina/look.md",
      },
    ],
  });
  if (prompt.type !== "prompt") throw new Error("Expected a prompt");
  expect(prompt.images.map((image) => Buffer.from(image.data, "base64").toString())).toEqual(["sheet", "face", "coat"]);
  expect(prompt.text).toContain("- Lina: @image_2 Face. @image_3 Costume.");
  expect(prompt.text).not.toContain(".png");
  expect(prompt.text).toContain("Red coat");
  expect(prompt.text).not.toMatch(/Earlier|Later|Secret|A draft/);
});

it("attaches a library file its text names under that file's own grant, with no folder to match in", async () => {
  const text = "Shot 1: lib:studio/voice #1.mp3 and /world/Lina/coat.png";
  const doc = await flow({ text });
  expect(doc.capabilities).toEqual([]);
  for (const address of ["lib:studio/voice #1.mp3", "space:world/Lina/coat.png"]) {
    expect((await runFlowHeadless(space, flowPath)).errors[0].message).toContain("Permission denied");
    expect(declaresCapability(doc, `readFile:${address}`)).toBe(true);
    await grantCapability(space, doc.subject, `readFile:${address}`);
  }
  expect(declaresCapability(doc, "readFile:space:world/Lina.md")).toBe(false);
  const result = await runFlowHeadless(space, flowPath, { everyNode: true });
  expect(result.errors).toEqual([]);
  const { prompt } = result.outputs[0].values;
  if (prompt.type !== "prompt") throw new Error("Expected a prompt");
  expect(prompt.text).toContain("Shot 1: @audio_1 and @image_1");
  expect(prompt.images.map((image) => Buffer.from(image.data, "base64").toString())).toEqual(["coat"]);
  expect(prompt.audio).toMatchObject([{ path: "lib:studio/voice #1.mp3", mediaType: "audio/mpeg" }]);
});

it("matches no name inside a path, and fails naming a file that isn't there", async () => {
  const doc = await flow({ folderPath: "../world/", text: "Kai: /world/Rory/gone.png" });
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  await grantCapability(space, doc.subject, "readFile:space:world/Rory/gone.png");
  expect((await runFlowHeadless(space, flowPath)).errors[0].message).toContain("world/Rory/gone.png");
  write("world/Rory/gone.png", "found");
  const result = await runFlowHeadless(space, flowPath, { everyNode: true });
  expect(result.errors).toEqual([]);
  expect(result.outputs[0].values.notes).toMatchObject({ value: [{ name: "Kai" }] });
});
