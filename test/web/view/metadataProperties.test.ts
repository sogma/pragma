// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { PropertyTypeRequestBody } from "../../../src/protocol/api.ts";
import type { MetadataEntry, TableColumn } from "../../../src/protocol/types.ts";
import type { CommandContext } from "../../../web/services/commands.ts";
import type { DialogService } from "../../../web/services/dialog.ts";
import type { ContextMenuService, MenuItem } from "../../../web/services/menus.ts";
import { createMetadataProperties, type MetadataTypes } from "../../../web/view/metadataProperties.ts";
import { createPropertyEditor } from "../../../web/view/propertyEditor.ts";

const context = {} as CommandContext;

const fields = (entries: [string, Partial<TableColumn>][]): TableColumn[] =>
  entries.map(([id, field]) => ({ type: "text", ...field, id, label: id }) as TableColumn);

function setup(
  metadata: MetadataEntry[],
  { editable = true, answer = null as string | null, types = {} as MetadataTypes } = {},
) {
  const open = vi.fn<ContextMenuService["open"]>();
  // The server's answer to a set: the key typed in the context the request names.
  const setPropertyType = vi.fn(async (body: PropertyTypeRequestBody) => {
    const typed = body.type === null ? [] : fields([[body.key, body.type]]);
    return {
      fields: typed,
      context: types.context ?? "",
      typedIn: body.type === null ? {} : { [body.key]: body.here ? (types.context ?? "") : "" },
    };
  });
  const properties = createMetadataProperties({
    createPropertyEditor,
    contextMenu: { open, close: vi.fn(), isOpen: () => false },
    tags: { known: () => [], read: async () => [] },
    dialog: { prompt: vi.fn(async () => answer) } as unknown as DialogService,
    setPropertyType,
    propertyValues: vi.fn(async () => ({ values: [] })),
  });
  const onChange = vi.fn<(metadata: MetadataEntry[]) => void>();
  properties.show("tables/models.table.html", metadata, editable ? { onChange, types } : { types });
  const row = (key: string) =>
    properties.section.querySelector(`.property-editor-row[data-key="${key}"], .meta-row`) as HTMLElement;
  // The menu a key's icon opens, as items.
  const menu = (key: string): MenuItem[] => {
    properties.section
      .querySelector<HTMLButtonElement>(`.property-editor-row[data-key="${key}"] .property-menu-button`)
      ?.click();
    return open.mock.calls.at(-1)?.[0].items ?? [];
  };
  const typeMenu = (key: string) =>
    (menu(key).find((each) => each.label === "Property type")?.submenu ?? []) as MenuItem[];
  const saved = () => onChange.mock.calls.at(-1)?.[0];
  return { properties, row, menu, typeMenu, saved, setPropertyType };
}

const labels = (items: MenuItem[]) => items.map((item) => item.label);
// The type rows, the common ones and those under More alike.
const typeRows = (items: MenuItem[]): MenuItem[] =>
  items.flatMap((each) => (each.label === "More" ? (each.submenu as MenuItem[]) : each.toggle ? [] : [each]));
const checkedType = (items: MenuItem[]) => typeRows(items).find((each) => each.checked?.(context, undefined))?.label;
const tables = { context: "tables", typedIn: {} };

describe("a metadata block's key types", () => {
  it("offers each key its context's type, the type's settings, Copy, Paste and Remove", () => {
    const { menu, typeMenu } = setup(
      [
        { key: "rating", values: ["4"] },
        { key: "description", values: ["d"] },
      ],
      { types: { ...tables, fields: fields([["rating", { type: "score" }]]), typedIn: { rating: "tables" } } },
    );
    expect(labels(menu("rating"))).toEqual(["Property type", "Max…", "Can be rejected", "Copy", "Paste", "Remove"]);
    expect(checkedType(typeMenu("rating"))).toBe("Score");
    const more = typeMenu("rating").find((each) => each.label === "More")?.submenu as MenuItem[];
    expect(labels(more)).not.toContain("Media");
    // A fixed key takes no type.
    expect(labels(menu("description"))).toEqual(["Copy", "Paste", "Remove"]);
  });

  it("names the context in a check, held where a key is typed already", () => {
    const { typeMenu } = setup(
      [
        { key: "rating", values: ["4"] },
        { key: "mood", values: ["calm"] },
      ],
      { types: { ...tables, fields: fields([["rating", { type: "score" }]]), typedIn: { rating: "" } } },
    );
    const [check] = typeMenu("mood");
    expect(check).toMatchObject({ label: "tables only", toggle: true });
    expect(check.checked?.(context, undefined)).toBe(true);
    expect(check.disabled?.(context, undefined)).toBe(false);
    const [held] = typeMenu("rating");
    expect(held.label).toBe("Space only");
    expect(held.checked?.(context, undefined)).toBe(false);
    expect(held.disabled?.(context, undefined)).toBe(true);
  });

  it("offers no check at the space's own context", () => {
    const { typeMenu } = setup([{ key: "mood", values: ["calm"] }], { types: { context: "", typedIn: {} } });
    expect(typeMenu("mood")[0].label).toBe("Text");
  });

  it("types a key in its context, leaving the block as it was and drawing the key's control", async () => {
    const { typeMenu, saved, row, setPropertyType } = setup([{ key: "rating", values: ["4"] }], { types: tables });
    typeRows(typeMenu("rating"))
      .find((each) => each.label === "Score")
      ?.run?.(context, undefined);
    expect(setPropertyType).toHaveBeenCalledWith({
      path: "tables/models.table.html",
      key: "rating",
      type: { type: "score" },
      here: true,
    });
    await vi.waitFor(() => expect(row("rating").querySelectorAll(".score-mark[data-lit]")).toHaveLength(4));
    expect(saved()).toBeUndefined();
  });

  it("saves a typed value as text, keeping the key's own attributes", () => {
    const { saved, row } = setup([{ key: "rating", values: ["4"], attributes: [["data-type", "score"]] }], {
      types: { ...tables, fields: fields([["rating", { type: "score" }]]) },
    });
    row("rating").querySelectorAll<HTMLButtonElement>(".score-mark")[1].click();
    expect(saved()).toEqual([{ key: "rating", values: ["2"], attributes: [["data-type", "score"]] }]);
  });

  it("carries a key's attributes through a rename, and drops them with the key", () => {
    const { saved, row, menu } = setup([{ key: "rating", values: ["4"], attributes: [["data-hint", "x"]] }]);
    const key = row("rating").querySelector<HTMLInputElement>(".property-editor-key") as HTMLInputElement;
    key.value = "stars";
    key.dispatchEvent(new Event("blur"));
    expect(saved()).toEqual([{ key: "stars", values: ["4"], attributes: [["data-hint", "x"]] }]);
    menu("stars")
      .find((each) => each.label === "Remove")
      ?.run?.(context, undefined);
    expect(saved()).toEqual([]);
  });

  it("asks for a select's options, setting them in the context", async () => {
    const { menu, setPropertyType } = setup([{ key: "status", values: ["draft"] }], {
      answer: "draft, final",
      types: { ...tables, fields: fields([["status", { type: "select" }]]), typedIn: { status: "tables" } },
    });
    menu("status")
      .find((each) => each.label === "Options…")
      ?.run?.(context, undefined);
    await vi.waitFor(() =>
      expect(setPropertyType).toHaveBeenCalledWith(
        expect.objectContaining({ key: "status", type: { type: "select", options: ["draft", "final"] } }),
      ),
    );
  });

  it("draws a locked block's typed values as their type locks them", () => {
    const { properties } = setup([{ key: "rating", values: ["3"] }], {
      editable: false,
      types: { ...tables, fields: fields([["rating", { type: "score" }]]) },
    });
    expect(properties.section.querySelectorAll(".meta-value .score-mark[data-lit]")).toHaveLength(3);
    expect(properties.section.querySelector("button")).toBeNull();
  });
});
