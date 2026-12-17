// The Properties tab of a Table, Flow, Class or Canvas: its whole metadata
// block, description included, edited as a note's frontmatter is
// (docs/protocol.md's Metadata section). Its keys take their context's
// types, set from a key's menu.
import {
  isMetadataType,
  metadataAttributes,
  metadataFromProperties,
  metadataProperties,
} from "../../src/protocol/metadata.ts";
import type { MetadataEntry, TableColumn } from "../../src/protocol/types.ts";
import { fetchPropertyValues, postPropertyType } from "../core/apiClient.ts";
import type { PropertyTypePlace } from "../lib/propertyKeyMenu.ts";
import { paintTagPills } from "../lib/tagPill.ts";
import type { TagSource } from "../lib/tagSuggestions.ts";
import { renderFrontmatter } from "../markdownRender.ts";
import type { DialogService } from "../services/dialog.ts";
import type { ContextMenuService } from "../services/menus.ts";
import type { createPropertyEditor } from "./propertyEditor.ts";

export interface MetadataPropertiesDeps {
  createPropertyEditor: typeof createPropertyEditor;
  contextMenu: ContextMenuService;
  tags: TagSource;
  // Asks for a type's settings, such as a select's options.
  dialog: DialogService;
  // Sets a key's type, as the server writes it: injected so a test needn't
  // reach a server.
  setPropertyType?: typeof postPropertyType;
  propertyValues?: typeof fetchPropertyValues;
}

/** The types the file's context gives its keys, as its read sent them. */
export interface MetadataTypes {
  fields?: readonly TableColumn[];
  context?: string;
  typedIn?: Readonly<Record<string, string>>;
}

export interface MetadataShowOptions {
  // The whole block after each edit. Absent, the rows are read-only.
  onChange?: (metadata: MetadataEntry[]) => void;
  // Keys the host sets itself, shown but never edited.
  readOnlyKeys?: readonly string[];
  types?: MetadataTypes;
}

export interface MetadataProperties {
  // What the pane hands the inspector's Properties tab.
  readonly section: HTMLElement;
  show(path: string, metadata: readonly MetadataEntry[] | undefined, options: MetadataShowOptions): void;
  clear(): void;
}

export function createMetadataProperties(deps: MetadataPropertiesDeps): MetadataProperties {
  const section = document.createElement("section");
  section.className = "inspector-section";
  section.hidden = true;
  const body = document.createElement("div");
  section.append(body);
  const setPropertyType = deps.setPropertyType ?? postPropertyType;

  return {
    section,
    show(path, metadata, { onChange, readOnlyKeys, types }) {
      const data = metadataProperties(metadata);
      // Each key's `<dt>` attributes, which every save writes back; a rename
      // carries its key's along.
      const attributes = metadataAttributes(metadata);
      let fields = (types?.fields ?? []).filter((field) => isMetadataType(field.type));
      let typedIn = types?.typedIn ?? {};
      let context = types?.context;
      const markEmpty = () => section.toggleAttribute("data-empty", Object.keys(data).length === 0);
      section.hidden = false;
      markEmpty();
      if (!onChange) {
        body.replaceChildren(Object.keys(data).length > 0 ? renderFrontmatter(data, path, fields, true) : emptyNote());
        paintTagPills(body, deps.tags);
        return;
      }
      const save = () => onChange(metadataFromProperties(data, attributes));
      const place: PropertyTypePlace = {
        fields: () => fields,
        context: () => context,
        typedIn: () => typedIn,
        allows: isMetadataType,
        async setType(key, field, here) {
          const answer = await setPropertyType({ path, key, type: field ?? null, here });
          fields = answer.fields.filter((each) => isMetadataType(each.type));
          typedIn = answer.typedIn;
          context = answer.context;
          editor.render();
        },
        valuesInUse: async (key) => (await (deps.propertyValues ?? fetchPropertyValues)(path, key)).values,
      };
      const editor = deps.createPropertyEditor(body, data, save, {
        contextMenu: deps.contextMenu,
        tags: deps.tags,
        path,
        textValues: true,
        readOnlyKeys,
        onStructuralChange: markEmpty,
        types: place,
        dialog: deps.dialog,
        onKeyRenamed: (from, to) => {
          const held = attributes.get(from);
          attributes.delete(from);
          if (held) attributes.set(to, held);
        },
        onKeyRemoved: (key) => attributes.delete(key),
      });
      editor.render();
    },
    clear() {
      section.hidden = true;
      section.removeAttribute("data-empty");
      body.replaceChildren();
    },
  };
}

function emptyNote(): HTMLElement {
  const note = document.createElement("p");
  note.className = "inspector-empty";
  note.textContent = "No properties.";
  return note;
}
