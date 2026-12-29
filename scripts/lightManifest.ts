import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REVISION } from "three";
import { LIGHT_SETUPS } from "../web/lib/lightSetups.ts";

export function lightManifest() {
  const root = join(import.meta.dirname, "..");
  const inputs: Record<string, string> = {};
  for (const file of ["scripts/bake-lights.mjs", "web/lib/lightRoom.ts", "web/lib/lightSetups.ts"]) {
    inputs[file] = hash("sha256", readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n"));
  }
  const assets: Record<string, string> = {};
  for (const setup of Object.keys(LIGHT_SETUPS)) {
    const file = `${setup}.bin`;
    assets[file] = hash("sha256", readFileSync(join(root, "web/lib/lighting", file)));
  }
  return { three: REVISION, inputs, assets };
}
