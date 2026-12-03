// A JSON file Pragma keeps a list of entries in, as it writes one: each entry
// on its own line, so adding, changing or removing one is a one-line diff.
// Any other key keeps its value.

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A record's keys and values as one line writes them, braces left out. */
export const entryFields = (entry: Record<string, unknown>): string =>
  Object.entries(entry)
    .map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    .join(", ");

const entryLine = (entry: unknown): string => (isRecord(entry) ? `{ ${entryFields(entry)} }` : JSON.stringify(entry));

/** An entry's text at `indent`, as a list writes it. */
export type EntryLines = (entry: unknown, indent: string) => string;

const oneLine: EntryLines = (entry, indent) => indent + entryLine(entry);

/** `file` as Pragma writes it, each array `listKeys` names one entry a line.
 * An entry holding a list of its own spans lines through `entryLines`. */
export function serializeEntryListFile(
  file: Record<string, unknown>,
  listKeys: string | readonly string[],
  entryLines: EntryLines = oneLine,
): string {
  const lists = typeof listKeys === "string" ? [listKeys] : listKeys;
  const members = Object.entries(file).map(([key, value]) => {
    if (lists.includes(key) && Array.isArray(value)) {
      const lines = value.map((entry) => entryLines(entry, "    ")).join(",\n");
      return `  ${JSON.stringify(key)}: [${value.length > 0 ? `\n${lines}\n  ` : ""}]`;
    }
    return `  ${JSON.stringify(key)}: ${JSON.stringify(value, null, 2).replace(/\n/g, "\n  ")}`;
  });
  return `{\n${members.join(",\n")}\n}\n`;
}
