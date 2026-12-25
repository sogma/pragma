/// <reference types="vite/client" />

import { must } from "../lib/dom.ts";
import { createModelPickerButton, DEFAULT_PICKERS, MODEL_KINDS } from "../lib/modelPicker.ts";
import { fieldRow, subpageHead } from "../lib/settingsParts.ts";
import { createSwitch } from "../lib/toggleRow.ts";

// One chunk on first open. Parse a category and its sibling subpages only
// when visited, so their controls can be wired together before navigation.
const pages = import.meta.glob<string>("./*.html", { query: "?raw", import: "default", eager: true });

export function addSettingsPage(root: HTMLElement, category: string): void {
  const markup = pages[`./${category}.html`];
  if (!markup) throw new Error(`Missing Settings page: ${category}`);
  const template = document.createElement("template");
  template.innerHTML = markup;
  const page = template.content;
  for (const section of page.querySelectorAll(".settings-subpage")) {
    const title = must<HTMLHeadingElement>("h3[data-back]", section);
    section.prepend(subpageHead(title, title.dataset.back).head);
  }
  for (const row of page.querySelectorAll<HTMLDivElement>("[data-switch]")) {
    const title = must<HTMLElement>(".field-row-title", row);
    const description = must<HTMLElement>(".field-row-description", row);
    const button = createSwitch(title.textContent, row.hasAttribute("data-checked"));
    button.id = row.dataset.switch ?? "";
    if (description.id) button.setAttribute("aria-describedby", description.id);
    fieldRow(title, description, button, row);
  }
  if (category === "models") {
    const card = must("#setting-default-models", page);
    for (const kind of MODEL_KINDS) {
      const button = createModelPickerButton("form-input settings-select settings-wide-picker", kind);
      button.id = DEFAULT_PICKERS[kind].id;
      card.append(fieldRow(DEFAULT_PICKERS[kind].role, undefined, button));
    }
  }
  root.append(page);
}
