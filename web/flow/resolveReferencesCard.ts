// A Resolve References card, one section per step: what the text itself
// attaches, the entities it names, then their variants. Each section shows
// the media its step found on the last run.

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
import { countText, el } from "../lib/dom.ts";
import { createSwitch } from "../lib/toggleRow.ts";
import { createQueryControls, type QueryControlDeps } from "./loadClassCard.ts";
import { createMediaThumb } from "./mediaThumb.ts";
import { type ClassPicker, isMissingFile } from "./pickers.ts";

interface ReferenceCardDeps extends QueryControlDeps {
  pins: ReadonlyMap<string, { row: HTMLElement }>;
  previewResult(path: string): void;
  ensureCapability(capability: FlowCapabilityDeclaration): Promise<boolean>;
  fields(node: string): Promise<ClassQueryFields | undefined>;
}

/** Where a step's media show, or the line saying why it found none. Out of
 * the layout while it holds nothing. */
function createFound(className = "") {
  const box = el("div", `flow-reference-found ${className}`.trim());
  box.hidden = true;
  return {
    el: box,
    show(thumbs: readonly HTMLElement[], none = ""): void {
      box.classList.toggle("is-empty", thumbs.length === 0);
      box.replaceChildren(...(thumbs.length ? thumbs : [none]));
      box.hidden = thumbs.length === 0 && !none;
    },
  };
}

function section(title: string, ...controls: HTMLElement[]): HTMLElement {
  const box = el("div", "flow-reference-section");
  const heading = el("div", "flow-reference-heading");
  heading.append(el("span", undefined, title), ...controls);
  box.append(heading);
  return box;
}

function variantControls(node: FlowNodeInstance, picker: ClassPicker, deps: ReferenceCardDeps): HTMLElement {
  const query = createQueryControls(node, deps, {
    hint: "Filters choose from the notes and media in each entity's folder.",
    unsorted: "Source order",
    defaultLimit: DEFAULT_CHILD_LIMIT,
    limitUnit: "per entity",
  });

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
  const hasSource = referenceSource(node.config) !== undefined;
  const hasVariants = node.config.includeChildren === true;

  const inText = createFound("flow-reference-in-text");
  deps.pins.get("text")?.row.after(inText.el);

  const inEntities = createFound();
  const entities = section("Entities");
  entities.append(picker.el, picker.detail, inEntities.el);

  // Off keeps the filters, sort and limit for when it is on again. Left on
  // with the entities cleared, it still shows them: their pins may be wired.
  const toggle = createSwitch("Variants", hasVariants, (on) => {
    if (on) {
      node.config.includeChildren = true;
      node.config.limit ??= DEFAULT_CHILD_LIMIT;
    } else delete node.config.includeChildren;
    deps.pinsChanged();
  });
  toggle.classList.add("nodrag");
  toggle.disabled = !hasSource && !hasVariants;
  const inVariants = createFound();
  const variants = section("Variants", toggle);
  if (hasVariants) variants.append(variantControls(node, picker, deps), inVariants.el);

  const inputs = el("div", "flow-node-inputs");
  for (const id of ["template", "format"]) {
    const pin = deps.pins.get(id);
    if (pin) inputs.append(pin.row);
  }
  const body = el("div", "flow-node-body");
  body.append(inputs);

  const summary = el("div", "flow-reference-summary");
  summary.hidden = true;
  content.append(entities, variants, body, summary);

  function show(outputs?: Record<string, PortValue | undefined>) {
    for (const found of [inText, inEntities, inVariants]) found.show([]);
    summary.hidden = true;
    const { prompt, media, notes } = outputs ?? {};
    if (prompt?.type === "prompt" && media?.type === "object" && notes?.type === "object") {
      const named = notes.value as ReferenceNote[];
      const items = media.value as MediaReference[];
      const { sort } = classQueryOf(node.config);
      const places = new Map<string, string>();
      const chosen = new Set<string>();
      for (const entity of named) {
        places.set(entity.path, entity.name);
        for (const child of entity.children) {
          chosen.add(child.path);
          places.set(child.path, `${entity.name} › ${referenceChildLabel(child, sort)}`);
        }
      }
      const thumb = (item: MediaReference): HTMLElement => {
        const picture = item.type === "image" ? prompt.images[item.index - 1] : undefined;
        const frame = createMediaThumb({
          kind: item.type,
          index: item.index,
          src: picture && `data:${picture.mediaType};base64,${picture.data}`,
          name: item.caption || item.filename,
          open: () => deps.previewResult(item.path.replace(/^\//, "")),
        });
        frame.dataset.tooltip = [`${item.label} · ${item.filename}`, places.get(item.note), item.caption]
          .filter(Boolean)
          .join("\n");
        return frame;
      };
      inText.show(items.filter((item) => !item.note).map(thumb));
      inEntities.show(
        items.filter((item) => item.note && !chosen.has(item.note)).map(thumb),
        hasSource && !named.length ? "No name in the text matches" : "",
      );
      const none = chosen.size ? "No new media in the files that match" : "No file in an entity’s folder matches";
      inVariants.show(items.filter((item) => chosen.has(item.note)).map(thumb), named.length ? none : "");
      const counts = [countText(items.length, "media file")];
      if (hasSource && hasVariants) counts.unshift(countText(chosen.size, "variant"));
      if (hasSource) counts.unshift(named.length === 1 ? "1 entity" : `${named.length} entities`);
      summary.textContent = counts.join(" · ");
      summary.hidden = false;
    }
    deps.layoutChanged();
  }
  return { el: content, show };
}
