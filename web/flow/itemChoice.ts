import { placeholderPattern } from "../../src/protocol/datePlaceholders.ts";
import type { SelectItemRequest } from "../../src/protocol/flowExecutors.ts";
import { el } from "../lib/dom.ts";
import { renderMarkdownLabel } from "../markdownRender.ts";
import { wordDiff } from "./wordDiff.ts";

// Concurrent runs in Tools must never share a native radio group.
let choiceCount = 0;

function markdownChoices({ template, values, compare }: NonNullable<SelectItemRequest["markdown"]>) {
  // Parse once, with opaque slots so even a field named __title__ can't
  // become emphasis. Insert values only after the markup is complete.
  const slots: { key: string; raw: string }[] = [];
  const source = template.replace(placeholderPattern(), (raw, key, format) => {
    slots.push({ key: format === undefined ? key : "", raw });
    return `{{${slots.length - 1}}}`;
  });
  const fragment = renderMarkdownLabel(source);
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    let at = 0;
    for (const match of text.data.matchAll(/\{\{(\d+)\}\}/g)) {
      const slot = slots[Number(match[1])];
      if (!slot) continue;
      const field = el("span", "item-choice-value", slot.raw);
      field.dataset.field = slot.key;
      text.before(text.data.slice(at, match.index), field);
      at = match.index + match[0].length;
    }
    if (at) text.data = text.data.slice(at);
  }
  return (index: number) => {
    const copy = el("span", "item-choice-copy markdown");
    copy.dir = "auto";
    copy.append(fragment.cloneNode(true));
    const row = values[index];
    for (const field of copy.querySelectorAll<HTMLElement>(".item-choice-value")) {
      const key = field.dataset.field;
      if (!key || !Object.hasOwn(row, key)) continue;
      field.replaceChildren(compare?.field === key ? wordDiff(row[key], compare.text) : row[key]);
    }
    if (!copy.textContent.trim()) copy.textContent = `Item ${index + 1}`;
    return copy;
  };
}

function choiceCopy(option: string, index: number, comparison: SelectItemRequest["comparison"]) {
  const copy = el("span", "item-choice-copy");
  copy.dir = "auto";
  const title = el("strong");
  copy.append(title);
  let part = title;
  function append(text: string) {
    const lineBreak = part === title && /\r?\n/.exec(text);
    if (!lineBreak) return part.append(text);
    title.append(text.slice(0, lineBreak.index));
    part = el("span", undefined, text.slice(lineBreak.index + lineBreak[0].length));
    copy.append(part);
  }

  let at = 0;
  if (comparison) {
    for (const { from, to } of comparison.ranges[index]) {
      append(option.slice(at, from));
      part.append(wordDiff(option.slice(from, to), comparison.text));
      at = to;
    }
  }
  append(option.slice(at));
  if (!copy.textContent.trim()) title.textContent = `Item ${index + 1}`;
  return copy;
}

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
  const markdown = request.markdown && markdownChoices(request.markdown);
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
    label.append(radio, markdown ? markdown(index) : choiceCopy(option, index, request.comparison));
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
