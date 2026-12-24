// Settings › Appearance › Rail: a switch for each app, whether it stays on
// the rail with none of its documents on screen. Its rows are the registry's
// apps, so a new app is listed by registering.
import { el } from "../lib/dom.ts";
import { toggleSettingRow } from "../lib/toggleRow.ts";
import type { RegisteredApp } from "../services/sidebarViews.ts";

export function wireRailSettings(card: HTMLElement, apps: readonly RegisteredApp[]): void {
  card.replaceChildren(
    ...apps.map(({ icon, label, app }) => {
      const name = el("span", "settings-app-name");
      const glyph = el("span", "settings-app-icon");
      glyph.setAttribute("aria-hidden", "true");
      glyph.innerHTML = icon;
      name.append(glyph, label);
      return toggleSettingRow({
        title: `${label} on the rail`,
        shownTitle: name,
        description: app.description,
        setting: app.always,
      });
    }),
  );
}
