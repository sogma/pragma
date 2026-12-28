// The tables of the LUT files read last, by digest: a large one takes a fifth
// of a second to read, and a Flow asks for the same few at every refresh and
// for each picture it draws.
import { type LutRead, readLutFile } from "../protocol/lutFile.ts";

const KEPT = 4;
const tables = new Map<string, LutRead>();

/** The table in `data`, whose SHA-256 is `digest`, or why it holds none. */
export function lutTable(digest: string, data: Uint8Array): LutRead {
  const read = tables.get(digest) ?? readLutFile(new TextDecoder().decode(data));
  tables.delete(digest);
  tables.set(digest, read);
  if (tables.size > KEPT) tables.delete(tables.keys().next().value as string);
  return read;
}
