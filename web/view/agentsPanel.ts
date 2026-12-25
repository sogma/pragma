import {
  type AgentModelList,
  type AgentSettings,
  type AgentSetupResult,
  type AgentStatus,
  SETUP_AGENTS,
  type SetupAgent,
} from "../../src/protocol/agentSetup.ts";
import { ApiError, fetchAgentSettings, postAgentSetup } from "../core/apiClient.ts";
import { CHAT_AGENTS } from "../core/chatAgents.ts";
import { buildOpenRow, el, must, replaceRows } from "../lib/dom.ts";
import { markExternalLink, openExternalLink } from "../lib/externalLinks.ts";
import { providerLabel, providerLead } from "../lib/providerLabel.ts";
import { wireProviderModelList } from "../lib/providerModelList.ts";
import { createSettingsMessage } from "../lib/settingsMessage.ts";
import { createSwitch } from "../lib/toggleRow.ts";
import type { DialogService } from "../services/dialog.ts";
import type { MenuItem } from "../services/menus.ts";
import type { SaveQueueState } from "../services/saveQueue.ts";

export interface AgentsPanelDeps {
  openSettingsSubpage: (id: string) => void;
  dialog(): DialogService;
  flushPendingSave(): Promise<SaveQueueState | undefined>;
  refreshAgents(): void;
}

const agents = {
  claude: {
    ...CHAT_AGENTS["claude-subscription"],
    provider: "Anthropic",
    install: "https://code.claude.com/docs/en/quickstart",
    origins: ["https://claude.com", "https://claude.ai"],
  },
  codex: {
    ...CHAT_AGENTS.codex,
    provider: "OpenAI",
    install: "https://developers.openai.com/codex/cli/",
    origins: ["https://auth.openai.com"],
  },
  antigravity: {
    ...CHAT_AGENTS.antigravity,
    provider: "Google",
    install: "https://antigravity.google/docs/getting-started/?tab=cli",
    origins: ["https://accounts.google.com"],
  },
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
  return agent === "codex" ? "Preparing sign-in…" : `Finish signing in with ${agents[agent].name} in your browser.`;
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
      "Pragma remembers your choice for this space on this computer and asks again if the program moves, or its settings folder or your account changes.",
    );
    add(
      "Sign-in",
      agent === "antigravity"
        ? "Antigravity CLI keeps a separate Google sign-in for this space, independent of the account in your terminal."
        : "The command-line app manages your sign-in. Pragma doesn’t store your credentials.",
    );
    if (agent === "claude")
      add(
        "Setup",
        "Connecting may download the Claude Agent SDK from npm. So may the first use after a Pragma update.",
      );
  }
  add("Network", "The app may make other network requests based on its settings.");
  details.append(el("summary", "", "Technical details"), facts);
  return details;
}

function computerAccess(name: string) {
  return `${name} can run commands on your computer and read or change files outside this space.`;
}

function usageNotice(agent: SetupAgent) {
  const { provider } = agents[agent];
  return `${provider} may receive prompts and file contents. Usage may cost extra, with no spending cap in Pragma.`;
}

function billingFor(agent: SetupAgent, { state, connection }: AgentStatus) {
  if (state === "managed" && !connection) return;
  return connection === "api" ? CHAT_AGENTS["claude-code"].billing : agents[agent].billing;
}

function placement({ state, connection }: AgentStatus) {
  // Startup flags manage all apps, including those they leave disabled.
  if (state === "managed") return connection ? "listed" : undefined;
  return state === "connected" || state === "expired" ? "listed" : "add";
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
  if (agent === "antigravity")
    body.append(
      el(
        "p",
        "dialog-message",
        "Antigravity CLI saves your sign-in credentials in a local file for this space. You can sign out when you disconnect.",
      ),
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
        if (url.protocol !== "https:" || !agents[agent].origins.includes(url.origin) || url.username || url.password)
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

export function wireAgentsPanel(root: HTMLElement, deps: AgentsPanelDeps) {
  const list = must<HTMLElement>("#agents-list", root);
  const add = must<HTMLButtonElement>("#providers-add", root);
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
  const models = must<HTMLElement>("#agent-models", page);
  const refreshModels = must<HTMLButtonElement>("#agent-models-refresh", models);
  const search = must<HTMLInputElement>("#agent-model-search", models);
  const pills = must<HTMLElement>("#agent-models-list", models);
  const message = createSettingsMessage(must("#agents-status", page));
  const retry = button("Try again");
  const checkLabel = check.textContent;
  let current: AgentSettings | undefined;
  let selected: SetupAgent | undefined;
  let checking: Promise<void> | undefined;
  let changing = false;
  let modelRequest: Promise<AgentSetupResult> | undefined;
  let catalog: AgentModelList | undefined;
  const choices = wireProviderModelList(pills, search, {
    select: (enabled) => void updateModels(enabled),
    loading: () => !!modelRequest,
  });

  function renderModels(list?: AgentModelList) {
    catalog = list;
    modelRequest = undefined;
    pills.removeAttribute("aria-busy");
    pills.removeAttribute("aria-disabled");
    refreshModels.removeAttribute("aria-disabled");
    refreshModels.textContent = "Refresh";
    choices.render(list?.models ?? [], list?.enabled);
  }

  async function updateModels(enabled?: string[]) {
    const agent = selected;
    if (!current || !agent || models.hidden || modelRequest) return;
    message.clear();
    const { space } = current;
    const request = postAgentSetup(
      enabled ? { action: "select-models", agent, space, enabled } : { action: "discover-models", agent, space },
    );
    modelRequest = request;
    pills.setAttribute("aria-busy", "true");
    pills.setAttribute("aria-disabled", "true");
    refreshModels.setAttribute("aria-disabled", "true");
    refreshModels.textContent = enabled ? "Saving…" : "Refreshing…";
    choices.filter();
    try {
      const result = await request;
      checkResult(result);
      if (!result.modelList) throw new Error("Couldn’t load models. Try refreshing.");
      deps.refreshAgents();
      if (modelRequest !== request) return;
      renderModels(result.modelList);
    } catch (error) {
      if (modelRequest !== request) return;
      renderModels(catalog);
      message.show(error instanceof Error ? error.message : "Couldn’t update models.");
    }
  }

  refreshModels.addEventListener("click", () => void updateModels());

  async function change(action: () => Promise<string | undefined>) {
    if (checking || changing) return;
    const agent = selected;
    changing = true;
    message.clear();
    let notice: string | undefined;
    let error: unknown;
    try {
      notice = await action();
    } catch (cause) {
      error = cause;
    } finally {
      changing = false;
    }
    deps.refreshAgents();
    await load();
    if (selected !== agent || !current) return;
    if (error) message.show(error instanceof Error ? error.message : "Couldn’t update agent settings.");
    else if (notice) {
      if (!models.hidden && !catalog) void updateModels();
      message.show(notice, "success");
    }
  }

  async function disconnect(settings: AgentSettings, agent: SetupAgent) {
    const { name } = agents[agent];
    const permission = `Revoke Pragma’s permission to run ${name} in this space.`;
    const message: (string | Node)[] = [];
    let signOut = false;
    if (agent === "antigravity" && settings.agents.antigravity.state === "connected") {
      const label = "Also sign out of Antigravity in this space";
      const row = el("label", "dialog-field dialog-field-toggle");
      row.append(
        el("span", "dialog-field-label", label),
        createSwitch(label, false, (on) => {
          signOut = on;
        }),
      );
      message.push(
        `${permission} You can still review pending edits. Sign out to choose a different Google account next time.`,
        row,
      );
    } else message.push(`${permission} Your personal sign-in stays in place and you can still review pending edits.`);
    const ok = await deps.dialog().confirm({
      title: `Disconnect ${name}?`,
      message,
      confirmLabel: "Disconnect",
      danger: true,
    });
    if (!ok) return;
    if (agent === "antigravity" && signOut) {
      checkResult(await postAgentSetup({ action: "sign-out", space: settings.space, agent }));
      return "Antigravity disconnected and signed out in this space.";
    }
    checkResult(await postAgentSetup({ action: "disconnect", space: settings.space, agent }));
    return `${name} disconnected.`;
  }

  function open(agent: SetupAgent) {
    if (!current) return;
    selected = agent;
    search.value = "";
    message.clear();
    show(current, agent);
    deps.openSettingsSubpage("agent");
    if (!models.hidden && !catalog) void updateModels();
  }

  function addChoices(): MenuItem[] {
    const settings = current;
    if (!settings) return [];
    return SETUP_AGENTS.filter((agent) => placement(settings.agents[agent]) === "add").map((agent) => ({
      ...providerLabel(agents[agent].name, "acp"),
      group: "acp",
      run: () => open(agent),
    }));
  }

  function row(settings: AgentSettings, agent: SetupAgent) {
    const { state, approval } = settings.agents[agent];
    const { name, vendor } = agents[agent];
    const billing = billingFor(agent, settings.agents[agent]);
    const status = state === "managed" ? "Managed at startup" : "Connected in this space";
    const sub = el("span", "providers-row-sub");
    if (state === "expired")
      sub.append(el("span", "provider-attention", approval ? "Reconnect required" : "Installation required"));
    else sub.textContent = `${status} · ${billing}`;
    const lead = providerLead(name, vendor, "acp", sub);
    const entry = buildOpenRow(`agent/${agent}`, [lead], () => open(agent));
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
      guide.href = agents[agent].install;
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
    must("#agent-billing", page).replaceChildren(
      ...(billing ? [`${billing} · `, state === "expired" ? el("span", "provider-attention", access) : access] : []),
    );
    usage.textContent = usageNotice(agent);
    models.hidden = state !== "connected";
    renderModels(status.modelList);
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

  function load() {
    if (changing) return Promise.resolve();
    checking ??= refresh();
    return checking;
  }

  async function refresh() {
    // Disabling the focused button drops keyboard focus outside Settings.
    check.setAttribute("aria-disabled", "true");
    check.textContent = "Checking…";
    message.clear();
    try {
      const settings = await fetchAgentSettings();
      current = settings;
      const listed = SETUP_AGENTS.filter((agent) => placement(settings.agents[agent]) === "listed");
      if (!listed.length && list.contains(document.activeElement)) add.focus();
      replaceRows(
        list,
        listed.map((agent) => row(settings, agent)),
      );
      if (document.activeElement === retry) (list.querySelector("button") ?? add).focus();
      listMessage.clear();
      if (selected) {
        const focused = document.activeElement;
        show(settings, selected);
        if ((focused === start && start.hidden) || (focused === revoke && revoke.hidden))
          check.focus({ preventScroll: true });
      }
    } catch (error) {
      current = undefined;
      const focused = document.activeElement === retry || list.contains(document.activeElement);
      list.replaceChildren();
      const unavailable = error instanceof ApiError && error.status === 404;
      const reason = unavailable
        ? "Open Pragma on this computer to set up local agents."
        : "Couldn’t check the installed apps.";
      if (selected) {
        installation.textContent = "Status unavailable";
        if (document.activeElement === start || document.activeElement === revoke) check.focus();
        models.hidden = account.hidden = usage.hidden = permissions.hidden = start.hidden = revoke.hidden = true;
        modelRequest = undefined;
        message.show(reason, unavailable ? "warning" : "error");
      }
      listMessage.show(reason, unavailable ? "warning" : "error");
      if (!unavailable) listStatus.append(" ", retry);
      if (focused) (unavailable ? add : retry).focus();
    } finally {
      check.removeAttribute("aria-disabled");
      check.textContent = checkLabel;
      checking = undefined;
    }
  }

  check.addEventListener("click", () => void load());
  retry.addEventListener("click", () => void load());
  return {
    addChoices: () => (checking ? checking.then(addChoices) : addChoices()),
    load() {
      selected = undefined;
      modelRequest = undefined;
      return load();
    },
  };
}
