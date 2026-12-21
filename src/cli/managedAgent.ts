import { createHash, randomUUID } from "node:crypto";
import { LockBusyError, withFileLock } from "../config/fileLock.ts";
import { readHostStateFile, writeHostStateFile } from "../config/hostStateFile.ts";
import type { AgentSetupResult, AgentStatus, SetupAgent } from "../protocol/agentSetup.ts";
import type { ClaudeCodeHost } from "../server/routes/shared.ts";
import { runAcpTurn } from "../server/workArea/acpTurn.ts";
import { rootIdentity } from "../server/workArea/sandboxBackend.ts";
import { AgentTurnBusyError, agentFiles } from "../server/workArea/sandboxStore.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { registeredAgentRoots } from "./acpSetup.ts";
import { agentAccount, loginAgent } from "./agentLogin.ts";
import { ensureAgentSdk, installedAgentSdk } from "./agentSdk.ts";
import { nativeAgent } from "./nativeAgent.ts";

const reconnect = "The agent or account changed. Reconnect in Settings → AI Models.";
const stale = "The agent changed. Check again before connecting.";

interface Trust {
  revision: string;
  launch?: string;
  account?: string;
}

export function managedAgent(agent: SetupAgent, root: string, space: string, current: () => boolean) {
  const label = agent === "claude" ? "Claude Code" : "Codex";
  let connected: string | undefined;
  let offer: { id: string; launch: string; revision?: string } | undefined;
  let observed: string | undefined;
  const files = (prepare = false) => agentFiles(space, agent, registeredAgentRoots(), prepare);
  const read = () => readHostStateFile<Trust>(files().trust);
  const save = (trust: Trust) => writeHostStateFile(files().trust, trust, { mode: 0o600 });

  function discover() {
    const runtime = nativeAgent(agent, files().cwd);
    if (!runtime) return;
    const launch = createHash("sha256")
      .update(JSON.stringify([space, root, rootIdentity(root), runtime.fingerprint]))
      .digest("hex");
    return { ...runtime, launchId: launch };
  }

  async function exclusive<T>(run: () => Promise<T>) {
    try {
      return await withFileLock(files(true).lock, run, { waitMs: 0 });
    } catch (error) {
      if (error instanceof LockBusyError)
        throw new AgentTurnBusyError("The agent is busy. Try again when it finishes.");
      throw error;
    }
  }

  function status(): AgentStatus {
    connected = undefined;
    let trusted = false;
    try {
      const saved = read();
      observed = saved?.revision;
      trusted = !!saved?.launch;
      const runtime = discover();
      if (!runtime) {
        offer = undefined;
        return { state: trusted ? "expired" : "missing", detail: `Install ${label} on this computer and check again.` };
      }
      const {
        launchId,
        command: { executable },
      } = runtime;
      if (saved?.launch === launchId && saved.account && (agent !== "claude" || installedAgentSdk())) {
        offer = undefined;
        connected = saved.revision;
        return { state: "connected", executable };
      }
      // A second window can open Settings while the first reads the dialog.
      // Both can approve the same launch, but a changed command or a new
      // trust decision invalidates every outstanding approval.
      if (!offer || offer.launch !== launchId || offer.revision !== observed)
        offer = { id: randomUUID(), launch: launchId, revision: observed };
      return { state: trusted ? "expired" : "available", executable, approval: offer.id };
    } catch {
      offer = undefined;
      return { state: trusted ? "expired" : "missing", detail: `Check the ${label} installation and Pragma files.` };
    }
  }

  async function connect(
    approval: string,
    signal: AbortSignal,
    update: (result: AgentSetupResult) => void,
    activate: () => void,
  ) {
    check(offer && offer.id === approval, "conflict", stale);
    const accepted = offer;
    offer = undefined;
    return exclusive(async () => {
      function approved() {
        signal.throwIfAborted();
        check(current() && read()?.revision === accepted.revision, "conflict", stale);
        const runtime = discover();
        check(runtime && runtime.launchId === accepted.launch, "conflict", stale);
        return runtime.command;
      }
      approved();
      if (agent === "claude") await ensureAgentSdk(signal);
      update({ phase: "checking" });
      let account = await agentAccount(agent, approved(), signal);
      if (!account) {
        update({ phase: "signing-in" });
        await loginAgent(agent, approved(), signal, (challenge) => update({ phase: "signing-in", challenge }));
        update({ phase: "checking" });
        account = await agentAccount(agent, approved(), signal);
      }
      check(account, "denied", reconnect);
      approved();
      const revision = randomUUID();
      save({ revision, launch: accepted.launch, account });
      try {
        activate();
      } catch (error) {
        save({ revision: randomUUID() });
        throw error;
      }
      observed = connected = revision;
    });
  }

  async function disconnect() {
    await exclusive(async () => {
      check(current() && observed && read()?.revision === observed, "conflict", stale);
      save({ revision: randomUUID() });
      connected = offer = undefined;
    });
  }

  const host: ClaudeCodeHost = {
    ...(agent === "claude" && { subscription: true }),
    available(requested, sandbox) {
      if (!connected || requested !== root || sandbox.spaceId !== space) return false;
      try {
        return current() && read()?.revision === connected;
      } catch {
        return false;
      }
    },
    async run(requested, sandbox, input, signal) {
      return exclusive(async () => {
        check(host.available(requested, sandbox), "denied", reconnect);
        const saved = read();
        check(saved?.account && saved.revision === connected, "denied", reconnect);
        const id = saved.account;
        const runtime = discover();
        const approved = () =>
          current() && read()?.revision === saved.revision && discover()?.launchId === saved.launch;
        const matches = async (active: AbortSignal) => {
          try {
            if (runtime && runtime.launchId === saved.launch && approved()) {
              const account = await agentAccount(agent, runtime.command, active);
              if (account === id && approved()) return true;
            }
          } catch {
            active.throwIfAborted();
          }
          connected = undefined;
          if (current() && read()?.revision === saved.revision) save({ revision: randomUUID(), launch: saved.launch });
          return false;
        };
        check((await matches(signal)) && runtime, "denied", reconnect);
        const session = await sandbox.agentHome(input.chat, agent);
        const sdk = agent === "claude" ? installedAgentSdk() : undefined;
        check(agent !== "claude" || sdk, "denied", reconnect);
        check(approved(), "denied", reconnect);
        return runAcpTurn(
          root,
          sandbox,
          { ...runtime.launch(session, sdk), account: { id, matches } },
          input,
          signal,
          agent === "claude" ? "claude-subscription" : "codex",
        );
      });
    },
  };
  return { host, status, connect, disconnect };
}
