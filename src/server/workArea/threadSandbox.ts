import { loadGlobalConfig, spaceTrust } from "../../config/loadConfig.ts";
import { isSpaceSkillAddress } from "../../protocol/agentsAddress.ts";
import type { ChatImageSaveRequestBody, ThreadReviewRequestBody, ThreadReviewResponse } from "../../protocol/api.ts";
import { isAssistantRulesFile } from "../../protocol/assistantRules.ts";
import { copyName, entryNameKey } from "../../protocol/entryName.ts";
import { basenameOf, formatRootedPath, isLibraryPath, isWithinAddress } from "../../protocol/rootedPath.ts";
import { rootedScopeOf } from "../../protocol/scopes.ts";
import { rasterImageMediaTypeForPath, splitDocumentName } from "../../protocol/types.ts";
import { contentFiles } from "../contentFiles.ts";
import { libraryRows, readableLibraries } from "../libraries.ts";
import { resolveRootedPath } from "../rootedFiles.ts";
import { chatImageNames, type ThreadEvent, threadAllowances, threadScope } from "../threadLog.ts";
import { isChatImageName, readThreadInView, threadStore } from "../threadStore.ts";
import { rootScopesOnDisk } from "../tree.ts";
import { type AgentGrants, flowAccess, isOutside, refitFlow, supportedDocument, waitingFlows } from "./agentHost.ts";
import type { EditorSandbox } from "./editorSandbox.ts";
import type { PendingSet } from "./spaceFS.ts";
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

const libraryAddresses = (root: string) =>
  readableLibraries(libraryRows(root).libraries).map(({ id }) => formatRootedPath({ root: { library: id }, path: "" }));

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
    // The built-in assistant reads all the user lets an assistant see. What
    // another agent reads leaves for a company the user reached another way,
    // so it keeps to the thread's folders, one this version doesn't know too.
    const bound = events.some((event) => event.type === "created" && event.agent);
    const read = bound ? permitted : ["", ...libraryAddresses(root)];
    // A skill steers whoever follows it, so none reaches an agent in a space
    // nobody trusted, nor changes from a thread there.
    const skills = !bound && spaceTrust(loadGlobalConfig(), root) === true;
    current = { read, edit: permitted, skills };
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

/** Marks each change outside the thread's folders with the scope it falls in,
 * which the user can let the thread change. */
export function withOutside(
  root: string,
  events: readonly ThreadEvent[],
  review: ThreadReviewResponse,
): ThreadReviewResponse {
  let edit: string[];
  try {
    edit = threadReadFolders(root, events);
  } catch {
    // The thread's folder is gone. Its changes can still be read and
    // discarded, and Keep says why it can't take them.
    return review;
  }
  const access = { read: [], edit };
  const scopeOf = (path: string) => rootedScopeOf(rootScopesOnDisk(root, path), path);
  return {
    ...review,
    changes: review.changes.map((change) =>
      isOutside(access, change.path) ? { ...change, outside: scopeOf(change.path) } : change,
    ),
  };
}

// Keep accepts what the screen showed, in any folder of the space, and gives
// no access for later. A folder taken back since would slip by as the
// thread's own, so each change outside must have been shown as outside.
function validateChanges(review: Review, access: AgentGrants | undefined, shown: readonly string[]): undefined {
  check(access, "denied", "The thread no longer has access.");
  for (const operation of review.operations) {
    for (const { path, after, from } of operation.changes) {
      check(
        !isOutside(access, path) || shown.includes(path),
        "conflict",
        "What this thread can change is different now. Review its changes again.",
      );
      check(
        !isSpaceSkillAddress(path) || access.skills,
        "denied",
        "This space isn't trusted, so its skills can't change from a thread.",
      );
      const typed = operation.by.kind === "assistant" || operation.by.kind === "user";
      const permitted =
        after?.kind === "directory" || (typed ? supportedDocument(path) : !!rasterImageMediaTypeForPath(path));
      check(permitted && !from && after, "denied", "This change requires a different review.");
    }
  }
}

// Rebuild pins from the review's own files. Another thread can supply
// a dependency in the shared working view that this Keep cannot publish.
//
// The user keeps the text they saw. A Flow whose Table changed under it, by
// their own edit or outside the thread, is brought up to date for them to
// look at again: refused alone, it could never be kept.
async function reviewFlows(backend: StagingBackend, set: PendingSet, grants: () => AgentGrants | undefined) {
  const access = grants();
  check(access, "denied", "The thread no longer has access.");
  const flows = await waitingFlows(backend, set, access);
  const unfit = flows.find(({ flow }) => flow.problems.length);
  check(
    !unfit,
    "conflict",
    `“${basenameOf(unfit?.path ?? "")}” no longer fits the files it uses: ${unfit?.flow.problems[0]} Ask the assistant to fix it.`,
  );
  const stale = flows.filter((each) => each.stale);
  for (const each of stale) await refitFlow(backend, set, each, grants);
  check(
    !stale.length,
    "conflict",
    `A file “${basenameOf(stale[0]?.path ?? "")}” uses has changed, so the Flow was brought up to date. Review it again.`,
  );
  return flows;
}

export async function decideThread(
  root: string,
  host: EditorSandbox,
  { id, setId, version, action, outside }: ThreadReviewRequestBody,
) {
  async function decide() {
    const { backend, grants } = await openThreadSandbox(root, host, id, action);
    const review = backend.pendingReview(id);
    check(
      review && review.set.setId === setId && review.version === version,
      "conflict",
      "This thread changed. Review its latest edits.",
    );
    if (action === "keep") validateChanges(review, grants(), outside);
    const flows = action === "keep" ? await reviewFlows(backend, review.set, grants) : [];
    return backend.decide(review, action, (result) => {
      const access = grants();
      validateChanges(review, access, outside);
      for (const { path, flow } of flows) flow.verify(result, access && flowAccess(access, path));
    });
  }
  return host.withAgentTurn(id, decide, () => boundThread(host, id));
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
  const review = backend.review(set);
  const working = backend.working().list(parent);
  const taken = new Set([...working, ...review.jobs].map(({ path }) => entryNameKey(basenameOf(path))));
  const { stem, extension } = splitDocumentName(image);
  const name = taken.has(entryNameKey(image)) ? copyName(stem, extension, taken) : image;
  const path = parent ? `${parent}/${name}` : name;
  const { paths } = await backend.savePicture({ set, image, path }, data.data, authorize);
  return paths[0];
}
