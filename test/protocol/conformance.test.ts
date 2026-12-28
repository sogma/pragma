import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeFlow,
  BUILT_IN_NODES,
  type FlowAccess,
  type FlowGraph,
  type FlowReadResult,
  fingerprintOf,
  formatRootedPath,
  inlineMedia,
  type MediaGraph,
  type NodeExecutionContext,
  ownBytes,
  type PortValue,
  parseRootedPath,
  prepareRun,
  type RunResult,
  runPrepared,
} from "../../src/protocol/flowLibrary.ts";
// The host's own Table reader: a Table's format is outside the Flow library.
import { parseTableFile } from "../../src/protocol/tableFile.ts";

// Every case in conformance/flows/ run through Pragma's own runner, with a
// host built from the case as its README says: the reference must pass every
// vector it publishes. The runner is reached through the library's public
// entry alone, so a host embedding it can run every vector too.

const FOLDER = path.join(import.meta.dirname, "..", "..", "conformance", "flows");

type Value = Record<string, unknown> & { type: string };
type Outcome = { outputs?: Record<string, Value>; failedOutputs?: string[]; failed?: string; skipped?: string };

interface Case {
  description: string;
  nodeTypes: string[];
  graph: FlowGraph;
  run:
    | { target: "all"; given?: Record<string, Record<string, Value>> }
    | { target: "node"; node: string }
    | { target: "button"; button: string };
  host?: {
    user?: boolean;
    document?: { path: string; content: string; selection: string };
    files?: Record<string, string>;
    images?: Record<string, string>;
    replies?: {
      generateText?: { prompt?: string; text: string }[];
      generateImage?: { prompt?: string; found: boolean }[];
      ask?: boolean[];
    };
    memory?: { node: string; inputs: Record<string, Value>; outputs: Record<string, Value> }[];
  };
  expect: {
    declined?: true;
    nodes?: Record<string, Outcome>;
    items?: Record<string, (Record<string, Outcome> | null)[]>;
    calls?: (Record<string, string> & { id: string; call: string; after?: string[] })[];
    inFlight?: Record<string, number>;
  };
}

interface Call {
  fields: Record<string, string>;
  started: number;
  answered?: number;
}

const index = JSON.parse(readFileSync(path.join(FOLDER, "index.json"), "utf8")) as {
  version: string;
  flowFormat: string;
  cases: string[];
};

// A case names an image by an id, which is all this host's image holds.
const PNG = "image/png";
const imageOf = (id: string) => ({ mediaType: PNG, data: Buffer.from(id).toString("base64") });
const media = (id: string) => inlineMedia(PNG, imageOf(id).data);
const idOf = (image: MediaGraph) => Buffer.from(ownBytes(image)?.data ?? "", "base64").toString();

function portValue(value: Value): PortValue {
  if (value.type === "image") return { type: "image", ...media(String(value.image)) };
  if (value.type === "prompt") {
    return { type: "prompt", text: String(value.text), images: (value.images as string[]).map(media) };
  }
  return value as PortValue;
}

function written(value: PortValue): Value {
  if (value.type === "image") return { type: "image", image: idOf(value) };
  if (value.type === "prompt") return { type: "prompt", text: value.text, images: value.images.map(idOf) };
  return value as Value;
}

// The document a Button is clicked in, as the case gives it.
function documentOf({ path, content, selection }: { path: string; content: string; selection: string }) {
  const refuse = () => {
    throw new Error("No call in this case's host proposes or shows text");
  };
  return {
    path,
    hasSelection: selection !== "",
    read: () => ({ content, selection }),
    replaceSelection: refuse,
    showResult: refuse,
  };
}

// The host the case describes: every call recorded and held until nothing
// else can start, then answered, the latest first.
function hostOf(spec: Case) {
  const host = spec.host ?? {};
  const calls: Call[] = [];
  const most: Record<string, number> = {};
  const waiting: (() => void)[] = [];
  let tick = 0;
  let flushing = false;
  let asks = 0;

  function held<T>(fields: Record<string, string>, answer: () => T): Promise<T> {
    const call: Call = { fields, started: tick++ };
    calls.push(call);
    const kind = fields.call;
    const open = calls.filter((each) => each.fields.call === kind && each.answered === undefined).length;
    most[kind] = Math.max(most[kind] ?? 0, open);
    return new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        call.answered = tick++;
        try {
          resolve(answer());
        } catch (error) {
          reject(error);
        }
      });
      if (!flushing) {
        flushing = true;
        setTimeout(() => {
          flushing = false;
          for (const release of waiting.splice(0).reverse()) release();
        }, 0);
      }
    });
  }

  // A generation's reply is the first naming its prompt, or naming none.
  const replyTo = <T extends { prompt?: string }>(list: T[] | undefined, prompt: string): T | undefined =>
    list?.find((reply) => reply.prompt === undefined || reply.prompt === prompt);

  // A space file however the run names it: a wired path arrives as its
  // address, a configured one as written.
  const file = (target: string) => formatRootedPath(parseRootedPath(target));
  const read = (target: string): FlowReadResult => {
    const image = host.images?.[target];
    if (image !== undefined) return { kind: "image", ...imageOf(image) };
    const text = host.files?.[target];
    if (text === undefined) throw new Error(`No such file: ${target}`);
    if (!target.endsWith(".table.html")) return { kind: "text", content: text };
    const table = parseTableFile(text);
    if (!table) throw new Error(`${target} isn't a Table`);
    return { kind: "table", columns: table.columns, rows: table.rows };
  };
  const write = (target: string) => held({ call: "writeDocument", path: file(target) }, () => undefined);
  const generated = (body: { instruction: string; node?: string }) =>
    held({ call: "generateText", ...(body.node ? { node: body.node } : {}), prompt: body.instruction }, () => ({
      reply: replyTo(host.replies?.generateText, body.instruction)?.text ?? `made ${body.instruction}`,
      model: "m",
    }));
  const refused = (call: string) => async () => {
    throw new Error(`No ${call} in this case's host`);
  };

  const access: FlowAccess = {
    read: (async (_kind: string, _flow: string, target: string) =>
      held({ call: "readFile", path: file(target) }, () => read(file(target)))) as never,
    write: (async (_kind: string, _flow: string, target: string) => write(target)) as never,
    addToNote: (async (_kind: string, _flow: string, target: string) => write(target)) as never,
    addRow: (async (_kind: string, _flow: string, target: string) => write(target)) as never,
    updateRow: (async (_kind: string, _flow: string, target: string) => write(target)) as never,
    writeTable: (async (_kind: string, _flow: string, target: string) => write(target)) as never,
    saveImage: refused("saveImage") as never,
    generate: (async (_kind: string, _flow: string, body: { instruction: string; node?: string }) =>
      generated(body)) as never,
    generateOptions: refused("generateOptions") as never,
    generateObjects: refused("generateObjects") as never,
    classRows: refused("readClass") as never,
    matchDocuments: refused("readDocuments") as never,
    generateVideo: refused("generateVideo") as never,
    generateImage: (async (_kind: string, _flow: string, body: { prompt: string; node?: string }) =>
      held({ call: "generateImage", ...(body.node ? { node: body.node } : {}), prompt: body.prompt }, () => ({
        image: imageOf(`image of ${body.prompt}`),
        path: `renders/${body.prompt}.png`,
        model: "m",
        take: 1,
        reused: replyTo(host.replies?.generateImage, body.prompt)?.found ?? false,
        warnings: [],
      }))) as never,
  };

  const nodesById = new Map(spec.graph.nodes.map((node) => [node.id, node]));
  const remembered = new Map(
    (host.memory ?? []).map((entry) => {
      const node = nodesById.get(entry.node);
      if (!node) throw new Error(`Memory names "${entry.node}", a node the graph lacks`);
      const inputs = Object.fromEntries(Object.entries(entry.inputs).map(([port, value]) => [port, portValue(value)]));
      const outputs = Object.fromEntries(
        Object.entries(entry.outputs).map(([port, value]) => [port, portValue(value)]),
      );
      return [`${entry.node}\0${fingerprintOf(node, inputs)}`, outputs];
    }),
  );

  const context: NodeExecutionContext = {
    flowPath: "case.flow.html",
    access,
    decodeImageDimensions: async () => ({ width: 1, height: 1 }),
    pickedImages: new Map(),
    ensureCapability: async () => true,
    beginLlmActivity: () => undefined,
    endLlmActivity: () => undefined,
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 1, day: 1, hour: 0, minute: 0, second: 0, offset: 0 },
    ...(host.document ? { document: documentOf(host.document) } : {}),
    ...(host.user
      ? {
          confirmRest: (ask: { forEach: string }) =>
            held({ call: "ask", forEach: ask.forEach }, () => host.replies?.ask?.[asks++] ?? true),
        }
      : {}),
  };
  const recall = (nodeId: string, fingerprint: string) => remembered.get(`${nodeId}\0${fingerprint}`);
  return { context, recall, calls, most };
}

async function run(spec: Case) {
  const host = hostOf(spec);
  const { graph } = spec;
  let result: RunResult | undefined;
  if (spec.run.target === "all") {
    const given = spec.run.given
      ? new Map(
          Object.entries(spec.run.given).map(([id, outputs]) => [
            id,
            Object.fromEntries(Object.entries(outputs).map(([port, value]) => [port, portValue(value)])),
          ]),
        )
      : undefined;
    const prepared = prepareRun(analyzeFlow(graph), {
      flowPath: host.context.flowPath,
      target: { kind: "all", ...(given ? { given } : {}) },
    });
    result = await runPrepared(prepared, host.context, undefined, host.recall);
  } else {
    const target =
      spec.run.target === "node"
        ? { kind: "node" as const, nodeId: spec.run.node }
        : { kind: "button" as const, buttonId: spec.run.button };
    const prepared = prepareRun(analyzeFlow(graph), { flowPath: host.context.flowPath, target });
    result = prepared ? await runPrepared(prepared, host.context, undefined, host.recall) : undefined;
  }
  return { result, calls: host.calls, most: host.most };
}

function outcomeOf(
  id: string,
  maps: {
    outputs: Map<string, Record<string, PortValue>>;
    reasons: Map<string, string>;
    skipped?: Map<string, string>;
  },
  failedOutputs?: Map<string, string>,
  expected?: Outcome,
): Outcome | undefined {
  const reason = maps.reasons.get(id);
  if (reason) return { failed: reason };
  const cause = maps.skipped?.get(id);
  if (cause) return { skipped: cause };
  const outputs = maps.outputs.get(id);
  if (!outputs) return undefined;
  // Only the ports the case names are compared.
  const named = Object.keys(expected?.outputs ?? {});
  const shown: Outcome = {
    outputs: Object.fromEntries(named.filter((port) => port in outputs).map((port) => [port, written(outputs[port])])),
  };
  if (failedOutputs?.has(id)) {
    shown.failedOutputs = (expected?.failedOutputs ?? []).filter((port) => !(port in outputs));
  }
  return shown;
}

// The calls of each kind that went past the most a case allows at once. A
// ceiling, never a count: a host may run fewer side by side, even one.
function overCeiling(most: Record<string, number>, ceilings: Record<string, number>): string[] {
  return Object.entries(ceilings)
    .filter(([kind, limit]) => (most[kind] ?? 0) > limit)
    .map(([kind]) => kind);
}

describe("a case's inFlight", () => {
  it("passes a host running fewer calls at once, and fails one running more", () => {
    expect(overCeiling({ readFile: 3 }, { readFile: 4 })).toEqual([]);
    expect(overCeiling({ readFile: 1 }, { readFile: 4 })).toEqual([]);
    expect(overCeiling({ readFile: 5 }, { readFile: 4 })).toEqual(["readFile"]);
  });
});

describe("the Flow conformance vectors", () => {
  it("are listed in their index, each with a version the runner reads", () => {
    expect(index.version).toBe("1.0");
    expect(index.flowFormat).toBe("1.0");
    expect(index.cases.length).toBeGreaterThan(0);
  });

  for (const file of index.cases) {
    const spec = JSON.parse(readFileSync(path.join(FOLDER, file), "utf8")) as Case;

    it(`${file}: ${spec.description}`, async () => {
      const used = new Set(
        spec.graph.nodes.map((node) => node.type).filter((type) => Object.hasOwn(BUILT_IN_NODES, type)),
      );
      expect([...used].sort()).toEqual([...spec.nodeTypes].sort());

      const { result, calls, most } = await run(spec);
      if (spec.expect.declined) {
        expect(result).toBeUndefined();
        expect(calls).toEqual([]);
        return;
      }
      if (!result) throw new Error("The run was declined");

      // A zone's nodes are given per item, unless the zone ran none.
      const { zones } = analyzeFlow(spec.graph);
      const ran = [...zones.values()].filter((zone) => result.zones?.has(zone.forEach));
      const members = new Set(ran.flatMap((zone) => [...zone.members]));
      const nodes: Record<string, Outcome | undefined> = {};
      for (const node of spec.graph.nodes) {
        if (members.has(node.id)) continue;
        const shown = outcomeOf(node.id, result, result.outputFailures, spec.expect.nodes?.[node.id]);
        if (shown) nodes[node.id] = shown;
      }
      expect(nodes).toEqual(spec.expect.nodes ?? {});

      const items: Record<string, (Record<string, Outcome> | null)[]> = {};
      for (const [forEach, expected] of Object.entries(spec.expect.items ?? {})) {
        const zone = zones.get(forEach);
        items[forEach] = (result.zones?.get(forEach)?.items ?? []).map((item, at) => {
          if (!item) return null;
          const shown: Record<string, Outcome> = {};
          for (const id of zone?.members ?? []) {
            const outcome = outcomeOf(id, item, undefined, expected[at]?.[id]);
            if (outcome) shown[id] = outcome;
          }
          return shown;
        });
      }
      expect(items).toEqual(spec.expect.items ?? {});

      // Every call the run made, each matched by the fields the case gives,
      // and each started only after the calls it names were answered.
      const expectedCalls = spec.expect.calls ?? [];
      const matched = new Map<string, Call>();
      const unmatched = [...calls];
      for (const { id, after: _after, ...fields } of expectedCalls) {
        const at = unmatched.findIndex((call) =>
          Object.entries(fields).every(([key, value]) => call.fields[key] === value),
        );
        expect(at, `a call matching ${JSON.stringify(fields)}`).toBeGreaterThanOrEqual(0);
        matched.set(id, unmatched.splice(at, 1)[0]);
      }
      expect(unmatched.map((call) => call.fields)).toEqual([]);
      for (const { id, after } of expectedCalls) {
        for (const before of after ?? []) {
          const first = matched.get(before);
          expect(first, `call "${before}" named by "${id}"`).toBeDefined();
          expect((matched.get(id) as Call).started, `"${id}" after "${before}"`).toBeGreaterThan(
            first?.answered ?? Number.POSITIVE_INFINITY,
          );
        }
      }
      expect(overCeiling(most, spec.expect.inFlight ?? {})).toEqual([]);
    });
  }
});
