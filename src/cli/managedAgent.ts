import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type CredentialSlot,
  type CredentialStore,
  type Observation,
  sameObservation,
} from "../config/credentialStore.ts";
import { LockBusyError, withFileLock } from "../config/fileLock.ts";
import type { AgentSetupResult, AgentStatus, SetupAgent } from "../protocol/agentSetup.ts";
import type { AcpHost, ClaudeCodeHost } from "../server/routes/shared.ts";
import {
  AgentTurnBusyError,
  agentLoginLock,
  assertAgentLocation,
  assertAgentRuntime,
  assertAgentStorage,
} from "../server/workArea/sandboxStore.ts";
import { WorkAreaError } from "../server/workArea/spaceFS.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { registeredAgentRoots } from "./acpSetup.ts";
import { agentAdapterInstalled, agentPrerequisite, ensureAgentAdapter, hasLoginStorage } from "./agentInstall.ts";
import { loginAgent } from "./agentLogin.ts";
import { createClaudeCodeHost } from "./claudeCode.ts";
import { personalClaudeProfiles } from "./claudeProfile.ts";
import { createCodexHost } from "./codexHost.ts";
import { personalCodexProfiles } from "./codexProfile.ts";

const reconnect = "Sign in again in Settings → Agents.";
const unsafe = "Check the location and permissions of the private agent files.";

function protectedRoots() {
  return [...registeredAgentRoots(), ...personalClaudeProfiles(), ...personalCodexProfiles()];
}

// Only the CLI's login file follows the account across turns. Its home
// may also contain plugins, settings, transcripts or an unfinished login.
function readLogin(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.uid === process.getuid?.() &&
        !(stat.mode & 0o077) &&
        stat.size > 0 &&
        stat.size <= 1024 * 1024,
      "denied",
      unsafe,
    );
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

async function withProfile<T>(agent: SetupAgent, run: (profile: string, file: string) => Promise<T>) {
  // Desktop credentials are sealed at rest. A crashed CLI must not
  // leave a plaintext copy in a persistent temporary directory.
  check(hasLoginStorage(), "denied", unsafe);
  const profile = mkdtempSync("/dev/shm/pragma-login-");
  try {
    assertAgentRuntime([profile], protectedRoots());
    return await run(profile, join(profile, agent === "claude" ? ".credentials.json" : "auth.json"));
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

export function managedAgent(
  agent: SetupAgent,
  root: string,
  space: string,
  store: CredentialStore,
  current: () => boolean,
) {
  const slot: CredentialSlot = { kind: "agent-sign-ins", id: `${space}-${agent}` };
  const endpoint = agent === "claude" ? "https://api.anthropic.com" : "https://chatgpt.com";
  const adapters = join(homedir(), ".pragma-agents");
  const prefix = join(adapters, agent);
  const lock = agentLoginLock(space, store.backing, agent);
  let connected = false;
  let expired: Observation | undefined;
  let observed: Observation | undefined;

  function verifyLocation(create: boolean) {
    const roots = protectedRoots();
    const dir = lstatSync(adapters, { throwIfNoEntry: false });
    if (!dir) {
      assertAgentLocation(adapters, roots);
      if (!create) return;
      mkdirSync(adapters, { mode: 0o700 });
    }
    assertAgentRuntime([adapters], roots);
    const stat = lstatSync(adapters);
    check(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077), "denied", unsafe);
  }

  async function exclusive<T>(run: () => Promise<T>) {
    try {
      assertAgentStorage(space, lock, protectedRoots());
      return await withFileLock(lock, run, { waitMs: 0 });
    } catch (error) {
      if (error instanceof LockBusyError)
        throw new AgentTurnBusyError("The agent login is busy. Try again when it finishes.");
      throw error;
    }
  }

  function openHost(profile: string): Promise<AcpHost> {
    return agent === "claude"
      ? createClaudeCodeHost(root, prefix, { profile })
      : createCodexHost(root, prefix, profile);
  }

  async function status(): Promise<AgentStatus> {
    try {
      if (process.platform !== "linux" || process.arch !== "x64")
        return { state: "missing", detail: "Local agents require Linux x86-64." };
      assertAgentStorage(space, lock, protectedRoots());
      verifyLocation(false);
      const detail = agentPrerequisite(agent, prefix);
      const state = await store.inspect(slot);
      observed = state.observation;
      const saved = state.state === "live" && state.endpoint === endpoint;
      if (expired && !sameObservation(expired, observed)) expired = undefined;
      if (saved && !detail && !agentAdapterInstalled(agent, prefix)) expired = observed;
      connected = saved && !expired && !detail;
      if (detail) return { state: saved ? "connected" : "missing", detail };
      if (connected) return { state: "connected" };
      if (state.state === "unreadable" || saved) return { state: "expired", detail: reconnect };
      return { state: "available" };
    } catch {
      connected = false;
      return { state: "missing", detail: unsafe };
    }
  }

  async function connect(signal: AbortSignal, update: (result: AgentSetupResult) => void, activate: () => void) {
    return exclusive(async () => {
      check(current(), "closed", "The space changed.");
      const before = await store.inspect(slot);
      check(
        before.state !== "live" || (expired && sameObservation(before.observation, expired)),
        "conflict",
        "Already connected.",
      );
      check((await store.canSave(slot)).ok, "denied", "The credential store is unavailable on this computer.");
      signal.throwIfAborted();
      verifyLocation(true);
      await ensureAgentAdapter(agent, prefix, signal);
      signal.throwIfAborted();
      update({ phase: "signing-in" });
      await withProfile(agent, async (profile, file) => {
        await loginAgent(agent, prefix, profile, signal, (challenge) => update({ phase: "signing-in", challenge }));
        signal.throwIfAborted();
        update({ phase: "checking" });
        await openHost(profile);
        signal.throwIfAborted();
        check(current(), "closed", "The space changed.");
        assertAgentStorage(space, lock, protectedRoots());
        const result = await store.set(slot, before.observation, { endpoint, secrets: { login: readLogin(file) } });
        check(result.ok, "conflict", "The agent login could not be saved.");
        try {
          signal.throwIfAborted();
          check(current(), "closed", "The space changed.");
          activate();
          observed = result.observation;
        } catch (error) {
          await store.clear(slot, result.observation);
          throw error;
        }
      });
      expired = undefined;
      connected = true;
    });
  }

  async function disconnect() {
    await exclusive(async () => {
      check(current(), "closed", "The space changed.");
      check(observed && (await store.clear(slot, observed)).ok, "conflict", "The login changed. Check again.");
      connected = false;
      expired = undefined;
    });
  }

  const host: ClaudeCodeHost = {
    ...(agent === "claude" && { subscription: true }),
    available: (requested, sandbox) => connected && requested === root && sandbox.spaceId === space && current(),
    async run(requested, sandbox, input, signal) {
      return exclusive(async () => {
        check(host.available(requested, sandbox), "denied", reconnect);
        const selected = await store.select(slot, endpoint);
        if (!selected.ok || !selected.secrets.login) {
          expired = selected.ok ? selected.observation : selected.state.observation;
          connected = false;
          throw new WorkAreaError("denied", reconnect);
        }
        return await withProfile(agent, async (profile, file) => {
          signal.throwIfAborted();
          writeFileSync(file, selected.secrets.login, { flag: "wx", mode: 0o600 });
          let launcher: AcpHost;
          try {
            verifyLocation(false);
            check(!agentPrerequisite(agent, prefix), "denied", reconnect);
            launcher = await openHost(profile);
          } catch {
            expired = selected.observation;
            connected = false;
            throw new WorkAreaError("denied", reconnect);
          }
          check(current(), "closed", "The space changed.");
          try {
            return await launcher.run(root, sandbox, input, signal);
          } finally {
            // The CLI can renew on a failed or cancelled turn too. A
            // lost refresh must never invite a retry of a paid prompt.
            try {
              const login = readLogin(file);
              if (login !== selected.secrets.login) {
                assertAgentStorage(space, lock, protectedRoots());
                const saved = await store.set(slot, selected.observation, { endpoint, secrets: { login } });
                if (saved.ok) observed = saved.observation;
                else expired = selected.observation;
              }
            } catch {
              expired = selected.observation;
            }
            if (expired) connected = false;
          }
        });
      });
    },
  };
  return { host, status, connect, disconnect };
}
