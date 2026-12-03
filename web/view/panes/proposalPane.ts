// One change a copilot turn proposed or made, read-only as a version is: the
// file's text before it in red, after it in green, a new file's all green.
// Its toolbar decides it as the change's row on the chat's card does, so a
// decision in either place shows in both.
import type { Tab } from "../../core/apiClient.ts";
import type { ChangeAction, ChangeLook, ChangeView } from "../../core/changeView.ts";
import { pathNames } from "../../core/spaceTree.ts";
import { el } from "../../lib/dom.ts";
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
  const element = el("div", "editor-version");
  const copy = el("button", "icon-button");
  copy.type = "button";
  copy.append(el("span", "version-copy-icon"));
  const actions = el("div", "version-toolbar");
  const toolbar = el("div", "version-toolbar");
  toolbar.append(copy, actions);

  let shown: ChangeView | undefined;
  let unwatch: (() => void) | undefined;
  // The page is drawn once per change; only the parts a decision moves are
  // drawn again, so the diff keeps its scroll.
  const outcome = el("div", "proposal-outcome");
  const related = el("div", "proposal-uses");
  const who = el("span", "version-who");
  const when = el("span", "caption version-when");

  // A refused clipboard is swallowed, as every copy button's is.
  copy.addEventListener("click", () => {
    if (shown) navigator.clipboard.writeText(shown.after).catch(() => undefined);
  });

  function actionButton(action: ChangeAction): HTMLButtonElement {
    const button = el("button", `toolbar-action ${action.primary ? "primary-fill" : "proposal-action-plain"}`);
    button.type = "button";
    button.dataset.tooltip = action.hint;
    const icon = el("span", "proposal-action-icon");
    icon.dataset.icon = action.icon;
    icon.setAttribute("aria-hidden", "true");
    button.append(icon, el("span", "", action.label));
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
      element.replaceChildren(
        el("p", "caption version-note version-missing", "This change is no longer open: its chat was deleted."),
      );
      return;
    }
    actions.replaceChildren(...look.actions.map(actionButton));
    who.textContent = look.who;
    when.textContent = look.when;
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
    copy.setAttribute("aria-label", change.creates ? "Copy the new file's text" : "Copy the text after this change");
    const heading = el("div", "version-heading");
    const dot = el("span", "caption", "·");
    dot.setAttribute("aria-hidden", "true");
    heading.append(who, dot, when);
    const body = el("div", "version-body");
    body.append(renderLineDiff(diffLines(change.before, change.after)));
    const page = el("div", "version-page");
    page.append(heading, outcome, related, body);
    element.replaceChildren(page);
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
      element.replaceChildren();
    },
    title: () => undefined, // no title bar: the heading names the change
    dispose() {
      stop();
      element.remove();
    },
  };
}
