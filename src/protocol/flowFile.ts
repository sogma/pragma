import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "node-html-parser";
import { canonicalize } from "./canonical.ts";
import { emptyGraph, readGraph } from "./flowGraph.ts";
import { readMetadataBlock } from "./tableReader.ts";
import type { FlowFile, FlowGraph } from "./types.ts";

export function emptyFlowFile(html: string): FlowFile {
  return { version: "1.0", graph: emptyGraph(), html };
}

/** Graceful-fallback reader: a missing, empty, or malformed `.flow.html` file
 * — or one missing its graph block — never throws, it just reads as an empty
 * graph.
 *
 * For callers that never save what they read. One that saves parses the
 * text itself, below, which tells blank from unreadable. */
export async function readFlowFile(filePath: string): Promise<FlowFile> {
  let html: string;
  try {
    html = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return emptyFlowFile("");
    throw error;
  }
  return parseFlowFile(html) ?? emptyFlowFile(html);
}

/** Blank text, or a blank graph block, is a new, empty graph; non-blank text
 * that isn't a flow, or whose graph block isn't JSON, is `undefined`. Saving
 * that empty graph back would erase the file (docs/protocol.md's
 * "Reading and write protection").
 *
 * Read purely as data, never run in an iframe: `.flow.html` carries no
 * executable script of its own (see FlowPortType's doc comment in types.ts). */
export function parseFlowFile(html: string): FlowFile | undefined {
  if (!html.trim()) return emptyFlowFile(html);
  try {
    const root = parse(html);
    const htmlElement = root.querySelector("html");
    if (htmlElement?.getAttribute("data-format") !== "flow") return undefined;

    const graphText = root.querySelector('script[data-role="graph"]')?.textContent.trim();
    const graph = graphText ? readGraph(JSON.parse(graphText)) : emptyGraph();

    return {
      version: htmlElement.getAttribute("data-format-version") || "1.0",
      name: root.querySelector("head > title")?.textContent.trim() || undefined,
      metadata: readMetadataBlock(root),
      graph,
      html,
    };
  } catch {
    return undefined;
  }
}

function byId(left: { id: string }, right: { id: string }): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/** A flow's grant-pinning hash: SHA-256 over only the part of a graph that
 * decides what a run can do — nodes, wiring, and every config value a node
 * reads. Not the whole file, as an applet pins: dragging a node or resizing a
 * card rewrites the file, and a grant has to survive that.
 *
 * The excluded keys are named and everything else is kept, so a field added
 * later lands in the digest by default — misclassifying one then costs an
 * extra consent prompt, never a capability-relevant change left unhashed. */
export function capabilityDigest(graph: FlowGraph): string {
  const nodes = graph.nodes
    .map(
      ({
        position,
        size,
        label,
        comment,
        color,
        collapsed,
        settingsFolded,
        unusedPinsHidden,
        appModeOrder,
        appModeSize,
        ...rest
      }) => rest,
    )
    .sort(byId);
  const { viewport, runAppModeOrder, runAppModeSize, appModeActive, ...rest } = graph;
  return createHash("sha256")
    .update(JSON.stringify(canonicalize({ ...rest, nodes, edges: [...graph.edges].sort(byId) })))
    .digest("hex");
}
