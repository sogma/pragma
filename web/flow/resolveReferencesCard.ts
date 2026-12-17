import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import { type ClassQueryFields, classQueryOf } from "../../src/protocol/loadClassNode.ts";
import {
  DEFAULT_CHILD_LIMIT,
  type MediaReference,
  type ReferenceNote,
  referenceChildLabel,
  referenceSource,
} from "../../src/protocol/resolveReferencesNode.ts";
import type { FlowCapabilityDeclaration, FlowNodeInstance } from "../../src/protocol/types.ts";
import { iconButton, textButton } from "../lib/classFilterLines.ts";
import { countText, el } from "../lib/dom.ts";
import { createQueryControls, type QueryControlDeps } from "./loadClassCard.ts";
import { type ClassPicker, isMissingFile } from "./pickers.ts";

interface ReferenceCardDeps extends QueryControlDeps {
  pins: ReadonlyMap<string, { row: HTMLElement }>;
  previewResult(path: string): void;
  ensureCapability(capability: FlowCapabilityDeclaration): Promise<boolean>;
  fields(node: string): Promise<ClassQueryFields | undefined>;
}

function childControls(node: FlowNodeInstance, picker: ClassPicker, deps: ReferenceCardDeps): HTMLElement {
  const query = createQueryControls(node, deps, {
    hint: "Filters apply to each entity's child notes.",
    unsorted: "Source order",
    defaultLimit: DEFAULT_CHILD_LIMIT,
  });
  const header = el("div", "flow-reference-children");
  const remove = iconButton("Stop including child notes", "x");
  remove.classList.add("nodrag");
  remove.addEventListener("click", () => {
    for (const key of ["includeChildren", "filters", "sortBy", "sortOrder", "limit"]) delete node.config[key];
    deps.pinsChanged();
  });
  header.append(el("span", "flow-config-label", "Child notes per entity"), remove);
  query.el.prepend(header);

  async function refresh() {
    const source = referenceSource(node.config);
    try {
      if (!source || !(await deps.ensureCapability(source))) return;
      const fields = await deps.fields(node.id);
      if (fields) query.setFields(fields);
    } catch (error) {
      if (isMissingFile(error)) picker.setMissing(error.message);
      else picker.setDetail("Couldn't read the source properties");
    }
  }

  void refresh();
  return query.el;
}

export function createReferenceCard(node: FlowNodeInstance, picker: ClassPicker, deps: ReferenceCardDeps) {
  const content = el("div", "flow-reference-content");
  picker.el.append(picker.detail);
  content.append(picker.el);
  const includeChildren = node.config.includeChildren === true;
  if (includeChildren) {
    content.append(childControls(node, picker, deps));
  } else {
    const add = textButton("+ Include child notes", "class-popover-add nodrag");
    add.addEventListener("click", () => {
      node.config.includeChildren = true;
      node.config.limit = DEFAULT_CHILD_LIMIT;
      deps.pinsChanged();
    });
    picker.el.append(add);
  }

  const inputs = el("div", "flow-node-inputs");
  for (const id of ["template", "format"]) {
    const pin = deps.pins.get(id);
    if (pin) inputs.append(pin.row);
  }
  const body = el("div", "flow-node-body");
  body.append(inputs);

  const preview = el("div", "flow-reference-preview nodrag");
  preview.hidden = true;
  content.append(body, preview);

  function show(outputs?: Record<string, PortValue | undefined>) {
    preview.replaceChildren();
    preview.hidden = true;
    const { prompt, media, notes } = outputs ?? {};
    if (prompt?.type === "prompt" && media?.type === "object" && notes?.type === "object") {
      const entities = notes.value as ReferenceNote[];
      const items = media.value as MediaReference[];
      const byNote = Map.groupBy(items, (item) => item.note);
      const count = entities.length === 1 ? "1 entity" : `${entities.length} entities`;
      preview.append(el("div", "flow-config-label", `${count} · ${countText(items.length, "media file")}`));
      const appendMedia = (container: HTMLElement, path: string) => {
        for (const item of byNote.get(path) ?? []) {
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
          container.append(frame);
        }
      };
      const { sort } = classQueryOf(node.config);
      for (const entity of entities) {
        const group = el("div", "flow-reference-entity");
        const name = el("strong", undefined, entity.name);
        name.dataset.tooltip = entity.path;
        group.append(name);
        appendMedia(group, entity.path);
        if (includeChildren && !entity.children.length) {
          group.append(el("div", "flow-reference-child flow-config-label", "No matching child notes"));
        }
        for (const child of entity.children) {
          const row = el("div", "flow-reference-child");
          const label = el("div", "flow-config-label", referenceChildLabel(child, sort));
          label.dataset.tooltip = child.path;
          row.append(label);
          appendMedia(row, child.path);
          group.append(row);
        }
        preview.append(group);
      }
      preview.hidden = false;
    }
    deps.layoutChanged();
  }
  return { el: content, show };
}
