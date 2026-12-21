import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openAcpTunnel } from "../src/cli/acpTunnel.ts";
import { codexAccountRuntime, runDeviceLogin } from "../src/cli/codexAccount.ts";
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

await isolatedAcpTest(
  "codex",
  async (root, start, prefix, sockets, transport) => {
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
    console.log(`Testing ${transport} on ${start ? "a new" : "a resumed"} thread.`);
    const account = await mockCodexAccount(base, start, transport === "WebSocket");
    try {
      const profileCommand = (action: string) =>
        spawnSync(
          process.execPath,
          [join(import.meta.dirname, "../scripts/codex-profile.mjs"), action, prefix, account.profile],
          { encoding: "utf8", timeout: 20_000 },
        );
      if (start) {
        const piped = profileCommand("login");
        assert.equal(piped.status, 2);
        assert.match(piped.stderr, /private interactive terminal/);
        const signal = AbortSignal.timeout(15_000);
        const tunnel = await openAcpTunnel("codex-login", join(sockets, "messages.sock"), signal, account.dial);
        const output = join(base, "simulated-terminal");
        const terminal = openSync(output, "wx", 0o600);
        try {
          await runtime.enroll(root, account.profile, sockets, signal, (launch) =>
            runDeviceLogin(offline(launch, account.ca), signal, terminal),
          );
          const prompt = readFileSync(output, "utf8");
          assert(prompt.includes("ABCD-EFGH") && prompt.includes("https://auth.openai.com/codex/device"));
          account.verifyLogin();
          console.log("The native CLI signed into a new profile through the simulated device flow.");
        } finally {
          closeSync(terminal);
          await tunnel.close();
        }
      }
      const checked = profileCommand("check");
      assert.equal(checked.status, 0, "Offline profile check failed");
      assert.equal(
        checked.stdout.trim(),
        "Codex confirmed one ChatGPT login and workspace locally. No prompt was sent.",
      );
      assert.equal(checked.stderr.length, 0, "Profile check emitted unexpected diagnostics");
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
  },
  ["WebSocket", "HTTP fallback"],
);
