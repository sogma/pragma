import type { AgentSettings, AgentSetupResult, AgentStatus, SetupAgent } from "../../src/protocol/agentSetup.ts";
import { ApiError, fetchAgentSettings, postAgentSetup } from "../core/apiClient.ts";
import { CHAT_AGENTS } from "../core/chatAgents.ts";
import { buildOpenRow, el, must, replaceRows } from "../lib/dom.ts";
import { markExternalLink, openExternalLink } from "../lib/externalLinks.ts";
import { providerLead } from "../lib/providerLabel.ts";
import { createSettingsMessage } from "../lib/settingsMessage.ts";
import type { DialogService } from "../services/dialog.ts";
import type { SaveQueueState } from "../services/saveQueue.ts";

export interface AgentsPanelDeps {
  openSettingsSubpage: (id: string) => void;
  dialog(): DialogService;
  flushPendingSave(): Promise<SaveQueueState | undefined>;
  refreshAgents(): void;
}

const agents = { claude: CHAT_AGENTS["claude-subscription"], codex: CHAT_AGENTS.codex };
const installGuides = {
  claude: "https://code.claude.com/docs/en/quickstart",
  codex: "https://developers.openai.com/codex/cli/",
};

function button(label: string, style = "btn") {
  const button = el("button", style, label);
  button.type = "button";
  return button;
}

function checkResult(result: AgentSetupResult) {
  if (result.phase === "failed") throw new Error(result.message || "Setup failed. Try again.");
}

function setupMessage(result: AgentSetupResult, agent: SetupAgent) {
  if (result.phase === "installing") return `Preparing ${agents[agent].name}…`;
  if (result.phase !== "signing-in") return "Checking your account…";
  if (result.challenge?.code) return "Enter this code on the sign-in page. Keep it private.";
  return agent === "claude" ? "Finish signing in with Claude Code in your browser." : "Preparing sign-in…";
}

function technicalDetails(agent: SetupAgent, { executable, state }: AgentStatus) {
  const details = el("details", "agent-technical-details");
  const facts = el("dl", "dialog-details");
  const add = (term: string, value: string) => facts.append(el("dt", "", term), el("dd", "", value));
  add("Protocol", "Agent Client Protocol (ACP)");
  if (executable) add("Program", executable);
  if (state !== "managed") {
    add(
      "Approval",
      "Pragma remembers your choice for this space on this computer and asks again if the program or its launch settings change.",
    );
    add("Sign-in", "The command-line app manages your sign-in. Pragma doesn’t store your credentials.");
    if (agent === "claude") add("Setup", "Connecting may download the Claude Agent SDK from npm.");
  }
  add("Network", "The app may make other network requests based on its settings.");
  details.append(el("summary", "", "Technical details"), facts);
  return details;
}

function computerAccess(name: string) {
  return `${name} can run commands on your computer and read or change files outside this space.`;
}

function usageNotice(agent: SetupAgent) {
  const provider = agent === "claude" ? "Anthropic" : "OpenAI";
  return `${provider} may receive prompts and file contents. Usage may cost extra, with no spending cap in Pragma.`;
}

function billingFor(agent: SetupAgent, { state, connection }: AgentStatus) {
  if (state === "managed" && !connection) return;
  return connection === "api" ? CHAT_AGENTS["claude-code"].billing : agents[agent].billing;
}

// The challenge belongs to one dialog. Keep it out of URLs in the DOM,
// persistent settings and the status read by other windows.
async function connect(deps: AgentsPanelDeps, settings: AgentSettings, agent: SetupAgent, approval: string) {
  const { space, sandbox } = settings;
  const { name, billing } = agents[agent];
  const body = el("div", "dialog-body");
  body.append(
    el("div", "inline-warning", `${computerAccess(name)} Only edits made through Pragma’s tools wait for review.`),
    el("p", "dialog-message", `You’ll use your ${billing}. ${usageNotice(agent)}`),
  );
  if (!sandbox)
    body.append(
      el(
        "p",
        "dialog-message",
        "Connecting permanently enables the review sandbox for this space. Existing threads stay on disk but leave the thread list.",
      ),
    );
  const code = el("code", "agent-device-code");
  code.hidden = true;
  const actions = el("div", "dialog-actions");
  const cancel = button("Cancel", "btn btn-large");
  const proceed = button("Trust and connect", "btn btn-large primary dialog-primary danger");
  actions.append(cancel, proceed);
  body.append(technicalDetails(agent, settings.agents[agent]), actions);
  const handle = deps.dialog().open({
    title: `Connect ${name}?`,
    content: body,
    className: "dialog-wide",
    initialFocus: cancel,
    closeOnBackdrop: false,
  });
  // Focusing Cancel can scroll past the warning on a short screen.
  body.scrollTop = 0;
  cancel.addEventListener("click", handle.close);
  const status = el("p", "dialog-message");
  status.setAttribute("role", "status");
  let id: string | undefined;
  let challenge: string | undefined;
  let timer: number | undefined;
  let closed = false;
  let done = false;
  let error: unknown;
  let missed = 0;

  async function update() {
    try {
      if (!id && (await deps.flushPendingSave()))
        throw new Error("Resolve unsaved changes before connecting an agent.");
      if (closed) return;
      const result = id
        ? await postAgentSetup({ action: "poll", space, id }).catch((error) => {
            if (error instanceof ApiError && error.status < 500) throw error;
            if (++missed > 2) throw new Error("Couldn’t check the sign-in. Try again.");
          })
        : await postAgentSetup({ action: "connect", space, agent, approval });
      if (!result) {
        if (!closed) timer = window.setTimeout(() => void update(), 1200);
        return;
      }
      missed = 0;
      // If Cancel beat the first response, there was no ID to cancel
      // until this point. A poll already has one and needs no second cancel.
      if (closed) {
        if (!id && result.id) await postAgentSetup({ action: "cancel", space, id: result.id });
        return;
      }
      checkResult(result);
      if (result.phase === "done") {
        done = true;
        handle.close();
        return;
      }
      id ??= result.id;
      if (!id) throw new Error("Couldn’t follow this sign-in. Try again.");
      const signingIn = result.phase === "signing-in";
      const prompt = signingIn ? result.challenge : undefined;
      challenge = prompt?.url;
      if (challenge) {
        if (!URL.canParse(challenge)) throw new Error("Unexpected sign-in page.");
        const url = new URL(challenge);
        const allowed = agent === "claude" ? ["https://claude.com", "https://claude.ai"] : ["https://auth.openai.com"];
        if (url.protocol !== "https:" || !allowed.includes(url.origin) || url.username || url.password)
          throw new Error("Unexpected sign-in page.");
      }
      const text = setupMessage(result, agent);
      if (status.textContent !== text) status.textContent = text;
      if (code.textContent !== (prompt?.code ?? "")) code.textContent = prompt?.code ?? "";
      code.hidden = !prompt?.code;
      proceed.hidden = !challenge;
      timer = window.setTimeout(() => void update(), 1200);
    } catch (cause) {
      error = cause;
      handle.close();
    }
  }
  proceed.addEventListener("click", () => {
    if (challenge) return openExternalLink(challenge);
    if (proceed.hidden) return;
    proceed.hidden = true;
    proceed.classList.remove("danger");
    proceed.textContent = "Open sign-in page";
    body.replaceChildren(status, code, actions);
    status.textContent = "Preparing setup…";
    cancel.focus();
    void update();
  });
  await handle.closed;
  closed = true;
  window.clearTimeout(timer);
  challenge = undefined;
  code.textContent = "";
  if (!done && id) await postAgentSetup({ action: "cancel", space, id }).catch(() => {});
  if (error) throw error;
  return done;
}

export function wireAgentsPanel(root: HTMLElement, deps: AgentsPanelDeps): () => Promise<void> {
  const list = must<HTMLElement>("#agents-list", root);
  const listStatus = must<HTMLElement>("#agents-list-status", root);
  const listMessage = createSettingsMessage(listStatus);
  const page = must<HTMLElement>('[data-settings-subpage="agent"]', root);
  const title = must<HTMLElement>("#agent-title", page);
  const installation = must<HTMLElement>("#agent-installation", page);
  const account = must<HTMLElement>("#agent-account", page);
  const usage = must<HTMLElement>("#agent-usage", page);
  const permissions = must<HTMLElement>("#agent-permissions", page);
  const details = must<HTMLElement>("#agent-details", page);
  const start = must<HTMLButtonElement>("#agents-connect", page);
  const revoke = must<HTMLButtonElement>("#agents-disconnect", page);
  const check = must<HTMLButtonElement>("#agents-refresh", page);
  const message = createSettingsMessage(must("#agents-status", page));
  const retry = button("Try again");
  const checkLabel = check.textContent;
  let current: AgentSettings | undefined;
  let selected: SetupAgent | undefined;
  let pending = false;

  async function change(action: () => Promise<string | undefined>) {
    if (pending) return;
    const agent = selected;
    pending = true;
    message.clear();
    let notice: string | undefined;
    let error: unknown;
    try {
      notice = await action();
    } catch (cause) {
      error = cause;
    } finally {
      pending = false;
    }
    deps.refreshAgents();
    await load();
    if (selected !== agent || !current) return;
    if (error) message.show(error instanceof Error ? error.message : "Couldn’t update agent settings.");
    else if (notice) message.show(notice, "success");
  }

  async function disconnect(settings: AgentSettings, agent: SetupAgent) {
    const { name } = agents[agent];
    const ok = await deps.dialog().confirm({
      title: `Disconnect ${name}?`,
      message: `Revoke Pragma’s permission to run ${name} in this space. Your personal sign-in stays in place and you can still review pending edits.`,
      confirmLabel: "Disconnect",
      danger: true,
    });
    if (!ok) return;
    checkResult(await postAgentSetup({ action: "disconnect", space: settings.space, agent }));
    return `${name} disconnected.`;
  }

  function row(settings: AgentSettings, agent: SetupAgent) {
    const { state, approval } = settings.agents[agent];
    const { name, vendor } = agents[agent];
    const billing = billingFor(agent, settings.agents[agent]);
    const status = {
      available: "Installed",
      connected: "Connected in this space",
      missing: "Not installed",
      managed: "Managed at startup",
      busy: "Setup in progress",
      expired: approval ? "Reconnect required" : "Installation required",
    }[state];
    const text = billing && ["managed", "connected", "available"].includes(state) ? `${status} · ${billing}` : status;
    const lead = providerLead(name, vendor, "acp", el("span", "providers-row-sub", text));
    const entry = buildOpenRow(`agent/${agent}`, [lead], () => {
      if (settings !== current) return;
      selected = agent;
      message.clear();
      show(settings, agent);
      deps.openSettingsSubpage("agent");
    });
    entry.dataset.agent = agent;
    return entry;
  }

  function show(settings: AgentSettings, agent: SetupAgent) {
    const status = settings.agents[agent];
    const { state, detail, approval } = status;
    const { name } = agents[agent];
    const billing = billingFor(agent, status);
    title.textContent = name;
    const missing = state === "missing" || (state === "expired" && !approval);
    const managed = state === "managed";
    installation.textContent = detail ?? (missing ? "App not found." : managed ? "Managed at startup" : "Installed");
    if (missing) {
      const guide = markExternalLink(el("a", "", "Installation guide"));
      guide.href = installGuides[agent];
      guide.setAttribute("aria-label", `${name} installation guide`);
      installation.append(" ", guide);
    }
    const access = {
      available: "Not connected",
      connected: "Connected in this space",
      missing: "Not connected",
      managed: "Managed at startup",
      busy: "Setup in progress",
      expired: "Reconnect to renew access",
    }[state];
    account.hidden = usage.hidden = !billing;
    must("#agent-billing", page).textContent = billing ? `${billing} · ${access}` : "";
    usage.textContent = usageNotice(agent);
    start.hidden = !approval || (state !== "available" && state !== "expired");
    start.textContent = state === "expired" ? "Reconnect" : "Connect";
    start.setAttribute("aria-label", `${start.textContent} ${name}`);
    revoke.hidden = state !== "connected" && state !== "expired";
    revoke.setAttribute("aria-label", `Disconnect ${name}`);
    permissions.hidden = false;
    must("#agent-access", page).textContent = computerAccess(name);
    must("#agents-sandbox", page).textContent = `Review sandbox is ${settings.sandbox ? "on" : "off"}`;
    must("#agent-review", page).textContent = settings.sandbox
      ? "You can keep or discard edits made through Pragma’s tools. Direct file changes bypass review."
      : "Connecting enables review for this space. Only edits made through Pragma’s tools wait for review.";
    details.replaceChildren(technicalDetails(agent, status));
  }

  start.addEventListener("click", () => {
    const settings = current;
    const agent = selected;
    if (!settings || !agent || start.hidden) return;
    const { approval } = settings.agents[agent];
    if (!approval) return;
    void change(async () => {
      if (await connect(deps, settings, agent, approval))
        return `${agents[agent].name} connected. Choose it from the model menu in a new thread.`;
    });
  });
  revoke.addEventListener("click", () => {
    const settings = current;
    const agent = selected;
    if (settings && agent && !revoke.hidden) void change(() => disconnect(settings, agent));
  });

  async function load() {
    if (pending) return;
    pending = true;
    // Disabling the focused button drops keyboard focus outside Settings.
    check.setAttribute("aria-disabled", "true");
    check.textContent = "Checking…";
    message.clear();
    try {
      const settings = await fetchAgentSettings();
      current = settings;
      replaceRows(list, [row(settings, "claude"), row(settings, "codex")]);
      if (document.activeElement === retry) list.querySelector("button")?.focus();
      listMessage.clear();
      if (selected) {
        const focused = document.activeElement;
        show(settings, selected);
        if ((focused === start && start.hidden) || (focused === revoke && revoke.hidden))
          check.focus({ preventScroll: true });
      }
    } catch (error) {
      current = undefined;
      list.replaceChildren();
      const unavailable = error instanceof ApiError && error.status === 404;
      const reason = unavailable
        ? "Open Pragma on this computer to set up local agents."
        : "Couldn’t check the installed apps.";
      if (selected) {
        installation.textContent = "Status unavailable";
        if (document.activeElement === start || document.activeElement === revoke) check.focus();
        account.hidden = usage.hidden = permissions.hidden = start.hidden = revoke.hidden = true;
        message.show(reason, unavailable ? "warning" : "error");
      }
      const focused = document.activeElement === retry;
      listMessage.show(reason, unavailable ? "warning" : "error");
      if (!unavailable) {
        listStatus.append(" ", retry);
        if (focused) retry.focus();
      }
    } finally {
      check.removeAttribute("aria-disabled");
      check.textContent = checkLabel;
      pending = false;
    }
  }

  check.addEventListener("click", () => void load());
  retry.addEventListener("click", () => void load());
  return () => {
    selected = undefined;
    return load();
  };
}
