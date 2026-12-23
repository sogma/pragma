// The Skills section under the space tree: the folders in `.agents/skills/`
// at the space root, which the tree hides. A skill opens to its files, and
// its Markdown files open in tabs. One that breaks the format is marked with
// what to fix, and one kept from models with that.
//
// A skill is renamed in its row and deleted from its menu, and a deleted one
// comes back from the Trash. A folder holding a SKILL.md, dropped on the
// section from the computer or the space tree, comes in as a skill. An
// untrusted space's skills are listed all the same, with the way to trust
// it, since none reaches the assistant until then.
//
// While Settings turns on the user's own skills, they follow in a User group,
// the space's under Space. Pragma only reads them: their rows rename and
// delete nothing, and their menus send them to their folder to be edited.

import { formatSkillAddress, isSpaceSkillAddress } from "../../../src/protocol/agentsAddress.ts";
import type { SkillEntry, SkillsResponse, TrashEntry } from "../../../src/protocol/api.ts";
import { readFrontmatter } from "../../../src/protocol/frontmatter.ts";
import { isLibraryRoot } from "../../../src/protocol/rootedPath.ts";
import {
  isShadowedUserSkill,
  SKILL_DESCRIPTION_MAX,
  SKILL_FILE,
  SKILL_FILES_MAX,
  SKILL_IMPORT_BYTES_MAX,
  SKILL_NAME_MAX,
  skillNameProblem,
} from "../../../src/protocol/skills.ts";
import { isMarkdownFile } from "../../../src/protocol/types.ts";
import {
  ApiError,
  fetchFile,
  fetchSkills,
  postAdoptSkill,
  postDeleteSkill,
  postImportSkill,
  postNewSkill,
  postRenameSkill,
  postRestoreSkill,
} from "../../core/apiClient.ts";
import {
  carriesDesktopFiles,
  carriesEntries,
  DRAGGED_ENTRY_TYPE,
  draggedPathInFlight,
  fileTypeClass,
  fileTypeLabel,
  readDraggedSpacePath,
  removalDialog,
  removalLabel,
  SELECTION_DRAG_TYPE,
} from "../../core/paths.ts";
import { onWritten } from "../../core/written.ts";
import { bytesToBase64 } from "../../lib/base64.ts";
import { copyPathItem } from "../../lib/copyPath.ts";
import { actionable, el, pendingDot, renderTreeIcon } from "../../lib/dom.ts";
import { type DroppedFolder, droppedFolders } from "../../lib/droppedFolders.ts";
import { attachEditInputHandlers } from "../../lib/inlineEdit.ts";
import {
  listenForOpens,
  NEW_TAB_CLICKS,
  NEW_TAB_KEYS,
  type OpenPlace,
  openPlaceOf,
  SIDE_CLICKS,
  SIDE_KEYS,
} from "../../lib/openPlace.ts";
import { createSectionAction } from "../../lib/sectionStack.ts";
import type { DialogService } from "../../services/dialog.ts";
import type { ContextMenuService, MenuItem } from "../../services/menus.ts";
import { describeUnsaved, type SaveQueueState } from "../../services/saveQueue.ts";
import type { Setting } from "../../services/settings.ts";
import { spaceChanges } from "../../services/spaceChanges.ts";
import type { Tabs } from "../../services/tabs.ts";
import { linksWarning } from "../../services/treeActions.ts";
import type { ActiveRowMarker } from "../treeRows.ts";

export interface SkillsSectionDeps {
  /** Asks whether to trust the open space, as Source Control's Trust does. */
  spaceTrust(): { askForOpenSpace(): Promise<void> };
  dialog(): Pick<DialogService, "form" | "confirm" | "prompt">;
  tabs(): Pick<Tabs, "openSkill" | "repath" | "followMove" | "dropDeleted">;
  contextMenu: Pick<ContextMenuService, "open">;
  /** Whether Delete offers the trash, read as each menu and confirmation
   * opens. */
  moveToTrash: Pick<Setting<boolean>, "get">;
  /** Writes anything still queued, resolving to the queue's state when
   * something is still unwritten. */
  flushPendingSave(): Promise<SaveQueueState | undefined>;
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
  // The open tab's highlight, which a skill file's row wears while it shows.
  showActiveFrom(active: Pick<ActiveRowMarker, "has">): void;
  // Whether the space's skills hold the file at `address`, as last listed:
  // true before a list has come, which can't say a file is gone.
  holds(address: string): boolean;
  // Puts a skill from the Trash back among the skills.
  restore(entry: TrashEntry): Promise<void>;
  // A drag over the section, taken by preventing its default: a folder from
  // the computer, copied in, or one from the space tree, moved in.
  dragOver(event: DragEvent): void;
  drop(event: DragEvent): void;
}

// What naming a skill coming in says, for each way it comes.
interface PlaceWords {
  title: string;
  submit: string;
  // After a refusal for a name taken.
  again: string;
  failed: string;
}

const RESTORE: PlaceWords = {
  title: "Restore skill",
  submit: "Restore",
  again: "Restore this one under another name.",
  failed: "Couldn't restore the skill.",
};
const ADOPT: PlaceWords = {
  title: "Move to Skills",
  submit: "Move",
  again: "Move this one in under another name.",
  failed: "Couldn't move the folder into the skills.",
};
const BRING_IN: PlaceWords = {
  title: "Add skill",
  submit: "Add",
  again: "Add this one under another name.",
  failed: "Couldn't add the skill.",
};

// The name a skill coming in asks for: its SKILL.md's when the format takes
// it, else its folder's, which the ask then shows to mend.
function wantedName(head: string, folder: string): string {
  const { data } = readFrontmatter(head);
  const named = typeof data.name === "string" ? data.name.trim() : "";
  return named && !skillNameProblem(named) ? named : folder;
}

// A file's row, which a click or Enter opens where it asks, as the menu's
// hints name: Mod or the middle button a new tab, Mod+Alt the side. Space
// opens in place, as a button's does.
function openable(label: HTMLElement, open: (place?: OpenPlace) => void): void {
  label.tabIndex = 0;
  label.setAttribute("role", "button");
  listenForOpens(
    label,
    () => label,
    (_, place) => open(place),
  );
  label.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open(event.key === "Enter" ? openPlaceOf(event) : undefined);
  });
}

const PRIVATE = "Private: kept from every model";
const UNTRUSTED = "The assistant uses these skills only once you trust this space.";
const REVEAL_IN_FOLDER = "file.revealInFolder";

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
  // The headings show only beside the User group.
  const spaceTitle = el("div", "skills-group-title", "Space");
  const spaceGroup = el("div", "skills-group");
  spaceGroup.append(spaceTitle, trust, message, list);
  const userMessage = el("p", "stack-section-message", "No user skills yet.");
  const userList = el("ul", "skills-list");
  userList.dataset.tooltipWait = "";
  const userGroup = el("div", "skills-group is-user");
  userGroup.append(el("div", "skills-group-title", "User"), userMessage, userList);
  body.append(spaceGroup, userGroup);

  let listed: SkillsResponse | undefined;
  // The version of the last list that came back, kept through a failed read
  // so the change ask still has something to compare.
  let readAt: string | undefined;
  let setCount: ((text: string) => void) | undefined;
  let active: Pick<ActiveRowMarker, "has"> | undefined;
  // Open for the session, by the skill's address: a space skill and a user
  // skill may share a folder's name.
  const open = new Set<string>();
  // The skill whose name is being typed in its row.
  let renaming: string | undefined;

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

  function mark(kind: "private" | "problem" | "shadowed", text: string): HTMLElement {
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

  function toggle(address: string): void {
    if (!open.delete(address)) open.add(address);
    render();
  }

  // A user skill's row is only read: no rename, and its menu shows its
  // folder, in the desktop app.
  function skillRow(skill: SkillEntry, user = false, shadowed = false): HTMLLIElement {
    const address = formatSkillAddress(skill.folder, "", user);
    const isOpen = open.has(address);
    const row = el("li", "tree-row skill-row");
    row.classList.toggle("collapsed", !isOpen);
    const label = el("span", "node-label");
    label.setAttribute("aria-expanded", String(isOpen));
    label.dataset.skill = skill.folder;
    label.dataset.address = address;
    label.append(renderTreeIcon({ glyph: "skill" }, user ? "User skill" : "Skill"));
    if (!user && renaming === skill.folder) {
      label.classList.add("editing");
      const input = el("input");
      input.type = "text";
      input.value = skill.folder;
      input.maxLength = SKILL_NAME_MAX;
      input.setAttribute("aria-label", "Skill's name");
      attachEditInputHandlers(input, (value) => void rename(skill.folder, value.trim()), stopRenaming);
      label.append(input);
      row.append(label);
      return row;
    }
    label.append(el("span", "node-name", skill.folder));
    if (skill.description) {
      const caption = el("span", "caption skill-description", skill.description);
      caption.dataset.tooltipOverflow = "";
      label.append(caption);
    }
    const marks = [
      ...(shadowed
        ? [mark("shadowed", `This space has its own “${skill.folder}” skill, so this one isn't used here.`)]
        : []),
      ...(skill.problems.length > 0 ? [mark("problem", skill.problems.join("\n"))] : []),
      ...(skill.private ? [mark("private", PRIVATE)] : []),
    ];
    if (marks.length > 0) label.append(markRow(marks));
    const inside = user ? undefined : spaceChanges.reviews.inFolder(address);
    if (inside) label.append(pendingDot(inside));
    actionable(label, () => toggle(address));
    onMenu(label, () => (user ? folderActions(address) : rowActions(skill.folder, address)));
    row.append(label);
    if (isOpen) row.append(fileList(skill, user));
    return row;
  }

  function onMenu(label: HTMLElement, items: () => MenuItem[]): void {
    label.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      deps.contextMenu.open({ items: items(), at: { x: event.clientX, y: event.clientY } });
    });
  }

  // A Markdown file opens in a tab, locked for a user skill's; any other is
  // listed only.
  function fileList(skill: SkillEntry, user: boolean): HTMLUListElement {
    const rows = el("ul", "skill-files");
    for (const file of skill.files) {
      const row = el("li", "tree-row skill-file");
      const label = el("span", "node-label");
      const type = fileTypeClass(file.path);
      label.append(renderTreeIcon({ glyph: type }, fileTypeLabel(type)), el("span", "node-name", file.path));
      if (file.private) label.append(markRow([mark("private", PRIVATE)]));
      const address = formatSkillAddress(skill.folder, file.path, user);
      const pending = user ? undefined : spaceChanges.reviews.kind(address);
      if (pending) {
        row.dataset.pending = pending;
        label.prepend(spaceChanges.reviews.mark(address, pending));
      }
      const opens = isMarkdownFile(file.path);
      if (opens) openable(label, (place) => void deps.tabs().openSkill(address, place));
      onMenu(label, () => fileActions(address, opens, user));
      label.dataset.address = address;
      // The key the open tab's highlight marks rows by, a skill tab's address.
      label.dataset.path = address;
      label.classList.toggle("active", active?.has(address) ?? false);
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

  function rowActions(folder: string, address: string): MenuItem[] {
    return [
      { label: "Rename…", group: "rename", run: () => startRenaming(folder) },
      ...folderActions(address),
      { label: removalLabel(deps.moveToTrash.get()), group: "delete", danger: true, run: () => confirmDelete(folder) },
    ];
  }

  // Only the desktop app can reveal a file in its folder; elsewhere the menu
  // drops the row.
  function folderActions(address: string): MenuItem[] {
    return [
      { command: REVEAL_IN_FOLDER, arg: { folder: address }, group: "file" },
      copyPathItem({ group: "file", arg: { folder: address } }),
    ];
  }

  // After the ways to open it, what the file's tab offers: a space skill's
  // history, a user skill's folder. A file no tab opens keeps no history.
  function fileActions(address: string, opens: boolean, user: boolean): MenuItem[] {
    const file = { file: address };
    const items: MenuItem[] = opens
      ? [
          { command: "editor.openInNewTab", arg: file, group: "open", clicks: NEW_TAB_CLICKS, keys: NEW_TAB_KEYS },
          { command: "editor.openToSide", arg: file, group: "open", clicks: SIDE_CLICKS, keys: SIDE_KEYS },
        ]
      : [];
    if (user) items.push({ command: REVEAL_IN_FOLDER, arg: file, group: "file" });
    else if (opens) items.push({ command: "history.reveal", arg: file, group: "file" });
    return [...items, copyPathItem({ group: "file", arg: file })];
  }

  function startRenaming(folder: string): void {
    renaming = folder;
    render();
    const input = list.querySelector<HTMLInputElement>(".skill-row .editing input");
    input?.focus();
    input?.select();
  }

  function stopRenaming(): void {
    renaming = undefined;
    render();
  }

  // Unsaved edits are written first, or one would land at the old address
  // once the folder has moved. A refused name says why, as the tree's does.
  async function rename(from: string, to: string): Promise<void> {
    stopRenaming();
    if (!to || to === from) return;
    const problem = skillNameProblem(to);
    if (problem) return window.alert(problem);
    const unsaved = await deps.flushPendingSave();
    if (unsaved) return window.alert(describeUnsaved(unsaved, "renaming"));
    try {
      await postRenameSkill(from, to);
    } catch (error) {
      return window.alert(error instanceof Error ? error.message : "Couldn't rename the skill.");
    }
    const [before, after] = [formatSkillAddress(from), formatSkillAddress(to)];
    if (open.delete(before)) open.add(after);
    deps.tabs().repath(before, after);
    await refresh();
    await deps.tabs().followMove(after);
  }

  // The setting as read when the dialog opened, so the action is the one its
  // labels name.
  function confirmDelete(folder: string): void {
    const trash = deps.moveToTrash.get();
    void deps.dialog().confirm({
      ...removalDialog(`"${folder}" skill`, trash),
      message: trash
        ? "This skill and its files will be moved to the Trash."
        : "This permanently deletes the skill and its files. This cannot be undone.",
      action: async () => {
        await postDeleteSkill(folder, trash);
        deps.tabs().dropDeleted(formatSkillAddress(folder));
        await refresh();
      },
    });
  }

  // In under `wanted` when the format takes it and no skill has it; otherwise
  // the name is asked, prefilled, since a stepped name such as "review 2" is
  // one the format refuses. Resolves once it is in or the ask is closed.
  async function placeSkill(wanted: string, words: PlaceWords, put: (name: string) => Promise<unknown>): Promise<void> {
    const land = async (name: string) => {
      await put(name);
      open.add(formatSkillAddress(name));
      await refresh();
    };
    let why = "Give it a name: lowercase letters, digits and single hyphens.";
    if (!skillNameProblem(wanted)) {
      try {
        await land(wanted);
        return;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) {
          return window.alert(error instanceof Error ? error.message : words.failed);
        }
        why = `${error.message}. ${words.again}`;
      }
    }
    await deps.dialog().prompt({
      title: words.title,
      icon: { glyph: "skill" },
      message: why,
      label: "Name",
      value: wanted,
      submitLabel: words.submit,
      validate: (value) => skillNameProblem(value.trim()),
      submit: async (value) => {
        try {
          await land(value.trim());
          return undefined;
        } catch (error) {
          return error instanceof Error ? error.message : words.failed;
        }
      },
    });
  }

  // Back under the name its SKILL.md gives.
  async function restore(entry: TrashEntry): Promise<void> {
    await placeSkill(entry.skill?.name ?? "", RESTORE, (name) => postRestoreSkill(entry.name, name));
  }

  // A folder from the computer, or one from the space tree, whose kind only
  // the drop tells. A library's entries stay in their library, and several
  // picked together are refused at the drop rather than taken in part.
  function dragOver(event: DragEvent): void {
    const desktop = carriesDesktopFiles(event);
    const dragged = draggedPathInFlight();
    const types = event.dataTransfer?.types ?? [];
    const fromTree =
      carriesEntries(event) && !types.includes(SELECTION_DRAG_TYPE) && dragged && !isLibraryRoot(dragged.root);
    if (!desktop && !fromTree) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = desktop ? "copy" : "move";
  }

  function drop(event: DragEvent): void {
    if (carriesDesktopFiles(event)) {
      event.preventDefault();
      const folders = droppedFolders(event);
      if (folders.length > 0) void bringIn(folders);
      else window.alert(`Drop a skill's folder: one holding a ${SKILL_FILE}.`);
      return;
    }
    const from = readDraggedSpacePath(event);
    if (from === undefined) return;
    event.preventDefault();
    if (event.dataTransfer?.getData(DRAGGED_ENTRY_TYPE) === "directory") void adopt(from);
    else window.alert(`Only a folder holding a ${SKILL_FILE} can become a skill.`);
  }

  // One after another, so a name asked for is asked for one folder at a time.
  async function bringIn(folders: readonly DroppedFolder[]): Promise<void> {
    for (const folder of folders) {
      const refused = await bringInOne(folder);
      if (refused) window.alert(refused);
    }
  }

  // What stops a folder coming in, before anything is sent.
  async function bringInOne(folder: DroppedFolder): Promise<string | undefined> {
    const files = await folder.read(SKILL_FILES_MAX).catch(() => undefined);
    if (!files) return `Couldn't read “${folder.name}”.`;
    if (files.length > SKILL_FILES_MAX)
      return `“${folder.name}” holds more than the ${SKILL_FILES_MAX} files a skill takes.`;
    const head = files.find(({ path }) => path === SKILL_FILE);
    if (!head) return `“${folder.name}” holds no ${SKILL_FILE}, so it can't be a skill.`;
    if (files.reduce((sum, { file }) => sum + file.size, 0) > SKILL_IMPORT_BYTES_MAX) {
      return `“${folder.name}” is over the ${SKILL_IMPORT_BYTES_MAX / 1024 / 1024} MB a skill brought in takes.`;
    }
    const sent = await Promise.all(
      files.map(async ({ path, file }) => ({ path, content: bytesToBase64(new Uint8Array(await file.arrayBuffer())) })),
    );
    await placeSkill(wantedName(await head.file.text(), folder.name), BRING_IN, (name) => postImportSkill(name, sent));
    return undefined;
  }

  // Unsaved edits are written first, or one would land where the folder has
  // left. Links into it break, so it asks first when there are any.
  async function adopt(from: string): Promise<void> {
    const folder = from.split("/").at(-1) ?? from;
    const head = await fetchFile(`${from}/${SKILL_FILE}`).catch(() => undefined);
    if (head?.kind !== "text") return window.alert(`“${folder}” holds no ${SKILL_FILE}, so it can't be a skill.`);
    const unsaved = await deps.flushPendingSave();
    if (unsaved) return window.alert(describeUnsaved(unsaved, "moving it"));
    const warning = await linksWarning([from]);
    if (warning) {
      const moving = await deps.dialog().confirm({
        title: `Move "${folder}" folder to Skills`,
        icon: { glyph: "skill" },
        message: "It leaves the space's files and becomes a skill, which the tree doesn't show.",
        warning,
        confirmLabel: "Move to Skills",
      });
      if (!moving) return;
    }
    await placeSkill(wantedName(head.content, folder), ADOPT, async (name) => {
      await postAdoptSkill(from, name);
      deps.tabs().dropDeleted(from);
    });
  }

  function render(): void {
    const skills = listed?.skills ?? [];
    const user = listed?.user;
    const listedAt = new Set([
      ...skills.map((skill) => formatSkillAddress(skill.folder)),
      ...(user ?? []).map((skill) => formatSkillAddress(skill.folder, "", true)),
    ]);
    for (const address of [...open]) if (!listedAt.has(address)) open.delete(address);
    if (!skills.some((skill) => skill.folder === renaming)) renaming = undefined;
    trust.hidden = !listed || listed.trusted || skills.length === 0;
    message.textContent = !listed
      ? "Couldn't read the skills."
      : listed.linked !== undefined
        ? `${listed.linked} is a link, which Pragma doesn't follow, so its skills aren't listed.`
        : "No skills yet.";
    message.hidden = skills.length > 0;
    list.hidden = skills.length === 0;
    list.replaceChildren(...skills.map((skill) => skillRow(skill)));
    spaceTitle.hidden = userGroup.hidden = user === undefined;
    userMessage.hidden = (user?.length ?? 0) > 0;
    userList.hidden = !user?.length;
    userList.replaceChildren(...(user ?? []).map((skill) => skillRow(skill, true, isShadowedUserSkill(skill, skills))));
    const count = skills.length + (user?.length ?? 0);
    setCount?.(count > 0 ? count.toLocaleString() : "");
  }

  spaceChanges.followSkills(
    () => readAt,
    () => void refresh(),
  );
  // A redraw takes away a name being typed, and leaving the field draws one.
  spaceChanges.reviews.subscribe(() => {
    if (listed && renaming === undefined) render();
  });
  // A skill this window made shows at once, not at the next ask.
  onWritten((paths) => {
    if (paths.some(isSpaceSkillAddress)) void refresh();
  });
  void refresh();

  return {
    body,
    actions,
    refresh: () => void refresh(),
    showCountIn(set) {
      setCount = set;
    },
    showActiveFrom(marker) {
      active = marker;
    },
    holds: (address) =>
      listed === undefined ||
      listed.skills.some((skill) =>
        skill.files.some((file) => formatSkillAddress(skill.folder, file.path) === address),
      ),
    restore,
    dragOver,
    drop,
  };
}
