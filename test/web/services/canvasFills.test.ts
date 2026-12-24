import { describe, expect, it, vi } from "vitest";
import { createCanvasFills, type FillAsk } from "../../../web/services/canvasFills.ts";

const ASK: FillAsk = {
  prompt: "A sun",
  model: "",
  references: [],
  area: { kind: "rectangle", x: 0, y: 0, width: 10, height: 10 },
  origin: { x: 0, y: 0 },
  above: { at: [0] },
};
const MADE = { data: "", place: { x: 0, y: 0, width: 1, height: 1 }, warnings: [] };

function going() {
  const fills = createCanvasFills();
  const answer = Promise.withResolvers<typeof MADE>();
  const id = fills.start("art/poster.canvas.html", ASK, () => answer.promise);
  return { fills, id, answer, stage: () => fills.get(id)?.state.stage };
}

describe("a window's fills", () => {
  it("goes from running to made to the layer it added", async () => {
    const { fills, id, answer, stage } = going();
    const heard = vi.fn();
    fills.subscribe(heard);
    expect(stage()).toBe("running");
    // Only a made one has a layer to add.
    fills.settle(id, { stage: "added", layer: "l1", name: "A sun" });
    expect(stage()).toBe("running");
    answer.resolve(MADE);
    await vi.waitFor(() => expect(stage()).toBe("made"));
    fills.settle(id, { stage: "added", layer: "l1", name: "A sun" });
    expect(fills.get(id)).toMatchObject({ state: { stage: "added", layer: "l1" }, endedAt: expect.any(Number) });
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("keeps a cancelled one cancelled, whatever then arrives", async () => {
    const { fills, id, answer, stage } = going();
    fills.cancel(id);
    answer.resolve(MADE);
    await answer.promise;
    expect(stage()).toBe("cancelled");
  });

  it("drops the picture of one cancelled while it waited for its canvas", async () => {
    const { fills, id, answer, stage } = going();
    answer.resolve(MADE);
    await vi.waitFor(() => expect(stage()).toBe("made"));
    fills.cancel(id);
    expect(fills.get(id)?.state).toEqual({ stage: "cancelled" });
  });

  it("says why one failed, with the setting that would fix it", async () => {
    const { answer, fills, id, stage } = going();
    const need = { kind: "providerKey", provider: "studio" };
    answer.reject(Object.assign(new Error("Studio has no key."), { need }));
    await vi.waitFor(() => expect(stage()).toBe("failed"));
    expect(fills.get(id)?.state).toEqual({ stage: "failed", message: "Studio has no key.", need });
  });

  it("follows the folder around its canvas, and no name that only starts alike", () => {
    const { fills, id } = going();
    fills.move("ar", "b");
    expect(fills.get(id)?.path).toBe("art/poster.canvas.html");
    fills.move("art", "work/art");
    expect(fills.of("work/art/poster.canvas.html").map((fill) => fill.id)).toEqual([id]);
  });
});
