import assert from "node:assert/strict";
import { basename, join } from "node:path";
import sharp from "sharp";
import { acpRuntime } from "../src/cli/acpRuntime.ts";
import { nativeAgent } from "../src/cli/nativeAgent.ts";
import { runAcpTurn } from "../src/server/workArea/acpTurn.ts";
import { agentSnapshots } from "../src/server/workArea/agentImages.ts";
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

async function images(root: string, cwd: string) {
  const agent = nativeAgent("codex", cwd);
  assert(agent);
  const launch = agent.launch(cwd);
  launch.env.PRAGMA_FIXTURE = "pragma-test";
  launch.env.CODEX_CONFIG = JSON.stringify({ ...config, ...JSON.parse(launch.env.CODEX_CONFIG) });
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "blue" } })
    .png()
    .toBuffer();
  const data = png.toString("base64");
  const model = await mockCodex(port);
  try {
    await verifyCodexReview("codex", root, true, model, async (host, input, signal) => {
      const images = await agentSnapshots([{ name: "private.png", data }], signal);
      return runAcpTurn(root, host, launch, { ...input, images }, signal, "codex");
    });
    const body = JSON.stringify(model.requests[0].input);
    assert(body.includes("@image_1"));
    assert(body.includes(`"image_url":"data:image/png;base64,${data}"`));
    assert(!body.includes("private.png"));
    console.log("Codex received an inline PNG and editor context without an attachment path.");
  } finally {
    await model.close();
  }
}

await isolatedAcpTest("codex", async (root, start, prefix, sockets) => {
  if (basename(prefix) === "--images") {
    if (start) await images(root, sockets);
    return;
  }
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
