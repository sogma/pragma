// What this install keeps for one space, forgotten as one: a space taken off
// the list leaves nothing of itself behind (docs/architecture.md, Space
// identity and state ownership).
import { removeSpaceStorage } from "../config/loadConfig.ts";
import { grantStore } from "./grantStore.ts";
import { historyStore } from "./historyStore.ts";
import { layoutStore } from "./layoutStore.ts";
import { migrationStore } from "./migrationStore.ts";
import { threadStore } from "./threadStore.ts";
import { readJournal } from "./workArea/sandboxJournal.ts";
import { withSandboxRecords } from "./workArea/sandboxStore.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

/** Clears each per-space store, then deletes the space's host folder. A store
 * a host installs may keep its records elsewhere, so deleting the folder
 * alone isn't enough: every per-space store clears itself here. */
export async function forgetSpaceStorage(spaceId: string, unregister?: () => void): Promise<void> {
  await withSandboxRecords(
    spaceId,
    async (records) => {
      const { tree, recovery } = readJournal(spaceId, records);
      if (tree.pending.size) throw new WorkAreaError("conflict", "Cannot forget a space with pending work.");
      if (recovery().length) {
        throw new WorkAreaError("conflict", "Delete the recovered edits in this space's threads first.");
      }

      unregister?.();
      await Promise.all([
        threadStore().clear(spaceId),
        grantStore().clear(spaceId),
        historyStore().clear(spaceId),
        layoutStore().clear(spaceId),
        migrationStore().clear(spaceId),
      ]);
      await removeSpaceStorage(spaceId);
    },
    true,
  );
}
