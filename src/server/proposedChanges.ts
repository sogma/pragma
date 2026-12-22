// A turn's proposed changes, one to each file or folder: a second proposal
// for an entry takes the first one's place, its names compared as the create
// route compares them.
import path from "node:path";
import type { ProposedChange, TurnChange } from "../protocol/api.ts";
import { entryNameKey } from "../protocol/entryName.ts";
import { dirnameOf } from "../protocol/rootedPath.ts";

/** Where a change lands, by its address. */
export function changeAddress(change: ProposedChange): string {
  return change.kind === "create" ? path.posix.join(change.parentPath, change.name) : change.path;
}

/** An address in the form two spellings of one entry share. */
export function addressKey(address: string): string {
  return address.split("/").filter(Boolean).map(entryNameKey).join("/");
}

/** A change as staged, marked when it falls outside the thread's folders. */
export type StagedChange = ProposedChange & Pick<TurnChange, "outside">;

export interface StagedChanges {
  /** The change staged for an address. */
  at(address: string): StagedChange | undefined;
  /** Stages a change in place of any for the same address, keeping that
   * one's place in the order, with the addresses of the changes it needs
   * written first. Says whether it replaced one. */
  stage(change: StagedChange, needs?: readonly string[]): boolean;
  /** Takes back the change for an address. */
  withdraw(address: string): void;
  /** Every change, each after those it needs, else in the order first
   * staged, with the places in this order of the ones it needs. */
  ordered(): TurnChange[];
}

export function createStagedChanges(onCount?: (count: number) => void): StagedChanges {
  const staged = new Map<string, { change: StagedChange; needs: string[] }>();
  return {
    at: (address) => staged.get(addressKey(address))?.change,
    stage(change, needs = []) {
      const key = addressKey(changeAddress(change));
      const replaced = staged.has(key);
      staged.set(key, { change, needs: needs.map(addressKey).filter((need) => need !== key) });
      if (!replaced) onCount?.(staged.size);
      return replaced;
    },
    withdraw(address) {
      if (staged.delete(addressKey(address))) onCount?.(staged.size);
    },
    ordered() {
      // A change in a folder made this turn needs it too, so declining the
      // folder reaches everything proposed inside it.
      const needsOf = (key: string, needs: readonly string[]) => {
        const folder = staged.get(dirnameOf(key));
        const inFolder = folder?.change.kind === "create" && folder.change.type === "directory";
        const all = inFolder ? [...needs, addressKey(changeAddress(folder.change))] : needs;
        return [...new Set(all)].filter((need) => staged.has(need));
      };
      const entries = [...staged].map(([key, entry]) => ({
        key,
        change: entry.change,
        needs: needsOf(key, entry.needs),
      }));
      const written: string[] = [];
      const ready = ({ key, needs }: (typeof entries)[number]) =>
        !written.includes(key) && needs.every((need) => written.includes(need));
      const order: TurnChange[] = [];
      while (order.length < entries.length) {
        // Two that need each other leave neither ready: the first goes.
        const next = entries.find(ready) ?? entries.find(({ key }) => !written.includes(key));
        if (!next) break;
        const needs = next.needs.map((need) => written.indexOf(need)).filter((at) => at !== -1);
        written.push(next.key);
        order.push(needs.length > 0 ? { ...next.change, needs } : next.change);
      }
      return order;
    },
  };
}
