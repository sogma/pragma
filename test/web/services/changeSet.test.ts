// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnChange } from "../../../src/protocol/api.ts";
import { postCreateEntry, putFile, SaveConflictError } from "../../../web/core/apiClient.ts";
import type { ChangeView } from "../../../web/core/changeView.ts";
import type { ProposalOutcome } from "../../../web/editProposal.ts";
import {
  type ChangeSet,
  type ChangeSetDeps,
  createChangeSet,
  type ProposalSurface,
} from "../../../web/services/changeSet.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postCreateEntry: vi.fn(),
  putFile: vi.fn(),
}));

// A cast folder holding Mara's sheet and a Table, a Flow that adds a row to
// the Table, and an edit linking the Table from the outline.
const CAST: TurnChange[] = [
  { kind: "create", parentPath: "", name: "cast", type: "directory" },
  { kind: "create", parentPath: "cast", name: "Mara.md", type: "file", content: "# Mara\n", needs: [0] },
  { kind: "create", parentPath: "cast", name: "cast.table.html", type: "file", content: "<table>\n", needs: [0] },
  { kind: "create", parentPath: "", name: "Add cast.flow.html", type: "file", content: "<flow>\n", needs: [2] },
  {
    kind: "edit",
    path: "outline.md",
    before: "# Outline\n",
    newContent: "# Outline\n\nCast: [[cast/cast.table.html]]\n",
    revision: "r1",
  },
];

const OUTLINE = CAST[4];
// Mara's sheet on its own, in a folder already there.
const MARA: TurnChange = { kind: "create", parentPath: "cast", name: "Mara.md", type: "file", content: "# Mara\n" };

const allApplied = (count: number): ProposalOutcome => ({ accepted: count, rejected: 0, dropped: 0, replaced: false });

// The editor's side as a test sets it: `propose` and `decideProposal` stand
// in for the editor area's.
function setup(
  turn: TurnChange[],
  mode: "suggesting" | "editing",
  { propose, decideProposal, ...overrides }: Partial<ChangeSetDeps & ProposalSurface> = {},
) {
  const deps: ChangeSetDeps = {
    proposals: { propose: propose ?? vi.fn(() => undefined), decideProposal: decideProposal ?? vi.fn(() => false) },
    revealCreatedEntry: vi.fn(async () => {}),
    trashEntry: vi.fn(async () => ({})),
    tabs: { openEntryBeside: vi.fn(async () => {}), openProposal: vi.fn(async () => {}) },
    chatTitle: () => "Set up the cast list",
    keep: vi.fn(),
    ...overrides,
  };
  const set = createChangeSet(deps, turn, mode);
  document.body.replaceChildren(set.element);
  return { deps, set };
}

const items = (set: ChangeSet) => [...set.element.querySelectorAll<HTMLElement>(".chat-change")];
const item = (set: ChangeSet, path: string) => {
  const found = items(set).find((each) => each.querySelector<HTMLElement>(".path-label")?.dataset.tooltip === path);
  if (!found) throw new Error(`no row for ${path}`);
  return found;
};
// Each row as the writer reads it: its path, what it says, its color.
const rows = (set: ChangeSet) =>
  items(set).map((each) => [
    each.querySelector<HTMLElement>(".path-label")?.dataset.tooltip,
    each.querySelector(".chat-change-meta")?.textContent,
    each.dataset.state,
  ]);
const button = (set: ChangeSet, path: string, kind: "apply" | "decline" | "undo") =>
  item(set, path).querySelector<HTMLButtonElement>(`.chat-change-${kind}`);
const footer = (set: ChangeSet, label: string) =>
  [...set.element.querySelectorAll<HTMLButtonElement>(".chat-confirm-actions button")].find(
    (each) => each.textContent === label,
  );
const head = (set: ChangeSet) => set.element.querySelector(".chat-changes-head")?.textContent;
const reached = (set: ChangeSet) =>
  items(set)
    .filter((each) => each.dataset.reach)
    .map((each) => `${each.querySelector<HTMLElement>(".path-label")?.dataset.tooltip}:${each.dataset.reach}`);

beforeEach(() => {
  vi.mocked(postCreateEntry)
    .mockReset()
    .mockImplementation(async (parent, name, type) => ({ path: parent ? `${parent}/${name}` : name, type }));
  vi.mocked(putFile).mockReset().mockResolvedValue({ revision: "r2" });
});

describe("a turn's changes in Suggesting", () => {
  it("lists each on one card in the order given, writing nothing", async () => {
    const { set, deps } = setup(CAST, "suggesting");
    await set.start();
    expect(head(set)).toBe("Apply these 5 changes?");
    expect(rows(set)).toEqual([
      ["cast", "New", "pending"],
      ["cast/Mara.md", "New", "pending"],
      ["cast/cast.table.html", "New", "pending"],
      ["Add cast.flow.html", "New", "pending"],
      ["outline.md", "+2−0", "pending"],
    ]);
    expect(postCreateEntry).not.toHaveBeenCalled();
    expect(putFile).not.toHaveBeenCalled();
    expect(deps.keep).toHaveBeenLastCalledWith(
      ["Proposed 5 changes, not decided."],
      expect.arrayContaining([{ path: "cast", folder: true, said: "Not decided", state: "pending" }]),
      undefined,
    );
  });

  it("creates what a change needs before it, and tells the copilot all of it at once", async () => {
    const { set, deps } = setup(CAST, "suggesting");
    await set.start();
    const flow = button(set, "Add cast.flow.html", "apply");
    expect(flow?.getAttribute("aria-label")).toBe("Create, after cast and cast/cast.table.html");

    flow?.click();
    await vi.waitFor(() => expect(head(set)).toBe("3 of 5 changes decided."));
    expect(vi.mocked(postCreateEntry).mock.calls.map(([parent, name]) => `${parent}/${name}`)).toEqual([
      "/cast",
      "cast/cast.table.html",
      "/Add cast.flow.html",
    ]);
    expect(rows(set).map(([path, said]) => `${path} ${said}`)).toEqual([
      "cast Created",
      "cast/Mara.md New",
      "cast/cast.table.html Created",
      "Add cast.flow.html Created",
      "outline.md +2−0",
    ]);
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(
      '(The writer created "cast".) (The writer created "cast/cast.table.html".) (The writer created "Add cast.flow.html".)',
    );
    // Several changes open none of the new files.
    expect(deps.revealCreatedEntry).not.toHaveBeenCalled();
  });

  it("declines what needs a change along with it", async () => {
    const { set } = setup(CAST, "suggesting");
    await set.start();
    const folder = button(set, "cast", "decline");
    expect(folder?.getAttribute("aria-label")).toBe(
      "Don't create, nor cast/Mara.md, cast/cast.table.html and Add cast.flow.html",
    );
    folder?.click();
    await vi.waitFor(() => expect(head(set)).toBe("4 of 5 changes decided."));
    expect(rows(set).map(([, said]) => said)).toEqual([
      "Not created",
      "Not created",
      "Not created",
      "Not created",
      "+2−0",
    ]);
    expect(postCreateEntry).not.toHaveBeenCalled();
  });

  it("marks every row a button under the pointer would decide", async () => {
    const { set } = setup(CAST, "suggesting");
    await set.start();
    button(set, "Add cast.flow.html", "apply")?.dispatchEvent(new Event("pointerenter"));
    expect(reached(set)).toEqual(["cast:apply", "cast/cast.table.html:apply", "Add cast.flow.html:apply"]);
    button(set, "Add cast.flow.html", "apply")?.dispatchEvent(new Event("pointerleave"));
    expect(reached(set)).toEqual([]);

    button(set, "cast/cast.table.html", "decline")?.dispatchEvent(new Event("pointerenter"));
    expect(reached(set)).toEqual(["cast/cast.table.html:decline", "Add cast.flow.html:decline"]);
    footer(set, "Apply all")?.dispatchEvent(new Event("pointerenter"));
    expect(reached(set)).toHaveLength(5);
  });

  it("applies the rest in order with the footer, saying how it went", async () => {
    const { set, deps } = setup(CAST, "suggesting");
    await set.start();
    button(set, "cast/Mara.md", "decline")?.click();
    await vi.waitFor(() => expect(footer(set, "Apply the rest")).toBeDefined());
    footer(set, "Apply the rest")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Applied 4 of the 5 changes."));
    expect(putFile).toHaveBeenCalledWith("outline.md", OUTLINE.kind === "edit" && OUTLINE.newContent, "r1", {
      source: "copilot",
    });
    expect(set.element.querySelector(".chat-confirm-actions")?.hasAttribute("hidden")).toBe(true);
    expect(vi.mocked(deps.keep).mock.lastCall?.[1]).toEqual([
      { path: "cast", folder: true, said: "Created", state: "applied" },
      { path: "cast/Mara.md", said: "Not created", state: "declined" },
      { path: "cast/cast.table.html", said: "Created", state: "applied" },
      { path: "Add cast.flow.html", said: "Created", state: "applied" },
      { path: "outline.md", said: "Applied", state: "applied" },
    ]);
  });

  it("opens a change in a tab of its own, which decides it as the row does", async () => {
    const { set, deps } = setup(CAST, "suggesting");
    await set.start();
    expect(item(set, "cast").querySelector<HTMLButtonElement>(".chat-change-open")?.disabled).toBe(true);
    item(set, "cast/cast.table.html").querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    const view = vi.mocked(deps.tabs.openProposal).mock.lastCall?.[0] as ChangeView;
    expect(view).toMatchObject({ path: "cast/cast.table.html", before: "", after: "<table>\n", creates: true });

    const look = view.look();
    expect(look).toMatchObject({
      who: "Proposed by the copilot",
      when: "Set up the cast list",
      related: { words: "Used by", path: "Add cast.flow.html", after: ", proposed with it" },
    });
    expect(look.actions.map(({ label, hint }) => `${label}: ${hint}`)).toEqual([
      "Don't create: Don't create, nor Add cast.flow.html",
      "Create: Create, after cast",
    ]);

    const seen = vi.fn();
    view.watch(seen);
    look.actions[1].point(true);
    expect(reached(set)).toEqual(["cast:apply", "cast/cast.table.html:apply"]);
    look.actions[1].run();
    await vi.waitFor(() => expect(view.look().outcome).toEqual({ text: "Created", state: "applied" }));
    expect(view.look().actions).toEqual([]);
    expect(reached(set)).toEqual([]);
    expect(seen).toHaveBeenCalled();
  });

  it("draws an edit to a document on screen over it, decided there or from the row", async () => {
    let settle: (outcome: ProposalOutcome) => void = () => {};
    const proposeEdit = vi.fn<ProposalSurface["propose"]>((_edit, onSettled) => {
      settle = onSettled;
      return 2;
    });
    const decideProposal = vi.fn((_path: string, accept: boolean) => {
      settle({ ...allApplied(accept ? 2 : 0), rejected: accept ? 0 : 2 });
      return true;
    });
    const { set, deps } = setup([OUTLINE], "suggesting", { propose: proposeEdit, decideProposal });
    await set.start();
    expect(proposeEdit).toHaveBeenCalledWith(
      {
        path: "outline.md",
        before: "# Outline\n",
        newContent: "# Outline\n\nCast: [[cast/cast.table.html]]\n",
        revision: "r1",
      },
      expect.any(Function),
    );
    expect(rows(set)).toEqual([["outline.md", "2 in the editor", "pending"]]);
    expect(button(set, "outline.md", "apply")?.getAttribute("aria-label")).toBe("Accept its changes");

    item(set, "outline.md").querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith("outline.md");

    button(set, "outline.md", "apply")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Applied the change."));
    expect(decideProposal).toHaveBeenCalledWith("outline.md", true);
    expect(rows(set)).toEqual([["outline.md", "Applied", "applied"]]);
    expect(putFile).not.toHaveBeenCalled();
  });

  it("draws an edit over a file changed since the copilot read it, rather than writing over it", async () => {
    let open = false;
    const proposeEdit = vi.fn<ProposalSurface["propose"]>(() => (open ? 2 : undefined));
    const { set, deps } = setup([OUTLINE], "suggesting", { propose: proposeEdit });
    vi.mocked(deps.tabs.openEntryBeside).mockImplementation(async () => {
      open = true;
    });
    await set.start();
    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    button(set, "outline.md", "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["outline.md", "2 in the editor", "changed"]]));
    expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith("outline.md");
    expect(item(set, "outline.md").querySelector(".chat-change-note")?.textContent).toBe(
      "Changed since the copilot read it: its changes are drawn over the file in the editor.",
    );
  });

  it("leaves a Table changed since unopened and unwritten, for the copilot to redo", async () => {
    const table: TurnChange = {
      kind: "edit",
      path: "cast.table.html",
      before: "a\n",
      newContent: "b\n",
      revision: "r1",
    };
    const { set, deps } = setup([table], "suggesting");
    await set.start();
    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    button(set, "cast.table.html", "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["cast.table.html", "Not applied", "changed"]]));
    expect(deps.tabs.openEntryBeside).not.toHaveBeenCalled();
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(
      `(Your edit to "cast.table.html" wasn't applied: it changed after you read it.)`,
    );
  });

  const FLOW: TurnChange = { kind: "edit", path: "story.flow.html", before: "a\n", newContent: "b\n", revision: "r1" };

  it("draws a Flow changed since over its canvas, rather than writing over it", async () => {
    let open = false;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, _onSettled, apply) => (open && !apply ? 3 : undefined));
    const decideProposal = vi.fn(() => true);
    const { set, deps } = setup([FLOW], "suggesting", { propose, decideProposal });
    vi.mocked(deps.tabs.openEntryBeside).mockImplementation(async () => {
      open = true;
    });
    await set.start();
    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    button(set, "story.flow.html", "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "3 in the editor", "changed"]]));
    expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith("story.flow.html");
    button(set, "story.flow.html", "apply")?.click();
    await vi.waitFor(() => expect(decideProposal).toHaveBeenCalledWith("story.flow.html", true));
  });

  // Its pane holds the file, and a write under it would be saved over.
  it("applies a Flow opened since the turn on its canvas, not over its file", async () => {
    let open = false;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, onSettled, apply) => {
      if (!open || !apply) return undefined;
      onSettled({ ...allApplied(1), dropped: 1, note: "(The writer's `text_1` on node `a` stayed.)" });
      return 2;
    });
    const { set, deps } = setup([FLOW], "suggesting", { propose });
    await set.start();
    open = true;
    button(set, "story.flow.html", "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "Applied 1 of 2", "applied"]]));
    expect(putFile).not.toHaveBeenCalled();
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe("(The writer's `text_1` on node `a` stayed.)");
  });

  it("tells the copilot what stayed the writer's when a drawn Flow change is accepted", async () => {
    let settle: ((outcome: ProposalOutcome) => void) | undefined;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, onSettled) => {
      settle = onSettled;
      return 2;
    });
    const decideProposal = vi.fn(() => {
      settle?.({ ...allApplied(1), dropped: 1, note: "(The writer's `text_1` on node `a` stayed.)" });
      return true;
    });
    const { set, deps } = setup([FLOW], "suggesting", { propose, decideProposal });
    await set.start();
    button(set, "story.flow.html", "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "Applied 1 of 2", "applied"]]));
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(
      '(The writer accepted the proposed changes to "story.flow.html".) (The writer\'s `text_1` on node `a` stayed.)',
    );
  });

  it("opens a lone new file once it is created, as one made by hand is", async () => {
    const { set, deps } = setup([MARA], "suggesting");
    await set.start();
    button(set, "cast/Mara.md", "apply")?.click();
    await vi.waitFor(() =>
      expect(deps.revealCreatedEntry).toHaveBeenCalledWith({ path: "cast/Mara.md", type: "file" }),
    );
  });
});

describe("a turn's changes in Editing", () => {
  it("writes each in order, and Undo all takes them back newest first", async () => {
    const order: string[] = [];
    vi.mocked(postCreateEntry).mockImplementation(async (parent, name, type) => {
      order.push(name);
      return { path: parent ? `${parent}/${name}` : name, type };
    });
    vi.mocked(putFile).mockImplementation(async (path) => {
      order.push(path);
      return { revision: "r2" };
    });
    const trashEntry = vi.fn(async (path: string) => {
      order.push(`trash ${path}`);
      return {};
    });
    const { set, deps } = setup(CAST, "editing", { trashEntry });
    await set.start();
    expect(order).toEqual(["cast", "Mara.md", "cast.table.html", "Add cast.flow.html", "outline.md"]);
    expect(head(set)).toBe("Made 5 changes.");
    expect(rows(set).map(([, said]) => said)).toEqual(["Created", "Created", "Created", "Created", "Edited"]);
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBeUndefined();
    expect(deps.revealCreatedEntry).not.toHaveBeenCalled();

    order.length = 0;
    footer(set, "Undo all")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Undid all 5 changes."));
    expect(order).toEqual([
      "outline.md",
      "trash Add cast.flow.html",
      "trash cast/cast.table.html",
      "trash cast/Mara.md",
      "trash cast",
    ]);
    expect(putFile).toHaveBeenLastCalledWith("outline.md", "# Outline\n", "r2");
    expect(rows(set).map(([, said]) => said)).toEqual([
      "In the Trash",
      "In the Trash",
      "In the Trash",
      "In the Trash",
      "Undone",
    ]);
  });

  it("undoes what needs a change before it", async () => {
    const { set, deps } = setup(CAST.slice(0, 4), "editing");
    await set.start();
    expect(button(set, "cast/cast.table.html", "undo")?.getAttribute("aria-label")).toBe(
      "Move to the Trash, with Add cast.flow.html",
    );
    button(set, "cast/cast.table.html", "undo")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Made 4 changes. Undid 2."));
    expect(vi.mocked(deps.trashEntry).mock.calls.map(([path]) => path)).toEqual([
      "Add cast.flow.html",
      "cast/cast.table.html",
    ]);
  });

  it("leaves a file changed since unwritten, for the writer to review in the editor", async () => {
    let settle: (outcome: ProposalOutcome) => void = () => {};
    let open = false;
    const proposeEdit = vi.fn<ProposalSurface["propose"]>((_edit, onSettled) => {
      if (!open) return undefined;
      settle = onSettled;
      return 2;
    });
    const { set, deps } = setup([OUTLINE], "editing", { propose: proposeEdit });
    vi.mocked(deps.tabs.openEntryBeside).mockImplementation(async () => {
      open = true;
    });
    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    await set.start();
    expect(head(set)).toBe("Didn't make the change.");
    expect(rows(set)).toEqual([["outline.md", "Not written", "changed"]]);
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(
      `(Your edit to "outline.md" wasn't written: it changed after you read it.)`,
    );

    item(set, "outline.md").querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    const view = vi.mocked(deps.tabs.openProposal).mock.lastCall?.[0] as ChangeView;
    expect(view.look()).toMatchObject({
      who: "Proposed by the copilot",
      outcome: { text: "Changed since the copilot read it, so this edit wasn't written.", state: "changed" },
    });
    const [review] = view.look().actions;
    expect(review.label).toBe("Review in the editor");
    review.run();
    await vi.waitFor(() => expect(rows(set)).toEqual([["outline.md", "2 in the editor", "changed"]]));

    settle(allApplied(2));
    expect(rows(set)).toEqual([["outline.md", "Applied in the editor", "applied"]]);
    expect(head(set)).toBe("Made 1 change.");
  });

  it("applies an edit to the document on screen there, and Undo applies its reverse", async () => {
    const proposeEdit = vi.fn<ProposalSurface["propose"]>((_edit, onSettled, apply) => {
      if (apply) onSettled(allApplied(2));
      return 2;
    });
    const { set } = setup([OUTLINE], "editing", { propose: proposeEdit });
    await set.start();
    expect(rows(set)).toEqual([["outline.md", "Applied in the editor", "applied"]]);

    button(set, "outline.md", "undo")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["outline.md", "Undone", "declined"]]));
    expect(proposeEdit).toHaveBeenLastCalledWith(
      {
        path: "outline.md",
        before: "# Outline\n\nCast: [[cast/cast.table.html]]\n",
        newContent: "# Outline\n",
        revision: "r1",
      },
      expect.any(Function),
      true,
    );
  });

  it("tells the copilot what the surface says it kept of the writer's, in place of a count", async () => {
    const note = "(The writer had changed these since you read it, so theirs stayed: `text` on node `p`.)";
    const proposeEdit = vi.fn<ProposalSurface["propose"]>((_edit, onSettled) => {
      onSettled({ accepted: 1, rejected: 0, dropped: 1, replaced: false, note });
      return 2;
    });
    const { set, deps } = setup([OUTLINE], "editing", { propose: proposeEdit });
    await set.start();
    expect(rows(set)).toEqual([["outline.md", "Applied 1 of 2", "applied"]]);
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(note);
  });

  it("says what is still left of a move to the Trash, and keeps Undo when the writer says no", async () => {
    const note = "1 published document couldn't be unpublished yet. It remains queued for later.";
    const trashEntry = vi.fn<ChangeSetDeps["trashEntry"]>().mockResolvedValueOnce(undefined);
    const { set } = setup([MARA], "editing", { trashEntry });
    await set.start();
    button(set, "cast/Mara.md", "undo")?.click();
    await vi.waitFor(() => expect(button(set, "cast/Mara.md", "undo")?.disabled).toBe(false));
    expect(rows(set)).toEqual([["cast/Mara.md", "Created", "applied"]]);

    trashEntry.mockResolvedValueOnce({ unpublishNote: note });
    button(set, "cast/Mara.md", "undo")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["cast/Mara.md", "In the Trash", "declined"]]));
    expect(item(set, "cast/Mara.md").querySelector(".chat-change-note")?.textContent).toBe(note);
  });

  it("holds back what needs a change that wasn't made", async () => {
    vi.mocked(postCreateEntry).mockRejectedValueOnce(new Error("A file named cast already exists"));
    const { set } = setup(CAST.slice(0, 2), "editing");
    await set.start();
    expect(rows(set)).toEqual([
      ["cast", "Not created", "changed"],
      ["cast/Mara.md", "Not created", "changed"],
    ]);
    expect(item(set, "cast/Mara.md").querySelector(".chat-change-note")?.textContent).toBe(
      "Not created: it needs cast, which wasn't made.",
    );
    expect(postCreateEntry).toHaveBeenCalledTimes(1);
  });

  it("opens a lone new file", async () => {
    const { set, deps } = setup([MARA], "editing");
    await set.start();
    expect(deps.revealCreatedEntry).toHaveBeenCalledWith({ path: "cast/Mara.md", type: "file" });
  });
});

describe("a change's tab", () => {
  it("says so once its chat is deleted", async () => {
    const { set, deps } = setup(CAST, "suggesting");
    await set.start();
    item(set, "cast/Mara.md").querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    const view = vi.mocked(deps.tabs.openProposal).mock.lastCall?.[0] as ChangeView;
    const seen = vi.fn();
    view.watch(seen);
    set.close();
    expect(seen).toHaveBeenCalled();
    expect(view.look().gone).toBe(true);
  });
});
