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

export interface Operation {
  readonly operationId: string;
  readonly actor: "user" | "agent" | "job";
  readonly turnId?: string;
  readonly callId?: string;
  readonly jobId?: string;
  readonly changes: readonly EntryChange[];
}

export interface Review {
  readonly set: PendingSet;
  readonly version: number;
  readonly operations: readonly Operation[];
  readonly jobs: readonly JobReservation[];
}

export interface JobReservation extends ToolCall {
  readonly jobId: string;
  readonly inputs: string;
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
  stage(call: ToolCall, mutations: readonly Mutation[], authorize: () => undefined): Promise<Receipt>;
  save(sandboxId: string, path: string, expected: string, content: Content): Promise<Receipt>;
  reserveJob(job: JobReservation, authorize: () => undefined): Promise<void>;
  settleJob(job: JobReservation, content: Content | undefined, authorize: () => undefined): Promise<void>;
  review(set: PendingSet): Review;
  reviewView(set: PendingSet): SpaceFS;
  readVersion(file: SpaceEntry): Uint8Array;
  decide(review: Review, action: "keep" | "discard", validate: (result: SpaceFS) => undefined): Promise<Decision>;
}
