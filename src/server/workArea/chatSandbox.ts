import { createHash, randomUUID } from "node:crypto";
import { type ChatImageSaveRequestBody, type ChatReviewRequestBody, isClaudeAgent } from "../../protocol/api.ts";
import { isCopilotRulesFile } from "../../protocol/copilotRules.ts";
import { copyName, entryNameKey } from "../../protocol/entryName.ts";
import { basenameOf, isLibraryPath, isWithinAddress } from "../../protocol/rootedPath.ts";
import { fileKindForPath, rasterImageMediaTypeForPath, splitDocumentName } from "../../protocol/types.ts";
import { type ChatEvent, chatAllowances, chatSandboxId, chatScope } from "../chatLog.ts";
import { chatStore, isChatImageName } from "../chatStore.ts";
import { contentFiles } from "../contentFiles.ts";
import { resolveRootedPath } from "../rootedFiles.ts";
import type { AgentGrants } from "./agentHost.ts";
import type { EditorSandbox } from "./editorSandbox.ts";
import { check } from "./spaceSnapshot.ts";
import type { Review } from "./stagingBackend.ts";

export async function boundChat(host: EditorSandbox, id: string): Promise<ChatEvent[]> {
  const events = await chatStore().read(host.spaceId, id);
  check(events && chatSandboxId(events) === host.sandboxId, "unavailable", "No such sandbox thread");
  return events;
}

export function scopeFolder(root: string, input: string): string {
  check(!isLibraryPath(input), "denied", "Sandbox changes are limited to space folders.");
  const resolved = resolveRootedPath(root, input, "read");
  check(
    contentFiles.statSync(resolved.filePath, { throwIfNoEntry: false })?.isDirectory(),
    "denied",
    "The thread folder is unavailable.",
  );
  return resolved.rooted.path;
}

// The stored thread selects its scope. Re-read it with the staging lock held
// so a permission withdrawal during a model call also applies to its result.
export async function openChatSandbox(root: string, host: EditorSandbox, id: string, discard = false) {
  let current: AgentGrants | undefined;
  let origin: string | undefined;
  let initial: string[] | undefined;
  const backend = await host.backend(async () => {
    current = undefined;
    const events = await boundChat(host, id);
    if (discard) return;
    const scope = scopeFolder(root, chatScope(events));
    origin ??= scope;
    check(scope === origin, "denied", "The thread folder changed.");
    const allowed = chatAllowances(events).filter((folder) => {
      try {
        return !isLibraryPath(folder) && scopeFolder(root, folder) === folder;
      } catch {
        return false;
      }
    });
    const folders = [scope, ...allowed];
    initial ??= folders;
    const permitted = initial.filter((folder) => folders.includes(folder));
    current = { read: permitted, edit: permitted };
  });
  const thread = backend.thread(id, host.sandboxId);
  function authorize(path: string): undefined {
    check(
      current?.edit?.some((folder) => isWithinAddress(folder, path)) && !isCopilotRulesFile(path),
      "denied",
      "The thread no longer has access to this path.",
    );
  }
  return { backend, thread, authorize, grants: () => current };
}

function validateChanges(review: Review, authorize: (path: string) => void): undefined {
  for (const operation of review.operations) {
    for (const { path, after, from } of operation.changes) {
      authorize(path);
      const permitted =
        operation.actor === "job"
          ? !!rasterImageMediaTypeForPath(path)
          : ["note", "screenplay", "table"].includes(fileKindForPath(path) ?? "");
      check(permitted && !from && after?.kind === "file", "denied", "This change requires a different review.");
    }
  }
}

export async function decideChat(
  root: string,
  host: EditorSandbox,
  { id, setId, version, action }: ChatReviewRequestBody,
) {
  async function needsLease() {
    const events = await boundChat(host, id);
    return isClaudeAgent(events.find((event) => event.type === "created")?.agent);
  }
  async function decide() {
    const { backend, authorize } = await openChatSandbox(root, host, id, action === "discard");
    const review = backend.pendingReview(id);
    check(
      review && review.set.setId === setId && review.version === version,
      "conflict",
      "This thread changed. Review its latest edits.",
    );
    return backend.decide(review, action, () => validateChanges(review, authorize));
  }
  return host.withAgentTurn(id, decide, needsLease);
}

// The paid generation stays in chat storage. Saving a copy is a separate,
// replayable output. A retry must never spend another credit or change sets.
export async function stageChatImage(
  root: string,
  host: EditorSandbox,
  { id, image, folder }: ChatImageSaveRequestBody,
) {
  check(isChatImageName(image), "invalid", "Expected a generated image.");
  const events = await boundChat(host, id);
  check(
    events.some((event) => event.type === "image" && event.name === image),
    "unavailable",
    "No such generated image",
  );
  const { backend, thread, authorize } = await openChatSandbox(root, host, id);
  const set = backend.begin(thread);
  const parent = scopeFolder(root, folder);
  authorize(parent ? `${parent}/${image}` : image);
  const data = await chatStore().readFile(host.spaceId, id, image);
  check(data, "unavailable", "No such generated image");
  const inputs = createHash("sha256")
    .update(JSON.stringify([set, image, parent]))
    .update(data.data)
    .digest("hex");
  const review = backend.review(set);
  const completed = review.operations.find((op) => op.actor === "job" && op.callId === inputs);
  if (completed) {
    const path = completed.changes[0].path;
    authorize(path);
    return path;
  }
  let job = review.jobs.find((item) => item.inputs === inputs);
  if (!job) {
    const taken = new Set(
      backend
        .working()
        .list(parent)
        .map((entry) => entryNameKey(basenameOf(entry.path))),
    );
    for (const item of review.jobs) taken.add(entryNameKey(basenameOf(item.path)));
    const { stem, extension } = splitDocumentName(image);
    const name = taken.has(entryNameKey(image)) ? copyName(stem, extension, taken) : image;
    const path = parent ? `${parent}/${name}` : name;
    job = { set, path, turnId: randomUUID(), callId: inputs, jobId: randomUUID(), inputs };
    await backend.reserveJob(job, () => authorize(path));
  }
  const { path } = job;
  await backend.settleJob(job, data.data, () => authorize(path));
  return path;
}
