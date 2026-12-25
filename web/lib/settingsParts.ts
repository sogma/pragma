import { el } from "./dom.ts";

function fieldLine(className: string, content: string | HTMLElement): HTMLElement {
  if (typeof content === "string") return el("div", className, content);
  content.classList.add(className);
  return content;
}

export function fieldRow(
  title: string | HTMLElement,
  description?: string | HTMLElement,
  control?: HTMLElement,
  row = el("div"),
): HTMLDivElement {
  const text = el("div", "field-row-text");
  text.append(fieldLine("field-row-title", title));
  if (description !== undefined) text.append(fieldLine("field-row-description", description));
  row.classList.add("field-row");
  row.replaceChildren(text);
  if (control) row.append(control);
  return row;
}

export function settingsGroup(
  rows: HTMLElement[],
  options: { title?: string; note?: HTMLElement; cardClass?: string } = {},
): HTMLDivElement {
  const group = el("div", "settings-group");
  if (options.title !== undefined) group.append(el("h3", "section-label settings-group-title", options.title));
  const card = el("div", "settings-card");
  if (options.cardClass) card.classList.add(options.cardClass);
  card.append(...rows);
  group.append(card);
  if (options.note) group.append(options.note);
  return group;
}

export function settingsListMeta(name: string, detail?: string): HTMLSpanElement {
  const meta = el("span", "settings-list-row-meta");
  meta.append(el("span", "settings-row-name", name));
  if (detail !== undefined) meta.append(el("span", "settings-row-sub", detail));
  return meta;
}

export function subpageHead(title: HTMLHeadingElement, parent?: string) {
  const back = el("button", "flat-button section-label settings-subpage-back");
  back.type = "button";
  if (parent) back.setAttribute("aria-label", `Back to ${parent}`);
  const icon = el("span", "settings-subpage-back-icon");
  icon.setAttribute("aria-hidden", "true");
  back.append(icon, parent ?? "Back");
  title.classList.add("ellipsis", "settings-subpage-title");
  const head = el("div", "settings-subpage-head");
  head.append(back, title);
  return { head, back };
}
