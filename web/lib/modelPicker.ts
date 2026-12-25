// A model picker: a picker naming a model by its provider's mark and its own
// name, and the searchable menu it opens, grouped by provider. The chat
// composer, Settings and a Flow's model fields each draw one.
import type { EffortLevel, GroupedModelOption, ModelProviderSummary } from "../core/apiClient.ts";
import type { MenuItem, MenuSlider } from "../services/menus.ts";
import { el } from "./dom.ts";
import { EFFORT_LABEL, effortName } from "./effort.ts";
import { makePicker, type PickerMenus, setPickerName, togglePickerMenu } from "./picker.ts";
import { providerLabel } from "./providerLabel.ts";
import { goToSettingsLabel } from "./settingLink.ts";

export const MODEL_KINDS = ["text", "image", "video"] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

// Settings' defaults: each one's button, what it is called, and what its menu
// says with nothing to pick.
export const DEFAULT_PICKERS: Record<ModelKind, { id: string; role: string; empty: string }> = {
  text: {
    id: "setting-default-model",
    role: "Default text model",
    empty: "Add a provider to choose a text model.",
  },
  image: {
    id: "setting-default-image-model",
    role: "Default image model",
    empty: "Add an image provider here or connect an image server in Tools & Skills.",
  },
  video: {
    id: "setting-default-video-model",
    role: "Default video model",
    empty: "Add a video provider here or connect a video server in Tools & Skills.",
  },
};

export interface ModelList {
  models: GroupedModelOption[];
  providers: ModelProviderSummary[];
  // Servers whose list couldn't be read, and why.
  failures?: { server: string; message: string }[];
}

const DEFAULT_ROW = "Default";
const DEFAULT_NAMES: Record<ModelKind, string> = {
  text: "Default model",
  image: "Default image model",
  video: "Default video model",
};

// What a default reads as when there is none, on Settings' buttons and rows.
export const NONE_LABEL = "None";

// What a picker reads while a call would be refused for want of a model.
export const CHOOSE_MODEL = "Choose model";

// Only the label truncates. A long model name in the trailing
// detail would push the word “Default” and the check out of view.
export function namedDefaultLabel(name: string): string {
  return `${DEFAULT_ROW} (${name})`;
}

// ACP model IDs belong to one connection. They can contain slashes and must
// never be interpreted as built-in provider/model references.
interface ModelConnection {
  id: string;
  label: string;
  vendor: string;
  connection: "acp";
  tooltip: string;
  // A row with no ID picks the connection itself, which offers no choice.
  models: { id?: string; name: string; detail?: string; unavailable?: boolean }[];
  // Set when its list didn't load: what to do about it.
  failure?: string;
  checked(model?: string): boolean;
  run(model?: string): void;
}

// What one picker's menu holds beyond the list.
export interface ModelMenu {
  // A blank ref follows the default. A connection owns its own checkmark.
  stored: string | undefined;
  pick(ref: string): void;
  // A missing model stays visible but cannot be reselected.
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
  // A list that couldn't be read says so under its heading, the reason on
  // hover, rather than its models going missing without a word.
  const failed = (group: string, reason: string): MenuItem => ({
    label: "Couldn't list its models",
    icon: true,
    group,
    className: "model-menu-note",
    data: { tooltip: reason },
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
    const { tooltip, failure } = provider;
    const all = matches(provider.label, title.pill ?? "", tooltip);
    const models = provider.models.filter(({ name, id = "" }) => all || matches(name, id));
    const note = needle ? undefined : failure;
    if (!models.length && !note) continue;
    items.push(title);
    if (note) items.push(failed(provider.id, note));
    for (const { id, name, detail, unavailable } of models) {
      items.push({
        icon: true,
        group: provider.id,
        label: unavailable ? `${name} (unavailable)` : name,
        detail,
        tooltip: id ? `${tooltip} · ${id}` : tooltip,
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
  for (const { server, message } of needle ? [] : (list.failures ?? [])) {
    const provider = list.providers.find((entry) => entry.id === server);
    items.push(heading(provider ?? { id: server, label: server }), failed(server, message));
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
  contextMenu: PickerMenus,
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

export function makeModelPicker(button: HTMLButtonElement, kind: ModelKind): void {
  const name = makePicker(button);
  button.classList.add("model-picker");
  const mark = el("span", "provider-mark");
  mark.setAttribute("aria-hidden", "true");
  button.prepend(mark);
  if (kind === "text") {
    const effort = el("span", "model-picker-effort");
    effort.hidden = true;
    name.after(effort);
  }
}

export function createModelPickerButton(className: string, kind: ModelKind = "text"): HTMLButtonElement {
  const button = el("button");
  makeModelPicker(button, kind);
  if (className) button.className += ` ${className}`;
  return button;
}
