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

const failed = (fallback: string) => (error: unknown) =>
  window.alert(error instanceof Error ? error.message : fallback);

// The switches apply across spaces. Clearing the generation log affects
// only the open space.
export function createAiSettings(dialog: () => Pick<DialogService, "confirm">) {
  const promptSuggestions = createServerSetting({
    initial: true,
    fetch: async () => (await fetchChatSettings()).promptSuggestions,
    save: postChatSettings,
    onSaveFailed: failed("Couldn't save the prompt suggestions setting"),
  });
  // Chat needs the saved preference even when the user never opens Settings.
  void promptSuggestions.refresh();
  return {
    promptSuggestions,
    bindModels(root: HTMLElement) {
      const keepGenerationLog = createServerSetting({
        initial: true,
        fetch: async () => (await fetchGenerationLogSettings()).keepGenerationLog,
        save: postGenerationLogSettings,
        onSaveFailed: failed("Couldn't save the generation log setting"),
      });
      bindToggle(must<HTMLButtonElement>("#setting-prompt-suggestions", root), promptSuggestions);
      bindToggle(must<HTMLButtonElement>("#setting-keep-generation-log", root), keepGenerationLog);
      must<HTMLButtonElement>("#setting-clear-generation-log", root).addEventListener("click", async () => {
        const confirmed = await dialog().confirm({
          title: "Clear log",
          message: "Everything the generation log keeps for this space is deleted. Your files stay as they are.",
          confirmLabel: "Clear",
          danger: true,
        });
        if (confirmed) await postClearGenerationLog().catch(failed("Couldn't clear the generation log"));
      });
      return keepGenerationLog.refresh;
    },
    bindTools(root: HTMLElement) {
      const userSkills = createServerSetting({
        initial: false,
        fetch: async () => (await fetchSkillSettings()).userSkills,
        save: postSkillSettings,
        onSaveFailed: failed("Couldn't save the skills setting"),
      });
      bindToggle(must<HTMLButtonElement>("#setting-user-skills", root), userSkills);
      return userSkills.refresh;
    },
  };
}
