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
import { parseTableFile } from "../../protocol/tableFile.ts";
import { serializeTableFile } from "../../protocol/tableHtml.ts";
import {
  emptyTable,
  holdsPath,
  isFountainFile,
  isMarkdownFile,
  isTableFile,
  unusedRowId,
} from "../../protocol/types.ts";
import { type PendingSet, type SpaceFS, WorkAreaError, type WorkAreaFailure, type WorkThread } from "./spaceFS.ts";
import type { Receipt, StagingBackend } from "./stagingBackend.ts";

const path = z.string().min(1);
export const agentInputs = {
  list_space_files: z.strictObject({ path: z.string() }),
  read_space_file: z.strictObject({ path }),
  propose_create_document: z.strictObject({ path, content: z.string() }),
  propose_edit_file: z.strictObject({ path, newContent: z.string() }),
};
const command = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("list_space_files"), arguments: agentInputs.list_space_files }),
  z.strictObject({ name: z.literal("read_space_file"), arguments: agentInputs.read_space_file }),
  z.strictObject({ name: z.literal("propose_create_document"), arguments: agentInputs.propose_create_document }),
  z.strictObject({ name: z.literal("propose_edit_file"), arguments: agentInputs.propose_edit_file }),
]);

export type AgentCommand = z.infer<typeof command>;
export type CommandResult =
  | { kind: "list"; paths: string[]; more: boolean }
  | { kind: "read"; path: string; content: string }
  | { kind: "staged"; callId: string; receipt: Receipt }
  | { kind: "approval"; path: string }
  | { kind: "refused"; code: Exclude<WorkAreaFailure, "approval"> };

export interface AgentRequest {
  readonly prompt: string;
  readonly sessionId?: string;
  readonly signal: AbortSignal;
  readonly writable: boolean;
  revoke(): void;
  progress(text: string): void;
  invoke(command: AgentCommand): Promise<CommandResult>;
}

export interface AgentOutcome {
  readonly status: "completed" | "cancelled" | "failed";
  readonly sessionId?: string;
  readonly reason?: string;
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

function address(input: string, folder = false): string {
  let rooted: RootedPath;
  try {
    rooted = parseRootedPath(input);
  } catch {
    throw new WorkAreaError("invalid", "Invalid file address");
  }
  if ((!rooted.path && !folder) || rooted.path.split("/").some(illegalEntryNameReason)) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  return formatRootedPath(rooted);
}

function within(folders: readonly string[], path: string): boolean {
  return folders.some((folder) => isWithinAddress(folder, path));
}

function supportedDocument(path: string) {
  return isMarkdownFile(path) || isFountainFile(path) || isTableFile(path);
}

function visibleFile(view: SpaceFS, kept: SpaceFS, target: string, access: AgentGrants) {
  if (!within(access.read, target)) throw new WorkAreaError("unavailable", "No such file");
  const file = view.stat(target, "literal");
  if (file?.kind !== "file" || file.sources?.some((path) => !within(access.read, path))) {
    throw new WorkAreaError("unavailable", "No such file");
  }
  // A pending rename can change which parser checks privacy. Test the working
  // bytes under every spelling and preserve the restrictions of kept files.
  const paths = [target, ...(file.sources ?? [])];
  if (!paths.every(supportedDocument)) throw new WorkAreaError("unavailable", "No such file");
  const content = view.readText(target);
  if (
    content.includes("\0") ||
    (paths.some(isCopilotRulesFile) && file.revision !== kept.stat(target)?.revision) ||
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

function listing(view: SpaceFS, kept: SpaceFS, target: string, access: AgentGrants): CommandResult {
  if (!within(access.read, target)) throw new WorkAreaError("unavailable", "No such folder");
  const paths: string[] = [];
  let size = 0;
  for (const entry of view.list(target)) {
    if (entry.kind === "file") {
      if (!supportedDocument(entry.path) || isCopilotRulesFile(entry.path)) continue;
      try {
        visibleFile(view, kept, entry.path, access);
      } catch (error) {
        if (error instanceof WorkAreaError && error.code === "unavailable") continue;
        throw error;
      }
    }
    size += entry.path.length + 1;
    if (size > 20_000) return { kind: "list", paths, more: true };
    paths.push(entry.path + (entry.kind === "directory" ? "/" : ""));
  }
  return { kind: "list", paths, more: false };
}

function allowEdit(access: AgentGrants, paths: readonly string[]) {
  const allowed = access.edit;
  if (!allowed || paths.some(isLibraryPath)) throw new WorkAreaError("denied", "Read-only");
  if (paths.some((path) => isCopilotRulesFile(path) || !within(allowed, path))) {
    throw new WorkAreaError("approval", "Needs user approval");
  }
}

// The general reader tolerates markup it cannot preserve. Only accept tables
// that round-trip, without linked actions, path dependencies or schema edits.
function tableContent(text: string, before?: string) {
  const table = parseTableFile(text);
  const prior = before === undefined ? undefined : parseTableFile(before);
  const invalid = () => new WorkAreaError("invalid", "Unsupported Table change");
  if (
    !table?.columns.length ||
    table.links?.length ||
    table.version !== emptyTable().version ||
    serializeTableFile(table).trim() !== text.trim()
  )
    throw invalid();
  if (
    before !== undefined &&
    (!prior ||
      serializeTableFile(prior).trim() !== before.trim() ||
      serializeTableFile({ ...table, rows: [] }) !== serializeTableFile({ ...prior, rows: [] }))
  )
    throw invalid();
  const fields = new Set<string>();
  for (const column of table.columns) {
    if (
      !column.id.trim() ||
      fields.has(column.id) ||
      holdsPath(column.type) ||
      column.unknownType ||
      column.unknownAttributes ||
      column.mediaFolder
    )
      throw invalid();
    fields.add(column.id);
  }
  if (
    table.metadata?.length ||
    [...(table.card ?? []), ...(table.smallCard ?? [])].some((tile) => "field" in tile && !fields.has(tile.field))
  )
    throw invalid();
  const ids = new Set<string>();
  for (const row of table.rows) {
    if (!row.id) continue;
    if (!row.id.trim() || ids.has(row.id)) throw invalid();
    ids.add(row.id);
  }
  for (const row of prior?.rows ?? []) if (row.id) ids.add(row.id);
  for (const row of table.rows) {
    if (row.id) continue;
    row.id = unusedRowId(ids);
    ids.add(row.id);
  }
  return serializeTableFile(table);
}

function checkedText(target: string, content: string, before?: string) {
  if (
    !supportedDocument(target) ||
    content.includes("\0") ||
    !content.isWellFormed() ||
    isPrivateContent(target, content)
  ) {
    throw new WorkAreaError("invalid", "Unsupported document");
  }
  return isTableFile(target) ? tableContent(content, before) : content;
}

function editorTools(
  backend: StagingBackend & { refresh?(): Promise<void> },
  set: PendingSet,
  turnId: string,
  grants: () => AgentGrants | undefined,
): AgentRequest["invoke"] {
  const reads = new Map<string, string>();
  function current() {
    const access = grants();
    if (!access) throw new WorkAreaError("denied", "Tool access revoked");
    backend.review(set);
    return { access, view: backend.working(set.sandboxId), kept: backend.kept() };
  }

  function replacement(target: string) {
    const { access, view, kept } = current();
    const file = visibleFile(view, kept, target, access);
    allowEdit(access, file.paths);
    return file;
  }

  function creation(target: string) {
    const { access, view, kept } = current();
    if (!within(access.read, target)) throw new WorkAreaError("unavailable", "No such folder");
    allowEdit(access, [target]);
    if (view.stat(target, "as-spelled") || kept.stat(target, "as-spelled")) {
      throw new WorkAreaError("conflict", "Destination unavailable");
    }
  }

  async function invoke(input: AgentCommand, priorReads: ReadonlyMap<string, string>): Promise<CommandResult> {
    const parsed = command.safeParse(input);
    if (!parsed.success) return { kind: "refused", code: "invalid" };
    const request = parsed.data;
    let target = request.arguments.path;
    try {
      target = address(target, request.name === "list_space_files");
      if (!grants()) throw new WorkAreaError("denied", "Tool access revoked");
      await backend.refresh?.();
      if (request.name === "list_space_files") {
        const { access, view, kept } = current();
        return listing(view, kept, target, access);
      }
      if (request.name === "read_space_file") {
        const { access, view, kept } = current();
        const file = visibleFile(view, kept, target, access);
        reads.set(target, file.revision);
        return { kind: "read", path: target, content: file.content };
      }
      const callId = randomUUID();
      if (request.name === "propose_create_document") {
        creation(target);
        const content = checkedText(target, request.arguments.content);
        const receipt = await backend.stage(
          { set, turnId, callId },
          [{ kind: "create", path: target, content }],
          () => {
            creation(target);
          },
        );
        return { kind: "staged", callId, receipt };
      }
      const file = replacement(target);
      const expected = priorReads.get(target);
      if (expected === undefined) return { kind: "refused", code: "invalid" };
      if (expected !== file.revision) return { kind: "refused", code: "conflict" };
      const content = checkedText(target, request.arguments.newContent, file.content);
      const receipt = await backend.stage(
        { set, turnId, callId },
        [{ kind: "replace", path: target, expected, content }],
        () => {
          replacement(target);
        },
      );
      return { kind: "staged", callId, receipt };
    } catch (error) {
      const code = error instanceof WorkAreaError ? error.code : "storage";
      if (code === "approval") return { kind: "approval", path: target };
      return { kind: "refused", code };
    }
  }

  // Parallel calls must not see a half-refreshed grant or use another
  // concurrent call's read as the basis for a blind replacement.
  let ready = Promise.resolve();
  return (input) => {
    const priorReads = new Map(reads);
    const result = ready.then(() => invoke(input, priorReads));
    ready = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

/** Bind one provider session to one Pragma thread. Each turn gets fresh
 * authority and full reads, even when the provider resumes a conversation. */
export function createAgentHost(
  backend: StagingBackend,
  thread: WorkThread,
  adapter: AgentAdapter,
  sessionId?: string,
): AgentHost {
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
      const initial = access();
      if (!initial) throw new WorkAreaError("denied", "Tool access revoked");
      const set = backend.begin(thread);
      running = true;
      try {
        const outcome = await adapter.run({
          prompt,
          sessionId,
          signal,
          writable: !!initial.edit?.length,
          revoke() {
            active = false;
          },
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
