import type { ChatUnanswered } from "./api.ts";

/** Why a turn ended without a reply, and what the user can try. The
 * conversation keeps the reason alone in the reply's place, so the next turn
 * knows: the host builds that from these same words. */
export function unansweredReason(unanswered: ChatUnanswered): { why: string; advice: string } {
  switch (unanswered.reason) {
    case "outputLimit": {
      const limit = `${unanswered.outputTokens.toLocaleString("en-US")}-token limit`;
      return unanswered.thinking
        ? {
            why: `The model used its whole ${limit}, thinking included, before it answered.`,
            advice: " Try a lower effort or ask for less at once.",
          }
        : { why: `The model used its whole ${limit} before it answered.`, advice: " Try asking for less at once." };
    }
    case "contextLimit":
      return {
        why: "The thread filled the model's context window before it answered.",
        advice: " Start a new thread, or give a model you run yourself a longer context length.",
      };
    case "stepLimit":
      return { why: `The assistant stopped after ${unanswered.steps} steps without answering.`, advice: "" };
    case "empty":
      return { why: "The model ended its turn without a reply.", advice: "" };
  }
}
