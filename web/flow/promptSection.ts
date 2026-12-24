// A Generate card's Prompt section: the prompt and files its wires bring, as
// its run would be given them, and what that run would refuse of them.
//
// It never runs the node. liveRefresh.ts works out only what feeds it, and
// only while the section is open, since that reads every file the prompt
// carries.
import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import { previewPrompt } from "../../src/protocol/flowExecutors.ts";
import { nodePorts } from "../../src/protocol/flowNodes.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { el } from "../lib/dom.ts";
import { openPromptSections } from "../services/settings.ts";
import { createFoldLine } from "./foldLine.ts";
import { type PromptImagesDeps, receivedThumbs } from "./promptImages.ts";
import { createReceivedPrompt, type ReceivedPrompt } from "./receivedPrompt.ts";

type NodeOutputs = ReadonlyMap<string, Readonly<Record<string, PortValue | undefined>>>;

const WAITING = "Waiting for a node before this one";

const SENT_TYPES = new Set(["prompt", "image", "video"]);

/** The wires that bring a Generate node its prompt and the files sent with
 * it. A wire into a setting, such as the model, is none of them. */
export function promptWires(graph: FlowGraph, node: FlowNodeInstance): FlowEdgeInstance[] {
  const sent = new Set(nodePorts(node).inputs.flatMap(({ id, type }) => (SENT_TYPES.has(type) ? [id] : [])));
  return graph.edges.filter((edge) => edge.target === node.id && sent.has(edge.targetPort));
}

export interface PromptSectionDeps extends Pick<PromptImagesDeps, "openChipMenu"> {
  graph(): FlowGraph;
  flowPath(): string;
  previewResult(path: string): void;
  // The section shows and holds nothing yet: a refresh should fill it.
  opened(): void;
  layoutChanged(): void;
}

export interface PromptSection {
  readonly el: HTMLElement;
  // Whether it is on the card and open.
  showing(): boolean;
  // Hidden while no prompt is wired.
  setWired(wired: boolean): void;
  // What the node's wires bring, from the outputs of the nodes they come
  // from; undefined while the prompt's has none. Outputs with no prompt in
  // them, as a run that stopped early leaves, change nothing.
  show(outputs: NodeOutputs | undefined): void;
  dispose(): void;
}

export function createPromptSection(node: FlowNodeInstance, deps: PromptSectionDeps): PromptSection {
  const key = `${deps.flowPath()}\n${node.id}`;
  let open = openPromptSections.get().includes(key);
  let shown: ReturnType<typeof previewPrompt> | undefined;
  let box: ReceivedPrompt | undefined;

  const section = el("div", "flow-prompt-section");
  section.hidden = true;
  const heading = createFoldLine(() => {
    open = !open;
    const others = openPromptSections.get().filter((each) => each !== key);
    openPromptSections.set(open ? [...others, key] : others);
    render();
    if (open) deps.opened();
  });
  const body = el("div", "flow-node-textbox");
  const problem = el("div", "inline-warning flow-prompt-problem nodrag");
  const files = el("div", "flow-prompt-files");
  const strip = el("div", "flow-prompt-images nodrag");
  section.append(heading.el, body);

  function render(): void {
    section.classList.toggle("folded", !open);
    body.hidden = !open;
    heading.show({
      label: "Prompt",
      folded: !open,
      name: `${open ? "Fold" : "Show"} prompt`,
      tooltip: open ? "Fold prompt" : "Show the prompt this node receives. Nothing is generated.",
    });
    if (!open) {
      box?.dispose();
      box = undefined;
    } else {
      if (!box) {
        box = createReceivedPrompt(deps.previewResult, WAITING);
        const [copy, text] = box.parts;
        files.replaceChildren(strip, copy);
        body.replaceChildren(problem, files, text);
      }
      const thumbs = shown && receivedThumbs(shown.prompt, deps);
      strip.replaceChildren(...(thumbs ? [...thumbs.images, ...thumbs.clips] : []));
      problem.hidden = shown?.problem === undefined;
      problem.textContent = shown?.problem ?? "";
      box.show(shown?.prompt);
    }
    deps.layoutChanged();
  }

  render();
  return {
    el: section,
    showing: () => open && !section.hidden,
    setWired(wired) {
      if (section.hidden !== wired) return;
      section.hidden = !wired;
      shown = undefined;
      render();
      if (wired && open) deps.opened();
    },
    show(outputs) {
      const wires = promptWires(deps.graph(), node);
      const inputs: Record<string, PortValue> = {};
      for (const { source, sourcePort, targetPort } of wires) {
        const value = outputs?.get(source)?.[sourcePort];
        if (value) inputs[targetPort] = value;
      }
      if (outputs && !inputs.prompt) return;
      shown = outputs && previewPrompt(node.type, inputs);
      // A file still on its way would read as a mention with none.
      if (wires.some(({ targetPort }) => !inputs[targetPort])) delete shown?.problem;
      render();
    },
    dispose() {
      box?.dispose();
      box = undefined;
    },
  };
}
