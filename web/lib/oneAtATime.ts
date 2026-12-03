/** `task`, run one at a time: a call while it runs waits, and every call
 * that waited runs it once more when it ends, so whatever prompted a call is
 * seen by a run that started after it. */
export function oneAtATime(task: () => Promise<void>): () => void {
  let running = false;
  let again = false;
  const run = (): void => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    void task().finally(() => {
      running = false;
      if (!again) return;
      again = false;
      run();
    });
  };
  return run;
}

/** A value saved whole, best-effort, one save at a time: two in flight can
 * land in either order, and the server keeps whichever lands last. `send`
 * reads the value as it goes out, never when the save is asked for, so the
 * save that runs last carries the latest value.
 *
 * A failed request is dropped; a throw from `send` itself still surfaces, and
 * must not leave the queue stuck. */
export function savedInOrder(send: () => Promise<void>): () => void {
  return oneAtATime(async () => {
    await send().catch(() => undefined);
  });
}
