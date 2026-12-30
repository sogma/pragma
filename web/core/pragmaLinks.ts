// Copy and paste need the space's names during the clipboard event. Read
// them with the tree header, including after a rename. A remote server's
// listing contains only the space it serves.
import type { SpaceListResponse, SpaceRef } from "../../src/protocol/api.ts";
import {
  type PragmaLink,
  type PragmaLinkRead,
  parsePragmaUrl,
  pragmaSpacesNamed,
} from "../../src/protocol/pragmaUrl.ts";

let current: SpaceRef | undefined;
let visible: SpaceRef[] = [];

export function setLinkSpaces(list: SpaceListResponse): void {
  current = list.current;
  // A space served without a registry entry still answers to its folder name.
  visible = [current, ...list.spaces.filter((space) => space.id !== list.current.id)];
}

function namesCurrentSpace(name: string): boolean {
  const matches = pragmaSpacesNamed(visible, name);
  return matches.length === 1 && matches[0] === current;
}

export function currentSpaceName(): string | undefined {
  if (!current) return undefined;
  const name = current.label || current.name;
  return namesCurrentSpace(name) ? name : current.id;
}

export function readSpaceLink(url: string): PragmaLinkRead {
  const read = parsePragmaUrl(url);
  if ("refusal" in read || namesCurrentSpace(read.link.space)) return read;
  return { refusal: `Space "${read.link.space}" is unavailable here.` };
}

/** A paste leaves a URL it can't turn into a local reference alone. */
export function currentPragmaLink(url: string): PragmaLink | undefined {
  const read = readSpaceLink(url);
  return "link" in read ? read.link : undefined;
}
