import { rm } from "node:fs/promises";
import path from "node:path";
import {
  HostStateParseError,
  readHostStateFile,
  withHostStateLock,
  writeHostStateFile,
} from "../config/hostStateFile.ts";
import { globalSpaceStorageDir } from "../config/loadConfig.ts";

export interface MigrationStore {
  /** Only a complete pass returns true. A failed or interrupted pass may
   * have changed some files, so each migration must be safe to repeat. */
  runIfPending(spaceId: string, migration: string, run: () => Promise<boolean>): Promise<void>;
  clear(spaceId: string): Promise<void>;
}

let installed: MigrationStore | undefined;

export function installMigrationStore(store: MigrationStore): void {
  installed = store;
}

export function migrationStore(): MigrationStore {
  installed ??= createFileMigrationStore();
  return installed;
}

function read(file: string) {
  const state = readHostStateFile<{ completed: string[] }>(file);
  if (!state) return { completed: [] };
  if (!Array.isArray(state.completed) || !state.completed.every((id) => typeof id === "string" && id.length > 0))
    throw new HostStateParseError(file, "expected a list of completed migration ids");
  return state;
}

export function createFileMigrationStore(): MigrationStore {
  const fileOf = (spaceId: string) => path.join(globalSpaceStorageDir(spaceId), "migrations.json");
  return {
    async runIfPending(spaceId, migration, run) {
      const file = fileOf(spaceId);
      if (read(file).completed.includes(migration)) return;
      // Another host may finish the migration while we wait for the lock.
      await withHostStateLock(file, async () => {
        const state = read(file);
        if (state.completed.includes(migration) || !(await run())) return;
        writeHostStateFile(file, { ...state, completed: [...state.completed, migration] });
      });
    },
    clear: (spaceId) => withHostStateLock(fileOf(spaceId), () => rm(fileOf(spaceId), { force: true })),
  };
}
