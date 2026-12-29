import { describe, expect, it, vi } from "vitest";
import type { FlowTileResponse } from "../../../web/core/apiClient.ts";
import { createFlowTiles } from "../../../web/services/flowTiles.ts";

const path = "edit.flow.html";
const graph = { nodes: [{ x: 10, y: 20 }], edges: [] };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Flow tiles", () => {
  it("shares an outstanding read between groups and reuses the result only for that file version", async () => {
    const read = vi.fn(async () => ({ graph }));
    const tiles = createFlowTiles(read);
    const left = vi.fn();
    const right = vi.fn();
    const leave = tiles.watch(path, "1", left);
    tiles.watch(path, "1", right);
    leave();
    await settle();
    expect(left).not.toHaveBeenCalled();
    expect(right).toHaveBeenCalledWith(graph);
    tiles.watch(path, "1", left);
    expect(left).toHaveBeenCalledWith(graph);
    expect(read).toHaveBeenCalledTimes(1);
    tiles.watch(path, "2", left);
    tiles.watch("other.flow.html", "1", right);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("drops queued tiles and ignores a late reply after leaving and returning to the same Flow", async () => {
    const first = Promise.withResolvers<FlowTileResponse>();
    const read = vi.fn(async (_path: string, _version: string, _signal: AbortSignal) => first.promise);
    const tiles = createFlowTiles(read);
    const draw = vi.fn();
    const leave = Array.from({ length: 30 }, (_, i) => tiles.watch(`${i}.flow.html`, "1", draw));
    expect(read).toHaveBeenCalledTimes(4);
    for (const stop of leave) stop();
    expect(read.mock.calls.every(([, , signal]) => signal.aborted)).toBe(true);
    read.mockResolvedValue({});
    tiles.watch("0.flow.html", "1", draw);
    first.resolve({ graph });
    await settle();
    expect(read).toHaveBeenCalledTimes(5);
    tiles.watch("0.flow.html", "1", draw);
    expect(read).toHaveBeenCalledTimes(5);
    // The later read found nothing to draw, kept as an answer like any other.
    expect(draw.mock.calls).toEqual([[undefined], [undefined]]);
  });

  it("retries a failed read the next time the tile appears", async () => {
    const read = vi.fn(async () => ({ graph })).mockRejectedValueOnce(new Error("offline"));
    const tiles = createFlowTiles(read);
    const draw = vi.fn();
    tiles.watch(path, "1", draw);
    await settle();
    expect(draw).not.toHaveBeenCalled();
    tiles.watch(path, "1", draw);
    await settle();
    expect(draw).toHaveBeenCalledWith(graph);
  });
});
