// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Tab } from "../../../../web/core/apiClient.ts";
import type { ChangeAction, ChangeLook, ChangeView } from "../../../../web/core/changeView.ts";
import { createProposalPane } from "../../../../web/view/panes/proposalPane.ts";

const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });

// A change whose look a test sets, telling its watchers as the card would.
function fakeChange(look: ChangeLook, change: Partial<ChangeView> = {}) {
  const listeners = new Set<() => void>();
  let now = look;
  const view: ChangeView = {
    path: "notes/outline.md",
    before: "one\ntwo\n",
    after: "one\nthree\n",
    creates: false,
    proposed: true,
    look: () => now,
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...change,
  };
  const set = (next: ChangeLook) => {
    now = next;
    for (const listener of listeners) listener();
  };
  return { view, set, listeners };
}

const action = (label: string, accepts: boolean): ChangeAction => ({
  label,
  icon: accepts ? "apply" : "decline",
  look: accepts ? "accept" : "reject",
  hint: `${label}, after cast`,
  run: vi.fn(),
  point: vi.fn(),
});

const LOOK: ChangeLook = {
  who: "Proposed by the assistant",
  when: "Set up the cast list",
  actions: [action("Reject", false), action("Accept", true)],
};

async function show(view: ChangeView) {
  const pane = createProposalPane();
  document.body.replaceChildren(pane.element, pane.toolbar as HTMLElement);
  const tab: Tab = { kind: "proposal", path: view.path, change: view };
  await pane.setInput(tab, { isCurrent: () => true } as never);
  const actions = () =>
    [...(pane.toolbar?.querySelectorAll<HTMLButtonElement>(".toolbar-action") ?? [])].map((each) => each.textContent);
  const lines = (type: "add" | "remove") =>
    [...pane.element.querySelectorAll(`.diff-line-${type} .diff-text`)].map((line) => line.textContent);
  return { pane, actions, lines };
}

describe("a change's tab", () => {
  it("shows the change as a version is shown, its toolbar deciding it", async () => {
    const { view } = fakeChange(LOOK);
    const { pane, actions, lines } = await show(view);
    expect(pane.element.querySelector(".version-heading")?.textContent).toBe(
      "Proposed by the assistant·Set up the cast list",
    );
    expect(lines("remove")).toEqual(["two"]);
    expect(lines("add")).toEqual(["three"]);
    expect(actions()).toEqual(["Reject", "Accept"]);
    const apply = pane.toolbar?.querySelector<HTMLButtonElement>(".proposal-action-accept");
    expect(apply?.dataset.tooltip).toBe("Accept, after cast");

    apply?.dispatchEvent(new Event("pointerenter"));
    expect(LOOK.actions[1].point).toHaveBeenLastCalledWith(true);
    apply?.click();
    expect(LOOK.actions[1].run).toHaveBeenCalled();

    pane.toolbar?.querySelector<HTMLButtonElement>(".icon-button")?.click();
    expect(clipboard.writeText).toHaveBeenCalledWith("one\nthree\n");
  });

  it("draws what became of the change once the card says, keeping the diff", async () => {
    const { view, set } = fakeChange(LOOK);
    const { pane, actions } = await show(view);
    const diff = pane.element.querySelector(".diff");
    set({ ...LOOK, actions: [], outcome: { text: "Applied", state: "applied" } });
    expect(actions()).toEqual([]);
    const outcome = pane.element.querySelector<HTMLElement>(".proposal-outcome");
    expect(outcome?.hidden).toBe(false);
    expect(outcome?.dataset.state).toBe("applied");
    expect(outcome?.textContent).toBe("Applied");
    expect(pane.element.querySelector(".diff")).toBe(diff);
  });

  it("names the turn's other change it goes with", async () => {
    const { view } = fakeChange(
      { ...LOOK, related: { words: "Used by", path: "Add cast.flow.html", after: ", proposed with it" } },
      { creates: true, before: "" },
    );
    const { pane } = await show(view);
    const related = pane.element.querySelector(".proposal-uses");
    expect(related?.querySelector<HTMLElement>(".path-label")?.dataset.tooltip).toBe("Add cast.flow.html");
    expect(pane.toolbar?.querySelector(".icon-button")?.getAttribute("aria-label")).toBe("Copy the new file's text");
  });

  it("says its thread is gone, with nothing left to do", async () => {
    const { view, set } = fakeChange(LOOK);
    const { pane } = await show(view);
    set({ ...LOOK, gone: true });
    expect(pane.element.textContent).toBe("This change is no longer open: its thread was deleted.");
    expect(pane.toolbar?.hidden).toBe(true);
  });

  it("stops listening once it shows something else", async () => {
    const { view, listeners } = fakeChange(LOOK);
    const { pane } = await show(view);
    expect(listeners.size).toBe(1);
    pane.clearInput();
    expect(listeners.size).toBe(0);
  });
});
