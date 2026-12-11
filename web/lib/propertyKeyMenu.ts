// A property key's menu, shared by a note's Properties and an HTML kind's
// metadata block: Property type, the type's Options…, Copy and Paste. A key's
// type is its context's (docs/protocol.md's Property types), so this menu is
// the one place a type is set, and a set writes the context, never the file.
import type { PropertyValueCount } from "../../src/protocol/api.ts";
import { hasFixedType } from "../../src/protocol/propertyTypes.ts";
import { basenameOf, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import {
  FIELD_TYPES,
  FIELD_VALUE_TYPES,
  type FieldDefinition,
  type FieldValueType,
  retypeField,
  type TableColumn,
} from "../../src/protocol/types.ts";
import type { DialogService } from "../services/dialog.ts";
import { fieldSettingItems } from "../services/fieldSettings.ts";
import type { MenuItem } from "../services/menus.ts";

/** What a key's menu reads and writes of its document's place. */
export interface PropertyTypePlace {
  // The types the document reads, by key.
  fields(): readonly TableColumn[];
  // Its closest context's folder, and the context folder typing each key,
  // all rooted. Absent context, no type can be set from here.
  context(): string | undefined;
  typedIn(): Readonly<Record<string, string>>;
  // Whether a key here may take `type`: a metadata block takes no media.
  allows(type: FieldValueType): boolean;
  // Sets `key`'s type, or clears it with undefined: in the context typing
  // it, else the closest one where `here` says so, else the root's own.
  setType(key: string, field: FieldDefinition | undefined, here: boolean): Promise<void>;
  // The values the other notes `key`'s type covers give it, the most used
  // first, which a Select or List suggests. Absent, it suggests its options.
  valuesInUse?(key: string): Promise<readonly PropertyValueCount[]>;
}

// Where a new type goes when the context check is left as it is: the
// closest context, the one the key's note sits in.
let here = true;

/** The rows a key's menu opens with, before its Copy, Paste and Remove. A
 * key whose type is fixed has none. */
export function propertyTypeItems(key: string, place: PropertyTypePlace, dialog: DialogService): MenuItem[] {
  const context = place.context();
  if (context === undefined || hasFixedType(key)) return [];
  const field = place.fields().find((each) => each.id === key);
  const current = field?.unknownType ? undefined : (field?.type ?? "text");
  const typedIn = place.typedIn()[key];
  const top = isTop(context);
  const set = (next: FieldDefinition | undefined) => void place.setType(key, next, here);

  const typeRow = (type: FieldValueType): MenuItem => ({
    label: FIELD_TYPES[type].label,
    icon: true,
    data: { fieldType: type },
    checked: () => current === type,
    run: () => set(type === "text" && !typedIn ? undefined : retyped(field, key, type)),
  });
  const offered = FIELD_VALUE_TYPES.filter((type) => type !== "path" && place.allows(type));
  // A key some context types already changes in that context, whichever
  // place the check names, so the check says where and can't be moved.
  const checkRow: MenuItem[] = top
    ? []
    : [
        {
          label: `${contextName(typedIn ?? context)} only`,
          entryIcon: { glyph: "folder", scope: true },
          toggle: true,
          group: "where",
          checked: () => (typedIn === undefined ? here : !isTop(typedIn)),
          disabled: () => typedIn !== undefined,
          tooltip:
            typedIn === undefined ? "Off, the type applies to the whole space" : "A change applies to every note there",
          run: () => {
            here = !here;
          },
        },
      ];
  const settings =
    field && !field.unknownType
      ? fieldSettingItems(field, {
          change: (edit) => {
            const next = { ...field };
            edit(next);
            set(definitionOf(next));
          },
          dialog,
          options: () => askOptions(field),
          noRows: true,
        })
      : [];
  return [
    {
      label: "Property type",
      icon: true,
      data: { fieldType: current ?? "text" },
      group: "type",
      submenu: [
        ...checkRow,
        ...offered.filter((type) => !FIELD_TYPES[type].more).map((type) => ({ ...typeRow(type), group: "types" })),
        {
          label: "More",
          group: "more",
          submenu: offered.filter((type) => FIELD_TYPES[type].more).map(typeRow),
        },
      ],
    },
    ...settings.map((item) => ({
      ...item,
      group: "type",
      ...(item.label === "Options…" ? { glyph: "var(--icon-list)" } : {}),
    })),
  ];

  function askOptions(typed: TableColumn): void {
    void dialog
      .prompt({
        title: `${key} options`,
        message: `Comma-separated, in the order the menu shows them. A change applies to every note in ${contextName(typedIn ?? context ?? "")}.`,
        label: "Options",
        value: (typed.options ?? []).join(", "),
        submitLabel: "Save",
      })
      .then((value) => {
        if (value === null) return;
        const options = value
          .split(",")
          .map((option) => option.trim())
          .filter(Boolean);
        set({ ...definitionOf(typed), options });
      });
  }
}

// The key's field at a new type, keeping only the settings that type has.
function retyped(field: TableColumn | undefined, key: string, type: FieldValueType): FieldDefinition {
  const next: TableColumn = field ? { ...field } : { id: key, label: key, type };
  retypeField(next, type);
  return definitionOf(next);
}

function definitionOf({ id: _id, label: _label, ...definition }: TableColumn): FieldDefinition {
  return definition;
}

function isTop(folder: string): boolean {
  return parseRootedPath(folder).path === "";
}

// A context's name: its folder's, or the root's own for the space.
function contextName(folder: string): string {
  const { root, path } = parseRootedPath(folder);
  if (path !== "") return basenameOf(path);
  return root === "space" ? "Space" : root.library;
}
