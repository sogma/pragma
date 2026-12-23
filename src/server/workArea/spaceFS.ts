// A thread selects a sandbox, and several threads can select the same one.
// A review sees only its own set over kept content, even inside a shared sandbox.
export const DEFAULT_SANDBOX = "default";

export interface WorkThread {
  readonly spaceId: string;
  readonly sandboxId: string;
  readonly threadId: string;
}

export interface PendingSet extends WorkThread {
  readonly setId: string;
}

export type SpaceView =
  | { readonly kind: "kept"; readonly spaceId: string }
  | { readonly kind: "working"; readonly spaceId: string; readonly sandboxId: string }
  | ({ readonly kind: "review" } & PendingSet);

export interface SpaceEntry {
  /** Rooted address as spelled in this view. No physical backing path escapes. */
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly revision: string;
  readonly hash?: string;
  readonly size?: number;
  /** Pending renames must preserve read restrictions on their source paths. */
  readonly sources?: readonly string[];
}

export type Lookup = "literal" | "as-spelled" | "held";

/** Pin the same view for the listing, name resolution and reads of a query.
 * The entry revision guards edits. The view version invalidates derived data. */
export interface SpaceFS {
  readonly view: SpaceView;
  readonly version: number;
  stat(address: string, lookup?: Lookup): SpaceEntry | undefined;
  list(address: string): readonly SpaceEntry[];
  readText(address: string): string;
  readBytes(address: string, range?: { start: number; end: number }): Uint8Array;
}

export type WorkAreaFailure =
  "unavailable" | "conflict" | "owned" | "invalid" | "denied" | "approval" | "closed" | "busy" | "storage";

export class WorkAreaError extends Error {
  readonly code: WorkAreaFailure;

  constructor(code: WorkAreaFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WorkAreaError";
    this.code = code;
  }
}

/** A disk call that failed, in words for the user. `what` names the entry or
 * the folder as they know it. The error's own message holds the host path,
 * so it stays in `cause`. */
export class DiskError extends WorkAreaError {
  constructor(cause: unknown, what: string) {
    const { code = "" } = cause as NodeJS.ErrnoException;
    const message = ["EACCES", "EPERM", "EROFS"].includes(code)
      ? `Pragma has no permission to use ${what}`
      : ["ENOSPC", "EDQUOT"].includes(code)
        ? `The disk is full, so Pragma can't use ${what}`
        : `Pragma couldn't use ${what}${code && ` (${code})`}`;
    super("storage", message, { cause });
  }
}
