import type { FileBytes } from "./byteSource.ts";
import type { PendingSet, SpaceEntry, SpaceFS, WorkThread } from "./spaceFS.ts";

export type Content = string | FileBytes;

export interface ToolCall {
  readonly set: PendingSet;
  readonly turnId: string;
  readonly callId: string;
}

// Creation expects absence. Treating an empty file as absent could overwrite
// a user's newly created document without a revision check.
export type Mutation = { readonly path: string; readonly needs?: readonly string[] } & (
  | { readonly kind: "create"; readonly content: Content }
  | { readonly kind: "replace"; readonly content: Content; readonly expected: string }
  | { readonly kind: "mkdir" }
  | { readonly kind: "move"; readonly expected: string; readonly to: string }
  | { readonly kind: "delete"; readonly expected: string }
);

export interface Receipt {
  readonly operationId: string;
  readonly version: number;
  readonly paths: readonly string[];
}

export interface EntryChange {
  readonly path: string;
  /** Kept state at first touch and working state immediately before this operation. */
  readonly base: SpaceEntry | undefined;
  readonly before: SpaceEntry | undefined;
  readonly after: SpaceEntry | undefined;
  readonly from?: string;
  readonly needs: readonly string[];
}

/** Where in a test of a pending Flow something was made. An Applet can write
 * with no run going. */
export interface TestStep {
  readonly test: string;
  readonly run?: string;
  readonly flow: { readonly path: string; readonly revision: string };
  readonly node: string;
}

/** Who made a change. `request` is a hash of what the assistant's call asked
 * for: a repeat of the call gets the first answer, another request under the
 * same ID is refused. */
export type ChangedBy =
  | { readonly kind: "user" }
  | { readonly kind: "assistant"; readonly turn: string; readonly call: string; readonly request: string }
  | { readonly kind: "picture"; readonly image: string }
  | ({ readonly kind: "test"; readonly job?: string } & TestStep);

export interface Operation {
  readonly operationId: string;
  /** The set's version once this was made. */
  readonly version: number;
  readonly by: ChangedBy;
  readonly changes: readonly EntryChange[];
}

export interface Review {
  readonly set: PendingSet;
  readonly version: number;
  readonly operations: readonly Operation[];
  readonly jobs: readonly JobReservation[];
}

/** An output a test of a Flow is still waiting for. */
export interface JobReservation {
  readonly set: PendingSet;
  readonly jobId: string;
  readonly step: TestStep;
  readonly inputs: string;
  readonly path: string;
}

/** A picture the thread made, saved under `path`. */
export interface PictureSave {
  readonly set: PendingSet;
  readonly image: string;
  readonly path: string;
}

export interface Decision {
  readonly outcome: "kept" | "discarded";
  readonly recovery: readonly SpaceEntry[];
}

/** One backend per space. A capture belongs to the host, so an adapter never
 * chooses its scope, destination, or the identity credited for a change.
 * Recheck authorization inside the write boundary, including on retries.
 * Checks must return synchronously or throw before the write can proceed. */
export interface StagingBackend {
  thread(threadId: string, sandboxId?: string): WorkThread;
  begin(thread: WorkThread): PendingSet;
  kept(): SpaceFS;
  working(sandboxId?: string): SpaceFS;
  /** The thread whose waiting changes, or a job of whose, hold `path`. */
  owner(sandboxId: string, path: string): string | undefined;
  /** For a single replacement, the caller can name every file its
   * authorization reads. An unspecified check needs the whole space. */
  stage(
    call: ToolCall,
    mutations: readonly Mutation[],
    authorize: () => undefined,
    authorizationFiles?: readonly string[],
  ): Promise<Receipt>;
  save(sandboxId: string, path: string, expected: string, content: Content): Promise<Receipt>;
  /** Saving one picture into the same folder again answers with the first copy. */
  savePicture(picture: PictureSave, content: Content, authorize: (path: string) => undefined): Promise<Receipt>;
  reserveJob(job: JobReservation, authorize: () => undefined): Promise<void>;
  settleJob(job: JobReservation, content: Content | undefined, authorize: () => undefined): Promise<void>;
  review(set: PendingSet): Review;
  reviewView(set: PendingSet): SpaceFS;
  readVersion(file: SpaceEntry): Uint8Array;
  decide(review: Review, action: "keep" | "discard", validate: (result: SpaceFS) => undefined): Promise<Decision>;
}
