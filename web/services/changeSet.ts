// A turn's changes on one card, a row per file or folder in the order they
// are written. A change may need others written first (the folder it goes
// in, the Table a Flow names), so Accept takes its needs along, and Reject
// and Undo what needs it; a button under the pointer marks every row it
// would decide.
import { isSpaceSkillAddress } from "../../src/protocol/agentsAddress.ts";
import type {
  ChatCardLine,
  ChatCardRow,
  ChatCardRowState,
  ChatSentence,
  CreateEntryResponse,
  ProposedFileEdit,
  TurnChange,
} from "../../src/protocol/api.ts";
import { type WaitReason, waitReasons } from "../../src/protocol/assistantRules.ts";
import { isWithinAddress } from "../../src/protocol/rootedPath.ts";
import { isCanvasFile, isFlowFile, isTableFile } from "../../src/protocol/types.ts";
import {
  postCreateEntry,
  postRemoveEmptyFolder,
  postSkillFile,
  putFile,
  SaveConflictError,
} from "../core/apiClient.ts";
import type { ChangeAction, ChangeLook, ChangeView } from "../core/changeView.ts";
import { folderTitle, joinSpacePath } from "../core/paths.ts";
import { pathNames } from "../core/spaceTree.ts";
import type { ProposalLine, ProposalLines, ProposalOutcome } from "../editProposal.ts";
import { buildProposalAction, countText, el, type ProposalActionLook } from "../lib/dom.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { diffLines } from "../lineDiff.ts";
import { assistantSave } from "./saveQueue.ts";
import type { Tabs } from "./tabs.ts";

/** Where an edit is drawn over the document it is for, as the editor area
 * draws one. */
export interface ProposalSurface {
  /** Draws an edit over the document on screen, or with `apply` applies all
   * of it there: how many changes that shows, or undefined when no group
   * shows the document. */
  propose(
    edit: ProposedFileEdit,
    onSettled: (outcome: ProposalOutcome) => void,
    apply?: boolean,
    onLines?: (lines: ProposalLines) => void,
  ): number | undefined;
  /** Accepts or rejects what is left of the proposal drawn over `path`;
   * false when no group shows one there. */
  decideProposal(path: string, accept: boolean): boolean;
  /** Shows line `index` of a Flow's or Table's change, else what the line
   * is about: false when no group shows the file. */
  showProposalLine(path: string, index: number, target?: string): boolean;
}

export interface ChangeSetDeps {
  proposals: ProposalSurface;
  /** Opens a file the assistant created, as the tree's New note does. */
  revealCreatedEntry(created: CreateEntryResponse): Promise<void>;
  /** Moves an entry to the Trash for an Undo: what a failed unpublish left
   * queued, or undefined when the user kept it. */
  trashEntry(path: string): Promise<{ unpublishNote?: string } | undefined>;
  tabs: Pick<Tabs, "openEntryBeside" | "openProposal">;
  /** The thread's title as last read, which names it on a change's tab. */
  threadTitle(): string | undefined;
  /** Keeps what the card says now, and tells the assistant `note` with it. */
  keep(text: ChatSentence, rows: ChatCardRow[], note?: string): void;
  /** Lets the thread change `folder` from now on, as the user said. */
  allow(folder: string): Promise<void>;
}

export interface ChangeSet {
  readonly element: HTMLElement;
  /** Editing writes each change; Suggesting draws an edit to a document on
   * screen over it. Either keeps the card. */
  start(): Promise<void>;
  /** Its thread is gone: a change's open tab says so. */
  close(): void;
}

type Mode = "suggesting" | "editing";

// Where one change stands. `drawn` is over the file in the editor, decided
// there change by change; `refused` is a write or an undo that didn't happen,
// `unwritten` among them when the file changed since the assistant read it.
// `whole`: a Flow's, Table's or canvas's change, decided all at once, which
// its Undo puts back to decide again.
type Step =
  | { at: "pending" }
  | { at: "drawn"; shown: number; conflict: boolean }
  | { at: "applied"; how: "created" | "written" | "inline"; revision?: string; said?: string; whole?: true }
  | { at: "declined"; said?: string; why?: string; whole?: true }
  | { at: "undone"; why?: string }
  | { at: "refused"; said: string; why: string; unwritten?: true };

interface Row {
  readonly index: number;
  readonly change: TurnChange;
  // Where it lands: a new entry's path once made.
  path: string;
  readonly folder: boolean;
  readonly creates: boolean;
  readonly before: string;
  readonly after: string;
  readonly needs: readonly number[];
  // Decided by the user, as every change is in Suggesting.
  readonly held: boolean;
  readonly waits: WaitReason | undefined;
  step: Step;
  // Written at some point in Editing, whatever an undo did since.
  made: boolean;
  // A Flow's or Table's change, a line per node, entry or column it
  // touches, and the line the pane shows, -1 for none.
  lines?: readonly ProposalLine[];
  current: number;
  readonly view: ChangeView;
  readonly listeners: Set<() => void>;
}

// What a pointer on a button reaches: one row's action, or the footer's.
type Reach =
  { action: "apply" | "decline" | "undo" | "allow"; row: number } | { action: "applyAll" | "declineAll" | "undoAll" };

const decides = (row: Row) => row.step.at === "pending" || row.step.at === "drawn";
const applied = (row: Row) => row.step.at === "applied";
// Applied as Editing writes, which Undo takes back: not one the user decided.
const written = (row: Row) => applied(row) && !row.held;
// A Flow's, Table's or canvas's change decided whole, which Undo puts back
// to decide again.
const decidedWhole = (row: Row) => (row.step.at === "applied" || row.step.at === "declined") && row.step.whole === true;
const fileEdit = (row: Row): ProposedFileEdit => ({
  path: row.path,
  before: row.before,
  newContent: row.after,
  revision: row.change.kind === "edit" ? row.change.revision : "",
  ...(row.change.kind === "edit" && row.change.model !== undefined && { model: row.change.model }),
});
// Rows marked by path alone: the change's text decides nothing in a list.
const names = (paths: string[]) =>
  paths.length <= 1 ? paths.join("") : `${paths.slice(0, -1).join(", ")} and ${paths[paths.length - 1]}`;
const changes = (count: number) => countText(count, "change");
const reason = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export function createChangeSet(deps: ChangeSetDeps, turn: readonly TurnChange[], mode: Mode): ChangeSet {
  const waits = waitReasons(turn, mode);
  const held = waits.map((reason) => reason !== undefined);
  // A card whose every change waits reads as Suggesting's.
  const proposing = held.every(Boolean);
  const rows: Row[] = turn.map((change, index) => {
    const listeners = new Set<() => void>();
    const creates = change.kind === "create";
    const row: Row = {
      index,
      change,
      path: creates ? joinSpacePath(change.parentPath, change.name) : change.path,
      folder: creates && change.type === "directory",
      creates,
      before: creates ? "" : change.before,
      after: creates ? (change.content ?? "") : change.newContent,
      needs: change.needs ?? [],
      held: held[index],
      waits: waits[index],
      step: { at: "pending" },
      made: false,
      current: -1,
      listeners,
      view: {
        get path() {
          return row.path;
        },
        get before() {
          return row.before;
        },
        get after() {
          return row.after;
        },
        creates,
        proposed: held[index],
        look: () => look(row),
        watch(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
    return row;
  });

  const element = el("div", "card chat-message confirm chat-changes");
  const head = el("div", "chat-changes-head");
  const list = el("ul", "chat-changes-list");
  const footer = el("div", "chat-confirm-actions");
  element.append(head, list, footer);

  let busy = false;
  let touched = false;
  // The folders the card's new entries were made in, each removed again once
  // an undo leaves it empty.
  const madeFolders = new Set<string>();
  let gone = false;
  let reach: Reach | undefined;
  // The notes one action gathers, kept together once it is done.
  let notes: string[] | undefined;

  const dependents = (row: Row) => rows.filter((other) => other.needs.includes(row.index));
  // Every row reached from `row` by `step`, each only while `wanted`.
  function closure(row: Row, step: (at: Row) => Row[], wanted: (at: Row) => boolean): Row[] {
    const seen: Row[] = [];
    const visit = (at: Row) => {
      for (const next of step(at)) {
        if (seen.includes(next) || !wanted(next)) continue;
        seen.push(next);
        visit(next);
      }
    };
    visit(row);
    return seen;
  }
  const needsOf = (row: Row) => row.needs.map((need) => rows[need]);
  // A need that isn't the folder the row goes in: what the row uses.
  const usesOf = (row: Row) => needsOf(row).filter((need) => !need.folder);

  function reached(target: Reach | undefined): Set<Row> {
    if (!target) return new Set();
    if (!("row" in target)) return new Set(rows.filter(target.action === "undoAll" ? written : decides));
    const row = rows[target.row];
    if (target.action === "allow") return new Set(allowTakes(row));
    if (target.action === "apply") return new Set([row, ...closure(row, needsOf, decides)]);
    if (target.action === "decline") return new Set([row, ...closure(row, dependents, decides)]);
    return new Set([row, ...closure(row, dependents, applied)]);
  }

  // The words of a row's buttons and its tab's, naming what else each takes.
  function hints(row: Row) {
    const inEditor = row.step.at === "drawn";
    const applyWord = inEditor ? "Accept its changes" : row.creates ? "Create" : "Accept";
    const declineWord = inEditor ? "Reject its changes" : row.creates ? "Don't create" : "Reject";
    // "Don't create" reads on with "nor"; "Reject" would say "Reject, nor".
    const declineJoin = !inEditor && row.creates ? "nor" : "with";
    const undoWord = row.creates ? "Move to the Trash" : "Undo";
    const needs = closure(row, needsOf, decides).reverse();
    const pending = closure(row, dependents, decides);
    const written = closure(row, dependents, applied);
    const paths = (some: Row[]) => names(some.map((each) => each.path));
    return {
      applyWord,
      declineWord,
      apply: needs.length ? `${applyWord}, after ${paths(needs)}` : applyWord,
      decline: pending.length ? `${declineWord}, ${declineJoin} ${paths(pending)}` : declineWord,
      undo: written.length ? `${undoWord}, with ${paths(written)}` : undoWord,
    };
  }

  // ---- a change outside the thread's folders ------------------------------

  // The scope a change asks for, while the user has yet to decide it.
  const asks = (row: Row) => (decides(row) ? row.change.outside : undefined);
  const scopeWords = (folder: string) => (folder === "" ? "the whole space" : folderTitle(folder));

  // What letting the thread change a row's scope accepts: every change on the
  // card still to decide in that scope, with what each needs.
  function allowTakes(row: Row): Row[] {
    const folder = asks(row);
    if (folder === undefined) return [];
    const taken: Row[] = [];
    for (const each of rows) {
      const outside = asks(each);
      if (outside === undefined || !isWithinAddress(folder, outside)) continue;
      for (const one of [each, ...closure(each, needsOf, decides)]) if (!taken.includes(one)) taken.push(one);
    }
    return taken;
  }

  async function allowFrom(row: Row): Promise<void> {
    const folder = asks(row);
    if (folder === undefined) return;
    const taken = allowTakes(row);
    await deps.allow(folder);
    noted(`(The user let this thread change ${folder === "" ? "the whole space" : `"${folder}"`} from now on.)`);
    for (const each of taken) if (decides(each)) await apply(each, rows.length === 1);
  }

  // Under a row the user has yet to decide outside the thread's folders.
  function outsideLine(row: Row): HTMLElement | undefined {
    const folder = asks(row);
    if (folder === undefined) return undefined;
    const others = allowTakes(row).filter((each) => each !== row);
    const words = scopeWords(folder);
    const button = el("button", "flat-button chat-change-allow", `Let this thread change ${words}`);
    button.type = "button";
    button.disabled = busy;
    button.dataset.tooltip =
      `Accept${others.length > 0 ? `, with ${names(others.map((each) => each.path))}` : ""}, ` +
      `and let this thread change ${words} from now on`;
    button.addEventListener("click", () => void act(() => allowFrom(row)));
    button.addEventListener("pointerenter", () => setReach({ action: "allow", row: row.index }));
    button.addEventListener("pointerleave", () => setReach(undefined));
    const line = el("div", "chat-change-note chat-change-outside");
    line.append(el("span", "", "Outside this thread's context."), button);
    return line;
  }

  // Why Editing left a row for the user, while they have yet to decide it.
  // Suggesting needs no line: there every change waits.
  function waitLine(row: Row): HTMLElement | undefined {
    if (mode !== "editing" || !decides(row)) return undefined;
    const why =
      row.waits === "instructions"
        ? "Instructions for the assistant, so it waits for you."
        : row.waits === "skill"
          ? "One of the assistant's skills, so it waits for you."
          : row.waits === "needs" && needsOf(row).some(decides)
            ? "Needs a change that waits for you."
            : undefined;
    if (why === undefined) return undefined;
    const line = el("div", "chat-change-note chat-change-waits");
    line.append(el("span", "", why));
    return line;
  }

  // What the row says of its change, and the color it says it in.
  function said(row: Row): { text: string; state: ChatCardRowState; counts?: [number, number] } {
    const { step } = row;
    switch (step.at) {
      case "pending": {
        if (row.creates) return { text: "New", state: "pending" };
        const ops = diffLines(row.before, row.after);
        const added = ops.filter((op) => op.type === "add").length;
        const removed = ops.filter((op) => op.type === "remove").length;
        return { text: "", state: "pending", counts: [added, removed] };
      }
      case "drawn": {
        return { text: `${step.shown} ${drawnWhere(row.path)}`, state: step.conflict ? "changed" : "pending" };
      }
      case "applied": {
        const text =
          step.said ??
          (step.how === "created"
            ? "Created"
            : row.held
              ? "Applied"
              : step.how === "inline"
                ? "Applied in the editor"
                : "Edited");
        return { text, state: "applied" };
      }
      case "declined":
        return { text: step.said ?? (row.creates ? "Not created" : "Not applied"), state: "declined" };
      case "undone":
        return { text: row.creates ? "In the Trash" : "Undone", state: "declined" };
      case "refused":
        return { text: step.said, state: "changed" };
    }
  }

  // A drawn change is decided in the editor, so its row shows the file.
  const showsFile = (row: Row) => row.step.at === "drawn" || (row.step.at === "applied" && row.step.how === "inline");
  const canReview = (row: Row) => row.step.at === "refused" && row.step.unwritten === true;

  function look(row: Row): ChangeLook {
    const { step } = row;
    const h = hints(row);
    const point = (action: "apply" | "decline" | "undo") => (on: boolean) =>
      setReach(on ? { action, row: row.index } : undefined);
    const quiet = () => undefined;
    const action = (
      label: string,
      icon: ChangeAction["icon"],
      look: ProposalActionLook,
      hint: string,
      run: () => void,
      pointed: (on: boolean) => void = quiet,
    ): ChangeAction => ({ label, icon, look, hint, run, point: pointed });
    const showFile = action("Show in the editor", "show", "primary", "Show in the editor", () => {
      void deps.tabs.openEntryBeside(row.path);
    });

    let outcome: ChangeLook["outcome"];
    const actions: ChangeAction[] = [];
    switch (step.at) {
      case "drawn":
        outcome = step.conflict
          ? {
              text: isDrawnWhole(row.path)
                ? `Changed since the assistant read it, so its change is drawn ${drawnWhere(row.path)}: accept or reject it there.`
                : "Changed since the assistant read it, so its changes are drawn over the file: decide them there.",
              state: "changed",
            }
          : isFlowFile(row.path)
            ? { text: "The Flow is open, so its change is drawn in its graph: accept or reject it there." }
            : isTableFile(row.path)
              ? { text: "The Table is open, so its change is drawn over its entries: accept or reject it there." }
              : isCanvasFile(row.path)
                ? { text: "The canvas is open, so its change is drawn on it: accept or reject it there." }
                : { text: "The file is open, so its changes are drawn over it: decide them there." };
        actions.push(showFile);
        break;
      case "pending":
        if (busy) break;
        actions.push(
          action(h.declineWord, "decline", "reject", h.decline, () => void act(() => decline(row)), point("decline")),
          action(h.applyWord, "apply", "accept", h.apply, () => void act(() => apply(row, false)), point("apply")),
        );
        break;
      case "applied":
        if (row.held) outcome = { text: said(row).text, state: "applied" };
        else if (!busy) {
          actions.push(action("Undo", "undo", "plain", h.undo, () => void act(() => undo(row)), point("undo")));
        }
        break;
      case "declined":
        outcome = { text: step.why ?? said(row).text, state: "declined" };
        break;
      case "undone": {
        const undone = row.creates ? "Undone: it's in the Trash." : "Undone.";
        outcome = { text: step.why ? `${undone} ${step.why}` : undone, state: "declined" };
        break;
      }
      case "refused":
        outcome = { text: step.why, state: "changed" };
        if (canReview(row) && !busy) {
          actions.push(
            action(
              `Review ${drawnWhere(row.path)}`,
              "show",
              "primary",
              isDrawnWhole(row.path)
                ? `Draw this change ${drawnWhere(row.path)}, to accept or reject it`
                : "Draw this edit over the file, to decide each change",
              () => void act(() => review(row)),
            ),
          );
        }
        break;
    }

    const uses = usesOf(row)[0];
    const user = row.folder ? undefined : dependents(row).find((other) => !other.folder);
    const related: ChangeLook["related"] = uses
      ? { words: "Uses", path: uses.path }
      : user
        ? { words: "Used by", path: user.path, after: ", proposed with it" }
        : undefined;
    const who =
      row.held || (step.at === "refused" && step.unwritten)
        ? "Proposed by the assistant"
        : row.creates
          ? "Created by the assistant"
          : "Edited by the assistant";
    return {
      who,
      when: deps.threadTitle() ?? "This thread",
      outcome,
      related,
      actions,
      ...(gone ? { gone: true as const } : {}),
    };
  }

  // ---- decisions -------------------------------------------------------

  // One action at a time: its notes are kept together once it is done.
  async function act(work: () => Promise<void>): Promise<void> {
    if (busy || gone) return;
    busy = true;
    reach = undefined;
    notes = [];
    render();
    try {
      await work();
    } catch (error) {
      window.alert(reason(error, "The change failed."));
    } finally {
      const said = notes;
      notes = undefined;
      busy = false;
      touched = true;
      commit(said);
    }
  }

  function noted(note: string): void {
    if (notes) notes.push(note);
    else commit([note]);
  }

  function commit(said: string[]): void {
    render();
    const note = said.join(" ");
    deps.keep(keptHead(), keptRows(), note || undefined);
  }

  // What the user made of a change drawn over its file. A replaced one says
  // nothing to the model: the newer proposal speaks for that file now.
  function settled(row: Row, outcome: ProposalOutcome): void {
    const { accepted, rejected, dropped } = outcome;
    const total = accepted + rejected + dropped;
    const overrun = dropped ? ` ${dropped} ran into the user's own edits and were dropped.` : "";
    if (outcome.replaced) {
      row.step = { at: "declined", said: "Replaced", why: "A newer proposal for this file took its place." };
      commit([]);
    } else if (row.lines) {
      // A Flow's, Table's or canvas's change is taken or left whole, what
      // stayed the user's named in its note.
      const took = rejected === 0;
      row.step = took
        ? { at: "applied", how: "inline", said: "Accepted", whole: true }
        : { at: "declined", said: "Rejected", whole: true };
      const told = `(The user ${took ? "accepted" : "rejected"} your change to "${row.path}".)`;
      noted(took && outcome.note ? `${told} ${outcome.note}` : told);
    } else if (accepted === 0) {
      row.step = { at: "declined", ...(dropped ? { why: `Not applied:${overrun}` } : {}) };
      noted(`(The user rejected the proposed changes to "${row.path}".${overrun})`);
    } else if (accepted === total) {
      row.step = { at: "applied", how: "inline", ...(row.held ? { said: "Applied" } : {}) };
      noted(`(The user accepted every proposed change to "${row.path}".)${outcome.note ? ` ${outcome.note}` : ""}`);
    } else {
      row.step = { at: "applied", how: "inline", said: `Applied ${accepted} of ${total}` };
      // A note says itself what stayed the user's, for a change taken whole.
      noted(
        outcome.note
          ? `(The user accepted the proposed changes to "${row.path}".) ${outcome.note}`
          : `(The user applied ${accepted} of the ${total} proposed changes to "${row.path}" and rejected ${rejected}.${overrun})`,
      );
    }
  }

  // What a Flow, Table or canvas tells of its change: the row's lines, and
  // the one shown.
  const heard = (row: Row) => (shown: ProposalLines) => {
    row.lines = shown.lines;
    row.current = shown.current;
    render();
  };

  // Draws the edit over the file in the editor, where it moves with the
  // user's own edits.
  async function draw(row: Row, conflict: boolean): Promise<number | undefined> {
    await deps.tabs.openEntryBeside(row.path);
    return drawIfShown(row, conflict);
  }

  // The same over a file a group shows already; undefined when none does.
  function drawIfShown(row: Row, conflict = false): number | undefined {
    const shown = deps.proposals.propose(fileEdit(row), (outcome) => settled(row, outcome), false, heard(row));
    if (shown === 0)
      row.step = { at: "declined", said: "No change", why: "The file already reads as this change leaves it." };
    else if (shown !== undefined) row.step = { at: "drawn", shown, conflict };
    return shown;
  }

  async function review(row: Row): Promise<void> {
    if (row.step.at !== "refused") return;
    await draw(row, true);
  }

  // A need left unwritten holds back what needs it.
  const blocked = (row: Row) => needsOf(row).some((need) => !applied(need));

  async function apply(row: Row, opens: boolean): Promise<void> {
    for (const need of needsOf(row)) if (decides(need)) await apply(need, false);
    if (row.step.at === "drawn") return decideDrawn(row, true);
    if (row.step.at !== "pending" || blocked(row)) return;
    if (row.creates) {
      const created = await create(row);
      noted(`(The user created "${row.path}".)`);
      // No tree lists a skill's files, so one opens in a tab of its own.
      if (opens && isSpaceSkillAddress(created.path)) await deps.tabs.openEntryBeside(created.path);
      else if (opens && created.type === "file") await deps.revealCreatedEntry(created);
      return;
    }
    // A Flow, Table or canvas opened since the turn holds its file: its pane
    // takes the change.
    if (isDrawnWhole(row.path) && editOnScreen(row)) return;
    try {
      await putFile(row.path, row.after, fileEdit(row).revision, assistantSave(fileEdit(row).model));
    } catch (error) {
      if (!(error instanceof SaveConflictError)) throw error;
      if ((await draw(row, true)) === undefined) {
        row.step = {
          at: "refused",
          said: "Not applied",
          why: "Changed since the assistant read it, so this edit wasn't applied.",
        };
        noted(`(Your edit to "${row.path}" wasn't applied: it changed after you read it.)`);
      }
      return;
    }
    row.step = { at: "applied", how: "written" };
    noted(`(The user applied your edit to "${row.path}"; it's saved with the new text.)`);
    if (opens) await deps.tabs.openEntryBeside(row.path);
  }

  async function create(row: Row): Promise<CreateEntryResponse> {
    if (row.change.kind !== "create") throw new Error(`"${row.path}" isn't a new entry.`);
    const { parentPath, name, type, content } = row.change;
    // The space's file routes refuse `.agents/`: a skill's file is made by
    // the skills' own, which checks a new skill's SKILL.md.
    const created = isSpaceSkillAddress(row.path)
      ? await postSkillFile(row.path, content ?? "")
      : await postCreateEntry(parentPath, name, type, type === "file" ? content : undefined);
    for (const folder of created.folders ?? []) madeFolders.add(folder);
    row.path = created.path;
    row.step = { at: "applied", how: "created" };
    return created;
  }

  // The proposal may have left the screen with its tab: the file is opened
  // to find it, and drawn again when it went with a tab now closed.
  async function decideDrawn(row: Row, accept: boolean): Promise<void> {
    if (deps.proposals.decideProposal(row.path, accept)) return;
    await deps.tabs.openEntryBeside(row.path);
    if (deps.proposals.decideProposal(row.path, accept)) return;
    if (!accept) {
      row.step = { at: "declined" };
      return noted(`(The user rejected the proposed changes to "${row.path}".)`);
    }
    if (!editOnScreen(row)) {
      row.step = { at: "refused", said: "Not applied", why: `Not applied: ${row.path} couldn't be opened.` };
    } else if (applied(row)) noted(`(The user accepted every proposed change to "${row.path}".)`);
  }

  async function decline(row: Row): Promise<void> {
    if (row.step.at === "drawn") await decideDrawn(row, false);
    else if (row.step.at === "pending") {
      row.step = { at: "declined" };
      noted(
        row.creates
          ? `(The user declined creating "${row.path}".)`
          : `(The user declined the proposed edit to "${row.path}".)`,
      );
    } else return;
    for (const other of dependents(row)) if (decides(other)) await decline(other);
  }

  async function undo(row: Row): Promise<void> {
    for (const other of dependents(row).reverse()) if (applied(other)) await undo(other);
    const { step } = row;
    if (step.at !== "applied") return;
    if (step.how === "created") {
      const trashed = await deps.trashEntry(row.path);
      if (!trashed) return;
      row.step = { at: "undone", ...(trashed.unpublishNote ? { why: trashed.unpublishNote } : {}) };
      await removeEmptyFolders();
      return noted(`(The user undid creating "${row.path}"; it's in the Trash.)`);
    }
    if (step.how === "written") {
      try {
        await putFile(row.path, row.before, step.revision);
      } catch (error) {
        if (!(error instanceof SaveConflictError)) throw error;
        row.step = { at: "refused", said: "Not undone", why: `Not undone: ${row.path} has changed since this edit.` };
        return;
      }
      row.step = { at: "undone" };
      return noted(`(The user undid your edit to "${row.path}".)`);
    }
    await undoOnScreen(row);
  }

  // Deepest first, so a folder emptied by removing the one inside it goes too.
  async function removeEmptyFolders(): Promise<void> {
    const deepest = [...madeFolders].sort((a, b) => b.split("/").length - a.split("/").length);
    for (const folder of deepest) if (await postRemoveEmptyFolder(folder)) madeFolders.delete(folder);
  }

  // The reverse of an edit made over the open document, made the same way,
  // so a change the user has since edited over stays theirs.
  async function undoOnScreen(row: Row): Promise<void> {
    const reverse = { ...fileEdit(row), before: row.after, newContent: row.before };
    let outcome: ProposalOutcome | undefined;
    const settle = (settledWith: ProposalOutcome) => {
      outcome ??= settledWith;
    };
    let shown = deps.proposals.propose(reverse, settle, true);
    if (shown === undefined) {
      await deps.tabs.openEntryBeside(row.path);
      shown = deps.proposals.propose(reverse, settle, true);
    }
    if (shown === undefined) {
      row.step = { at: "refused", said: "Not undone", why: `Not undone: ${row.path} couldn't be opened.` };
      return;
    }
    const dropped = outcome?.dropped ?? 0;
    const why =
      shown === 0
        ? "Nothing was left to undo."
        : !outcome
          ? "The undo is drawn over the file for you to accept."
          : dropped
            ? `Undid ${outcome.accepted} of ${outcome.accepted + dropped} changes. The rest ran into your own edits.`
            : undefined;
    row.step = { at: "undone", ...(why ? { why } : {}) };
    noted(`(The user undid your changes to "${row.path}".)`);
  }

  // A Flow's or Table's change drawn again to decide again: an accepted one
  // is taken back first, as the canvas's own Undo would.
  async function redecide(row: Row): Promise<void> {
    if (!decidedWhole(row)) return;
    const accepted = applied(row);
    if (accepted) {
      const reverse = { ...fileEdit(row), before: row.after, newContent: row.before };
      const ignore = () => undefined;
      let back = deps.proposals.propose(reverse, ignore, true);
      if (back === undefined) {
        await deps.tabs.openEntryBeside(row.path);
        back = deps.proposals.propose(reverse, ignore, true);
      }
      if (back === undefined) {
        row.step = { at: "refused", said: "Not undone", why: `Not undone: ${row.path} couldn't be opened.` };
        return;
      }
    }
    const shown = await draw(row, false);
    if (shown === undefined) {
      row.step = { at: "refused", said: "Not undone", why: `Not undone: ${row.path} couldn't be opened.` };
      return;
    }
    noted(
      `(The user took back ${accepted ? "accepting" : "rejecting"} your change to "${row.path}": it's drawn ${drawnWhere(row.path)} again, undecided.)`,
    );
  }

  // A line of a Flow's or Table's change, shown in its pane, which opens to
  // show it.
  async function showLine(row: Row, index: number): Promise<void> {
    const target = row.lines?.[index]?.target;
    if (deps.proposals.showProposalLine(row.path, index, target)) return;
    await deps.tabs.openEntryBeside(row.path);
    deps.proposals.showProposalLine(row.path, index, target);
  }

  // ---- Editing's writes, as the reply arrives -----------------------------

  // An edit to a document on screen lands there as one edit the editor's own
  // undo reverts too; a read-only one keeps it drawn, to be decided.
  function editOnScreen(row: Row): boolean {
    let applying = true;
    let outcome: ProposalOutcome | undefined;
    const shown = deps.proposals.propose(
      fileEdit(row),
      (settledWith) => {
        if (applying) outcome = settledWith;
        else settled(row, settledWith);
      },
      true,
      heard(row),
    );
    applying = false;
    if (shown === undefined) return false;
    if (shown === 0) {
      row.step = { at: "declined", said: "No change", why: "The file already reads as this change leaves it." };
    } else if (!outcome) {
      row.step = { at: "drawn", shown, conflict: false };
    } else {
      const { accepted, dropped } = outcome;
      // A Flow's or Table's lines say what stayed the user's.
      const said = row.lines ? "Applied" : dropped ? `Applied ${accepted} of ${accepted + dropped}` : undefined;
      row.step = { at: "applied", how: "inline", ...(said ? { said } : {}) };
      const note =
        outcome.note ??
        (dropped
          ? `(${dropped} of your changes to "${row.path}" ran into the user's own edits and weren't applied.)`
          : undefined);
      if (note) noted(note);
    }
    return true;
  }

  // A file that isn't open is written on the revision the assistant read, so
  // one changed since is refused rather than overwritten.
  async function writeEdit(row: Row): Promise<void> {
    if (editOnScreen(row)) return;
    try {
      const { revision } = await putFile(
        row.path,
        row.after,
        fileEdit(row).revision,
        assistantSave(fileEdit(row).model),
      );
      row.step = { at: "applied", how: "written", revision };
    } catch (error) {
      if (error instanceof SaveConflictError) {
        row.step = {
          at: "refused",
          said: "Not written",
          why: "Changed since the assistant read it, so this edit wasn't written.",
          unwritten: true,
        };
        return noted(`(Your edit to "${row.path}" wasn't written: it changed after you read it.)`);
      }
      const why = reason(error, "the write failed");
      row.step = { at: "refused", said: "Not written", why: `Not written: ${why}.` };
      noted(`(Your edit to "${row.path}" wasn't written: ${why}.)`);
    }
  }

  // The assistant was told its changes were made, so only a refusal is news.
  async function makeEntry(row: Row): Promise<CreateEntryResponse | undefined> {
    try {
      return await create(row);
    } catch (error) {
      const why = reason(error, "the create failed");
      row.step = { at: "refused", said: "Not created", why: `Not created: ${why}.` };
      noted(`("${row.path}" wasn't created: ${why}.)`);
      return undefined;
    }
  }

  // As the reply arrives: Editing writes each change, and one that waits for
  // the user is drawn over its document when that is on screen. A lone new
  // file opens, as one made by hand does; several open none.
  async function land(): Promise<void> {
    let created: CreateEntryResponse | undefined;
    for (const row of rows) {
      if (row.held) {
        if (!row.creates) drawIfShown(row);
      } else if (blocked(row)) {
        const missing = names(
          needsOf(row)
            .filter((need) => !applied(need))
            .map((need) => need.path),
        );
        const said = row.creates ? "Not created" : "Not written";
        row.step = { at: "refused", said, why: `${said}: it needs ${missing}, which wasn't made.` };
        noted(`("${row.path}" wasn't written: it needs ${missing}, which wasn't made.)`);
      } else if (row.creates) created = await makeEntry(row);
      else await writeEdit(row);
    }
    if (rows.length === 1 && created?.type === "file") await deps.revealCreatedEntry(created);
  }

  // ---- the card --------------------------------------------------------

  function headText(): string {
    const total = rows.length;
    const one = total === 1;
    if (proposing) {
      const open = rows.filter(decides).length;
      if (open > 0) {
        if (open < total) return `${total - open} of ${changes(total)} decided.`;
        return one ? "Accept this change?" : `Accept these ${total} changes?`;
      }
      const done = rows.filter(applied).length;
      if (done === total) return one ? "Applied the change." : `Applied all ${total} changes.`;
      if (done === 0) return one ? "Didn't apply the change." : `Applied none of the ${total} changes.`;
      return `Applied ${done} of the ${total} changes.`;
    }
    const waiting = rows.filter((row) => row.held && decides(row)).length;
    const waits = waiting === 0 ? "" : ` ${waiting} ${waiting === 1 ? "waits" : "wait"} for you.`;
    return madeText(total) + waits;
  }

  function madeText(total: number): string {
    const made = rows.filter((row) => row.made).length;
    const undone = rows.filter((row) => row.step.at === "undone").length;
    if (made === 0) return total === 1 ? "Didn't make the change." : `Made none of the ${total} changes.`;
    if (undone === 0) return made === total ? `Made ${changes(total)}.` : `Made ${made} of ${changes(total)}.`;
    if (undone === made) return made === 1 ? "Undid the change." : `Undid all ${made} changes.`;
    return `Made ${changes(made)}. Undid ${undone}.`;
  }

  // A kept card has no buttons, so one still open says so.
  function keptHead(): ChatSentence {
    if (proposing && rows.every(decides)) {
      return [rows.length === 1 ? "Proposed a change, not decided." : `Proposed ${rows.length} changes, not decided.`];
    }
    return [headText()];
  }

  function keptRows(): ChatCardRow[] {
    return rows.map((row) => {
      const { text, state } = said(row);
      const lines = row.lines?.map(({ name, said, kind }): ChatCardLine => ({ name, said, kind }));
      return {
        path: row.path,
        ...(row.folder ? { folder: true as const } : {}),
        said: decides(row) ? "Not decided" : text,
        state,
        ...(lines ? { lines } : {}),
      };
    });
  }

  function setReach(next: Reach | undefined): void {
    if (busy && next) return;
    reach = next;
    const marked = reached(next);
    for (const [index, item] of [...list.children].entries()) {
      const row = rows[index];
      const action = reach && marked.has(row) ? reach.action.replace("All", "").replace("allow", "apply") : undefined;
      if (action) (item as HTMLElement).dataset.reach = action;
      else delete (item as HTMLElement).dataset.reach;
    }
  }

  function iconButton(className: string, hint: string, run: () => Promise<void>, pointed: Reach): HTMLButtonElement {
    const button = el("button", `icon-button ${className}`);
    button.type = "button";
    button.disabled = busy;
    button.setAttribute("aria-label", hint);
    const glyph = el("span", "chat-change-glyph");
    glyph.setAttribute("aria-hidden", "true");
    button.append(glyph);
    button.addEventListener("click", () => void act(run));
    button.addEventListener("pointerenter", () => setReach(pointed));
    button.addEventListener("pointerleave", () => setReach(undefined));
    return button;
  }

  function rowElement(row: Row): HTMLLIElement {
    const { text, state, counts } = said(row);
    const item = el("li", "chat-change");
    item.dataset.state = state;
    const line = el("div", "chat-change-row");
    const open = el("button", "chat-change-open");
    open.type = "button";
    open.disabled = row.folder;
    if (!row.folder) open.dataset.tooltip = showsFile(row) ? "Show in the editor" : "Open the change";
    open.addEventListener("click", () => {
      if (showsFile(row)) void deps.tabs.openEntryBeside(row.path);
      else void deps.tabs.openProposal(row.view);
    });
    const path = el("span", "chat-change-path");
    path.append(createPathLabel(row.path, pathNames, { type: row.folder ? "directory" : "file" }));
    const meta = el("span", "chat-change-meta");
    if (counts) {
      meta.append(el("span", "chat-change-added", `+${counts[0]}`), el("span", "chat-change-removed", `−${counts[1]}`));
    }
    if (state === "applied" || state === "changed") {
      const icon = el("span", "chat-change-glyph chat-change-state-icon");
      icon.setAttribute("aria-hidden", "true");
      meta.append(icon);
    }
    if (text) meta.append(el("span", "", text));
    open.append(path, meta);

    const buttons = el("span", "chat-change-actions");
    const h = hints(row);
    const at = row.index;
    if (decides(row) && (row.held || row.step.at === "drawn")) {
      buttons.append(
        iconButton("chat-change-apply", h.apply, () => apply(row, rows.length === 1), { action: "apply", row: at }),
        iconButton("chat-change-decline", h.decline, () => decline(row), { action: "decline", row: at }),
      );
    }
    if (!row.held && applied(row)) {
      buttons.append(iconButton("chat-change-undo", h.undo, () => undo(row), { action: "undo", row: at }));
    }
    if (row.held && decidedWhole(row)) {
      const hint = applied(row) ? "Undo accepting, to decide again" : "Undo rejecting, to decide again";
      buttons.append(iconButton("chat-change-undo", hint, () => redecide(row), { action: "undo", row: at }));
    }
    line.append(open, buttons);
    item.append(line);
    if (row.lines) item.append(linesElement(row));

    const note = noteOf(row);
    if (note) item.append(note);
    const outside = outsideLine(row) ?? waitLine(row);
    if (outside) item.append(outside);
    return item;
  }

  // Under a Flow's or Table's row: a line per node, entry or column its
  // change touches, each showing that change in the pane while there is one
  // to show.
  function linesElement(row: Row): HTMLElement {
    const shows = row.step.at === "drawn" || row.step.at === "applied";
    const list = el("ul", "chat-change-lines");
    for (const [index, line] of (row.lines ?? []).entries()) {
      const item = el("li", "chat-change-line-item");
      const button = shows ? el("button", "chat-change-line") : el("div", "chat-change-line");
      if (button instanceof HTMLButtonElement) {
        button.type = "button";
        button.addEventListener("click", () => void showLine(row, index));
      }
      if (row.step.at === "drawn" && index === row.current) button.setAttribute("aria-current", "true");
      button.append(...lineParts(line));
      item.append(button);
      list.append(item);
    }
    return list;
  }

  // Under a row: the file it uses, why it wasn't written, or what its undo
  // left behind.
  function noteOf(row: Row): HTMLElement | undefined {
    const { step } = row;
    const warning = (text: string) => {
      const note = el("div", "chat-change-note is-warning");
      note.append(el("span", "", text));
      return note;
    };
    if (step.at === "drawn" && step.conflict) {
      return warning(
        isDrawnWhole(row.path)
          ? `Changed since the assistant read it: its change is drawn ${drawnWhere(row.path)}.`
          : "Changed since the assistant read it: its changes are drawn over the file in the editor.",
      );
    }
    if (step.at === "refused") return warning(step.why);
    if (step.at === "undone" && step.why) {
      const note = el("div", "chat-change-note");
      note.append(el("span", "", step.why));
      return note;
    }
    const uses = usesOf(row)[0];
    if (!uses) return undefined;
    const note = el("div", "chat-change-note");
    note.append(el("span", "", "Uses"), createPathLabel(uses.path, pathNames, { type: "file" }));
    return note;
  }

  function footerButton(
    label: string,
    run: () => Promise<void>,
    pointed: Reach,
    button: HTMLButtonElement = el("button", "btn", label),
  ): HTMLButtonElement {
    button.type = "button";
    button.disabled = busy;
    button.addEventListener("click", () => void act(run));
    button.addEventListener("pointerenter", () => setReach(pointed));
    button.addEventListener("pointerleave", () => setReach(undefined));
    return button;
  }

  async function applyAll(): Promise<void> {
    for (const row of rows) if (decides(row)) await apply(row, rows.length === 1);
  }

  async function declineAll(): Promise<void> {
    for (const row of rows) if (decides(row)) await decline(row);
  }

  async function undoAll(): Promise<void> {
    for (const row of [...rows].reverse()) if (written(row)) await undo(row);
  }

  // Redrawn whole on every change. A button that had the focus hands it to
  // its row's open button, which stays.
  function render(): void {
    for (const row of rows) if (applied(row)) row.made = true;
    const focused = document.activeElement;
    const focusedRow = [...list.children].findIndex((item) => item.contains(focused));
    head.textContent = headText();
    list.replaceChildren(...rows.map(rowElement));
    const buttons: HTMLButtonElement[] = [];
    const open = rows.filter(decides);
    if (proposing && open.length > 0) {
      // The pair every proposal is decided with. One left is one decision,
      // as the canvas's Accept is, not an "all".
      const which = open.length === 1 ? "" : open.length < rows.length ? " the rest" : " all";
      const accept = buildProposalAction(`Accept${which}`, "apply", "accept");
      const reject = buildProposalAction(`Reject${which}`, "decline", "reject");
      buttons.push(
        footerButton(`Accept${which}`, applyAll, { action: "applyAll" }, accept),
        footerButton(`Reject${which}`, declineAll, { action: "declineAll" }, reject),
      );
    } else if (!proposing && rows.some(written)) {
      buttons.push(footerButton(touched ? "Undo the rest" : "Undo all", undoAll, { action: "undoAll" }));
    }
    footer.replaceChildren(...buttons);
    footer.hidden = buttons.length === 0;
    if (focusedRow !== -1) list.children[focusedRow]?.querySelector<HTMLElement>(".chat-change-open")?.focus();
    setReach(reach);
    for (const row of rows) for (const listener of row.listeners) listener();
  }

  render();

  return {
    element,
    async start() {
      notes = [];
      busy = true;
      try {
        await land();
      } finally {
        const said = notes;
        notes = undefined;
        busy = false;
        commit(said);
      }
    },
    close() {
      gone = true;
      for (const row of rows) for (const listener of row.listeners) listener();
    },
  };
}

/** A kept card's rows, as a reopened thread draws them: what each said last,
 * with nothing to open or decide. */
export function keptChangeRows(rows: readonly ChatCardRow[]): HTMLElement {
  const list = el("ul", "chat-changes-list");
  for (const row of rows) {
    const item = el("li", "chat-change");
    item.dataset.state = row.state;
    const line = el("div", "chat-change-row");
    const shown = el("div", "chat-change-open");
    const path = el("span", "chat-change-path");
    path.append(createPathLabel(row.path, pathNames, { type: row.folder ? "directory" : "file" }));
    const meta = el("span", "chat-change-meta");
    if (row.state === "applied" || row.state === "changed") {
      const icon = el("span", "chat-change-glyph chat-change-state-icon");
      icon.setAttribute("aria-hidden", "true");
      meta.append(icon);
    }
    meta.append(el("span", "", row.said));
    shown.append(path, meta);
    line.append(shown);
    item.append(line);
    if (row.lines) {
      const lines = el("ul", "chat-change-lines");
      for (const each of row.lines) {
        const kept = el("li", "chat-change-line-item");
        const parts = el("div", "chat-change-line");
        parts.append(...lineParts(each));
        kept.append(parts);
        lines.append(kept);
      }
      item.append(lines);
    }
    list.append(item);
  }
  return list;
}

// Whether a change to the file is taken or left whole by the pane drawing it.
const isDrawnWhole = (path: string): boolean => isFlowFile(path) || isTableFile(path) || isCanvasFile(path);

// Where a change drawn over its document shows.
function drawnWhere(path: string): string {
  if (isFlowFile(path)) return "in the graph";
  if (isTableFile(path)) return "in the Table";
  return isCanvasFile(path) ? "on the canvas" : "in the editor";
}

// A line's glyph, what it names and what the change does there.
function lineParts({ name, said, kind }: ChatCardLine): HTMLElement[] {
  const glyph = el("span", `chat-change-glyph chat-change-line-glyph ${kind}`);
  glyph.setAttribute("aria-hidden", "true");
  const label = el("span", "chat-change-line-name", name);
  label.dataset.tooltipOverflow = "";
  label.dataset.tooltip = name;
  return [glyph, label, el("span", `chat-change-line-said ${kind}`, said)];
}
