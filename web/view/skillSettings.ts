// Settings → AI Models → Skills: whether the copilot uses the user's own
// skills, from `~/.agents/skills/`. The server keeps it, the same for every
// browser on the host, and the Skills section hears it through the skills'
// version, which the setting is part of.
import { fetchSkillSettings, postSkillSettings } from "../core/apiClient.ts";
import { must } from "../lib/dom.ts";
import { bindToggle } from "../lib/toggleRow.ts";
import { createServerSetting } from "../services/serverSetting.ts";

export interface SkillSettings {
  /** Reads the setting again, as the page shows. */
  refresh(): Promise<void>;
}

/** Wires the switch inside `page`. */
export function createSkillSettings(page: HTMLElement): SkillSettings {
  const userSkills = createServerSetting({
    initial: false,
    fetch: async () => (await fetchSkillSettings()).userSkills,
    save: postSkillSettings,
    onSaveFailed: (error) => window.alert(error instanceof Error ? error.message : "Couldn't save the skills setting"),
  });
  bindToggle(must<HTMLButtonElement>("#setting-user-skills", page), userSkills);
  return { refresh: () => userSkills.refresh() };
}
