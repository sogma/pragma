import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import {
  type ReferenceImage,
  type ReferenceNote,
  type ReferenceProperty,
  referenceSource,
} from "../../src/protocol/resolveReferencesNode.ts";
import type { FlowCapabilityDeclaration, FlowNodeInstance } from "../../src/protocol/types.ts";
import { countText, el } from "../lib/dom.ts";
import { appendSelectOptions, createSelectControl } from "./controls.ts";
import { type ClassPicker, isMissingFile } from "./pickers.ts";

interface ReferenceCardDeps {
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

  const preview = el("div", "flow-reference-preview nodrag");
  preview.hidden = true;
  picker.el.append(row, picker.detail, preview);
  void refresh();

  function show(outputs?: Record<string, PortValue | undefined>) {
    preview.replaceChildren();
    preview.hidden = true;
    const { prompt, references, notes } = outputs ?? {};
    if (prompt?.type === "prompt" && references?.type === "object" && notes?.type === "object") {
      const entities = notes.value as ReferenceNote[];
      const images = references.value as ReferenceImage[];
      const count = entities.length === 1 ? "1 entity" : `${entities.length} entities`;
      preview.append(el("div", "flow-config-label", `${count} · ${countText(images.length, "image")}`));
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
        for (const image of images) {
          if (image.note !== entity.path && image.note !== entity.state_path) continue;
          const picture = prompt.images[image.index - 1];
          const thumb = el("img");
          thumb.alt = image.caption || image.filename;
          thumb.src = `data:${picture.mediaType};base64,${picture.data}`;
          thumb.draggable = false;
          const frame = el("span", "flow-reference-picture");
          frame.dataset.tooltip = `${image.label} · ${image.filename}\n${image.caption}`.trim();
          frame.append(thumb, el("span", undefined, String(image.index)));
          preview.append(frame);
        }
      }
      preview.hidden = false;
    }
    deps.layoutChanged();
  }
  return { show };
}
