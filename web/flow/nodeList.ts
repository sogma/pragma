// The nodes of the Flow on screen as a list (nodeTree.ts), with a filter and a
// count of those with problems. A press selects a node on the graph and brings
// it into view; one selected there has its folders opened here and its row
// brought into sight.
import { definitionOf } from "../../src/protocol/flowNodes.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { cursorRing } from "../lib/cursorRing.ts";
import { buildSpinner, countText, el } from "../lib/dom.ts";
import { markedText } from "../lib/matchMark.ts";
import { createSearchField } from "../lib/searchField.ts";
import { applyNodeColor, nodeColor } from "./controls.ts";
import type { FlowReader, OpenFlow } from "./flowReader.ts";
import type { NodeText } from "./nodeText.ts";
import { flowNodeTree, foldersOf, type NodeRow } from "./nodeTree.ts";

// What a row holds of a node's content, in characters: more than a sidebar
// has room for, and of a match, the few before it.
const EXCERPT = 200;
const LEAD = 14;
// The room an ellipsis takes at the end of a row's text, in pixels.
const ELLIPSIS = 12;

export interface NodeList {
  readonly element: HTMLElement;
  /** How many nodes have problems, hidden at none. A press leaves only those
   * in the list, and the next brings the others back. */
  readonly problemCount: HTMLButtonElement;
  /** Takes up a Flow with nothing filtered, its folders as they were left. */
  setFlow(flow: OpenFlow | undefined): void;
  /** Draws the Flow as it is now. */
  draw(): void;
}

interface Line {
  node: FlowNodeInstance;
  depth: number;
  // Absent on a node with no folder.
  open?: boolean;
  running: boolean;
  // Its own, and with its folder shut those of the nodes inside.
  problems: readonly string[];
}

interface Row {
  element: HTMLElement;
  // What it was last drawn from, so a row that hasn't changed is left alone.
  drawn?: string;
}

let listCount = 0;

/** `show` opens what the list is in: the count can be pressed while the list
 * is folded away. */
export function createNodeList(show: () => void): NodeList {
  const filter = createSearchField("Filter nodes by name or content", "Filter by name or content");
  filter.element.classList.add("node-list-filter");
  filter.input.type = "search";
  const list = el("div", "node-list-rows scrollbar-room scroll-end-fade");
  list.tabIndex = 0;
  list.setAttribute("role", "tree");
  list.setAttribute("aria-label", "Nodes");
  // Its rows' hints wait their delay, as the file tree's do.
  list.dataset.tooltipWait = "";
  const message = el("p", "section-message");
  const element = el("div", "node-list");
  element.append(filter.element, message, list);
  const ring = cursorRing(list);
  const idPrefix = `node-row-${++listCount}-`;

  const problemCount = el("button", "node-list-problems");
  problemCount.type = "button";
  problemCount.hidden = true;
  problemCount.dataset.tooltip = "Show only nodes with problems";
  const countNumber = el("span");
  problemCount.append(el("span", "node-list-problem-icon"), countNumber);

  let flow: OpenFlow | undefined;
  let needle = "";
  let only = false;
  let lines: Line[] = [];
  // The row the keys are on, which the ring shows.
  let cursor: string | undefined;
  let selected: string | undefined;
  // A row to bring into sight once the list can be seen.
  let sought: string | undefined;
  const rows = new Map<string, Row>();
  // By Flow, for this session: the folders opened or shut. Any other is open.
  const foldsByFlow = new Map<string, Map<string, boolean>>();
  let folds = new Map<string, boolean>();

  // ---- What the list holds ----

  function linesOf(tree: readonly NodeRow[], reader: FlowReader, texts: (node: FlowNodeInstance) => NodeText): Line[] {
    const problems = reader.problems();
    const running = reader.running();
    const narrowed = only || needle !== "";
    const fits = ({ node }: NodeRow) => {
      if (only && !problems.has(node.id)) return false;
      const { name, type, content } = texts(node);
      return [name, type, content].some((text) => holds(text, needle));
    };
    const keeps = (row: NodeRow): boolean => fits(row) || row.children.some(keeps);
    const within = (row: NodeRow): FlowNodeInstance[] => row.children.flatMap((each) => [each.node, ...within(each)]);
    const found: Line[] = [];
    const add = (siblings: readonly NodeRow[], depth: number) => {
      for (const row of siblings) {
        if (narrowed && !keeps(row)) continue;
        const { node, children } = row;
        const open = narrowed ? children.some(keeps) : (folds.get(node.id) ?? true);
        const inside = open ? [] : within(row);
        found.push({
          node,
          depth,
          ...(children.length > 0 ? { open } : {}),
          running: [node, ...inside].some(({ id }) => running.has(id)),
          problems: [
            ...(problems.get(node.id) ?? []),
            ...inside.flatMap((each) => (problems.get(each.id) ?? []).map((text) => `${texts(each).name}: ${text}`)),
          ],
        });
        if (open) add(children, depth + 1);
      }
    };
    add(tree, 0);
    return found;
  }

  function draw(): void {
    const reader = flow?.reader;
    const graph = reader?.graph();
    if (!flow || !reader || !graph) {
      lines = [];
      rows.clear();
      list.replaceChildren();
      problemCount.hidden = true;
      return;
    }
    const known = new Map<string, NodeText>();
    const texts = (node: FlowNodeInstance): NodeText => {
      const text = known.get(node.id) ?? reader.textOf(node);
      known.set(node.id, text);
      return text;
    };
    const tree = flowNodeTree(graph);
    if (!foldsByFlow.has(flow.path)) foldsByFlow.set(flow.path, startingFolds(tree));
    folds = foldsByFlow.get(flow.path) ?? folds;

    const now = reader.selected();
    if (now !== selected) {
      selected = sought = now;
      if (now !== undefined) {
        cursor = now;
        for (const id of foldersOf(tree, now) ?? []) folds.set(id, true);
      }
    }

    const problems = reader.problems();
    const count = graph.nodes.filter(({ id }) => problems.has(id)).length;
    // With the last one fixed, nothing would be left to list, nor a way back.
    if (count === 0) only = false;
    problemCount.hidden = count === 0;
    countNumber.textContent = String(count);
    problemCount.setAttribute("aria-label", `${countText(count, "node")} with problems`);
    problemCount.setAttribute("aria-pressed", String(only));

    lines = linesOf(tree, reader, texts);
    message.hidden = lines.length > 0;
    message.textContent = graph.nodes.length === 0 ? "No nodes in this Flow yet." : "No nodes match.";
    list.hidden = lines.length === 0;
    const elements = lines.map((line) => drawRow(line, texts(line.node), problems.get(line.node.id)));
    const listed = new Set(lines.map(({ node }) => node.id));
    for (const id of rows.keys()) if (!listed.has(id)) rows.delete(id);
    if (elements.length !== list.children.length || elements.some((each, at) => each !== list.children[at])) {
      list.replaceChildren(...elements);
    }
    if (needle) showFound(elements);
    placeCursor();
    seek();
  }

  // A row too narrow to reach the words found in its text starts it with them.
  function showFound(elements: readonly HTMLElement[]): void {
    const cut = elements.flatMap((row) => {
      const mark = row.querySelector(".node-row-text > .match-mark");
      const words = mark?.parentElement;
      if (!words || words.scrollWidth <= words.clientWidth) return [];
      return mark.getBoundingClientRect().right > words.getBoundingClientRect().right - ELLIPSIS ? words : [];
    });
    for (const words of cut) words.replaceChildren(markedText(words.textContent ?? "", needle, 0));
  }

  function seek(): void {
    const row = sought === undefined ? undefined : rows.get(sought)?.element;
    // Folded away, or hardly open yet: the list hears of its next height.
    if (!row?.offsetHeight || list.clientHeight < row.offsetHeight) return;
    sought = undefined;
    bringIntoSight(row, false);
  }
  new ResizeObserver(seek).observe(list);

  // Several Buttons start shut, as an overview of what the Flow offers.
  function startingFolds(tree: readonly NodeRow[]): Map<string, boolean> {
    const buttons = tree.filter(({ node }) => definitionOf(node.type)?.action);
    return new Map(buttons.length > 1 ? buttons.map(({ node }) => [node.id, false]) : []);
  }

  // ---- A row ----

  function drawRow({ node, depth, open, running, problems }: Line, text: NodeText, own?: readonly string[]) {
    const row = rows.get(node.id) ?? { element: createRow(node.id) };
    rows.set(node.id, row);
    const { name, type, content } = text;
    const troubled = only && own !== undefined;
    const named = holds(name, needle);
    // Its type only where that alone was found, which nothing else shows.
    const byType = !named && !holds(content, needle) && holds(type, needle);
    const said = troubled ? own.join(" ") : byType ? type : content;
    // Whether the text alone says why the row is in a narrowed list.
    const why = troubled || (!named && holds(said, needle));
    const at = Math.max(0, said.toLowerCase().indexOf(needle));
    const excerpt = said.slice(0, at + EXCERPT);
    const color = nodeColor(node);
    const isSelected = node.id === selected;
    const disabled = node.mode === "disabled";
    const drawn = JSON.stringify([
      [node.type, name, excerpt, needle, color],
      [depth, open, running, isSelected, disabled, troubled],
      problems,
    ]);
    const { element } = row;
    if (row.drawn === drawn) return element;
    row.drawn = drawn;

    element.style.setProperty("--depth", String(depth));
    element.setAttribute("aria-level", String(depth + 1));
    element.setAttribute("aria-selected", String(isSelected));
    if (open === undefined) element.removeAttribute("aria-expanded");
    else element.setAttribute("aria-expanded", String(open));
    element.classList.toggle("disabled", disabled);
    if (problems.length > 0) element.dataset.tooltip = problems.join("\n");
    else delete element.dataset.tooltip;

    const glyph = el("span", "flow-node-dot");
    glyph.dataset.nodeType = node.type;
    applyNodeColor(glyph, color);
    const title = el("span", "ellipsis node-row-name");
    title.dataset.tooltipOverflow = "";
    title.append(markedText(name, needle, name.length));
    const words = el("span", troubled ? "ellipsis node-row-text problem" : "ellipsis node-row-text");
    words.append(markedText(excerpt, needle, LEAD));
    const label = el("span", why ? "node-row-label why" : "node-row-label");
    label.append(title, words);
    element.replaceChildren(
      ...(open === undefined ? [] : [el("span", "disclosure")]),
      glyph,
      label,
      ...(running ? [labeled(buildSpinner(), "Running")] : []),
      ...(problems.length > 0 ? [labeled(el("span", "node-list-problem-icon"), "Has a problem")] : []),
    );
    return element;
  }

  function createRow(id: string): HTMLElement {
    const row = el("div", "node-row");
    row.id = idPrefix + id;
    row.dataset.node = id;
    row.setAttribute("role", "treeitem");
    return row;
  }

  // ---- The keys and the pointer ----

  function placeCursor(): void {
    for (const [id, { element: row }] of rows) row.classList.toggle("cursor", id === cursor);
    const row = cursor === undefined ? undefined : rows.get(cursor);
    if (row) list.setAttribute("aria-activedescendant", row.element.id);
    else list.removeAttribute("aria-activedescendant");
  }

  // Scrolls the list alone, never the panel round it. A step of the keys goes
  // no further than the next row, clear of the fade at the list's foot; a row
  // reached from the graph lands in the middle, with its neighbors in sight.
  function bringIntoSight(row: HTMLElement, stepping: boolean): void {
    const box = list.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    const fade = stepping ? Number.parseFloat(getComputedStyle(list).scrollPaddingBottom) || 0 : 0;
    const above = at.top - box.top;
    const below = at.bottom - (box.bottom - fade);
    if (above >= 0 && below <= 0) return;
    list.scrollTop += stepping ? (above < 0 ? above : below) : above - (box.height - at.height) / 2;
  }

  function moveTo(index: number): void {
    const line = lines[Math.min(lines.length - 1, Math.max(0, index))];
    const row = line && rows.get(line.node.id);
    if (!row) return;
    cursor = line.node.id;
    placeCursor();
    bringIntoSight(row.element, true);
  }

  // A narrowed list opens the folders of what it finds, and keeps them so.
  function fold(line: Line, open: boolean): void {
    if (only || needle !== "") return;
    folds.set(line.node.id, open);
    draw();
  }

  function pick(id: string): void {
    cursor = id;
    flow?.focus();
    flow?.reader.select(id);
    draw();
  }

  list.addEventListener("focus", () => {
    if (cursor === undefined || !rows.has(cursor)) cursor = lines[0]?.node.id;
    placeCursor();
  });

  list.addEventListener("click", (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>(".node-row") : null;
    const line = lines.find(({ node }) => node.id === row?.dataset.node);
    if (!row || !line) return;
    // All that lies before the glyph folds, a nested folder's indent too.
    const glyph = row.querySelector(".flow-node-dot");
    const before = glyph !== null && event.clientX < glyph.getBoundingClientRect().left;
    const onChevron = event.target instanceof Element && event.target.closest(".disclosure") !== null;
    if (line.open !== undefined && (before || onChevron)) fold(line, !line.open);
    else pick(line.node.id);
  });

  list.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const at = lines.findIndex(({ node }) => node.id === cursor);
    const line: Line | undefined = lines[at];
    const act = {
      ArrowDown: () => moveTo(at + 1),
      ArrowUp: () => moveTo(at - 1),
      Home: () => moveTo(0),
      End: () => moveTo(lines.length - 1),
      ArrowRight: () => (line?.open === false ? fold(line, true) : line?.open && moveTo(at + 1)),
      ArrowLeft() {
        if (line?.open) fold(line, false);
        else if (line) moveTo(lines.findLastIndex(({ depth }, index) => index < at && depth < line.depth));
      },
      Enter: () => line && pick(line.node.id),
      " ": () => line && pick(line.node.id),
    }[event.key];
    if (!act) return;
    event.preventDefault();
    ring.show();
    act();
  });

  filter.input.addEventListener("input", () => {
    needle = filter.input.value.trim().toLowerCase();
    draw();
  });
  filter.input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" && lines.length > 0) {
      event.preventDefault();
      list.focus();
      ring.show();
      moveTo(0);
    } else if (event.key === "Escape" && filter.input.value !== "") {
      event.preventDefault();
      event.stopPropagation();
      clearFilter();
      draw();
    }
  });

  function clearFilter(): void {
    filter.input.value = needle = "";
  }

  problemCount.addEventListener("click", () => {
    only = !only;
    draw();
    show();
  });

  return {
    element,
    problemCount,
    setFlow(next) {
      if (next?.path !== flow?.path) {
        clearFilter();
        only = false;
        selected = cursor = sought = undefined;
        rows.clear();
      }
      flow = next;
    },
    draw,
  };
}

const holds = (text: string, needle: string) => text.toLowerCase().includes(needle);

function labeled<T extends Element>(mark: T, label: string): T {
  mark.removeAttribute("aria-hidden");
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", label);
  return mark;
}
