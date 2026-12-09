// The `@` list in the copilot's prompt: the regions selected on the pictures
// going with the turn, each by its mention, with the part of its picture it
// holds. A pick writes `@<mention>` and a space in place of what was typed.
import type { RegionBox } from "../../src/protocol/pictureRegions.ts";
import { createSuggestionList, type SuggestionAnchor, type SuggestionRow } from "./suggestionList.ts";

/** A region the prompt can name. */
export interface RegionOffer {
  /** Its mention, without the @. */
  mention: string;
  /** Its picture's address and name. */
  url: string;
  name: string;
  box: RegionBox;
}

// The `@` the text before the caret ends in, and the word typed after it. An
// @ inside a word, as in an address, opens nothing.
function openMention(before: string): { start: number; typed: string } | undefined {
  const match = /(?<![\w@])@(\w*)$/.exec(before);
  return match ? { start: match.index, typed: match[1].toLowerCase() } : undefined;
}

// Its picture cut to the region, as a background sized and placed so the
// region fills the box.
function thumbnail(offer: RegionOffer): HTMLElement {
  const [x, y, width, height] = offer.box;
  const thumb = document.createElement("span");
  thumb.className = "region-suggestion-thumb";
  thumb.style.backgroundImage = `url(${JSON.stringify(offer.url)})`;
  thumb.style.backgroundSize = `${100 / width}% ${100 / height}%`;
  const at = (start: number, span: number) => (span >= 1 ? 0 : (start / (1 - span)) * 100);
  thumb.style.backgroundPosition = `${at(x, width)}% ${at(y, height)}%`;
  return thumb;
}

export function attachRegionSuggestions(
  field: HTMLTextAreaElement,
  offers: () => readonly RegionOffer[],
  anchor?: () => SuggestionAnchor,
): void {
  let open: { start: number; typed: string } | undefined;
  let shown: SuggestionRow[] = [];
  const list = createSuggestionList(field, {
    id: "region-suggestions",
    label: "Regions",
    className: "region-suggestions",
    onClose: () => {
      open = undefined;
      shown = [];
    },
    anchor,
  });

  function refresh(): void {
    const caret = field.selectionStart ?? field.value.length;
    open = field.selectionEnd === caret ? openMention(field.value.slice(0, caret)) : undefined;
    const typed = open?.typed ?? "";
    const matches = open ? offers().filter((offer) => offer.mention.includes(typed)) : [];
    if (matches.length === 0) {
      if (list.isShowing()) list.close();
      return;
    }
    const begins = (offer: RegionOffer) => (offer.mention.startsWith(typed) ? 0 : 1);
    shown = [...matches].sort((a, b) => begins(a) - begins(b)).map(row);
    list.show(shown, 0);
  }

  function row(offer: RegionOffer): SuggestionRow {
    return {
      fill: (element) => {
        const mention = document.createElement("span");
        mention.className = "region-suggestion-mention";
        mention.textContent = `@${offer.mention}`;
        const detail = document.createElement("span");
        detail.className = "context-menu-detail";
        detail.textContent = offer.name;
        element.append(thumbnail(offer), mention, detail);
      },
      pick: () => pick(offer.mention),
    };
  }

  // In place of the `@` and the whole word it begins, the caret after one
  // space, so `@re|d` never becomes `@red_car d`.
  function pick(mention: string): void {
    const start = open?.start;
    list.close();
    if (start === undefined) return;
    const caret = field.selectionStart ?? field.value.length;
    const end = caret + (/^\w*/.exec(field.value.slice(caret))?.[0].length ?? 0);
    const spaced = /^\s/.test(field.value.slice(end));
    field.setRangeText(`@${mention}${spaced ? "" : " "}`, start, end, "end");
    if (spaced) field.setSelectionRange(field.selectionEnd + 1, field.selectionEnd + 1);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  field.addEventListener("input", refresh);
  field.addEventListener("blur", () => list.close());
  field.addEventListener("keydown", (event) => {
    if (event.isComposing || !list.isOpen()) return;
    const count = shown.length;
    const active = list.active();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const down = event.key === "ArrowDown";
      list.highlight(active < 0 ? (down ? 0 : count - 1) : (active + (down ? 1 : -1) + count) % count);
    } else if (event.key === "Enter" || event.key === "Tab") {
      shown[Math.max(0, active)]?.pick();
    } else if (event.key === "Escape") {
      list.close();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
}
