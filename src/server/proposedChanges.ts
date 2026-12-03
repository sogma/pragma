// A turn's proposed changes, one to each file or folder: a second proposal
// for an entry takes the first one's place, its names compared as the create
// route compares them.
import path from "node:path";
import type { ProposedChange } from "../protocol/api.ts";
import { entryNameKey } from "../protocol/entryName.ts";

/** Where a change lands, by its address. */
export function changeAddress(change: ProposedChange): string {
  return change.kind === "create" ? path.posix.join(change.parentPath, change.name) : change.path;
}

/** An address in the form two spellings of one entry share. */
export function addressKey(address: string): string {
  return address.split("/").filter(Boolean).map(entryNameKey).join("/");
}

export interface StagedChanges {
  /** The change staged for an address. */
  at(address: string): ProposedChange | undefined;
  /** Stages a change in place of any for the same address, keeping that
   * one's place in the order. Says whether it replaced one. */
  stage(change: ProposedChange): boolean;
  /** Every change, in the order first staged. */
  ordered(): ProposedChange[];
}

export function createStagedChanges(): StagedChanges {
  const staged = new Map<string, ProposedChange>();
  return {
    at: (address) => staged.get(addressKey(address)),
    stage(change) {
      const key = addressKey(changeAddress(change));
      const replaced = staged.has(key);
      staged.set(key, change);
      return replaced;
    },
    ordered: () => [...staged.values()],
  };
}
