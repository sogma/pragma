// @vitest-environment jsdom
import {
  autocompletion,
  selectedCompletionIndex,
  setSelectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { completionFollowsPointer } from "../../../web/lib/completionPointer.ts";
import { polyfillRangeRects } from "../support/codemirrorJsdom.ts";

polyfillRangeRects();

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
});

async function openList(): Promise<HTMLElement[]> {
  const options = ["ann", "bob", "cat"].map((label) => ({ label }));
  const state = EditorState.create({
    extensions: [autocompletion({ override: [() => ({ from: 0, options })] }), completionFollowsPointer],
  });
  const editor = new EditorView({ state, parent: document.body });
  Object.defineProperty(editor, "hasFocus", { get: () => true });
  view = editor;
  startCompletion(editor);
  const rows = () => [...editor.dom.querySelectorAll<HTMLElement>(".cm-tooltip-autocomplete li")];
  await vi.waitFor(() => expect(rows()).toHaveLength(3));
  return rows();
}

const pointAt = (option: HTMLElement, y: number) =>
  option.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: y }));

describe("the completion list under the pointer", () => {
  it("moves the highlight to the option a moving pointer is on", async () => {
    const options = await openList();
    const editor = view as EditorView;
    expect(selectedCompletionIndex(editor.state)).toBe(0);
    pointAt(options[2], 30);
    expect(selectedCompletionIndex(editor.state)).toBe(2);
    expect(options[2].hasAttribute("aria-selected")).toBe(true);
    expect(options[0].hasAttribute("aria-selected")).toBe(false);
  });

  it("leaves the keys' option where they put it while the pointer stays still", async () => {
    const options = await openList();
    const editor = view as EditorView;
    pointAt(options[1], 20);
    editor.dispatch({ effects: setSelectedCompletion(2) });
    pointAt(options[0], 20);
    expect(selectedCompletionIndex(editor.state)).toBe(2);
  });
});
