import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  moveCanvasStarts,
  recordCall,
  recordJobEnd,
  recordRun,
  spaceIdOf,
  traceOf,
  withoutSecrets,
} from "../../src/server/generationLog.ts";
import { generationStore } from "../../src/server/generationStore.ts";
import type { JobRecord } from "../../src/server/jobs.ts";
import { spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

// What the generation log keeps of each call: where it came from, what went
// and came back, cut to size, with no secret in it.

let space: string;
let spaceId: string;

beforeEach(() => {
  isolateConfig();
  space = tempSpace();
  spaceId = spaceIdOf(space) as string;
});

const lines = () => generationStore().read(spaceId, 0);

describe("withoutSecrets", () => {
  it("takes out keys, tokens, signatures and passwords, and leaves the rest", () => {
    expect(withoutSecrets("Incorrect API key provided: sk-proj-abcdefghijklmnop1234")).toBe(
      "Incorrect API key provided: [removed]",
    );
    expect(withoutSecrets("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc")).not.toContain("eyJ");
    expect(withoutSecrets("GET https://cdn.example.com/a.png?X-Amz-Signature=abc123&X-Amz-Expires=60 failed")).toBe(
      "GET https://cdn.example.com/a.png?[removed] failed",
    );
    expect(withoutSecrets("at https://user:hunter22@example.com/x")).toBe("at https://[removed]@example.com/x");
    expect(withoutSecrets('{"api_key": "abcdef123456"}')).toBe('{"api_key": "[removed]"}');
    const plain = "max_tokens: 4096 is over the limit; see https://example.com/docs?page=2";
    expect(withoutSecrets(plain)).toBe(plain);
  });
});

describe("traceOf", () => {
  it("keeps a short id and leaves out anything else", () => {
    expect(traceOf({ run: "r-1", node: "gen-1" })).toEqual({ run: "r-1", node: "gen-1" });
    expect(traceOf({ run: "../x", node: 3 })).toEqual({});
  });
});

describe("moveCanvasStarts", () => {
  it("renames a run's canvas start to graph, and leaves every other line", async () => {
    const at = Date.now();
    const kept = [
      { id: "1", spaceId, at, kind: "run", run: "r1", event: "start", started: "canvas" },
      { id: "2", spaceId, at, kind: "run", run: "r2", event: "start", started: "app" },
      { id: "3", spaceId, at, kind: "call", run: "r1", prompt: "canvas", started: "canvas" },
    ];
    for (const line of kept) await generationStore().append(line);
    await moveCanvasStarts();
    expect(await lines()).toEqual([{ ...kept[0], started: "graph" }, kept[1], kept[2]]);
  });
});

describe("recordCall", () => {
  it("keeps where a call came from and what went and came back, its error without secrets", async () => {
    await recordCall(spaceId, {
      media: "text",
      flow: "a.flow.html",
      run: "r1",
      node: "gen-1",
      model: "test/m",
      prompt: "Name a fox",
      reply: "Vesper",
      outcome: "failed",
      error: "401: Incorrect API key provided: sk-abcdefghijklmnopqrstu",
      warnings: [],
    });
    const [line] = await lines();
    expect(line).toMatchObject({
      spaceId,
      kind: "call",
      media: "text",
      flow: "a.flow.html",
      run: "r1",
      node: "gen-1",
      prompt: "Name a fox",
      reply: "Vesper",
      error: "401: Incorrect API key provided: [removed]",
    });
    expect(line).not.toHaveProperty("warnings");
  });

  it("cuts a long prompt, saying how long it was", async () => {
    await recordCall(spaceId, { media: "text", model: "m", prompt: "x".repeat(5000), outcome: "answered" });
    const [line] = await lines();
    expect(line.prompt).toBe(`${"x".repeat(4000)}… (5,000 characters in all)`);
  });

  it("keeps a run's calls short past its hundredth", async () => {
    for (let n = 0; n < 101; n++) {
      await recordCall(spaceId, { media: "text", run: "loop", model: "m", prompt: `item ${n}`, outcome: "answered" });
    }
    const kept = await lines();
    expect(kept[99]).toMatchObject({ prompt: "item 99" });
    expect(kept[100]).toMatchObject({ short: true, outcome: "answered" });
    expect(kept[100]).not.toHaveProperty("prompt");
  });

  it("writes nothing for a space that isn't registered", async () => {
    await recordCall(spaceIdOf(tempDir()), { media: "text", model: "m", outcome: "answered" });
    expect(await lines()).toEqual([]);
  });
});

describe("recordRun and recordJobEnd", () => {
  it("keeps a run's failed nodes without secrets, and a job's end with its file", async () => {
    await recordRun(spaceId, {
      flow: "a.flow.html",
      run: "r1",
      event: "end",
      outcome: "failed",
      errors: [{ node: "gen-1", message: "token=abcdef123456 was refused" }],
    });
    await recordJobEnd({
      id: "job-1",
      spaceId,
      stage: "saved",
      folder: "renders",
      file: "fox 2.png",
    } as JobRecord);
    const [run, job] = await lines();
    expect(run).toMatchObject({ kind: "run", errors: [{ node: "gen-1", message: "token=[removed] was refused" }] });
    expect(job).toMatchObject({ kind: "job", job: "job-1", outcome: "saved", output: "renders/fox 2.png" });
  });
});

describe("with the generation log off", () => {
  const request = (url: string, init?: RequestInit) =>
    spaceRoutes(createServedSpace(space), { ownMachine: true })().request(url, init);
  const setting = (keepGenerationLog: boolean) =>
    request("/api/generations/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keepGenerationLog }),
    });

  it("is on until turned off, and keeps nothing while off", async () => {
    expect(await (await request("/api/generations/settings")).json()).toEqual({ keepGenerationLog: true });
    expect((await setting(false)).status).toBe(204);
    expect(await (await request("/api/generations/settings")).json()).toEqual({ keepGenerationLog: false });
    expect(loadGlobalConfig().keepGenerationLog).toBe(false);

    await recordCall(spaceId, { media: "text", model: "m", outcome: "answered" });
    expect(await lines()).toEqual([]);
    await setting(true);
    expect(loadGlobalConfig()).not.toHaveProperty("keepGenerationLog");
    await recordCall(spaceId, { media: "text", model: "m", outcome: "answered" });
    expect(await lines()).toHaveLength(1);
  });

  it("refuses a setting that isn't true or false", async () => {
    const bad = await request("/api/generations/settings", { method: "POST", body: JSON.stringify({}) });
    expect(bad.status).toBe(400);
  });

  it("clears every line the space keeps", async () => {
    await recordCall(spaceId, { media: "text", model: "m", outcome: "answered" });
    expect((await request("/api/generations/clear", { method: "POST" })).status).toBe(204);
    expect(await lines()).toEqual([]);
  });
});
