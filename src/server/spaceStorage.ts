// What this install keeps for one space, forgotten as one: a space taken off
// the list leaves nothing of itself behind (docs/architecture.md, Space
// identity and state ownership).
import { removeSpaceStorage } from "../config/loadConfig.ts";
import { chatStore } from "./chatStore.ts";
import { grantStore } from "./grantStore.ts";
import { historyStore, skillHistoryStore } from "./historyStore.ts";
import { layoutStore } from "./layoutStore.ts";

/** Clears each per-space store, then deletes the space's host folder. A store
 * a host installs may keep its records elsewhere, so deleting the folder
 * alone isn't enough: every per-space store clears itself here. */
export async function forgetSpaceStorage(spaceId: string): Promise<void> {
  await Promise.all([
    chatStore().clear(spaceId),
    grantStore().clear(spaceId),
    historyStore().clear(spaceId),
    skillHistoryStore().clear(spaceId),
    layoutStore().clear(spaceId),
  ]);
  await removeSpaceStorage(spaceId);
}
