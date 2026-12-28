import { totalmem } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDrawingTurns, type DrawingCost } from "../../src/server/drawingTurns.ts";
import type { Asked } from "../../src/server/imageProcessor.ts";

vi.mock("node:os", async (load) => {
  const real = await load<typeof import("node:os")>();
  return { ...real, totalmem: vi.fn(real.totalmem) };
});
afterEach(() => {
  vi.restoreAllMocks();
});

const GB = 1024 ** 3;
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

// Drawings that each wait for the test at every step. `done` lists what a
// drawing has got to, and `held` is the memory they have between them.
function desk(memory?: number) {
  const done: string[] = [];
  const steps = new Map<string, () => void>();
  const desk = { done, memory: memory ?? 0, held: 0, most: 0, drawing: 0 };
  const turns = createDrawingTurns(memory === undefined ? undefined : () => desk.memory);
  const step = (name: string) =>
    new Promise<void>((resolve) => {
      done.push(name);
      steps.set(name, resolve);
    });
  const ask = async (name: string, cost: DrawingCost, asked?: Asked) => {
    const place = await turns.enter(cost, asked);
    const bytes = cost.bytes + place.threads * cost.threadBytes;
    desk.held += bytes;
    desk.most = Math.max(desk.most, desk.held);
    try {
      await step(`${name} loads`);
      await place.draw(async () => {
        desk.drawing += place.threads ? 1 : 0;
        expect(desk.drawing).toBeLessThanOrEqual(1);
        await step(`${name} draws`);
        desk.drawing -= place.threads ? 1 : 0;
      });
      done.push(`${name} is drawn`);
    } finally {
      desk.held -= bytes;
      place.leave();
    }
  };
  /** Lets one step end, and returns what that led to, by name. */
  const end = async (name: string) => {
    const from = done.length;
    const resolve = steps.get(name);
    if (!resolve) throw new Error(`No drawing waits at "${name}".`);
    steps.delete(name);
    resolve();
    await settled();
    return done.slice(from).sort();
  };
  return { ...desk, desk, ask, end, waiting: () => [...steps.keys()] };
}
// 30 in all.
const large = { threads: 4, bytes: 10, threadBytes: 5 };
const small = { threads: 0, bytes: 1, threadBytes: 0 };

describe("the turns canvases are drawn in", () => {
  it("draws one at a time on threads, loading only the next meanwhile, and small ones beside it", async () => {
    const { ask, end, done } = desk(100);
    void ask("a", large);
    void ask("b", large);
    void ask("c", large);
    await settled();
    expect(done).toEqual(["a loads"]);
    expect(await end("a loads")).toEqual(["a draws", "b loads"]);
    expect(await end("b loads")).toEqual([]);
    void ask("dot", small);
    await settled();
    expect(await end("dot loads")).toEqual(["dot draws"]);
    expect(await end("dot draws")).toEqual(["dot is drawn"]);
    expect(await end("a draws")).toEqual(["a is drawn", "b draws", "c loads"]);
  });

  it("draws what is on screen ahead of the exports that wait", async () => {
    const { ask, end } = desk(200);
    for (const name of ["a", "b", "c"]) void ask(name, large);
    await settled();
    expect(await end("a loads")).toEqual(["a draws", "b loads"]);
    await end("b loads");
    void ask("preview", large, { onScreen: true });
    await settled();
    // The export has its images already, but the threads are kept for the
    // preview while it loads.
    expect(await end("a draws")).toEqual(["a is drawn"]);
    expect(await end("preview loads")).toContain("preview draws");
    expect(await end("preview draws")).toContain("b draws");
  });

  it("moves one that waits ahead once something on screen asks for it too", async () => {
    const { ask, end } = desk(200);
    const asked: Asked = {};
    void ask("a", large);
    void ask("b", large);
    void ask("c", large, asked);
    await settled();
    await end("a loads");
    asked.onScreen = true;
    expect(await end("a draws")).toEqual(["a is drawn", "c loads"]);
    expect(await end("c loads")).toEqual(["c draws"]);
  });

  it("goes on to the next when one can't load its images or can't be drawn", async () => {
    const turns = createDrawingTurns(() => 30);
    const asked = (work: (draw: <T>(work: () => Promise<T>) => Promise<T>) => Promise<string>) =>
      turns.enter(large).then((place) => work(place.draw).finally(place.leave));
    const drawn = Promise.allSettled([
      asked(() => Promise.reject(new Error("no image"))),
      asked((draw) => draw(() => Promise.reject(new Error("no thread")))),
      asked((draw) => draw(async () => "drawn")),
    ]);
    const [unloaded, failed, last] = await drawn;
    expect([unloaded, failed]).toMatchObject([
      { reason: { message: "no image" } },
      { reason: { message: "no thread" } },
    ]);
    expect(last).toMatchObject({ value: "drawn" });
  });
});

describe("the memory canvases share", () => {
  it("is never overdrawn, however many are asked for at once, and all of them are drawn", async () => {
    const { ask, end, desk: seen, done, waiting } = desk(100);
    const names = Array.from({ length: 40 }, (_, i) => `canvas ${i}`);
    const all = names.map((name, i) => {
      const cost =
        i % 3 ? { ...large, bytes: 3 + ((i * 7) % 40), threadBytes: 3 + (i % 20) } : { ...small, bytes: 5 + (i % 20) };
      return ask(name, cost, { onScreen: i % 5 === 0 });
    });
    await settled();
    // Always the newest step first, so that those that came early wait long.
    for (let next = waiting().at(-1); next; next = waiting().at(-1)) await end(next);
    await Promise.all(all);
    expect(done.filter((step) => step.endsWith("is drawn"))).toHaveLength(names.length);
    expect(seen.most).toBeLessThanOrEqual(100);
    expect(seen.most).toBeGreaterThan(50);
    expect(seen.held).toBe(0);
  });

  it("goes to one that has to wait before those after it, however small they are", async () => {
    const { ask, end, done } = desk(100);
    void ask("a", large);
    void ask("huge", { ...large, bytes: 70 });
    await settled();
    await end("a loads");
    void ask("dot", small);
    await settled();
    expect(done).toEqual(["a loads", "a draws"]);
    expect(await end("a draws")).toEqual(["a is drawn", "dot loads", "huge loads"]);
  });

  it("goes to one that is alone though it shrank while that waited", async () => {
    const { desk: shared, ask, end } = desk(100);
    void ask("a", large);
    void ask("huge", { ...large, bytes: 70 });
    await settled();
    await end("a loads");
    shared.memory = 50;
    expect(await end("a draws")).toEqual(["a is drawn", "huge loads"]);
  });

  it("gives a drawing as many of its threads as it is enough for", async () => {
    const cost = { threads: 4, bytes: 60, threadBytes: 10 };
    const given = async (memory: number) => (await createDrawingTurns(() => memory).enter(cost)).threads;
    expect([await given(500), await given(100), await given(99), await given(70)]).toEqual([4, 4, 3, 1]);
  });

  it("refuses a drawing that it isn't enough for on one thread, or on none", async () => {
    const { enter } = createDrawingTurns(() => 2.06 * GB);
    await expect(enter({ threads: 4, bytes: 3 * GB, threadBytes: GB / 4 })).rejects.toThrow(
      "It takes about 3.3 GB of memory to draw, and only 2 GB can be used on this computer.",
    );
    await expect(enter({ threads: 0, bytes: 3 * GB, threadBytes: 0 })).rejects.toThrow("about 3 GB of memory");
    await expect(createDrawingTurns(() => 1).enter(small)).resolves.toBeDefined();
  });

  it.each([
    ["leaves 2 GB of the computer's", 8 * GB, 0, 6],
    ["is half of a small computer's", 3 * GB, 0, 1],
    ["is counted in the container's, where that is smaller", 8 * GB, 5 * GB, 3],
    ["is counted in the computer's, where a container has no limit", 8 * GB, 2 ** 63, 6],
  ])("%s", async (_, computer, container, fits) => {
    vi.mocked(totalmem).mockReturnValue(computer);
    vi.spyOn(process, "constrainedMemory").mockReturnValue(container);
    const { ask, waiting } = desk();
    for (let i = 0; i < 10; i++) void ask(`${i}`, { ...small, bytes: GB });
    await settled();
    expect(waiting()).toHaveLength(fits);
  });
});
