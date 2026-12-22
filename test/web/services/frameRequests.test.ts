// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { dispatchFrameRequests } from "../../../web/services/frameRequests.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("dispatchFrameRequests", () => {
  function frameSetup() {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const replies = vi.fn();
    (frame.contentWindow as Window).postMessage = replies as never;
    const onNotice = vi.fn();
    const disposable = dispatchFrameRequests({
      frame: () => frame,
      source: "pragma-x",
      handlers: {
        echo: async (data) => ({ got: data.value }),
        boom: async () => {
          throw new Error("bad");
        },
      },
      onNotice,
    });
    const send = (data: Record<string, unknown>, source: Window | null = frame.contentWindow) =>
      window.dispatchEvent(new MessageEvent("message", { source, data }));
    return { replies, onNotice, send, disposable };
  }

  it("replies to the frame that asked with the handler's result, or its error", async () => {
    const { replies, onNotice, send } = frameSetup();
    send({ source: "pragma-x", type: "echo", requestId: 1, value: "v" });
    send({ source: "pragma-x", type: "boom", requestId: 2 });
    send({ source: "pragma-x", type: "nope", requestId: 3 });
    await tick();
    // Replies land as each handler settles, not in request order.
    const byId = replies.mock.calls.map((call) => call[0]).sort((a, b) => a.requestId - b.requestId);
    expect(byId).toEqual([
      { source: "pragma-host", requestId: 1, result: { got: "v" }, error: undefined },
      { source: "pragma-host", requestId: 2, result: undefined, error: "bad" },
      { source: "pragma-host", requestId: 3, result: undefined, error: "Unknown request type: nope" },
    ]);
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("hands notices on, and ignores other senders, other sources, and everything after dispose", async () => {
    const { replies, onNotice, send, disposable } = frameSetup();
    send({ source: "pragma-x", type: "resize", height: 10 });
    expect(onNotice).toHaveBeenCalledWith({ source: "pragma-x", type: "resize", height: 10 });
    send({ source: "pragma-other", type: "echo", requestId: 4 });
    send({ source: "pragma-x", type: "echo", requestId: 5 }, window);
    send({ source: "pragma-x", type: "echo", requestId: 6 }, null);
    disposable.dispose();
    send({ source: "pragma-x", type: "echo", requestId: 7 });
    await tick();
    expect(replies).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledTimes(1);
  });
});
