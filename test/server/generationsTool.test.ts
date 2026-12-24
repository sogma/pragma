import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  recordCall,
  recordJobEnd,
  recordMove,
  recordRead,
  recordRun,
  spaceIdOf,
} from "../../src/server/generationLog.ts";
import { describeGenerations, generationsTool, readGenerations } from "../../src/server/generationsTool.ts";
import type { JobRecord } from "../../src/server/jobs.ts";
import { createSpaceReader } from "../../src/server/spaceReader.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// The log as the assistant and agents read it: runs put back together, paths
// followed through moves, and nothing shown that the reader couldn't read.

let space: string;
let spaceId: string;

function write(relative: string, content: string): void {
  const file = path.join(space, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const reader = (scope = "") =>
  createSpaceReader({
    spaceRoot: space,
    scope,
    where: "the space",
    limits: { answer: 20_000, matches: 50, line: 200 },
  });

const flowRun = async (flow: string, run: string, calls: { node: string; failed?: boolean }[]) => {
  await recordRun(spaceId, { flow, run, event: "start", started: "graph" });
  for (const { node, failed } of calls) {
    await recordCall(spaceId, {
      media: "text",
      flow,
      run,
      node,
      model: "test/m",
      prompt: `prompt of ${node}`,
      reply: failed ? undefined : `reply of ${node}`,
      outcome: failed ? "failed" : "answered",
      ...(failed ? { error: "The model refused" } : {}),
    });
  }
  await recordRun(spaceId, {
    flow,
    run,
    event: "end",
    outcome: calls.some((call) => call.failed) ? "failed" : "finished",
  });
};

beforeEach(() => {
  isolateConfig();
  space = tempSpace("pragma-generations-");
  spaceId = spaceIdOf(space) as string;
  write("names.flow.html", "<!DOCTYPE html>\n");
  write("shots/plan.flow.html", "<!DOCTYPE html>\n");
  write("cast/lina.md", "# Lina\n");
  write("cast/secret.md", "---\nvisibility: private\n---\n\nThe secret.\n");
});

describe("readGenerations", () => {
  it("totals reported text calls in the selected run or node, leaving out media costs", async () => {
    const common = { flow: "names.flow.html", run: "r1", model: "test/m", outcome: "answered" } as const;
    await recordCall(spaceId, { ...common, media: "text", node: "a", usage: { input: 500, output: 4 } });
    await recordCall(spaceId, { ...common, media: "image", node: "b" });
    await recordCall(spaceId, { ...common, media: "options", node: "c", usage: { input: 700, output: 5 } });
    const text = describeGenerations(await readGenerations(spaceId, reader(), {}, false), {});
    expect(text).toContain("Text total · 1,200 tokens in · 9 out");
    expect(text).not.toContain("partial");
    const filtered = describeGenerations(await readGenerations(spaceId, reader(), { node: "a" }, false), {});
    expect(filtered).toContain("500 tokens in · 4 out");
    expect(filtered).not.toContain("Text total");
  });

  it("reports Context preparation separately from the model call", async () => {
    await recordCall(spaceId, {
      media: "text",
      flow: "names.flow.html",
      model: "test/m",
      outcome: "answered",
      contextPrepMs: 12,
      ms: 3400,
    });
    const entries = await readGenerations(spaceId, reader(), {}, false);
    expect(describeGenerations(entries, {})).toContain("after 3.4 s, context prepared in 12 ms");
  });

  it("puts a run back together, its job's call ending as the job did", async () => {
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }]);
    await recordRead(spaceId, { flow: "names.flow.html", run: "r1", path: "cast/lina.md" });
    await recordCall(spaceId, {
      media: "image",
      flow: "names.flow.html",
      run: "r1",
      node: "img-1",
      model: "test/i",
      prompt: "A fox",
      outcome: "started",
      job: "job-1",
    });
    await recordJobEnd({ id: "job-1", spaceId, stage: "saved", folder: "renders", file: "fox.png" } as JobRecord);

    const [entry] = await readGenerations(spaceId, reader(), {}, false);
    expect(entry).toMatchObject({
      type: "run",
      run: "r1",
      flow: "names.flow.html",
      started: "graph",
      outcome: "finished",
      reads: ["cast/lina.md"],
      calls: [
        { node: "gen-1", prompt: "prompt of gen-1", reply: "reply of gen-1", outcome: "answered" },
        { node: "img-1", outcome: "saved", outputs: ["renders/fox.png"] },
      ],
    });
    expect(entry).not.toHaveProperty("withheld");
  });

  it("finds a run under its Flow's new path, a move in the same moment included", async () => {
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }]);
    await recordMove(spaceId, "names.flow.html", "tools/names.flow.html");
    write("tools/names.flow.html", "<!DOCTYPE html>\n");

    const found = await readGenerations(spaceId, reader(), { flow: "tools/names.flow.html" }, false);
    expect(found).toMatchObject([{ run: "r1", flow: "tools/names.flow.html" }]);
    expect(await readGenerations(spaceId, reader(), { flow: "names.flow.html" }, false)).toEqual([]);
  });

  it("leaves out the prompts and replies of a run that read a file the reader can't see", async () => {
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }]);
    await recordRead(spaceId, { flow: "names.flow.html", run: "r1", path: "cast/secret.md" });
    await recordRead(spaceId, { flow: "names.flow.html", run: "r1", path: "cast/lina.md" });

    const entries = await readGenerations(spaceId, reader(), {}, false);
    expect(entries).toMatchObject([{ withheld: true, reads: ["cast/lina.md"], calls: [{ withheld: true }] }]);
    const [entry] = entries;
    expect(entry.type === "run" && entry.calls[0]).not.toHaveProperty("prompt");
    expect(describeGenerations(entries, {})).toContain("left out: they used files you can't see");
  });

  it("shows no run of a Flow outside the reader's scope", async () => {
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }]);
    await flowRun("shots/plan.flow.html", "r2", [{ node: "gen-1" }]);
    expect(await readGenerations(spaceId, reader("shots"), {}, false)).toMatchObject([{ run: "r2" }]);
  });

  it("narrows to one node's calls, or to what failed", async () => {
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }, { node: "gen-2", failed: true }]);
    await flowRun("names.flow.html", "r2", [{ node: "gen-1" }]);

    const node = await readGenerations(spaceId, reader(), { node: "gen-2" }, false);
    expect(node).toMatchObject([{ run: "r1", calls: [{ node: "gen-2", outcome: "failed" }] }]);
    expect(node[0].type === "run" && node[0].calls).toHaveLength(1);
    expect(await readGenerations(spaceId, reader(), { failed: true }, false)).toMatchObject([{ run: "r1" }]);
    expect(await readGenerations(spaceId, reader(), {}, false)).toMatchObject([{ run: "r2" }, { run: "r1" }]);
    expect(await readGenerations(spaceId, reader(), { limit: 1 }, false)).toMatchObject([{ run: "r2" }]);
  });

  it("gives the assistant's own calls only where threads may be read", async () => {
    await recordCall(spaceId, {
      media: "turn",
      thread: "c1",
      scope: "",
      model: "test/m",
      outcome: "answered",
      steps: 2,
    });
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }]);

    expect(await readGenerations(spaceId, reader(), { assistant: true }, true)).toMatchObject([
      { type: "call", thread: "c1", steps: 2 },
    ]);
    expect(await readGenerations(spaceId, reader(), { assistant: true }, false)).toEqual([]);
    expect(await readGenerations(spaceId, reader(), {}, true)).toMatchObject([{ type: "run", run: "r1" }]);
  });
});

describe("the read_generations tool", () => {
  it("tells a run's start, calls and end as lines a model reads", async () => {
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }, { node: "gen-2", failed: true }]);
    const answer = await generationsTool(space, reader(), { threads: false }).run({ flow: "names.flow.html" });

    expect(answer).toMatch(/^Run at \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}, started from the graph; failed after/);
    expect(answer).toContain("  gen-1, Generate Text: on test/m, answered");
    expect(answer).toContain("    Prompt: prompt of gen-1");
    expect(answer).toContain("    Reply: reply of gen-1");
    expect(answer).toContain("    Error: The model refused");
  });

  it("says the log is off, and reads nothing kept from before, while it's off", async () => {
    await flowRun("names.flow.html", "r1", [{ node: "gen-1" }]);
    saveGlobalConfig({ ...loadGlobalConfig(), keepGenerationLog: false });
    expect(await generationsTool(space, reader(), { threads: true }).run({})).toBe(
      "The generation log is off, so no runs are kept to read. Turn on Log generations in Settings → AI Models.",
    );
  });

  it("says when the log holds nothing the reader can see", async () => {
    const tool = generationsTool(space, reader(), { threads: false });
    expect(await tool.run({ failed: true })).toBe(
      "The generation log holds no failed Flow runs from the last 7 days that you can see.",
    );
  });
});
