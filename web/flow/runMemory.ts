// What a Flow view remembers of each Flow's runs: every node's last outputs,
// which a node's Generate keeps a For Each's item and a random pick to, and
// beside a node the host remembers the fingerprint its outputs answer, for
// the nodes a Generate holds.
import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import type { Recall, RunResult } from "../../src/protocol/flowRuntime.ts";
import { type RowPlace, rowPlace } from "../../src/protocol/rowPlaces.ts";

type Outputs = Record<string, PortValue>;

interface Remembered {
  outputs: Outputs;
  fingerprint?: string;
  // A For Each zone's node gives one result per item, each kept by its
  // fingerprint, so a repeat of any item recalls its own.
  items?: Map<string, Outputs>;
  // A blank model falls back to the default text model and its effort, so a
  // run under another default may have received something else: nothing
  // recalls across one.
  textDefault: string;
}

/** One run's view of its Flow's memory, taken as the run starts. */
export interface FlowRunMemory {
  // A node's outputs in the last run that reached it.
  outputs(nodeId: string): Outputs | undefined;
  recall: Recall;
  // Keeps what the run produced. A node the run was given keeps its entry.
  record(ran: RunResult, given?: ReadonlyMap<string, Outputs>): void;
}

/** Where in its Table the row a Load Random Row gave last is, for a pass that
 * keeps its pick. */
export function rowGiven(outputs: Outputs | undefined): RowPlace | undefined {
  const row = outputs?.row;
  return row?.type === "object" ? rowPlace(row.value) : undefined;
}

// Keyed by Flow path, then node id: one view shows every Flow its group
// opens, and node ids repeat across Flows.
export function createRunMemory(textDefault: () => string): (flowPath: string) => FlowRunMemory {
  const byFlow = new Map<string, Map<string, Remembered>>();
  return (flowPath) => {
    const nodes = byFlow.get(flowPath) ?? new Map<string, Remembered>();
    byFlow.set(flowPath, nodes);
    const fallback = textDefault();
    return {
      outputs: (nodeId) => nodes.get(nodeId)?.outputs,
      recall: (nodeId, fingerprint) => {
        const entry = nodes.get(nodeId);
        if (entry?.textDefault !== fallback) return undefined;
        return entry.fingerprint === fingerprint ? entry.outputs : entry.items?.get(fingerprint);
      },
      record(ran, given) {
        // A zone reached with no items ended on none: a Generate in it runs
        // its list again rather than an item an earlier run read.
        for (const [forEach, zone] of ran.zones ?? []) if (zone.items.length === 0) nodes.delete(forEach);
        const items = new Map<string, Map<string, Outputs>>();
        for (const zone of ran.zones?.values() ?? []) {
          for (const item of zone.items) {
            for (const [id, fingerprint] of item?.fingerprints ?? []) {
              const outputs = item?.outputs.get(id);
              if (!outputs) continue;
              const held = items.get(id) ?? new Map<string, Outputs>();
              held.set(fingerprint, outputs);
              items.set(id, held);
            }
          }
        }
        for (const [id, outputs] of ran.outputs) {
          if (given?.has(id)) continue;
          const held = items.get(id);
          nodes.set(id, {
            outputs,
            fingerprint: ran.fingerprints.get(id),
            textDefault: fallback,
            ...(held ? { items: held } : {}),
          });
        }
      },
    };
  };
}
