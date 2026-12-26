// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnChange } from "../../../src/protocol/api.ts";
import {
  postCreateEntry,
  postRemoveEmptyFolder,
  postSkillFile,
  putFile,
  SaveConflictError,
} from "../../../web/core/apiClient.ts";
import type { ChangeView } from "../../../web/core/changeView.ts";
import type { ProposalLine, ProposalLines, ProposalOutcome } from "../../../web/editProposal.ts";
import {
  type ChangeSet,
  type ChangeSetDeps,
  createChangeSet,
  keptChangeRows,
  type ProposalSurface,
} from "../../../web/services/changeSet.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postCreateEntry: vi.fn(),
  postRemoveEmptyFolder: vi.fn(),
  postSkillFile: vi.fn(),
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
  { propose, decideProposal, showProposalLine, ...overrides }: Partial<ChangeSetDeps & ProposalSurface> = {},
) {
  const deps: ChangeSetDeps = {
    proposals: {
      propose: propose ?? vi.fn(() => undefined),
      decideProposal: decideProposal ?? vi.fn(() => false),
      showProposalLine: showProposalLine ?? vi.fn(() => false),
    },
    revealCreatedEntry: vi.fn(async () => {}),
    trashEntry: vi.fn(async () => ({})),
    tabs: { openEntryBeside: vi.fn(async () => {}), openProposal: vi.fn(async () => {}) },
    threadTitle: () => "Set up the cast list",
    keep: vi.fn(),
    allow: vi.fn(async () => {}),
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
// Each row as the user reads it: its path, what it says, its color.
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
  vi.mocked(postRemoveEmptyFolder).mockReset().mockResolvedValue(false);
  vi.mocked(postSkillFile)
    .mockReset()
    .mockImplementation(async (address) => ({ path: address, type: "file" }));
});

describe("a turn's changes in Suggesting", () => {
  it("lists each on one card in the order given, writing nothing", async () => {
    const { set, deps } = setup(CAST, "suggesting");
    await set.start();
    expect(head(set)).toBe("Accept these 5 changes?");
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

  it("creates what a change needs before it, and tells the assistant all of it at once", async () => {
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
      '(The user created "cast".) (The user created "cast/cast.table.html".) (The user created "Add cast.flow.html".)',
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
    // One change left is one decision, not an "all".
    expect(footer(set, "Accept")).toBeDefined();
    expect(footer(set, "Reject")).toBeDefined();
  });

  it("names what rejecting an edit takes with it", async () => {
    const table: TurnChange = {
      kind: "edit",
      path: "cast.table.html",
      before: "<table>\n",
      newContent: "<table>\n<tr>\n",
      revision: "r1",
    };
    const flow: TurnChange = { ...CAST[3], needs: [0] };
    const { set } = setup([table, flow], "suggesting");
    await set.start();
    expect(button(set, "cast.table.html", "decline")?.getAttribute("aria-label")).toBe(
      "Reject, with Add cast.flow.html",
    );
    expect(button(set, "cast.table.html", "apply")?.getAttribute("aria-label")).toBe("Accept");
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
    footer(set, "Accept all")?.dispatchEvent(new Event("pointerenter"));
    expect(reached(set)).toHaveLength(5);
  });

  it("applies the rest in order with the footer, saying how it went", async () => {
    const { set, deps } = setup(CAST, "suggesting");
    await set.start();
    button(set, "cast/Mara.md", "decline")?.click();
    await vi.waitFor(() => expect(footer(set, "Accept the rest")).toBeDefined());
    // The pair every proposal is decided with, as the graph and a note draw it.
    expect(footer(set, "Accept the rest")?.classList.contains("proposal-action-accept")).toBe(true);
    expect(footer(set, "Reject the rest")?.classList.contains("proposal-action-reject")).toBe(true);
    footer(set, "Accept the rest")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Applied 4 of the 5 changes."));
    expect(putFile).toHaveBeenCalledWith("outline.md", OUTLINE.kind === "edit" && OUTLINE.newContent, "r1", {
      source: "assistant",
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
      who: "Proposed by the assistant",
      when: "Set up the cast list",
      related: { words: "Used by", path: "Add cast.flow.html", after: ", proposed with it" },
    });
    expect(look.actions.map(({ label, hint }) => `${label}: ${hint}`)).toEqual([
      "Don't create: Don't create, nor Add cast.flow.html",
      "Create: Create, after cast",
    ]);
    expect(look.actions.map((action) => action.look)).toEqual(["reject", "accept"]);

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
      false,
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

  it("draws an edit over a file changed since the assistant read it, rather than writing over it", async () => {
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
      "Changed since the assistant read it: its changes are drawn over the file in the editor.",
    );
  });

  it.each([
    ["cast.table.html", "in the Table"],
    ["poster.canvas.html", "on the canvas"],
  ])("draws %s, changed since, %s, rather than writing over it", async (path, where) => {
    const change: TurnChange = { kind: "edit", path, before: "a\n", newContent: "b\n", revision: "r1" };
    let open = false;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, _onSettled, apply) => (open && !apply ? 4 : undefined));
    const decideProposal = vi.fn(() => true);
    const { set, deps } = setup([change], "suggesting", { propose, decideProposal });
    vi.mocked(deps.tabs.openEntryBeside).mockImplementation(async () => {
      open = true;
    });
    await set.start();
    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    button(set, path, "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([[path, `4 ${where}`, "changed"]]));
    expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith(path);
    expect(item(set, path).querySelector(".chat-change-note")?.textContent).toBe(
      `Changed since the assistant read it: its change is drawn ${where}.`,
    );
    button(set, path, "apply")?.click();
    await vi.waitFor(() => expect(decideProposal).toHaveBeenCalledWith(path, true));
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
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "3 in the graph", "changed"]]));
    expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith("story.flow.html");
    button(set, "story.flow.html", "apply")?.click();
    await vi.waitFor(() => expect(decideProposal).toHaveBeenCalledWith("story.flow.html", true));
  });

  // Its pane holds the file, and a write under it would be saved over.
  it("applies a Flow opened since the turn on its canvas, not over its file", async () => {
    let open = false;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, onSettled, apply) => {
      if (!open || !apply) return undefined;
      onSettled({ ...allApplied(1), dropped: 1, note: "(The user's `text_1` on node `a` stayed.)" });
      return 2;
    });
    const { set, deps } = setup([FLOW], "suggesting", { propose });
    await set.start();
    open = true;
    button(set, "story.flow.html", "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "Applied 1 of 2", "applied"]]));
    expect(putFile).not.toHaveBeenCalled();
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe("(The user's `text_1` on node `a` stayed.)");
  });

  it("tells the assistant what stayed the user's when a drawn Flow change is accepted", async () => {
    let settle: ((outcome: ProposalOutcome) => void) | undefined;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, onSettled) => {
      settle = onSettled;
      return 2;
    });
    const decideProposal = vi.fn(() => {
      settle?.({ ...allApplied(1), dropped: 1, note: "(The user's `text_1` on node `a` stayed.)" });
      return true;
    });
    const { set, deps } = setup([FLOW], "suggesting", { propose, decideProposal });
    await set.start();
    button(set, "story.flow.html", "apply")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "Applied 1 of 2", "applied"]]));
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(
      '(The user accepted the proposed changes to "story.flow.html".) (The user\'s `text_1` on node `a` stayed.)',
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

// A Flow open on the graph, as its pane draws a change: a line per node,
// decided whole from the card or the graph.
describe("a Flow's change on the card", () => {
  const FLOW: TurnChange = { kind: "edit", path: "story.flow.html", before: "a\n", newContent: "b\n", revision: "r1" };
  const LINES: ProposalLine[] = [
    { target: "prompt-1", name: "Prompt · text", kind: "kept", said: "yours kept" },
    { target: "join-2", name: "Join Text · separator", kind: "changed", said: '" " → " / "' },
    { target: "prompt-3", name: "Prompt", kind: "added", said: "added" },
  ];
  const lines = (set: ChangeSet) =>
    [...set.element.querySelectorAll<HTMLElement>(".chat-change-line")].map((line) => [
      line.querySelector(".chat-change-line-name")?.textContent,
      line.querySelector(".chat-change-line-said")?.textContent,
      line.tagName === "BUTTON" ? (line.getAttribute("aria-current") ?? "") : "plain",
    ]);
  const footerLabels = (set: ChangeSet) =>
    [...set.element.querySelectorAll<HTMLButtonElement>(".chat-confirm-actions button")].map(
      (each) => each.textContent,
    );

  // The graph's side: it draws the change, tells its lines, and settles
  // as the user decides.
  function canvas() {
    let settle: ((outcome: ProposalOutcome) => void) | undefined;
    let tell: ((lines: ProposalLines) => void) | undefined;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, onSettled, apply, onLines) => {
      if (apply) return 2;
      [settle, tell] = [onSettled, onLines];
      onLines?.({ lines: LINES, current: 0 });
      return 3;
    });
    const decideProposal = vi.fn((_path: string, accept: boolean) => {
      tell?.({ lines: LINES, current: -1 });
      settle?.(
        accept
          ? {
              accepted: 2,
              rejected: 0,
              dropped: 1,
              replaced: false,
              note: "(The user's `text` on `prompt-1` stayed.)",
            }
          : { accepted: 0, rejected: 3, dropped: 0, replaced: false },
      );
      return true;
    });
    const showProposalLine = vi.fn((_path: string, index: number) => {
      tell?.({ lines: LINES, current: index });
      return true;
    });
    return { propose, decideProposal, showProposalLine };
  }

  it("lists the change's nodes under the Flow's row, each showing its change on the graph", async () => {
    const surface = canvas();
    const { set, deps } = setup([FLOW], "suggesting", surface);
    await set.start();
    expect(rows(set)).toEqual([["story.flow.html", "3 in the graph", "pending"]]);
    expect(lines(set)).toEqual([
      ["Prompt · text", "yours kept", "true"],
      ["Join Text · separator", '" " → " / "', ""],
      ["Prompt", "added", ""],
    ]);
    expect(footerLabels(set)).toEqual(["Accept", "Reject"]);

    set.element.querySelectorAll<HTMLButtonElement>(".chat-change-line")[2].click();
    expect(surface.showProposalLine).toHaveBeenCalledWith("story.flow.html", 2, "prompt-3");
    expect(lines(set).map((line) => line[2])).toEqual(["", "", "true"]);
    expect(deps.tabs.openEntryBeside).not.toHaveBeenCalled();
    expect(vi.mocked(deps.keep).mock.lastCall?.[1]).toEqual([
      {
        path: "story.flow.html",
        said: "Not decided",
        state: "pending",
        lines: LINES.map(({ name, said, kind }) => ({ name, said, kind })),
      },
    ]);
  });

  it("opens the Flow to show a line once its tab is gone", async () => {
    const surface = canvas();
    const { set, deps } = setup([FLOW], "suggesting", surface);
    await set.start();
    surface.showProposalLine.mockReturnValueOnce(false);
    set.element.querySelectorAll<HTMLButtonElement>(".chat-change-line")[1].click();
    await vi.waitFor(() => expect(surface.showProposalLine).toHaveBeenCalledTimes(2));
    expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith("story.flow.html");
  });

  it("accepts it whole from the card, and its Undo draws it again to decide", async () => {
    const surface = canvas();
    const { set, deps } = setup([FLOW], "suggesting", surface);
    await set.start();
    footer(set, "Accept")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "Accepted", "applied"]]));
    expect(surface.decideProposal).toHaveBeenCalledWith("story.flow.html", true);
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(
      '(The user accepted your change to "story.flow.html".) (The user\'s `text` on `prompt-1` stayed.)',
    );
    expect(lines(set).map((line) => line[2])).toEqual(["", "", ""]);
    expect(footerLabels(set)).toEqual([]);
    const undo = button(set, "story.flow.html", "undo");
    expect(undo?.getAttribute("aria-label")).toBe("Undo accepting, to decide again");

    undo?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "3 in the graph", "pending"]]));
    expect(surface.propose).toHaveBeenCalledWith(
      { path: "story.flow.html", before: "b\n", newContent: "a\n", revision: "r1" },
      expect.any(Function),
      true,
    );
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(
      '(The user took back accepting your change to "story.flow.html": it\'s drawn in the graph again, undecided.)',
    );
    expect(footerLabels(set)).toEqual(["Accept", "Reject"]);
  });

  it("rejects it whole, its lines left plain, and Undo draws it again", async () => {
    const surface = canvas();
    const { set, deps } = setup([FLOW], "suggesting", surface);
    await set.start();
    footer(set, "Reject")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "Rejected", "declined"]]));
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe('(The user rejected your change to "story.flow.html".)');
    expect(lines(set).map((line) => line[2])).toEqual(["plain", "plain", "plain"]);

    button(set, "story.flow.html", "undo")?.click();
    await vi.waitFor(() => expect(rows(set)).toEqual([["story.flow.html", "3 in the graph", "pending"]]));
    expect(surface.propose).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), true);
  });

  it("keeps the lines of a reopened thread's card, with nothing to click", () => {
    const list = keptChangeRows([
      {
        path: "story.flow.html",
        said: "Accepted",
        state: "applied",
        lines: [{ name: "Prompt", said: "added", kind: "added" }],
      },
    ]);
    const line = list.querySelector(".chat-change-line");
    expect(line?.tagName).toBe("DIV");
    expect(line?.textContent).toBe("Promptadded");
  });

  it("says an applied change's nodes in Editing", async () => {
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, onSettled, _apply, onLines) => {
      onLines?.({ lines: LINES, current: -1 });
      onSettled({ accepted: 2, rejected: 0, dropped: 1, replaced: false });
      return 3;
    });
    const { set } = setup([FLOW], "editing", { propose });
    await set.start();
    expect(rows(set)).toEqual([["story.flow.html", "Applied", "applied"]]);
    expect(lines(set).map((line) => line[0])).toEqual(["Prompt · text", "Join Text · separator", "Prompt"]);
  });
});

describe("a turn's changes in Editing", () => {
  // The assistant's instructions for its scope, its name in another case.
  const RULES: TurnChange = {
    kind: "edit",
    path: "notes/agents.md",
    before: "Be brief.\n",
    newContent: "Be terse.\n",
    revision: "r1",
  };

  it("removes the folders a new file came with once an undo leaves them empty, deepest first", async () => {
    const there = new Set(["cast", "cast/leads", "cast/leads/Mara.md", "cast/leads/Jon.md"]);
    vi.mocked(postCreateEntry).mockImplementation(async (parent, name, type) => ({
      path: `${parent}/${name}`,
      type,
      ...(name === "Mara.md" && { folders: ["cast", "cast/leads"] }),
    }));
    const tried: string[] = [];
    vi.mocked(postRemoveEmptyFolder).mockImplementation(async (folder) => {
      tried.push(folder);
      if ([...there].some((entry) => entry.startsWith(`${folder}/`))) return false;
      return there.delete(folder);
    });
    const trashEntry = vi.fn(async (path: string) => {
      there.delete(path);
      return {};
    });
    const sheets: TurnChange[] = [
      { kind: "create", parentPath: "cast/leads", name: "Mara.md", type: "file", content: "# Mara\n" },
      { kind: "create", parentPath: "cast/leads", name: "Jon.md", type: "file", content: "# Jon\n" },
    ];
    const { set } = setup(sheets, "editing", { trashEntry });
    await set.start();

    button(set, "cast/leads/Mara.md", "undo")?.click();
    await vi.waitFor(() => expect(tried).toEqual(["cast/leads", "cast"]));
    expect(there.has("cast/leads")).toBe(true);

    button(set, "cast/leads/Jon.md", "undo")?.click();
    await vi.waitFor(() => expect(tried).toEqual(["cast/leads", "cast", "cast/leads", "cast"]));
    expect([...there]).toEqual([]);
  });

  it("holds a change to an AGENTS.md for the user, and writes the rest", async () => {
    const { set } = setup([RULES, OUTLINE], "editing");
    await set.start();
    expect(putFile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(putFile).mock.lastCall?.[0]).toBe("outline.md");
    expect(head(set)).toBe("Made 1 of 2 changes. 1 waits for you.");
    expect(footer(set, "Undo all")).toBeDefined();
    expect(button(set, "outline.md", "apply")).toBeNull();

    button(set, "notes/agents.md", "apply")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Made 2 changes."));
    expect(putFile).toHaveBeenLastCalledWith("notes/agents.md", "Be terse.\n", "r1", { source: "assistant" });
    expect(button(set, "notes/agents.md", "undo")).toBeNull();
    expect(button(set, "outline.md", "undo")).not.toBeNull();
  });

  // The save goes by the skill's address, which the skills' own route takes.
  it("holds a change to a skill's file for the user, and Accept saves it by its address", async () => {
    const skill: TurnChange = {
      kind: "edit",
      path: ".agents/skills/review/SKILL.md",
      before: "Steps.\n",
      newContent: "More steps.\n",
      revision: "r2",
    };
    const { set } = setup([skill], "editing");
    await set.start();
    expect(putFile).not.toHaveBeenCalled();
    expect(head(set)).toBe("Accept this change?");

    button(set, skill.path, "apply")?.click();
    await vi.waitFor(() =>
      expect(putFile).toHaveBeenLastCalledWith(skill.path, "More steps.\n", "r2", { source: "assistant" }),
    );
  });

  // No tree lists a skill's files, so the one made opens in a tab.
  it("holds a new skill for the user, and Accept makes it through the skills' route, SKILL.md first", async () => {
    const skill: TurnChange[] = [
      { kind: "create", parentPath: ".agents/skills/critique", name: "SKILL.md", type: "file", content: "Head.\n" },
      {
        kind: "create",
        parentPath: ".agents/skills/critique/refs",
        name: "notes.md",
        type: "file",
        content: "Notes.\n",
        needs: [0],
      },
    ];
    const { set, deps } = setup(skill, "editing");
    await set.start();
    expect(postSkillFile).not.toHaveBeenCalled();
    expect(head(set)).toBe("Accept these 2 changes?");

    button(set, ".agents/skills/critique/refs/notes.md", "apply")?.click();
    await vi.waitFor(() => expect(postSkillFile).toHaveBeenCalledTimes(2));
    expect(vi.mocked(postSkillFile).mock.calls).toEqual([
      [".agents/skills/critique/SKILL.md", "Head.\n"],
      [".agents/skills/critique/refs/notes.md", "Notes.\n"],
    ]);
    expect(postCreateEntry).not.toHaveBeenCalled();
    expect(deps.revealCreatedEntry).not.toHaveBeenCalled();

    const { set: one, deps: oneDeps } = setup([skill[0]], "editing");
    await one.start();
    button(one, ".agents/skills/critique/SKILL.md", "apply")?.click();
    await vi.waitFor(() =>
      expect(oneDeps.tabs.openEntryBeside).toHaveBeenCalledWith(".agents/skills/critique/SKILL.md"),
    );
    expect(oneDeps.revealCreatedEntry).not.toHaveBeenCalled();
  });

  it("says under each row Editing left why it waits, until it's decided", async () => {
    const rules: TurnChange = { kind: "create", parentPath: "", name: "AGENTS.md", type: "file" };
    const note: TurnChange = { kind: "create", parentPath: "", name: "notes.md", type: "file", needs: [0] };
    const skill: TurnChange = {
      kind: "edit",
      path: ".agents/skills/review/SKILL.md",
      before: "Steps.\n",
      newContent: "More steps.\n",
      revision: "r2",
    };
    const { set } = setup([rules, note, skill, OUTLINE], "editing");
    await set.start();
    const why = (path: string) => item(set, path).querySelector(".chat-change-waits")?.textContent;
    expect(why("AGENTS.md")).toBe("Instructions for the assistant, so it waits for you.");
    expect(why("notes.md")).toBe("Needs a change that waits for you.");
    expect(why(skill.path)).toBe("One of the assistant's skills, so it waits for you.");
    expect(why("outline.md")).toBeUndefined();

    button(set, "AGENTS.md", "apply")?.click();
    await vi.waitFor(() => expect(why("AGENTS.md")).toBeUndefined());
    expect(why("notes.md")).toBeUndefined();

    // Suggesting says none: every change waits there.
    const { set: suggesting } = setup([rules], "suggesting");
    expect(suggesting.element.querySelector(".chat-change-waits")).toBeNull();
  });

  it("draws an AGENTS.md open in the editor over it, to decide there, instead of applying it", async () => {
    const propose = vi.fn<ProposalSurface["propose"]>(() => 1);
    const { set } = setup([RULES], "editing", { propose });
    await set.start();
    expect(propose).toHaveBeenCalledTimes(1);
    expect(propose.mock.lastCall?.[2]).toBe(false);
    expect(rows(set)).toEqual([["notes/agents.md", "1 in the editor", "pending"]]);
    expect(putFile).not.toHaveBeenCalled();
  });

  it("reads as Suggesting's when every change waits: an AGENTS.md and what needs it", async () => {
    const note: TurnChange = { kind: "create", parentPath: "", name: "notes.md", type: "file", needs: [0] };
    const { set } = setup([{ kind: "create", parentPath: "", name: "AGENTS.md", type: "file" }, note], "editing");
    await set.start();
    expect(postCreateEntry).not.toHaveBeenCalled();
    expect(head(set)).toBe("Accept these 2 changes?");
    expect(footer(set, "Accept all")).toBeDefined();
  });

  it("names the model the turn ran on in a written edit's save", async () => {
    if (OUTLINE.kind !== "edit") throw new Error("the outline's change is an edit");
    const { set } = setup([{ ...OUTLINE, model: "anthropic/claude-x" }], "editing");
    await set.start();
    expect(putFile).toHaveBeenCalledWith("outline.md", OUTLINE.kind === "edit" && OUTLINE.newContent, "r1", {
      source: "assistant",
      sourceRef: "anthropic/claude-x",
    });
  });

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

  it.each(["manual", "automatic"])("keeps a Table when undo of a %s Flow edit conflicts", async (mode) => {
    const flow: TurnChange = {
      kind: "edit",
      path: "Add cast.flow.html",
      before: "original",
      newContent: "uses the new table",
      revision: "r1",
      needs: [0],
      ...(mode === "manual" ? { outside: "" } : {}),
    };
    const { set, deps } = setup([{ ...CAST[2], needs: [] }, flow], "editing");
    await set.start();
    if (mode === "manual") button(set, flow.path, "apply")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Made 2 changes."));

    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    if (mode === "manual") button(set, "cast/cast.table.html", "undo")?.click();
    else footer(set, "Undo all")?.click();
    await vi.waitFor(() => expect(rows(set).map(([, said]) => said)).toEqual(["Not undone", "Not undone"]));
    expect(putFile).toHaveBeenLastCalledWith(flow.path, flow.before, "r2");
    expect(deps.trashEntry).not.toHaveBeenCalled();
  });

  it("leaves a folder in place when Undo all could not trash its file", async () => {
    const trashEntry = vi.fn<ChangeSetDeps["trashEntry"]>().mockResolvedValueOnce(undefined);
    const { set } = setup(CAST.slice(0, 2), "editing", { trashEntry });
    await set.start();
    footer(set, "Undo all")?.click();
    await vi.waitFor(() => expect(button(set, "cast", "undo")?.disabled).toBe(false));
    expect(trashEntry).toHaveBeenCalledExactlyOnceWith("cast/Mara.md");
    expect(rows(set).map(([, said]) => said)).toEqual(["Created", "Created"]);
  });

  it("keeps the Table when only part of an open note's edit could be undone", async () => {
    const propose = vi.fn<ProposalSurface["propose"]>((edit, settle) => {
      settle(edit.newContent === "# Outline\n" ? { ...allApplied(1), dropped: 1 } : allApplied(2));
      return 2;
    });
    const { set, deps } = setup(
      [
        { ...CAST[2], needs: [] },
        { ...OUTLINE, needs: [0] },
      ],
      "editing",
      { propose },
    );
    await set.start();
    button(set, "cast/cast.table.html", "undo")?.click();
    await vi.waitFor(() => expect(rows(set)[0][1]).toBe("Not undone"));
    expect(propose).toHaveBeenCalledTimes(2);
    expect(deps.trashEntry).not.toHaveBeenCalled();
  });

  it("leaves a file changed since unwritten, for the user to review in the editor", async () => {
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
      who: "Proposed by the assistant",
      outcome: { text: "Changed since the assistant read it, so this edit wasn't written.", state: "changed" },
    });
    const [review] = view.look().actions;
    expect(review.label).toBe("Review in the editor");
    review.run();
    await vi.waitFor(() => expect(rows(set)).toEqual([["outline.md", "2 in the editor", "changed"]]));

    settle(allApplied(2));
    expect(rows(set)).toEqual([["outline.md", "Applied in the editor", "applied"]]);
    expect(head(set)).toBe("Made 1 change.");
  });

  it("leaves a Table changed since unwritten, for the user to review in the Table", async () => {
    const table: TurnChange = {
      kind: "edit",
      path: "cast.table.html",
      before: "a\n",
      newContent: "b\n",
      revision: "r1",
    };
    let open = false;
    const propose = vi.fn<ProposalSurface["propose"]>((_edit, _onSettled, apply) => (open && !apply ? 2 : undefined));
    const { set, deps } = setup([table], "editing", { propose });
    vi.mocked(deps.tabs.openEntryBeside).mockImplementation(async () => {
      open = true;
    });
    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    await set.start();
    expect(rows(set)).toEqual([["cast.table.html", "Not written", "changed"]]);

    item(set, "cast.table.html").querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    const view = vi.mocked(deps.tabs.openProposal).mock.lastCall?.[0] as ChangeView;
    const [review] = view.look().actions;
    expect([review.label, review.hint]).toEqual([
      "Review in the Table",
      "Draw this change in the Table, to accept or reject it",
    ]);
    review.run();
    await vi.waitFor(() => expect(rows(set)).toEqual([["cast.table.html", "2 in the Table", "changed"]]));
    expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith("cast.table.html");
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

  it("tells the assistant what the surface says it kept of the user's, in place of a count", async () => {
    const note = "(The user had changed these since you read it, so theirs stayed: `text` on node `p`.)";
    const proposeEdit = vi.fn<ProposalSurface["propose"]>((_edit, onSettled) => {
      onSettled({ accepted: 1, rejected: 0, dropped: 1, replaced: false, note });
      return 2;
    });
    const { set, deps } = setup([OUTLINE], "editing", { propose: proposeEdit });
    await set.start();
    expect(rows(set)).toEqual([["outline.md", "Applied 1 of 2", "applied"]]);
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toBe(note);
  });

  it("says what is still left of a move to the Trash, and keeps Undo when the user says no", async () => {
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
  it("says so once its thread is deleted", async () => {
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

describe("a change outside the thread's context", () => {
  const OUTSIDE: TurnChange[] = [
    {
      kind: "create",
      parentPath: "projects/kai",
      name: "a.md",
      type: "file",
      content: "# A\n",
      outside: "projects/kai",
    },
    { kind: "edit", path: "projects/mara/c.md", before: "c\n", newContent: "C\n", revision: "r1" },
    {
      kind: "edit",
      path: "projects/kai/drafts/b.md",
      before: "b\n",
      newContent: "B\n",
      revision: "r1",
      outside: "projects/kai/drafts",
    },
    { kind: "edit", path: "notes.md", before: "n\n", newContent: "N\n", revision: "r1", outside: "" },
  ];
  const outsideLine = (set: ChangeSet, path: string) =>
    item(set, path).querySelector<HTMLElement>(".chat-change-outside");
  const allowButton = (set: ChangeSet, path: string) =>
    item(set, path).querySelector<HTMLButtonElement>(".chat-change-allow");

  it("waits in Editing, saying so under its row, beside a change that's written", async () => {
    const { set } = setup(OUTSIDE, "editing");
    await set.start();
    expect(putFile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(putFile).mock.lastCall?.[0]).toBe("projects/mara/c.md");
    expect(postCreateEntry).not.toHaveBeenCalled();
    expect(head(set)).toBe("Made 1 of 4 changes. 3 wait for you.");
    expect(outsideLine(set, "projects/kai/a.md")?.textContent).toBe(
      "Outside this thread's context.Let this thread change kai",
    );
    expect(allowButton(set, "notes.md")?.textContent).toBe("Let this thread change the whole space");
    expect(outsideLine(set, "projects/mara/c.md")).toBeNull();
    expect(button(set, "projects/kai/a.md", "apply")).not.toBeNull();
  });

  it("lets the thread change the scope, accepting the card's changes in it and no other", async () => {
    const { set, deps } = setup(OUTSIDE, "editing");
    await set.start();
    const allow = allowButton(set, "projects/kai/a.md");
    expect(allow?.dataset.tooltip).toBe(
      "Accept, with projects/kai/drafts/b.md, and let this thread change kai from now on",
    );
    allow?.dispatchEvent(new Event("pointerenter"));
    expect(reached(set)).toEqual(["projects/kai/a.md:apply", "projects/kai/drafts/b.md:apply"]);

    allow?.click();
    await vi.waitFor(() => expect(head(set)).toBe("Made 3 of 4 changes. 1 waits for you."));
    expect(deps.allow).toHaveBeenCalledWith("projects/kai");
    expect(postCreateEntry).toHaveBeenCalledWith("projects/kai", "a.md", "file", "# A\n");
    expect(putFile).toHaveBeenLastCalledWith("projects/kai/drafts/b.md", "B\n", "r1", { source: "assistant" });
    expect(outsideLine(set, "projects/kai/a.md")).toBeNull();
    expect(outsideLine(set, "notes.md")).not.toBeNull();
    expect(vi.mocked(deps.keep).mock.lastCall?.[2]).toContain(
      '(The user let this thread change "projects/kai" from now on.)',
    );
  });

  it("accepts nothing when the thread can't be let change the scope", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    const allow = vi.fn(async () => {
      throw new Error("No such folder");
    });
    const { set } = setup(OUTSIDE, "suggesting", { allow });
    await set.start();
    allowButton(set, "notes.md")?.click();
    await vi.waitFor(() => expect(alert).toHaveBeenCalledWith("No such folder"));
    expect(putFile).not.toHaveBeenCalled();
    expect(outsideLine(set, "notes.md")).not.toBeNull();
    alert.mockRestore();
  });

  it("never takes a library's change with the whole space", async () => {
    const LIBRARY: TurnChange = {
      kind: "edit",
      path: "lib:footage/day1/notes.md",
      before: "d\n",
      newContent: "D\n",
      revision: "r1",
      outside: "lib:footage",
    };
    const { set, deps } = setup([OUTSIDE[3], LIBRARY], "editing");
    await set.start();
    expect(allowButton(set, LIBRARY.path)?.textContent).toBe("Let this thread change footage");
    allowButton(set, "notes.md")?.click();
    await vi.waitFor(() => expect(head(set)).toBe("1 of 2 changes decided."));
    expect(deps.allow).toHaveBeenCalledWith("");
    expect(putFile).toHaveBeenCalledTimes(1);
    expect(putFile).toHaveBeenLastCalledWith("notes.md", "N\n", "r1", { source: "assistant" });
    expect(outsideLine(set, LIBRARY.path)).not.toBeNull();
  });

  it("leaves the line once the user decides the change on its own", async () => {
    const { set, deps } = setup([OUTSIDE[3]], "suggesting");
    await set.start();
    button(set, "notes.md", "decline")?.click();
    await vi.waitFor(() => expect(outsideLine(set, "notes.md")).toBeNull());
    expect(deps.allow).not.toHaveBeenCalled();
  });
});
