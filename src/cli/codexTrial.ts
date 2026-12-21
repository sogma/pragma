import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { runAcpTrial, type TrialTransport } from "./acpTrial.ts";
import { withCodexSetup } from "./codexAccount.ts";

export async function runCodexTrial(prefix: string, profile: string, signal: AbortSignal, transport?: TrialTransport) {
  signal.throwIfAborted();
  await withCodexSetup(
    prefix,
    profile,
    async (runtime, root, sockets) => {
      const sessions = join(root, "sessions");
      await mkdir(sessions, { mode: 0o700 });
      await runtime.withLogin(root, profile, signal, (launch) =>
        runAcpTrial("codex", launch(sessions, sockets), signal, transport),
      );
    },
    transport?.certificates,
  );
}
