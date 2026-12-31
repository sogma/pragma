import type { SelectItemRequest } from "../../src/protocol/flowExecutors.ts";
import { el } from "../lib/dom.ts";

// Concurrent runs in Tools must never share a native radio group.
let choiceCount = 0;

/** Resolves with the position from 1, or 0 for Skip. Leaving the row
 * aborts the prompt without answering it. */
export async function chooseItem(host: HTMLElement, request: SelectItemRequest, signal: AbortSignal): Promise<number> {
  signal.throwIfAborted();
  if (request.options.length === 0) return 0;

  const box = el("div", "flow-item-choice");
  const heading = el("strong", "item-choice-prompt", request.prompt);
  heading.id = `item-choice-${++choiceCount}`;
  const list = el("div", "item-choice-options");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-labelledby", heading.id);
  const buttons = el("div", "item-choice-actions");
  const apply = el("button", "btn primary", "Use selection");
  apply.type = "button";
  apply.disabled = true;

  let selected = 0;
  const radios = request.options.map((option, index) => {
    const label = el("label", "card item-choice-option");
    const radio = el("input");
    radio.type = "radio";
    radio.name = heading.id;
    radio.addEventListener("change", () => {
      selected = index + 1;
      apply.disabled = false;
      label.scrollIntoView?.({ block: "nearest" });
    });
    const [first, ...rest] = option.trim() ? option.split(/\r?\n/) : [`Item ${index + 1}`];
    const copy = el("span", "item-choice-copy");
    copy.dir = "auto";
    copy.append(el("strong", undefined, first));
    if (rest.length) copy.append(el("span", undefined, rest.join("\n")));
    label.append(radio, copy);
    if (index < 9) {
      const key = el("kbd", "caption", String(index + 1));
      key.setAttribute("aria-hidden", "true");
      label.append(key);
    }
    list.append(label);
    return radio;
  });

  list.addEventListener("keydown", (event) => {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const radio = radios[Number(event.key) - 1];
    if (!radio && event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (radio) {
      radio.focus();
      radio.click();
    } else apply.click();
  });

  return new Promise<number>((resolve, reject) => {
    const abort = () => {
      box.remove();
      reject(signal.reason);
    };
    const answer = (index: number) => {
      signal.removeEventListener("abort", abort);
      box.remove();
      resolve(index);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (request.allowSkip) {
      const skip = el("button", "btn", "Skip");
      skip.type = "button";
      skip.addEventListener("click", () => answer(0));
      buttons.append(skip);
    }
    apply.addEventListener("click", () => answer(selected));
    buttons.append(apply);
    box.append(heading, list, buttons);
    host.append(box);
  });
}
