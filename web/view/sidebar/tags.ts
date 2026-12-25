// The Tags section under the space tree: every tag the space's documents
// carry and every one `_tags.json` declares (docs/protocol.md's Tags), each
// drawn as its pill beside how many documents carry it. Applying a tag never
// declares it; the file only adds a color, or a name to suggest before any
// document carries it.
//
// A click on the pill searches the space for the tag, as a click on a tag
// in a note does. Its color changes through the row's context menu.

import type { SpaceTagChangeRequestBody } from "../../../src/protocol/api.ts";
import { illegalTagNameReason, sameTag, type TagDefinition, tagKey, tagNameOf } from "../../../src/protocol/tags.ts";
import type { TagVocabulary } from "../../core/tagVocabulary.ts";
import { openColorPicker } from "../../lib/colorPicker.ts";
import { actionable, el } from "../../lib/dom.ts";
import { flash } from "../../lib/flash.ts";
import { attachEditInputHandlers } from "../../lib/inlineEdit.ts";
import { createSectionAction } from "../../lib/section.ts";
import { createTagPill } from "../../lib/tagPill.ts";
import type { CommandContext, CommandRegistry } from "../../services/commands.ts";
import type { ContextMenuService, MenuItem } from "../../services/menus.ts";

export interface TagsSectionDeps {
  tags: TagVocabulary;
  contextMenu: ContextMenuService;
  commands: Pick<CommandRegistry, "run">;
  context: () => CommandContext;
}

export interface TagsSection {
  // What the Space panel holds under the section's header.
  readonly body: HTMLElement;
  // The header's own actions: Add tag.
  readonly actions: HTMLElement[];
  // Reads the tags afresh and draws them.
  refresh(): void;
  // Where the section's header shows how many tags it lists: "" for none,
  // or for a file that doesn't read.
  showCountIn(setCount: (text: string) => void): void;
}

interface ListedTag extends TagDefinition {
  declared: boolean;
  uses: number;
}

// Each tag once, alphabetically: a declared one as the first entry naming it
// has it, then those only in use.
function listed(tags: TagVocabulary): ListedTag[] {
  const seen = new Set<string>();
  const declared = tags.known().map((tag) => ({ ...tag, declared: true }));
  const used = (tags.used?.() ?? []).map((name) => ({ name, color: "", declared: false }));
  return [...declared, ...used]
    .filter((tag) => !seen.has(tagKey(tag.name)) && seen.add(tagKey(tag.name)))
    .map((tag) => ({ ...tag, uses: tags.uses(tag.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

export function createTagsSection(deps: TagsSectionDeps): TagsSection {
  const body = el("div", "tags-section");
  const message = el("p", "section-message");
  message.hidden = true;
  const list = el("div", "tags-section-list");
  list.hidden = true;
  body.append(message, list);
  const add = createSectionAction("Add tag", "plus", () => startNaming());

  // Nothing shows until the first read settles: neither an empty list nor
  // a message that may turn out to be wrong.
  let loaded = false;
  // The new tag's name field while it's open, kept across redraws.
  let naming: HTMLElement | undefined;
  let tags: ListedTag[] = [];
  let setCount: ((text: string) => void) | undefined;

  async function apply(change: SpaceTagChangeRequestBody): Promise<void> {
    try {
      await deps.tags.change(change);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Changing the tag failed");
    }
  }

  function render(): void {
    if (!loaded && !naming) return;
    // A file that doesn't read declares nothing and takes no changes, so
    // the section says why instead of offering any.
    const problem = deps.tags.problem();
    if (problem !== undefined) naming = undefined;
    tags = listed(deps.tags);
    setCount?.(problem === undefined && tags.length > 0 ? tags.length.toLocaleString() : "");
    add.hidden = problem !== undefined;
    const text = problem ?? (tags.length === 0 && !naming ? "No tags in this space yet." : undefined);
    message.textContent = text ?? "";
    message.hidden = text === undefined;
    list.hidden = text !== undefined;
    list.replaceChildren(...(naming ? [naming] : []), ...tags.map(row));
  }

  // A declared tag no document carries is muted: it is only suggested.
  function row(tag: ListedTag): HTMLElement {
    const item = el("div", "tags-section-row");
    item.dataset.tagName = tag.name;
    item.classList.toggle("is-unused", tag.uses === 0);
    const pill = createTagPill(tag.name, deps.tags.known());
    pill.classList.add("ellipsis", "tags-section-pill");
    pill.dataset.tooltipOverflow = "";
    const name = pill.dataset.tag;
    if (name) actionable(pill, () => void deps.commands.run("search.forTag", deps.context(), { tag: name }));
    const count = el("span", "tags-section-count");
    count.textContent = tag.uses.toLocaleString();
    count.dataset.tooltip = tag.uses === 1 ? "1 document" : `${tag.uses.toLocaleString()} documents`;
    item.append(pill, count);
    item.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      deps.contextMenu.open({ items: actions(tag, pill), at: { x: event.clientX, y: event.clientY } });
    });
    return item;
  }

  // Removing an entry for a tag documents still carry would leave its row
  // where it is, so such a tag only has its color reset.
  function actions(tag: ListedTag, pill: HTMLElement): MenuItem[] {
    const items: MenuItem[] = [
      {
        label: "Color…",
        run: () =>
          openColorPicker({ anchor: pill, value: tag.color, onPick: (color) => void apply({ name: tag.name, color }) }),
      },
    ];
    if (tag.declared && tag.uses > 0 && tag.color)
      items.push({ label: "Reset color", run: () => apply({ name: tag.name, color: "" }) });
    if (tag.declared && tag.uses === 0)
      items.push({ label: "Remove from Tags", group: "remove", run: () => apply({ name: tag.name, remove: true }) });
    return items;
  }

  function startNaming(): void {
    if (naming) {
      naming.querySelector("input")?.focus();
      return;
    }
    const field = el("div", "tags-section-new");
    const input = el("input", "form-input");
    input.type = "text";
    input.placeholder = "Tag name";
    input.setAttribute("aria-label", "New tag's name");
    field.append(input);
    attachEditInputHandlers(input, (value) => void submitName(value), stopNaming);
    naming = field;
    render();
    input.focus();
  }

  function stopNaming(): void {
    naming = undefined;
    render();
  }

  // A name the list already holds, case aside, is shown rather than added
  // under a second spelling. One that names no tag is refused, saying why.
  async function submitName(value: string): Promise<void> {
    stopNaming();
    if (!value.trim()) return;
    const name = tagNameOf(value);
    if (name === undefined) {
      window.alert(illegalTagNameReason(value));
      return;
    }
    const known = tags.find((tag) => sameTag(tag.name, name));
    if (!known) {
      await apply({ name });
      return;
    }
    const found = [...list.children].find((child) => (child as HTMLElement).dataset.tagName === known.name);
    if (!(found instanceof HTMLElement)) return;
    found.scrollIntoView?.({ block: "nearest" });
    flash(found);
  }

  deps.tags.subscribe(render);

  return {
    body,
    actions: [add],
    refresh: () =>
      void deps.tags.read().then(() => {
        loaded = true;
        render();
      }),
    showCountIn: (show) => {
      setCount = show;
      render();
    },
  };
}
