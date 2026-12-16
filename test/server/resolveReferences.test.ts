import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { runFlowHeadless } from "../../src/server/flowRun.ts";
import { grantCapability } from "../../src/server/grants.ts";
import {
  declaresCapability,
  performSandboxRead,
  performSandboxReferenceNotes,
  readSandboxDocument,
} from "../../src/server/sandbox.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { isoVideo, trackHeader } from "../support/videoFixtures.ts";

let space: string;
const flowPath = "tools/references.flow.html";
const query = { text: "Rory and Lina's arrival. Lina, Kai, Marcus and Stone. Future.", stateBy: "scene", at: "160" };

function write(file: string, content: string) {
  mkdirSync(path.dirname(path.join(space, file)), { recursive: true });
  writeFileSync(path.join(space, file), content);
}

function flow(config: Record<string, unknown>) {
  write(
    flowPath,
    serializeFlowFile({
      version: "1.0",
      graph: { nodes: [{ id: "refs", type: "resolveReferences", position: { x: 0, y: 0 }, config }], edges: [] },
    }),
  );
  return readSandboxDocument(space, "flow", flowPath);
}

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
] as const)(
  "resolves only the granted collection %j using the exact sibling folder and inclusive cutoff",
  async (config, grant) => {
    const doc = await flow(config);
    const resolve = (at: string) => performSandboxReferenceNotes(space, doc, "refs", { ...query, at });
    await expect(resolve("160")).rejects.toMatchObject({ status: 403 });
    await grantCapability(space, doc.subject, grant);
    await expect(performSandboxReferenceNotes(space, doc, "other", query)).rejects.toMatchObject({ status: 400 });
    const result = await resolve("160");
    expect(result.properties.map((option) => option.key)).toEqual(["scene"]);
    expect(result.notes.map((note) => [note.name, note.state_path, note.state])).toEqual([
      ["Rory", "/world/Rory/inside.md", "160"],
      ["Lina", "/world/Lina/look.md", "150"],
      ["Kai", "", ""],
    ]);
    expect(result.notes[1].state_body).toContain("Red coat");
    expect((await resolve("120")).notes.map((note) => note.state)).toEqual(["", "90", ""]);
    expect((await performSandboxReferenceNotes(space, doc, "refs", { text: "Lina" })).notes[0].state).toBe("");
    expect((await performSandboxReferenceNotes(space, doc, "refs", { text: "they" })).notes).toEqual([]);
  },
);

it("names a folder by its index note and keeps the last state on the day", async () => {
  write("world/High Street/index.md", "Main location");
  write("world/High Street/one.md", "---\nchanged: '2026-11-26'\n---\nDry");
  write("world/High Street/two.md", "---\nchanged: '2026-11-27T15:30:00Z'\n---\nWet");
  write("world/High Street/three.md", "---\nchanged: '2026-11-28'\n---\nSunny");
  const doc = await flow({ folderPath: "../world" });
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  const result = await performSandboxReferenceNotes(space, doc, "refs", {
    text: "HIGH STREET",
    stateBy: "changed",
    at: "2026-11-27",
  });
  expect(result.properties).toContainEqual({ key: "changed", label: "changed", type: "text" });
  expect(result.notes).toMatchObject([{ name: "High Street", path: "/world/High Street/index.md", state_body: "Wet" }]);
});

it("reads media in main and selected state order with separate file grants and per-kind numbers", async () => {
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
  const doc = await flow({ folderPath: "../world", ...query, text: "Lina" });
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  await expect(performSandboxRead(space, doc, "lib:studio/voice%20%231.mp3")).rejects.toMatchObject({ status: 403 });
  await expect(performSandboxRead(space, doc, "/world/Lina/walk.mp4")).rejects.toMatchObject({ status: 403 });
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
  const result = await runFlowHeadless(space, flowPath);
  expect(result.errors).toEqual([]);
  const { references, prompt } = result.outputs[0].values;
  expect(references).toMatchObject({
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

it("checks each image separately and passes the ledger and pictures on in the same order", async () => {
  const doc = await flow({ folderPath: "../world", ...query });
  await grantCapability(space, doc.subject, "readDocuments:space:world");
  expect(declaresCapability(doc, "readFile:space:elsewhere/Kai.md")).toBe(false);
  expect(declaresCapability(doc, "readFile:space:.hidden/x.png")).toBe(false);
  await expect(performSandboxRead(space, doc, "lib:studio/sheet.png")).rejects.toMatchObject({ status: 403 });
  expect((await runFlowHeadless(space, flowPath)).errors[0].message).toContain("sheet.png");
  for (const address of ["lib:studio/sheet.png", "space:world/face photo#.png", "space:world/Lina/coat.png"]) {
    const key = `readFile:${address}`;
    expect(declaresCapability(doc, key)).toBe(true);
    await grantCapability(space, doc.subject, key);
  }
  const result = await runFlowHeadless(space, flowPath);
  expect(result.errors).toEqual([]);
  const { references, prompt } = result.outputs[0].values;
  expect(references).toMatchObject({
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
  expect(prompt.text).toContain("@image_3 = Lina — Costume");
  expect(prompt.text).not.toContain(".png");
  expect(prompt.text).toContain("Red coat");
  expect(prompt.text).not.toMatch(/Earlier|Later|Secret|A draft/);
});
