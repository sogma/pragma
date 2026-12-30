// The space a Pragma link opens, among those registered on this computer:
// the one whose id it names, else whose display name, else whose folder
// name, compared as entry names are. A name two spaces share opens neither,
// since a guess would open the wrong space's file.

import path from "node:path";
import type { PragmaGlobalConfig } from "../config/loadConfig.ts";
import { type PragmaLink, parsePragmaUrl, pragmaSpacesNamed } from "../protocol/pragmaUrl.ts";

export type LinkRoute = { spaceId: string; spacePath: string; link: PragmaLink } | { refusal: string };

export function routePragmaLink(config: PragmaGlobalConfig, input: string): LinkRoute {
  const read = parsePragmaUrl(input);
  if ("refusal" in read) return read;
  const { link } = read;
  const spaces = Object.entries(config.spaces ?? {}).map(([id, record]) => ({
    id,
    name: path.basename(record.path),
    label: record.label,
    path: record.path,
  }));
  const named = pragmaSpacesNamed(spaces, link.space);
  if (named.length === 1) return { spaceId: named[0].id, spacePath: named[0].path, link };
  if (named.length > 1) {
    const folders = named.map((space) => space.path).join(", ");
    return { refusal: `More than one space on this computer is named "${link.space}": ${folders}` };
  }
  return { refusal: `No space named "${link.space}" on this computer` };
}
