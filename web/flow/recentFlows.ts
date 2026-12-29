// The Flows among an app's recent files (recentFiles.ts), each with the tile
// a gallery draws of it.
import type { RecentFlow, RecentFlowsResponse } from "../../src/protocol/api.ts";
import { el } from "../lib/dom.ts";
import type { FlowTiles } from "../services/flowTiles.ts";
import {
  createRecentFiles,
  type RecentFiles,
  type RecentFilesDeps,
  type RecentPicture,
} from "../services/recentFiles.ts";
import { flowTile } from "./flowTile.ts";

export interface RecentFlowsDeps extends Pick<RecentFilesDeps<RecentFlow>, "open" | "isShowing" | "onState"> {
  fetch(): Promise<RecentFlowsResponse>;
  tiles: FlowTiles;
}

function flowPicture(tiles: FlowTiles, drawn: (there: boolean) => void): RecentPicture<RecentFlow> {
  const element = el("span", "recent-flow-picture");
  let asked: string | undefined;
  let stop: (() => void) | undefined;
  return {
    element,
    // The last picture stays until the Flow's new one is here.
    show({ path, version }) {
      if (version === asked) return;
      asked = version;
      stop?.();
      stop = tiles.watch(path, version, (graph) => {
        element.replaceChildren(...(graph ? [flowTile(graph)] : []));
        drawn(graph !== undefined);
      });
    },
    dispose: () => stop?.(),
  };
}

export function createRecentFlows({ fetch, tiles, ...deps }: RecentFlowsDeps): RecentFiles {
  return createRecentFiles<RecentFlow>({
    ...deps,
    fetch: async () => (await fetch()).flows,
    glyph: "flow",
    picture: (drawn) => flowPicture(tiles, drawn),
  });
}
