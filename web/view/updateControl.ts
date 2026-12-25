import type { AppletInfoResponse, UpdateStatus } from "../../src/protocol/api.ts";
import { fetchAppletInfo, fetchUpdateCheck } from "../core/apiClient.ts";
import { must } from "../lib/dom.ts";
import { Emitter } from "../lib/emitter.ts";
import { openExternalLink } from "../lib/externalLinks.ts";
import type { bindToggle } from "../lib/toggleRow.ts";
import type { CommandRegistry } from "../services/commands.ts";
import type { ModelConsole } from "../services/modelConsole.ts";
import { createServerSetting } from "../services/serverSetting.ts";

export interface UpdateControlDeps {
  alert(message: string): void;
  bindToggle: typeof bindToggle;
  commands: CommandRegistry;
  /** Takes a failed check's reason, which the status line leaves out, and
   * the welcome banner naming the version. */
  modelConsole: Pick<ModelConsole, "logEntry" | "welcome">;
}

function statusText(status: UpdateStatus, autoDownloads: boolean): string {
  switch (status.phase) {
    case "checking":
      return "Checking for updates…";
    case "available":
      if (status.downloadUrl) return `Update ${status.version} available.`;
      return autoDownloads
        ? `Update ${status.version} available, downloading…`
        : `Update ${status.version} available. See the release notes.`;
    case "not-available":
      return "Pragma is up to date.";
    case "downloading":
      return `Downloading update… ${status.percent}%`;
    case "downloaded":
      return `Update ${status.version} downloaded. Restart to install.`;
    case "error":
      // The reason goes to the Console instead: technical wording such as
      // "404 Not Found" or "net::ERR_INTERNET_DISCONNECTED".
      return "Update check failed.";
    case "unsupported":
      return "Automatic updates aren't available in this build.";
  }
}

// In the words of the offer the launch check makes on macOS.
export const INSTALL_STEPS =
  "When it has downloaded, quit Pragma, open the disk image, and drag Pragma to Applications, choosing Replace.";

export interface UpdateControl {
  /** Await the welcome banner before restored tabs report problems to the Console. */
  load(appName: string): Promise<void>;
  /** Called once when Settings → General first opens. */
  bind(page: HTMLElement): void;
}

function busy(status: UpdateStatus | undefined): boolean {
  return (
    status?.phase === "checking" ||
    status?.phase === "downloading" ||
    (status?.phase === "available" && !status.downloadUrl)
  );
}

export function createUpdateControl({ alert, bindToggle, commands, modelConsole }: UpdateControlDeps): UpdateControl {
  const bridge = window.pragmaElectron;
  const autoDownloads = bridge !== undefined && bridge.platform !== "darwin";
  const version = new Emitter<AppletInfoResponse | undefined>(undefined);
  const progress = new Emitter<UpdateStatus | undefined>(undefined);

  // Electron can report a failed check through both an event and the check's
  // answer. Log once, even if Settings never opens.
  function report(next: UpdateStatus): void {
    if (next.phase === "error" && progress.get()?.phase !== "error") {
      modelConsole.logEntry("error", "Updates", "Update check failed", next.message);
    }
    progress.set(next);
  }
  bridge?.onUpdateStatus(report);

  async function check(): Promise<void> {
    if (busy(progress.get())) return;
    report({ phase: "checking" });
    try {
      report(await (bridge ? bridge.checkForUpdates() : fetchUpdateCheck()));
    } catch (error) {
      report({ phase: "error", message: error instanceof Error ? error.message : "Network error" });
    }
  }

  // The menu checks again even when the button offers a manual download.
  commands.register({
    id: "settings.checkForUpdates",
    label: "Check for Updates",
    async run(context) {
      await commands.run("settings.open", context, "general");
      await check();
    },
  });

  async function load(appName: string): Promise<void> {
    const info = await fetchAppletInfo().catch(() => undefined);
    if (info) version.set(info);
    modelConsole.welcome(info?.version ? `Welcome to ${appName} v${info.version}` : `Welcome to ${appName}`);
  }

  function bind(page: HTMLElement): void {
    const versionValue = must<HTMLElement>("#setting-version-value", page);
    const releaseNotesLine = must<HTMLElement>("#setting-release-notes-line", page);
    const releaseNotes = must<HTMLButtonElement>("#setting-release-notes", page);
    version.subscribe((info) => {
      if (!info) return;
      versionValue.textContent = `version ${info.version}`;
      releaseNotesLine.hidden = !info.releaseNotesUrl;
    });
    releaseNotes.addEventListener("click", () => {
      const url = version.get()?.releaseNotesUrl;
      if (url) openExternalLink(url);
    });

    const button = must<HTMLButtonElement>("#setting-check-updates", page);
    const status = must<HTMLElement>("#setting-update-status", page);
    progress.subscribe((next) => {
      if (!next) return;
      const download = next.phase === "available" && !!next.downloadUrl;
      button.textContent = download ? "Download" : "Check for updates";
      button.classList.toggle("primary", download);
      button.disabled = busy(next);
      status.textContent = statusText(next, autoDownloads);
      status.hidden = false;
    });
    button.addEventListener("click", () => {
      const current = progress.get();
      if (current?.phase === "available" && current.downloadUrl) {
        openExternalLink(current.downloadUrl);
        status.textContent = INSTALL_STEPS;
      } else {
        void check();
      }
    });

    if (!bridge) return;
    const automatic = createServerSetting({
      initial: true,
      fetch: () => bridge.getAutomaticUpdates(),
      save: (on) => bridge.setAutomaticUpdates(on),
      onSaveFailed: (error) =>
        alert(error instanceof Error ? error.message : "Couldn't save the automatic updates setting"),
    });
    bindToggle(must<HTMLButtonElement>("#setting-automatic-updates", page), automatic);
    must<HTMLElement>("#setting-automatic-updates-group", page).hidden = false;
    void automatic.refresh();
  }

  return { load, bind };
}
