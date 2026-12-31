import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { capabilityDigest, parseFlowFile } from "../../src/protocol/flowFile.ts";
import { EDGE_FIELDS, GRAPH_FIELDS, NODE_FIELDS } from "../../src/protocol/flowGraph.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { metadataText } from "../../src/protocol/metadata.ts";
import type { FlowFile, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { tempDir } from "../support/isolation.ts";

// Conformance tests for the `.flow.html` format itself (the reader's
// graceful-fallback contract + the serializer's byte-stable shape), same
// spirit as tableFile.test.ts for `.table.html` — assert on the
// read/serialize input/output contract, not on node-html-parser.

async function readTempFlow(contents: string): Promise<FlowFile> {
  const dir = tempDir("pragma-flowfile-test-");
  const filePath = path.join(dir, "test.flow.html");
  await writeFile(filePath, contents, "utf8");
  return readFlowFile(filePath);
}

describe(".flow.html round-tripping", () => {
  it("parse(serialize(x)) is a fixed point for a graph exercising every optional field", async () => {
    const file: Omit<FlowFile, "html"> = {
      version: "1.0",
      name: "Round-trip test",
      metadata: [
        { key: "description", values: ["Exercises every optional field at once."] },
        { key: "tags", values: ["draft", "studio"] },
      ],
      graph: {
        nodes: [
          {
            id: "n1",
            type: "prompt",
            typeVersion: "1.0",
            position: { x: 40, y: 60 },
            config: { text: 'Special chars: <tag> & "quotes" and a literal </script> too' },
            size: { width: 320, height: 180 },
            label: "Custom label",
            description: "One line for the node's users.",
            color: "#0b6e99",
            collapsed: true,
            settingsFolded: true,
            unusedPinsHidden: true,
            mode: "disabled",
            appModeSize: { columns: 3, rows: 2 },
          },
          {
            id: "n2",
            type: "showText",
            position: { x: 400, y: 60 },
            config: {},
          },
          {
            id: "n3",
            type: "button",
            position: { x: 40, y: 300 },
            config: {},
            label: "Open style guide",
            buttonLabel: "Guide",
            buttonIcon: "book-open",
          },
        ],
        edges: [{ id: "e1", source: "n1", sourcePort: "text", target: "n2", targetPort: "text" }],
        viewport: { x: 10, y: 20, zoom: 0.75 },
        runAppModeSize: { columns: 2, rows: 1 },
      },
    };

    const firstPass = serializeFlowFile(file);
    const reparsed = await readTempFlow(firstPass);
    const secondPass = serializeFlowFile(reparsed);
    expect(secondPass).toBe(firstPass);
    expect(reparsed.version).toBe(file.version);
    expect(reparsed.name).toBe(file.name);
    expect(reparsed.metadata).toEqual(file.metadata);
    expect(reparsed.graph).toEqual(file.graph);
  });

  it("omitted optional fields don't reappear as defaults after a round trip", async () => {
    const file: Omit<FlowFile, "html"> = {
      version: "1.0",
      graph: { nodes: [{ id: "n1", type: "comment", position: { x: 0, y: 0 }, config: {} }], edges: [] },
    };

    const reparsed = await readTempFlow(serializeFlowFile(file));
    expect(reparsed.name).toBeUndefined();
    expect(reparsed.metadata).toEqual([]);
    expect(reparsed.graph.viewport).toBeUndefined();
    const node = reparsed.graph.nodes[0];
    expect(node?.size).toBeUndefined();
    expect(node?.label).toBeUndefined();
    expect(node?.color).toBeUndefined();
    expect(node?.buttonLabel).toBeUndefined();
    expect(node?.buttonIcon).toBeUndefined();
    expect(node?.collapsed).toBeUndefined();
    expect(node?.typeVersion).toBeUndefined();
  });

  it("writes one node field, one config setting and one wire to a line", () => {
    const html = serializeFlowFile({
      version: "1.0",
      graph: {
        nodes: [
          { id: "n1", type: "prompt", position: { x: 40, y: 60 }, config: { text: "Hi", seed: 2 }, label: "Ask" },
          { id: "n2", type: "showText", position: { x: 400, y: 60 }, config: {} },
        ],
        edges: [{ id: "e1", source: "n1", sourcePort: "text", target: "n2", targetPort: "text" }],
        viewport: { x: 10, y: 20, zoom: 0.75 },
      },
    });
    const block = html.slice(html.indexOf('data-role="graph">') + 18, html.indexOf("</script>"));
    expect(block).toBe(
      [
        "{",
        '"nodes": [',
        "  {",
        '    "id": "n1",',
        '    "type": "prompt",',
        '    "position": {"x":40,"y":60},',
        '    "config": {',
        '      "text": "Hi",',
        '      "seed": 2',
        "    },",
        '    "label": "Ask"',
        "  },",
        "  {",
        '    "id": "n2",',
        '    "type": "showText",',
        '    "position": {"x":400,"y":60},',
        '    "config": {}',
        "  }",
        "],",
        '"edges": [',
        '  {"id":"e1","source":"n1","sourcePort":"text","target":"n2","targetPort":"text"}',
        "],",
        '"viewport": {"x":10,"y":20,"zoom":0.75}',
        "}",
      ].join("\n"),
    );
    expect(serializeFlowFile({ version: "1.0", graph: { nodes: [], edges: [] } })).toContain(
      '{\n"nodes": [],\n"edges": []\n}',
    );
  });

  it("writes positions and sizes whole, and the viewport's zoom to hundredths, leaving the graph given alone", () => {
    const graph: FlowGraph = {
      nodes: [
        {
          id: "n1",
          type: "comment",
          position: { x: -96.769, y: 629.5 },
          size: { width: 320.4, height: 180 },
          config: { x: 0.5 },
        },
      ],
      edges: [],
      viewport: { x: 196.6, y: 45.2, zoom: 0.7834955 },
    };
    const reparsed = parseFlowFile(serializeFlowFile({ version: "1.0", graph }));
    expect(reparsed?.graph.nodes[0]?.position).toEqual({ x: -97, y: 630 });
    expect(reparsed?.graph.nodes[0]?.size).toEqual({ width: 320, height: 180 });
    expect(reparsed?.graph.nodes[0]?.config).toEqual({ x: 0.5 });
    expect(reparsed?.graph.viewport).toEqual({ x: 197, y: 45, zoom: 0.78 });
    expect(graph.nodes[0]?.position).toEqual({ x: -96.769, y: 629.5 });
    expect(graph.viewport?.zoom).toBe(0.7834955);
  });

  it("writes a node's fields in the order the reader gives them, any field it doesn't know after", () => {
    const node = {
      mode: "disabled",
      config: { b: 1, a: 2 },
      zeta: true,
      label: "Late",
      position: { x: 0, y: 0 },
      type: "prompt",
      id: "n1",
    } as FlowNodeInstance;
    const text = serializeFlowFile({ version: "1.0", graph: { nodes: [node], edges: [] } });
    const keys = [...text.matchAll(/^ {4}"(\w+)":/gm)].map((match) => match[1]);
    expect(keys).toEqual(["id", "type", "position", "config", "label", "mode", "zeta"]);
    expect(text).toContain('"config": {\n      "b": 1,\n      "a": 2\n    }');
  });

  // A field the reader checks but leaves off its list would come back a
  // second time as one it doesn't know, unchecked, over the checked one.
  it("lists every field the reader reads", () => {
    const node = { id: "n1", type: "prompt", position: { x: 0, y: 0 }, config: {} };
    const wire = { id: "e1", source: "n1", sourcePort: "text", target: "n1", targetPort: "text" };
    const text = serializeFlowFile({ version: "1.0", graph: { nodes: [node], edges: [wire] } });
    const graph = parseFlowFile(text)?.graph;
    expect([graph, graph?.nodes[0], graph?.edges[0]].map((read) => Object.keys(read ?? {}))).toEqual([
      GRAPH_FIELDS,
      NODE_FIELDS,
      EDGE_FIELDS,
    ]);
  });

  // Another version's or another tool's: a save that left one out would
  // delete it without a word.
  it("keeps a field it doesn't know on the graph, a node or a wire, as it was found", () => {
    const graph = {
      groups: [{ name: "Intro", nodes: ["n1"] }],
      nodes: [
        {
          later: "The </script> line.",
          id: "n1",
          type: "prompt",
          position: { x: 0, y: 0 },
          config: { scale: 0.5 },
          pins: [{ a: null }, ""],
        },
      ],
      edges: [
        { id: "e1", source: "n1", sourcePort: "text", target: "n1", targetPort: "text", bend: { x: 0.25, y: -1.5 } },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const text = serializeFlowFile({ version: "1.0", graph });
    const read = parseFlowFile(text);
    expect(read?.graph).toEqual(graph);
    expect(read && serializeFlowFile(read)).toBe(text);
    // Each after the fields the reader knows.
    expect([...text.matchAll(/^"(\w+)":/gm)].map((match) => match[1])).toEqual([
      "nodes",
      "edges",
      "viewport",
      "groups",
    ]);
    expect(text).toContain('"targetPort":"text","bend":{"x":0.25,"y":-1.5}}');
  });

  it("escapes a literal </script> in config text so it round-trips intact", async () => {
    const file: Omit<FlowFile, "html"> = {
      version: "1.0",
      graph: {
        nodes: [{ id: "n1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "before </script> after" } }],
        edges: [],
      },
    };

    const html = serializeFlowFile(file);
    expect(html).not.toContain("</script> after");
    const reparsed = await readTempFlow(html);
    expect(reparsed.graph.nodes[0]?.config.text).toBe("before </script> after");
  });

  it("escapes special characters in the name shown in <title>", async () => {
    const file: Omit<FlowFile, "html"> = {
      version: "1.0",
      name: 'A <flow> & "friends"',
      graph: { nodes: [], edges: [] },
    };

    const html = serializeFlowFile(file);
    expect(html).toContain("<title>A &lt;flow&gt; &amp; &quot;friends&quot;</title>");
    const reparsed = await readTempFlow(html);
    expect(reparsed.name).toBe('A <flow> & "friends"');
  });

  it("escapes special characters in the description written to the metadata block", async () => {
    const file: Omit<FlowFile, "html"> = {
      version: "1.0",
      metadata: [{ key: "description", values: ['Uses <angle> & "quoted" text.'] }],
      graph: { nodes: [], edges: [] },
    };

    const html = serializeFlowFile(file);
    expect(html).toContain("<dd>Uses &lt;angle&gt; &amp; &quot;quoted&quot; text.</dd>");
    const reparsed = await readTempFlow(html);
    expect(metadataText(reparsed.metadata, "description")).toBe('Uses <angle> & "quoted" text.');
  });
});

describe("readFlowFile graceful fallback", () => {
  it("reads a nonexistent file as an empty flow file", async () => {
    const missing = path.join(tmpdir(), "pragma-flowfile-test-does-not-exist", "missing.flow.html");
    const result = await readFlowFile(missing);
    expect(result.html).toBe("");
    expect(result.graph).toEqual({ nodes: [], edges: [] });
  });

  it("reads an empty file as an empty flow file, preserving the raw (empty) html", async () => {
    const result = await readTempFlow("");
    expect(result.html).toBe("");
    expect(result.graph).toEqual({ nodes: [], edges: [] });
  });

  it("reads whitespace-only content as empty, preserving the raw html", async () => {
    const result = await readTempFlow("   \n  ");
    expect(result.html).toBe("   \n  ");
    expect(result.graph).toEqual({ nodes: [], edges: [] });
  });

  it('treats html missing data-format="flow" as empty', async () => {
    const result = await readTempFlow("<html><body>not a flow file</body></html>");
    expect(result.graph).toEqual({ nodes: [], edges: [] });
  });

  it("falls back to empty when the graph script contains malformed JSON", async () => {
    const html = `<html data-format="flow" data-id="flow_x"><head>
      <script type="application/json" data-role="graph">{not valid json</script>
    </head><body></body></html>`;
    const result = await readTempFlow(html);
    expect(result.graph).toEqual({ nodes: [], edges: [] });
  });

  it("defaults the graph but still reads the title when the graph script is absent", async () => {
    const html = `<html data-format="flow" data-format-version="1.0"><head>
      <title>Present</title>
    </head><body></body></html>`;
    const result = await readTempFlow(html);
    expect(result.name).toBe("Present");
    expect(result.graph).toEqual({ nodes: [], edges: [] });
  });

  it("defaults the version when the root element declares none", async () => {
    const html = `<html data-format="flow"><head>
      <script type="application/json" data-role="graph">{"nodes":[{"id":"n1","type":"comment","position":{"x":1,"y":2},"config":{}}],"edges":[]}</script>
    </head><body></body></html>`;
    const result = await readTempFlow(html);
    expect(result.version).toBe("1.0");
    expect(result.graph.nodes).toHaveLength(1);
  });

  it("reads no description from a metadata block that has none", async () => {
    const html = `<html data-format="flow" data-id="flow_x"><head><title>No description</title></head><body>
      <dl data-role="metadata"></dl>
    </body></html>`;
    const result = await readTempFlow(html);
    expect(metadataText(result.metadata, "description")).toBeUndefined();
  });
});

// The split a saving caller depends on: blank is a new flow to build,
// unreadable is a file that an empty graph saved back would erase.
describe("parseFlowFile: blank versus unreadable", () => {
  it("reads blank text, or a blank graph block, as an empty graph", () => {
    expect(parseFlowFile("   \n  ")?.graph).toEqual({ nodes: [], edges: [] });
    const blankGraph = `<html data-format="flow"><head>
      <script type="application/json" data-role="graph">  </script>
    </head><body></body></html>`;
    expect(parseFlowFile(blankGraph)?.graph).toEqual({ nodes: [], edges: [] });
  });

  it("is undefined for non-blank text that isn't a flow", () => {
    expect(parseFlowFile("<html><body>not a flow file</body></html>")).toBeUndefined();
  });

  it("is undefined when the graph block isn't JSON, down to one trailing comma", () => {
    const html = `<html data-format="flow"><head>
      <script type="application/json" data-role="graph">{"nodes":[{"id":"n1","type":"comment","position":{"x":0,"y":0},"config":{}},],"edges":[]}</script>
    </head><body></body></html>`;
    expect(parseFlowFile(html)).toBeUndefined();
    expect(parseFlowFile(html.replace("},],", "}],"))?.graph.nodes).toHaveLength(1);
  });
});

describe("readFlowFile per-field parse tolerance", () => {
  async function readGraph(graphJson: string) {
    const html = `<html data-format="flow" data-format-version="1.0" data-id="flow_x"><head>
      <script type="application/json" data-role="graph">${graphJson}</script>
    </head><body></body></html>`;
    return (await readTempFlow(html)).graph;
  }

  it("skips non-object node entries and nodes missing id or type", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [
          "not an object",
          { id: "", type: "comment", position: { x: 0, y: 0 }, config: {} },
          { id: "ok-missing-type", position: { x: 0, y: 0 }, config: {} },
          { id: "n1", type: "comment", position: { x: 0, y: 0 }, config: {} },
        ],
        edges: [],
      }),
    );
    expect(graph.nodes.map((n) => n.id)).toEqual(["n1"]);
  });

  it("defaults a missing or malformed position to {x: 0, y: 0}", async () => {
    const graph = await readGraph(JSON.stringify({ nodes: [{ id: "n1", type: "comment", config: {} }], edges: [] }));
    expect(graph.nodes[0]?.position).toEqual({ x: 0, y: 0 });
  });

  it("drops the whole size when width or height isn't a number", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [
          { id: "n1", type: "comment", position: { x: 0, y: 0 }, config: {}, size: { width: "wide", height: 10 } },
        ],
        edges: [],
      }),
    );
    expect(graph.nodes[0]?.size).toBeUndefined();
  });

  it("drops an invalid hex color, and normalizes a valid short hex", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [
          { id: "n1", type: "comment", position: { x: 0, y: 0 }, config: {}, color: "blue" },
          { id: "n2", type: "comment", position: { x: 0, y: 0 }, config: {}, color: "#abc" },
        ],
        edges: [],
      }),
    );
    expect(graph.nodes[0]?.color).toBeUndefined();
    expect(graph.nodes[1]?.color).toBe("#aabbcc");
  });

  it("trims a Button's toolkit label without borrowing the node's name", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [
          { id: "n1", type: "button", label: "Shorten selection", buttonLabel: "  Tighten  " },
          { id: "n2", type: "button", label: "Graph only" },
          { id: "n3", type: "button", buttonLabel: "  " },
          { id: "n4", type: "button", buttonLabel: 4 },
          { id: "n5", type: "prompt", buttonLabel: "Ask" },
        ],
      }),
    );
    expect(graph.nodes).toHaveLength(5);
    expect(graph.nodes[0]).toMatchObject({ label: "Shorten selection", buttonLabel: "Tighten" });
    for (const node of graph.nodes.slice(1)) expect(node.buttonLabel).toBeUndefined();
  });

  it("keeps only toolkit icon names on Buttons", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [
          { id: "n1", type: "button", buttonIcon: "heading-2" },
          { id: "n2", type: "button", buttonIcon: "url(file.svg)" },
          { id: "n3", type: "button", buttonIcon: ["scissors"] },
          { id: "n4", type: "button", buttonIcon: "bad--name" },
          { id: "n5", type: "prompt", buttonIcon: "scissors" },
        ],
      }),
    );
    expect(graph.nodes).toHaveLength(5);
    expect(graph.nodes[0].buttonIcon).toBe("heading-2");
    for (const node of graph.nodes.slice(1)) expect(node.buttonIcon).toBeUndefined();
  });

  // Only "disabled" is a mode: any other value runs the node, as no mode does.
  it("keeps a disabled mode and drops any other", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [
          { id: "n1", type: "comment", position: { x: 0, y: 0 }, config: {}, mode: "disabled" },
          { id: "n2", type: "comment", position: { x: 0, y: 0 }, config: {}, mode: "bypass" },
          { id: "n3", type: "comment", position: { x: 0, y: 0 }, config: {}, mode: true },
        ],
        edges: [],
      }),
    );
    expect(graph.nodes.map((node) => node.mode)).toEqual(["disabled", undefined, undefined]);
  });

  it("treats an empty label as absent", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [{ id: "n1", type: "comment", position: { x: 0, y: 0 }, config: {}, label: "" }],
        edges: [],
      }),
    );
    expect(graph.nodes[0]?.label).toBeUndefined();
  });

  it("treats an empty or blank description as absent, and one that isn't text too", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [
          { id: "n1", type: "comment", position: { x: 0, y: 0 }, config: {}, description: "" },
          { id: "n2", type: "comment", position: { x: 0, y: 0 }, config: {}, description: "  " },
          { id: "n3", type: "comment", position: { x: 0, y: 0 }, config: {}, description: 7 },
        ],
        edges: [],
      }),
    );
    expect(graph.nodes.map((node) => node.description)).toEqual([undefined, undefined, undefined]);
  });

  // A merge assigns fields by name, and this one would set the prototype.
  it("leaves out a field named __proto__", async () => {
    const graph = await readGraph(
      '{"nodes":[{"id":"n1","type":"comment","config":{},"__proto__":{"mode":"disabled"}}],"edges":[]}',
    );
    expect(Object.keys(graph.nodes[0] ?? {})).toEqual(NODE_FIELDS);
  });

  it("drops an edge missing any single required field, all-or-nothing (unlike node defaulting)", async () => {
    const graph = await readGraph(
      JSON.stringify({
        nodes: [],
        edges: [
          { id: "e1", source: "a", sourcePort: "out", target: "b", targetPort: "in" },
          { id: "e2", source: "a", sourcePort: "out", target: "b", targetPort: "" },
          { source: "a", sourcePort: "out", target: "b", targetPort: "in" },
        ],
      }),
    );
    expect(graph.edges.map((e) => e.id)).toEqual(["e1"]);
  });

  it("keeps an App mode size only when both counts are whole and positive, and never clamps one", async () => {
    const sizes = [
      { columns: 40, rows: 20 },
      { columns: 0, rows: 1 },
      { columns: 2, rows: -1 },
      { columns: 1.5, rows: 2 },
      { columns: "2", rows: 2 },
      { columns: 2 },
      4,
    ];
    const graph = await readGraph(
      JSON.stringify({
        nodes: sizes.map((appModeSize, index) => ({
          id: `n${index}`,
          type: "comment",
          position: { x: 0, y: 0 },
          config: {},
          appModeSize,
        })),
        edges: [],
        runAppModeSize: { columns: 2, rows: 0 },
      }),
    );
    expect(graph.nodes.map((n) => n.appModeSize)).toEqual([
      { columns: 40, rows: 20 },
      ...sizes.slice(1).map(() => undefined),
    ]);
    expect(graph.runAppModeSize).toBeUndefined();
  });

  it("requires viewport's x, y, and zoom to all be numbers, or drops the whole viewport", async () => {
    const graph = await readGraph(JSON.stringify({ nodes: [], edges: [], viewport: { x: 1, y: 2, zoom: "1" } }));
    expect(graph.viewport).toBeUndefined();
  });
});

// The capability digest is what a flow's grants are pinned to, so what it
// covers *and* what it ignores are both contract: a cosmetic edit must not
// re-prompt, and a behavioural one must.
describe("capabilityDigest", () => {
  const base: FlowGraph = {
    nodes: [
      {
        id: "loadNote-1",
        type: "loadNote",
        position: { x: 10, y: 20 },
        config: { notePath: "journal.md" },
      },
      { id: "showText-1", type: "showText", position: { x: 300, y: 20 }, config: {} },
    ],
    edges: [{ id: "e1", source: "loadNote-1", sourcePort: "raw", target: "showText-1", targetPort: "text" }],
  };

  function withNode(patch: Partial<FlowNodeInstance>): FlowGraph {
    return { ...base, nodes: [{ ...base.nodes[0], ...patch }, base.nodes[1]] };
  }

  it("ignores every cosmetic change", () => {
    const digest = capabilityDigest(base);
    expect(capabilityDigest(withNode({ position: { x: 999, y: -40 } }))).toBe(digest);
    expect(capabilityDigest(withNode({ size: { width: 400, height: 300 } }))).toBe(digest);
    expect(capabilityDigest(withNode({ label: "Renamed" }))).toBe(digest);
    expect(capabilityDigest(withNode({ description: "Reads the journal." }))).toBe(digest);
    expect(capabilityDigest(withNode({ color: "#ff0000" }))).toBe(digest);
    const button = { type: "button", config: {} };
    expect(capabilityDigest(withNode({ ...button, buttonLabel: "Tighten" }))).toBe(capabilityDigest(withNode(button)));
    expect(capabilityDigest(withNode({ ...button, buttonIcon: "scissors" }))).toBe(capabilityDigest(withNode(button)));
    expect(capabilityDigest(withNode({ collapsed: true }))).toBe(digest);
    expect(capabilityDigest(withNode({ settingsFolded: true }))).toBe(digest);
    expect(capabilityDigest(withNode({ unusedPinsHidden: true }))).toBe(digest);
    expect(capabilityDigest(withNode({ appModeOrder: 3 }))).toBe(digest);
    expect(capabilityDigest(withNode({ appModeSize: { columns: 4, rows: 3 } }))).toBe(digest);
    expect(capabilityDigest({ ...base, viewport: { x: 500, y: 500, zoom: 2 } })).toBe(digest);
    expect(
      capabilityDigest({ ...base, runAppModeOrder: 2, runAppModeSize: { columns: 2, rows: 1 }, appModeActive: true }),
    ).toBe(digest);
  });

  it("ignores node and edge array order, and config key order", () => {
    const digest = capabilityDigest(base);
    expect(capabilityDigest({ ...base, nodes: [base.nodes[1], base.nodes[0]] })).toBe(digest);
    const reordered = withNode({ config: { b: 2, a: 1 } });
    expect(capabilityDigest(reordered)).toBe(capabilityDigest(withNode({ config: { a: 1, b: 2 } })));
  });

  // Enabling a node adds what it asks for, so a grant must not outlive the change unseen.
  it("changes when a node is disabled", () => {
    expect(capabilityDigest(withNode({ mode: "disabled" }))).not.toBe(capabilityDigest(base));
  });

  it("changes when a config value changes — the case a grant must not survive", () => {
    expect(capabilityDigest(withNode({ config: { notePath: "secrets.md" } }))).not.toBe(capabilityDigest(base));
  });

  it("changes when a node is added or removed, or an edge rewired", () => {
    const digest = capabilityDigest(base);
    expect(capabilityDigest({ ...base, nodes: [base.nodes[0]] })).not.toBe(digest);
    expect(
      capabilityDigest({
        ...base,
        nodes: [...base.nodes, { id: "comment-1", type: "comment", position: { x: 0, y: 0 }, config: {} }],
      }),
    ).not.toBe(digest);
    expect(capabilityDigest({ ...base, edges: [] })).not.toBe(digest);
  });

  // It may decide what a run does for whoever wrote it.
  it("changes with a field it doesn't know, on the graph, a node or a wire", () => {
    const later = { later: true };
    const { nodes, edges } = base;
    const graphs = [
      { ...base, ...later },
      { nodes: [{ ...nodes[0], ...later }, nodes[1]], edges },
      { nodes, edges: [{ ...edges[0], ...later }] },
    ];
    for (const graph of graphs) expect(capabilityDigest(graph)).not.toBe(capabilityDigest(base));
  });

  it("changes when a node's type changes but its id does not", () => {
    expect(capabilityDigest(withNode({ type: "loadImage" }))).not.toBe(capabilityDigest(base));
  });

  // Every grant already stored is pinned to these values, so a new hash
  // implementation must give them byte for byte, text beyond ASCII included.
  it("gives the SHA-256 values grants were pinned to", () => {
    expect(capabilityDigest({ nodes: [], edges: [] })).toBe(
      "57501e5c6808b3e14852a4ea21dc7873abf9409032a06f9b740c973e83f62cf7",
    );
    expect(capabilityDigest(base)).toBe("9d90cb32094814a8f2ca849a6caf49a47730d0a3af51d92b097539cf766fa439");
    const prompt: FlowNodeInstance = {
      id: "p",
      type: "prompt",
      position: { x: 0, y: 0 },
      config: { text: "Café ✓ 日本 🎬", n: 3, on: true },
    };
    expect(capabilityDigest({ nodes: [prompt], edges: [] })).toBe(
      "ec4feaa07b3b9d6f2480e20700745032bb0e1d41baa52289aa1db22f184ef029",
    );
  });
});
