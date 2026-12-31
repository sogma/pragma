import path from "node:path";
import { PACKAGE_ROOT } from "./packageRoot.ts";

const root = path.join(PACKAGE_ROOT, "bundled");
const presets = path.join(root, "presets");

/** Only the scaffold is copied into new spaces. Built-in presets stay in
 * the package so existing spaces can use them too. */
export const bundled = {
  space: path.join(root, "space"),
  presets: {
    curves: path.join(presets, "curves.presets.json"),
    templates: path.join(presets, "templates"),
    sizes: path.join(presets, "sizes"),
    luts: path.join(presets, "luts"),
  },
} as const;
