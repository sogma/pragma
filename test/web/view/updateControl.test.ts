// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../../../src/protocol/api.ts";
import type { PragmaElectronBridge } from "../../../web/core/apiClient.ts";
import { bindToggle } from "../../../web/lib/toggleRow.ts";
import { createCommands } from "../../../web/services/commands.ts";
import { createUpdateControl, INSTALL_STEPS } from "../../../web/view/updateControl.ts";
import { settingsPage } from "../support/settingsMarkup.ts";

function setup(bridge?: Partial<PragmaElectronBridge>, { lazy = false } = {}) {
  window.pragmaElectron = bridge as PragmaElectronBridge | undefined;
  const page = settingsPage("general");
  const alert = vi.fn();
  const commands = createCommands();
  const showPage = vi.fn();
  commands.register({ id: "settings.open", label: "Open Settings", run: (_, category) => showPage(category) });
  const logEntry = vi.fn();
  const welcome = vi.fn();
  const updates = createUpdateControl({ alert, bindToggle, commands, modelConsole: { logEntry, welcome } });
  const bind = () => updates.bind(page);
  if (!lazy) bind();
  return {
    updates,
    bind,
    commands,
    showPage,
    logEntry,
    welcome,
    button: page.querySelector<HTMLButtonElement>("#setting-check-updates") as HTMLButtonElement,
    status: page.querySelector<HTMLElement>("#setting-update-status") as HTMLElement,
    versionValue: page.querySelector<HTMLElement>("#setting-version-value") as HTMLElement,
    releaseNotesLine: page.querySelector<HTMLElement>("#setting-release-notes-line") as HTMLElement,
    releaseNotes: page.querySelector<HTMLButtonElement>("#setting-release-notes") as HTMLButtonElement,
    automaticGroup: page.querySelector<HTMLElement>("#setting-automatic-updates-group") as HTMLElement,
    automaticToggle: page.querySelector<HTMLButtonElement>("#setting-automatic-updates") as HTMLButtonElement,
    alert,
  };
}

function electron(platform: string, stored: boolean, save = vi.fn(async (_on: boolean) => undefined)) {
  let listener: (status: UpdateStatus) => void;
  return {
    platform,
    onUpdateStatus(callback: (status: UpdateStatus) => void) {
      listener = callback;
      return () => undefined;
    },
    report: (status: UpdateStatus) => listener(status),
    getAutomaticUpdates: vi.fn(async () => stored),
    setAutomaticUpdates: save,
  };
}

afterEach(() => {
  window.pragmaElectron = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Release notes", () => {
  const RELEASE = "https://pragma.sogma.com/changelog#desktop-v0.4.0";

  it("welcomes before Settings opens and shows the loaded version and release notes on first open", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ version: "0.4.0", releaseNotesUrl: RELEASE })),
    );
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { updates, bind, welcome, versionValue, releaseNotesLine, releaseNotes } = setup(undefined, { lazy: true });
    await updates.load("Pragma");
    expect(welcome).toHaveBeenCalledExactlyOnceWith("Welcome to Pragma v0.4.0");
    expect(versionValue.textContent).toBe("");

    bind();
    expect(fetch).toHaveBeenCalledOnce();
    expect(versionValue.textContent).toBe("version 0.4.0");
    expect(releaseNotesLine.hidden).toBe(false);

    releaseNotes.click();
    expect(open).toHaveBeenCalledWith(RELEASE, "_blank", "noopener,noreferrer");
  });

  it("keeps release notes hidden when the server sends no link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ version: "0.4.0" })),
    );
    const { updates, versionValue, releaseNotesLine, welcome } = setup(electron("linux", true));
    await updates.load("Pragma");
    expect(releaseNotesLine.hidden).toBe(true);
    expect(versionValue.textContent).toBe("version 0.4.0");
    expect(welcome).toHaveBeenLastCalledWith("Welcome to Pragma v0.4.0");
  });

  it("welcomes without a version when loading fails before the page opens", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 500 })),
    );
    const { updates, bind, versionValue, welcome } = setup(undefined, { lazy: true });
    await updates.load("Pragma");
    expect(welcome).toHaveBeenLastCalledWith("Welcome to Pragma");
    bind();
    expect(versionValue.textContent).toBe("");
  });
});

describe("Automatic updates", () => {
  it("stays hidden in a browser tab, where no launch check runs", () => {
    expect(setup().automaticGroup.hidden).toBe(true);
  });

  it("shows in the desktop app on macOS too, whose launch check offers a download", () => {
    expect(setup(electron("darwin", true)).automaticGroup.hidden).toBe(false);
  });

  it("shows the main process's value and saves a flip back to it", async () => {
    const bridge = electron("win32", false);
    const { automaticGroup, automaticToggle } = setup(bridge);
    expect(automaticGroup.hidden).toBe(false);
    await vi.waitFor(() => expect(automaticToggle.getAttribute("aria-checked")).toBe("false"));

    automaticToggle.click();
    expect(automaticToggle.getAttribute("aria-checked")).toBe("true");
    expect(bridge.setAutomaticUpdates).toHaveBeenCalledWith(true);
  });

  it("flips back and says why when the save is refused", async () => {
    const bridge = electron(
      "linux",
      true,
      vi.fn(async () => {
        throw new Error("Disk full");
      }),
    );
    const { automaticToggle, alert } = setup(bridge);
    await vi.waitFor(() => expect(bridge.getAutomaticUpdates).toHaveBeenCalled());

    automaticToggle.click();
    await vi.waitFor(() => expect(alert).toHaveBeenCalledWith("Disk full"));
    expect(automaticToggle.getAttribute("aria-checked")).toBe("true");
  });
});

describe("Check for Updates", () => {
  it("opens the page it reports on and runs the button's check", async () => {
    const checkForUpdates = vi.fn(async () => ({ phase: "not-available" as const }));
    const { bind, commands, showPage, status } = setup({ ...electron("win32", true), checkForUpdates }, { lazy: true });
    const opening = Promise.withResolvers<void>();
    showPage.mockReturnValue(opening.promise);

    const checking = commands.run("settings.checkForUpdates", { tab: { kind: "empty" }, pane: undefined });
    expect(showPage).toHaveBeenCalledExactlyOnceWith("general");
    expect(checkForUpdates).not.toHaveBeenCalled();

    bind();
    opening.resolve();
    await checking;
    expect(checkForUpdates).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(status.textContent).toBe("Pragma is up to date."));
  });

  const FAILED = { phase: "error", message: "404 Not Found" } satisfies UpdateStatus;

  it("logs launch failures before Settings opens and binds the latest status without starting a second check", async () => {
    const bridge = electron("linux", false);
    const checkForUpdates = vi.fn();
    const { bind, button, status, logEntry, commands, automaticToggle } = setup(
      { ...bridge, checkForUpdates },
      { lazy: true },
    );
    bridge.report(FAILED);
    bridge.report(FAILED);
    expect(logEntry).toHaveBeenCalledExactlyOnceWith("error", "Updates", "Update check failed", FAILED.message);
    expect(bridge.getAutomaticUpdates).not.toHaveBeenCalled();

    bridge.report({ phase: "downloading", percent: 41 });
    bind();
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe("Downloading update… 41%");
    expect(button.disabled).toBe(true);
    await commands.run("settings.checkForUpdates", { tab: { kind: "empty" }, pane: undefined });
    expect(checkForUpdates).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(automaticToggle.getAttribute("aria-checked")).toBe("false"));

    bridge.report({ phase: "downloaded", version: "0.7.0" });
    expect(button.disabled).toBe(false);
    expect(status.textContent).toBe("Update 0.7.0 downloaded. Restart to install.");
  });

  it("writes a failed check's reason to the Console once, however often Electron reports it", async () => {
    const bridge = electron("linux", true);
    // The updater's error event and the main process's own report, then the
    // check's answer.
    const checkForUpdates = vi.fn(async () => {
      bridge.report(FAILED);
      bridge.report(FAILED);
      return FAILED;
    });
    const { button, status, logEntry } = setup({ ...bridge, checkForUpdates });

    button.click();
    await checkForUpdates.mock.results[0]?.value;
    expect(status.textContent).toBe("Update check failed.");
    expect(logEntry).toHaveBeenCalledExactlyOnceWith("error", "Updates", "Update check failed", FAILED.message);

    button.click();
    await checkForUpdates.mock.results[1]?.value;
    expect(logEntry).toHaveBeenCalledTimes(2);
  });

  it("does the same for the version check a browser tab runs", async () => {
    const answer = { phase: "error", message: "GitHub returned 404" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } })),
    );
    const { button, status, logEntry } = setup();

    button.click();
    await vi.waitFor(() => expect(status.textContent).toBe("Update check failed."));
    expect(logEntry).toHaveBeenCalledExactlyOnceWith("error", "Updates", "Update check failed", "GitHub returned 404");
  });
});

describe("A release to install by hand", () => {
  const DMG = "https://github.com/sogma/pragma/releases/download/v0.7.0/Pragma-0.7.0-universal.dmg";
  const FOUND = { phase: "available", version: "0.7.0", downloadUrl: DMG } satisfies UpdateStatus;

  it("turns the button into Download, which opens the disk image's link and says how to install it", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const checkForUpdates = vi.fn(async () => FOUND);
    const { button, status } = setup({ ...electron("darwin", true), checkForUpdates });

    button.click();
    await vi.waitFor(() => expect(button.textContent).toBe("Download"));
    expect(status.textContent).toBe("Update 0.7.0 available.");
    expect(button.disabled).toBe(false);
    expect(button.classList.contains("primary")).toBe(true);

    button.click();
    expect(open).toHaveBeenCalledExactlyOnceWith(DMG, "_blank", "noopener,noreferrer");
    expect(status.textContent).toBe(INSTALL_STEPS);
    expect(checkForUpdates).toHaveBeenCalledOnce();
  });

  it("shows what the launch check found, and Check for Updates checks again instead of downloading", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const bridge = electron("darwin", true);
    const checkForUpdates = vi.fn(async () => ({ phase: "not-available" as const }));
    const { bind, button, commands, status } = setup({ ...bridge, checkForUpdates }, { lazy: true });

    bridge.report(FOUND);
    bind();
    expect(button.textContent).toBe("Download");

    await commands.run("settings.checkForUpdates", { tab: { kind: "empty" }, pane: undefined });
    expect(checkForUpdates).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(status.textContent).toBe("Pragma is up to date."));
    expect(button.textContent).toBe("Check for updates");
    expect(button.classList.contains("primary")).toBe(false);
  });

  it("words the install steps as the launch check's offer does", () => {
    const offer = readFileSync(new NodeURL("../../../electron/autoUpdate.ts", import.meta.url), "utf8");
    expect(offer).toContain(JSON.stringify(INSTALL_STEPS));
  });
});
