// One change an assistant turn proposed or made, read-only as a version is: the
// file's text before it in red, after it in green, a new file's all green.
// Its toolbar decides it as the change's row on the thread's card does, so a
// decision in either place shows in both.
import type { Tab } from "../../core/apiClient.ts";
import type { ChangeAction, ChangeLook, ChangeView } from "../../core/changeView.ts";
import { pathNames } from "../../core/spaceTree.ts";
import { createChangePage } from "../../lib/changePage.ts";
import { buildProposalAction, el } from "../../lib/dom.ts";
import { createPathLabel } from "../../lib/pathLabel.ts";
import { diffLines, renderLineDiff } from "../../lineDiff.ts";
import type { EditorPane, EditorPaneDescriptor } from "../../services/editorPanes.ts";

export function proposalPane(): EditorPaneDescriptor {
  return {
    kind: "proposal",
    chrome: { toolbar: true, readingView: false, statusbar: true, actions: [] },
    create: createProposalPane,
  };
}

export function createProposalPane(): EditorPane {
  let shown: ChangeView | undefined;
  let unwatch: (() => void) | undefined;
  const actions = el("div", "version-toolbar");
  const copyLabel = "Copy the text after this change";
  const page = createChangePage(copyLabel, () => shown?.after, actions);
  const { element, toolbar } = page;
  // The page is drawn once per change; only the parts a decision moves are
  // drawn again, so the diff keeps its scroll.
  const outcome = el("div", "proposal-outcome");
  const related = el("div", "proposal-uses");

  function actionButton(action: ChangeAction): HTMLButtonElement {
    const button = buildProposalAction(action.label, action.icon, action.look);
    button.dataset.tooltip = action.hint;
    button.addEventListener("click", () => {
      action.point(false);
      action.run();
    });
    button.addEventListener("pointerenter", () => action.point(true));
    button.addEventListener("pointerleave", () => action.point(false));
    return button;
  }

  function draw(look: ChangeLook): void {
    toolbar.hidden = look.gone === true;
    if (look.gone) {
      page.missing("This change is no longer open: its thread was deleted.");
      return;
    }
    actions.replaceChildren(...look.actions.map(actionButton));
    page.setHeading(look.who, look.when);
    outcome.hidden = look.outcome === undefined;
    outcome.replaceChildren();
    if (look.outcome) {
      if (look.outcome.state) outcome.dataset.state = look.outcome.state;
      else delete outcome.dataset.state;
      const icon = el("span", "proposal-outcome-icon");
      icon.setAttribute("aria-hidden", "true");
      outcome.append(icon, el("span", "", look.outcome.text));
    }
    related.hidden = look.related === undefined;
    related.replaceChildren();
    if (look.related) {
      const { words, path, after } = look.related;
      related.append(el("span", "", words), createPathLabel(path, pathNames));
      if (after) related.append(el("span", "", after));
    }
  }

  function render(change: ChangeView): void {
    page.copy.setAttribute("aria-label", change.creates ? "Copy the new file's text" : copyLabel);
    page.body.replaceChildren(renderLineDiff(diffLines(change.before, change.after)));
    page.show(outcome, related);
    draw(change.look());
  }

  function stop(): void {
    unwatch?.();
    unwatch = undefined;
    shown = undefined;
  }

  return {
    kind: "proposal",
    element,
    toolbar,
    async setInput(tab: Tab) {
      if (tab.kind !== "proposal") throw new Error(`the proposal pane can't show a "${tab.kind}" tab`);
      stop();
      const change = tab.change;
      shown = change;
      render(change);
      unwatch = change.watch(() => {
        if (shown === change) draw(change.look());
      });
    },
    clearInput() {
      stop();
      actions.replaceChildren();
      page.clear();
    },
    title: () => undefined, // no title bar: the heading names the change
    dispose() {
      stop();
      element.remove();
    },
  };
}
