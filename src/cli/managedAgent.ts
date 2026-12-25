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
import { AgentTurnBusyError, agentFiles } from "../server/workArea/sandboxStore.ts";
import { WorkAreaError } from "../server/workArea/spaceFS.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { registeredAgentRoots } from "./acpSetup.ts";
import { type AgentCommand, agentAccount, loginAgent, signOutAntigravity } from "./agentLogin.ts";
import { ensureAgentSdk, installedAgentSdk } from "./agentSdk.ts";
import { prepareAntigravityProfile, withAntigravityGeneration } from "./antigravityProfile.ts";
import { nativeAgent } from "./nativeAgent.ts";

const reconnect = "The agent or account changed. Reconnect in Settings → AI Models.";
const stale = "The agent changed. Check again before connecting.";

interface Trust {
  revision: string;
  launch?: string;
  account?: string;
  catalog?: AgentModelCatalog;
  // What the catalog was read from.
  build?: string;
  enabled?: string[];
}

function modelList({ catalog, enabled }: Trust): AgentModelList | undefined {
  return catalog && { ...catalog, enabled };
}

function updateCatalog(saved: Trust, catalog: AgentModelCatalog, build: string) {
  saved.catalog = catalog;
  saved.build = build;
  saved.enabled = saved.enabled?.filter((id) => catalog.models.some((m) => m.id === id));
}

export function managedAgent(
  agent: SetupAgent,
  root: string,
  space: string,
  current: () => boolean,
  lifetime: AbortSignal,
) {
  const label = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" }[agent];
  const kind = agent === "claude" ? "claude-subscription" : agent;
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
      .update(JSON.stringify([space, root, runtime.fingerprint]))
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
      const { launchId, location: executable } = runtime;
      if (saved?.launch === launchId && saved.account) {
        offer = undefined;
        connected = saved.revision;
        // Settings reads the list again when none comes with the status.
        const list = saved.build === runtime.build ? modelList(saved) : undefined;
        return { state: "connected", executable, modelList: list };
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
        return runtime;
      }
      approved();
      if (agent === "claude") await ensureAgentSdk(signal);
      if (agent === "antigravity") prepareAntigravityProfile(files().cwd);
      update({ phase: "checking" });
      let account = await agentAccount(agent, approved().command, signal);
      if (!account) {
        update({ phase: "signing-in" });
        await loginAgent(agent, approved().command, signal, (challenge) => update({ phase: "signing-in", challenge }));
        update({ phase: "checking" });
        account = await agentAccount(agent, approved().command, signal);
      }
      check(account, "denied", reconnect);
      const runtime = approved();
      const revision = randomUUID();
      // A different login needs its own selection, even when the model
      // names match.
      const previous = read();
      const enabled = previous?.account === account ? previous.enabled : undefined;
      const trust: Trust = { revision, launch: accepted.launch, account, enabled };
      if (kind === "antigravity") {
        // A Google login alone says nothing about ACP support. Validate the
        // native server before permanently enabling the space's review sandbox.
        const matches = async (active: AbortSignal) =>
          (await agentAccount(agent, approved().command, active)) === account;
        const launch = { ...runtime.launch(files().cwd), account: { id: account, matches } };
        const catalog = await discoverAcpModels(kind, launch, signal);
        check(approved().build === runtime.build, "conflict", stale);
        check(catalog.models.length, "denied", "No Antigravity models are available.");
        updateCatalog(trust, catalog, runtime.build);
      }
      save(trust);
      try {
        activate();
      } catch (error) {
        save({ revision: randomUUID() });
        throw error;
      }
      observed = connected = revision;
    });
  }

  async function disconnect({ signOut }: { signOut?: AbortSignal } = {}) {
    await exclusive(async () => {
      check(current() && observed && read()?.revision === observed, "conflict", stale);
      if (signOut) {
        const saved = trusted();
        const runtime = discover();
        check(agent === "antigravity" && runtime && runtime.launchId === saved.launch, "denied", reconnect);
        prepareAntigravityProfile(files().cwd);
        const account = await checkAccount(runtime.command, signOut);
        const checked = discover();
        check(
          account === saved.account &&
            trusted().revision === saved.revision &&
            checked?.launchId === saved.launch &&
            checked?.build === runtime.build,
          "denied",
          reconnect,
        );
        await signOutAntigravity(runtime.command, signOut);
      }
      save({ revision: randomUUID() });
      connected = offer = undefined;
    });
  }

  function trusted() {
    const saved = read();
    check(connected && current() && saved?.account && saved.revision === connected, "denied", reconnect);
    return saved;
  }

  // Only an answer can end the approval: signed out, or another account. A
  // check that fails or times out stops this use and says nothing about it.
  async function checkAccount(command: AgentCommand, signal: AbortSignal) {
    try {
      return await agentAccount(agent, command, signal);
    } catch {
      signal.throwIfAborted();
      throw new WorkAreaError(
        "denied",
        `Could not check your ${label} account. Check your sign-in there and try again.`,
      );
    }
  }

  // The connected user agreed to this download, and a Pragma update can pin
  // a newer SDK than the one connecting fetched.
  async function claudeSdk(signal: AbortSignal) {
    try {
      return installedAgentSdk() ?? (await ensureAgentSdk(signal));
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof WorkAreaError) throw error;
      throw new Error("Could not download the Claude Agent SDK. Check the connection and try again.");
    }
  }

  // A catalog probe starts the same native app as a prompt. Both require
  // the approved command and login for the duration of the operation.
  async function prepare(saved: Trust, signal: AbortSignal, session: () => string | Promise<string>) {
    const id = saved.account;
    check(id, "denied", reconnect);
    const runtime = discover();
    if (!runtime || runtime.launchId !== saved.launch) connected = undefined;
    check(connected && runtime, "denied", reconnect);
    if (agent === "antigravity") prepareAntigravityProfile(files().cwd);
    const { build } = runtime;
    const approved = () => current() && read()?.revision === saved.revision && discover()?.launchId === saved.launch;
    const matches = async (active: AbortSignal) => {
      if (approved()) {
        const account = await checkAccount(runtime.command, active);
        if (approved()) {
          if (account === id) return true;
          save({ revision: randomUUID(), launch: saved.launch });
        }
      }
      connected = undefined;
      return false;
    };
    check(await matches(signal), "denied", reconnect);
    const cwd = await session();
    const sdk = agent === "claude" ? await claudeSdk(signal) : undefined;
    check(approved(), "denied", reconnect);
    function onModels(catalog: AgentModelCatalog) {
      if (saved.build === build && JSON.stringify(saved.catalog) === JSON.stringify(catalog)) return;
      signal.throwIfAborted();
      check(approved(), "denied", reconnect);
      updateCatalog(saved, catalog, build);
      save(saved);
    }
    return { ...runtime.launch(cwd, sdk), account: { id, matches }, onModels };
  }

  async function readModels(saved: Trust, signal: AbortSignal) {
    const launch = await prepare(saved, signal, () => files().cwd);
    launch.onModels(await discoverAcpModels(kind, launch, signal));
  }

  async function models(signal: AbortSignal, enabled?: string[]) {
    return exclusive(async () => {
      const saved = trusted();
      if (!enabled) await readModels(saved, signal);
      else {
        check(saved.catalog, "invalid", "Refresh the model list and try again.");
        const chosen = saved.catalog.models.filter(({ id }) => enabled.includes(id)).map(({ id }) => id);
        check(chosen.length === enabled.length, "invalid", "Refresh the model list and try again.");
        saved.enabled = chosen.length === saved.catalog.models.length ? undefined : chosen;
        signal.throwIfAborted();
        check(
          current() && read()?.revision === saved.revision && discover()?.launchId === saved.launch,
          "denied",
          reconnect,
        );
        save(saved);
      }
      return modelList(saved);
    });
  }

  // An update can retire a model. Reading the list again first refuses the
  // pick while the message is still a draft, before a session has started.
  async function checkModel(saved: Trust, pick: string | undefined, signal: AbortSignal) {
    if (pick === undefined) throw new AgentModelUnavailableError("Choose a model for this thread.");
    if (saved.catalog && discover()?.build !== saved.build) await readModels(saved, signal);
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
      // The check can start the agent, which needs the permission first.
      await authorize();
      await checkModel(saved, model, active);
      const launch = await prepare(saved, active, () => files().cwd);
      if (kind === "antigravity")
        return withAntigravityGeneration(files().cwd, launch, active, async (isolated) => {
          await authorize();
          return completeAgentText(kind, { ...isolated, model }, prompt, active, images);
        });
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
    expired() {
      try {
        const saved = read();
        return !!saved?.launch && saved.revision !== connected;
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
        await checkModel(saved, pick, signal);
        const launch = await prepare(saved, signal, () => sandbox.agentHome(input.thread, agent));
        return runAcpTurn(root, sandbox, { ...launch, model: pick }, input, signal, kind);
      });
    },
  };
  return { host, status, connect, disconnect, models };
}
