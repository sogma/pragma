// Settings → AI Models: the server's switches on the page, the same for every
// browser on the host. User skills come from `~/.agents/skills/`, and the
// Skills section hears that switch through the skills' version, which the
// setting is part of. The generation log's switch covers every space; its
// Clear deletes this space's log.
import {
  fetchChatSettings,
  fetchGenerationLogSettings,
  fetchSkillSettings,
  postChatSettings,
  postClearGenerationLog,
  postGenerationLogSettings,
  postSkillSettings,
} from "../core/apiClient.ts";
import { must } from "../lib/dom.ts";
import { bindToggle } from "../lib/toggleRow.ts";
import type { DialogService } from "../services/dialog.ts";
import { createServerSetting } from "../services/serverSetting.ts";
import type { Setting } from "../services/settings.ts";

export interface ModelSettings {
  promptSuggestions: Setting<boolean>;
  /** Reads the settings again, as the page shows. */
  refresh(): Promise<void>;
}

const failed = (fallback: string) => (error: unknown) =>
  window.alert(error instanceof Error ? error.message : fallback);

/** Wires the page's switches and its Clear inside `page`. `dialog` asks
 * before Clear: a getter, since the dialog service is made after this page. */
export function createModelSettings(page: HTMLElement, dialog: () => Pick<DialogService, "confirm">): ModelSettings {
  const promptSuggestions = createServerSetting({
    initial: true,
    fetch: async () => (await fetchChatSettings()).promptSuggestions,
    save: postChatSettings,
    onSaveFailed: failed("Couldn't save the prompt suggestions setting"),
  });
  // Chat needs the saved preference even when the user never opens Settings.
  void promptSuggestions.refresh();
  const userSkills = createServerSetting({
    initial: false,
    fetch: async () => (await fetchSkillSettings()).userSkills,
    save: postSkillSettings,
    onSaveFailed: failed("Couldn't save the skills setting"),
  });
  const keepGenerationLog = createServerSetting({
    initial: true,
    fetch: async () => (await fetchGenerationLogSettings()).keepGenerationLog,
    save: postGenerationLogSettings,
    onSaveFailed: failed("Couldn't save the generation log setting"),
  });
  bindToggle(must<HTMLButtonElement>("#setting-prompt-suggestions", page), promptSuggestions);
  bindToggle(must<HTMLButtonElement>("#setting-user-skills", page), userSkills);
  bindToggle(must<HTMLButtonElement>("#setting-keep-generation-log", page), keepGenerationLog);
  must<HTMLButtonElement>("#setting-clear-generation-log", page).addEventListener("click", async () => {
    const confirmed = await dialog().confirm({
      title: "Clear log",
      message: "Everything the generation log keeps for this space is deleted. Your files stay as they are.",
      confirmLabel: "Clear",
      danger: true,
    });
    if (confirmed) await postClearGenerationLog().catch(failed("Couldn't clear the generation log"));
  });
  return {
    promptSuggestions,
    refresh: () =>
      Promise.all([promptSuggestions.refresh(), userSkills.refresh(), keepGenerationLog.refresh()]).then(() => {}),
  };
}
