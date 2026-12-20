import { join } from "node:path";
import { acpRuntime } from "../src/cli/acpRuntime.ts";
import { runAcpTurn } from "../src/server/workArea/acpTurn.ts";
import { isolatedAcpTest } from "./support/acpIsolation.ts";
import { mockCodex } from "./support/codexModel.ts";
import { verifyCodexReview } from "./support/codexReview.ts";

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
    await verifyCodexReview("codex", root, start, model, (host, input, signal) =>
      runAcpTurn(
        root,
        host,
        async () => runtime.launch(await host.agentHome(input.chat, "codex"), sockets),
        input,
        signal,
        "codex",
      ),
    );
  } finally {
    await model.close();
  }
});
