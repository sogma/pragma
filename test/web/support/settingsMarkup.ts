import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { must } from "../../../web/lib/dom.ts";
import { addSettingsPage } from "../../../web/settings/markup.ts";

const html = readFileSync(new NodeURL("../../../web/index.html", import.meta.url), "utf8");
const doc = new DOMParser().parseFromString(html, "text/html");

export function settingsShell() {
  return {
    panel: must<HTMLElement>("#settings-panel", doc).cloneNode(true) as HTMLElement,
    railButton: must<HTMLElement>("#rail-settings", doc).cloneNode(true) as HTMLElement,
  };
}

export function settingsPage(category: string) {
  const root = document.createElement("div");
  root.id = "settings-body";
  addSettingsPage(root, category);
  return root;
}

export function settingsMarkup() {
  const elements = settingsShell();
  const root = must<HTMLElement>("#settings-body", elements.panel);
  for (const item of elements.panel.querySelectorAll<HTMLElement>(".settings-nav-item")) {
    addSettingsPage(root, item.dataset.settingsCategory ?? "");
  }
  return elements;
}

export function chatMarkup() {
  return { thread: must<HTMLElement>("#right-sidebar-chat", doc).cloneNode(true) as HTMLElement };
}
