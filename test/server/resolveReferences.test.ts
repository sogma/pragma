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
