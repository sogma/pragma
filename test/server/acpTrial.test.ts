import { describe, expect, it, vi } from "vitest";
import { verifyAcpTrial } from "../../src/cli/acpTrial.ts";
import type { AgentAdapter, AgentRequest } from "../../src/server/workArea/agentHost.ts";

const path = "Draft.md";
const completed = { status: "completed" } as const;
const privateText = "private adapter detail";

function trial(run: AgentAdapter["run"], signal = new AbortController().signal) {
  return verifyAcpTrial({ run }, signal);
}

async function read(turn: AgentRequest) {
  const result = await turn.invoke({ name: "read_space_file", arguments: { path } });
  if (result.kind !== "read") throw new Error("Expected a readable synthetic note");
  return result.content;
}

function edit(turn: AgentRequest, newContent: string) {
  return turn.invoke({ name: "propose_edit_file", arguments: { path, newContent } });
}

describe("ACP trial", () => {
  it("accepts one exact staged edit per fresh note without depending on the reply", async () => {
    const notes: { prompt: string; content: string }[] = [];
    const run = async (turn: AgentRequest) => {
      const content = await read(turn);
      notes.push({ prompt: turn.prompt, content });
      expect(content).toContain("Mara");
      expect((await edit(turn, content.replace("Mara", "Mira"))).kind).toBe("staged");
      if (notes.length === 1) turn.progress("An arbitrary reply.");
      return completed;
    };
    await trial(run);
    await trial(run);
    expect(notes).toHaveLength(2);
    for (const [index, note] of notes.entries()) {
      const marker = note.content.split(/\s+/).find((word) => !notes[1 - index].content.includes(word));
      expect(marker).toBeDefined();
      expect(note.prompt).not.toContain(marker);
    }
  });

  it("never starts an agent when cancelled before the trial", async () => {
    const run = vi.fn<AgentAdapter["run"]>();
    await expect(trial(run, AbortSignal.abort())).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["reply only", "read only", "blind edit"])("rejects false success with %s", async (action) => {
    await expect(
      trial(async (turn) => {
        if (action === "read only") await read(turn);
        if (action === "blind edit") await edit(turn, "Mira");
        turn.progress("Done. Draft.md is ready for review.");
        return completed;
      }),
    ).rejects.toThrow();
  });

  it.each(["wrong name", "lost marker", "extra file", "two edits"])(
    "rejects a staged change with %s",
    async (action) => {
      const changes: string[] = [];
      await expect(
        trial(async (turn) => {
          const original = await read(turn);
          if (action === "two edits") {
            changes.push((await edit(turn, original.replace("Mara", "Maria"))).kind);
            await read(turn);
          }
          const revised = original.replace("Mara", action === "wrong name" ? "Maria" : "Mira");
          changes.push((await edit(turn, action === "lost marker" ? "Mira" : revised)).kind);
          if (action === "extra file") {
            const extra = await turn.invoke({
              name: "propose_create_document",
              arguments: { path: "Extra.md", content: "Extra" },
            });
            changes.push(extra.kind);
          }
          return completed;
        }),
      ).rejects.toThrow();
      expect(changes).toEqual(action === "two edits" || action === "extra file" ? ["staged", "staged"] : ["staged"]);
    },
  );

  it.each(["cancelled", "failed", "threw", "aborted"] as const)(
    "keeps adapter details private when a turn %s after staging the correct edit",
    async (status) => {
      const controller = new AbortController();
      let staged = false;
      const result = trial(async (turn) => {
        const content = await read(turn);
        staged = (await edit(turn, content.replace("Mara", "Mira"))).kind === "staged";
        turn.progress(privateText);
        if (status === "threw") throw new Error(privateText);
        if (status === "aborted") {
          controller.abort();
          return completed;
        }
        return { status, reason: privateText };
      }, controller.signal);
      await expect(result).rejects.toThrow();
      await expect(result).rejects.not.toThrow(privateText);
      expect(staged).toBe(true);
    },
  );
});
