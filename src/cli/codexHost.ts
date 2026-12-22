import { join } from "node:path";
import { findSpaceId, loadGlobalConfig } from "../config/loadConfig.ts";
import type { AcpHost } from "../server/routes/shared.ts";
import { ThreadBusyError } from "../server/threads.ts";
import { runAcpTurn } from "../server/workArea/acpTurn.ts";
import type { EditorSandbox } from "../server/workArea/editorSandbox.ts";
import { rootIdentity } from "../server/workArea/sandboxBackend.ts";
import { WorkAreaError } from "../server/workArea/spaceFS.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import type { TrialTransport } from "./acpTrial.ts";
import { openAcpTunnel } from "./acpTunnel.ts";
import { type CodexLaunch, withCodexSetup } from "./codexAccount.ts";

export async function createCodexHost(
  spaceRoot: string,
  adapterPrefix: string,
  profile: string,
  transport?: TrialTransport,
): Promise<AcpHost> {
  const original = rootIdentity(spaceRoot);
  const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
  check(spaceId, "denied", "Codex needs a registered space.");

  async function withAccount<T>(
    signal: AbortSignal,
    run: (id: string, launch: CodexLaunch, sockets: string) => Promise<T>,
  ) {
    signal.throwIfAborted();
    try {
      return await withCodexSetup(
        adapterPrefix,
        profile,
        (runtime, _root, sockets) =>
          runtime.withLogin(spaceRoot, profile, signal, (launch, id) => run(id, launch, sockets)),
        transport?.certificates,
      );
    } catch (error) {
      // A stopped turn already has a terminal result in the thread.
      // Replacing it with the request's abort reason would report a 500.
      if (error instanceof WorkAreaError || error instanceof ThreadBusyError) throw error;
      signal.throwIfAborted();
      throw new WorkAreaError("unavailable", "Check the Codex adapter, native CLI and Bubblewrap installation.");
    }
  }

  // A new thread has no saved binding. Pin its account to the one the
  // operator selected at startup, even if the profile is signed in again.
  const account = await withAccount(AbortSignal.timeout(20_000), async (id) => id);
  function available(root: string, host: EditorSandbox) {
    try {
      return (
        root === spaceRoot &&
        host.spaceId === spaceId &&
        rootIdentity(root) === original &&
        findSpaceId(loadGlobalConfig(), root) === spaceId
      );
    } catch {
      return false;
    }
  }
  return {
    available,
    async run(root, host, input, signal) {
      check(available(root, host), "denied", "Codex is unavailable in this space.");
      return withAccount(signal, async (id, launch, sockets) => {
        check(id === account, "conflict", "The Codex account or workspace changed. Restart the editor to switch.");
        const tunnel = await openAcpTunnel("codex", join(sockets, "messages.sock"), signal, transport?.dial);
        try {
          return await runAcpTurn(
            root,
            host,
            async () => launch(await host.agentHome(input.thread, "codex"), sockets),
            input,
            signal,
            "codex",
          );
        } finally {
          await tunnel.close();
        }
      });
    },
  };
}
