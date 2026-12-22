// Routes the requests an embedded page posts to its host, and posts each
// reply. What a request may do is its handler's to check.
import { type Disposable, listen } from "../lib/disposable.ts";

// A request a frame posts. Everything with a requestId gets a reply; the
// rest are notices (an applet's resize).
export interface FrameRequest {
  source?: string;
  type?: string;
  requestId?: number;
  [field: string]: unknown;
}

// A handler's return value is posted back as the reply; a throw is posted
// as its error.
export type FrameHandlers = Record<string, (data: FrameRequest) => Promise<unknown>>;

export interface FrameDispatchOptions {
  // Read per message: a surface replaces its frame on every mount.
  frame(): HTMLIFrameElement;
  // The injected client's `source` tag.
  source: string;
  handlers: FrameHandlers;
  onNotice?(data: FrameRequest): void;
}

// Routes each request the frame posts to its handler and posts the result,
// or the error, back to the window that asked. Scoped to messages from
// that exact frame, so an unrelated sender's message is never taken for one of
// its requests.
export function dispatchFrameRequests(options: FrameDispatchOptions): Disposable {
  return listen(window, "message", (event) => {
    const message = event as MessageEvent;
    if (!message.source || message.source !== options.frame().contentWindow) return;
    const data = message.data as FrameRequest | null;
    if (!data || typeof data !== "object" || data.source !== options.source) return;
    if (typeof data.requestId !== "number") {
      options.onNotice?.(data);
      return;
    }
    const requestId = data.requestId;
    const asker = message.source as Window;
    const respond = (result?: unknown, error?: string) => {
      asker.postMessage({ source: "pragma-host", requestId, result, error }, "*");
    };
    const type = typeof data.type === "string" ? data.type : "";
    const handler = Object.keys(options.handlers).includes(type) ? options.handlers[type] : undefined;
    void (async () => {
      try {
        if (!handler) throw new Error(`Unknown request type: ${String(data.type)}`);
        respond(await handler(data));
      } catch (error) {
        respond(undefined, error instanceof Error ? error.message : "Request failed");
      }
    })();
  });
}
