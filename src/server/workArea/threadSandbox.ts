import { createHash, randomUUID } from "node:crypto";
import type { ChatImageSaveRequestBody, ThreadReviewRequestBody } from "../../protocol/api.ts";
import { isAssistantRulesFile } from "../../protocol/assistantRules.ts";
import { copyName, entryNameKey } from "../../protocol/entryName.ts";
import { basenameOf, isLibraryPath, isWithinAddress } from "../../protocol/rootedPath.ts";
import { isFlowFile, rasterImageMediaTypeForPath, splitDocumentName } from "../../protocol/types.ts";
import { contentFiles } from "../contentFiles.ts";
import { resolveRootedPath } from "../rootedFiles.ts";
import { chatImageNames, type ThreadEvent, threadAllowances, threadScope } from "../threadLog.ts";
import { isChatImageName, readThreadInView, threadStore } from "../threadStore.ts";
import { type AgentGrants, prepareFlow, supportedDocument } from "./agentHost.ts";
import type { EditorSandbox } from "./editorSandbox.ts";
import { check } from "./spaceSnapshot.ts";
import type { Review, StagingBackend } from "./stagingBackend.ts";

export async function boundThread(host: EditorSandbox, id: string): Promise<ThreadEvent[]> {
  const events = await readThreadInView(host.spaceId, id, host.sandboxId);
  check(events, "unavailable", "No such sandbox thread");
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

export function threadReadFolders(root: string, events: readonly ThreadEvent[]) {
  const scope = scopeFolder(root, threadScope(events));
  const allowed = threadAllowances(events).filter((folder) => {
    try {
      return !isLibraryPath(folder) && scopeFolder(root, folder) === folder;
    } catch {
      return false;
    }
  });
  return [scope, ...allowed];
}

// The stored thread selects its scope. Re-read it with the staging lock held
// so a permission withdrawal during a model call also applies to its result.
export async function openThreadSandbox(
  root: string,
  host: EditorSandbox,
  id: string,
  deciding?: ThreadReviewRequestBody["action"],
) {
  let current: AgentGrants | undefined;
  let origin: string | undefined;
  let initial: string[] | undefined;
  const backend = await host.backend(async () => {
    current = undefined;
    const events = await boundThread(host, id);
    if (deciding === "discard") return;
    const folders = threadReadFolders(root, events);
    origin ??= folders[0];
    check(folders[0] === origin, "denied", "The thread folder changed.");
    initial ??= folders;
    const permitted = initial.filter((folder) => folders.includes(folder));
    current = { read: permitted, edit: permitted };
  }, deciding && id);
  const thread = backend.thread(id, host.sandboxId);
  function authorize(path: string): undefined {
    check(
      current?.edit?.some((folder) => isWithinAddress(folder, path)) && !isAssistantRulesFile(path),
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
      const permitted = operation.actor === "job" ? !!rasterImageMediaTypeForPath(path) : supportedDocument(path);
      check(permitted && !from && after?.kind === "file", "denied", "This change requires a different review.");
    }
  }
}

// Rebuild pins from the review's own files. Another thread can supply
// a dependency in the shared working view that this Keep cannot publish.
async function reviewFlows(backend: StagingBackend, review: Review, access?: AgentGrants) {
  const paths = new Set(review.operations.flatMap((op) => op.changes.map((change) => change.path)).filter(isFlowFile));
  if (!paths.size) return [];
  check(access, "denied", "The thread no longer has access.");
  const view = backend.reviewView(review.set);
  const kept = backend.kept();
  const flows = [];
  for (const path of paths) {
    const content = view.readText(path);
    const before = kept.stat(path) ? kept.readText(path) : undefined;
    const flow = await prepareFlow(view, kept, access, path, content, before);
    check(
      !flow.problems.length && flow.content === content,
      "conflict",
      "The Flow or its dependencies changed. Review it again.",
    );
    flows.push(flow);
  }
  return flows;
}

export async function decideThread(
  root: string,
  host: EditorSandbox,
  { id, setId, version, action }: ThreadReviewRequestBody,
) {
  async function needsLease() {
    const events = await boundThread(host, id);
    return events.find((event) => event.type === "created")?.agent !== undefined;
  }
  async function decide() {
    const { backend, authorize, grants } = await openThreadSandbox(root, host, id, action);
    const review = backend.pendingReview(id);
    check(
      review && review.set.setId === setId && review.version === version,
      "conflict",
      "This thread changed. Review its latest edits.",
    );
    if (action === "keep") validateChanges(review, authorize);
    const flows = action === "keep" ? await reviewFlows(backend, review, grants()) : [];
    return backend.decide(review, action, (result) => {
      validateChanges(review, authorize);
      for (const flow of flows) flow.verify(result, grants());
    });
  }
  return host.withAgentTurn(id, decide, needsLease);
}

// The original stays in thread storage. Only images recorded in the thread
// can be copied, and a retry must never create a second pending copy.
export async function stageChatImage(
  root: string,
  host: EditorSandbox,
  { id, image, folder }: ChatImageSaveRequestBody,
) {
  check(isChatImageName(image), "invalid", "Expected a chat image.");
  const events = await boundThread(host, id);
  check(chatImageNames(events).includes(image), "unavailable", "No such chat image");
  const { backend, thread, authorize } = await openThreadSandbox(root, host, id);
  const set = backend.begin(thread);
  const parent = scopeFolder(root, folder);
  authorize(parent ? `${parent}/${image}` : image);
  const data = await threadStore().readFile(host.spaceId, id, image, { sandboxId: host.sandboxId });
  check(data, "unavailable", "No such chat image");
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
