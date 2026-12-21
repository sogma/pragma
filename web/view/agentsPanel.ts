import type { AgentSettings, AgentSetupResult, SetupAgent } from "../../src/protocol/agentSetup.ts";
import { ApiError, fetchAgentSettings, postAgentSetup } from "../core/apiClient.ts";
import { CHAT_AGENTS } from "../core/chatAgents.ts";
import { el, must } from "../lib/dom.ts";
import { markExternalLink, openExternalLink } from "../lib/externalLinks.ts";
import { createSettingsMessage } from "../lib/settingsMessage.ts";
import type { DialogService } from "../services/dialog.ts";
import type { SaveQueueState } from "../services/saveQueue.ts";

export interface AgentsPanelDeps {
  dialog(): DialogService;
  openModels(): void;
  flushPendingSave(): Promise<SaveQueueState | undefined>;
  refreshAgents(): void;
}

const agents = { claude: CHAT_AGENTS["claude-subscription"], codex: CHAT_AGENTS.codex };
const installGuides = {
  claude: "https://code.claude.com/docs/en/quickstart",
  codex: "https://developers.openai.com/codex/cli/",
};
const descriptions = {
  available: "Installed · Ready to connect",
  missing: "Install the command-line app and check again.",
  managed: "Managed at startup",
  busy: "Setup in progress",
  expired: "Review access to reconnect.",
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

// The challenge belongs to one dialog. Keep it out of URLs in the DOM,
// persistent settings and the status read by other windows.
async function connect(deps: AgentsPanelDeps, settings: AgentSettings, agent: SetupAgent, approval: string) {
  const { space, sandbox } = settings;
  const { executable } = settings.agents[agent];
  const { name, billing } = agents[agent];
  const provider = agent === "claude" ? "Anthropic" : "OpenAI";
  const body = el("div", "dialog-body");
  body.append(
    el(
      "p",
      "dialog-message",
      `Pragma will remember your approval to run ${name} on this computer and ask again if the program changes.${agent === "claude" ? " Connecting may download a helper from npm." : ""}`,
    ),
  );
  if (executable) {
    const details = el("dl", "dialog-details");
    details.append(el("dt", "", "Program"), el("dd", "", executable));
    body.append(details);
  }
  body.append(
    el(
      "div",
      "inline-warning",
      `${name} can run commands and read or change files outside this space. Only edits made through Pragma’s tools wait for review. Discard cannot undo direct changes.`,
    ),
    el(
      "p",
      "dialog-message",
      `You’ll use the same sign-in as the ${name} command-line app. Its settings can allow other network requests. Pragma doesn’t store your credentials. ${provider} may receive prompts and file contents. Usage can count against your ${billing} quota or cost extra. Pragma sets no spending cap.`,
    ),
  );
  const code = el("code", "agent-device-code");
  code.hidden = true;
  const actions = el("div", "dialog-actions");
  const cancel = button("Cancel", "btn btn-large");
  const proceed = button("Trust and connect", "btn btn-large primary dialog-primary danger");
  actions.append(cancel, proceed);
  if (!sandbox)
    body.append(
      el(
        "p",
        "dialog-message",
        "Connecting permanently enables the review sandbox for this space on this computer. Existing threads stay on disk and disappear from the thread list.",
      ),
    );
  body.append(actions);
  const handle = deps.dialog().open({
    title: `Trust ${name} in this space?`,
    content: body,
    className: "dialog-wide",
    initialFocus: cancel,
    closeOnBackdrop: false,
  });
  // Focusing Cancel can scroll past the program and warning on a short screen.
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
  const check = must<HTMLButtonElement>("#agents-refresh", root);
  const message = createSettingsMessage(must("#agents-status", root));
  must("#agents-models", root).addEventListener("click", deps.openModels);
  let current: AgentSettings | undefined;
  let pending = false;

  async function change(action: () => Promise<string | undefined>) {
    if (pending) return;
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
    const { state, detail, approval } = settings.agents[agent];
    const { name, billing } = agents[agent];
    const row = el("div", "settings-list-row");
    row.dataset.agent = agent;
    const lead = el("div", "providers-row-lead");
    const icon = el("span", "provider-mark");
    icon.dataset.vendor = agent === "claude" ? "anthropic" : "chatgpt";
    icon.setAttribute("aria-hidden", "true");
    const meta = el("div", "settings-list-row-meta");
    const status = detail ?? (state === "connected" ? `Connected · ${billing}` : descriptions[state]);
    const sub = el("div", "settings-row-sub", status);
    if (state === "missing" || (state === "expired" && !approval)) {
      const guide = markExternalLink(el("a", "", "Installation guide"));
      guide.href = installGuides[agent];
      guide.setAttribute("aria-label", `${name} installation guide`);
      sub.append(" ", guide);
    }
    meta.append(el("div", "settings-row-name", name), sub);
    lead.append(icon, meta);
    row.append(lead);
    const controls = el("div", "field-row-control");
    function add(label: string, run: () => Promise<string | undefined>) {
      const control = button(label);
      control.setAttribute("aria-label", `${label} ${name}`);
      control.addEventListener("click", () => {
        if (settings === current) void change(run);
      });
      controls.append(control);
    }
    if ((state === "available" || state === "expired") && approval) {
      add(state === "expired" ? "Reconnect" : "Connect", async () => {
        if (await connect(deps, settings, agent, approval))
          return `${name} connected. Choose it in a new Assistant thread.`;
      });
    }
    if (state === "connected" || state === "expired") add("Disconnect", () => disconnect(settings, agent));
    if (controls.childElementCount) row.append(controls);
    return row;
  }

  async function load() {
    if (pending) return;
    pending = true;
    check.disabled = true;
    message.clear();
    try {
      const settings = await fetchAgentSettings();
      current = settings;
      const focused = list.querySelector<HTMLElement>(":focus");
      const agent = focused?.closest<HTMLElement>("[data-agent]")?.dataset.agent;
      list.replaceChildren(row(settings, "claude"), row(settings, "codex"));
      if (agent) {
        const choices = Array.from(list.querySelectorAll<HTMLElement>(`[data-agent="${agent}"] [aria-label]`));
        (choices.find((item) => item.ariaLabel === focused?.ariaLabel) ?? choices[0])?.focus();
      }
    } catch (error) {
      current = undefined;
      list.replaceChildren();
      if (error instanceof ApiError && error.status === 404)
        message.show("Open Pragma on this computer to set up local agents.", "warning");
      else message.show("Couldn’t check the installed agents. Try again.");
    } finally {
      check.disabled = false;
      pending = false;
    }
  }

  check.addEventListener("click", () => void load());
  return load;
}
