import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openAcpTunnel } from "../src/cli/acpTunnel.ts";
import { codexAccountRuntime, runDeviceLogin } from "../src/cli/codexAccount.ts";
import { loadGlobalConfig } from "../src/config/loadConfig.ts";
import { assertAgentRuntime } from "../src/server/workArea/sandboxStore.ts";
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
const sockets = await mkdtemp("/tmp/pragma-codex-");
try {
  // Setup runs outside any one space. Exclude every registered space
  // and library, including ones that aren't open in the editor.
  const roots = Object.values(loadGlobalConfig().spaces ?? {}).flatMap((space) => [
    space.path,
    ...Object.values(space.libraries ?? {}).map((library) => library.path),
  ]);
  assertAgentRuntime([resolve(profile)], roots);
  const runtime = codexAccountRuntime(prefix);
  runtime.preflight(sockets);
  if (action === "login") {
    const tunnel = await openAcpTunnel("codex-login", join(sockets, "messages.sock"), stop.signal);
    try {
      await runtime.enroll(sockets, profile, sockets, stop.signal, (launch) =>
        runDeviceLogin(launch, stop.signal, process.stderr.fd),
      );
    } finally {
      await tunnel.close();
    }
  }
  await runtime.withLogin(sockets, profile, stop.signal, async () => {
    console.log("Codex confirmed one ChatGPT login and workspace locally. No prompt was sent.");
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
} finally {
  await rm(sockets, { recursive: true, force: true });
}
