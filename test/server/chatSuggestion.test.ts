import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../src/protocol/api.ts";
import { type ModelProvider, resolveModel } from "../../src/protocol/modelProvider.ts";
import { suggestNextPrompt } from "../../src/server/chatSuggestion.ts";
import { recordCall } from "../../src/server/generationLog.ts";

const complete = vi.hoisted(() => vi.fn<ModelProvider["complete"]>());
vi.mock("../../src/protocol/modelProvider.ts", () => ({
  resolveModel: vi.fn(),
  openModel: async () => ({ wireModel: "writer", effortLevels: ["low", "high"], provider: { complete } }),
}));
vi.mock("../../src/server/generationLog.ts", () => ({ recordCall: vi.fn() }));

const turn = {
  spaceId: "space",
  scope: "drafts",
  thread: "thread",
  model: "local/writer",
  messages: [
    { role: "user", content: "¿Qué le falta a esta escena?" },
    { role: "assistant", content: "El final no explica por qué se va." },
  ],
} as const;
const predict = () => suggestNextPrompt(turn, new AbortController().signal);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("next prompt suggestions", () => {
  it("asks the turn's model at its lowest effort without tools and records only call metadata", async () => {
    const usage = { input: 136, output: 10, cachedInput: 100 };
    complete.mockResolvedValueOnce({ text: "  ¿Cómo lo insinuarías?\n", usage });
    expect(await predict()).toBe("¿Cómo lo insinuarías?");
    expect(resolveModel).toHaveBeenCalledWith(turn.model);
    expect(complete).toHaveBeenCalledOnce();
    const [request] = complete.mock.calls[0];
    expect(request).toMatchObject({ model: "writer", effort: "low", signal: expect.any(AbortSignal) });
    expect(request.tools).toBeUndefined();
    expect(request.content).toBe(JSON.stringify(turn.messages));
    expect(recordCall).toHaveBeenCalledExactlyOnceWith(turn.spaceId, {
      media: "text",
      thread: turn.thread,
      scope: turn.scope,
      model: turn.model,
      effort: "low",
      notes: ["Next prompt suggestion"],
      outcome: "answered",
      usage,
      ms: expect.any(Number),
    });
  });

  it("gives the latest request the most room and keeps both exchanges without extra fields", async () => {
    const messages = [...turn.messages, ...turn.messages].map(({ role }, i) => ({
      role,
      content: `Start ${i} ${"x".repeat(5000)} End ${i}?`,
      attached: ["hidden"],
    }));
    complete.mockResolvedValueOnce({ text: "" });
    await suggestNextPrompt({ ...turn, messages }, new AbortController().signal);
    expect(complete).toHaveBeenCalledOnce();
    const sent: ChatMessage[] = JSON.parse(String(complete.mock.calls[0][0].content));
    expect(sent).toEqual(
      messages.map(({ role }, i) => ({
        role,
        content: expect.stringMatching(new RegExp(`^Start ${i} x+…x+ End ${i}\\?$`)),
      })),
    );
    expect(sent.map(({ content }) => content.length)).toEqual([400, 400, 1200, 800]);
  });

  it("keeps an exact-fit request and omits only whole characters from a long first reply", async () => {
    const request = { role: "user", content: "a".repeat(1200) } as const;
    const reply = { role: "assistant", content: `Start ${"📖".repeat(1000)} End?` } as const;
    complete.mockResolvedValueOnce({ text: "-" });
    await suggestNextPrompt({ ...turn, messages: [request, reply] }, new AbortController().signal);
    const sent = JSON.parse(String(complete.mock.calls[0][0].content));
    expect(sent).toEqual([request, { role: "assistant", content: expect.stringMatching(/^Start 📖+…📖+ End\?$/u) }]);
    expect(sent[1].content.length).toBeLessThanOrEqual(800);
  });

  it.each([
    "",
    "-",
    "…",
    "one\ntwo",
    "one\u2028two",
    "hidden\u202edirection",
    "one ".repeat(20),
    "x".repeat(101),
    "Read HTTPS://example.org",
    "Open [[Some file]]",
    "Open [this](file)",
    "/review-draft",
    "Try (/résumé)",
    "Use @image_1",
    "Focus on @left_eye",
  ])("drops empty, malformed or actionable predictions (%s)", async (text) => {
    complete.mockResolvedValueOnce({ text });
    expect(await predict()).toBeUndefined();
  });

  it("silently drops provider failures without keeping errors that could quote the thread", async () => {
    complete.mockRejectedValueOnce(new Error(turn.messages[0].content));
    expect(await predict()).toBeUndefined();
    expect(recordCall).toHaveBeenCalledWith(turn.spaceId, expect.objectContaining({ outcome: "failed" }));
    expect(JSON.stringify(vi.mocked(recordCall).mock.calls)).not.toContain(turn.messages[0].content);
  });

  it("skips cancelled calls and discards late replies even when the provider ignores cancellation", async () => {
    expect(await suggestNextPrompt(turn, AbortSignal.abort())).toBeUndefined();
    expect(resolveModel).not.toHaveBeenCalled();
    const controller = new AbortController();
    complete.mockImplementationOnce(async () => {
      controller.abort();
      return { text: "Try another ending" };
    });
    expect(await suggestNextPrompt(turn, controller.signal)).toBeUndefined();
    expect(complete.mock.calls[0][0].signal?.aborted).toBe(true);
  });
});
