// A preference held by the server, so every browser on the host offers the
// same: whether Delete trashes, whether every file type is listed. It holds
// its safe value until the server answers, and a save the server refuses
// flips it back.
import { Emitter } from "../lib/emitter.ts";
import type { Setting } from "./settings.ts";

export interface ServerSettingDeps {
  /** The value until the server answers: the safe direction. */
  initial: boolean;
  fetch(): Promise<boolean>;
  save(value: boolean): Promise<void>;
  /** A save the server refused, after the setting has flipped back. */
  onSaveFailed(error: unknown): void;
}

export interface ServerSetting extends Setting<boolean> {
  refresh(): Promise<void>;
}

export function createServerSetting(deps: ServerSettingDeps): ServerSetting {
  const value = new Emitter<boolean>(deps.initial);
  let saved = deps.initial;
  let saving: Promise<void> | undefined;
  let revision = 0;

  // Writes must land in order. A refresh that began before the user flipped
  // the switch must never undo that choice, even if it arrives last.
  async function save(): Promise<void> {
    do {
      const next = value.get();
      try {
        await deps.save(next);
        saved = next;
      } catch (error) {
        if (value.get() === next) {
          value.set(saved);
          deps.onSaveFailed(error);
        }
      }
    } while (value.get() !== saved);
    saving = undefined;
  }

  return {
    get: () => value.get(),
    subscribe: (listener) => value.subscribe(listener),
    set(next) {
      revision++;
      value.set(next);
      saving ??= save();
    },
    async refresh() {
      const reading = ++revision;
      if (saving) await saving;
      try {
        const stored = await deps.fetch();
        if (reading !== revision) return;
        saved = stored;
        value.set(stored);
      } catch {
        // The last value stands until the server can be reached.
      }
    },
  };
}
