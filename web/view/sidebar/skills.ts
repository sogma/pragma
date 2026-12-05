// The Skills section under the space tree: the folders in `.agents/skills/`
// at the space root, which the tree hides. A skill opens to its files, and
// its Markdown files open in tabs. One that breaks the format is marked with
// what to fix, and one kept from models with that.
//
// An untrusted space's skills are listed all the same, with the way to trust
// it, since none reaches the copilot until then.

import { formatSkillAddress, isAgentsAddress } from "../../../src/protocol/agentsAddress.ts";
import type { SkillEntry, SkillsResponse } from "../../../src/protocol/api.ts";
import { SKILL_DESCRIPTION_MAX, SKILL_NAME_MAX, skillNameProblem } from "../../../src/protocol/skills.ts";
import { isMarkdownFile } from "../../../src/protocol/types.ts";
import { fetchSkills, postNewSkill } from "../../core/apiClient.ts";
import { fileTypeClass, fileTypeLabel } from "../../core/paths.ts";
import { onWritten } from "../../core/written.ts";
import { actionable, el, renderTreeIcon } from "../../lib/dom.ts";
import { createSectionAction } from "../../lib/sectionStack.ts";
import type { DialogService } from "../../services/dialog.ts";
import { spaceChanges } from "../../services/spaceChanges.ts";
import type { Tabs } from "../../services/tabs.ts";

export interface SkillsSectionDeps {
  /** Asks whether to trust the open space, as Source Control's Trust does. */
  spaceTrust(): { askForOpenSpace(): Promise<void> };
  dialog(): Pick<DialogService, "form">;
  tabs(): Pick<Tabs, "openSkill">;
}

export interface SkillsSection {
  // What the Space panel holds under the section's header.
  readonly body: HTMLElement;
  // The header's own actions: New skill.
  readonly actions: HTMLElement[];
  // Reads the skills afresh and draws them.
  refresh(): void;
  // Where the section's header shows how many skills it lists.
  showCountIn(setCount: (text: string) => void): void;
}

const PRIVATE = "Private: kept from every model";
const UNTRUSTED = "The copilot uses these skills only once you trust this space.";

export function createSkillsSection(deps: SkillsSectionDeps): SkillsSection {
  const body = el("div", "skills-section");
  const trust = el("div", "skills-trust");
  trust.hidden = true;
  const trustWords = el("p", "skills-trust-words", UNTRUSTED);
  const trustButton = el("button", "btn", "Trust space");
  trustButton.type = "button";
  trust.append(trustWords, trustButton);
  const message = el("p", "stack-section-message");
  message.hidden = true;
  const list = el("ul", "skills-list");
  list.dataset.tooltipWait = "";
  body.append(trust, message, list);

  let listed: SkillsResponse | undefined;
  // The version of the last list that came back, kept through a failed read
  // so the change ask still has something to compare.
  let readAt: string | undefined;
  let setCount: ((text: string) => void) | undefined;
  // Open for the session.
  const open = new Set<string>();

  // Only the latest read draws: one that lands late would draw an older list.
  let reads = 0;
  async function refresh(): Promise<void> {
    const read = ++reads;
    let next: SkillsResponse | undefined;
    try {
      next = await fetchSkills();
    } catch {
      next = undefined;
    }
    if (read !== reads) return;
    listed = next;
    if (next) readAt = next.version;
    render();
  }

  trustButton.addEventListener("click", () => {
    trustWords.textContent = UNTRUSTED;
    trustWords.classList.remove("is-error");
    deps
      .spaceTrust()
      .askForOpenSpace()
      .then(
        () => refresh(),
        (error: unknown) => {
          trustWords.textContent = error instanceof Error ? error.message : "Couldn't trust the space.";
          trustWords.classList.add("is-error");
        },
      );
  });

  function mark(kind: "private" | "problem", text: string): HTMLElement {
    const element = el("span", "skill-mark");
    element.dataset.mark = kind;
    element.dataset.tooltip = text;
    if (kind === "problem") element.dataset.tooltipLook = "warning";
    element.setAttribute("role", "img");
    element.setAttribute("aria-label", text);
    return element;
  }

  function markRow(marks: HTMLElement[]): HTMLElement {
    const row = el("span", "skill-marks");
    row.append(...marks);
    return row;
  }

  function toggle(folder: string): void {
    if (!open.delete(folder)) open.add(folder);
    render();
  }

  function skillRow(skill: SkillEntry): HTMLLIElement {
    const isOpen = open.has(skill.folder);
    const row = el("li", "tree-row skill-row");
    row.classList.toggle("collapsed", !isOpen);
    const label = el("span", "node-label");
    label.setAttribute("aria-expanded", String(isOpen));
    label.dataset.skill = skill.folder;
    label.append(renderTreeIcon({ glyph: "skill" }, "Skill"), el("span", "node-name", skill.folder));
    if (skill.description) {
      const caption = el("span", "caption skill-description", skill.description);
      caption.dataset.tooltipOverflow = "";
      label.append(caption);
    }
    const marks = [
      ...(skill.problems.length > 0 ? [mark("problem", skill.problems.join("\n"))] : []),
      ...(skill.private ? [mark("private", PRIVATE)] : []),
    ];
    if (marks.length > 0) label.append(markRow(marks));
    actionable(label, () => toggle(skill.folder));
    row.append(label);
    if (isOpen) row.append(fileList(skill));
    return row;
  }

  // A Markdown file opens in a tab; any other is listed only.
  function fileList(skill: SkillEntry): HTMLUListElement {
    const rows = el("ul", "skill-files");
    for (const file of skill.files) {
      const row = el("li", "tree-row skill-file");
      const label = el("span", "node-label");
      const type = fileTypeClass(file.path);
      label.append(renderTreeIcon({ glyph: type }, fileTypeLabel(type)), el("span", "node-name", file.path));
      if (file.private) label.append(markRow([mark("private", PRIVATE)]));
      const address = formatSkillAddress(skill.folder, file.path);
      if (isMarkdownFile(file.path)) actionable(label, () => void deps.tabs().openSkill(address));
      label.dataset.address = address;
      row.append(label);
      rows.append(row);
    }
    return rows;
  }

  // The format's two fields, then its SKILL.md in a tab to write the rest.
  function newSkill(): void {
    void deps.dialog().form({
      title: "New skill",
      icon: { glyph: "skill" },
      fields: [
        {
          id: "name",
          label: "Name",
          placeholder: "review-draft",
          maxLength: SKILL_NAME_MAX,
          description: "Lowercase letters, digits and single hyphens. It names the skill's folder too.",
        },
        {
          id: "description",
          label: "Description",
          placeholder: "What it does, and when to use it",
          multiline: true,
          rows: 3,
          maxLength: SKILL_DESCRIPTION_MAX,
        },
      ],
      submitLabel: "Create",
      validate: ({ name, description }) =>
        skillNameProblem(name.trim()) ??
        (description.trim() ? undefined : "Say what the skill does, and when to use it."),
      submit: async ({ name, description }) => {
        try {
          const { address } = await postNewSkill(name.trim(), description.trim());
          void deps.tabs().openSkill(address);
          return undefined;
        } catch (error) {
          return error instanceof Error ? error.message : "Couldn't make the skill.";
        }
      },
    });
  }
  const actions = [createSectionAction("New skill", "plus", newSkill)];

  function render(): void {
    const skills = listed?.skills ?? [];
    for (const folder of [...open]) if (!skills.some((skill) => skill.folder === folder)) open.delete(folder);
    trust.hidden = !listed || listed.trusted || skills.length === 0;
    message.textContent = !listed
      ? "Couldn't read the skills."
      : listed.linked !== undefined
        ? `${listed.linked} is a link, which Pragma doesn't follow, so its skills aren't listed.`
        : "No skills yet. A skill is a folder in .agents/skills/ holding a SKILL.md.";
    message.hidden = skills.length > 0;
    list.hidden = skills.length === 0;
    list.replaceChildren(...skills.map(skillRow));
    setCount?.(skills.length > 0 ? skills.length.toLocaleString() : "");
  }

  spaceChanges.followSkills(
    () => readAt,
    () => void refresh(),
  );
  // A skill this window made shows at once, not at the next ask.
  onWritten((paths) => {
    if (paths.some(isAgentsAddress)) void refresh();
  });
  void refresh();

  return {
    body,
    actions,
    refresh: () => void refresh(),
    showCountIn(set) {
      setCount = set;
    },
  };
}
