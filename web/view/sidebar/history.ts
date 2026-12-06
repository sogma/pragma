// The History section under the space tree: the files with earlier versions
// kept, the most recently changed first. A file opens to its changes, each by
// when it was made and who made it; a change opens beside its file to show
// what it did and restore the text before it. A deleted file stays listed
// while its versions last.
//
// A space skill's file is listed by its path, named as its tab names it.

import { isSpaceSkillAddress, parseSkillAddress } from "../../../src/protocol/agentsAddress.ts";
import { basenameOf, dirnameOf } from "../../../src/protocol/rootedPath.ts";
import { SKILL_FILE } from "../../../src/protocol/skills.ts";
import {
  fetchHistoryFiles,
  fetchHistoryVersions,
  type HistoryFile,
  type HistoryVersion,
} from "../../core/apiClient.ts";
import { displayName, fileTypeClass, fileTypeLabel, skillFileIcon, skillFileLabel } from "../../core/paths.ts";
import { replacedBy } from "../../core/versionText.ts";
import { dateTimeLabel, shortWhen, versionWhen } from "../../lib/dateText.ts";
import { actionable, el, renderTreeIcon } from "../../lib/dom.ts";
import { flash } from "../../lib/flash.ts";

export interface HistorySectionDeps {
  /** Whether the space still holds the file, a skill's by its path. */
  exists(path: string): boolean;
  showExtensions(): boolean;
  /** Opens a version beside its file. */
  openVersion(path: string, version: HistoryVersion): void;
}

export interface HistorySection {
  // What the Space panel holds under the section's header.
  readonly body: HTMLElement;
  // Reads the files afresh and draws them.
  refresh(): void;
  // Reads afresh, then brings up the file with its changes open, flashed.
  reveal(path: string): Promise<void>;
  // Where the section's header shows how many files it lists.
  showCountIn(setCount: (text: string) => void): void;
}

export function createHistorySection(deps: HistorySectionDeps): HistorySection {
  const body = el("div", "history-section");
  const message = el("p", "stack-section-message");
  message.hidden = true;
  const list = el("ul", "history-list");
  list.dataset.tooltipWait = "";
  body.append(message, list);

  let files: HistoryFile[] = [];
  let setCount: ((text: string) => void) | undefined;
  // Open for the session, and each one's versions as last read.
  const open = new Set<string>();
  const versions = new Map<string, HistoryVersion[]>();

  let unread = false;
  // Only the latest read draws: opening the section starts a read of its own,
  // and one that lands late would draw over a reveal's rows and its flash.
  let reads = 0;
  async function refresh(): Promise<boolean> {
    const read = ++reads;
    let next: HistoryFile[] = [];
    let failed = false;
    try {
      next = await fetchHistoryFiles();
    } catch {
      failed = true;
    }
    if (read !== reads) return false;
    files = next;
    unread = failed;
    message.textContent = unread ? "Couldn't read the history." : "No earlier versions yet.";
    versions.clear();
    for (const path of [...open]) {
      if (!files.some((file) => file.path === path)) open.delete(path);
      else await readVersions(path);
    }
    if (read !== reads) return false;
    render();
    return true;
  }

  // A file with no versions kept says so where its row would be.
  async function reveal(path: string): Promise<void> {
    open.add(path);
    if (!(await refresh())) return;
    const label = list.querySelector<HTMLElement>(`.history-file > .node-label[data-path="${CSS.escape(path)}"]`);
    if (label) {
      label.scrollIntoView({ block: "nearest" });
      flash(label);
      return;
    }
    if (!unread) message.textContent = `No earlier versions of ${named(path).name} yet.`;
    message.hidden = false;
    flash(message);
  }

  async function readVersions(path: string): Promise<void> {
    try {
      versions.set(path, await fetchHistoryVersions(path));
    } catch {
      versions.set(path, []);
    }
  }

  async function toggle(path: string): Promise<void> {
    if (open.delete(path)) return render();
    open.add(path);
    if (!versions.has(path)) await readVersions(path);
    render();
  }

  function fileRow(file: HistoryFile): HTMLLIElement {
    const gone = !deps.exists(file.path);
    const row = el("li", "tree-row history-file");
    row.classList.toggle("collapsed", !open.has(file.path));
    row.classList.toggle("gone", gone);
    const label = el("span", "node-label");
    label.setAttribute("aria-expanded", String(open.has(file.path)));
    label.dataset.path = file.path;
    label.dataset.tooltip = gone ? `${file.path}, deleted` : file.path;
    const { glyph, label: kind, name, folder } = named(file.path);
    label.append(renderTreeIcon({ glyph }, kind), el("span", "node-name", name));
    if (folder) label.append(el("span", "caption history-folder", folder));
    label.append(el("span", "caption history-time", shortWhen(file.latest)));
    actionable(label, () => void toggle(file.path));
    row.append(label);
    if (open.has(file.path)) row.append(versionList(file.path));
    return row;
  }

  // A skill's file under its skill, but SKILL.md, which its skill names.
  function named(path: string) {
    if (isSpaceSkillAddress(path)) {
      const { skill, path: inSkill } = parseSkillAddress(path);
      return { ...skillFileIcon(path), name: skillFileLabel(path), folder: inSkill === SKILL_FILE ? "" : skill };
    }
    const type = fileTypeClass(path);
    const name = displayName({ name: basenameOf(path), type: "file" }, deps.showExtensions());
    return { glyph: type, label: fileTypeLabel(type), name, folder: basenameOf(dirnameOf(path)) };
  }

  function versionList(path: string): HTMLUListElement {
    const rows = el("ul", "history-versions");
    for (const version of versions.get(path) ?? []) {
      const row = el("li", "tree-row history-version");
      const label = el("span", "node-label");
      label.dataset.tooltip = dateTimeLabel(version.time);
      label.append(
        el("span", "history-when", versionWhen(version.time)),
        el("span", "caption history-source", replacedBy(version)),
      );
      actionable(label, () => deps.openVersion(path, version));
      row.append(label);
      rows.append(row);
    }
    return rows;
  }

  function render(): void {
    message.hidden = files.length > 0;
    list.hidden = files.length === 0;
    list.replaceChildren(...files.map(fileRow));
    setCount?.(files.length > 0 ? files.length.toLocaleString() : "");
  }

  return {
    body,
    refresh: () => void refresh(),
    reveal,
    showCountIn(set) {
      setCount = set;
    },
  };
}
