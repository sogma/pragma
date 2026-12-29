// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { FlowTileGraph, RecentFlow } from "../../../src/protocol/api.ts";
import { createRecentFlows } from "../../../web/flow/recentFlows.ts";
import type { FlowTiles } from "../../../web/services/flowTiles.ts";

afterEach(() => document.body.replaceChildren());

const TILE: FlowTileGraph = { nodes: [{ x: 0, y: 0 }], edges: [] };

it("keeps a Flow's last picture until its new one is here, and its icon in place of one with nothing to draw", async () => {
  let flows: RecentFlow[] = [{ path: "a.flow.html", modified: "2026-12-24T10:00:00.000Z", version: "1" }];
  const asked: { path: string; version: string; draw: Parameters<FlowTiles["watch"]>[2]; left: boolean }[] = [];
  const recent = createRecentFlows({
    fetch: async () => ({ flows }),
    tiles: {
      watch(path, version, draw) {
        const ask = { path, version, draw, left: false };
        asked.push(ask);
        return () => {
          ask.left = true;
        };
      },
    },
    open: vi.fn(),
    isShowing: () => true,
    onState: vi.fn(),
  });
  document.body.append(recent.element);
  const seen = () => [
    recent.element.querySelector(".flow-tile"),
    recent.element.querySelector<HTMLElement>("[data-entry-icon]")?.hidden,
  ];
  const read = async (version: string) => {
    flows = flows.map((flow) => ({ ...flow, version }));
    recent.refresh();
    await vi.waitFor(() => expect(asked.at(-1)?.version).toBe(version));
  };

  await read("1");
  expect(asked.map(({ path }) => path)).toEqual(["a.flow.html"]);
  expect(seen()).toEqual([null, false]);
  asked[0].draw(TILE);
  const [first] = seen();
  expect([first === null, seen()[1]]).toEqual([false, true]);
  // The same version is asked for once, whatever draws the row again.
  recent.follow("a.flow.html");
  expect(asked).toHaveLength(1);

  await read("2");
  expect([asked[0].left, seen()]).toEqual([true, [first, true]]);
  asked[1].draw(undefined);
  expect(seen()).toEqual([null, false]);

  flows = [];
  recent.refresh();
  await vi.waitFor(() => expect(recent.element.childElementCount).toBe(0));
  expect(asked[1].left).toBe(true);
});
