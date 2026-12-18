import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NODE_EXECUTORS } from "../../src/protocol/flowExecutors.ts";
import {
  analyzeFlow,
  BUILT_IN_NODES,
  type FlowGraph,
  type FlowNodeEntry,
  type FlowNodeRegistry,
  flowRunInputs,
  type NodeExecutionContext,
  prepareRun,
  runPrepared,
  type SandboxPort,
} from "../../src/protocol/flowLibrary.ts";
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import { tempDir } from "../support/isolation.ts";

const root = path.resolve(import.meta.dirname, "../..");
const protocol = path.join(root, "src", "protocol");
const libraries = [
  { name: "Flow", entry: path.join(protocol, "flowLibrary.ts"), required: ["flowRuntime.ts", "flowExecutors.ts"] },
  { name: "Canvas", entry: path.join(protocol, "canvasLibrary.ts"), required: ["canvasFile.ts", "canvasCompile.ts"] },
  { name: "Table", entry: path.join(protocol, "tableLibrary.ts"), required: ["tableFile.ts", "tableCompile.ts"] },
  {
    name: "Context",
    entry: path.join(protocol, "contextLibrary.ts"),
    required: ["contextCompile.ts", "markdownSections.ts"],
  },
  { name: "Class", entry: path.join(protocol, "classLibrary.ts"), required: ["classFile.ts", "classCompile.ts"] },
];

// Each allowed package runs in a browser and in Node alike. Every host
// embedding a library takes on its dependencies.
const PACKAGES = new Set([
  "@lezer/common",
  "@lezer/highlight",
  "@lezer/markdown",
  "@noble/hashes",
  "entities",
  "node-html-parser",
  "yaml",
]);

// Type-only imports count: a host compiling against the library reads them.
// A statement starts its line and its `from` ends one, which neither a
// comment nor a message's "from" does, so no comment is stripped first: a
// `/*` inside a line comment would swallow the imports after it.
function specifiers(code: string): string[] {
  const patterns = [
    /^(?:import|export|\})[^\n]*?\bfrom\s*["']([^"'$]+)["'];?\s*$/gm,
    /\bimport\s*\(\s*["']([^"'$]+)["']\s*\)/g,
    /^\s*import\s*["']([^"']+)["']/gm,
  ];
  return patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1]));
}

function closure(entry: string): { files: Set<string>; imports: { from: string; specifier: string }[] } {
  const files = new Set<string>();
  const imports: { from: string; specifier: string }[] = [];
  const pending = [entry];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) pending.push(path.resolve(path.dirname(file), specifier));
      else imports.push({ from: path.relative(root, file), specifier });
    }
  }
  return { files, imports };
}

const packageOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

describe.each(libraries)("the $name library's boundary", ({ entry, required }) => {
  const { files, imports } = closure(entry);

  it("reaches its core modules and nothing outside src/protocol/", () => {
    for (const file of required) expect(files).toContain(path.join(protocol, file));
    expect(
      [...files].filter((file) => !file.startsWith(protocol + path.sep)).map((file) => path.relative(root, file)),
    ).toEqual([]);
  });

  it("loads no module of Node's own and no package outside its list", () => {
    const node = new Set(builtinModules);
    const refused = imports.filter(
      ({ specifier }) => specifier.startsWith("node:") || node.has(specifier) || !PACKAGES.has(packageOf(specifier)),
    );
    expect(refused).toEqual([]);
  });
});

// A Node global in an exported type breaks a browser host just as one
// in the runtime does.
it("typechecks the libraries without Node's types", () => {
  const dir = tempDir("pragma-libraries-");
  const config = path.join(dir, "tsconfig.json");
  const compilerOptions = {
    target: "ES2024",
    lib: ["ES2024", "DOM"],
    types: [],
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
  };
  const files = libraries.map(({ entry }) => entry);
  writeFileSync(config, JSON.stringify({ compilerOptions, files }));
  const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
  const { status, stdout, stderr } = spawnSync(process.execPath, [tsc, "-p", config], { encoding: "utf8" });
  expect(stdout + stderr).toBe("");
  expect(status).toBe(0);
});

describe("the built-in registry", () => {
  it("holds every built-in type, each with its executor", () => {
    expect(Object.keys(BUILT_IN_NODES).sort()).toEqual(Object.keys(FLOW_NODE_REGISTRY).sort());
    for (const [type, node] of Object.entries(BUILT_IN_NODES)) {
      expect(node.execute).toBe(NODE_EXECUTORS[type]);
      expect(node.inputs).toBe(FLOW_NODE_REGISTRY[type].inputs);
    }
  });
});

// A host's own node type, registered beside the built-ins: its ports, the
// capability it declares and its executor all reach a run through the
// library's public API.
describe("a node type a host registers", () => {
  const shout: FlowNodeEntry = {
    type: "shout",
    label: "Shout",
    description: "Its text in capitals, checked against the note it names.",
    category: "Text",
    version: "1.0",
    inputs: [{ id: "text", type: "text", label: "Text" }],
    outputs: [{ id: "loud", type: "text", label: "Loud" }],
    configFields: [{ key: "notePath", label: "Note", type: "text" }],
    configKeys: ["notePath"],
    capabilityFor: (config) =>
      typeof config.notePath === "string" ? { type: "readFile", path: config.notePath } : undefined,
    execute: async (_node, inputs) => {
      const text = inputs.text;
      return { loud: { type: "text", value: text?.type === "text" ? text.value.toUpperCase() : "" } };
    },
  };
  const registry: FlowNodeRegistry = { ...BUILT_IN_NODES, shout };

  const graph: FlowGraph = {
    nodes: [
      { id: "t", type: "text", position: { x: 0, y: 0 }, config: { text: "hi" } },
      { id: "s", type: "shout", position: { x: 0, y: 0 }, config: { notePath: "notes/x.md" }, exposed: ["notePath"] },
      { id: "out", type: "showText", position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [
      { id: "e1", source: "t", sourcePort: "text", target: "s", targetPort: "text" },
      { id: "e2", source: "s", sourcePort: "loud", target: "out", targetPort: "text" },
    ],
  };

  const sandbox = new Proxy(
    {},
    {
      get: (_target, name) => () => {
        throw new Error(`Unexpected host call: ${String(name)}`);
      },
    },
  ) as SandboxPort;
  const context: NodeExecutionContext = {
    flowPath: "flows/a.flow.html",
    sandbox,
    decodeImageDimensions: async () => ({ width: 1, height: 1 }),
    pickedImages: new Map(),
    ensureCapability: async () => true,
    beginLlmActivity: () => undefined,
    endLlmActivity: () => undefined,
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 1, day: 1, hour: 0, minute: 0, second: 0, offset: 0 },
  };
  const all = { flowPath: context.flowPath, target: { kind: "all" } } as const;

  it("is known by its ports, and is an unknown type to a host without it", () => {
    expect(analyzeFlow(graph, registry).problems).toEqual([]);
    expect(analyzeFlow(graph).problems.map(({ code, node }) => [code, node])).toEqual([["unknownType", "s"]]);
  });

  it("has its pins checked: one it lacks, and one a value of another type comes into", () => {
    const missing = { ...graph, edges: [{ ...graph.edges[0], targetPort: "volume" }, graph.edges[1]] };
    expect(analyzeFlow(missing, registry).problems.map(({ code, pin }) => [code, pin])).toEqual([
      ["missingInput", "volume"],
    ]);
    const image = { id: "img", type: "loadImage", position: { x: 0, y: 0 }, config: {} };
    const mismatched = {
      nodes: [...graph.nodes, image],
      edges: [{ ...graph.edges[0], source: "img", sourcePort: "image" }, graph.edges[1]],
    };
    const problems = analyzeFlow(mismatched, registry).problems.filter((problem) => problem.node === "s");
    expect(problems.map(({ code, pin }) => [code, pin])).toEqual([["typeMismatch", "text"]]);
  });

  it("declares its capability, which a run asks for before it starts", () => {
    expect(prepareRun(analyzeFlow(graph, registry), all).needs).toEqual([
      { nodeId: "s", capability: { type: "readFile", path: "space:flows/notes/x.md" } },
    ]);
  });

  it("offers its fields as a run's inputs", () => {
    expect(flowRunInputs(graph, registry).map((input) => input.name)).toEqual(["s.notePath"]);
    expect(flowRunInputs(graph)).toEqual([]);
  });

  it("runs by its own executor, and hands what it gives on", async () => {
    const result = await runPrepared(prepareRun(analyzeFlow(graph, registry), all), context);
    expect(result.errors).toEqual(new Map());
    expect(result.outputs.get("s")).toEqual({ loud: { type: "text", value: "HI" } });
    expect(result.outputs.get("out")).toEqual({ text: { type: "text", value: "HI" } });
  });

  it("fails as an unknown type in a run without it", async () => {
    const result = await runPrepared(prepareRun(analyzeFlow(graph), all), context);
    expect(result.reasons).toEqual(
      new Map([
        ["s", "unknownType"],
        ["out", "upstream"],
      ]),
    );
  });
});
