import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { acpRuntime } from "../src/cli/acpRuntime.ts";
import { loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../src/config/loadConfig.ts";
import { createSpaceApiRoutes } from "../src/server/routes.ts";
import { runAcpTurn } from "../src/server/workArea/acpTurn.ts";
import { createEditorSandbox } from "../src/server/workArea/editorSandbox.ts";
import { isolatedAcpTest } from "./support/acpIsolation.ts";
import { chat, expectedPragmaTools, file, verifyAcpReview } from "./support/acpReview.ts";
import { mockCodex } from "./support/codexModel.ts";

const port = 45678;

// Use a model with client-side discovery so the simulator exercises
// the tools returned by this connection, including after a reload.
const config = {
  model: "gpt-5.5",
  model_provider: "pragma",
  model_providers: {
    pragma: {
      name: "Pragma fixture",
      base_url: `http://127.0.0.1:${port}/v1`,
      wire_api: "responses",
      env_key: "PRAGMA_FIXTURE",
      request_max_retries: 0,
      stream_max_retries: 0,
    },
  },
  web_search: "disabled",
  features: { shell_tool: false, unified_exec: false, apps: false, multi_agent: false },
};

await isolatedAcpTest("codex", async (root, start, prefix, sockets) => {
  const disk = join(root, file);
  if (start) {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), root));
    writeFileSync(disk, "Mara");
  }
  const host = createEditorSandbox(root);
  assert(host);
  const runtime = acpRuntime(
    prefix,
    "codex",
    {
      CODEX_PATH: "/bin/codex",
      CODEX_HOME: "/home/agent",
      CODEX_CONFIG: JSON.stringify(config),
      PRAGMA_FIXTURE: "pragma-test",
      INITIAL_AGENT_MODE: "read-only",
      NO_BROWSER: "1",
    },
    port,
  );
  runtime.preflight(root);
  const model = await mockCodex(join(sockets, "messages.sock"));
  try {
    const turn = (message: string) =>
      runAcpTurn(
        root,
        host,
        async () => runtime.launch(await host.agentHome(chat, "codex"), sockets),
        { chat, scope: "", message, mode: start ? "suggesting" : "viewing" },
        AbortSignal.timeout(30_000),
        "codex",
      );
    const result = await turn(start ? "Use Pragma tools to replace Mara with Mira in Draft.md." : "VERIFY_AGAIN");
    assert.equal(result.reply, start ? "Ready for review." : "Confirmed.");
    const expected = expectedPragmaTools(start);
    assert.equal(model.requests.length, start ? 4 : 3);
    assert.equal(model.requests[0].tools.includes("tool_search"), true);
    for (const request of model.requests.slice(1)) {
      assert.deepEqual(request.tools.filter((t) => t.startsWith("mcp__")).sort(), expected);
    }
    assert.equal(model.results.length, start ? 2 : 1);
    assert.match(model.results[0].output, start ? /Mara/ : /Mira by hand/);
    if (start) assert.match(model.results[1].output, /Staged/);
    const app = createSpaceApiRoutes(root, undefined, { editorSandbox: true, ownMachine: true });
    await verifyAcpReview("codex", root, start, host, app, async () => {
      const count = model.requests.length;
      await assert.rejects(turn("Do not replay."), /reload/);
      assert.equal(model.requests.length, count);
    });
  } finally {
    await model.close();
  }
});
