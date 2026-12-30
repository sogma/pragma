import { randomUUID } from "node:crypto";
import { findSpaceId, loadGlobalConfig } from "../config/loadConfig.ts";
import { type AgentSetupResult, type AgentStatus, SETUP_AGENTS, type SetupAgent } from "../protocol/agentSetup.ts";
import type { AgentSetupFactory } from "../server/routes/agents.ts";
import type { AcpHost, ClaudeCodeHost } from "../server/routes/shared.ts";
import { rootIdentity } from "../server/workArea/sandboxBackend.ts";
import { AgentTurnBusyError, enableAgentSandbox, usesAgentSandbox } from "../server/workArea/sandboxStore.ts";
import { WorkAreaError } from "../server/workArea/spaceFS.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { managedAgent } from "./managedAgent.ts";

interface Attempt {
  id: string;
  agent: SetupAgent;
  stop: AbortController;
  result: AgentSetupResult;
  finished: Promise<void>;
}

function active(attempt: Attempt) {
  return attempt.result.phase !== "failed" && attempt.result.phase !== "done";
}

function connectionFailure({ agent, stop, result }: Attempt, firstUse: boolean, error: unknown) {
  if (stop.signal.aborted) return "Connection cancelled.";
  if (error instanceof WorkAreaError) {
    if (firstUse && error.code === "denied")
      return "Couldn’t verify the shared provider. Reconnect it in Settings → AI Models.";
    if (error.code === "conflict") return "The agent or space changed. Check again before connecting.";
  }
  if (error instanceof AgentTurnBusyError) return "This agent is busy in another window.";
  if (result.phase === "installing")
    return "Could not prepare the agent. Check the installation and connection, then try again.";
  if (agent === "antigravity")
    return "Couldn’t connect to Antigravity. Update the CLI and sign in with Google on this computer.";
  if (result.phase === "checking")
    return "Couldn’t verify your subscription. Check the account in the native app and try again.";
  return "Sign-in failed or expired. Check the agent and try again.";
}

export function localAgents(flags?: { claudeCode?: ClaudeCodeHost; codex?: AcpHost }): AgentSetupFactory {
  return (root, changed) => {
    const space = findSpaceId(loadGlobalConfig(), root);
    if (!space) return;
    const fixed = !!(flags?.claudeCode || flags?.codex);
    let sandbox = fixed || usesAgentSandbox(space);
    let original: string;
    try {
      original = rootIdentity(root);
    } catch (error) {
      if (sandbox) throw error;
      return;
    }
    let closed = false;
    const lifetime = new AbortController();
    const current = () => !closed && findSpaceId(loadGlobalConfig(), root) === space && rootIdentity(root) === original;
    const agents = {
      claude: managedAgent("claude", root, space, current, lifetime.signal),
      codex: managedAgent("codex", root, space, current, lifetime.signal),
      antigravity: managedAgent("antigravity", root, space, current, lifetime.signal),
    };
    let attempt: Attempt | undefined;

    function status(name: SetupAgent): AgentStatus {
      if (fixed) {
        const host = name === "claude" ? flags?.claudeCode : name === "codex" && flags?.codex;
        return {
          state: "managed",
          ...(host && { connection: name === "claude" && !flags?.claudeCode?.subscription ? "api" : "subscription" }),
          detail: "This session uses command-line settings. Open Pragma without agent flags to manage sign-in.",
        };
      }
      if (attempt && active(attempt) && attempt.agent === name) return { state: "busy" };
      return agents[name].status();
    }

    if (sandbox && !fixed) for (const agent of SETUP_AGENTS) status(agent);

    const activate = () => {
      if (sandbox) return;
      enableAgentSandbox(space);
      sandbox = true;
      changed();
    };

    async function connect(job: Attempt, approval: string, firstUse = false) {
      const { agent, stop } = job;
      try {
        await agents[agent].connect(
          approval,
          stop.signal,
          (result) => {
            if (!stop.signal.aborted) job.result = result;
          },
          activate,
          firstUse,
        );
        job.result = { phase: "done" };
      } catch (error) {
        job.result = { phase: "failed", message: connectionFailure(job, firstUse, error) };
      }
    }

    return {
      hosts: () => ({
        editorSandbox: sandbox,
        claudeCode: fixed ? flags?.claudeCode : agents.claude.host,
        codex: fixed ? flags?.codex : agents.codex.host,
        ...(!fixed && {
          antigravity: agents.antigravity.host,
          configuredModels: (agent) => agents[agent === "claude-subscription" ? "claude" : agent].configuredModels(),
        }),
      }),
      async settings() {
        check(current(), "conflict", "The space changed. Reopen Settings.");
        if (!sandbox && usesAgentSandbox(space)) {
          sandbox = true;
          changed();
        }
        return {
          space,
          sandbox,
          agents: { claude: status("claude"), codex: status("codex"), antigravity: status("antigravity") },
        };
      },
      async run(action, signal) {
        check(!fixed && action.space === space && current(), "conflict", "Reopen Settings in the current space.");
        if ("id" in action) {
          const job = attempt;
          check(job && job.id === action.id, "conflict", "Sign-in ended. Check again.");
          if (action.action === "cancel" && active(job)) {
            job.stop.abort();
            await job.finished;
          }
          return job.result;
        }
        const { agent } = action;
        check(!attempt || !active(attempt), "busy", "Finish the other sign-in first.");
        if (action.action === "discover-models" || action.action === "select-models") {
          try {
            const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
            const modelList = await agents[agent].models(
              active,
              action.action === "select-models" ? action : undefined,
            );
            return { phase: "done", modelList };
          } catch (error) {
            const message =
              error instanceof AgentTurnBusyError
                ? error.message
                : error instanceof WorkAreaError && (error.code === "denied" || error.code === "invalid")
                  ? error.message
                  : "Couldn’t update the model list. Check the connection and try again.";
            return { phase: "failed", message };
          }
        }
        if (action.action === "disconnect" || action.action === "sign-out" || action.action === "remove") {
          const signOut = action.action === "sign-out";
          try {
            if (signOut) {
              const active = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
              await agents[agent].remove(action.provider, active);
            } else if (action.action === "remove") await agents[agent].remove(action.provider);
            else await agents[agent].disconnect();
            return { phase: "done" };
          } catch {
            if (signOut)
              return { phase: "failed", message: "Couldn’t confirm sign-out. Check Antigravity and try again." };
            if (action.action === "remove")
              return { phase: "failed", message: "Couldn’t remove this provider. Check AI Models and try again." };
            return { phase: "failed", message: "Couldn’t disconnect. Finish any active turn and try again." };
          }
        }
        const job: Attempt = {
          agent,
          id: randomUUID(),
          stop: new AbortController(),
          result: { phase: "installing" },
          finished: Promise.resolve(),
        };
        attempt = job;
        job.finished = connect(job, action.approval, action.firstUse);
        return { ...job.result, id: job.id };
      },
      close() {
        closed = true;
        lifetime.abort();
        attempt?.stop.abort();
      },
    };
  };
}
