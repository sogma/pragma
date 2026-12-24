import { type ToolSet, tool } from "ai";
import { z } from "zod";
import type { SpaceTreeNode } from "../protocol/api.ts";
import { formatRootedPath, parseRootedPath } from "../protocol/rootedPath.ts";
import type { LinkTo } from "./assistantReading.ts";
import { characterBoundary } from "./chatAttachments.ts";
import type { Reading } from "./workArea/agentHost.ts";

type Pane = "focused" | "beside";
interface Listing {
  address: string;
  entries: readonly SpaceTreeNode[];
  descriptions?: boolean;
}
type ReadFolder = () => Promise<Listing>;
export type FolderPreview = (pane: Pane, listing: Listing, read: ReadFolder) => string | undefined;

const INLINE_CHARS = 4_000;
const PREVIEW_CHARS = 1_500;
const PAGE_CHARS = 6_000;

// Positions count all visible entries, just like the gallery thumbnails.
// Keep file names whole even if a description alone would fill a page.
function page(
  { address, entries, descriptions }: Listing,
  linkTo: LinkTo,
  pane: Pane,
  from: number,
  preview: boolean,
): string {
  const total = entries.length;
  if (from > total) return `Only ${total} entries in this folder.`;
  const { root } = parseRootedPath(address);
  const limit = preview ? PREVIEW_CHARS : PAGE_CHARS;
  const detail = preview ? 160 : 3_000;
  const lines: string[] = [];
  let size = 0;
  let shortened = false;
  for (let i = from - 1; i < total; i++) {
    const entry = entries[i];
    const folder = entry.type === "directory";
    const name = entry.name + (folder ? "/" : "");
    const link = linkTo(formatRootedPath({ root, path: entry.path }), folder);
    const text = descriptions ? entry.description : undefined;
    const cut = text && text.length > detail;
    const description = cut ? `${text.slice(0, characterBoundary(text, detail - 1))}…` : text;
    const line = `${i + 1}. \`${name}\`${link ? ` (link ${link})` : ""}${description ? `: ${description}` : ""}`;
    size += line.length + 1;
    if (size > limit && lines.length) break;
    if (cut) shortened = true;
    lines.push(line);
  }
  const next = from + lines.length;
  const note = shortened ? " Some descriptions are shortened." : "";
  const more =
    next <= total
      ? ` Continue with list_open_folder, pane "${pane}", from ${next}.`
      : preview && shortened
        ? ` For more detail use list_open_folder, pane "${pane}", from the entry number.`
        : "";
  return `Entries ${from}–${next - 1} of ${total}.${note}${more}\n${lines.join("\n")}`;
}

// Bind each pane to a fresh, privacy-filtered read. The model can ask for
// another page of an open folder, never supply a path of its own.
export function createFolderPreviews(linkTo: LinkTo, onList: () => void) {
  const readers = new Map<Pane, ReadFolder>();
  const preview: FolderPreview = (pane, listing, read) => {
    let size = 0;
    for (const [i, entry] of listing.entries.entries()) {
      size += entry.name.length;
      if (listing.descriptions) {
        size += String(i + 1).length + 4 + (i ? 1 : 0);
        if (entry.description) size += entry.description.length + 2;
      } else if (i) size += 2;
      if (size > INLINE_CHARS) {
        readers.set(pane, read);
        return page(listing, linkTo, pane, 1, true);
      }
    }
  };

  function tools(through?: (read: () => Promise<Reading>) => Promise<string>): ToolSet {
    if (!readers.size) return {};
    return {
      list_open_folder: tool({
        description: "List an open folder in gallery order. Start at a 1-based entry number.",
        inputSchema: z.strictObject({ pane: z.enum([...readers.keys()]), from: z.number().int().positive() }),
        execute: async ({ pane, from }) => {
          const read = readers.get(pane);
          if (!read) throw new Error("No preview for that pane.");
          const list = async () => {
            const listing = await read();
            onList();
            return { text: page(listing, linkTo, pane, from, false) };
          };
          try {
            return through ? await through(list) : (await list()).text;
          } catch {
            throw new Error("The open folder is no longer available.");
          }
        },
      }),
    };
  }
  return { preview, tools };
}
