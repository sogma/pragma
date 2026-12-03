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
   * one's place in the order, with the addresses of the changes it needs
   * written first. Says whether it replaced one. */
  stage(change: ProposedChange, needs?: readonly string[]): boolean;
  /** Takes back the change for an address. */
  withdraw(address: string): void;
  /** Every change, each after those it needs, else in the order first
   * staged. */
  ordered(): ProposedChange[];
}

export function createStagedChanges(): StagedChanges {
  const staged = new Map<string, { change: ProposedChange; needs: string[] }>();
  return {
    at: (address) => staged.get(addressKey(address))?.change,
    stage(change, needs = []) {
      const key = addressKey(changeAddress(change));
      const replaced = staged.has(key);
      staged.set(key, { change, needs: needs.map(addressKey).filter((need) => need !== key) });
      return replaced;
    },
    withdraw(address) {
      staged.delete(addressKey(address));
    },
    ordered() {
      const entries = [...staged];
      const written = new Set<string>();
      const ready = ([key, { needs }]: (typeof entries)[number]) =>
        !written.has(key) && needs.every((need) => written.has(need) || !staged.has(need));
      const order: ProposedChange[] = [];
      while (order.length < entries.length) {
        // Two that need each other leave neither ready: the first goes.
        const next = entries.find(ready) ?? entries.find(([key]) => !written.has(key));
        if (!next) break;
        written.add(next[0]);
        order.push(next[1].change);
      }
      return order;
    },
  };
}
