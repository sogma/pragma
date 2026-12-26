// Calls the function of an Applet that has inputs and outputs (docs/protocol.md,
// Applet nodes), in a hidden sandboxed frame of its own: the card's frame may
// be gone, as when a toolkit button runs the Flow, and is the user's to use.
import type { AppletCall } from "../../src/protocol/appletNode.ts";
import { shortDigest } from "../../src/protocol/canonical.ts";
import { appletRefusal } from "../../src/protocol/types.ts";
import { fetchKeptFile } from "../core/apiClient.ts";
import { injectAppletNodeRuntime } from "../services/appletPage.ts";
import { flowTreePath } from "./flowPaths.ts";

/** How long a run waits for one answer, and how long a refresh does: every
 * other card waits behind a refresh, so it gives up early. */
export const RUN_LIMIT_MS = 30_000;
export const LIVE_LIMIT_MS = 2_000;
// For the Applet and its imports to load, before the first call.
export const LOAD_LIMIT_MS = 10_000;

export const TOO_SLOW_TO_FOLLOW = "Too slow to follow edits. Run updates it.";

const seconds = (ms: number) => `${ms / 1000} seconds`;

/** An Applet that didn't load or answer in time. */
class AppletLateError extends Error {}

export interface AppletCalls {
  // What the Applet's function returned, unchecked. A node's calls go one at
  // a time, each with the whole limit to itself.
  compute(call: AppletCall, signal?: AbortSignal): Promise<unknown>;
  // Removes every frame. A call still going never answers.
  dispose(): void;
}

export interface LiveAppletCalls extends AppletCalls {
  // Lets nodes that were too slow be tried once more.
  retry(nodeIds: readonly string[]): void;
}

/** Calls for the Flow at `flowPath`. Each node's frame stays loaded from its
 * first call to the next, so an Applet that prepares a lot does so once. */
export function createAppletCalls(flowPath: string, limitMs = RUN_LIMIT_MS): AppletCalls {
  const frames = new Map<string, { el: HTMLIFrameElement; appletPath: string; appletHash?: string }>();
  const turns = new Map<string, Promise<unknown>>();
  let nextId = 1;
  let disposed = false;

  function close(nodeId: string): void {
    frames.get(nodeId)?.el.remove();
    frames.delete(nodeId);
  }

  // What `start` hands on, unless the limit passes or the run stops first.
  // Either removes the frame, since nothing else ends a script that never
  // comes back. `over` ends its listeners, and may do so while it adds them:
  // a frame can load as it is appended.
  function within<T>(
    nodeId: string,
    limit: number,
    late: string,
    signal: AbortSignal | undefined,
    start: (done: (value: T) => void, fail: (error: Error) => void, over: AbortSignal) => void,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const over = new AbortController();
      const settle = () => {
        clearTimeout(timer);
        over.abort();
      };
      const abandon = (error: unknown) => {
        settle();
        close(nodeId);
        reject(error);
      };
      const stop = () => abandon(signal?.reason);
      const timer = setTimeout(() => abandon(new AppletLateError(late)), limit);
      signal?.addEventListener("abort", stop, { signal: over.signal });
      start(
        (value) => {
          settle();
          resolve(value);
        },
        (error) => {
          settle();
          reject(error);
        },
        over.signal,
      );
    });
  }

  async function frameFor(call: AppletCall, signal: AbortSignal | undefined): Promise<HTMLIFrameElement> {
    const { nodeId, appletPath, appletHash, state } = call;
    const held = frames.get(nodeId);
    if (held?.appletPath === appletPath && held.appletHash === appletHash) return held.el;
    close(nodeId);
    const file = await fetchKeptFile(flowTreePath(flowPath, appletPath));
    signal?.throwIfAborted();
    if (disposed) throw new Error("The run ended");
    if (file.kind !== "applet") throw new Error(`${appletPath} isn't an Applet`);
    const refusal = file.refusal ?? appletRefusal(file.manifest);
    if (refusal) throw new Error(refusal);
    // The Flow's permissions were given for the code whose hash it recorded,
    // and what this returns goes on to the nodes that hold them.
    if (file.contentHash !== appletHash) {
      throw new Error("This Applet's file changed since the Flow loaded it. Reopen the Flow to load the new version.");
    }
    const el = document.createElement("iframe");
    el.className = "flow-applet-call";
    el.setAttribute("sandbox", "allow-scripts");
    el.setAttribute("aria-hidden", "true");
    // Keeps a script in the frame from taking the focus the user has.
    el.inert = true;
    el.srcdoc = injectAppletNodeRuntime(file.html, file.manifest, file.imports, state);
    frames.set(nodeId, { el, appletPath, appletHash });
    const late = `This Applet didn't load within ${seconds(LOAD_LIMIT_MS)}.`;
    await within<void>(nodeId, LOAD_LIMIT_MS, late, signal, (done, _fail, over) => {
      el.addEventListener("load", () => done(), { signal: over });
      document.body.append(el);
    });
    return el;
  }

  async function ask(call: AppletCall, signal: AbortSignal | undefined): Promise<unknown> {
    signal?.throwIfAborted();
    const { contentWindow } = await frameFor(call, signal);
    const id = nextId++;
    const late = `This Applet didn't answer within ${seconds(limitMs)}, so it was stopped.`;
    return within<unknown>(call.nodeId, limitMs, late, signal, (done, fail, over) => {
      // Its state and outputs are never listened for: saving either would set
      // off the refresh that calls it.
      const onMessage = (event: MessageEvent) => {
        if (event.source !== contentWindow) return;
        const data = event.data as { source?: string; type?: string; id?: number; outputs?: unknown; error?: unknown };
        if (data?.source !== "pragma-applet" || data.type !== "computed" || data.id !== id) return;
        if (typeof data.error === "string") fail(new Error(data.error));
        else done(data.outputs);
      };
      window.addEventListener("message", onMessage, { signal: over });
      const { inputs, state } = call;
      contentWindow?.postMessage({ source: "pragma-host", type: "compute", id, inputs, state }, "*");
    });
  }

  return {
    compute(call, signal) {
      const turn = (turns.get(call.nodeId) ?? Promise.resolve()).then(() => ask(call, signal));
      turns.set(
        call.nodeId,
        turn.catch(() => undefined),
      );
      return turn;
    },
    dispose() {
      disposed = true;
      for (const nodeId of [...frames.keys()]) close(nodeId);
    },
  };
}

/** Calls for the open Flow's refreshes. An answer stands while nothing the
 * Applet receives changes, so an edit further on never repeats its work, and
 * one too slow to keep up waits for Run until its file changes or a run ends. */
export function createLiveAppletCalls(flowPath: string): LiveAppletCalls {
  const calls = createAppletCalls(flowPath, LIVE_LIMIT_MS);
  const answers = new Map<string, { to: string; returned: unknown }>();
  const slow = new Map<string, string | undefined>();
  return {
    ...calls,
    async compute(call, signal) {
      const { nodeId, appletPath, appletHash, inputs, state } = call;
      if (slow.has(nodeId) && slow.get(nodeId) === appletHash) throw new Error(TOO_SLOW_TO_FOLLOW);
      const to = shortDigest({ appletPath, appletHash, inputs, state });
      const known = answers.get(nodeId);
      if (known?.to === to) return known.returned;
      try {
        const returned = await calls.compute(call, signal);
        answers.set(nodeId, { to, returned });
        slow.delete(nodeId);
        return returned;
      } catch (error) {
        if (!(error instanceof AppletLateError)) throw error;
        slow.set(nodeId, appletHash);
        throw new Error(TOO_SLOW_TO_FOLLOW);
      }
    },
    retry(nodeIds) {
      for (const id of nodeIds) slow.delete(id);
    },
  };
}
