import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ChatResponse } from "../../src/protocol/api.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import type { AcpTurnInput } from "../../src/server/workArea/acpTurn.ts";
import { createEditorSandbox, type EditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { expectedPragmaTools, file, thread, verifyAcpReview } from "./acpReview.ts";
import { type codexModel, isGeneration } from "./codexModel.ts";

export type CodexTestTurn = (host: EditorSandbox, input: AcpTurnInput, signal: AbortSignal) => Promise<ChatResponse>;

export async function verifyCodexReview(
  agent: "codex" | "codex-account",
  root: string,
  start: boolean,
  model: ReturnType<typeof codexModel>,
  run: CodexTestTurn,
) {
  const disk = join(root, file);
  if (start) {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), root));
    writeFileSync(disk, "Mara");
  }
  const host = createEditorSandbox(root);
  assert(host);
  const editor = {
    focused: file,
    selection: { startLine: 1, startColumn: 1, endLine: 1, endColumn: start ? 5 : 13 },
  };
  const turn = (message: string) =>
    run(
      host,
      { thread, scope: "", message, editor, mode: start ? "suggesting" : "viewing" },
      AbortSignal.timeout(30_000),
    );
  const result = await turn(start ? "Use Pragma tools to replace my selection with Mira." : "VERIFY_AGAIN");
  assert.equal(result.reply, start ? "Ready for review." : "Confirmed.");
  const expected = expectedPragmaTools(start);
  const requests = model.requests.filter(isGeneration);
  assert.equal(requests.length, start ? 4 : 3);
  const input = JSON.stringify(requests[0].input);
  assert(input.includes(start ? "Draft.md:1:1-1:5" : "Draft.md:1:1-1:13"));
  assert(input.includes(start ? "Mara" : "Mira by hand"));
  assert.equal(requests[0].tools.includes("tool_search"), true);
  for (const request of requests.slice(1)) {
    assert.deepEqual(request.tools.filter((t) => t.startsWith("mcp__")).sort(), expected);
  }
  assert.equal(model.results.length, start ? 2 : 1);
  assert.match(model.results[0].output, start ? /Mara/ : /Mira by hand/);
  if (start) assert.match(model.results[1].output, /Staged/);
  const app = createSpaceApiRoutes(root, undefined, { editorSandbox: true, ownMachine: true });
  await verifyAcpReview(agent, root, start, host, app, async () => {
    const count = model.requests.length;
    await assert.rejects(turn("Do not replay."), /reload/);
    assert.equal(model.requests.length, count);
  });
}
