import { postChatSuggestion } from "../core/apiClient.ts";
import { el } from "../lib/dom.ts";
import { rightSidebarHidden, type Setting } from "./settings.ts";

/** A prediction belongs to one empty composer. Typing even a single
 * character dismisses it, so deleting a draft never brings it back. */
export function wireChatSuggestion(
  form: HTMLFormElement,
  input: HTMLTextAreaElement,
  enabled: Setting<boolean>,
  noAttachments: () => boolean,
  keepScroll: (showHint: () => void) => void,
) {
  const placeholder = input.placeholder;
  const row = el("div", "chat-prompt");
  const hint = el("button", "chat-suggestion");
  const label = el("span");
  hint.type = "button";
  hint.hidden = true;
  hint.append(label);
  input.before(row);
  row.append(input, hint);

  let pending: AbortController | undefined;
  let offered: string | undefined;

  function available(): boolean {
    return (
      enabled.get() &&
      !rightSidebarHidden.get() &&
      !form.hidden &&
      !input.disabled &&
      input.value === "" &&
      noAttachments()
    );
  }

  function dismiss(): void {
    pending?.abort();
    pending = undefined;
    if (!offered) return;
    offered = undefined;
    input.placeholder = placeholder;
    input.removeAttribute("aria-description");
    hint.hidden = true;
    label.textContent = "";
  }

  async function request(thread: string, suggestionId: string): Promise<void> {
    dismiss();
    if (!available()) return;
    const controller = new AbortController();
    pending = controller;
    const text = await postChatSuggestion(thread, suggestionId, controller.signal).catch(() => undefined);
    if (controller.signal.aborted) return;
    pending = undefined;
    if (!text || !available()) return;
    keepScroll(() => {
      offered = text;
      input.placeholder = "";
      input.setAttribute("aria-description", `Tab inserts “${text}”. Escape dismisses it.`);
      label.textContent = text;
      hint.hidden = false;
    });
  }

  function accept(): void {
    const text = offered;
    dismiss();
    if (!text || !available()) return;
    input.setRangeText(text, 0, 0, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }

  hint.addEventListener("click", accept);
  input.addEventListener("keydown", (event) => {
    if (!offered || event.defaultPrevented || event.isComposing || !available()) return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
    } else if (event.key === "Tab" || event.key === "ArrowRight") {
      event.preventDefault();
      accept();
    }
  });
  input.addEventListener("input", dismiss);
  input.addEventListener("compositionstart", dismiss);
  input.addEventListener("paste", dismiss);
  form.addEventListener("drop", dismiss);
  enabled.subscribe((on) => {
    if (!on) dismiss();
  });
  rightSidebarHidden.subscribe((hidden) => {
    if (hidden) dismiss();
  });

  return { request, dismiss };
}
