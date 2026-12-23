// @vitest-environment jsdom
import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import {
  abandonProposal,
  acceptAll,
  drawnChanges,
  editProposal,
  type NewProposal,
  type ProposedBy,
  pendingChanges,
  proposalBy,
  proposeEdit,
  proposeReplacement,
  rejectAll,
} from "../../web/editProposal.ts";
import { diffWords, reviewHunks } from "../../web/lineDiff.ts";
import { polyfillRangeRects } from "./support/codemirrorJsdom.ts";

polyfillRangeRects();

function setup(doc: string, extra: { readOnly?: boolean } = {}) {
  const controls = document.createElement("div");
  document.body.append(controls);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [history(), editProposal({ controls }), EditorState.readOnly.of(extra.readOnly ?? false)],
    }),
    parent: document.body,
  });
  const show = (as: "original" | "changes" | "edited") =>
    controls.querySelector<HTMLButtonElement>(`.edit-proposal-show-${as}`)?.click();
  return { view, bar: () => controls, show };
}

function proposal(base: string, after: string, rest: Partial<NewProposal> = {}): NewProposal {
  return { base, hunks: diffWords(base, after), ...rest };
}

const ASSISTANT: ProposedBy = { source: "assistant", sourceRef: "anthropic/claude-x" };

function click(view: EditorView, selector: string, index = 0): void {
  const button = view.dom.querySelectorAll<HTMLButtonElement>(selector)[index];
  if (!button) throw new Error(`no ${selector} at ${index}`);
  button.click();
}

describe("editProposal", () => {
  it("draws the changes over the text without touching it", () => {
    const { view, bar } = setup("one two three\n");
    expect(proposeEdit(view, proposal("one two three\n", "uno two tres\n"))).toBe(2);

    expect(view.state.doc.toString()).toBe("one two three\n");
    expect([...view.dom.querySelectorAll(".cm-proposal-delete")].map((el) => el.textContent)).toEqual(["one", "three"]);
    expect([...view.dom.querySelectorAll(".cm-proposal-insert")].map((el) => el.textContent)).toEqual(["uno", "tres"]);
    expect(bar().hidden).toBe(false);
    const changes = bar().querySelector<HTMLElement>(".edit-proposal-show-changes");
    expect(changes?.dataset.tooltip).toBe("2 changes");
    expect(changes?.getAttribute("aria-label")).toBe("Changes");
    expect(bar().querySelector(".edit-proposal-summary")?.textContent).toBe("");
  });

  it("decides each change on its own and reports once none is left", () => {
    const onSettled = vi.fn();
    const { view, bar } = setup("one two three\n");
    proposeEdit(view, proposal("one two three\n", "uno two tres\n", { onSettled }));

    click(view, ".cm-proposal-accept", 0);
    expect(view.state.doc.toString()).toBe("uno two three\n");
    expect(onSettled).not.toHaveBeenCalled();

    click(view, ".cm-proposal-reject", 0);
    expect(view.state.doc.toString()).toBe("uno two three\n");
    expect(onSettled).toHaveBeenCalledWith({ accepted: 1, rejected: 1, dropped: 0, replaced: false });
    expect(bar().hidden).toBe(true);
  });

  it("accepts everything left as one undoable edit, then the extras", () => {
    const apply = vi.fn();
    const onSettled = vi.fn();
    const { view, bar } = setup("one two three\n");
    proposeEdit(
      view,
      proposal("one two three\n", "uno two tres\n", { extras: [{ label: 'Title: "Uno"', apply }], onSettled }),
    );
    expect(bar().textContent).toContain('Title: "Uno"');

    acceptAll(view);

    expect(view.state.doc.toString()).toBe("uno two tres\n");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith({ accepted: 3, rejected: 0, dropped: 0, replaced: false });
    undo(view);
    expect(view.state.doc.toString()).toBe("one two three\n");
  });

  it("rejects everything left without changing the text or applying extras", () => {
    const apply = vi.fn();
    const onSettled = vi.fn();
    const { view } = setup("one two three\n");
    proposeEdit(view, proposal("one two three\n", "uno two tres\n", { extras: [{ label: "x", apply }], onSettled }));

    rejectAll(view);

    expect(view.state.doc.toString()).toBe("one two three\n");
    expect(apply).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledWith({ accepted: 0, rejected: 3, dropped: 0, replaced: false });
  });

  it("carries changes through the user's edits, and drops one they ran into", () => {
    const onSettled = vi.fn();
    const { view } = setup("one two three\n");
    proposeEdit(view, proposal("one two three\n", "uno two tres\n", { onSettled }));

    view.dispatch({ changes: { from: 0, insert: ">> " } }); // at a change's edge: it stands, shifted
    expect(pendingChanges(view.state)).toEqual([
      { id: 0, from: 3, to: 6, insert: "uno" },
      { id: 1, from: 11, to: 16, insert: "tres" },
    ]);

    view.dispatch({ changes: { from: 13, to: 14, insert: "X" } }); // inside "three"
    expect(pendingChanges(view.state).map((hunk) => hunk.insert)).toEqual(["uno"]);

    acceptAll(view);
    expect(view.state.doc.toString()).toBe(">> uno two thXee\n");
    expect(onSettled).toHaveBeenCalledWith({ accepted: 1, rejected: 0, dropped: 1, replaced: false });
  });

  it("carries a proposal made against older text onto the current one", () => {
    const { view } = setup("one two three\nadded while waiting\n");
    expect(proposeEdit(view, proposal("one two three\n", "uno two tres\n"))).toBe(2);

    acceptAll(view);
    expect(view.state.doc.toString()).toBe("uno two tres\nadded while waiting\n");
  });

  it("drops what the user changed since the base, and shows nothing when nothing is left", () => {
    const { view } = setup("one 2 three\n");
    expect(proposeEdit(view, proposal("one two three\n", "one deux three\n"))).toBe(0);
    expect(pendingChanges(view.state)).toEqual([]);
  });

  it("settles a pending proposal as replaced when a newer one arrives", () => {
    const first = vi.fn();
    const { view } = setup("one two three\n");
    proposeEdit(view, proposal("one two three\n", "uno two three\n", { onSettled: first }));
    proposeEdit(view, proposal("one two three\n", "one two tres\n"));

    expect(first).toHaveBeenCalledWith({ accepted: 0, rejected: 0, dropped: 0, replaced: true });
    expect(pendingChanges(view.state).map((hunk) => hunk.insert)).toEqual(["tres"]);
  });

  it("reports what was left as dropped when its state is thrown away", () => {
    const onSettled = vi.fn();
    const { view } = setup("one two three\n");
    proposeEdit(view, proposal("one two three\n", "uno two tres\n", { onSettled }));

    abandonProposal(view.state);

    expect(onSettled).toHaveBeenCalledWith({ accepted: 0, rejected: 0, dropped: 2, replaced: false });
  });

  it("shows a proposal in a read-only editor but decides none of it", () => {
    const { view, bar } = setup("one two three\n", { readOnly: true });
    proposeEdit(view, proposal("one two three\n", "uno two tres\n"));

    expect(view.dom.querySelectorAll(".cm-proposal-insert")).toHaveLength(2);
    expect(bar().hidden).toBe(true);
    acceptAll(view);
    expect(view.state.doc.toString()).toBe("one two three\n");
  });

  it("stacks a long rewritten paragraph's new text under the old, and keeps a short one on its line", () => {
    const long = "The node changes one row of a Table on the wire it is given.\n";
    const { view } = setup(long);
    proposeEdit(view, {
      base: long,
      hunks: reviewHunks(long, "Each run updates specified cells in a matching row.\n"),
    });
    expect(view.dom.querySelectorAll(".cm-proposal-break")).toHaveLength(1);

    const short = setup("Old title\n");
    proposeEdit(short.view, { base: "Old title\n", hunks: reviewHunks("Old title\n", "New heading\n") });
    expect(short.view.dom.querySelector(".cm-proposal-break")).toBeNull();
  });

  describe("Edited", () => {
    const before = "one two three\nfour five\nsix seven\n";
    const after = "uno two three\nfour five\nsix siete\n";

    it("draws the text as if every change were accepted, a bar beside each changed line", () => {
      const { view, bar, show } = setup(before);
      proposeEdit(view, proposal(before, after));
      show("edited");

      expect(view.state.doc.toString()).toBe(before);
      expect(view.dom.querySelector(".cm-proposal-delete")).toBeNull();
      expect([...view.dom.querySelectorAll(".cm-proposal-edited")].map((el) => el.textContent)).toEqual([
        "uno",
        "siete",
      ]);
      expect(view.dom.querySelectorAll(".cm-proposal-bar")).toHaveLength(2);
      expect(view.dom.querySelectorAll(".cm-line.cm-proposal-changed")).toHaveLength(2);
      expect(drawnChanges(view.state)).toEqual([]);
      expect(bar().querySelector(".edit-proposal-show-edited")?.getAttribute("aria-pressed")).toBe("true");
    });

    it("opens one line's changes from its bar, to decide there, and closes it again", () => {
      const { view, show } = setup(before);
      proposeEdit(view, proposal(before, after));
      show("edited");

      click(view, ".cm-proposal-bar", 1);
      expect(drawnChanges(view.state).map((hunk) => hunk.insert)).toEqual(["siete"]);
      expect(view.dom.querySelector(".cm-proposal-opened")?.textContent).toContain("siete");
      expect(view.dom.querySelector(".cm-proposal-bar[aria-expanded='true']")).not.toBeNull();

      click(view, ".cm-proposal-accept");
      expect(view.state.doc.toString()).toBe("one two three\nfour five\nsix siete\n");
      expect(view.dom.querySelectorAll(".cm-proposal-bar")).toHaveLength(1);

      click(view, ".cm-proposal-bar");
      expect(drawnChanges(view.state).map((hunk) => hunk.insert)).toEqual(["uno"]);
      click(view, ".cm-proposal-bar");
      expect(drawnChanges(view.state)).toEqual([]);
    });

    it("goes back to the changes marked, and draws every change in a read-only editor", () => {
      const { view, show } = setup(before);
      proposeEdit(view, proposal(before, after));
      show("edited");
      show("changes");
      expect(view.dom.querySelectorAll(".cm-proposal-delete")).toHaveLength(2);
      expect(view.dom.querySelector(".cm-proposal-bar")).toBeNull();

      const reading = setup(before, { readOnly: true });
      proposeEdit(reading.view, proposal(before, after));
      reading.show("edited");
      expect(reading.view.dom.querySelectorAll(".cm-proposal-delete")).toHaveLength(2);
    });

    it("starts a newer proposal in Changes", () => {
      const { view, bar, show } = setup(before);
      proposeEdit(view, proposal(before, after));
      show("edited");
      proposeEdit(view, proposal(before, "one two three\nfour cinco\nsix seven\n"));
      expect(view.dom.querySelectorAll(".cm-proposal-delete")).toHaveLength(1);
      expect(bar().querySelector(".edit-proposal-show-changes")?.getAttribute("aria-pressed")).toBe("true");
    });
  });

  describe("Original", () => {
    it("draws the text as it stands, still editable, with every change left to decide", () => {
      const { view, bar, show } = setup("one two three\n");
      proposeEdit(view, proposal("one two three\n", "uno two tres\n"));
      const marks = () => view.dom.querySelectorAll("[class*='cm-proposal-']").length;
      expect(marks()).toBeGreaterThan(0);

      show("original");
      expect(marks()).toBe(0);
      expect(drawnChanges(view.state)).toEqual([]);
      expect(bar().querySelector(".edit-proposal-show-original")?.getAttribute("aria-pressed")).toBe("true");
      expect(bar().querySelector<HTMLElement>(".edit-proposal-show-changes")?.dataset.tooltip).toBe("2 changes");

      view.dispatch({ changes: { from: view.state.doc.length, insert: "four\n" } });
      expect(marks()).toBe(0);
      bar().querySelector<HTMLButtonElement>(".proposal-action-accept")?.click();
      expect(view.state.doc.toString()).toBe("uno two tres\nfour\n");
    });

    it("still draws every change in a read-only editor", () => {
      const { view, show } = setup("one two three\n", { readOnly: true });
      proposeEdit(view, proposal("one two three\n", "uno two tres\n"));
      show("original");
      expect(view.dom.querySelectorAll(".cm-proposal-delete")).toHaveLength(2);
    });
  });

  describe("alternatives", () => {
    const range = { base: "a quick fox\n", from: 2, to: 7 };
    const shown = (view: EditorView) =>
      [...view.dom.querySelectorAll(".cm-proposal-insert")].map((el) => el.textContent);

    it("draws one alternative at a time, marked against the span, and steps through them", () => {
      const { view, bar } = setup("a quick fox\n");
      expect(proposeReplacement(view, range, ["swift", "sly", "quick red"])).toBe(1);

      expect(shown(view)).toEqual(["swift"]);
      expect(view.dom.querySelector(".cm-proposal-position")?.textContent).toBe("1/3");
      expect(bar().textContent).toContain("Alternative 1 of 3");
      expect(bar().querySelector(".proposal-action-accept")?.textContent).toBe("Accept");
      // A choice is decided whole: no per-hunk buttons on the candidate.
      expect(view.dom.querySelectorAll(".cm-proposal-accept")).toHaveLength(1);

      click(view, ".cm-proposal-next");
      click(view, ".cm-proposal-next");
      expect(shown(view)).toEqual([" red"]);
      click(view, ".cm-proposal-next");
      expect(shown(view)).toEqual(["swift"]);
      click(view, ".cm-proposal-prev");
      expect(view.dom.querySelector(".cm-proposal-position")?.textContent).toBe("3/3");
    });

    it("goes from Original to Changes to show the alternative stepped to", () => {
      const { view, bar, show } = setup("a quick fox\n");
      proposeReplacement(view, range, ["swift", "sly"]);
      show("original");
      expect(view.dom.querySelector(".cm-proposal-actions")).toBeNull();
      bar().querySelector<HTMLButtonElement>(".edit-proposal-next")?.click();
      expect(shown(view)).toEqual(["sly"]);
      expect(bar().querySelector(".edit-proposal-show-changes")?.getAttribute("aria-pressed")).toBe("true");
    });

    it("accepts the alternative showing as one edit", () => {
      const { view, bar } = setup("a quick fox\n");
      proposeReplacement(view, range, ["swift", "sly"]);
      click(view, ".cm-proposal-next");
      click(view, ".cm-proposal-accept");

      expect(view.state.doc.toString()).toBe("a sly fox\n");
      expect(bar().hidden).toBe(true);
      undo(view);
      expect(view.state.doc.toString()).toBe("a quick fox\n");
    });

    it("rejects them all at once, and drops them when the user edits the span", () => {
      const first = setup("a quick fox\n");
      proposeReplacement(first.view, range, ["swift", "sly"]);
      rejectAll(first.view);
      expect(first.view.state.doc.toString()).toBe("a quick fox\n");
      expect(pendingChanges(first.view.state)).toEqual([]);

      const second = setup("a quick fox\n");
      proposeReplacement(second.view, range, ["swift", "sly"]);
      second.view.dispatch({ changes: { from: 0, insert: ">> " } }); // outside: carried
      expect(shown(second.view)).toEqual(["swift"]);
      second.view.dispatch({ changes: { from: 7, to: 8, insert: "U" } }); // inside "quick"
      expect(pendingChanges(second.view.state)).toEqual([]);
    });

    it("treats a single alternative as an ordinary proposal", () => {
      const { view } = setup("a quick fox\n");
      expect(proposeReplacement(view, range, ["swift"])).toBe(1);
      expect(view.dom.querySelector(".cm-proposal-position")).toBeNull();
    });
  });

  it("marks an accepted change with who proposed it: a Flow, the assistant's model, or none", () => {
    const marks: (ProposedBy | undefined)[] = [];
    const view = new EditorView({
      state: EditorState.create({
        doc: "one two three\n",
        extensions: [
          editProposal({ controls: document.createElement("div") }),
          EditorView.updateListener.of((update) => {
            for (const tr of update.transactions) if (tr.docChanged) marks.push(tr.annotation(proposalBy));
          }),
        ],
      }),
      parent: document.body,
    });

    proposeEdit(view, proposal("one two three\n", "uno two three\n"));
    acceptAll(view);
    proposeEdit(view, proposal("uno two three\n", "uno two three!\n", { by: ASSISTANT }));
    acceptAll(view);
    proposeReplacement(view, { base: "uno two three!\n", from: 4, to: 7 }, ["dos"], "flows/tidy.flow.html");
    click(view, ".cm-proposal-accept");
    proposeReplacement(view, { base: "uno dos three!\n", from: 8, to: 13 }, ["tres", "três"], "flows/tidy.flow.html");
    acceptAll(view);

    expect(view.state.doc.toString()).toBe("uno dos tres!\n");
    const flow = { source: "flow", sourceRef: "flows/tidy.flow.html" };
    expect(marks).toEqual([undefined, ASSISTANT, flow, flow]);
  });
});
