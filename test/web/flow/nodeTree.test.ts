import { describe, expect, it } from "vitest";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { flowNodeTree, foldersOf, type NodeRow } from "../../../web/flow/nodeTree.ts";

type Placed = [type: string, x: number, y: number, config?: Record<string, unknown>];

// Wires are written as "from>to from>to".
function graphOf(nodes: Record<string, Placed>, wires = ""): FlowGraph {
  return {
    nodes: Object.entries(nodes).map(
      ([id, [type, x, y, config = {}]]) => ({ id, type, position: { x, y }, config }) as FlowNodeInstance,
    ),
    edges: wires
      .split(" ")
      .filter(Boolean)
      .map((wire, at) => {
        const [source, target] = wire.split(">");
        return { id: `w${at}`, source, sourcePort: "text", target, targetPort: `in_${at}` };
      }),
  };
}

const outline = (rows: readonly NodeRow[]): string =>
  rows.map(({ node, children }) => (children.length ? `${node.id}(${outline(children)})` : node.id)).join(" ");

const list = (nodes: Record<string, Placed>, wires?: string) => outline(flowNodeTree(graphOf(nodes, wires)));

describe("a Flow's nodes as a list", () => {
  it("lists a Flow with no Button in run order, a chain in one piece and ties as they are placed", () => {
    expect(
      list(
        {
          last: ["showText", 900, 0],
          lone: ["text", 0, 900],
          second: ["generateText", 600, 0],
          low: ["text", 0, 300],
          other: ["showText", 900, 600],
          high: ["text", 300, 0],
          feedsOther: ["text", 0, 100],
        },
        "high>second low>second second>last feedsOther>other",
      ),
    ).toBe("high low second last feedsOther other lone");
  });

  it("gives each Button a folder with its branch, top to bottom, and what two of them run a place below", () => {
    expect(
      list(
        {
          loose: ["text", 0, -500],
          source: ["currentDocument", 0, -200],
          tighten: ["button", 0, 400],
          tightenPrompt: ["prompt", 300, 400],
          tightenResult: ["replaceSelection", 900, 400],
          improve: ["button", 0, 0],
          improvePrompt: ["prompt", 300, 0],
          improveModel: ["text", 0, 100],
          improveResult: ["replaceSelection", 900, 0],
        },
        "improve>improvePrompt source>improvePrompt improveModel>improveResult improvePrompt>improveResult " +
          "tighten>tightenPrompt source>tightenPrompt tightenPrompt>tightenResult",
      ),
    ).toBe("improve(improvePrompt improveModel improveResult) tighten(tightenPrompt tightenResult) loose source");
  });

  it("gives a For Each a folder with its zone, its End last, in the Button's own where a Button runs it", () => {
    const nodes: Record<string, Placed> = {
      show: ["showText", 1500, 0],
      end: ["forEachEnd", 1200, 0, { forEach: "each" }],
      // Placed past the End, but part of what runs per item.
      receipt: ["writeNote", 1800, 0],
      vars: ["templateVariables", 600, 0],
      each: ["forEach", 300, 0],
      rows: ["loadTableRows", 0, 0],
      style: ["text", 0, 300],
    };
    const wires = "rows>each each>vars style>vars vars>end vars>receipt end>show";
    expect(list(nodes, wires)).toBe("rows style each(vars receipt end) show");
    expect(list({ ...nodes, go: ["button", -300, 0] }, `${wires} go>rows`)).toBe(
      "go(rows style each(vars receipt end) show)",
    );
  });

  it("keeps a zone in its For Each's folder when two Buttons run it", () => {
    expect(
      list(
        {
          first: ["button", 0, 0],
          second: ["button", 0, 100],
          each: ["forEach", 300, 0],
          vars: ["templateVariables", 600, 0],
          end: ["forEachEnd", 900, 0, { forEach: "each" }],
        },
        "first>each second>each each>vars vars>end",
      ),
    ).toBe("first second each(vars end)");
  });

  it("says which folders hold a node, the outermost first", () => {
    const rows = flowNodeTree(
      graphOf(
        { go: ["button", 0, 0], each: ["forEach", 300, 0], vars: ["templateVariables", 600, 0] },
        "go>each each>vars",
      ),
    );
    expect(foldersOf(rows, "vars")).toEqual(["go", "each"]);
    expect(foldersOf(rows, "go")).toEqual([]);
    expect(foldersOf(rows, "gone")).toBeUndefined();
  });

  it("lists every node once and after what feeds it, whatever a file on disk wires", () => {
    // Loops, loops through a For Each, Ends that share one, wires to nodes
    // that are gone: a run refuses each, and the list still has every node.
    let seed = 7;
    const next = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * below);
    };
    const types = ["text", "prompt", "button", "forEach", "forEachEnd", "forEach", "forEachEnd"];
    for (let round = 0; round < 400; round++) {
      const count = 1 + next(10);
      const ids = Array.from({ length: count }, (_, at) => `n${at}`);
      const looped = round % 2 === 0;
      const nodes = Object.fromEntries(
        ids.map((id): [string, Placed] => {
          const type = types[looped ? next(types.length) : next(2)];
          return [id, [type, next(5), next(5), type === "forEachEnd" ? { forEach: `n${next(count)}` } : {}]];
        }),
      );
      const wires = Array.from({ length: next(18) }, () => {
        const [a, b] = [next(count + 1), next(count + 1)];
        return looped ? `n${a}>n${b}` : a < b ? `n${a}>n${b}` : "";
      });
      const graph = graphOf(nodes, wires.filter(Boolean).join(" "));
      const within = (rows: readonly NodeRow[]): string[] =>
        rows.flatMap(({ node, children }) => [node.id, ...within(children)]);
      const order = within(flowNodeTree(graph));
      expect([...order].sort(), JSON.stringify(graph)).toEqual([...ids].sort());
      if (looped) continue;
      for (const { source, target } of graph.edges) {
        if (!order.includes(target)) continue;
        expect(order.indexOf(source), JSON.stringify(graph)).toBeLessThan(order.indexOf(target));
      }
    }
  });
});
