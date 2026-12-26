import { onTestFinished, vi } from "vitest";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import type { AppletPorts } from "../../../src/protocol/types.ts";
import type { AppletFileResponse } from "../../../web/core/apiClient.ts";

/** An Applet's file as the host reads it. */
export function appletFile(ports: AppletPorts, over: Partial<AppletFileResponse> = {}): AppletFileResponse {
  return {
    kind: "applet",
    path: "test.applet.html",
    revision: "r1",
    manifest: { version: "1.0", ports },
    html: "<p>test</p>",
    contentHash: "hash-1",
    imports: [],
    ...over,
  };
}

type Answer = (inputs: Record<string, PortValue>, state: unknown) => unknown;

/** The frames an Applet's function runs in. The test DOM runs no script in a
 * frame, so each one loads at once and is answered by `answer`, as the client
 * a real one holds would. A promise that never settles is a stuck Applet. */
export function fakeAppletFrames(answer: Answer) {
  const loaded: HTMLIFrameElement[] = [];
  const append = document.body.append.bind(document.body);
  const spy = vi.spyOn(document.body, "append").mockImplementation((...nodes) => {
    append(...nodes);
    for (const frame of nodes) {
      if (!(frame instanceof HTMLIFrameElement) || !frame.classList.contains("flow-applet-call")) continue;
      loaded.push(frame);
      const source = frame.contentWindow as Window;
      const reply = (data: object) =>
        window.dispatchEvent(new MessageEvent("message", { data: { source: "pragma-applet", ...data }, source }));
      source.postMessage = ((call: { id: number; inputs: Record<string, PortValue>; state: unknown }) => {
        void (async () => answer(call.inputs, call.state))().then(
          (outputs) => reply({ type: "computed", id: call.id, outputs }),
          (error: Error) => reply({ type: "computed", id: call.id, error: error.message }),
        );
      }) as Window["postMessage"];
      queueMicrotask(() => frame.dispatchEvent(new Event("load")));
    }
  });
  onTestFinished(() => {
    spy.mockRestore();
    for (const frame of loaded) frame.remove();
  });
  return { loaded, open: () => loaded.filter((frame) => frame.isConnected) };
}
