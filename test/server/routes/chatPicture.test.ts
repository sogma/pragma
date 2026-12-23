import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newCanvasHtml } from "../../../src/protocol/canvasFile.ts";
import { createSpaceApiRoutes } from "../../../src/server/routes.ts";
import { threadStore } from "../../../src/server/threadStore.ts";
import { registeredSpaceId } from "../../../src/server/threads.ts";
import { openSandboxBackend } from "../../../src/server/workArea/sandboxBackend.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";
import { giveSpaceLibraries } from "../../support/libraries.ts";
import { testStep } from "../../support/workAreaFixtures.ts";

const thread = "a".repeat(32);
const agent = "claude-code";
const poster = "art/poster.canvas.html";
const url = (path: string, scope = "art") => `/api/chat/picture?${new URLSearchParams({ thread, agent, path, scope })}`;
const local = { ownMachine: true, editorSandbox: true, changes: { version: () => "stable" } };
const host = { available: () => true, run: vi.fn() };
let config: string;
let root: string;
let pixels: Buffer;

beforeEach(async () => {
  config = isolateConfig();
  root = tempSpace();
  pixels = await sharp({ create: { width: 4, height: 4, channels: 4, background: "red" } })
    .png()
    .toBuffer();
  for (const folder of ["art", "elsewhere", ".hidden"]) {
    mkdirSync(join(root, folder));
    writeFileSync(join(root, folder, "source.png"), pixels);
  }
});

function canvas(src: string, privateCanvas = false) {
  writeFileSync(
    join(root, poster),
    newCanvasHtml(
      {
        width: 4,
        height: 4,
        layers: [{ name: "Source", src, x: 0, y: 0, opacity: 1 }],
        metadata: privateCanvas ? [{ key: "visibility", values: ["private"] }] : [],
      },
      poster,
    ),
  );
}

describe("ACP picture snapshots", () => {
  const mount = () => createSpaceApiRoutes(root, undefined, { ...local, claudeCode: host });

  it("requires a matching, local agent and refuses other sites and other kinds of files", async () => {
    const target = url("art/source.png");
    for (const app of [
      createSpaceApiRoutes(root, undefined, local),
      createSpaceApiRoutes(root, undefined, { ...local, claudeCode: host, ownMachine: false }),
      createSpaceApiRoutes(root, undefined, { ...local, claudeCode: host, editorSandbox: false }),
    ])
      expect((await app.request(target)).status).toBe(404);
    const app = mount();
    expect((await app.request(target.replace(agent, "codex"))).status).toBe(403);
    expect((await app.request(target, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await app.request(url("art/note.md"))).status).toBe(415);
    expect((await app.request(url(".hidden/source.png", ""))).ok).toBe(false);
    expect((await app.request(url("elsewhere/source.png"))).status).toBe(403);
    const response = await app.request(target);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(pixels);
    expect(await threadStore().read(registeredSpaceId(root), thread)).toBeUndefined();
    expect(host.run).not.toHaveBeenCalled();
  });

  it("uses saved folders and rechecks layer permissions even on a cached picture", async () => {
    const app = mount();
    const spaceId = registeredSpaceId(root);
    const read = () => app.request(url(poster, ""));
    canvas("../elsewhere/source.png");
    await threadStore().append(spaceId, thread, [
      { type: "created", at: 1, scope: "art", agent, sandboxId: "default" },
    ]);
    expect((await read()).status).toBe(403);
    await threadStore().append(spaceId, thread, [{ type: "allowed", at: 2, folder: "elsewhere" }]);
    const picture = await read();
    expect(picture.status).toBe(200);
    expect(picture.headers.get("content-type")).toBe("image/png");
    await threadStore().append(spaceId, thread, [{ type: "disallowed", at: 3, folder: "elsewhere" }]);
    expect((await read()).status).toBe(403);
    canvas("source.png", true);
    expect((await read()).status).toBe(404);
  });

  it("refuses a library picture both directly and through a space canvas", async () => {
    const path = tempDir();
    writeFileSync(join(path, "source.png"), pixels);
    giveSpaceLibraries(config, root, [{ id: "assets", label: "Assets", path, access: "read-only" }]);
    const app = mount();
    const source = "lib:assets/source.png";
    canvas(source);
    expect((await app.request(url(source, ""))).status).toBe(403);
    expect((await app.request(url(poster, ""))).status).toBe(403);
  });

  it("reads a pending output in the working view without keeping it", async () => {
    const app = mount();
    const backend = await openSandboxBackend({ spaceRoot: root, spaceId: registeredSpaceId(root) });
    const set = backend.begin(backend.thread(thread));
    const job = { set, jobId: "job", step: testStep, inputs: "approved", path: "art/output.png" };
    await backend.reserveJob(job, () => undefined);
    await backend.settleJob(job, pixels, () => undefined);
    const response = await app.request(url(job.path));
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(pixels);
    expect(existsSync(join(root, job.path))).toBe(false);
  });
});
