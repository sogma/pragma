// Undo and Redo for a file a pane edits as text: each open file's recorded
// texts, with what the pane showed beside each one, such as its selection.
//
// A step is what one user action changed. A pointer press, a key or a drop
// begins an action; its first change opens a step and every change after it
// joins that step until the next action begins. So a slider's many saves are
// one step, and so is an image placed once it has been measured.

export interface EditStep<T> {
  text: string;
  view: T;
}

interface Track<T> {
  undo: EditStep<T>[];
  redo: EditStep<T>[];
  // The view is unknown till the first change records one.
  current: { text: string; view?: T };
  // The action under way has opened a step, which its later changes join.
  open: boolean;
}

const STEP_LIMIT = 100;
// One pane shows every file its group opens; the least recently opened
// beyond this many lose their history.
const FILE_LIMIT = 10;

export interface EditHistory<T> {
  /** A file was read. Its history carries on when the text is the one it
   * last recorded, as after a tab switch, and the view recorded with it
   * comes back; any other text starts it over. */
  opened(path: string, text: string): T | undefined;
  closed(): void;
  /** The next change opens a step of its own though no press or key came
   * before it, as work that ends by itself does: it would otherwise join
   * the user's last action, and one Undo take both back. */
  begin(): void;
  /** After every change the user made: the file and view before it, and after. */
  changed(before: EditStep<T>, after: EditStep<T>): void;
  /** The file was changed by an edit that takes no step: the text it holds
   * now, which the next change starts from without starting over. */
  replaced(text: string): void;
  /** Drops every step that needs a text `lost` knows can't come back, and
   * the ones beyond it. */
  forget(lost: (text: string) => boolean): void;
  canUndo(): boolean;
  canRedo(): boolean;
  /** The step to restore, or undefined when there is none. `now` is what
   * the pane shows, which the opposite move brings back. */
  undo(now: T): EditStep<T> | undefined;
  redo(now: T): EditStep<T> | undefined;
  dispose(): void;
}

export function createEditHistory<T>(): EditHistory<T> {
  // Least recently opened first.
  const tracks = new Map<string, Track<T>>();
  let track: Track<T> | undefined;

  // On the window, in capture: an action may begin in a menu or picker the
  // pane opened, and a control may stop its own events.
  const begin = () => {
    if (track) track.open = false;
  };
  const types = ["pointerdown", "keydown", "drop"];
  for (const type of types) window.addEventListener(type, begin, true);

  function take(from: "undo" | "redo", now: T): EditStep<T> | undefined {
    const step = track?.[from].pop();
    if (!track || !step) return undefined;
    track[from === "undo" ? "redo" : "undo"].push({ text: track.current.text, view: now });
    track.current = step;
    track.open = false;
    return step;
  }

  return {
    opened(path, text) {
      const kept = tracks.get(path);
      tracks.delete(path);
      track =
        kept?.current.text === text ? { ...kept, open: false } : { undo: [], redo: [], current: { text }, open: false };
      tracks.set(path, track);
      if (tracks.size > FILE_LIMIT) tracks.delete(tracks.keys().next().value as string);
      return track.current.view;
    },
    closed() {
      track = undefined;
    },
    begin,
    changed(before, after) {
      if (!track || before.text === after.text) return;
      // A change from a text this history never recorded starts it over:
      // its steps no longer lead back to the file's.
      if (before.text !== track.current.text) {
        track.undo = [];
        track.redo = [];
        track.open = false;
      }
      if (!track.open) {
        track.undo.push(before);
        if (track.undo.length > STEP_LIMIT) track.undo.shift();
        track.redo = [];
        track.open = true;
      } else if (track.undo.at(-1)?.text === after.text) {
        // The action put the file back as it began: no step.
        track.undo.pop();
        track.open = false;
      }
      track.current = after;
    },
    replaced(text) {
      if (track) track.current = { ...track.current, text };
    },
    forget(lost) {
      for (const { undo, redo } of tracks.values()) {
        for (const steps of [undo, redo]) steps.splice(0, steps.findLastIndex(({ text }) => lost(text)) + 1);
      }
    },
    canUndo: () => (track?.undo.length ?? 0) > 0,
    canRedo: () => (track?.redo.length ?? 0) > 0,
    undo: (now) => take("undo", now),
    redo: (now) => take("redo", now),
    dispose() {
      for (const type of types) window.removeEventListener(type, begin, true);
    },
  };
}
