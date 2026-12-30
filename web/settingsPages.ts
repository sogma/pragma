import { fetchOlderFilesSettings, postOlderFilesSettings } from "./core/apiClient.ts";
import { must } from "./lib/dom.ts";
import { bindToggle } from "./lib/toggleRow.ts";
import { type ServiceSettingsDeps, servicePages } from "./serviceSettings.ts";
import { codeMirrorChords, currentPlatform } from "./services/keybindings.ts";
import { createServerSetting } from "./services/serverSetting.ts";
import * as settings from "./services/settings.ts";
import type { RegisteredApp } from "./services/sidebarViews.ts";
import { addSettingsPage } from "./settings/markup.ts";
import { mountAnimatedMark } from "./view/animatedMark.ts";
import { wireApiPanel } from "./view/apiPanel.ts";
import type { FilesPageDeps, FilesSettings } from "./view/filesSettings.ts";
import { bindFormatSwitches } from "./view/formatSwitches.ts";
import { type FormatsPanelDeps, wireFormatsPanel } from "./view/formatsPanel.ts";
import { DOCUMENT_KEYMAP } from "./view/panes/documentPane.ts";
import { wireRailSettings } from "./view/railSettings.ts";
import type { MountSettingsPage } from "./view/settingsPanel.ts";
import { type ShortcutsPanelDeps, wireShortcutsPanel } from "./view/shortcutsPanel.ts";
import { wireSpellcheckPanel } from "./view/spellcheckPanel.ts";

interface SettingsPagesDeps extends ServiceSettingsDeps, Pick<ShortcutsPanelDeps, "menus" | "keybindings" | "context"> {
  files: FilesSettings;
  fileOptions: FilesPageDeps;
  formatOptions: FormatsPanelDeps;
  apps: readonly RegisteredApp[];
  bindUpdates(root: HTMLElement): void;
  bindAppearance(root: HTMLElement): void;
  bindEditor(root: HTMLElement): void;
  bindDefaults(root: HTMLElement): void;
  unfold(): void;
}

export function createSettingsPages(deps: SettingsPagesDeps): MountSettingsPage {
  const services = servicePages(deps);
  const bind: Record<string, (root: HTMLElement) => ReturnType<MountSettingsPage>> = {
    general(root) {
      deps.bindUpdates(root);
      mountAnimatedMark(must<HTMLImageElement>(".settings-logo", root));
    },
    appearance(root) {
      deps.bindAppearance(root);
      wireRailSettings(must<HTMLElement>("#setting-rail-apps", root), deps.apps);
    },
    editor(root) {
      deps.bindEditor(root);
      bindToggle(must("#setting-line-numbers", root), settings.showLineNumbers);
      // A folded block without its marker has no way to expand again.
      bindToggle(must("#setting-fold-markers", root), settings.showFoldMarkers, {
        onChange: (show) => {
          if (!show) deps.unfold();
        },
      });
      bindToggle(must("#setting-readable-line-length", root), settings.readableLineLength);
      bindToggle(must("#setting-spellcheck", root), settings.spellcheck);
      bindFormatSwitches(root);
      wireFormatsPanel(root, deps.formatOptions);
      wireSpellcheckPanel(root, deps);
    },
    files(root) {
      deps.files.bind(root, deps.fileOptions);
      const sharing = services.sharing(root);
      return () => {
        deps.files.refresh();
        return sharing();
      };
    },
    shortcuts(root) {
      const platform = currentPlatform();
      return wireShortcutsPanel(root, {
        menus: deps.menus,
        keybindings: deps.keybindings,
        context: deps.context,
        shortcuts: settings.shortcuts,
        platform,
        editorChords: codeMirrorChords(DOCUMENT_KEYMAP, platform),
      });
    },
    models(root) {
      deps.bindDefaults(root);
      return services.models(root);
    },
    tools: services.tools,
    publishing: services.publishing,
    api: (root) => wireApiPanel(root, { ...deps, dialog: deps.dialog() }),
    advanced(root) {
      bindToggle(must("#setting-stats", root), settings.showStats);
      bindToggle(must("#setting-console", root), settings.showConsole);
      const convertOlderFiles = createServerSetting({
        initial: true,
        fetch: async () => (await fetchOlderFilesSettings()).convertOlderFiles,
        save: postOlderFilesSettings,
        onSaveFailed: (error) => window.alert(error instanceof Error ? error.message : "Couldn't save the setting"),
      });
      bindToggle(must("#setting-convert-older-files", root), convertOlderFiles);
      return convertOlderFiles.refresh;
    },
  };
  return (category, root) => {
    addSettingsPage(root, category);
    return bind[category](root);
  };
}
