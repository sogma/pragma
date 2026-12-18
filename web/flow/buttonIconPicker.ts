import { el, iconButton } from "../lib/dom.ts";
import { openFlyout } from "../lib/flyout.ts";
import { BUTTON_ICONS, ICON_KEYWORDS } from "./buttonIcons.ts";

interface ButtonIconPickerOptions {
  anchor: HTMLElement;
  value: string | undefined;
  automaticType: string;
  onPick(icon: string | undefined): void;
}

const COLUMNS = 8;
let recent: string[] = [];

export function openButtonIconPicker({ anchor, value, automaticType, onPick }: ButtonIconPickerOptions): void {
  const popover = el("div", "popover button-icon-picker");
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", "Choose button icon");
  popover.style.setProperty("--picker-columns", String(COLUMNS));

  const search = el("input", "form-input popover-input");
  search.type = "search";
  search.placeholder = "Search icons";
  search.setAttribute("aria-label", search.placeholder);
  search.spellcheck = false;
  const list = el("div", "button-icon-list");
  const automatic = el("button", "flat-button button-icon-automatic");
  automatic.type = "button";
  automatic.dataset.nodeType = automaticType;
  automatic.setAttribute("aria-pressed", String(!value));
  automatic.append(el("span", "flow-node-dot"), "Automatic");
  automatic.addEventListener("click", () => pick(undefined));
  popover.append(search, list, automatic);

  function pick(icon: string | undefined): void {
    if (icon) recent = [icon, ...recent.filter((name) => name !== icon)].slice(0, COLUMNS);
    flyout.close();
    onPick(icon);
  }

  // Each group starts a fresh row. Keep the short rows so a vertical
  // arrow lands one row away even at a group boundary.
  const rows: HTMLButtonElement[][] = [];
  function group(title: string, names: readonly string[]): void {
    if (!names.length) return;
    const grid = el("div", "button-icon-grid");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", title);
    list.append(el("div", "section-label", title), grid);
    for (const [index, name] of names.entries()) {
      const label = name[0].toUpperCase() + name.slice(1).replaceAll("-", " ");
      const button = iconButton("", label);
      button.setAttribute("aria-pressed", String(name === value));
      button.tabIndex = rows.length ? -1 : 0;
      button.style.setProperty("--node-glyph", `var(--icon-${name})`);
      button.append(el("span", "flow-node-dot"));
      button.addEventListener("click", () => pick(name));
      grid.append(button);
      if (index % COLUMNS === 0) rows.push([]);
      rows[rows.length - 1].push(button);
    }
  }

  function render(): void {
    list.replaceChildren();
    list.scrollTop = 0;
    rows.length = 0;
    const query = search.value.trim().toLowerCase();
    if (!query) {
      group("Recent", recent);
      for (const [title, names] of Object.entries(BUTTON_ICONS)) {
        group(
          title,
          names.filter((name) => !recent.includes(name)),
        );
      }
      return;
    }
    const terms = query.split(/[\s-]+/);
    const exact = terms.join("-");
    const matches = Object.values(BUTTON_ICONS)
      .flat()
      .filter((name) => {
        const words = `${name} ${ICON_KEYWORDS[name] ?? ""}`;
        return terms.every((term) => words.includes(term));
      });
    // Enter picks the first match. A full name wins over a keyword.
    const index = matches.indexOf(exact);
    if (index > 0) matches.unshift(...matches.splice(index, 1));
    if (matches.length) group("Results", matches);
    else list.append(el("div", "caption", "No matching icons"));
  }

  search.addEventListener("input", render);
  search.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      (rows[0]?.[0] ?? automatic).focus();
    } else if (event.key === "Enter" && search.value.trim()) {
      event.preventDefault();
      rows[0]?.[0].click();
    }
  });
  automatic.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp") return;
    event.preventDefault();
    (rows.at(-1)?.[0] ?? search).focus();
  });
  list.addEventListener("focusin", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const previous = list.querySelector<HTMLButtonElement>('[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    event.target.tabIndex = 0;
  });
  list.addEventListener("keydown", (event) => {
    const current = document.activeElement as HTMLButtonElement;
    const y = rows.findIndex((row) => row.includes(current));
    if (y < 0) return;
    const x = rows[y].indexOf(current);
    let next: HTMLElement | undefined;
    if (event.key === "ArrowRight") next = rows[y][x + 1] ?? rows[y + 1]?.[0];
    else if (event.key === "ArrowLeft") next = rows[y][x - 1] ?? rows[y - 1]?.at(-1);
    else if (event.key === "ArrowDown") next = rows[y + 1]?.[x] ?? rows[y + 1]?.at(-1) ?? automatic;
    else if (event.key === "ArrowUp") next = rows[y - 1]?.[x] ?? rows[y - 1]?.at(-1) ?? search;
    else return;
    event.preventDefault();
    next?.focus();
  });

  render();
  const flyout = openFlyout(anchor, popover, () => anchor.setAttribute("aria-expanded", "false"));
  anchor.setAttribute("aria-expanded", "true");
  search.focus();
}
