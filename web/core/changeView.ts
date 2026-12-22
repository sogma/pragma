import type { ProposalActionLook } from "../lib/dom.ts";

/** One change of a turn's change card as its tab shows it: read-only, the
 * card's own state behind it, so a decision in either place shows in both. */
export interface ChangeView {
  /** The entry the change lands on, by space path. */
  readonly path: string;
  /** The text before the change, "" for a new file, and after it. */
  readonly before: string;
  readonly after: string;
  /** Whether the change makes the file rather than editing it. */
  readonly creates: boolean;
  /** Whether the assistant proposed it, in Suggesting, rather than made it. */
  readonly proposed: boolean;
  look(): ChangeLook;
  /** Calls `listener` whenever the look changes; returns the unsubscribe. */
  watch(listener: () => void): () => void;
}

/** What the change's tab shows now. `gone` once its thread no longer holds
 * the card, as when the thread is deleted. */
export interface ChangeLook {
  who: string;
  when: string;
  /** What became of the change, colored by `state`; none while it waits. */
  outcome?: { text: string; state?: "applied" | "changed" | "declined" };
  /** Another change of the turn this one goes with: the Table a Flow uses. */
  related?: { words: string; path: string; after?: string };
  actions: readonly ChangeAction[];
  gone?: true;
}

/** A button of the tab's toolbar. `point` says the pointer is on it or has
 * left, so the card can mark the rows it reaches. */
export interface ChangeAction {
  label: string;
  icon: "apply" | "decline" | "undo" | "show";
  look: ProposalActionLook;
  hint: string;
  run(): void;
  point(on: boolean): void;
}
