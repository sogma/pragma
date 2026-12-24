import { createHash, randomUUID } from "node:crypto";
import { LockBusyError, withFileLock } from "../config/fileLock.ts";
import { readHostStateFile, writeHostStateFile } from "../config/hostStateFile.ts";
import {
  type AgentModelCatalog,
  type AgentModelList,
  type AgentSetupResult,
  type AgentStatus,
  hasAgentModel,
  type SetupAgent,
} from "../protocol/agentSetup.ts";
import type { AgentFlowCompletion } from "../server/flowAccess.ts";
import { AgentModelUnavailableError, type ClaudeCodeHost } from "../server/routes/shared.ts";
import { completeAgentText, discoverAcpModels } from "../server/workArea/acpAdapter.ts";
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
  catalog?: AgentModelCatalog;
  enabled?: string[];
}

function modelList({ catalog, enabled }: Trust): AgentModelList | undefined {
  return catalog && { ...catalog, enabled };
}

function updateCatalog(saved: Trust, catalog: AgentModelCatalog) {
  saved.catalog = catalog;
  saved.enabled = saved.enabled?.filter((id) => catalog.models.some((m) => m.id === id));
}

export function managedAgent(
  agent: SetupAgent,
  root: string,
  space: string,
  current: () => boolean,
  lifetime: AbortSignal,
) {
  const label = agent === "claude" ? "Claude Code" : "Codex";
  const kind = agent === "claude" ? "claude-subscription" : "codex";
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

  async function exclusive<T>(run: () => Promise<T>, queue?: AbortSignal) {
    try {
      return await withFileLock(files(true).lock, run, { waitMs: queue ? 120_000 : 0, signal: queue });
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
        return { state: "connected", executable, modelList: modelList(saved) };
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
      // An app upgrade needs a fresh catalog. A different login also
      // needs its own selection, even when the model names match.
      const previous = read();
      const enabled = previous?.account === account ? previous.enabled : undefined;
      save({ revision, launch: accepted.launch, account, enabled });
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

  function trusted() {
    const saved = read();
    check(connected && current() && saved?.account && saved.revision === connected, "denied", reconnect);
    return saved;
  }

  // A catalog probe starts the same native app as a prompt. Both require
  // the approved executable and login for the duration of the operation.
  async function prepare(saved: Trust, signal: AbortSignal, session: () => string | Promise<string>) {
    const id = saved.account;
    check(id, "denied", reconnect);
    const runtime = discover();
    if (!runtime || runtime.launchId !== saved.launch) connected = undefined;
    check(connected && runtime, "denied", reconnect);
    const approved = () => current() && read()?.revision === saved.revision && discover()?.launchId === saved.launch;
    const matches = async (active: AbortSignal) => {
      try {
        if (approved()) {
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
    check(await matches(signal), "denied", reconnect);
    const cwd = await session();
    const sdk = agent === "claude" ? installedAgentSdk() : undefined;
    check(agent !== "claude" || sdk, "denied", reconnect);
    check(approved(), "denied", reconnect);
    function onModels(catalog: AgentModelCatalog) {
      if (JSON.stringify(saved.catalog) === JSON.stringify(catalog)) return;
      signal.throwIfAborted();
      check(approved(), "denied", reconnect);
      updateCatalog(saved, catalog);
      save(saved);
    }
    return { ...runtime.launch(cwd, sdk), account: { id, matches }, onModels };
  }

  async function models(signal: AbortSignal, enabled?: string[]) {
    return exclusive(async () => {
      const saved = trusted();
      if (enabled) {
        check(saved.catalog, "invalid", "Refresh the model list and try again.");
        const chosen = saved.catalog.models.filter(({ id }) => enabled.includes(id)).map(({ id }) => id);
        check(chosen.length === enabled.length, "invalid", "Refresh the model list and try again.");
        saved.enabled = chosen.length === saved.catalog.models.length ? undefined : chosen;
      } else {
        const launch = await prepare(saved, signal, () => files().cwd);
        updateCatalog(saved, await discoverAcpModels(kind, launch, signal));
      }
      signal.throwIfAborted();
      check(
        current() && read()?.revision === saved.revision && discover()?.launchId === saved.launch,
        "denied",
        reconnect,
      );
      save(saved);
      return modelList(saved);
    });
  }

  function checkModel(saved: Trust, pick: string | undefined) {
    if (pick === undefined) throw new AgentModelUnavailableError("Choose a model for this thread.");
    if (!hasAgentModel(modelList(saved), pick))
      throw new AgentModelUnavailableError(
        "This model is unavailable. Choose another model or refresh the list in AI Models.",
      );
  }

  const completeText: AgentFlowCompletion = async ({ model, prompt, images, signal, authorize }) => {
    const active = AbortSignal.any([signal, lifetime]);
    const revision = trusted().revision;
    return exclusive(async () => {
      const saved = trusted();
      check(saved.revision === revision, "denied", reconnect);
      checkModel(saved, model);
      await authorize();
      const launch = await prepare(saved, active, () => files().cwd);
      return completeAgentText(kind, { ...launch, model }, prompt, active, images);
    }, active);
  };

  const host: ClaudeCodeHost = {
    ...(agent === "claude" && { subscription: true }),
    completeText,
    available(requested, sandbox) {
      if (!connected || requested !== root || sandbox.spaceId !== space) return false;
      try {
        return current() && read()?.revision === connected;
      } catch {
        return false;
      }
    },
    modelList() {
      const saved = read();
      return connected && saved?.revision === connected ? modelList(saved) : undefined;
    },
    async run(requested, sandbox, input, signal) {
      return exclusive(async () => {
        check(requested === root && sandbox.spaceId === space, "denied", reconnect);
        const saved = trusted();
        const pick = input.agentModel;
        checkModel(saved, pick);
        const launch = await prepare(saved, signal, () => sandbox.agentHome(input.thread, agent));
        return runAcpTurn(root, sandbox, { ...launch, model: pick }, input, signal, kind);
      });
    },
  };
  return { host, status, connect, disconnect, models };
}
