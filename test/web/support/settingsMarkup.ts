import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { must } from "../../../web/lib/dom.ts";

const html = readFileSync(new NodeURL("../../../web/index.html", import.meta.url), "utf8");
const doc = new DOMParser().parseFromString(html, "text/html");

export function settingsMarkup() {
  return {
    panel: must<HTMLElement>("#settings-panel", doc).cloneNode(true) as HTMLElement,
    railButton: must<HTMLElement>("#rail-settings", doc).cloneNode(true) as HTMLElement,
  };
}

export function chatMarkup() {
  return {
    thread: must<HTMLElement>("#right-sidebar-chat", doc).cloneNode(true) as HTMLElement,
    models: must<HTMLElement>('.settings-category[data-settings-category="models"]', doc).cloneNode(
      true,
    ) as HTMLElement,
  };
}
