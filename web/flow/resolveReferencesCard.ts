import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import {
  type MediaReference,
  type ReferenceNote,
  type ReferenceProperty,
  referenceSource,
} from "../../src/protocol/resolveReferencesNode.ts";
import type { FlowCapabilityDeclaration, FlowNodeInstance } from "../../src/protocol/types.ts";
import { countText, el } from "../lib/dom.ts";
import { appendSelectOptions, createSelectControl } from "./controls.ts";
import { type ClassPicker, isMissingFile } from "./pickers.ts";

interface ReferenceCardDeps {
  rows: ReadonlyMap<string, HTMLElement>;
  wired(port: string): boolean;
  previewResult(path: string): void;
  ensureCapability(capability: FlowCapabilityDeclaration): Promise<boolean>;
  properties(node: string): Promise<ReferenceProperty[]>;
  pinsChanged(retyped?: string): void;
  layoutChanged(): void;
}

export function createReferenceCard(node: FlowNodeInstance, picker: ClassPicker, deps: ReferenceCardDeps) {
  const source = referenceSource(node.config);
  const stored = typeof node.config.stateBy === "string" ? node.config.stateBy : "";
  const row = el("label", "flow-config-field flow-reference-state");
  let properties: ReferenceProperty[] = [];
  const select = createSelectControl("", [], (key) => {
    if (key === stored) return;
    const previousType = node.config.atType ?? "number";
    if (key) {
      node.config.stateBy = key;
      node.config.atType = properties.find((field) => field.key === key)?.type ?? "number";
    } else {
      delete node.config.stateBy;
      delete node.config.atType;
      if (node.exposed?.includes("at")) node.exposed = node.exposed.filter((id) => id !== "at");
    }
    delete node.config.at;
    deps.pinsChanged(stored && key && previousType !== node.config.atType ? "at" : undefined);
  });
  select.setAttribute("aria-label", "State by");
  row.append(el("span", "flow-config-label", "State by"), select);

  function fill() {
    const choices = properties.map(({ key, label }) => ({ value: key, label }));
    if (stored && !choices.some((option) => option.value === stored)) choices.push({ value: stored, label: stored });
    select.replaceChildren();
    appendSelectOptions(select, [{ value: "", label: "None" }, ...choices]);
    select.value = stored;
    select.disabled = choices.length === 0;
  }
  fill();
  async function refresh() {
    try {
      if (!source || !(await deps.ensureCapability(source))) return;
      properties = await deps.properties(node.id);
      fill();
      if (!properties.length) picker.setDetail("No numeric or date properties found");
    } catch (error) {
      if (isMissingFile(error)) picker.setMissing(error.message);
      else picker.setDetail("Couldn't read the source properties");
    }
  }

  const content = el("div", "flow-reference-content");
  picker.el.append(row, picker.detail);
  const inputs = el("div", "flow-node-inputs");
  const cutoff = deps.rows.get("at");
  if (cutoff) inputs.append(cutoff);

  const line = el("div", "flow-model-settings-line flow-reference-format");
  const toggle = el("button", "flow-model-settings-toggle nodrag");
  toggle.type = "button";
  const chevron = el("span", "disclosure");
  chevron.setAttribute("aria-hidden", "true");
  toggle.append(chevron, el("span", "flow-model-settings-label", "Formatting"));
  line.append(toggle);
  inputs.append(line);
  const templates = ["template", "reference_template"];
  for (const id of templates) {
    const pin = deps.rows.get(id);
    if (pin) inputs.append(pin);
  }
  let expanded = false;
  function syncFormatting(measure = true) {
    // A wire always needs its own visible endpoint, even when folded.
    const wired = templates.every(deps.wired);
    toggle.disabled = wired;
    chevron.hidden = wired;
    toggle.setAttribute("aria-expanded", String(expanded || wired));
    let changed = false;
    for (const id of templates) {
      const pin = deps.rows.get(id);
      if (!pin) continue;
      const hidden = !expanded && !deps.wired(id);
      if (pin.hidden !== hidden) changed = true;
      pin.hidden = hidden;
    }
    if (measure && changed) deps.layoutChanged();
  }
  syncFormatting(false);
  toggle.addEventListener("click", () => {
    expanded = !expanded;
    syncFormatting();
  });

  const preview = el("div", "flow-reference-preview nodrag");
  preview.hidden = true;
  const outputs = el("div", "flow-node-outputs");
  for (const id of ["references", "notes"]) {
    const pin = deps.rows.get(id);
    if (pin) outputs.append(pin);
  }
  content.append(picker.el, inputs, preview, outputs);
  void refresh();

  function show(outputs?: Record<string, PortValue | undefined>) {
    preview.replaceChildren();
    preview.hidden = true;
    const { prompt, references, notes } = outputs ?? {};
    if (prompt?.type === "prompt" && references?.type === "object" && notes?.type === "object") {
      const entities = notes.value as ReferenceNote[];
      const items = references.value as MediaReference[];
      const count = entities.length === 1 ? "1 entity" : `${entities.length} entities`;
      preview.append(el("div", "flow-config-label", `${count} · ${countText(items.length, "reference")}`));
      for (const entity of entities) {
        const group = el("div", "flow-reference-entity");
        const name = el("strong", undefined, entity.name);
        name.dataset.tooltip = entity.path;
        group.append(name);
        if (entity.state_path) {
          const property = properties.find((field) => field.key === stored)?.label ?? stored;
          const state = el("span", "flow-config-label", `${property} ${entity.state}`);
          state.dataset.tooltip = entity.state_path;
          group.append(state);
        }
        preview.append(group);
        for (const item of items) {
          if (item.note !== entity.path && item.note !== entity.state_path) continue;
          const frame = el("button", "flow-reference-picture");
          frame.type = "button";
          frame.dataset.tooltip = `${item.label} · ${item.filename}\n${item.caption}`.trim();
          frame.setAttribute("aria-label", `Preview ${item.label} · ${item.caption || item.filename}`);
          frame.addEventListener("click", () => deps.previewResult(item.path.replace(/^\//, "")));
          if (item.type === "image") {
            const picture = prompt.images[item.index - 1];
            const thumb = el("img");
            thumb.alt = item.caption || item.filename;
            thumb.src = `data:${picture.mediaType};base64,${picture.data}`;
            thumb.draggable = false;
            frame.append(thumb);
          } else {
            frame.append(el("span", `flow-reference-icon ${item.type}`));
          }
          frame.append(el("span", "flow-reference-index", String(item.index)));
          preview.append(frame);
        }
      }
      preview.hidden = false;
    }
    deps.layoutChanged();
  }
  return { el: content, show, syncFormatting };
}
