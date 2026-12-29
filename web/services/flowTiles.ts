import { type FlowTileGraph, type FlowTileResponse, fetchFlowTile } from "../core/apiClient.ts";

const PARALLEL = 4;
const KEPT = 128;

// Undefined for a Flow with nothing to draw.
type Draw = (graph: FlowTileGraph | undefined) => void;

interface Job {
  path: string;
  version: string;
  draws: Set<Draw>;
  controller?: AbortController;
}

export interface FlowTiles {
  watch(path: string, version: string, draw: Draw): () => void;
}

// Both groups can show the same folder. Share the read until the last tile
// leaves, and keep only the recently used geometry as a user scrolls.
export function createFlowTiles(read = fetchFlowTile): FlowTiles {
  const kept = new Map<string, FlowTileResponse>();
  const pending = new Map<string, Job>();
  let running = 0;

  function pump(): void {
    for (const [key, job] of pending) {
      if (running >= PARALLEL) return;
      if (job.controller) continue;
      running++;
      const controller = new AbortController();
      job.controller = controller;
      read(job.path, job.version, controller.signal)
        .then(
          (tile) => {
            if (controller.signal.aborted) return;
            kept.set(key, tile);
            if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
            for (const draw of job.draws) draw(tile.graph);
          },
          () => undefined,
        )
        .finally(() => {
          if (pending.get(key) === job) pending.delete(key);
          running--;
          pump();
        });
    }
  }

  return {
    watch(path, version, draw) {
      const key = `${version}\n${path}`;
      const tile = kept.get(key);
      if (tile) {
        kept.delete(key);
        kept.set(key, tile);
        draw(tile.graph);
        return () => {};
      }
      const job: Job = pending.get(key) ?? { path, version, draws: new Set() };
      job.draws.add(draw);
      pending.set(key, job);
      pump();
      return () => {
        job.draws.delete(draw);
        if (job.draws.size || pending.get(key) !== job) return;
        pending.delete(key);
        job.controller?.abort();
      };
    },
  };
}
