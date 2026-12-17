// A Class's own controls in its pane's floating toolbar: Filter, Sort,
// Group, Fields and Links, each named for what it does and opening a popover
// that changes the Class as it is used, with no mode to enter first; and in
// Design mode Layout. The pane owns the Class and saves it; this only builds
// the controls and hands each change back.

import { cardWithField } from "../../src/protocol/card.ts";
import { canBeFieldKey, FILE_FIELDS, fieldLabel, isPlaceValue, viewFields } from "../../src/protocol/class.ts";
import { isNamed } from "../../src/protocol/entryName.ts";
import { hasFixedType } from "../../src/protocol/propertyTypes.ts";
import {
  type ClassFile,
  type ClassRule,
  type ClassView,
  FIELD_TYPES,
  type TableColumn,
} from "../../src/protocol/types.ts";
import type { DialogService } from "../services/dialog.ts";
import type { ContextMenuService, MenuItem } from "../services/menus.ts";
import {
  createFilterLines,
  type FilterLine,
  folderWordLabel,
  iconButton,
  lineOf,
  lineValues,
  ruleOf,
  select,
  textButton,
} from "./classFilterLines.ts";
import { el } from "./dom.ts";
import { type Flyout, type FlyoutOptions, openFlyout } from "./flyout.ts";
import { createLinksPopover, type LinksPopover, type LinksPopoverDeps, takeLinkDrops } from "./linksPopover.ts";
import type { OpenPlace } from "./openPlace.ts";

// "rows" marks a change to which rows the Class holds, its own filter,
// which the host reads again once the file is written.
export type ChangeScope = "view" | "rows";

export interface ClassToolbarDeps {
  // The Class as the pane holds it, the view showing, whether either may
  // change now, and whether Design mode is on.
  current(): { file: ClassFile; view: ClassView; editable: boolean; designing: boolean } | undefined;
  // The keys the rows' frontmatter uses, offered where a filter or a field
  // names one; `list` says whether any row holds a list there.
  keys(): { key: string; list: boolean }[];
  // The types the Class's own context gives its keys.
  types(): readonly TableColumn[];
  change(edit: (file: ClassFile, view: ClassView) => void, scope: ChangeScope): void;
  // A tree's folder row dropped on the popover, as the Folder value naming
  // it, or why it can't be one. Undefined for a drop that isn't a tree row's.
  droppedFolder(event: DragEvent): { folder: string } | { refused: string } | undefined;
  // Offers the files a Class can link at `anchor`, handing the one picked
  // to `pick` written from the Class's folder.
  pickFile(anchor: HTMLElement, pick: (link: string) => void): void;
  // A tree's file row dropped on Links, written from the Class's folder, or
  // why it can't be one. Undefined for a drop that isn't a tree row's.
  droppedFile(event: DragEvent): { link: string } | { refused: string } | undefined;
  // A link as Links shows it.
  describeLink: LinksPopoverDeps["describeLink"];
  // Opens a linked file, by its rooted path, where a click asks.
  openPath(path: string, place?: OpenPlace): void;
  contextMenu: Pick<ContextMenuService, "open">;
  // Asks for a key no row uses yet.
  dialog: Pick<DialogService, "prompt">;
  // Layout's popover, which the pane builds from its rows; disposed once it
  // closes.
  layoutPanel(): { element: HTMLElement; dispose(): void };
}

export type ClassTool = "filter" | "sort" | "group" | "fields" | "links" | "layout";

export interface ClassToolbar {
  readonly element: HTMLElement;
  // Re-reads the Class: what each button says, and whether they show.
  update(): void;
  // Opens Filter on this view's filters, as a chip under the title asks.
  openFilter(): void;
  // Fits the buttons to a pane `width` wide. Too narrow for them beside a
  // title, they leave the toolbar, and the pane's ⋮ menu offers them.
  fitTo(width: number): void;
  isFolded(): boolean;
  // Opens a button's panel, under the toolbar while the button is folded.
  openTool(tool: ClassTool): void;
  close(): void;
}

// What a title keeps at the toolbar's left, with the reading toggle and ⋮
// beside the buttons, before they fold.
const TITLE_ROOM = 320;

// Two spellings of one Folder value: a trailing `/` and a leading `./` aside,
// and names in any case, as Folder matches them. A word equals only itself,
// since `./world` is the folder of that name.
function sameFolderValue(a: string, b: string): boolean {
  if (isPlaceValue(a) || isPlaceValue(b)) return folderWordLabel(a) === folderWordLabel(b);
  const bare = (value: string) =>
    value
      .trim()
      .replace(/^\.\/(?=.)/, "")
      .replace(/(.)\/+$/, "$1");
  return isNamed(bare(a), bare(b));
}

function popover(label: string): HTMLElement {
  const element = el("div", "popover class-popover");
  element.setAttribute("role", "dialog");
  element.setAttribute("aria-label", label);
  return element;
}

export function createClassToolbar(deps: ClassToolbarDeps): ClassToolbar {
  const element = el("div", "class-toolbar");
  const button = (label: string): HTMLButtonElement => {
    const each = el("button", "flat-button class-toolbar-button");
    each.type = "button";
    each.setAttribute("aria-haspopup", "dialog");
    each.appendChild(el("span", "class-toolbar-label", label));
    return each;
  };
  const filterButton = button("Filter");
  // Every filter on this view, its own and the Class's, in the pill a count
  // wears on any control.
  const filterCount = el("span", "count-badge");
  const filterDigits = el("span");
  filterCount.append(filterDigits);
  filterCount.hidden = true;
  filterButton.appendChild(filterCount);
  const sortButton = button("Sort");
  const groupButton = button("Group");
  const fieldsButton = button("Fields");
  // How many files the Class links, in the same pill as Filter's count.
  const linksButton = button("Links");
  const linksCount = el("span", "count-badge");
  const linksDigits = el("span");
  linksCount.append(linksDigits);
  linksCount.hidden = true;
  linksButton.appendChild(linksCount);
  // In Design mode alone, after the Class's own buttons, so none of them
  // moves as the mode turns on.
  const layoutButton = button("Layout");
  layoutButton.hidden = true;
  element.append(filterButton, sortButton, groupButton, fieldsButton, linksButton, layoutButton);

  let flyout: Flyout | undefined;
  let openedFrom: HTMLButtonElement | undefined;
  let filterScope: "view" | "all" = "view";
  // The buttons' width, taken while they show, and the pane's last.
  let folded = false;
  let natural = 0;
  let width = Number.POSITIVE_INFINITY;

  function close(): void {
    flyout?.close();
  }

  // A second press on the button showing its panel closes it. A folded
  // button's panel hangs under the toolbar, where ⋮ is, as does one ⋮ opens.
  function open(
    button: HTMLButtonElement | undefined,
    panel: HTMLElement,
    closed?: () => void,
    options?: FlyoutOptions,
  ): void {
    if (button && openedFrom === button && flyout) {
      close();
      return;
    }
    close();
    openedFrom = button;
    const anchor = folded || !button ? (element.closest<HTMLElement>(".editor-toolbar-box") ?? element) : button;
    button?.setAttribute("aria-expanded", "true");
    flyout = openFlyout(
      anchor,
      panel,
      () => {
        button?.setAttribute("aria-expanded", "false");
        flyout = undefined;
        openedFrom = undefined;
        closed?.();
      },
      options,
    );
  }

  // Built fresh each time it opens, from the pane's rows, so a second press
  // closes it before a new one is made.
  function openLayout(): void {
    if (openedFrom === layoutButton && flyout) {
      close();
      return;
    }
    const panel = deps.layoutPanel();
    open(layoutButton, panel.element, () => panel.dispose());
  }

  function fitTo(next: number): void {
    width = next;
    if (!folded && !element.hidden) natural = element.scrollWidth;
    const fold = natural > 0 && width < natural + TITLE_ROOM;
    if (fold === folded) return;
    folded = fold;
    element.classList.toggle("is-folded", folded);
    close();
  }

  // ---- Filter ----

  function filterPanel(): HTMLElement {
    const panel = popover("Filter");
    const lines = { view: [] as FilterLine[], all: [] as FilterLine[] };
    const state = deps.current();
    if (state) {
      lines.view = state.view.filter.map(lineOf);
      lines.all = state.file.filter.map(lineOf);
    }

    const commit = (scope: "view" | "all"): void => {
      const rules = lines[scope].map(ruleOf).filter((rule): rule is ClassRule => rule !== undefined);
      updateScopeCounts();
      const now = deps.current();
      const before = scope === "view" ? now?.view.filter : now?.file.filter;
      if (JSON.stringify(before) === JSON.stringify(rules)) return;
      deps.change(
        (file, view) => {
          if (scope === "view") view.filter = rules;
          else file.filter = rules;
        },
        scope === "view" ? "view" : "rows",
      );
    };

    const scopes = el("div", "class-popover-scopes");
    scopes.setAttribute("role", "group");
    scopes.setAttribute("aria-label", "Which views");
    const scopeButton = (scope: "view" | "all", label: string): HTMLButtonElement => {
      const each = textButton(label, "scope-button class-popover-scope");
      const badge = el("span", "count-badge");
      badge.append(el("span"));
      badge.hidden = true;
      each.appendChild(badge);
      each.addEventListener("click", () => {
        filterScope = scope;
        draw();
      });
      return each;
    };
    // In the order they apply: the Class's own filter, then this view's.
    const allViews = scopeButton("all", "All views");
    const thisView = scopeButton("view", "This view");
    scopes.append(allViews, thisView);
    function updateScopeCounts(): void {
      const count = (scope: "view" | "all") => lines[scope].filter((line) => ruleOf(line)).length;
      for (const [each, scope] of [
        [thisView, "view"],
        [allViews, "all"],
      ] as const) {
        each.setAttribute("aria-pressed", String(filterScope === scope));
        const badge = each.querySelector<HTMLElement>(".count-badge");
        const digits = badge?.firstElementChild;
        if (!badge || !digits) continue;
        badge.hidden = count(scope) === 0;
        digits.textContent = String(count(scope));
      }
    }

    const body = el("div", "class-popover-body");
    panel.append(scopes, body);

    // A view's own filter narrows rows already here, so it applies as it is
    // typed; the Class's changes which rows the host reads, so it applies
    // once a value is complete.
    const editors = {
      view: filterLinesOf("view"),
      all: filterLinesOf("all"),
    };
    function filterLinesOf(scope: "view" | "all") {
      return createFilterLines({
        lines: lines[scope],
        fieldIds: () => deps.current()?.file.fields.map((field) => field.id) ?? [],
        keys: deps.keys,
        types: deps.types,
        live: scope === "view" ? "input" : "change",
        changed: () => commit(scope),
        redraw: draw,
        newLine: () => ({ property: "", test: "is", values: "" }),
      });
    }

    // A folder dropped from the tree joins the first Folder line, or starts
    // one, so it reads as any filter does.
    const refusal = el("div", "inline-error class-popover-error");
    function addFolder(folder: string): void {
      const line = lines.all.find(
        (each) => each.property.trim() === "file.folder" && (each.test === "is" || each.test === "within"),
      );
      if (line) {
        const values = lineValues(line.values);
        if (values.some((each) => sameFolderValue(each, folder))) return;
        line.values = [...values, folder].join(", ");
      } else {
        lines.all.push({ property: "file.folder", test: "is", values: folder });
      }
      commit("all");
      draw();
    }

    // The whole popover takes the drop, not just the field: a small input is
    // a hard target to hit from across the window.
    panel.addEventListener("dragover", (event) => {
      if (filterScope !== "all") return;
      event.preventDefault();
      panel.classList.add("drag-over");
    });
    panel.addEventListener("dragleave", (event) => {
      if (!panel.contains(event.relatedTarget as Node | null)) panel.classList.remove("drag-over");
    });
    panel.addEventListener("drop", (event) => {
      panel.classList.remove("drag-over");
      if (filterScope !== "all") return;
      const dropped = deps.droppedFolder(event);
      if (!dropped) return;
      event.preventDefault();
      if ("refused" in dropped) {
        refusal.textContent = dropped.refused;
        refusal.hidden = false;
        return;
      }
      addFolder(dropped.folder);
    });

    function draw(): void {
      body.replaceChildren();
      if (filterScope === "all") {
        refusal.hidden = true;
        body.append(...editors.all.draw(), refusal);
        body.appendChild(
          el(
            "div",
            "caption class-popover-note",
            "Every view starts from these. Drag a folder in from the tree to add it.",
          ),
        );
      } else {
        body.append(...editors.view.draw());
      }
      updateScopeCounts();
      flyout?.reposition();
    }
    draw();
    return panel;
  }

  // ---- Sort and Group ----

  function fieldOptions(fields: readonly TableColumn[], current: string | undefined) {
    const options = [{ value: "", label: "None" }, ...fields.map((field) => ({ value: field.id, label: field.label }))];
    if (current && !fields.some((field) => field.id === current)) options.push({ value: current, label: current });
    return options;
  }

  function sortPanel(): HTMLElement {
    const panel = popover("Sort");
    const state = deps.current();
    if (!state) return panel;
    const by = select(
      "Sort by",
      fieldOptions(state.file.fields, state.view.sort?.property),
      state.view.sort?.property ?? "",
    );
    const order = select(
      "Order",
      [
        { value: "asc", label: "Ascending" },
        { value: "desc", label: "Descending" },
      ],
      state.view.sort?.order ?? "asc",
    );
    const orderField = el("label", "popover-field class-popover-row");
    orderField.append(el("span", "caption class-popover-heading", "Order"), order);
    orderField.hidden = !by.value;
    const apply = (): void => {
      orderField.hidden = !by.value;
      deps.change((_file, view) => {
        if (by.value) view.sort = { property: by.value, order: order.value === "desc" ? "desc" : "asc" };
        else delete view.sort;
      }, "view");
    };
    by.addEventListener("change", apply);
    order.addEventListener("change", apply);
    const byField = el("label", "popover-field class-popover-row");
    byField.append(el("span", "caption class-popover-heading", "Sort by"), by);
    panel.append(byField, orderField);
    return panel;
  }

  function groupPanel(): HTMLElement {
    const panel = popover("Group");
    const state = deps.current();
    if (!state) return panel;
    const by = select("Group by", fieldOptions(state.file.fields, state.view.groupBy), state.view.groupBy ?? "");
    by.addEventListener("change", () => {
      deps.change((_file, view) => {
        if (by.value) view.groupBy = by.value;
        else delete view.groupBy;
      }, "view");
    });
    const byField = el("label", "popover-field class-popover-row");
    byField.append(el("span", "caption class-popover-heading", "Group by"), by);
    panel.appendChild(byField);
    return panel;
  }

  // ---- Fields ----

  // A view that lists no fields shows every one; the first change to what
  // it shows writes the list out, in the order it showed them.
  function shownKeys(file: ClassFile, view: ClassView): string[] {
    return viewFields(file.fields, view).map((field) => field.id);
  }

  function fieldsPanel(): HTMLElement {
    const panel = popover("Fields");
    const body = el("div", "class-popover-body");
    panel.appendChild(body);

    function draw(): void {
      body.replaceChildren();
      const state = deps.current();
      if (!state) return;
      const shown = shownKeys(state.file, state.view);
      const ordered = [
        ...shown.flatMap((key) => state.file.fields.find((field) => field.id === key) ?? []),
        ...state.file.fields.filter((field) => !shown.includes(field.id)),
      ];
      if (ordered.length > 0) body.appendChild(el("div", "caption class-popover-heading", "Shown in this view"));
      for (const field of ordered) {
        const row = el("div", "class-field-row");
        const label = el("label", "popover-checkbox");
        const box = el("input");
        box.type = "checkbox";
        box.checked = shown.includes(field.id);
        label.append(box, field.label);
        box.addEventListener("change", () => {
          deps.change((file, view) => {
            const keys = shownKeys(file, view).filter((key) => key !== field.id);
            view.fields = box.checked ? [...keys, field.id] : keys;
          }, "view");
          draw();
        });
        row.appendChild(label);
        const at = shown.indexOf(field.id);
        if (at !== -1) {
          const move = (by: number): void => {
            deps.change((file, view) => {
              const keys = shownKeys(file, view);
              const [moved] = keys.splice(at, 1);
              keys.splice(at + by, 0, moved);
              view.fields = keys;
            }, "view");
            draw();
          };
          const up = iconButton(`Move ${field.label} up`, "arrow-up");
          up.disabled = at === 0;
          up.addEventListener("click", () => move(-1));
          const down = iconButton(`Move ${field.label} down`, "arrow-down");
          down.disabled = at === shown.length - 1;
          down.addEventListener("click", () => move(1));
          row.append(up, down);
        }
        body.appendChild(row);
      }
      const add = textButton("+ Add field");
      add.addEventListener("click", () => openAddField(add, draw));
      body.appendChild(add);
      flyout?.reposition();
    }
    draw();
    return panel;
  }

  // ---- Links ----

  let linksPopover: LinksPopover | undefined;

  function linksPanel(): HTMLElement {
    linksPopover = createLinksPopover({
      owner: "class",
      links: () => deps.current()?.file.links ?? [],
      change: (edit) => deps.change((file) => edit(file.links), "view"),
      open: deps.openPath,
      contextMenu: deps.contextMenu,
      close,
      pickFile: deps.pickFile,
      droppedFile: deps.droppedFile,
      describeLink: deps.describeLink,
      resized: () => flyout?.reposition(),
    });
    return linksPopover.element;
  }

  // The keys the rows use that are no field yet, each with the type the
  // Class's context gives it, then the file's own facts, then any other key.
  // A field's label starts as its key.
  function openAddField(anchor: HTMLElement, redraw: () => void): void {
    const state = deps.current();
    if (!state) return;
    const taken = new Set(state.file.fields.map((field) => field.id));
    const types = deps.types();
    const add = (field: TableColumn): void => {
      deps.change((file, view) => {
        file.fields.push(field);
        file.card = cardWithField(file.card, field.id);
        file.smallCard = cardWithField(file.smallCard, field.id);
        if (view.fields) view.fields.push(field.id);
      }, "view");
      redraw();
    };
    const addKey = (key: string): void => {
      const typed = types.find((each) => each.id === key);
      add({ ...(typed ?? { type: "text" as const }), id: key, label: fieldLabel(key) });
    };
    const keys = deps
      .keys()
      .map((each) => each.key)
      .filter((key) => canBeFieldKey(key) && !taken.has(key))
      .sort((a, b) => a.localeCompare(b));
    const facts = FILE_FIELDS.filter((fact) => !taken.has(fact.id));
    deps.contextMenu.open({
      anchor,
      ariaLabel: "Add field",
      items: [
        ...keys.map((key): MenuItem => {
          const typed = types.find((each) => each.id === key);
          return {
            label: key,
            icon: true,
            data: { fieldType: typed?.type ?? "text" },
            ...(hasFixedType(key) ? {} : { detail: typed ? FIELD_TYPES[typed.type].label : "No type" }),
            group: "keys",
            run: () => addKey(key),
          };
        }),
        ...(facts.length
          ? [
              {
                label: "File facts",
                group: "more",
                submenu: facts.map(
                  (fact): MenuItem => ({
                    label: fact.label,
                    icon: true,
                    data: { fieldType: fact.type },
                    run: () => add({ id: fact.id, type: fact.type, label: fact.label }),
                  }),
                ),
              },
            ]
          : []),
        {
          label: "Other…",
          group: "more",
          run: () =>
            void deps.dialog.prompt({ title: "Add field", label: "Property", submitLabel: "Add" }).then((value) => {
              const key = value?.trim() ?? "";
              if (!key) return;
              if (!canBeFieldKey(key) || taken.has(key)) {
                window.alert(`"${key}" can't be a field here: a field's key is new to the Class, with no comma.`);
                return;
              }
              addKey(key);
            }),
        },
      ],
    });
  }

  // Filter opens on the Class's own filter, where a first filter defines the
  // Class, unless this view has filters of its own. A chip opens on the
  // view's, where its filter lives.
  function openFilter(scope?: "view" | "all"): void {
    filterScope = scope ?? ((deps.current()?.view.filter.length ?? 0) > 0 ? "view" : "all");
    open(filterButton, filterPanel());
  }

  const tools: Record<ClassTool, () => void> = {
    filter: () => openFilter(),
    sort: () => open(sortButton, sortPanel()),
    group: () => open(groupButton, groupPanel()),
    fields: () => open(fieldsButton, fieldsPanel()),
    links: () => open(linksButton, linksPanel(), undefined, { takesSidebarDrops: true }),
    layout: openLayout,
  };
  filterButton.addEventListener("click", tools.filter);
  sortButton.addEventListener("click", tools.sort);
  groupButton.addEventListener("click", tools.group);
  fieldsButton.addEventListener("click", tools.fields);
  linksButton.addEventListener("click", tools.links);
  takeLinkDrops(linksButton, () => {
    if (openedFrom !== linksButton || !flyout) tools.links();
    return linksPopover;
  });
  layoutButton.addEventListener("click", tools.layout);

  return {
    element,
    update() {
      const state = deps.current();
      element.hidden = !state?.editable;
      if (!state?.editable) close();
      if (!state) return;
      const count = state.view.filter.length + state.file.filter.length;
      filterCount.hidden = count === 0;
      filterDigits.textContent = String(count);
      filterButton.setAttribute("aria-pressed", String(count > 0));
      sortButton.setAttribute("aria-pressed", String(state.view.sort !== undefined));
      groupButton.setAttribute("aria-pressed", String(state.view.groupBy !== undefined));
      linksCount.hidden = state.file.links.length === 0;
      linksDigits.textContent = String(state.file.links.length);
      linksButton.setAttribute("aria-pressed", String(state.file.links.length > 0));
      layoutButton.hidden = !state.designing;
      if (!state.designing && openedFrom === layoutButton) close();
      // Shown again, or with a count that widens it: measured anew.
      fitTo(width);
    },
    openFilter() {
      if (openedFrom !== filterButton) openFilter("view");
    },
    fitTo,
    isFolded: () => folded && !element.hidden,
    openTool: (tool) => tools[tool](),
    close,
  };
}
