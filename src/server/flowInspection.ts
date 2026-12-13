// One visible Flow checked without running it, shared by the MCP tool and the
// REST route so the two encodings answer alike (docs/agent-api.md). Nothing
// here starts a node, spends, writes, records a run or asks for a grant, so a
// read-only token may inspect any Flow it can read.
import { analyzeFlow, prepareRun } from "../protocol/flowCompile.ts";
import { capabilityDigest, parseFlowFile } from "../protocol/flowFile.ts";
import { applyRunInputs, FlowInputError } from "../protocol/flowInputs.ts";
import type { UserNeed } from "../protocol/flowNodes.ts";
import { type FlowProblem, problemLine } from "../protocol/flowProblems.ts";
import { type FlowCapabilityDeclaration, flowCapabilityKey } from "../protocol/types.ts";
import { readVisibleFile } from "./agentSurface.ts";
import { isCapabilityGranted, unattendedStanding } from "./grants.ts";
import { type FlowSignature, flowSignature } from "./runnableFlows.ts";

/** A problem as an inspection reports it: its line as an editor lists it,
 * and whether a run reaches the node it is on. A file that isn't read as a
 * Flow is one problem, `unreadable`, on no node. */
export interface InspectedProblem extends Omit<FlowProblem, "code"> {
  code: FlowProblem["code"] | "unreadable";
  appliesToRun?: boolean;
}

/** What a run asks the space's grants for, and whether they hold it now. */
export interface InspectedCapability {
  node: string;
  type: FlowCapabilityDeclaration["type"];
  path?: string;
  column?: string;
  granted: boolean;
}

export interface FlowInspection extends Partial<FlowSignature> {
  path: string;
  // Absent, with inputs, outputs and run, when the file isn't read as a Flow.
  nodes?: number;
  problems: InspectedProblem[];
  run?: {
    inputError?: string;
    unattended: { allowed: boolean; until?: string };
    capabilities: InspectedCapability[];
    // Each node needing what only a user gives, which no run through the
    // agent API has, so such a run fails it.
    needsUser: { node: string; need: UserNeed }[];
  };
}

/** The inspection of the Flow at `relativePath`, with `inputs` as a run
 * would take them; undefined when the agent surface doesn't admit to it.
 *
 * Grants belong to the Flow as saved, and what a run asks for to the Flow
 * with its inputs applied, as the headless runner checks them. Parsed
 * strictly: a malformed graph read as empty would inspect clean. */
export async function inspectFlow(
  spaceRoot: string,
  relativePath: string,
  inputs: Record<string, unknown> = {},
): Promise<FlowInspection | undefined> {
  const html = await readVisibleFile(spaceRoot, relativePath);
  if (html === undefined) return undefined;
  const flow = parseFlowFile(html);
  if (!flow) {
    return {
      path: relativePath,
      problems: [{ code: "unreadable", message: `${relativePath} couldn't be read as a Flow.` }],
    };
  }

  let graph = flow.graph;
  let inputError: string | undefined;
  try {
    graph = applyRunInputs(flow.graph, inputs);
  } catch (error) {
    if (!(error instanceof FlowInputError)) throw error;
    inputError = error.message;
  }
  const analysis = analyzeFlow(graph);
  const prepared = prepareRun(analysis, { flowPath: relativePath, target: { kind: "all" } });
  const subject = { path: relativePath, contentHash: capabilityDigest(flow.graph) };

  const problems = analysis.problems.map((problem): InspectedProblem => {
    const on = problem.node ?? problem.wire?.target;
    const reached = on !== undefined && analysis.nodesById.has(on) && !analysis.leftOut.has(on);
    return { ...problem, message: problemLine(problem, analysis.nodesById), appliesToRun: reached };
  });
  const capabilities: InspectedCapability[] = [];
  for (const { nodeId, capability } of prepared.needs) {
    capabilities.push({
      node: nodeId,
      type: capability.type,
      ...("path" in capability ? { path: capability.path } : {}),
      ...("column" in capability ? { column: capability.column } : {}),
      granted: await isCapabilityGranted(spaceRoot, subject, flowCapabilityKey(capability)),
    });
  }

  return {
    path: relativePath,
    nodes: graph.nodes.length,
    ...flowSignature(flow.graph),
    problems,
    run: {
      ...(inputError !== undefined ? { inputError } : {}),
      unattended: await unattendedStanding(spaceRoot, subject),
      capabilities,
      needsUser: prepared.userNeeds.map(({ nodeId, need }) => ({ node: nodeId, need })),
    },
  };
}
