// The Skills section under the space tree: the folders in `.agents/skills/`
// at the space root, which the tree hides. A skill opens to its files. One
// that breaks the format is marked with what to fix, and one kept from
// models with that. An untrusted space's skills are listed all the same,
// with the way to trust it, since none reaches the copilot until then.

import type { SkillEntry, SkillsResponse } from "../../../src/protocol/api.ts";
import { fetchSkills } from "../../core/apiClient.ts";
import { fileTypeClass, fileTypeLabel } from "../../core/paths.ts";
import { actionable, el, renderTreeIcon } from "../../lib/dom.ts";
import { spaceChanges } from "../../services/spaceChanges.ts";

export interface SkillsSectionDeps {
  /** Asks whether to trust the open space, as Source Control's Trust does. */
  trustSpace(): Promise<void>;
}

export interface SkillsSection {
  // What the Space panel holds under the section's header.
  readonly body: HTMLElement;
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
    deps.trustSpace().then(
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

  // Listed only: a skill's files open from here once they can be edited.
  function fileList(skill: SkillEntry): HTMLUListElement {
    const rows = el("ul", "skill-files");
    for (const file of skill.files) {
      const row = el("li", "tree-row skill-file");
      const label = el("span", "node-label");
      const type = fileTypeClass(file.path);
      label.append(renderTreeIcon({ glyph: type }, fileTypeLabel(type)), el("span", "node-name", file.path));
      if (file.private) label.append(markRow([mark("private", PRIVATE)]));
      row.append(label);
      rows.append(row);
    }
    return rows;
  }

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
  void refresh();

  return {
    body,
    refresh: () => void refresh(),
    showCountIn(set) {
      setCount = set;
    },
  };
}
