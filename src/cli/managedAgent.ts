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

interface Approval {
  revision: string;
  launch?: string;
  provider?: string;
  expired?: true;
}

interface Provider {
  // Removal changes this even when the same account is added again.
  revision: string;
  account?: string;
  fingerprint?: string;
  catalog?: AgentModelCatalog;
  build?: string;
  enabled?: string[];
}

function modelList({ catalog, enabled }: Provider): AgentModelList | undefined {
  return catalog && { ...catalog, enabled };
}

function withCatalog(saved: Provider, catalog: AgentModelCatalog, build: string): Provider {
  const enabled = saved.enabled?.filter((id) => catalog.models.some((m) => m.id === id));
  return { ...saved, catalog, build, enabled };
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
  let offer: { id: string; launch: string; revision?: string; provider?: string } | undefined;
  let observed: string | undefined;
  const files = (prepare = false) => agentFiles(space, agent, registeredAgentRoots(), prepare);
  const read = () => readHostStateFile<Approval>(files().trust);
  const save = (approval: Approval) => writeHostStateFile(files().trust, approval, { mode: 0o600 });
  const provider = () => readHostStateFile<Provider>(files().provider);
  const saveProvider = (value: Provider) => writeHostStateFile(files().provider, value, { mode: 0o600 });

  function configuredModels() {
    try {
      const saved = provider();
      return saved?.account && current() ? modelList(saved) : undefined;
    } catch {
      return undefined;
    }
  }

  function discover() {
    const runtime = nativeAgent(agent, files().cwd);
    if (!runtime) return;
    const launch = createHash("sha256")
      .update(JSON.stringify([space, root, runtime.fingerprint]))
      .digest("hex");
    return { ...runtime, launchId: launch };
  }

  async function exclusive<T>(scope: "provider" | "space", run: () => Promise<T>, queue?: AbortSignal) {
    try {
      const { lock, providerLock } = files(true);
      const options = { waitMs: queue ? 120_000 : 0, signal: queue };
      // Antigravity installs temporary agents into the shared login profile.
      // Claude and Codex can run in different spaces at the same time.
      const global = scope === "provider" || agent === "antigravity";
      return await withFileLock(lock, global ? () => withFileLock(providerLock, run, options) : run, options);
    } catch (error) {
      if (error instanceof LockBusyError)
        throw new AgentTurnBusyError("The agent is busy. Try again when it finishes.");
      throw error;
    }
  }

  function status(): AgentStatus {
    connected = undefined;
    let trusted = false;
    let configured: string | undefined;
    try {
      const shared = provider();
      configured = shared?.account ? shared.revision : undefined;
      const saved = read();
      observed = saved?.revision;
      trusted = !!(configured && saved?.launch && saved.provider === configured);
      const runtime = discover();
      if (!runtime) {
        offer = undefined;
        return {
          configured,
          state: trusted ? "expired" : "missing",
          detail: `Install ${label} on this computer and check again.`,
        };
      }
      const { launchId, location: executable } = runtime;
      if (
        trusted &&
        saved?.launch === launchId &&
        !saved.expired &&
        shared &&
        runtime.fingerprint === shared.fingerprint
      ) {
        offer = undefined;
        connected = saved.revision;
        // Settings reads the list again when none comes with the status.
        const list = shared.build === runtime.build ? modelList(shared) : undefined;
        return { state: "connected", configured, executable, modelList: list };
      }
      // A second window can open Settings while the first reads the dialog.
      // Both can approve the same launch, but a changed command or a new
      // trust decision invalidates every outstanding approval.
      if (!offer || offer.launch !== launchId || offer.revision !== observed || offer.provider !== shared?.revision)
        offer = { id: randomUUID(), launch: launchId, revision: observed, provider: shared?.revision };
      return {
        state: trusted ? "expired" : "available",
        configured,
        executable,
        approval: offer.id,
        modelList: shared?.account ? modelList(shared) : undefined,
      };
    } catch {
      offer = undefined;
      return {
        configured,
        state: trusted ? "expired" : "missing",
        detail: `Check the ${label} installation and Pragma files.`,
      };
    }
  }

  async function connect(
    approval: string,
    signal: AbortSignal,
    update: (result: AgentSetupResult) => void,
    activate: () => void,
    firstUse: boolean,
  ) {
    check(offer && offer.id === approval, "conflict", stale);
    const accepted = offer;
    offer = undefined;
    return exclusive("provider", async () => {
      function approved() {
        signal.throwIfAborted();
        check(
          current() && read()?.revision === accepted.revision && provider()?.revision === accepted.provider,
          "conflict",
          stale,
        );
        const runtime = discover();
        check(runtime && runtime.launchId === accepted.launch, "conflict", stale);
        return runtime;
      }
      const previous = provider();
      const initial = approved();
      // A pending prompt belongs to the shared account. Only an explicit
      // setup in Settings may replace that account or installation.
      if (firstUse) check(previous?.account && previous.fingerprint === initial.fingerprint, "denied", reconnect);
      if (agent === "claude") await ensureAgentSdk(signal);
      if (agent === "antigravity") prepareAntigravityProfile(files().cwd);
      update({ phase: "checking" });
      let account = await agentAccount(agent, approved().command, signal);
      if (firstUse) check(account && account === previous?.account, "denied", reconnect);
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
      const same = previous?.account === account;
      let shared: Provider =
        same && previous.fingerprint === runtime.fingerprint
          ? previous
          : {
              revision: randomUUID(),
              fingerprint: runtime.fingerprint,
              account,
              enabled: same ? previous.enabled : undefined,
            };
      if (kind === "antigravity" && (shared.build !== runtime.build || !shared.catalog)) {
        // A Google login alone says nothing about ACP support. Validate the
        // native server before permanently enabling the space's review sandbox.
        const matches = async (active: AbortSignal) =>
          (await agentAccount(agent, approved().command, active)) === account;
        const launch = { ...runtime.launch(files().cwd), account: { id: account, matches } };
        const catalog = await discoverAcpModels(kind, launch, signal);
        check(approved().build === runtime.build, "conflict", stale);
        check(catalog.models.length, "denied", "No Antigravity models are available.");
        shared = withCatalog(shared, catalog, runtime.build);
      }
      save({ revision, launch: accepted.launch, provider: shared.revision });
      try {
        activate();
        if (shared !== previous) saveProvider(shared);
      } catch (error) {
        save({ revision: randomUUID() });
        throw error;
      }
      observed = connected = revision;
    });
  }

  async function disconnect() {
    await exclusive("space", async () => {
      check(current() && observed && read()?.revision === observed, "conflict", stale);
      save({ revision: randomUUID() });
      connected = offer = undefined;
    });
  }

  async function remove(registration: string, signOut?: AbortSignal) {
    await exclusive("provider", async () => {
      const shared = provider();
      check(current() && shared?.account && shared.revision === registration, "conflict", stale);
      if (signOut) {
        const saved = trusted();
        const runtime = discover();
        check(agent === "antigravity" && runtime && runtime.launchId === saved.launch, "denied", reconnect);
        prepareAntigravityProfile(files().cwd);
        const account = await checkAccount(runtime.command, signOut);
        const checked = discover();
        check(
          account === shared.account &&
            trusted().revision === saved.revision &&
            checked?.launchId === saved.launch &&
            checked?.build === runtime.build,
          "denied",
          reconnect,
        );
        await signOutAntigravity(runtime.command, signOut);
      }
      saveProvider({ revision: randomUUID() });
      connected = offer = undefined;
    });
  }

  function connection() {
    const saved = read();
    const shared = provider();
    if (connected && saved?.revision === connected && shared?.account && saved.provider === shared.revision)
      return { ...saved, shared };
  }

  function trusted() {
    const saved = connection();
    check(saved && current(), "denied", reconnect);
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

  type Connection = ReturnType<typeof trusted>;

  // A catalog probe starts the same native app as a prompt. Both require
  // the approved command and login for the duration of the operation.
  async function prepare(
    saved: Connection,
    signal: AbortSignal,
    session: () => string | Promise<string>,
    pick?: string,
  ) {
    const id = saved.shared.account;
    check(id, "denied", reconnect);
    const runtime = discover();
    if (!runtime || runtime.launchId !== saved.launch) connected = undefined;
    check(connected && runtime, "denied", reconnect);
    if (agent === "antigravity") prepareAntigravityProfile(files().cwd);
    const { build } = runtime;
    const approved = () => {
      const fresh = connection();
      if (!current() || fresh?.revision !== saved.revision || discover()?.launchId !== saved.launch) return false;
      if (pick && !hasAgentModel(modelList(fresh.shared), pick))
        throw new AgentModelUnavailableError("This model is unavailable. Choose another model in AI Models.");
      return true;
    };
    const matches = async (active: AbortSignal) => {
      if (approved()) {
        const account = await checkAccount(runtime.command, active);
        if (approved()) {
          if (account === id) return true;
          save({ revision: randomUUID(), launch: saved.launch, provider: saved.provider, expired: true });
        }
      }
      connected = undefined;
      return false;
    };
    check(await matches(signal), "denied", reconnect);
    const cwd = await session();
    const sdk = agent === "claude" ? await claudeSdk(signal) : undefined;
    check(approved(), "denied", reconnect);
    async function onModels(catalog: AgentModelCatalog) {
      if (saved.shared.build === build && JSON.stringify(saved.shared.catalog) === JSON.stringify(catalog)) return;
      const publish = async () => {
        signal.throwIfAborted();
        check(approved(), "denied", reconnect);
        // A different space can change its selection during discovery.
        saved.shared = withCatalog(trusted().shared, catalog, build);
        saveProvider(saved.shared);
      };
      if (agent === "antigravity") await publish();
      else await withFileLock(files().providerLock, publish, { signal });
    }
    return { ...runtime.launch(cwd, sdk), account: { id, matches }, onModels };
  }

  async function readModels(saved: Connection, signal: AbortSignal) {
    const launch = await prepare(saved, signal, () => files().cwd);
    await launch.onModels(await discoverAcpModels(kind, launch, signal));
  }

  async function models(signal: AbortSignal, selection?: { provider: string; enabled: string[] }) {
    return exclusive(selection ? "provider" : "space", async () => {
      if (!selection) {
        const saved = trusted();
        await readModels(saved, signal);
        return modelList(saved.shared);
      }
      const saved = provider();
      check(current() && saved?.account && saved.revision === selection.provider, "denied", reconnect);
      const { enabled } = selection;
      check(saved.catalog, "invalid", "Refresh the model list and try again.");
      const chosen = saved.catalog.models.filter(({ id }) => enabled.includes(id)).map(({ id }) => id);
      check(chosen.length === enabled.length, "invalid", "Refresh the model list and try again.");
      saved.enabled = chosen.length === saved.catalog.models.length ? undefined : chosen;
      signal.throwIfAborted();
      saveProvider(saved);
      return modelList(saved);
    });
  }

  // An update can retire a model. Reading the list again first refuses the
  // pick while the message is still a draft, before a session has started.
  async function checkModel(saved: Connection, pick: string | undefined, signal: AbortSignal) {
    if (pick === undefined) throw new AgentModelUnavailableError("Choose a model for this thread.");
    if (saved.shared.catalog && discover()?.build !== saved.shared.build) await readModels(saved, signal);
    if (!hasAgentModel(modelList(saved.shared), pick))
      throw new AgentModelUnavailableError(
        "This model is unavailable. Choose another model or refresh the list in AI Models.",
      );
  }

  const completeText: AgentFlowCompletion = async ({ model, prompt, images, signal, authorize }) => {
    const active = AbortSignal.any([signal, lifetime]);
    const revision = trusted().revision;
    return exclusive(
      "space",
      async () => {
        const saved = trusted();
        check(saved.revision === revision, "denied", reconnect);
        // The check can start the agent, which needs the permission first.
        await authorize();
        await checkModel(saved, model, active);
        const launch = await prepare(saved, active, () => files().cwd, model);
        if (kind === "antigravity")
          return withAntigravityGeneration(files().cwd, launch, active, async (isolated) => {
            await authorize();
            return completeAgentText(kind, { ...isolated, model }, prompt, active, images);
          });
        return completeAgentText(kind, { ...launch, model }, prompt, active, images);
      },
      active,
    );
  };

  const host: ClaudeCodeHost = {
    ...(agent === "claude" && { subscription: true }),
    completeText,
    available(requested, sandbox) {
      if (!connected || requested !== root || sandbox.spaceId !== space) return false;
      try {
        return current() && !!connection();
      } catch {
        return false;
      }
    },
    expired() {
      try {
        const saved = read();
        if (!saved?.launch || saved.revision === connected) return false;
        // An approval from another window still needs its command checked
        // here. Leave it pending so first use checks without asking again.
        if (!saved.expired && saved.revision !== observed) return false;
        return saved.provider === provider()?.revision;
      } catch {
        return false;
      }
    },
    modelList() {
      const saved = connection();
      return saved && modelList(saved.shared);
    },
    async run(requested, sandbox, input, signal) {
      return exclusive("space", async () => {
        check(requested === root && sandbox.spaceId === space, "denied", reconnect);
        const saved = trusted();
        const pick = input.agentModel;
        await checkModel(saved, pick, signal);
        const launch = await prepare(saved, signal, () => sandbox.agentHome(input.thread, agent), pick);
        return runAcpTurn(root, sandbox, { ...launch, model: pick }, input, signal, kind);
      });
    },
  };
  return { host, status, connect, disconnect, models, configuredModels, remove };
}
