import { expect, vi } from "vitest";
import type { SpacePresetsResponse } from "../../../src/protocol/api.ts";
import type { LutEntry } from "../../../src/protocol/presets.ts";
import { pragmaLuts } from "../../../web/core/presets.ts";
import type { MenuItem } from "../../../web/services/menus.ts";

/** The address of a LUT file Pragma ships, in a folder of them, its name one
 * a document's path can't hold as it is. */
export const PRINT = "pragma:luts/Photo/Print (warm).cube";

/** The LUT files Pragma ships, as `GET /api/luts` lists them: a test hands
 * them to the page through `vi.mock`, as what `fetchPragmaLuts` answers. */
export const PRAGMA_LUT_FILES: LutEntry[] = [
  {
    kind: "group",
    name: "Photo",
    path: "pragma:luts/Photo",
    entries: [{ kind: "lut", name: "Print (warm).cube", path: PRINT }],
  },
];

/** Where the space's copy of it is, by the names Pragma gives them. */
export const COPY = "presets/luts/Photo/Print (warm).cube";

/** The space's presets once it holds that copy, `others` in the same folder:
 * what `GET /api/space/presets` answers. */
export const copyHeld = (...others: string[]): SpacePresetsResponse => {
  const entries: LutEntry[] = [
    { kind: "lut", name: "Print (warm).cube", path: COPY, copyOf: PRINT },
    ...others.map((name): LutEntry => ({ kind: "lut", name, path: `presets/luts/Photo/${name}` })),
  ];
  const luts: LutEntry[] = [{ kind: "group", name: "Photo", path: "presets/luts/Photo", entries }];
  return { folders: [{ kind: "luts", written: "presets/luts/", path: "presets/luts", luts }] };
};

/** Waits for Pragma's list, which a page asks for once. */
export const pragmaLutsListed = () => vi.waitFor(() => expect(pragmaLuts()).toEqual(PRAGMA_LUT_FILES));

/** Whether a menu shows `row` checked. */
export const isChecked = ({ checked }: MenuItem): boolean | undefined =>
  typeof checked === "function" ? checked({ tab: { kind: "empty" }, pane: undefined }, undefined) : checked;

/** Its LUT's row, in the flyout a LUT menu holding `items` shows its folder as. */
export function printRow(items: readonly MenuItem[]): MenuItem {
  const flyout = items.find((row) => row.label === "Photo")?.submenu;
  if (!Array.isArray(flyout) || flyout.length !== 1) throw new Error("no Photo flyout");
  return flyout[0];
}
