import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isCopilotRulesFile } from "../../protocol/copilotRules.ts";
import { illegalEntryNameReason } from "../../protocol/entryName.ts";
import { isPrivateContent } from "../../protocol/privacy.ts";
import {
  formatRootedPath,
  isLibraryPath,
  isWithinAddress,
  parseRootedPath,
  type RootedPath,
} from "../../protocol/rootedPath.ts";
import { fileKindForPath, rasterImageMediaTypeForPath } from "../../protocol/types.ts";
import { type PendingSet, WorkAreaError, type WorkAreaFailure, type WorkThread } from "./spaceFS.ts";
import type { Receipt, StagingBackend } from "./stagingBackend.ts";

const path = z.string().min(1);
const command = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("read_space_file"), arguments: z.strictObject({ path }) }),
  z.strictObject({
    name: z.literal("propose_edit_file"),
    arguments: z.strictObject({ path, newContent: z.string() }),
  }),
]);

export type AgentCommand = z.infer<typeof command>;
export type CommandResult =
  | { kind: "read"; path: string; content: string }
  | { kind: "staged"; callId: string; receipt: Receipt }
  | { kind: "approval"; path: string }
  | { kind: "refused"; code: Exclude<WorkAreaFailure, "approval"> };

export interface AgentRequest {
  readonly prompt: string;
  readonly sessionId?: string;
  readonly signal: AbortSignal;
  progress(text: string): void;
  invoke(command: AgentCommand): Promise<CommandResult>;
}

export interface AgentOutcome {
  readonly status: "completed" | "cancelled" | "failed";
  readonly sessionId?: string;
}

export interface AgentAdapter {
  run(request: AgentRequest): Promise<AgentOutcome>;
}

/** Exact rooted folders from kept policy. Omit edit for a read-only turn.
 * Returning no grants revokes the connection. */
export interface AgentGrants {
  readonly read: readonly string[];
  readonly edit?: readonly string[];
}

export interface AgentHost {
  prompt(turn: {
    turnId: string;
    prompt: string;
    signal: AbortSignal;
    grants(thread: WorkThread): AgentGrants | undefined;
    progress?(text: string): void;
  }): Promise<AgentOutcome>;
}

function address(input: string): string {
  let rooted: RootedPath;
  try {
    rooted = parseRootedPath(input);
  } catch {
    throw new WorkAreaError("invalid", "Invalid file address");
  }
  if (!rooted.path || rooted.path.split("/").some(illegalEntryNameReason)) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  return formatRootedPath(rooted);
}

function within(folders: readonly string[], path: string): boolean {
  return folders.some((folder) => isWithinAddress(folder, path));
}

function textFile(path: string): boolean {
  return !rasterImageMediaTypeForPath(path) && !["audio", "video", "pdf", "lut"].includes(fileKindForPath(path) ?? "");
}

function visibleFile(backend: StagingBackend, set: PendingSet, target: string, access: AgentGrants) {
  if (!within(access.read, target)) throw new WorkAreaError("unavailable", "No such file");
  const view = backend.working(set.sandboxId);
  const file = view.stat(target, "literal");
  if (file?.kind !== "file" || file.sources?.some((path) => !within(access.read, path))) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  // A pending rename can change which parser checks privacy. Test the working
  // bytes under every spelling and preserve the restrictions of kept files.
  const paths = [target, ...(file.sources ?? [])];
  if (!paths.every(textFile)) throw new WorkAreaError("unavailable", "No such file");
  const kept = backend.kept();
  const content = view.readText(target);
  if (
    content.includes("\0") ||
    paths.some(
      (path) =>
        isPrivateContent(path, content) ||
        (kept.stat(path, "literal")?.kind === "file" && isPrivateContent(path, kept.readText(path))),
    )
  ) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  return { content, revision: file.revision, paths };
}

function editorTools(
  backend: StagingBackend,
  set: PendingSet,
  turnId: string,
  grants: () => AgentGrants | undefined,
): AgentRequest["invoke"] {
  const reads = new Map<string, string>();
  function authorize(target: string, edit: boolean) {
    const access = grants();
    if (!access) throw new WorkAreaError("denied", "Tool access revoked");
    backend.review(set);
    const file = visibleFile(backend, set, target, access);
    if (edit) {
      const allowed = access.edit;
      if (!allowed || isLibraryPath(target)) throw new WorkAreaError("denied", "Read-only");
      if (file.paths.some((path) => isCopilotRulesFile(path) || !within(allowed, path))) {
        throw new WorkAreaError("approval", "Needs user approval");
      }
    }
    return file;
  }

  return async (input) => {
    const parsed = command.safeParse(input);
    if (!parsed.success) return { kind: "refused", code: "invalid" };
    const request = parsed.data;
    let target = request.arguments.path;
    try {
      target = address(target);
      const file = authorize(target, request.name === "propose_edit_file");
      if (request.name === "read_space_file") {
        reads.set(target, file.revision);
        return { kind: "read", path: target, content: file.content };
      }
      const expected = reads.get(target);
      if (expected === undefined) return { kind: "refused", code: "invalid" };
      const callId = randomUUID();
      const receipt = await backend.stage(
        { set, turnId, callId },
        [{ kind: "replace", path: target, expected, content: request.arguments.newContent }],
        () => {
          authorize(target, true);
        },
      );
      return { kind: "staged", callId, receipt };
    } catch (error) {
      const code = error instanceof WorkAreaError ? error.code : "storage";
      if (code === "approval") return { kind: "approval", path: target };
      return { kind: "refused", code };
    }
  };
}

/** Bind one provider session to one Pragma thread. Each turn gets fresh
 * authority and full reads, even when the provider resumes a conversation. */
export function createAgentHost(backend: StagingBackend, thread: WorkThread, adapter: AgentAdapter): AgentHost {
  let sessionId: string | undefined;
  let running = false;
  return {
    async prompt({ turnId, prompt, signal, grants, progress }) {
      if (running) throw new WorkAreaError("busy", "A turn is running");
      if (signal.aborted) return { status: "cancelled" };
      let active = true;
      const live = () => active && !signal.aborted;
      const access = () => {
        if (!live()) return undefined;
        const current = grants(thread);
        if (!current) active = false;
        return current;
      };
      if (!access()) throw new WorkAreaError("denied", "Tool access revoked");
      const set = backend.begin(thread);
      running = true;
      try {
        const outcome = await adapter.run({
          prompt,
          sessionId,
          signal,
          progress(text) {
            if (live()) progress?.(text);
          },
          invoke: editorTools(backend, set, turnId, access),
        });
        sessionId = outcome.sessionId ?? sessionId;
        return signal.aborted ? { status: "cancelled", sessionId } : outcome;
      } finally {
        active = false;
        running = false;
      }
    },
  };
}
