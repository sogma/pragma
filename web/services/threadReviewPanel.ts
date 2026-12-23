import { isSpaceSkillAddress } from "../../src/protocol/agentsAddress.ts";
import type { ThreadReviewChange, ThreadReviewResponse, ThreadReviewSummary } from "../../src/protocol/api.ts";
import { isAssistantRulesFile } from "../../src/protocol/assistantRules.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import {
  ApiError,
  deleteRecoveredEdits,
  fetchThreadReview,
  postThreadReview,
  threadRecoveryUrl,
} from "../core/apiClient.ts";
import { folderTitle } from "../core/paths.ts";
import { buildCopyButton, countText, el } from "../lib/dom.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { diffLines } from "../lineDiff.ts";
import type { ChatTurns } from "./chatTurns.ts";
import type { DialogService } from "./dialog.ts";
import { describeUnsaved, type SaveQueueState } from "./saveQueue.ts";
import type { ThreadList } from "./threadList.ts";
import { sameReview, type ThreadReviews } from "./threadReviews.ts";

interface ReviewDeps {
  reviews: ThreadReviews;
  turns?: ChatTurns;
  agentName(): string;
  list: ThreadList;
  dialog: Pick<DialogService, "confirm">;
  flushPendingSave(): Promise<SaveQueueState | undefined>;
  openThread(id: string): Promise<void>;
  /** Lets the showing thread change `folder` from now on. It decides nothing
   * already waiting. */
  allow(folder: string): Promise<void>;
  /** Whether the showing thread reads only the folders it changes, so letting
   * it change one lets it read there too. */
  readsOnlyItsFolders(): boolean;
}

export interface ThreadReviewPanel {
  readonly element: HTMLElement;
  /** Reads the changes again, the folders the thread may change being
   * different now. */
  reload(): void;
}

const actorNames = { user: "You", picture: "Saved from the thread", test: "Flow test" };
const kinds = { create: "Added", edit: "Edited", delete: "Deleted", folder: "New folder" };

function preview({ kind, before, after }: ThreadReviewChange): HTMLElement {
  if ((kind !== "create" && before === undefined) || (kind !== "delete" && after === undefined)) {
    return el("div", "caption", "No text preview available");
  }
  const block = el("pre", "thread-review-text");
  // Keep long files selectable without a DOM node or diff operation per line.
  if ((before?.length ?? 0) + (after?.length ?? 0) > 128 * 1024) {
    if (before !== undefined) block.append(el("span", "thread-review-remove", `Before\n${before}\n`));
    if (after !== undefined) block.append(el("span", "thread-review-add", `After\n${after}`));
    return block;
  }
  const signs = { add: "+ ", remove: "− ", equal: "  " };
  for (const line of diffLines(before ?? "", after ?? "")) {
    block.append(el("span", `thread-review-${line.type}`, `${signs[line.type]}${line.text}\n`));
  }
  if (!block.childNodes.length) block.textContent = "Empty file";
  return block;
}

type Allow = Pick<ReviewDeps, "allow" | "readsOnlyItsFolders">;

function rulesNote(path: string): string | undefined {
  if (!isAssistantRulesFile(path)) return;
  return isSpaceSkillAddress(path)
    ? "One of the assistant's skills. It applies once you keep it."
    : "Instructions for the assistant. They apply once you keep them.";
}

/** What a reader decides besides a change's text, in view with its row shut
 * too. */
function changeNotes({ allow, readsOnlyItsFolders }: Allow, name: HTMLElement) {
  const notes = el("div");
  let drawn: string | undefined;

  function outsideNote(folder: string, change: string): HTMLElement {
    const line = el("div", "chat-change-note");
    const button = el("button", "flat-button chat-change-allow", change);
    button.type = "button";
    button.dataset.tooltip = "From now on. What waits here still needs you to keep it.";
    button.addEventListener("click", async () => {
      button.disabled = true;
      notes.querySelector(".inline-error")?.remove();
      try {
        await allow(folder);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Couldn't let the thread change it.";
        notes.append(createInlineError({ message }));
      } finally {
        button.disabled = false;
      }
    });
    line.append(el("span", "", "Outside this thread's context."), button);
    return line;
  }

  return {
    element: notes,
    show({ path, outside }: ThreadReviewChange) {
      const verb = readsOnlyItsFolders() ? "read and change" : "change";
      const words = outside && folderTitle(outside);
      const offer = outside === undefined ? undefined : `Let this thread ${verb} ${words || "the whole space"}`;
      if (offer === drawn && notes.childElementCount) return;
      drawn = offer;
      const focused = notes.contains(document.activeElement);
      const rules = rulesNote(path);
      notes.replaceChildren(
        ...(outside !== undefined && offer ? [outsideNote(outside, offer)] : []),
        ...(rules ? [el("div", "chat-change-note", rules)] : []),
      );
      if (focused && !notes.querySelector("button")) name.focus();
    },
  };
}

/** One changed file. A new version of its text is drawn in place, so a row
 * the reader opened stays open while they type. */
function changeRow(allow: Allow) {
  const row = el("details", "thread-review-row");
  const name = el("summary");
  const content = el("div");
  const notes = changeNotes(allow, name);
  row.append(name, content);
  let change: ThreadReviewChange | undefined;
  let drawn: ThreadReviewChange | undefined;
  const draw = () => {
    if (!row.open || !change || drawn === change) return;
    drawn = change;
    content.replaceChildren(change.kind === "folder" ? el("div", "caption", "Folder created") : preview(change));
  };
  row.addEventListener("toggle", draw);
  return {
    row,
    notes: notes.element,
    show(next: ThreadReviewChange, agent: string) {
      notes.show(next);
      const actors = next.actors.map((actor) => (actor === "assistant" ? agent : actorNames[actor]));
      name.replaceChildren(next.path, el("span", "caption", [kinds[next.kind], ...actors].join(" · ")));
      // Drawing the same text again would drop the reader's selection.
      if (change?.kind === next.kind && change.before === next.before && change.after === next.after) return;
      change = next;
      if (!row.open) content.replaceChildren();
      drawn = undefined;
      draw();
    },
  };
}

function recoveredRow(
  id: string,
  { path, revision, text }: ThreadReviewResponse["recovered"][number],
  remove: () => void,
) {
  const row = el("details", "thread-review-row");
  const download = el("a", "thread-review-download", "Download");
  download.href = threadRecoveryUrl(id, revision);
  download.download = "";
  const name = el("summary", "", path);
  const version = el("span", "caption");
  name.append(version);
  const bar = el("div", "thread-review-actions");
  bar.append(download);
  if (text !== undefined) bar.append(buildCopyButton("", () => text));
  bar.append(removeButton("Delete", remove));
  row.append(name, bar);
  if (text !== undefined) row.append(el("pre", "thread-review-text", text));
  return { row, version, text };
}

function removeButton(name: string, remove: () => void) {
  const button = el("button", "btn danger", name);
  button.type = "button";
  button.addEventListener("click", remove);
  return button;
}

// Moving an element drops its focus, so one already in place stays put.
function arrange(parent: HTMLElement, children: readonly HTMLElement[]) {
  for (const child of [...parent.children]) if (!children.includes(child as HTMLElement)) child.remove();
  for (const [index, child] of children.entries()) {
    if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null);
  }
}

function label(review: ThreadReviewSummary) {
  const parts: string[] = [];
  if (review.setId) parts.push(countText(review.changes.length, "pending change"));
  if (review.jobs) parts.push(countText(review.jobs, "running job"));
  if (review.recoveries) parts.push(countText(review.recoveries, "recovered edit"));
  return parts.join(" · ");
}

/** The showing thread's changes, kept in place as new versions of them
 * arrive. A decision names the version on screen, moved on only by what the
 * user typed since. */
export function createThreadReviewPanel({
  reviews,
  turns,
  agentName,
  list,
  dialog,
  flushPendingSave,
  openThread,
  allow,
  readsOnlyItsFolders,
}: ReviewDeps): ThreadReviewPanel {
  const panel = el("section", "thread-review");
  panel.hidden = true;
  panel.setAttribute("aria-label", "Thread changes");
  let showing: ReturnType<typeof threadView> | undefined;

  function refresh() {
    const next = reviews.thread(list.get().showing);
    if (next?.id !== showing?.id) {
      showing = next && threadView(next);
      panel.replaceChildren(...(showing ? [showing.group] : []));
      panel.hidden = !showing;
    }
    if (next) showing?.update(next);
  }

  function threadView(first: ThreadReviewSummary) {
    const { id } = first;
    const group = el("details", "thread-review-group");
    group.open = !!first.setId;
    const title = el("summary");
    const body = el("div", "thread-review-body");
    group.append(title, body);
    const changes = el("div");
    const decision = el("div");
    const recovered = el("div");
    const heading = el("div", "thread-review-actions");
    const deleteAll = removeButton("Delete all", () => {
      const all = detail?.recovered.map(({ revision }) => revision) ?? [];
      forget(all, `your ${countText(all.length, "recovered edit")} in this thread`);
    });
    heading.append(el("span", "section-label", "Your recovered edits"), deleteAll);
    const rows = new Map<string, ReturnType<typeof changeRow>>();
    const copies = new Map<string, ReturnType<typeof recoveredRow>>();
    let summary: ThreadReviewSummary | undefined;
    // The summary last asked about, and the review on screen.
    let asked: ThreadReviewSummary | undefined;
    let detail: ThreadReviewResponse | undefined;
    let requested: string | undefined;
    // The set the buttons decide. They stay through its later versions, and
    // so does what the last attempt said.
    let deciding: string | undefined;
    let syncActions: (() => void) | undefined;

    async function load() {
      const wanted = summary;
      if (!wanted) return;
      asked = wanted;
      if (!detail) body.textContent = "Loading changes…";
      try {
        const next = await fetchThreadReview(id);
        if (showing !== view || summary !== wanted) return;
        if (!sameReview(next, wanted)) {
          reviews.refresh();
          if (detail) return;
          throw new Error("The thread changed. Review the latest version before deciding.");
        }
        render(next);
      } catch (error) {
        if (showing !== view || summary !== wanted) return;
        detail = undefined;
        const retry = el("button", "btn", "Retry");
        retry.type = "button";
        retry.addEventListener("click", () => void load());
        body.replaceChildren(
          createInlineError({ message: error instanceof Error ? error.message : "Couldn't load changes." }),
          retry,
        );
      }
    }

    function render(next: ThreadReviewResponse) {
      const previous = detail;
      detail = next;
      if (!previous) body.replaceChildren(changes, decision, recovered);
      const paths = new Set(next.changes.map(({ path }) => path));
      for (const path of rows.keys()) if (!paths.has(path)) rows.delete(path);
      for (const change of next.changes) {
        const item = rows.get(change.path) ?? changeRow({ allow, readsOnlyItsFolders });
        rows.set(change.path, item);
        item.show(change, agentName());
      }
      arrange(changes, [
        ...next.changes.flatMap(({ path }) => {
          const item = rows.get(path);
          return item ? [item.row, item.notes] : [];
        }),
        ...next.pendingJobs.map((job) => el("div", "caption", `Waiting for ${job}`)),
      ]);
      if (next.setId !== deciding) {
        deciding = next.setId;
        decision.replaceChildren();
        syncActions = deciding ? actions() : undefined;
      }
      syncActions?.();
      renderRecovered(next);
      reveal();
    }

    function renderRecovered(next: ThreadReviewResponse) {
      const focused = recovered.contains(document.activeElement);
      const revisions = next.recovered.map(({ revision }) => revision);
      for (const revision of copies.keys()) if (!revisions.includes(revision)) copies.delete(revision);
      const versions = new Map<string, number>();
      for (const { path } of next.recovered) versions.set(path, (versions.get(path) ?? 0) + 1);
      for (const copy of next.recovered) {
        // A reply has room for so much text, so a copy can gain or lose its own.
        const held = copies.get(copy.revision);
        const item =
          held && held.text === copy.text
            ? held
            : recoveredRow(id, copy, () => forget([copy.revision], `your edit of "${basenameOf(copy.path)}"`));
        copies.set(copy.revision, item);
        const version = versions.get(copy.path) ?? 1;
        item.version.textContent = `Version ${version}`;
        versions.set(copy.path, version - 1);
      }
      deleteAll.hidden = revisions.length < 2;
      const list = revisions.flatMap((revision) => copies.get(revision)?.row ?? []);
      arrange(recovered, list.length ? [heading, ...list] : []);
      if (focused && !recovered.contains(document.activeElement)) title.focus();
    }

    function forget(revisions: string[], what: string) {
      void dialog.confirm({
        title: revisions.length > 1 ? "Delete all recovered edits?" : "Delete this recovered edit?",
        message: `This permanently deletes ${what}. This cannot be undone.`,
        confirmLabel: "Delete",
        busyLabel: "Deleting…",
        danger: true,
        action: () => deleteRecoveredEdits({ id, revisions }).finally(reviews.refresh),
      });
    }

    function reveal() {
      const item = requested === undefined ? undefined : rows.get(requested);
      if (!item) return;
      requested = undefined;
      item.row.open = true;
      item.row.scrollIntoView?.({ block: "nearest" });
    }

    function actions() {
      const bar = el("div", "thread-review-actions");
      const keep = el("button", "btn primary", "Keep");
      const discard = el("button", "btn", "Discard");
      const notice = el("div");
      keep.type = discard.type = "button";
      bar.append(el("span", "caption", "All staged edits"), discard, keep);
      decision.append(notice, bar);
      let busy = false;
      const working = () => list.get().working?.thread === id || !!turns?.busy(id);
      // The user's own saves carry a review on to a later version. Anyone
      // else's change isn't on screen, so it can't be decided unseen.
      const latest = ({ setId = "", version }: ThreadReviewResponse) => reviews.latest(setId, version);
      const overtaken = (reviewed: ThreadReviewResponse) =>
        !summary || summary.setId !== reviewed.setId || summary.version > latest(reviewed);
      const sync = () => {
        discard.disabled = busy || working() || !detail || overtaken(detail);
        keep.disabled = discard.disabled || !!detail?.jobs;
      };
      async function decide(action: "keep" | "discard") {
        const reviewed = detail;
        if (busy || working() || !reviewed?.setId) return;
        const gone = () => showing !== view || working();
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
          if (gone()) return;
          const dirty = await flushPendingSave();
          if (dirty) throw new Error(describeUnsaved(dirty, "deciding these changes"));
          if (gone()) return;
          if (overtaken(reviewed)) throw new Error("This thread changed. Review its latest edits.");
          const outside = reviewed.changes.filter((change) => change.outside !== undefined).map(({ path }) => path);
          await postThreadReview({ id, setId: reviewed.setId, version: latest(reviewed), action, outside });
          bar.replaceChildren(el("span", "caption", action === "keep" ? "Changes kept" : "Changes discarded"));
          reviews.refresh();
        } catch (error) {
          notice.append(
            createInlineError({ message: error instanceof Error ? error.message : "Couldn't decide changes." }),
          );
          reviews.refresh();
          // The summary doesn't say which folders the thread may change, so a
          // refusal over one is answered by reading the changes again.
          if (error instanceof ApiError && error.status === 409) void load();
        } finally {
          busy = false;
          sync();
        }
      }
      keep.addEventListener("click", () => void decide("keep"));
      discard.addEventListener("click", () => void decide("discard"));
      return sync;
    }

    // Opening a group fires this as well, once its first load is under way.
    group.addEventListener("toggle", () => {
      if (group.open && asked !== summary) void load();
    });
    const view = {
      id,
      group,
      reload: () => {
        if (group.open) void load();
        else asked = undefined;
      },
      update(next: ThreadReviewSummary) {
        if (next !== summary) {
          summary = next;
          title.textContent = label(next);
          if (group.open) void load();
        }
        syncActions?.();
      },
      reveal(path: string) {
        requested = path;
        group.open = true;
        reveal();
      },
    };
    return view;
  }

  list.subscribe(refresh);
  reviews.subscribe(refresh);
  turns?.subscribe(refresh);
  reviews.onOpen(async (id, path) => {
    await openThread(id);
    if (showing?.id === id) showing.reveal(path);
  });
  return { element: panel, reload: () => showing?.reload() };
}
