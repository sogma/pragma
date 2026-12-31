// Tables and documents share the Tools column. A document can also show
// formatting controls. The picker keeps even the actions a drag or a short
// pane takes out of the column.
import type { EditorView } from "@codemirror/view";
import type { TextToolkitInfo } from "../src/protocol/api.ts";
import type { FlowAction } from "../src/protocol/flowActions.ts";
import { basenameOf } from "../src/protocol/rootedPath.ts";
import { applyButtonAppearance } from "./flow/controls.ts";
import { wirePanelResize } from "./lib/panelResize.ts";
import {
  columnButton,
  columnLine,
  createToolbarColumn,
  hideColumn,
  setColumnGlyph,
  showColumn,
} from "./lib/toolbarColumn.ts";
import { closeTooltip, showTooltipFor } from "./lib/tooltip.ts";
import { applyFormat, type FormatAction, type FormatActions } from "./services/formats.ts";
import type { ContextMenuService, MenuItem } from "./services/menus.ts";
import type { Setting } from "./services/settings.ts";

export interface FormatColumnDeps {
  contextMenu: ContextMenuService;
  editor?: {
    view: EditorView;
    shortcutFor(command: string): string | undefined;
    sourceMode: { isOn(): boolean; toggle(): void };
    // A title can live in the pane's title bar outside the text.
    toTitle(): boolean;
  };
  // Where the column's room ends: the bottom of the pane it sits over.
  bottom(): number;
  // How many tools past the format's usual ones the column holds, fewer
  // below 0: where a drag on its foot left it, in every group.
  extra: Setting<number>;
  runToolkit(toolkit: TextToolkitInfo, action: FlowAction): void;
  close(): void;
}

interface ColumnTarget {
  actions?: FormatActions;
  toolkits?: readonly TextToolkitInfo[];
}

export function availableToolkits(toolkits?: readonly TextToolkitInfo[]): readonly TextToolkitInfo[] | undefined {
  return toolkits?.some((toolkit) => toolkit.actions.length) ? toolkits : undefined;
}

export interface FormatColumn {
  readonly element: HTMLElement;
  // Slide only on a user's toggle, never on a tab switch.
  show(target: ColumnTarget | undefined, slide: boolean): void;
  // Presses each button for what the selection is in now.
  update(): void;
  // The pane changed size: tools that no longer fit leave the column, the
  // last to come in first.
  fitToRoom(): void;
  dispose(): void;
}

// A tool, a button in the column while it fits.
interface Entry {
  button: HTMLButtonElement;
  group: string;
  // Visible by default, before a drag or the pane's height limits the list.
  usual: boolean;
  last: boolean;
  command?: string;
  isOn?(): boolean;
  applies?(): boolean;
}

const BOTTOM_MARGIN = 16;

function menuRow(
  label: string,
  glyph: string,
  group: string,
  run: () => void,
  checked?: () => boolean,
  disabled?: () => boolean,
): MenuItem {
  return {
    label,
    group,
    icon: true,
    className: "format-menu-row",
    style: { "--format-glyph": `var(--icon-${glyph})` },
    checked,
    disabled,
    run,
  };
}

export function createFormatColumn(deps: FormatColumnDeps): FormatColumn {
  const element = createToolbarColumn("format-column", "Format");
  const { editor } = deps;

  let target: ColumnTarget | undefined;
  // Display order and the order buttons return as the column grows.
  let entries: Entry[] = [];
  let rank: Entry[] = [];
  let usual = 0;
  // How many of `rank` the column holds.
  let held = 0;
  let toolRows: MenuItem[] = [];
  let kinds: FormatAction[] = [];
  let others: FormatAction[] = [];

  function apply(action: FormatAction): void {
    if (!editor || !target?.actions || (action.title && editor.toTitle())) return;
    applyFormat(target.actions, action.id, editor.view);
    editor.view.focus();
  }

  const isOn = (action: FormatAction) =>
    action.isOn && (() => (editor && action.isOn ? action.isOn(editor.view.state) : false));

  const applies = (action: FormatAction) =>
    action.applies && (() => (editor && action.applies ? action.applies(editor.view.state) : true));

  const greyed = (action: FormatAction) => {
    const can = applies(action);
    return can && (() => !can());
  };

  const actionRow = (action: FormatAction): MenuItem => ({
    ...menuRow(action.label, action.glyph, action.group, () => apply(action), isOn(action), greyed(action)),
    toggle: true,
  });

  function actionEntry(action: FormatAction): Entry {
    const button = columnButton("format-column-button", action.label, action.glyph);
    if (action.isOn) {
      button.classList.add("icon-choice");
      button.setAttribute("aria-pressed", "false");
    }
    button.addEventListener("click", () => apply(action));
    return {
      button,
      group: action.group,
      usual: !action.more,
      last: action.last === true,
      command: `format.${action.id}`,
      isOn: isOn(action),
      applies: applies(action),
    };
  }

  function toolkitEntries(toolkits: readonly TextToolkitInfo[]): Entry[] {
    toolRows = [];
    return toolkits.flatMap((toolkit) =>
      toolkit.actions.map((action) => {
        const run = () => {
          if (!target?.toolkits?.includes(toolkit)) return;
          // A menu pick leaves focus on the picker. Give it back to the
          // editor whose selection the run will use.
          editor?.view.focus();
          deps.runToolkit(toolkit, action);
        };
        const detail = toolkits.length > 1 ? toolkit.name || basenameOf(toolkit.path) : undefined;
        const label = detail ? `${action.label} (${detail})` : action.label;
        const button = columnButton("format-column-tool", label);
        const choice = applyButtonAppearance(button, action.nodeType, action);
        button.addEventListener("click", run);
        toolRows.push({
          label: action.label,
          detail,
          tooltip: action.description,
          group: "toolkits",
          icon: true,
          className: "format-tool-row",
          data: { nodeType: action.nodeType },
          style: {
            ...(choice && { "--node-glyph": `var(--icon-${choice})` }),
            ...(action.color && { "--node-color": action.color }),
          },
          run,
        });
        return { button, group: "toolkits", usual: true, last: false };
      }),
    );
  }

  const sourceButton = columnButton("format-column-button icon-choice", "Source mode", "source-mode");
  sourceButton.setAttribute("aria-pressed", "false");
  sourceButton.addEventListener("click", () => editor?.sourceMode.toggle());
  const source: Entry = {
    button: sourceButton,
    group: "source",
    usual: true,
    last: false,
    command: "editor.toggleSourceMode",
    isOn: () => editor?.sourceMode.isOn() ?? false,
  };

  // Where Format is on, its glyph is the caret's kind of line.
  const picker = columnButton("format-column-picker toolbar-column-menu", "Formatting", "pilcrow");
  picker.setAttribute("aria-haspopup", "menu");
  picker.setAttribute("aria-expanded", "false");
  picker.addEventListener("click", () => {
    if (!target) return;
    if (deps.contextMenu.isOpen(picker)) {
      deps.contextMenu.close();
      return;
    }
    const choose = (line: FormatAction) => () => {
      if (!editor || (line.title && editor.toTitle())) return;
      const { view } = editor;
      if (!line.isOn?.(view.state)) line.run(view);
      view.focus();
    };
    const items = [
      ...toolRows,
      ...kinds.map((line) => menuRow(line.label, line.glyph, line.group, choose(line), isOn(line), greyed(line))),
      ...others.map(actionRow),
    ];
    deps.contextMenu.open({
      items,
      anchor: picker,
      beside: true,
      picker: true,
      // Scrolling to the checked line kind can hide a long list of tools.
      highlightFirst: toolRows.length > 0,
      ariaLabel: picker.ariaLabel ?? undefined,
    });
  });

  // At the column's foot, as Find's card ends in its own close button.
  const close = columnButton("format-column-close", "Close", "x");
  close.addEventListener("click", () => deps.close());

  const handle = document.createElement("div");
  handle.className = "format-column-handle";

  function build({ actions, toolkits }: ColumnTarget): void {
    const tools = toolkitEntries(toolkits ?? []);
    const label = tools.length ? (actions ? "Tools and formatting" : "Tools") : "Formatting";
    element.setAttribute("aria-label", tools.length ? label : "Format");
    picker.setAttribute("aria-label", label);
    setColumnGlyph(sourceButton, actions?.sourceGlyph ?? "source-mode");
    const formatting = actions?.tools ?? [];
    const ordered = [
      ...formatting.filter((tool) => !tool.more && !tool.last),
      ...formatting.filter((tool) => tool.more && !tool.last),
      ...formatting.filter((tool) => tool.last),
    ];
    kinds = actions?.lines.filter((line) => !line.unlistedKind) ?? [];
    others = ordered.filter((tool) => !kinds.includes(tool));
    const formatEntries = actions ? [...ordered.map(actionEntry), source] : [];
    entries = [...tools, ...formatEntries];
    const kept = (entry: Entry) => entry.last || entry === source;
    rank = [
      ...tools,
      ...formatEntries.filter((entry) => entry.usual && kept(entry)),
      ...formatEntries.filter((entry) => entry.usual && !kept(entry)),
      ...formatEntries.filter((entry) => !entry.usual),
    ];
    usual = rank.filter((entry) => entry.usual).length;
    const nodes: HTMLElement[] = [picker];
    let group = "picker";
    for (const entry of entries) {
      if (entry.group !== group) nodes.push(columnLine());
      group = entry.group;
      nodes.push(entry.button);
    }
    nodes.push(columnLine(), close, handle);
    element.replaceChildren(...nodes);
  }

  // A line shows only between two buttons still in the column.
  function tidy(): void {
    let seen = false;
    let waiting: HTMLElement | undefined;
    for (const node of element.children) {
      if (!(node instanceof HTMLElement) || node === handle) continue;
      if (node.classList.contains("toolbar-column-line")) {
        node.hidden = true;
        if (seen && !waiting) waiting = node;
        continue;
      }
      if (node.hidden) continue;
      if (waiting) waiting.hidden = false;
      waiting = undefined;
      seen = true;
    }
  }

  // Puts the first `count` tools of `rank` in the column, each in its place.
  function draw(count: number): void {
    const inColumn = new Set(rank.slice(0, count));
    for (const entry of entries) entry.button.hidden = !inColumn.has(entry);
    tidy();
  }

  function update(): void {
    if (!target || element.hidden) return;
    for (const entry of entries) {
      if (entry.isOn) entry.button.setAttribute("aria-pressed", String(entry.isOn()));
      if (entry.applies) entry.button.disabled = !entry.applies();
    }
    const { actions } = target;
    const state = editor?.view.state;
    const line = state && (actions?.lines.find((each) => each.isOn?.(state)) ?? actions?.plain);
    setColumnGlyph(picker, line?.glyph ?? "wrench");
    picker.disabled =
      !toolRows.length && (!state || ![...kinds, ...others].some((each) => each.applies?.(state) !== false));
  }

  function fitToRoom(): void {
    let count = Math.max(0, Math.min(entries.length, usual + deps.extra.get()));
    draw(count);
    if (target && !element.hidden && element.isConnected) {
      const room = deps.bottom() - element.getBoundingClientRect().top - BOTTOM_MARGIN;
      // A document can have many toolkits. Avoid measuring the column once
      // for every button that won't fit.
      if (count > 0 && element.offsetHeight > room) {
        let low = 0;
        let high = count;
        while (low + 1 < high) {
          const mid = Math.floor((low + high) / 2);
          draw(mid);
          if (element.offsetHeight <= room) low = mid;
          else high = mid;
        }
        count = low;
        draw(count);
      }
    }
    held = count;
  }

  // The column follows the pointer a whole tool at a time, each coming in
  // once the pointer passes half its height. Each count's height and the
  // most the pane has room for are measured as the drag starts.
  let heights: number[] = [];
  let fit = 0;
  const resize = wirePanelResize({
    handle,
    axis: "ns",
    minSize: 0,
    beginDrag() {
      const top = element.getBoundingClientRect().top;
      const room = deps.bottom() - top - BOTTOM_MARGIN;
      heights = [];
      fit = 0;
      for (let count = 0; count <= entries.length; count++) {
        draw(count);
        heights.push(element.offsetHeight);
        if (heights[count] > room) break;
        fit = count;
      }
      draw(held);
      return (event) => event.clientY - top;
    },
    apply(size) {
      let count = 0;
      for (let each = 1; each <= fit; each++) {
        if (Math.abs(heights[each] - size) < Math.abs(heights[count] - size)) count = each;
      }
      if (count === held) return;
      const grew = count > held;
      draw(count);
      held = count;
      // A tool that comes in says its name, as a hover would.
      if (grew) showTooltipFor(rank[count - 1].button);
      else closeTooltip();
    },
    commit() {
      closeTooltip();
      deps.extra.set(held - usual);
    },
  });
  const unsubscribe = deps.extra.subscribe(() => fitToRoom());

  function show(next: ColumnTarget | undefined, slide: boolean): void {
    const rebuild = next?.actions !== target?.actions || next?.toolkits !== target?.toolkits;
    if (rebuild && deps.contextMenu.isOpen(picker)) deps.contextMenu.close();
    target = next;
    if (!next) {
      hideColumn(element, slide);
      return;
    }
    if (rebuild) build(next);
    showColumn(element, slide);
    for (const [button, command] of [
      ...entries.map((entry) => [entry.button, entry.command] as const),
      [close, next.toolkits ? undefined : "editor.toggleFormat"] as const,
    ]) {
      const label = button.getAttribute("aria-label") ?? "";
      const chord = command ? editor?.shortcutFor(command) : undefined;
      if (chord) button.dataset.tooltip = `${label} (${chord})`;
      else delete button.dataset.tooltip;
    }
    update();
    fitToRoom();
  }

  function dispose(): void {
    show(undefined, false);
    unsubscribe();
    resize.dispose();
  }

  return { element, show, update, fitToRoom, dispose };
}
