import type { ChatReviewChange, ChatReviewResponse, ChatReviewSummary } from "../../src/protocol/api.ts";
import { chatRecoveryUrl, fetchChatReview, postChatReview } from "../core/apiClient.ts";
import { buildCopyButton, countText, el } from "../lib/dom.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { diffLines } from "../lineDiff.ts";
import type { ChatList } from "./chatList.ts";
import { type ChatReviews, sameReview } from "./chatReviews.ts";
import type { ChatTurns } from "./chatTurns.ts";
import type { DialogService } from "./dialog.ts";
import { describeUnsaved, type SaveQueueState } from "./saveQueue.ts";

interface ReviewDeps {
  reviews: ChatReviews;
  turns?: ChatTurns;
  agentName(): string;
  list: ChatList;
  dialog: Pick<DialogService, "confirm">;
  flushPendingSave(): Promise<SaveQueueState | undefined>;
  openThread(id: string): Promise<void>;
}

const actorNames = { user: "You", job: "Background job" };
const kinds = { create: "Added", edit: "Edited", delete: "Deleted", folder: "New folder" };

function preview({ kind, before, after }: ChatReviewChange): HTMLElement {
  if ((kind !== "create" && before === undefined) || (kind !== "delete" && after === undefined)) {
    return el("div", "caption", "No text preview available");
  }
  const block = el("pre", "chat-review-text");
  // Keep long files selectable without a DOM node or diff operation per line.
  if ((before?.length ?? 0) + (after?.length ?? 0) > 128 * 1024) {
    if (before !== undefined) block.append(el("span", "chat-review-remove", `Before\n${before}\n`));
    if (after !== undefined) block.append(el("span", "chat-review-add", `After\n${after}`));
    return block;
  }
  const signs = { add: "+ ", remove: "− ", equal: "  " };
  for (const line of diffLines(before ?? "", after ?? "")) {
    block.append(el("span", `chat-review-${line.type}`, `${signs[line.type]}${line.text}\n`));
  }
  if (!block.childNodes.length) block.textContent = "Empty file";
  return block;
}

function changeRow(change: ChatReviewChange, agent: string): HTMLDetailsElement {
  const row = el("details", "chat-review-row");
  const name = el("summary", "", change.path);
  const actors = change.actors.map((actor) => (actor === "agent" ? agent : actorNames[actor]));
  name.append(el("span", "caption", [kinds[change.kind], ...actors].join(" · ")));
  row.append(name);
  row.addEventListener("toggle", () => {
    if (row.open && !name.nextSibling) {
      row.append(change.kind === "folder" ? el("div", "caption", "Folder created") : preview(change));
    }
  });
  return row;
}

function recoveredRow(id: string, { path, revision, text }: ChatReviewResponse["recovered"][number], version: number) {
  const row = el("details", "chat-review-row");
  const download = el("a", "chat-review-download", "Download");
  download.href = chatRecoveryUrl(id, revision);
  download.download = "";
  const name = el("summary", "", path);
  name.append(el("span", "caption", `Version ${version}`));
  row.append(name, download);
  if (text !== undefined)
    row.append(
      buildCopyButton("", () => text),
      el("pre", "chat-review-text", text),
    );
  return row;
}

function label(review: ChatReviewSummary) {
  const parts: string[] = [];
  if (review.setId) parts.push(countText(review.changes.length, "pending change"));
  if (review.jobs) parts.push(countText(review.jobs, "running job"));
  if (review.recoveries) parts.push(countText(review.recoveries, "recovered edit"));
  return parts.join(" · ");
}

/** Only the showing thread has a live decision. A poll or thread switch
 * takes the old controls away, even while confirmation or a save is pending. */
export function createChatReviewPanel({
  reviews,
  turns,
  agentName,
  list,
  dialog,
  flushPendingSave,
  openThread,
}: ReviewDeps): HTMLElement {
  const panel = el("section", "chat-review");
  panel.hidden = true;
  panel.setAttribute("aria-label", "Thread changes");
  let showing: ChatReviewSummary | undefined;
  let reveal: ((path: string) => void) | undefined;
  let syncActions: (() => void) | undefined;

  function refresh() {
    const next = reviews.thread(list.get().showing);
    if (next === showing) {
      syncActions?.();
      return;
    }
    const previous = showing;
    showing = next;
    syncActions = undefined;
    reveal = undefined;
    const open = previous?.id === next?.id ? panel.querySelector("details")?.open : undefined;
    panel.replaceChildren();
    panel.hidden = !next;
    if (!next) return;
    const group = el("details", "chat-review-group");
    group.open = open ?? !!next.setId;
    const body = el("div", "chat-review-body");
    group.append(el("summary", "", label(next)), body);
    panel.append(group);
    let requested: string | undefined;
    const rows = new Map<string, HTMLDetailsElement>();
    reveal = (path) => {
      requested = path;
      group.open = true;
      const row = rows.get(path);
      if (row) {
        row.open = true;
        row.scrollIntoView?.({ block: "nearest" });
      }
    };

    const load = async () => {
      body.textContent = "Loading changes…";
      try {
        const detail = await fetchChatReview(next.id);
        if (group.parentNode !== panel) return;
        if (!sameReview(detail, next)) {
          reviews.refresh();
          throw new Error("The thread changed. Review the latest version before deciding.");
        }
        body.replaceChildren();
        for (const change of detail.changes) {
          const row = changeRow(change, agentName());
          rows.set(change.path, row);
          body.append(row);
        }
        for (const job of detail.pendingJobs) body.append(el("div", "caption", `Waiting for ${job}`));
        if (detail.setId) actions(body, detail, detail.setId);
        if (detail.recovered.length) {
          body.append(el("div", "section-label", "Your recovered edits"));
          const versions = new Map<string, number>();
          for (const { path } of detail.recovered) versions.set(path, (versions.get(path) ?? 0) + 1);
          for (const copy of detail.recovered) {
            const version = versions.get(copy.path) ?? 1;
            body.append(recoveredRow(detail.id, copy, version));
            versions.set(copy.path, version - 1);
          }
        }
        if (requested) reveal?.(requested);
      } catch (error) {
        const retry = el("button", "btn", "Retry");
        retry.type = "button";
        retry.addEventListener("click", () => void load());
        body.replaceChildren(
          createInlineError({ message: error instanceof Error ? error.message : "Couldn't load changes." }),
          retry,
        );
      }
    };
    if (group.open) void load();
    else group.addEventListener("toggle", () => void load(), { once: true });
  }

  function actions(body: HTMLElement, detail: ChatReviewResponse, setId: string) {
    const { id, version, jobs } = detail;
    const bar = el("div", "chat-review-actions");
    const keep = el("button", "btn primary", "Keep");
    const discard = el("button", "btn", "Discard");
    const notice = el("div");
    keep.type = discard.type = "button";
    bar.append(el("span", "caption", "All staged edits"), discard, keep);
    body.append(notice, bar);
    let busy = false;
    const working = () => list.get().working?.chat === id || !!turns?.busy(id);
    const sync = () => {
      discard.disabled = busy || working();
      keep.disabled = discard.disabled || jobs > 0;
    };
    syncActions = sync;
    sync();
    async function decide(action: "keep" | "discard") {
      if (busy || working() || !panel.contains(keep)) return;
      busy = true;
      sync();
      notice.replaceChildren();
      try {
        if (
          action === "discard" &&
          !(await dialog.confirm({
            title: "Discard all staged changes in this thread?",
            message:
              "This removes all pending changes from the sandbox. You can recover your own edits in this thread.",
            confirmLabel: "Discard",
            danger: true,
          }))
        )
          return;
        if (!panel.contains(bar) || working()) return;
        const dirty = await flushPendingSave();
        if (dirty) throw new Error(describeUnsaved(dirty, "deciding these changes"));
        if (!panel.contains(bar) || working()) return;
        await postChatReview({ id, setId, version, action });
        bar.replaceChildren(el("span", "caption", action === "keep" ? "Changes kept" : "Changes discarded"));
        reviews.refresh();
      } catch (error) {
        notice.append(
          createInlineError({ message: error instanceof Error ? error.message : "Couldn't decide changes." }),
        );
        reviews.refresh();
      } finally {
        busy = false;
        sync();
      }
    }
    keep.addEventListener("click", () => void decide("keep"));
    discard.addEventListener("click", () => void decide("discard"));
  }

  list.subscribe(refresh);
  reviews.subscribe(refresh);
  turns?.subscribe(refresh);
  reviews.onOpen(async (id, path) => {
    await openThread(id);
    if (showing?.id === id) reveal?.(path);
  });
  return panel;
}
