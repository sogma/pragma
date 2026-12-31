import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { agentModelRef } from "../../src/protocol/agentSetup.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { computeFlowCapabilities } from "../../src/protocol/flowNodes.ts";
import { localDay } from "../../src/protocol/localDay.ts";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { flowCapabilityKey } from "../../src/protocol/types.ts";
import { activitySince } from "../../src/server/activityLog.ts";
import {
  describeSpends,
  FlowAlreadyRunningError,
  FlowUnreadableError,
  runFlowHeadless,
  UnattendedRunRefusedError,
} from "../../src/server/flowRun.ts";
import { grantCapability, setUnattended } from "../../src/server/grants.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { BROKEN_FLOW } from "../support/brokenFlow.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";
import { copyTemplateSpace, type TemplateSpace } from "../support/templateSpace.ts";

// Config and grants are install-global, so this points PRAGMA_CONFIG_DIR at a
// temp directory — see loadConfig.ts.
let space: string;

const FLOW_PATH = "notes.flow.html";

// A two-node graph: read a note, show it. Enough to exercise a real
// capability check without a model call or a picker. `exposed` marks the
// output ports a human picked with right-click → Expose.
function writeFlow(exposed?: { nodeId: string; ports: string[] }): void {
  writeFileSync(
    path.join(space, FLOW_PATH),
    serializeFlowFile({
      version: "1.0",
      name: "Notes",
      graph: {
        nodes: [
          {
            id: "load-1",
            type: "loadNote",
            position: { x: 0, y: 0 },
            config: { notePath: "note.md" },
            ...(exposed?.nodeId === "load-1" ? { exposed: exposed.ports } : {}),
          },
          {
            id: "show-1",
            type: "showText",
            position: { x: 200, y: 0 },
            config: {},
            ...(exposed?.nodeId === "show-1" ? { exposed: exposed.ports } : {}),
          },
        ],
        edges: [{ id: "e1", source: "load-1", sourcePort: "raw", target: "show-1", targetPort: "text" }],
      },
    }),
  );
}

// A flow's grants are pinned to its capability digest (protocol.md's Grant
// storage), so a test that grants has to name the digest of the graph it
// just wrote, exactly as the graph does.
async function grantOnDisk(capabilityKey: string): Promise<void> {
  const { graph } = await readFlowFile(path.join(space, FLOW_PATH));
  await grantCapability(space, { path: FLOW_PATH, contentHash: capabilityDigest(graph) }, capabilityKey);
}

beforeEach(() => {
  isolateConfig();
  space = tempSpace("pragma-flowrun-space-");
  mkdirSync(path.join(space, ".pragma"), { recursive: true });
  writeFileSync(path.join(space, "note.md"), "the note body");
  writeFlow();
});

describe("runFlowHeadless", () => {
  it.each([
    { agent: "codex", grant: "useCodex", follow: true },
    { agent: "claude-subscription", grant: "useClaudeCode", follow: false },
    { agent: "antigravity", grant: "useAntigravity", follow: false },
    { agent: "antigravity", grant: "useAntigravity", follow: true },
  ] as const)("refuses $agent even with both grants (default: $follow)", async ({ agent, grant, follow }) => {
    const model = agentModelRef(agent, "model");
    if (follow) saveGlobalConfig({ ...loadGlobalConfig(), defaultTextModel: model });
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Local only",
        graph: {
          nodes: [
            { id: "prompt", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hi" } },
            { id: "gen", type: "generateText", position: { x: 200, y: 0 }, config: follow ? {} : { model } },
          ],
          edges: [{ id: "e1", source: "prompt", sourcePort: "prompt", target: "gen", targetPort: "prompt" }],
        },
      }),
    );
    await grantOnDisk("generateText");
    await grantOnDisk(grant);
    const outcome = await runFlowHeadless(space, FLOW_PATH);
    expect(outcome.errors).toEqual([{ nodeId: "gen", message: expect.stringContaining("local editor") }]);
  });

  // The policy: consult the space's existing grants, never prompt, never
  // auto-grant. A headless runner can only exercise what a human already
  // approved at the graph — it can never widen what a flow may do.
  it("refuses a capability the flow has not been granted, naming what it wanted", async () => {
    const outcome = await runFlowHeadless(space, FLOW_PATH);

    expect(outcome.errors.map((entry) => entry.nodeId)).toEqual(["load-1", "show-1"]);
    expect(outcome.errors[0].message).toMatch(/Permission denied to read "note\.md"/);
    // The failure propagates rather than the downstream node running on a
    // missing input.
    expect(outcome.errors[1].message).toMatch(/upstream node "load-1" failed/);
  });

  it("runs once the capability is granted, and reports the graph's results", async () => {
    await grantOnDisk("readFile:space:note.md");

    const outcome = await runFlowHeadless(space, FLOW_PATH, { everyNode: true });

    expect(outcome.errors).toEqual([]);
    expect(outcome.outputs.find((entry) => entry.nodeId === "load-1")?.values.raw).toEqual({
      type: "text",
      value: "the note body",
    });
    // Nothing is exposed, so the flow declares no results — the values are
    // still in `outputs` for --all, but none of them is an answer.
    expect(outcome.results).toEqual([]);
    expect(outcome.outputs.map((entry) => entry.nodeId)).toEqual(["load-1", "show-1"]);
  });

  // The flow's own declaration of what it produces, reusing App mode's Expose
  // rather than inventing a second notion of "the output".
  // A gone Table fails its node as a gone note does, rather than reading as
  // an empty one the rest of the run carries on with.
  it("fails a loader whose Table is gone, naming it by kind", async () => {
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Notes",
        graph: {
          nodes: [
            { id: "rows-1", type: "loadTableRows", position: { x: 0, y: 0 }, config: { tablePath: "gone.table.html" } },
          ],
          edges: [],
        },
      }),
    );
    await grantOnDisk("readFile:space:gone.table.html");

    const outcome = await runFlowHeadless(space, FLOW_PATH);

    expect(Object.fromEntries(outcome.errors.map((entry) => [entry.nodeId, entry.message]))).toEqual({
      "rows-1": expect.stringContaining('No table at "gone.table.html"'),
    });
  });

  it("returns the exposed output ports when the flow declares any", async () => {
    writeFlow({ nodeId: "load-1", ports: ["raw"] });
    await grantOnDisk("readFile:space:note.md");

    const outcome = await runFlowHeadless(space, FLOW_PATH);

    expect(outcome.results).toEqual([
      { nodeId: "load-1", nodeType: "loadNote", port: "raw", value: { type: "text", value: "the note body" } },
    ]);
  });

  // `exposed` mixes port ids with config keys, so a config key must not be
  // mistaken for a result.
  it("ignores an exposed config field, which is an input and not a result", async () => {
    writeFlow({ nodeId: "load-1", ports: ["notePath"] });
    await grantOnDisk("readFile:space:note.md");

    const outcome = await runFlowHeadless(space, FLOW_PATH);

    expect(outcome.results).toEqual([]);
  });

  // Capability grants say what a run may touch; a caller that is not the
  // owner at a terminal also needs leave to start one with nobody watching.
  it("refuses an unattended run until the flow is allowed one", async () => {
    await grantOnDisk("readFile:space:note.md");
    await expect(runFlowHeadless(space, FLOW_PATH, { unattended: true })).rejects.toThrow(UnattendedRunRefusedError);

    const { graph } = await readFlowFile(path.join(space, FLOW_PATH));
    await setUnattended(space, { path: FLOW_PATH, contentHash: capabilityDigest(graph) }, true);
    const outcome = await runFlowHeadless(space, FLOW_PATH, { unattended: true });
    expect(outcome.errors).toEqual([]);
  });

  it("runs unattended through the leave's last day, and refuses after it naming that day", async () => {
    await grantOnDisk("readFile:space:note.md");
    const { graph } = await readFlowFile(path.join(space, FLOW_PATH));
    const subject = { path: FLOW_PATH, contentHash: capabilityDigest(graph) };
    await setUnattended(space, subject, true, localDay(new Date()));
    expect((await runFlowHeadless(space, FLOW_PATH, { unattended: true })).errors).toEqual([]);

    await setUnattended(space, subject, true, "2020-01-31");
    await expect(runFlowHeadless(space, FLOW_PATH, { unattended: true })).rejects.toThrow(
      `${FLOW_PATH} was allowed to run unattended until 2020-01-31. Allow it again in the flow's Permissions.`,
    );
  });

  // An input naming a different file is checked against the grants like any
  // other read, so a caller can only point a flow at what was approved.
  it("checks a path supplied as an input against the grants", async () => {
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Image",
        graph: {
          nodes: [
            {
              id: "image-1",
              type: "loadImage",
              position: { x: 0, y: 0 },
              config: { imagePath: "approved.png" },
              exposed: ["imagePath"],
            },
          ],
          edges: [],
        },
      }),
    );
    await grantOnDisk("readFile:space:approved.png");

    const outcome = await runFlowHeadless(space, FLOW_PATH, { inputs: { "image-1.imagePath": "other.png" } });
    expect(outcome.errors).toEqual([{ nodeId: "image-1", message: 'Permission denied to read "other.png"' }]);
  });

  it("refuses a path outside the space", async () => {
    await expect(runFlowHeadless(space, "../escape.flow.html")).rejects.toThrow();
  });

  // Nobody is there to ask, so a path a wire chose runs only once a user
  // allowed that one file at the graph.
  it("reads a path a wire brings, from the Flow's folder, only once that file is granted", async () => {
    mkdirSync(path.join(space, "tools"));
    writeFileSync(
      path.join(space, "tools", "wired.flow.html"),
      serializeFlowFile({
        version: "1.0",
        name: "Wired",
        graph: {
          nodes: [
            { id: "where", type: "prompt", position: { x: 0, y: 0 }, config: { text: "../note.md" } },
            { id: "load-1", type: "loadNote", position: { x: 0, y: 0 }, config: {} },
          ],
          edges: [{ id: "e1", source: "where", sourcePort: "text", target: "load-1", targetPort: "path" }],
        },
      }),
    );

    const refused = await runFlowHeadless(space, "tools/wired.flow.html");
    expect(refused.errors).toEqual([{ nodeId: "load-1", message: 'Permission denied to read "space:note.md"' }]);

    const { graph } = await readFlowFile(path.join(space, "tools", "wired.flow.html"));
    await grantCapability(
      space,
      { path: "tools/wired.flow.html", contentHash: capabilityDigest(graph) },
      "readFile:space:note.md",
    );
    const outcome = await runFlowHeadless(space, "tools/wired.flow.html", { everyNode: true });
    expect(outcome.errors).toEqual([]);
    expect(outcome.outputs.find((entry) => entry.nodeId === "load-1")?.values.raw).toEqual({
      type: "text",
      value: "the note body",
    });
  });
});

// A model endpoint that never answers, so a run is reliably still in flight.
describe("an unattended run in flight", () => {
  let hung: Server;
  let requestsSeen: number;
  let requestClosed: boolean;

  beforeEach(async () => {
    requestsSeen = 0;
    requestClosed = false;
    hung = createServer((req) => {
      requestsSeen++;
      req.on("close", () => (requestClosed = true));
    });
    await new Promise<void>((resolve) => hung.listen(0, "127.0.0.1", resolve));
    const port = (hung.address() as { port: number }).port;
    saveGlobalConfig({
      ...loadGlobalConfig(),
      modelProviders: [{ id: "hung", kind: "openai", baseURL: `http://127.0.0.1:${port}/v1`, textModels: ["m"] }],
    });
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Hang",
        graph: {
          nodes: [
            { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hi" } },
            { id: "gen-1", type: "generateText", position: { x: 0, y: 0 }, config: { model: "hung/m" } },
          ],
          edges: [{ id: "e1", source: "prompt-1", sourcePort: "prompt", target: "gen-1", targetPort: "prompt" }],
        },
      }),
    );
    await grantOnDisk("generateText");
    const { graph } = await readFlowFile(path.join(space, FLOW_PATH));
    await setUnattended(space, { path: FLOW_PATH, contentHash: capabilityDigest(graph) }, true);
  });

  afterEach(() => {
    hung.closeAllConnections();
    hung.close();
  });

  it("reports token usage on the run and its activity without changing the generated ports", async () => {
    hung.once("request", (_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 64, completion_tokens: 2, total_tokens: 66 },
        }),
      );
    });
    const { cursor } = activitySince();
    const outcome = await runFlowHeadless(space, FLOW_PATH, { unattended: true, everyNode: true });
    expect(outcome.errors).toEqual([]);
    expect(outcome.usage).toMatchObject({ input: 64, output: 2 });
    expect(activitySince(cursor).entries.at(-1)?.content).toContain("64 tokens in");
    expect(outcome.outputs.at(-1)?.values.details).not.toHaveProperty("value.usage");
  });

  // One at a time per flow, and a caller that goes away takes its run with it
  // — the model request included, so nothing keeps spending.
  it("refuses a second run, and stops when its caller stops waiting", async () => {
    const caller = new AbortController();
    const first = runFlowHeadless(space, FLOW_PATH, { unattended: true, signal: caller.signal });
    await vi.waitFor(() => expect(requestsSeen).toBeGreaterThan(0));

    await expect(runFlowHeadless(space, FLOW_PATH, { unattended: true })).rejects.toThrow(FlowAlreadyRunningError);

    caller.abort();
    expect((await first).errors).toEqual([{ nodeId: "gen-1", message: "the caller stopped waiting for the run" }]);
    await vi.waitFor(() => expect(requestClosed).toBe(true));

    // Finished, so the flow can run again.
    const again = new AbortController();
    const next = runFlowHeadless(space, FLOW_PATH, { unattended: true, signal: again.signal });
    again.abort();
    await expect(next).resolves.toBeDefined();
  });
});

// The graph's grant-checked write, through the same code: a Prompt's text,
// passed by the caller, written over a note.
describe("a headless run with a Write Note", () => {
  beforeEach(() => {
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Writer",
        graph: {
          nodes: [
            { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" }, exposed: ["text"] },
            { id: "write-1", type: "writeNote", position: { x: 200, y: 0 }, config: { notePath: "note.md" } },
          ],
          edges: [{ id: "e1", source: "prompt-1", sourcePort: "text", target: "write-1", targetPort: "text" }],
        },
      }),
    );
  });

  it("writes nothing until a human granted the write", async () => {
    const outcome = await runFlowHeadless(space, FLOW_PATH);
    expect(outcome.errors[0].message).toMatch(/Permission denied to write "note\.md"/);
    expect(readFileSync(path.join(space, "note.md"), "utf8")).toBe("the note body");
  });

  it("then writes the text the caller passed", async () => {
    await grantOnDisk("writeDocument:space:note.md");
    const outcome = await runFlowHeadless(space, FLOW_PATH, { inputs: { "prompt-1.text": "written headless" } });
    expect(outcome.errors).toEqual([]);
    expect(readFileSync(path.join(space, "note.md"), "utf8")).toBe("written headless");
  });
});

// The graph's locked append, through the same code: a Prompt's text, passed
// by the caller, added to the end of a note.
describe("a headless run with an Add to Note", () => {
  beforeEach(() => {
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Logger",
        graph: {
          nodes: [
            { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" }, exposed: ["text"] },
            { id: "add-1", type: "addToNote", position: { x: 200, y: 0 }, config: { notePath: "note.md" } },
          ],
          edges: [{ id: "e1", source: "prompt-1", sourcePort: "text", target: "add-1", targetPort: "text" }],
        },
      }),
    );
  });

  it("adds nothing until a human granted the write, then the text the caller passed", async () => {
    const denied = await runFlowHeadless(space, FLOW_PATH);
    expect(denied.errors[0].message).toMatch(/Permission denied to write "note\.md"/);
    await grantOnDisk("writeDocument:space:note.md");
    const outcome = await runFlowHeadless(space, FLOW_PATH, { inputs: { "prompt-1.text": "- added headless" } });
    expect(outcome.errors).toEqual([]);
    expect(readFileSync(path.join(space, "note.md"), "utf8")).toBe("the note body\n- added headless\n");
  });
});

// The same grant-checked append the graph makes: a Prompt's text, passed by
// the caller, as a new row's cell.
describe("a headless run with an Add Row", () => {
  beforeEach(() => {
    writeFileSync(
      path.join(space, "log.table.html"),
      serializeTableFile({
        version: "1.0",
        name: "Log",
        columns: [{ id: "entry", label: "Entry", type: "text" }],
        rows: [],
      }),
    );
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Logger",
        graph: {
          nodes: [
            { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" }, exposed: ["text"] },
            {
              id: "object-1",
              type: "makeObject",
              position: { x: 200, y: 0 },
              config: { tablePath: "log.table.html", columns: [{ id: "entry", label: "Entry", type: "text" }] },
            },
            { id: "add-1", type: "addRow", position: { x: 400, y: 0 }, config: { tablePath: "log.table.html" } },
          ],
          edges: [
            { id: "e1", source: "prompt-1", sourcePort: "text", target: "object-1", targetPort: "entry" },
            { id: "e2", source: "object-1", sourcePort: "object", target: "add-1", targetPort: "row" },
          ],
        },
      }),
    );
  });

  it("adds nothing until a human granted the write, then adds the row", async () => {
    const denied = await runFlowHeadless(space, FLOW_PATH);
    expect(denied.errors[0].message).toMatch(/Permission denied to write "log\.table\.html"/);

    await grantOnDisk("writeDocument:space:log.table.html");
    const outcome = await runFlowHeadless(space, FLOW_PATH, { inputs: { "prompt-1.text": "logged headless" } });
    expect(outcome.errors).toEqual([]);
    expect(readFileSync(path.join(space, "log.table.html"), "utf8")).toMatch(
      /<tr data-id="r_[0-9a-f]{8}"><td>logged headless<\/td><\/tr>/,
    );
  });
});

describe("a headless run's activity entry", () => {
  it("totals what the run's image calls spent, and counts the reused", async () => {
    const priced = {
      media: "image" as const,
      model: "h/soul_2",
      path: "art/a.png",
      reused: false,
      cost: { amount: 0.12, unit: "credits" },
    };
    expect(
      describeSpends([
        priced,
        priced,
        { media: "image", model: "h/soul_2", path: "art/b.png", reused: false },
        { media: "image", model: "h/soul_2", path: "art/c.png", reused: true },
      ]),
    ).toEqual([
      "Spent 0.24 credits on 2 images",
      "1 image generated at a price the provider didn't name",
      "1 image reused, nothing spent",
    ]);
    expect(describeSpends([])).toEqual([]);
  });

  // A video's price is the quote asked before its job, which the charge can differ from.
  it("totals what its video calls were quoted, apart from its images", async () => {
    expect(
      describeSpends([
        {
          media: "video",
          model: "h/seedance1_5",
          path: "clips/a.mp4",
          reused: false,
          cost: { amount: 2.4, unit: "credits" },
        },
        {
          media: "image",
          model: "h/soul_2",
          path: "art/a.png",
          reused: false,
          cost: { amount: 0.12, unit: "credits" },
        },
        { media: "video", model: "h/seedance1_5", path: "clips/a.mp4", reused: true },
      ]),
    ).toEqual(["Spent 0.12 credits on 1 image", "Quoted 2.4 credits for 1 video", "1 video reused, nothing spent"]);
  });
});

// Only an editor moves a value on after a run it started (protocol.md,
// Execution): a caller outside the host gets the value as stored, and the
// Flow's file is left as it was.
describe("a headless run with an Int", () => {
  it("gives the stored value, a supplied one for that run only, and writes nothing into the Flow", async () => {
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Count",
        graph: {
          nodes: [
            {
              id: "int-1",
              type: "int",
              position: { x: 0, y: 0 },
              config: { value: "5", control: "increment" },
              exposed: ["value", "int"],
            },
          ],
          edges: [],
        },
      }),
    );
    const before = readFileSync(path.join(space, FLOW_PATH), "utf8");
    const result = { nodeId: "int-1", nodeType: "int", port: "int" };

    expect((await runFlowHeadless(space, FLOW_PATH)).results).toEqual([
      { ...result, value: { type: "number", value: 5 } },
    ]);
    expect((await runFlowHeadless(space, FLOW_PATH, { inputs: { "int-1.value": 40 } })).results).toEqual([
      { ...result, value: { type: "number", value: 40 } },
    ]);
    expect(readFileSync(path.join(space, FLOW_PATH), "utf8")).toBe(before);
  });
});

describe("a headless run with a For Each sum", () => {
  it("reports a sum that failed as the run's error, not as a run with nothing exposed", async () => {
    writeFileSync(
      path.join(space, "nums.table.html"),
      serializeTableFile({
        version: "1.0",
        name: "",
        columns: [{ id: "n", label: "N", type: "text" }],
        rows: ["2", "bad", "4"].map((n) => ({ values: { n } })),
      }),
    );
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Sum",
        graph: {
          nodes: [
            { id: "rows", type: "loadTableRows", position: { x: 0, y: 0 }, config: { tablePath: "nums.table.html" } },
            { id: "each", type: "forEach", position: { x: 0, y: 0 }, config: {} },
            { id: "field", type: "getField", position: { x: 0, y: 0 }, config: { field1Key: "n" } },
            {
              id: "end",
              type: "forEachEnd",
              position: { x: 0, y: 0 },
              config: { forEach: "each", value1Collect: "sum" },
              exposed: ["list_1"],
            },
          ],
          edges: [
            { id: "e1", source: "rows", sourcePort: "rows", target: "each", targetPort: "list" },
            { id: "e2", source: "each", sourcePort: "item", target: "field", targetPort: "object" },
            { id: "e3", source: "field", sourcePort: "field_1", target: "end", targetPort: "value_1" },
          ],
        },
      }),
    );
    await grantOnDisk("readFile:space:nums.table.html");

    const outcome = await runFlowHeadless(space, FLOW_PATH);
    expect(outcome.results).toEqual([]);
    expect(outcome.errors).toEqual([
      { nodeId: "end", message: `Row 2's value_1 is "bad", not a number, so value_1 isn't summed` },
    ]);
  });
});

// Between nodes a picture travels as its source and the steps to draw; a
// caller gets the picture.
describe("a headless run with an adjustment", () => {
  it("returns the picture, drawn", async () => {
    const photo = (color: string) =>
      sharp({ create: { width: 4, height: 3, channels: 3, background: color } })
        .png()
        .toBuffer();
    writeFileSync(path.join(space, "photo.png"), await photo("#ff2000"));
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Inverted",
        graph: {
          nodes: [
            { id: "load", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath: "photo.png" } },
            { id: "invert", type: "invert", position: { x: 200, y: 0 }, config: {}, exposed: ["media"] },
          ],
          edges: [{ id: "e1", source: "load", sourcePort: "image", target: "invert", targetPort: "media" }],
        },
      }),
    );
    await grantOnDisk("readFile:space:photo.png");

    const { results, errors } = await runFlowHeadless(space, FLOW_PATH);
    expect(errors).toEqual([]);
    expect(results).toEqual([
      {
        nodeId: "invert",
        nodeType: "invert",
        port: "media",
        value: { type: "image", mediaType: "image/png", data: expect.any(String) },
      },
    ]);
    const { data } = results[0].value as { data: string };
    const drawn = await sharp(Buffer.from(data, "base64")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(drawn.info).toMatchObject({ width: 4, height: 3 });
    expect([...drawn.data.subarray(0, 3)]).toEqual([0x00, 0xdf, 0xff]);
  });
});

describe("a headless run that saves images", () => {
  const saving = async (ifNameTaken: string) => {
    const at = (x: number) => ({ x, y: 0 });
    const wired = [
      ["load", "image", "invert", "media"],
      ["invert", "media", "save", "image"],
      ["save", "path", "show", "text"],
    ];
    writeFileSync(
      path.join(space, FLOW_PATH),
      serializeFlowFile({
        version: "1.0",
        name: "Saved",
        graph: {
          nodes: [
            { id: "load", type: "loadImage", position: at(0), config: { imagePath: "photo.png" } },
            { id: "invert", type: "invert", position: at(200), config: {} },
            {
              id: "save",
              type: "saveImage",
              position: at(400),
              config: { folderPath: "out", name: "photo", ifNameTaken },
            },
            { id: "show", type: "showText", position: at(600), config: {}, exposed: ["text"] },
          ],
          edges: wired.map(([source, sourcePort, target, targetPort], index) => ({
            id: `e${index}`,
            source,
            sourcePort,
            target,
            targetPort,
          })),
        },
      }),
    );
    for (const key of ["readFile:space:photo.png", "writeDocument:space:out"]) await grantOnDisk(key);
    return runFlowHeadless(space, FLOW_PATH, { everyNode: true });
  };

  beforeEach(async () => {
    const photo = sharp({ create: { width: 4, height: 3, channels: 3, background: "#ff2000" } });
    writeFileSync(path.join(space, "photo.png"), await photo.png().toBuffer());
    mkdirSync(path.join(space, "out"));
  });

  it("writes a new file each time, and hands on where it is", async () => {
    for (const name of ["photo.png", "photo_001.png"]) {
      const { results, errors } = await saving("increment");
      expect(errors).toEqual([]);
      expect(results.map(({ value }) => value)).toEqual([{ type: "text", value: `/out/${name}` }]);
      const saved = await sharp(path.join(space, "out", name))
        .removeAlpha()
        .raw()
        .toBuffer();
      expect([...saved.subarray(0, 3)]).toEqual([0x00, 0xdf, 0xff]);
    }
  });

  it("stops before anything runs where a typed name that must be new is taken", async () => {
    writeFileSync(path.join(space, "out", "photo.png"), "taken");
    const { outputs, errors } = await saving("error");
    expect(errors[0]).toEqual({ nodeId: "save", message: 'There is already a file named "photo.png"' });
    expect(outputs).toEqual([]);
    expect(readFileSync(path.join(space, "out", "photo.png"), "utf8")).toBe("taken");
  });
});

// Saved in the file, so a run with nobody at the graph leaves out what the
// canvas does: the read is never asked for, and nothing it fed is a result.
describe("a headless run with a disabled node", () => {
  it("runs neither it nor what it feeds, and asks for nothing", async () => {
    writeFlow({ nodeId: "show-1", ports: ["text"] });
    const flow = await readFlowFile(path.join(space, FLOW_PATH));
    flow.graph.nodes[0].mode = "disabled";
    writeFileSync(path.join(space, FLOW_PATH), serializeFlowFile(flow));

    const outcome = await runFlowHeadless(space, FLOW_PATH, { everyNode: true });
    expect(outcome).toEqual({ outputs: [], errors: [], results: [] });
  });
});

// A name may hold what a link reads as its anchor, its query or an encoded
// character. A run names a file many times over, and each names the same one.
describe("a name with a # or a % in it", () => {
  const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({
    id,
    type,
    position: { x: 0, y: 0 },
    config,
  });
  const wire = (from: string, to: string) => {
    const [source, sourcePort] = from.split(" ");
    const [target, targetPort] = to.split(" ");
    return { id: `${from}-${to}`, source, sourcePort, target, targetPort };
  };
  const listed = (folder: string) => readdirSync(path.join(space, folder)).sort();

  async function run(
    nodes: ReturnType<typeof node>[],
    edges: ReturnType<typeof wire>[],
    grants: string[],
  ): Promise<(on: string) => unknown> {
    const graph = { nodes, edges };
    writeFileSync(path.join(space, FLOW_PATH), serializeFlowFile({ version: "1.0", name: "Names", graph }));
    for (const key of grants) await grantOnDisk(key);
    const outcome = await runFlowHeadless(space, FLOW_PATH, { everyNode: true });
    expect(outcome.errors).toEqual([]);
    return (on) => {
      const [id, port] = on.split(" ");
      const value = outcome.outputs.find((entry) => entry.nodeId === id)?.values[port];
      return value && "value" in value ? value.value : undefined;
    };
  }

  const hello = node("say", "text", { text: "Hello" });

  it("is the name a note is written under, so Shot #3 and Shot #4 are two notes", async () => {
    mkdirSync(path.join(space, "out"));
    for (const name of ["Shot #3", "Shot #4", "50%25"]) {
      const value = await run(
        [hello, node("write", "writeFolderNote", { folderPath: "out", name })],
        [wire("say text", "write text")],
        ["writeDocument:space:out"],
      );
      expect(value("write path")).toBe(`/out/${name}.md`);
    }
    expect(listed("out")).toEqual(["50%25.md", "Shot #3.md", "Shot #4.md"]);
  });

  it("is the name an image is saved under, in a folder that has one too", async () => {
    mkdirSync(path.join(space, "takes #1"));
    writeFileSync(
      path.join(space, "photo.png"),
      await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } })
        .png()
        .toBuffer(),
    );
    const value = await run(
      [
        node("load", "loadImage", { imagePath: "photo.png" }),
        node("save", "saveImage", { folderPath: "takes%20%231", name: "take #3" }),
      ],
      [wire("load image", "save image")],
      ["readFile:space:photo.png", "writeDocument:space:takes #1"],
    );
    expect(value("save path")).toBe("/takes #1/take #3.png");
    expect(listed("takes #1")).toEqual(["take #3.png"]);
  });

  it("is read from a wire as written, typed or handed on by a node", async () => {
    // Read as a link, the second name is the third's.
    const names = ["Shot #3.md", "50%25 off.md", "50% off.md"];
    for (const name of names) writeFileSync(path.join(space, name), `in ${name}`);
    for (const name of names) {
      const value = await run(
        [node("say", "text", { text: name }), node("load", "loadNote"), node("again", "loadNote")],
        [wire("say text", "load path"), wire("load path", "again path")],
        [`readFile:space:${name}`],
      );
      expect([value("load path"), value("load raw")]).toEqual([`/${name}`, `in ${name}`]);
      expect([value("again path"), value("again raw")]).toEqual([`/${name}`, `in ${name}`]);
    }
  });

  it("is in the folder a wire hands on, and in the row a Table is given for what was saved there", async () => {
    mkdirSync(path.join(space, "takes #1"));
    const red = sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } });
    writeFileSync(path.join(space, "takes #1", "photo.png"), await red.png().toBuffer());
    const columns = [{ id: "frame", label: "Frame", type: "media" as const }];
    writeFileSync(path.join(space, "log.table.html"), serializeTableFile({ version: "1.0", columns, rows: [] }));
    const value = await run(
      [
        node("load", "loadImage", { imagePath: "takes%20%231/photo.png" }),
        node("parent", "parentFolder"),
        node("save", "saveImage", { name: "50%25 off" }),
        node("row", "addRow", { tablePath: "log.table.html", columns }),
      ],
      [
        wire("load path", "parent path"),
        wire("load image", "save image"),
        wire("parent folder", "save folder"),
        wire("save path", "row frame"),
      ],
      ["readFile:space:takes #1/photo.png", "writeDocument:space:takes #1", "writeDocument:space:log.table.html"],
    );
    expect(value("save path")).toBe("/takes #1/50%25 off.png");
    const log = parseTableFile(readFileSync(path.join(space, "log.table.html"), "utf8"));
    expect(log?.rows.map((row) => row.values.frame)).toEqual(["takes%20%231/50%2525%20off.png"]);
  });

  it("is in the grant a Table's column hands its nodes", async () => {
    writeFileSync(
      path.join(space, "shots #1.table.html"),
      serializeTableFile({
        version: "1.0",
        columns: [{ id: "note", label: "Note", type: "path" }],
        rows: [{ values: { note: "50%2525%20%233.md" } }],
      }),
    );
    writeFileSync(path.join(space, "50%25 #3.md"), "the third");
    const value = await run(
      [
        node("table", "loadTableRows", { tablePath: "shots%20%231.table.html" }),
        node("each", "forEach"),
        node("field", "getField", { field1Key: "note" }),
        node("load", "loadNote"),
        node("end", "forEachEnd", { forEach: "each" }),
      ],
      [
        wire("table rows", "each list"),
        wire("each item", "field object"),
        wire("field field_1", "load path"),
        wire("load raw", "end value_1"),
      ],
      ["readFile:space:shots #1.table.html", "readColumn:space:shots #1.table.html#note"],
    );
    expect(value("load raw")).toBe("the third");
  });
});

// One strict read serves the grants and the run: read as an empty graph, a
// malformed Flow would run nothing and report it finished.
describe("a Flow the headless runner can't read", () => {
  it("refuses a Flow whose graph doesn't parse, before any node runs", async () => {
    writeFileSync(path.join(space, "broken.flow.html"), BROKEN_FLOW);
    await expect(runFlowHeadless(space, "broken.flow.html")).rejects.toThrow(
      new FlowUnreadableError("broken.flow.html couldn't be read as a Flow, so it didn't run."),
    );
  });

  it("refuses a Flow that isn't there", async () => {
    await expect(runFlowHeadless(space, "gone.flow.html")).rejects.toThrow(
      new FlowUnreadableError("No such flow: gone.flow.html"),
    );
  });

  it("runs a blank Flow file as an empty graph, as the format reads one", async () => {
    writeFileSync(path.join(space, "blank.flow.html"), "");
    const outcome = await runFlowHeadless(space, "blank.flow.html", { everyNode: true });
    expect(outcome).toEqual({ outputs: [], errors: [], results: [] });
  });
});

describe("headless runs of the template space's Flows", () => {
  let template: TemplateSpace;

  beforeEach(async () => {
    template = await copyTemplateSpace("flowrun-template");
  });

  afterEach(async () => {
    await template.remove();
  });

  // Granted as the graph would ask, with no model set up: everything ahead
  // of the generation runs, and the generation names what it lacks.
  it("builds Story Expander's prompt from the Table row and the Applet's dials", async () => {
    const FLOW = "projects/getting-started/story-expander.flow.html";
    const { spaceRoot } = template;
    const { graph } = await readFlowFile(path.join(spaceRoot, FLOW));
    const subject = { path: FLOW, contentHash: capabilityDigest(graph) };
    for (const capability of computeFlowCapabilities(graph, FLOW)) {
      await grantCapability(spaceRoot, subject, flowCapabilityKey(capability));
    }

    const outcome = await runFlowHeadless(spaceRoot, FLOW, { everyNode: true });

    expect(outcome.errors.map((error) => error.nodeId)).toEqual(["generateText-1", "showText-1"]);
    expect(outcome.errors[0].message).toBe("No models yet. Add a provider in Settings.");
    expect(outcome.errors[1].message).toBe('upstream node "generateText-1" failed');
    const prompt = outcome.outputs.find((entry) => entry.nodeId === "prompt-1")?.values.prompt;
    expect(prompt?.type).toBe("prompt");
    const text = prompt?.type === "prompt" ? prompt.text : "";
    expect(text).toContain("A locked door with no key");
    expect(text).toContain("told in close third person");
  });

  it("finds last winter's translation for the spring rates in Match memory", async () => {
    const { spaceRoot } = template;
    const flowPath = "projects/translation/tools/match-memory.flow.html";
    const { graph } = await readFlowFile(path.join(spaceRoot, flowPath));
    const subject = { path: flowPath, contentHash: capabilityDigest(graph) };
    const capabilities = computeFlowCapabilities(graph, flowPath).map(flowCapabilityKey);
    expect(capabilities).toEqual(["readFile:space:projects/translation/memory.table.html"]);
    await grantCapability(spaceRoot, subject, capabilities[0]);

    const { results, errors } = await runFlowHeadless(spaceRoot, flowPath);
    expect(errors).toEqual([]);
    const winter = expect.objectContaining({
      source: expect.stringContaining("Winter rates start at $95"),
      translation: expect.stringContaining("Las tarifas de invierno"),
      match_score: 88,
    });
    expect(Object.fromEntries(results.map(({ port, value }) => [port, value]))).toEqual({
      rows: { type: "object", value: [winter] },
      top_row: { type: "object", value: winter },
      top_score: { type: "number", value: 88 },
      count: { type: "number", value: 1 },
    });
  });
});
