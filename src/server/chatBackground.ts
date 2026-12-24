import { openModel, resolveModel } from "../protocol/modelProvider.ts";
import { type TokenUsage, usageOf } from "../protocol/tokenUsage.ts";
import { recordCall } from "./generationLog.ts";

export interface ThreadOrigin {
  spaceId: string;
  thread: string;
  scope: string;
}

// A title or prediction runs after the reply. Log its usage separately,
// without the draft, the reply or an error that might quote either.
export async function backgroundText(
  { spaceId, thread, scope }: ThreadOrigin,
  model: string,
  request: { task: string; system: string; content: string; timeoutMs: number },
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal?.aborted) return;
  const opened = await openModel(resolveModel(model));
  if (signal?.aborted) return;
  const effort = opened.effortLevels[0];
  const started = Date.now();
  const timeout = AbortSignal.timeout(request.timeoutMs);
  const limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let outcome: "answered" | "failed" = "failed";
  let usage: TokenUsage | undefined;
  try {
    const result = await opened.provider.complete({
      model: opened.wireModel,
      system: request.system,
      content: request.content,
      maxTokens: 256,
      effort,
      signal: limit,
    });
    usage = result.usage;
    outcome = "answered";
    return limit.aborted ? undefined : result.text;
  } catch (error) {
    usage = usageOf(error);
    throw error;
  } finally {
    await recordCall(spaceId, {
      media: "text",
      thread,
      scope,
      model,
      effort,
      notes: [request.task],
      outcome,
      usage,
      ms: Date.now() - started,
    });
  }
}
