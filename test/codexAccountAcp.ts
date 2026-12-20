import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openAcpTunnel } from "../src/cli/acpTunnel.ts";
import { codexAccountRuntime } from "../src/cli/codexAccount.ts";
import { chatStore } from "../src/server/chatStore.ts";
import type { AcpLaunch } from "../src/server/workArea/acpAdapter.ts";
import { runAcpTurn } from "../src/server/workArea/acpTurn.ts";
import { createEditorSandbox } from "../src/server/workArea/editorSandbox.ts";
import { isolatedAcpTest } from "./support/acpIsolation.ts";
import { chat } from "./support/acpReview.ts";
import { mockCodexAccount } from "./support/codexAccount.ts";
import { type CodexTestTurn, verifyCodexReview } from "./support/codexReview.ts";

// Only the offline namespace trusts the temporary CA. Choose a model
// with client-side tool search to match the scripted Responses exchange.
function offline(launch: AcpLaunch, ca: string) {
  const args = [...launch.args];
  const index = args.lastIndexOf("/bin/node");
  assert(index > 0);
  const cert = "/fixture.crt";
  args.splice(
    index,
    0,
    "--ro-bind",
    ca,
    cert,
    "--setenv",
    "CODEX_CA_CERTIFICATE",
    cert,
    "--setenv",
    "SSL_CERT_FILE",
    cert,
    "--setenv",
    "CODEX_CONFIG",
    JSON.stringify({ model: "gpt-5.5" }),
  );
  return { ...launch, args };
}

await isolatedAcpTest("codex", async (root, start, prefix, sockets) => {
  const base = dirname(root);
  const runtime = codexAccountRuntime(prefix);
  runtime.preflight(root);
  if (start) {
    const api = join(base, "api");
    mkdirSync(api, { mode: 0o700 });
    writeFileSync(join(api, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "fixture-only" }), { mode: 0o600 });
    await assert.rejects(
      runtime.withLogin(root, api, AbortSignal.timeout(10_000), async () => assert.fail("Accepted API login")),
      /ChatGPT login/,
    );
  }
  const account = await mockCodexAccount(base, start);
  try {
    const run: CodexTestTurn = (host, input, signal) =>
      runtime.withLogin(root, account.profile, signal, async (launch) => {
        const tunnel = await openAcpTunnel("codex", join(sockets, "messages.sock"), signal, account.dial);
        try {
          return await runAcpTurn(
            root,
            host,
            async () => offline(launch(await host.agentHome(input.chat, "codex"), sockets), account.ca),
            input,
            signal,
            "codex",
          );
        } finally {
          await tunnel.close();
        }
      });
    if (!start) {
      const host = createEditorSandbox(root);
      assert(host);
      const events = await chatStore().read(host.spaceId, chat);
      const review = await host.review(chat);
      await account.checkSwitches(async () => {
        const input = { chat, scope: "", message: "Do not resume." };
        await assert.rejects(run(host, input, AbortSignal.timeout(15_000)), { code: "conflict" });
        assert.deepEqual(await chatStore().read(host.spaceId, chat), events);
        assert.deepEqual(await host.review(chat), review);
      });
      console.log("Another user and another workspace were both blocked before connecting.");
    }
    await verifyCodexReview("codex-account", root, start, account.model, run);
    account.verify();
    console.log(
      start
        ? "Pragma rejected an API login. Codex renewed its synthetic ChatGPT login."
        : "Codex reused the refreshed login after restart.",
    );
  } finally {
    await account.close();
  }
});
