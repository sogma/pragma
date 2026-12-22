import { el, replaceRows } from "./dom.ts";

interface ModelChoice {
  name: string;
  // The app's permanent Default has no selectable model ID.
  id?: string;
}

interface ModelListOptions {
  select(enabled: string[]): void;
  add?(id: string): void;
  search?(): void;
  loading?(): boolean;
}

export function wireProviderModelList(container: HTMLElement, search: HTMLInputElement, options: ModelListOptions) {
  const noMatch = el("p", "settings-intro");
  noMatch.hidden = true;
  noMatch.setAttribute("role", "status");
  container.after(noMatch);
  let pills: HTMLButtonElement[] = [];

  function filter() {
    const typed = search.value.trim();
    const needle = typed.toLowerCase();
    for (const pill of pills) {
      pill.hidden = !pill.textContent.toLowerCase().includes(needle) && !pill.value.toLowerCase().includes(needle);
    }
    container.hidden = !pills.some((pill) => !pill.hidden);
    noMatch.hidden = !container.hidden || !typed;
    noMatch.textContent = options.loading?.()
      ? "Loading…"
      : `No models match “${typed}”.${options.add ? " Press Enter to add it by id." : ""}`;
  }

  function render(models: ModelChoice[], enabled?: string[]) {
    pills = models.map(({ id, name }) => {
      const pill = el("button", "providers-model-pill");
      const label = el("span", "", name);
      label.dataset.tooltipOverflow = "";
      pill.append(label);
      pill.type = "button";
      pill.setAttribute("aria-pressed", String(id === undefined || !enabled || enabled.includes(id)));
      if (id === undefined) {
        pill.disabled = true;
        return pill;
      }
      pill.value = id;
      pill.dataset.settingsItem = id;
      if (name !== id) pill.dataset.tooltip = id;
      pill.addEventListener("click", () => {
        if (container.ariaBusy === "true") return;
        pill.setAttribute("aria-pressed", String(pill.getAttribute("aria-pressed") !== "true"));
        // Keep the catalog order even when the search hides some selected models.
        options.select(
          pills.filter((p) => !p.disabled && p.getAttribute("aria-pressed") === "true").map((p) => p.value),
        );
      });
      return pill;
    });
    filter();
    replaceRows(container, pills);
  }

  search.addEventListener("input", () => {
    if (search.value.trim()) options.search?.();
    filter();
  });
  // Enter selects an exact or sole match. Never submit the provider's
  // connection form or turn a partial match into a new model.
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const typed = search.value.trim();
    if (!typed || event.isComposing || container.ariaBusy === "true") return;
    const shown = pills.filter((pill) => !pill.hidden && !pill.disabled);
    const named =
      shown.find((pill) => pill.value === typed || pill.textContent === typed) ??
      (shown.length === 1 ? shown[0] : undefined);
    if (named) {
      if (named.getAttribute("aria-pressed") !== "true") named.click();
    } else if (!shown.length && !options.loading?.()) options.add?.(typed);
  });

  return { render, filter };
}
