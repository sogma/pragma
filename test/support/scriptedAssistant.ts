import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";

export interface AssistantCall {
  name: string;
  input: object;
  before?(): void | Promise<void>;
}

export function scriptedAssistant(calls: AssistantCall[], reply = "Ready for review.") {
  let step = 0;
  return new MockLanguageModelV4({
    async doStream() {
      const call = calls[step++];
      const id = `provider-${step}`;
      await call?.before?.();
      if (call?.name === "stream failure") {
        return { stream: convertArrayToReadableStream([{ type: "error", error: new Error("provider failure") }]) };
      }
      return {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          ...(call
            ? [{ type: "tool-call" as const, toolCallId: id, toolName: call.name, input: JSON.stringify(call.input) }]
            : [
                { type: "text-start" as const, id },
                { type: "text-delta" as const, id, delta: reply },
                { type: "text-end" as const, id },
              ]),
          {
            type: "finish",
            finishReason: { unified: call ? "tool-calls" : "stop", raw: undefined },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
          },
        ]),
      };
    },
  });
}
