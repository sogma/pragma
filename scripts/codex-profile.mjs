import { join } from "node:path";
import { openAcpTunnel } from "../src/cli/acpTunnel.ts";
import { runDeviceLogin, withCodexSetup } from "../src/cli/codexAccount.ts";
import { WorkAreaError } from "../src/server/workArea/spaceFS.ts";

const [, , action, prefix, profile] = process.argv;
if (!["login", "check"].includes(action) || !prefix?.trim() || !profile?.trim() || process.argv.length !== 5) {
  console.error("Usage: npm run acp:codex:profile -- <login|check> <adapter-prefix> <private-directory>");
  process.exit(2);
}
if (action === "login" && !process.stderr.isTTY) {
  console.error("Run sign-in from a private interactive terminal. The CLI displays the device code there.");
  process.exit(2);
}

const stop = new AbortController();
process.once("SIGINT", () => stop.abort());
process.once("SIGTERM", () => stop.abort());
try {
  await withCodexSetup(prefix, profile, async (runtime, root, sockets) => {
    if (action === "login") {
      const tunnel = await openAcpTunnel("codex-login", join(sockets, "messages.sock"), stop.signal);
      try {
        await runtime.enroll(root, profile, sockets, stop.signal, (launch) =>
          runDeviceLogin(launch, stop.signal, process.stderr.fd),
        );
      } finally {
        await tunnel.close();
      }
    }
    await runtime.withLogin(root, profile, stop.signal, async () => {
      console.log("Codex confirmed one ChatGPT login and workspace locally. No prompt was sent.");
    });
  });
} catch (error) {
  if (stop.signal.aborted) console.error("Codex profile check cancelled.");
  else
    console.error(
      error instanceof WorkAreaError
        ? error.message
        : "Check the adapter prefix, native Codex CLI and Bubblewrap installation.",
    );
  process.exitCode = 1;
}
