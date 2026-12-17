// The popover a Links button opens, on a Class's toolbar or a Table's: the
// files the file links under what each gives, each with a remove button,
// then one picked, or dragged from the tree onto the popover or its button.
// The owner keeps the file and saves each change; what the links give is
// worded here, by owner, so the two popovers say it the same way.
//
// A linked file's row opens it as a Links tab row does: a click where it
// asks (lib/openPlace.ts), a right-click for the menu every file link has.
//
// A link whose file is gone stays, marked missing, until it is removed: the
// file may come back from the Trash, and the link works again.
import type { ClassLinkUse } from "../../src/protocol/class.ts";
import { DRAGGED_ENTRY_TYPE, type EntryIcon } from "../core/paths.ts";
import type { ContextMenuService } from "../services/menus.ts";
import { el, setEntryIcon } from "./dom.ts";
import { listenForOpens, type OpenPlace } from "./openPlace.ts";

/** A linked file's menu, given `{ file }`. */
export const LINKS_POPOVER_MENU = "linksPopover.file";

export type LinksOwner = "class" | "table";

export interface LinksPopoverDeps {
  owner: LinksOwner;
  // The links as the file writes them, in its order.
  links(): readonly string[];
  change(edit: (links: string[]) => void): void;
  // Opens a linked file where a click on its row asks.
  open(path: string, place?: OpenPlace): void;
  contextMenu: Pick<ContextMenuService, "open">;
  // Closes the popover, once one of its files opens.
  close(): void;
  // Offers the files the owner can link at `anchor`, handing the one picked
  // to `pick` written from the owner's folder.
  pickFile(anchor: HTMLElement, pick: (link: string) => void): void;
  // A tree's file row dropped on the popover, written from the owner's
  // folder, or why it can't be one. Undefined for a drop that isn't a tree row's.
  droppedFile(event: DragEvent): { link: string } | { refused: string } | undefined;
  // A link as the popover shows it: what it gives, its file's icon, name and
  // path, and whether the space has that file.
  describeLink(link: string): { use: ClassLinkUse; icon: EntryIcon; name: string; path: string; missing: boolean };
  // The popover's content changed height, so its flyout places it again.
  resized(): void;
}

interface Wording {
  sections: readonly { use: ClassLinkUse; heading: string; gives: string }[];
  add: string;
  empty: string;
}

// A Table's links are its Flows; a file of another kind a hand-written list
// holds still shows, so it can be removed.
const WORDING: Record<LinksOwner, Wording> = {
  class: {
    sections: [
      { use: "toolkit", heading: "Flows", gives: "buttons in each note's Tools tab" },
      { use: "template", heading: "Templates", gives: "New note starts from one" },
      { use: "reference", heading: "Files", gives: "in each note's Links tab" },
    ],
    add: "+ Add file",
    empty:
      "A Flow gives each note its buttons, a template from Presets starts each new note, and any other file shows in each note's Links tab.",
  },
  table: {
    sections: [
      { use: "toolkit", heading: "Flows", gives: "buttons in the Tools tab" },
      { use: "reference", heading: "Other files", gives: "nothing in a Table" },
    ],
    add: "+ Add Flow",
    empty: "A Flow's buttons show in the Tools tab while this Table is open, and run on the rows selected.",
  },
};

export interface LinksPopover {
  readonly element: HTMLElement;
  // A drop made on its Links button, taken as one made on the popover.
  drop(event: DragEvent): void;
}

/** A tree file dragged over `button` opens its popover, and one dropped on it
 * goes in as if dropped on the popover. `show` opens the popover unless it is
 * open, and returns it. */
export function takeLinkDrops(button: HTMLElement, show: () => LinksPopover | undefined): void {
  const fromTree = (event: DragEvent): boolean => event.dataTransfer?.types.includes(DRAGGED_ENTRY_TYPE) === true;
  button.addEventListener("dragover", (event) => {
    if (!fromTree(event)) return;
    event.preventDefault();
    show();
  });
  button.addEventListener("drop", (event) => {
    if (!fromTree(event)) return;
    event.preventDefault();
    show()?.drop(event);
  });
}

export function createLinksPopover(deps: LinksPopoverDeps): LinksPopover {
  const wording = WORDING[deps.owner];
  const panel = el("div", "popover class-popover");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Links");
  const body = el("div", "class-popover-body");
  const refusal = el("div", "inline-error class-popover-error");
  panel.appendChild(body);

  function add(link: string): void {
    deps.change((links) => {
      if (!links.includes(link)) links.push(link);
    });
    draw();
  }

  function draw(): void {
    body.replaceChildren();
    const links = deps.links();
    const described = links.map((link, index) => ({ index, ...deps.describeLink(link) }));
    for (const { use, heading, gives } of wording.sections) {
      const shown = described.filter((link) => link.use === use);
      if (shown.length === 0) continue;
      const title = el("div", "caption class-popover-heading", heading);
      title.appendChild(el("span", "class-links-gives", ` · ${gives}`));
      body.appendChild(title);
      for (const { index, icon, name, path, missing } of shown) {
        const row = el("div", "class-link");
        row.classList.toggle("is-missing", missing);
        const file = el("button", "class-link-open");
        file.type = "button";
        file.disabled = missing;
        file.dataset.tooltip = path;
        const glyph = el("span");
        setEntryIcon(glyph, icon);
        file.append(glyph, el("span", "class-link-name", missing ? `Missing: ${name}` : name));
        if (!missing) {
          listenForOpens(
            file,
            () => file,
            (_, place) => {
              deps.close();
              deps.open(path, place);
            },
          );
        }
        file.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          if (missing) return;
          deps.contextMenu.open({
            menu: LINKS_POPOVER_MENU,
            arg: { file: path },
            at: { x: event.clientX, y: event.clientY },
            ariaLabel: "Link actions",
            picked: () => deps.close(),
          });
        });
        const remove = el("button", "icon-button class-icon-button");
        remove.type = "button";
        remove.setAttribute("aria-label", "Remove this link");
        remove.appendChild(el("span", "class-icon class-icon-x"));
        remove.addEventListener("click", () => {
          deps.change((each) => each.splice(index, 1));
          draw();
        });
        row.append(file, remove);
        body.appendChild(row);
      }
    }
    const pick = el("button", "class-popover-add", wording.add);
    pick.type = "button";
    pick.addEventListener("click", () => deps.pickFile(pick, add));
    refusal.hidden = true;
    body.append(pick, refusal, el("div", "caption class-popover-note", "or drag one in from the tree"));
    if (links.length === 0) body.appendChild(el("div", "caption class-popover-note", wording.empty));
    deps.resized();
  }

  panel.addEventListener("dragover", (event) => {
    event.preventDefault();
    panel.classList.add("drag-over");
  });
  panel.addEventListener("dragleave", (event) => {
    if (!panel.contains(event.relatedTarget as Node | null)) panel.classList.remove("drag-over");
  });
  function drop(event: DragEvent): void {
    panel.classList.remove("drag-over");
    const dropped = deps.droppedFile(event);
    if (!dropped) return;
    event.preventDefault();
    if ("link" in dropped) {
      add(dropped.link);
      return;
    }
    refusal.textContent = dropped.refused;
    refusal.hidden = false;
  }
  panel.addEventListener("drop", drop);

  draw();
  return { element: panel, drop };
}
