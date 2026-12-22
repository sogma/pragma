// The box a Prompt's card shows in place of its own while a prompt is wired
// into it: the text that arrived, each media mention drawn as its file.
//
// An editor rather than drawn text, so a selection copies `@image_1` where a
// chip stands, not the file's name. It stays editable to the browser and
// refuses edits itself: a graph shortcut leaves only a field that takes
// typing alone, and on any other, Copy and Delete would act on the node.
import { EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, placeholder, WidgetType } from "@codemirror/view";
import { minimalSetup } from "codemirror";
import type { PromptValue } from "../../src/protocol/flowExecutors.ts";
import { selectedTextMark } from "../lib/selection.ts";
import { createCopyHeader } from "./controls.ts";
import { type PromptChip, promptChips } from "./promptImages.ts";

export interface ReceivedPrompt {
  // The Copy button's row and the box under it, for the card to place.
  parts: readonly HTMLElement[];
  // Undefined until a run or a refresh brings one. Never written to the node.
  show(prompt: PromptValue | undefined): void;
  dispose(): void;
}

class MediaChip extends WidgetType {
  constructor(readonly chip: PromptChip) {
    super();
  }

  eq(other: MediaChip): boolean {
    return other.chip === this.chip;
  }

  toDOM(): HTMLElement {
    return this.chip.draw();
  }
}

const box: Extension = [
  minimalSetup,
  EditorView.lineWrapping,
  EditorState.readOnly.of(true),
  selectedTextMark,
  EditorView.contentAttributes.of({ "aria-label": "Received prompt", "aria-readonly": "true" }),
  EditorView.editorAttributes.of({ class: "form-input flow-node-textbox-area flow-prompt-received nodrag" }),
];

export function createReceivedPrompt(openFile: (path: string) => void): ReceivedPrompt {
  let received = "";
  const header = createCopyHeader(() => received);
  const view = new EditorView();

  function show(prompt: PromptValue | undefined): void {
    received = prompt?.text ?? "";
    const chips = prompt ? promptChips(prompt, openFile) : [];
    const drawn = Decoration.set(
      chips.map((chip) => Decoration.replace({ widget: new MediaChip(chip) }).range(chip.start, chip.end)),
    );
    view.setState(
      EditorState.create({
        doc: received.trim() ? received : "",
        extensions: [
          box,
          placeholder(prompt ? "The prompt has no text" : "Run the flow to see the prompt"),
          EditorView.decorations.of(drawn),
          EditorView.atomicRanges.of(() => drawn),
        ],
      }),
    );
  }

  show(undefined);
  return {
    parts: [header, view.dom],
    show,
    dispose() {
      header.remove();
      view.destroy();
    },
  };
}
