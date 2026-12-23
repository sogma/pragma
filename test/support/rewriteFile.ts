import { lstatSync, writeFileSync } from "node:fs";

/** Writes over a file and makes sure its times show it. A file system's clock
 * ticks every few milliseconds, and a test can write twice within one. */
export function rewriteFile(file: string, content: string | Uint8Array): void {
  const changed = () => lstatSync(file, { bigint: true }).ctimeNs;
  const before = changed();
  do writeFileSync(file, content);
  while (changed() === before);
}
