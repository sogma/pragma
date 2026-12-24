// The box a Prompt's card shows in place of its own while a prompt is wired
// into it, and a Generate's card in its Prompt section: the text that
// arrived, each media mention drawn as its file, to select and copy.
//
// Its textbox role is what keeps the graph's Delete, Undo and Copy off the
// node while focus is in it (flowFocus.ts).
import type { PreviewedPrompt } from "../../src/protocol/flowExecutors.ts";
import { el } from "../lib/dom.ts";
import { createCopyHeader } from "./controls.ts";
import { renderPromptText } from "./promptImages.ts";

export interface ReceivedPrompt {
  // The Copy button's row and the box under it, for the card to place.
  parts: readonly [copy: HTMLElement, box: HTMLElement];
  // Undefined until a run or a refresh brings one. Never written to the node.
  show(prompt: PreviewedPrompt | undefined): void;
  dispose(): void;
}

/** `waiting` is what the box says while no prompt has come. */
export function createReceivedPrompt(
  openFile: (path: string) => void,
  waiting = "Run the flow to see the prompt",
): ReceivedPrompt {
  let received = "";
  const header = createCopyHeader(() => received);
  const box = el("div", "form-input flow-node-textbox-area flow-prompt-received nodrag");
  box.tabIndex = 0;
  box.setAttribute("role", "textbox");
  box.setAttribute("aria-label", "Received prompt");
  box.setAttribute("aria-multiline", "true");
  box.setAttribute("aria-readonly", "true");

  // The browser's own Select all takes in the whole page.
  box.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() !== "a" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    getSelection()?.selectAllChildren(box);
  });

  // As text alone: the browser would add the page's HTML, each chip's picture
  // spelled out in it.
  box.addEventListener("copy", (event) => {
    const text = getSelection()?.toString();
    if (!text || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  });

  function show(prompt: PreviewedPrompt | undefined): void {
    received = prompt?.text ?? "";
    // Drawn by the stylesheet while the box is empty, so it is never copied.
    box.setAttribute("aria-placeholder", prompt ? "The prompt has no text" : waiting);
    box.replaceChildren(...(prompt && received.trim() ? renderPromptText(prompt, openFile) : []));
  }

  show(undefined);
  return {
    parts: [header, box],
    show,
    dispose() {
      header.remove();
      box.remove();
    },
  };
}
