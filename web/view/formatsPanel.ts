// Settings → Editor → Formats: a row per registered format with a page of its
// own, and per page given for a text view that is no document type's format
// (an applet's Source mode), opening that page as a subpage. Whoever owns the page builds
// its content; this frames it as every Settings subpage is framed.
import { buildOpenRow, el, must } from "../lib/dom.ts";
import { settingsListMeta, subpageHead } from "../lib/settingsParts.ts";
import type { FormatRegistry, FormatSettings } from "../services/formats.ts";

export interface FormatsPanelDeps {
  formats: FormatRegistry;
  // Listed after the formats' pages, each as `format-<id>`.
  pages?: readonly { id: string; settings: FormatSettings }[];
  openSettingsSubpage: (id: string) => void;
}

export function wireFormatsPanel(root: HTMLElement, deps: FormatsPanelDeps): void {
  const list = must<HTMLElement>("#settings-format-list", root);
  const formatPages = deps.formats
    .list()
    .flatMap(({ documentType, format }) => (format.settings ? [{ id: documentType, settings: format.settings }] : []));
  for (const page of [...formatPages, ...(deps.pages ?? [])]) {
    const id = `format-${page.id}`;
    root.append(subpage(id, page.settings));
    const meta = settingsListMeta(page.settings.label, page.settings.detail);
    list.append(buildOpenRow(id, [meta], () => deps.openSettingsSubpage(id)));
  }
  // A Formats heading over no rows would list nothing.
  const group = list.closest<HTMLElement>(".settings-group");
  if (group) group.hidden = list.childElementCount === 0;
}

function subpage(id: string, settings: FormatSettings): HTMLElement {
  const { head } = subpageHead(el("h3", undefined, settings.label), "Formats");
  const section = el("section", "settings-subpage");
  section.dataset.settingsSubpage = id;
  section.dataset.settingsParent = "editor";
  section.hidden = true;
  section.append(head, settings.page());
  return section;
}
