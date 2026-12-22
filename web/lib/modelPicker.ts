// A model picker: a picker naming a model by its provider's mark and its own
// name, and the searchable menu it opens, grouped by provider. The chat
// composer, Settings and a Flow's model fields each draw one.
import type { EffortLevel, GroupedModelOption, ModelProviderSummary } from "../core/apiClient.ts";
import type { ContextMenuService, MenuItem, MenuSlider } from "../services/menus.ts";
import { EFFORT_LABEL, effortName } from "./effort.ts";
import { createPickerButton, setPickerName, togglePickerMenu } from "./picker.ts";
import { providerLabel } from "./providerLabel.ts";
import { goToSettingsLabel } from "./settingLink.ts";

export type ModelKind = "text" | "image" | "video";

export interface ModelList {
  models: GroupedModelOption[];
  providers: ModelProviderSummary[];
  // Servers whose list couldn't be read, and why.
  failures?: { server: string; message: string }[];
}

// A chat default can follow the text default. Other pickers follow their
// own kind, which the menu already names.
const DEFAULT_ROW = "Default";
const DEFAULT_NAMES: Record<ModelKind, string> = {
  text: "Default model",
  image: "Default image model",
  video: "Default video model",
};

// What a default reads as when there is none, on Settings' buttons and rows.
export const NONE_LABEL = "None";

// Only the label truncates. A long model name in the trailing
// detail would push the word “Default” and the check out of view.
export function connectionDefaultLabel(name?: string): string {
  return name ? `${DEFAULT_ROW} (${name})` : DEFAULT_ROW;
}

// ACP model IDs belong to one connection. They can contain slashes and must
// never be interpreted as built-in provider/model references.
interface ModelConnection {
  id: string;
  label: string;
  vendor: string;
  connection: "acp";
  detail: string;
  tooltip: string;
  disconnected?: boolean;
  defaultName?: string;
  models?: { id: string; name: string; unavailable?: boolean }[];
  checked(model?: string): boolean;
  run(model?: string): void;
}

// What one picker's menu holds beyond the list.
export interface ModelMenu {
  // A blank ref follows the default. A connection owns its own checkmark.
  stored: string | undefined;
  pick(ref: string): void;
  // Re-selecting a missing chat default must not turn it into a scope pick.
  disableUnlisted?: boolean;
  connections?: ModelConnection[];
  // The row that picks "" to follow the default, `fallback`.
  defaultRow?: { fallback: string; label?: string };
  // Settings' defaults: the row that picks none, after which every call must
  // name its own model.
  noneRow?: boolean;
  // A shortcut to AI Models, or a specific setup action on this surface.
  settingsRow?: boolean | MenuItem;
  // What the menu says with no rows at all.
  empty?: string;
  // Pinned under the list: the effort, for a model that takes levels.
  slider?: MenuSlider;
}

/**
 * A model menu: the default's row or the none row where there is one, each
 * provider's models under a heading wearing its mark, then the way to
 * Settings where there is one. A query keeps the models whose name or
 * provider holds it; a stored model no provider lists stays as a flagged row.
 */
export function modelMenuItems(list: ModelList, menu: ModelMenu, query = ""): MenuItem[] {
  const needle = query.trim().toLowerCase();
  const matches = (...texts: string[]) => texts.some((text) => text.toLowerCase().includes(needle));
  const pick = (label: string, ref: string, extra: Partial<MenuItem>): MenuItem => ({
    label,
    run: () => menu.pick(ref),
    checked: () => menu.stored === ref,
    ...extra,
  });
  const heading = (provider: ModelProviderSummary | ModelConnection): MenuItem => ({
    ...providerLabel(provider.label, provider.connection),
    icon: true,
    group: provider.id,
    data: { vendor: provider.vendor ?? "" },
  });
  const items: MenuItem[] = [];
  if (menu.defaultRow) {
    const { fallback, label = DEFAULT_ROW } = menu.defaultRow;
    const detail = list.models.find((model) => model.id === fallback)?.model ?? (fallback || NONE_LABEL);
    if (matches(label)) items.push(pick(label, "", { group: "default", detail }));
  }
  // Offered once there is something to choose between: with no models and
  // nothing stored, the menu's `empty` line says how to get one instead.
  if (menu.noneRow && (list.models.length > 0 || menu.stored !== "") && matches(NONE_LABEL)) {
    items.push(pick(NONE_LABEL, "", { group: "none" }));
  }
  for (const provider of menu.connections ?? []) {
    const title = heading(provider);
    const { detail, tooltip, defaultName, disconnected } = provider;
    const all = matches(provider.label, title.pill ?? "", detail, tooltip);
    const label = connectionDefaultLabel(defaultName);
    const showDefault = (!disconnected || provider.checked()) && (all || matches(label));
    const models = provider.models?.filter(({ name, id }) => all || matches(name, id)) ?? [];
    if (!showDefault && !models.length) continue;
    items.push(title);
    const row = { icon: true, group: provider.id };
    if (showDefault) {
      items.push({
        ...row,
        label: disconnected ? `${label} (unavailable)` : label,
        detail: defaultName ? undefined : detail,
        tooltip: `${tooltip} · ${label}`,
        checked: () => provider.checked(),
        disabled: () => !!disconnected,
        run: () => {
          if (!disconnected) provider.run();
        },
      });
    }
    for (const { id, name, unavailable } of models) {
      items.push({
        ...row,
        label: unavailable ? `${name} (unavailable)` : name,
        tooltip: `${tooltip} · ${id}`,
        checked: () => provider.checked(id),
        disabled: () => !!unavailable,
        run: () => {
          if (!unavailable) provider.run(id);
        },
      });
    }
  }
  for (const provider of list.providers) {
    const title = heading(provider);
    const models = list.models.filter(
      (model) => model.provider === provider.id && matches(model.model, provider.label, title.pill ?? ""),
    );
    if (models.length === 0) continue;
    items.push(title);
    for (const model of models) items.push(pick(model.model, model.id, { icon: true, group: provider.id }));
  }
  // A server whose list couldn't be read says so under its heading, the
  // reason on hover, rather than its models going missing without a word.
  for (const failure of needle ? [] : (list.failures ?? [])) {
    const provider = list.providers.find((entry) => entry.id === failure.server);
    items.push(heading(provider ?? { id: failure.server, label: failure.server }), {
      label: "Couldn't list its models",
      icon: true,
      group: failure.server,
      className: "model-menu-note",
      data: { tooltip: failure.message },
    });
  }
  if (menu.stored && !list.models.some((model) => model.id === menu.stored) && matches(menu.stored)) {
    items.push(
      pick(`${menu.stored} (not configured)`, menu.stored, {
        group: "unlisted",
        ...(menu.disableUnlisted && { disabled: () => true, run: () => {} }),
      }),
    );
  }
  if (menu.settingsRow && !needle) {
    const action =
      menu.settingsRow === true
        ? { command: "settings.open", arg: "models", label: goToSettingsLabel("models") }
        : menu.settingsRow;
    items.push({ ...action, group: "settings" });
  }
  return items;
}

/** A model's own name, as its picker names it: its list's, else the ref's
 * part after the provider. */
export function modelNameOf(ref: string, list: ModelList | undefined): string {
  return list?.models.find((entry) => entry.id === ref)?.model ?? ref.slice(ref.indexOf("/") + 1);
}

/** A model by its provider's label and its own name, "Provider · Model":
 * the ref's provider id stands in for a provider the list doesn't name. */
export function providerAndModelOf(ref: string, list: ModelList | undefined): string {
  const slash = ref.indexOf("/");
  const id = list?.models.find((entry) => entry.id === ref)?.provider ?? (slash > 0 ? ref.slice(0, slash) : "");
  const provider = list?.providers.find((each) => each.id === id)?.label ?? id;
  const model = modelNameOf(ref, list);
  return provider ? `${provider} · ${model}` : model;
}

export interface PickerText {
  // Its accessible name, ahead of the model's: "Chat model".
  role: string;
  // What it reads with no model to name.
  none: string;
  // Set while the ref named is only the kind's default, followed.
  follows?: ModelKind;
  // The effort the model runs at, named after it on a button with the slot
  // for it; absent at the model's own default.
  effort?: EffortLevel;
}

/**
 * Names `ref` on a picker button: its model's own name and its provider's
 * mark. A ref no provider lists is flagged, but only once `list` has
 * arrived, before which the two can't be told apart. A blank ref names
 * nothing until then either: the default it follows comes with the list.
 */
export function renderModelPicker(
  button: HTMLButtonElement,
  ref: string,
  list: ModelList | undefined,
  text: PickerText,
): void {
  const model = list?.models.find((entry) => entry.id === ref);
  const provider = model && list?.providers.find((entry) => entry.id === model.provider);
  const unlisted = list !== undefined && ref !== "" && !model;
  const name = ref ? modelNameOf(ref, list) : list ? text.none : "";
  const label = model?.label ?? (unlisted ? `${ref} (not configured)` : ref);
  renderModelLabel(button, {
    name,
    role: text.role,
    effort: text.effort,
    vendor: provider || unlisted ? (provider?.vendor ?? "") : undefined,
    tooltip: label && text.follows ? `${DEFAULT_NAMES[text.follows]}: ${label}` : label,
    unlisted,
  });
}

export function renderModelLabel(
  button: HTMLButtonElement,
  text: { name: string; role: string; vendor?: string; tooltip?: string; effort?: EffortLevel; unlisted?: boolean },
): void {
  const { name } = text;
  setPickerName(button, name);
  const effort = text.effort && effortName(text.effort);
  const effortSlot = button.querySelector<HTMLElement>(".model-picker-effort");
  if (effortSlot) {
    effortSlot.textContent = effort ? `· ${effort}` : "";
    effortSlot.hidden = !effort;
  }
  const effortNote = effort ? `, ${EFFORT_LABEL} ${effort}` : "";
  button.setAttribute("aria-label", name ? `${text.role}: ${name}${effortNote}` : text.role);
  button.classList.toggle("unconfigured", !!text.unlisted);
  if (text.vendor !== undefined) button.dataset.vendor = text.vendor;
  else delete button.dataset.vendor;
  if (text.tooltip) button.dataset.tooltip = text.tooltip;
  else delete button.dataset.tooltip;
}

/** Opens `menu` under `button`, or closes it when it is open there already. */
export function toggleModelMenu(
  contextMenu: ContextMenuService,
  button: HTMLElement,
  list: ModelList,
  menu: ModelMenu,
  options: { ariaLabel: string; align?: "start" | "end" },
): void {
  togglePickerMenu(contextMenu, button, {
    items: (query) => modelMenuItems(list, menu, query),
    search: "Search models…",
    ariaLabel: options.ariaLabel,
    align: options.align,
    className: "model-menu",
    empty: menu.empty,
    slider: menu.slider,
  });
}

// A model picker built in code, for a surface with no markup of its own to
// find one in; the chat's and Settings' are in index.html.
export function createModelPickerButton(className: string): HTMLButtonElement {
  const button = createPickerButton(className ? `model-picker ${className}` : "model-picker");
  const mark = document.createElement("span");
  mark.className = "provider-mark";
  mark.setAttribute("aria-hidden", "true");
  button.prepend(mark);
  const effort = document.createElement("span");
  effort.className = "model-picker-effort";
  effort.hidden = true;
  button.querySelector(".picker-name")?.after(effort);
  return button;
}
