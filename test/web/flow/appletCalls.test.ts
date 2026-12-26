// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppletCall } from "../../../src/protocol/appletNode.ts";
import type { AppletPorts } from "../../../src/protocol/types.ts";
import { fetchKeptFile } from "../../../web/core/apiClient.ts";
import {
  createAppletCalls,
  createLiveAppletCalls,
  LIVE_LIMIT_MS,
  LOAD_LIMIT_MS,
  RUN_LIMIT_MS,
  TOO_SLOW_TO_FOLLOW,
} from "../../../web/flow/appletCalls.ts";
import { appletFile, fakeAppletFrames } from "../support/fakeAppletFrames.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchKeptFile: vi.fn(),
}));

const PORTS: AppletPorts = {
  inputs: [{ id: "n", type: "number", label: "n", required: false }],
  outputs: [{ id: "double", type: "number", label: "double" }],
};
const call = (n: number, over: Partial<AppletCall> = {}): AppletCall => ({
  nodeId: "applet-1",
  appletPath: "double.applet.html",
  appletHash: "hash-1",
  inputs: { n: { type: "number", value: n } },
  state: undefined,
  ...over,
});
const numberOf = (inputs: Record<string, unknown>) => (inputs.n as { value: number }).value;
const stuck = () => new Promise(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(fetchKeptFile)
    .mockReset()
    .mockImplementation(async () => appletFile(PORTS));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("calling an Applet's function", () => {
  it("hands it the inputs and the state, in one hidden, sandboxed frame that stays loaded until the end", async () => {
    const { loaded, open } = fakeAppletFrames((inputs, state) => ({ double: numberOf(inputs) * 2, state }));
    const calls = createAppletCalls("flows/a.flow.html");
    expect(await calls.compute(call(2, { state: { k: 1 } }))).toEqual({ double: 4, state: { k: 1 } });
    expect(await calls.compute(call(3, { state: { k: 2 } }))).toEqual({ double: 6, state: { k: 2 } });
    expect(fetchKeptFile).toHaveBeenCalledExactlyOnceWith("flows/double.applet.html");
    expect(loaded).toHaveLength(1);
    expect(loaded[0].getAttribute("sandbox")).toBe("allow-scripts");
    expect([loaded[0].inert, loaded[0].getAttribute("aria-hidden")]).toEqual([true, "true"]);
    calls.dispose();
    expect(open()).toEqual([]);
  });

  it("fails with the Applet's own error, and goes on with the next call", async () => {
    fakeAppletFrames((inputs) => {
      if (numberOf(inputs) < 0) throw new Error("n is below zero");
      return { double: numberOf(inputs) * 2 };
    });
    const calls = createAppletCalls("a.flow.html");
    await expect(calls.compute(call(-1))).rejects.toThrow("n is below zero");
    expect(await calls.compute(call(1))).toEqual({ double: 2 });
  });

  it("asks one thing at a time, so a call that waited its turn still has the whole limit", async () => {
    const asked: number[] = [];
    fakeAppletFrames(async (inputs) => {
      asked.push(numberOf(inputs));
      await new Promise((resolve) => setTimeout(resolve, RUN_LIMIT_MS - 1));
      return { double: numberOf(inputs) * 2 };
    });
    const calls = createAppletCalls("a.flow.html");
    const answers = Promise.all([calls.compute(call(1)), calls.compute(call(2))]);
    await vi.advanceTimersByTimeAsync(RUN_LIMIT_MS - 2);
    expect(asked).toEqual([1]);
    await vi.advanceTimersByTimeAsync(RUN_LIMIT_MS);
    expect(await answers).toEqual([{ double: 2 }, { double: 4 }]);
  });

  it("removes a frame that never answers, and loads a new one for the next call", async () => {
    const { loaded, open } = fakeAppletFrames((inputs) => (numberOf(inputs) === 0 ? stuck() : { double: 2 }));
    const calls = createAppletCalls("a.flow.html");
    const late = expect(calls.compute(call(0))).rejects.toThrow("didn't answer within 30 seconds");
    await vi.advanceTimersByTimeAsync(RUN_LIMIT_MS);
    await late;
    expect(open()).toEqual([]);
    expect(await calls.compute(call(1))).toEqual({ double: 2 });
    expect(loaded).toHaveLength(2);
  });

  it("gives up on an Applet that never finishes loading", async () => {
    const calls = createAppletCalls("a.flow.html");
    // No stand-in answers here, so nothing says the frame loaded.
    vi.spyOn(HTMLIFrameElement.prototype, "addEventListener").mockImplementationOnce(() => {});
    const late = expect(calls.compute(call(1))).rejects.toThrow("didn't load within 10 seconds");
    await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS);
    await late;
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("stops with the run, the call going and the one waiting alike", async () => {
    const { open } = fakeAppletFrames(stuck);
    const calls = createAppletCalls("a.flow.html");
    const stop = new AbortController();
    const settled = Promise.allSettled([calls.compute(call(1), stop.signal), calls.compute(call(2), stop.signal)]);
    await vi.advanceTimersByTimeAsync(1);
    expect(open()).toHaveLength(1);
    stop.abort(new Error("The run was cancelled"));
    expect((await settled).map((each) => each.status === "rejected" && each.reason.message)).toEqual([
      "The run was cancelled",
      "The run was cancelled",
    ]);
    expect(open()).toEqual([]);
  });

  // The Flow's grants were given for the code whose hash it recorded.
  it("runs only the code the Flow recorded, and nothing that must not run", async () => {
    const { loaded } = fakeAppletFrames(() => ({ double: 2 }));
    const calls = createAppletCalls("a.flow.html");
    await expect(calls.compute(call(1, { appletHash: "older" }))).rejects.toThrow("changed since the Flow loaded it");
    await expect(calls.compute(call(1, { appletHash: undefined }))).rejects.toThrow("changed since the Flow loaded it");
    vi.mocked(fetchKeptFile).mockResolvedValueOnce(appletFile(PORTS, { refusal: "An import is missing." }));
    await expect(calls.compute(call(1))).rejects.toThrow("An import is missing.");
    const declares = appletFile(PORTS, { manifest: { version: "1.0", ports: PORTS, declaresCapabilities: true } });
    vi.mocked(fetchKeptFile).mockResolvedValueOnce(declares);
    await expect(calls.compute(call(1))).rejects.toThrow("declares capabilities");
    expect(loaded).toEqual([]);
  });
});

describe("calling it from a refresh", () => {
  it("answers from before while nothing it receives changed", async () => {
    const answer = vi.fn((inputs: Record<string, unknown>) => ({ double: numberOf(inputs) * 2 }));
    fakeAppletFrames(answer);
    const calls = createLiveAppletCalls("a.flow.html");
    for (const again of [1, 2]) expect([again, await calls.compute(call(2))]).toEqual([again, { double: 4 }]);
    expect(answer).toHaveBeenCalledTimes(1);
    await calls.compute(call(2, { state: { k: 1 } }));
    await calls.compute(call(3, { state: { k: 1 } }));
    expect(answer).toHaveBeenCalledTimes(3);
    calls.dispose();
  });

  it("stops asking one too slow to keep up, until a run ends or its file changes", async () => {
    const answer = vi.fn(stuck);
    fakeAppletFrames(answer);
    const calls = createLiveAppletCalls("a.flow.html");
    const tooSlow = async (over: Partial<AppletCall> = {}) => {
      const late = expect(calls.compute(call(1, over))).rejects.toThrow(TOO_SLOW_TO_FOLLOW);
      await vi.advanceTimersByTimeAsync(LIVE_LIMIT_MS);
      await late;
    };
    await tooSlow();
    await expect(calls.compute(call(2))).rejects.toThrow(TOO_SLOW_TO_FOLLOW);
    expect(answer).toHaveBeenCalledTimes(1);
    calls.retry(["applet-1"]);
    await tooSlow();
    expect(answer).toHaveBeenCalledTimes(2);
    vi.mocked(fetchKeptFile).mockImplementation(async () => appletFile(PORTS, { contentHash: "hash-2" }));
    await tooSlow({ appletHash: "hash-2" });
    expect(answer).toHaveBeenCalledTimes(3);
  });
});
