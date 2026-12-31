// The toolkits in the right sidebar inspector's Tools tab (docs/protocol.md,
// Flows → Actions): an accordion of every Flow the open document's Classes
// or the open Table link, its action nodes as buttons, the document's runs
// under them, and the result area a run draws into. A section's header
// names its Flow; its More options button and a right-click open one menu.
//
// The document column shares these runs. Each click starts a run of its own,
// and its failure and results draw only while its document is shown.
import type { TextToolkitInfo } from "../../src/protocol/api.ts";
import type { FlowAction } from "../../src/protocol/flowActions.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { isTableFile } from "../../src/protocol/types.ts";
import { displayName } from "../core/paths.ts";
import { entryIconAt } from "../core/spaceTree.ts";
import { applyButtonAppearance } from "../flow/controls.ts";
import { rowTool } from "../flow/rowTool.ts";
import type { ToolkitInvocation, ToolkitRow } from "../flow/toolkitAction.ts";
import { createToolkitRuns } from "../flow/toolkitRuns.ts";
import type { TableRowFocus } from "../lib/activeTableRow.ts";
import { DisposableStore } from "../lib/disposable.ts";
import { el } from "../lib/dom.ts";
import type { OpenPlace } from "../lib/openPlace.ts";
import { createOutcomeLine } from "../lib/outcomeLine.ts";
import type { DialogService } from "../services/dialog.ts";
import type { DocumentBinding } from "../services/documentBinding.ts";
import type { ContextMenuService, MenuItem } from "../services/menus.ts";
import type { ModelLists } from "../services/modelLists.ts";
import * as settings from "../services/settings.ts";
import type { Tabs } from "../services/tabs.ts";
import type { StartedToolkitRun } from "./toolkitRunner.ts";

/** The menu a right-click on a file's row in a section's menu opens, given
 * `{ file }`. */
export const TOOLKIT_FILE_MENU = "toolkit.file";

export interface ToolkitPanelElements {
  buttons: HTMLDivElement;
  results: HTMLDivElement;
}

export interface ToolkitPanelDeps {
  rowFocus?(): TableRowFocus | undefined;
  /** The document a button acts on and the editor group it is open in —
   * captured at the click, so the run keeps acting on that document (or
   * fails) wherever focus goes. Undefined when no text document or Table is
   * open. */
  target(): DocumentBinding | undefined;
  /** The open document's or Table's path in `group` now, checked after a run
   * so a stale run's failure can't overwrite what that group shows. */
  activePath(group: string): string | undefined;
  /** The tab session, read when it is used: it is built after the panel. */
  tabs(): Pick<Tabs, "onActivate" | "onGroupClosed" | "openBeside" | "openSpacePath" | "reloadPath">;
  /** Brings the panel back into view. What a run draws lands where its
   * button was, and the user may have switched away while it ran. */
  reveal(): void;
  start(invocation: ToolkitInvocation, actionId: string, row: ToolkitRow): StartedToolkitRun;
  /** Shows `paths[index]` over the open tab, the arrows stepping through
   * `paths`: a run's pictures and clips, which leave its document open. */
  previewFiles(paths: readonly string[], index: number): void;
  // Asks before Cancel gives up a run's job whose credits are spent.
  confirm: DialogService["confirm"];
  contextMenu: ContextMenuService;
  modelLists: Pick<ModelLists, "get" | "load" | "subscribe">;
}

export interface ToolkitPanel {
  runFromColumn(toolkit: TextToolkitInfo, action: FlowAction): void;
  /** The open document, by path, and its resolved toolkits, in their order,
   * every section expanded on every call: one collapsed by hand doesn't
   * survive a tab switch. */
  setToolkits(toolkits: readonly TextToolkitInfo[], document: string | undefined): void;
}

export function createToolkitPanel(elements: ToolkitPanelElements, deps: ToolkitPanelDeps): ToolkitPanel {
  let rowTools = new DisposableStore();
  let toolkitsShown = false;
  // The document the panel shows, whose runs list under its buttons.
  let shown: string | undefined;
  const results = createOutcomeLine(elements.results, {
    fallback: "The toolkit button failed.",
    reveal: () => deps.reveal(),
  });
  const runs = createToolkitRuns({
    confirm: (options) => deps.confirm(options),
    openPath: (path, place) => void deps.tabs().openSpacePath(path, { place }),
    preview: (paths, index) => deps.previewFiles(paths, index),
    modelLists: deps.modelLists,
    contextMenu: deps.contextMenu,
    onCount: (count) => {
      if (count > 0) elements.buttons.setAttribute("data-running", String(count));
      else elements.buttons.removeAttribute("data-running");
      markEmpty();
    },
  });

  // data-empty dims the Tools tab (view/rightSidebar.ts).
  function markEmpty(): void {
    elements.buttons.toggleAttribute("data-empty", !toolkitsShown && runs.element.hasAttribute("data-empty"));
  }

  function invocationFor(toolkit: TextToolkitInfo, { path, source, group }: DocumentBinding): ToolkitInvocation {
    const tabs = deps.tabs();
    return {
      flow: { path: toolkit.path, name: toolkit.name },
      path,
      source,
      openToSide: (file) => tabs.openBeside(file, group),
      wrote: (file) => void tabs.reloadPath(file),
    };
  }

  function runButton(toolkit: TextToolkitInfo, action: FlowAction): void {
    const target = deps.target();
    if (!target) return;
    const { path, group } = target;
    const tabs = deps.tabs();
    let stop = (_reason: string) => {};
    const invocation = invocationFor(toolkit, target);
    const listed = runs.add({
      label: action.label,
      document: path,
      flowPath: toolkit.path,
      stop: (why) => stop(why),
      openToSide: invocation.openToSide,
    });
    const run = deps.start(invocation, action.nodeId, listed);
    stop = run.stop;
    // The run's document access is bound to its group's pane, so the run
    // stops when that group shows another document or closes — not when
    // focus moves to the other group.
    const stopIn = (changed: { id: string }) => {
      if (changed.id === group) run.stop("The document changed");
    };
    const unwatch = [tabs.onActivate(stopIn), tabs.onGroupClosed(stopIn)];
    // Drawn only where the run's document still is, and never for a run the
    // user cancelled.
    const here = () => shown === path && deps.activePath(group) === path && !listed.cancelled();
    // Every button reports into one area, so a failure names its button.
    void results
      .run(() => run.done, {
        current: here,
        result: ({ lines, warnings }) => resultContent(lines, warnings),
        title: `${action.label} failed`,
      })
      .finally(() => {
        for (const off of unwatch) off();
        listed.ended();
      });
  }

  function runButtonFor(action: FlowAction, run: () => void): HTMLButtonElement {
    const { label, description } = action;
    const runEl = document.createElement("button");
    runEl.type = "button";
    runEl.className = "action-button run-button";
    applyButtonAppearance(runEl, action.nodeType, action);
    if (description) runEl.dataset.tooltip = description;
    const glyph = document.createElement("span");
    glyph.className = "flow-node-dot";
    const content = document.createElement("span");
    content.className = "ellipsis run-button-content";
    content.append(glyph, label);
    runEl.append(content);
    runEl.addEventListener("click", run);
    return runEl;
  }

  function render(toolkits: readonly TextToolkitInfo[]): void {
    rowTools.dispose();
    rowTools = new DisposableStore();
    elements.buttons.innerHTML = "";
    results.clear();

    for (const toolkit of toolkits) {
      if (toolkit.actions.length === 0) continue;

      const section = document.createElement("div");
      section.className = "toolkit-section";

      // A row of two buttons, the fold toggle and More options: a <button>
      // header couldn't hold the menu button.
      const header = document.createElement("div");
      header.className = "toolkit-section-header";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "section-label toolkit-section-toggle";
      const chevron = document.createElement("span");
      chevron.className = "disclosure toolkit-section-chevron";
      const title = document.createElement("span");
      title.className = "ellipsis toolkit-section-title";
      title.textContent =
        toolkit.name || displayName({ name: basenameOf(toolkit.path), type: "file" }, settings.showExtensions.get());
      toggle.dataset.tooltip = toolkit.path;
      toggle.append(chevron, title);

      // The Class that gave the buttons rides along, so where they come from
      // is a click away; a Table's own links come from the Table, already open.
      const fileRow = (path: string): MenuItem => {
        const open = (place?: OpenPlace) => void deps.tabs().openSpacePath(path, { place });
        return {
          label: displayName({ name: basenameOf(path), type: "file" }, settings.showExtensions.get()),
          icon: true,
          entryIcon: entryIconAt(path, "file"),
          run: () => open(),
          openAt: open,
          rightClickMenu: { menu: TOOLKIT_FILE_MENU, arg: { file: path } },
        };
      };
      const items = [fileRow(toolkit.path)];
      if (!isTableFile(toolkit.classPath)) items.push(fileRow(toolkit.classPath));
      const menu = { items, ariaLabel: "Toolkit" };
      const menuButton = document.createElement("button");
      menuButton.type = "button";
      menuButton.className = "icon-button toolkit-section-menu";
      menuButton.setAttribute("aria-label", "More options");
      menuButton.setAttribute("aria-haspopup", "true");
      menuButton.setAttribute("aria-expanded", "false");
      const menuIcon = document.createElement("span");
      menuIcon.className = "more-icon";
      menuButton.append(menuIcon);
      menuButton.addEventListener("click", () => {
        if (deps.contextMenu.isOpen(menuButton)) deps.contextMenu.close();
        else deps.contextMenu.open({ ...menu, anchor: menuButton, align: "end" });
      });
      header.append(toggle, menuButton);
      header.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        deps.contextMenu.open({ ...menu, at: { x: event.clientX, y: event.clientY } });
      });

      const body = document.createElement("div");
      body.className = "toolkit-section-body";
      toggle.setAttribute("aria-expanded", "true");
      // Folds in place: a redraw would clear the result a run drew below.
      toggle.addEventListener("click", () => {
        body.hidden = !body.hidden;
        toggle.setAttribute("aria-expanded", String(!body.hidden));
      });
      for (const action of toolkit.actions) {
        if (action.nodeType !== "activeRow") {
          body.appendChild(runButtonFor(action, () => runButton(toolkit, action)));
          continue;
        }
        const focus = deps.rowFocus?.();
        if (focus && shown) {
          const tool = rowTools.add(
            rowTool(focus, action.label, (activeRow, hooks) => {
              if (deps.rowFocus?.() !== focus) return;
              const target = deps.target();
              if (!target || target.path !== shown || target.source.kind !== "table" || !target.source.at.activeRow)
                return;
              return deps.start({ ...invocationFor(toolkit, target), activeRow }, action.nodeId, hooks);
            }),
          );
          body.appendChild(tool.element);
        }
      }

      section.append(header, body);
      elements.buttons.appendChild(section);
    }

    toolkitsShown = elements.buttons.hasChildNodes();
    if (!toolkitsShown) {
      const empty = document.createElement("p");
      empty.className = "inspector-empty";
      empty.textContent = "No toolkits for this file.";
      elements.buttons.appendChild(empty);
    }
    elements.buttons.append(runs.element);
    markEmpty();
  }

  // Informational rows with nothing to click, then `notes`, quieter, on what
  // the run sent as context.
  function resultContent(lines: readonly string[], warnings: readonly string[]): HTMLElement[] {
    const content: HTMLElement[] = lines.map((line) => el("div", "action-result", line));
    if (warnings.length) content.push(el("p", "caption action-results-note", warnings.join("\n")));
    return content;
  }

  return {
    runFromColumn(toolkit, action) {
      // Progress, cancellation and questions that pause a run live here.
      deps.reveal();
      if (action.nodeType === "activeRow") return;
      runButton(toolkit, action);
    },
    setToolkits(next, document) {
      shown = document;
      runs.show(shown);
      render(next);
    },
  };
}
