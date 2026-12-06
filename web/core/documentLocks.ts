// Which files the last read of each found locked against saving
// (src/protocol/api.ts's DocumentLock), for a tab's lock. Only a read knows,
// so a file never read this session reads as unlocked; each read replaces
// what the one before said. By rooted path, for the session only.
import type { DocumentLock } from "../../src/protocol/api.ts";

const locks = new Map<string, DocumentLock>();
const listeners = new Set<() => void>();

/** What a read of the file at `path` said: its lock, or none. */
export function noteDocumentLock(path: string, lock: DocumentLock | undefined): void {
  if (locks.get(path) === lock) return;
  if (lock) locks.set(path, lock);
  else locks.delete(path);
  for (const listener of [...listeners]) listener();
}

export function documentLockOf(path: string): DocumentLock | undefined {
  return locks.get(path);
}

/** Calls `listener` each time a read finds a file's lock changed. Returns
 * the way to stop. */
export function onDocumentLocks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
