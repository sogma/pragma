// The Try on chip, before Run in the group's toolbar: the document a Button
// card's Run tries its branch on, which is whatever text document or Table
// the other group shows. A pick from the tree opens one there, so the one
// rule stays the document beside. Shown only on a Flow with a Button: it is
// a check for the person writing a toolkit, not a way to use one.
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import { basenameOf, dirnameOf } from "../../src/protocol/rootedPath.ts";
import { type FlowGraph, fileKindForPath } from "../../src/protocol/types.ts";
import { displayName } from "../core/paths.ts";
import { entryIconAt } from "../core/spaceTree.ts";
import { createEntryIcon } from "../lib/dom.ts";
import { showExtensions } from "../services/settings.ts";
import { openTreePicker } from "../services/treePicker.ts";
import type { FlowRunHost } from "./flowRun.ts";

export interface TryOnDeps extends Pick<FlowRunHost, "besideDocument" | "onBesideChange"> {
  // Opens a file in the group beside the Flow's, focus staying here.
  openToSide(path: string): Promise<void>;
  // Why a pick couldn't be opened.
  announce(text: string): void;
}

export interface TryOn {
  // The chip and the line between it and Run. The toolbar's Run binds
  // nothing: only a card's Run reads the chip.
  readonly element: HTMLElement;
  // The Flow shown, as its graph is now, or none.
  show(flow: { path: string; graph: FlowGraph } | undefined): void;
  dispose(): void;
}

// What a toolkit button acts on (docs/protocol.md, Flows → Actions).
const TRIED_ON = new Set(["note", "screenplay", "table"]);

const hasButton = (graph: FlowGraph) => graph.nodes.some((node) => FLOW_NODE_REGISTRY[node.type]?.action === true);

export function createTryOn(deps: TryOnDeps): TryOn {
  const element = document.createElement("div");
  element.className = "flow-try-on";
  element.hidden = true;
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "flat-button flow-try-on-chip";
  chip.setAttribute("aria-haspopup", "true");
  chip.setAttribute("aria-expanded", "false");
  const line = document.createElement("span");
  line.className = "floating-toolbar-line";
  element.append(chip, line);
  // The Flow's folder, where the tree starts while nothing is beside.
  let folder: string | undefined;

  function draw(): void {
    if (element.hidden) return;
    const beside = deps.besideDocument()?.path;
    const name = document.createElement("span");
    name.className = "ellipsis flow-try-on-name";
    name.textContent = beside
      ? `Try on ${displayName({ name: basenameOf(beside), type: "file" }, showExtensions.get())}`
      : "Try on…";
    chip.replaceChildren(createEntryIcon(beside ? entryIconAt(beside, "file") : { glyph: "file" }), name);
    chip.toggleAttribute("data-empty", beside === undefined);
    chip.dataset.tooltip = beside
      ? `Run on a Button's card tries it on ${beside}, open beside this Flow. Click to choose another document.`
      : "Run on a Button's card needs a document open beside this Flow. Click to choose one.";
  }

  chip.addEventListener("click", () => {
    const current = deps.besideDocument()?.path;
    chip.setAttribute("aria-expanded", "true");
    openTreePicker({
      anchor: chip,
      picks: "files",
      offers: (path) => TRIED_ON.has(fileKindForPath(path) ?? ""),
      current,
      reveal: current ?? folder,
      label: "Choose a document to try the Buttons on",
      onPick: (path) =>
        void deps
          .openToSide(path)
          .catch((error: unknown) => deps.announce(error instanceof Error ? error.message : String(error))),
      onClose: () => chip.setAttribute("aria-expanded", "false"),
    });
  });

  const unwatch = deps.onBesideChange(draw);
  return {
    element,
    // Called after every change to the graph, so it draws only when the
    // chip comes into view: what is beside is drawn as it changes.
    show(flow) {
      folder = flow && dirnameOf(flow.path);
      const shows = flow !== undefined && hasButton(flow.graph);
      if (shows === !element.hidden) return;
      element.hidden = !shows;
      draw();
    },
    dispose: unwatch,
  };
}
