import type { TableRowFocus } from "../lib/activeTableRow.ts";
import { DisposableStore } from "../lib/disposable.ts";
import { el, iconButton } from "../lib/dom.ts";
import { chooseItem } from "./itemChoice.ts";
import { RowAccessRequired, type ToolkitRow, type ToolkitRun } from "./toolkitAction.ts";

interface RowRun {
  done: Promise<ToolkitRun>;
  stop(reason: string): void;
}

/** Each visible trigger follows the focused pane independently. A late
 * answer from a prior row must never replace the current row's choices. */
export function rowTool(
  focus: TableRowFocus,
  name: string,
  launch: (trigger: "follow" | "review", hooks: ToolkitRow) => RowRun | undefined,
) {
  const store = new DisposableStore();
  const element = el("div", "row-tool");
  const heading = el("div", "row-tool-heading");
  const title = el("span", "caption ellipsis");
  const refresh = iconButton("row-tool-refresh", "Refresh row");
  const next = el("button", "btn", "Next row");
  next.type = "button";
  next.dataset.tooltip = "Move to the next row. In the table, press Ctrl or Cmd + Enter.";
  const output = el("div", "row-tool-output");
  const message = el("p", "caption action-results-note");
  message.setAttribute("role", "status");
  heading.append(title, refresh, next);
  element.append(heading, message, output);

  let visible = false;
  let active: RowRun | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    clearTimeout(timer);
    active?.stop("The active row changed");
    active = undefined;
    output.replaceChildren();
  }

  async function start(review: boolean) {
    stop();
    if (!visible || store.isDisposed) return;
    let answer: number | undefined;
    message.textContent = "Looking up row…";
    const run = launch(review ? "review" : "follow", {
      async selectItem(request, signal) {
        signal.throwIfAborted();
        message.textContent = "";
        answer = await chooseItem(output, request, signal);
        signal.throwIfAborted();
        if (answer) message.textContent = "Applying selection…";
        return answer;
      },
    });
    if (!run) {
      message.textContent = "Focus a row to continue.";
      return;
    }
    active = run;
    try {
      const result = await run.done;
      if (active !== run) return;
      if (answer === 0) message.textContent = "Skipped.";
      else if (result.emptyChoice) message.textContent = "No items to choose from.";
      else if (result.lines.length) message.textContent = "";
      else message.textContent = answer ? "Selection applied." : "Done.";
      for (const line of result.lines) output.append(el("div", "action-result", line));
      for (const note of result.warnings) output.append(el("p", "caption action-results-note", note));
      if (answer === 0 && focus.hasNextRow()) focus.nextRow();
    } catch (error) {
      if (active !== run) return;
      message.textContent = error instanceof Error ? error.message : "The row tool failed.";
      const access = error instanceof RowAccessRequired;
      const retry = el("button", "btn primary", access ? "Review access" : "Try again");
      retry.type = "button";
      retry.onclick = () => void start(true);
      output.replaceChildren(retry);
    } finally {
      if (active === run) active = undefined;
    }
  }

  function follow() {
    stop();
    const at = focus.activeRow();
    const label = name === "Active Row" ? "" : `${name} · `;
    title.textContent = at ? `${label}Row ${at.place + 1}` : name;
    next.hidden = refresh.hidden = !at;
    next.disabled = !focus.hasNextRow();
    message.textContent = at ? "" : "Click a cell to look up its row.";
    if (visible && at) timer = setTimeout(() => void start(false), 160);
  }

  next.onclick = () => focus.nextRow();
  refresh.onclick = () => void start(true);
  store.add(stop);
  store.add(focus.onActiveRowChanged(follow));
  // The section, the Tools tab and the entire sidebar can each be folded.
  const observer = new ResizeObserver(([entry]) => {
    const shown = entry.contentRect.width > 0;
    if (visible === shown) return;
    visible = shown;
    follow();
  });
  observer.observe(element);
  store.add(() => observer.disconnect());
  follow();
  return { element, dispose: () => store.dispose() };
}
