// The add-tag input's suggestions: the space's tag vocabulary
// (docs/protocol.md's Tags) and the tags its documents carry, narrowed by
// what's typed, each tag with its color. A suggestion, never a rule: a tag
// the list doesn't hold is still added.

import { type TagDefinition, tagKey, unmarkedTagName } from "../../src/protocol/tags.ts";
import { normalizeHexColor } from "../../src/protocol/types.ts";
import { bindSuggestionInput, createSuggestionList, type SuggestionRow } from "./suggestionList.ts";

export interface TagSource {
  // The vocabulary as last read, drawn at once while `read` refreshes it:
  // the tags cell is rebuilt after every add, and a list that waited on each
  // read would blink.
  known(): readonly TagDefinition[];
  // Never rejects; a vocabulary that can't be read suggests nothing.
  read(): Promise<readonly TagDefinition[]>;
  // The tags documents carry that the vocabulary doesn't declare, as last
  // read, suggested beside the declared ones.
  used?(): readonly string[];
}

export interface TagSuggestionsSpec {
  source: TagSource;
  // Tags the item already has, which the list leaves out.
  applied: () => readonly string[];
  onPick: (name: string) => void;
}

export interface TagSuggestions {
  // The highlighted suggestion, which Enter adds in place of the typed text.
  highlighted(): string | undefined;
}

const LIST_ID = "tag-suggestions";

export function attachTagSuggestions(input: HTMLInputElement, spec: TagSuggestionsSpec): TagSuggestions {
  let matches: TagDefinition[] = [];
  const list = createSuggestionList(input, {
    id: LIST_ID,
    label: "Tags",
    className: "tag-suggestions",
    onClose: () => {
      matches = [];
    },
  });

  // Enter takes the first match unasked only when it begins with what's
  // typed: a new tag that sits inside a known one ("ink" in "thinking") must
  // still go in as typed.
  function filter(): number {
    const query = unmarkedTagName(input.value).toLowerCase();
    matches = rankTags(suggested(spec.source), query, spec.applied());
    return query && matches[0]?.name.toLowerCase().startsWith(query) ? 0 : -1;
  }

  function show(): void {
    const active = filter();
    list.show(matches.map(option), active);
  }

  function option(tag: TagDefinition): SuggestionRow {
    return {
      fill: (row) => {
        const swatch = document.createElement("span");
        swatch.className = "tag-suggestion-swatch";
        const color = normalizeHexColor(tag.color);
        if (color) swatch.style.setProperty("--swatch", color);
        const name = document.createElement("span");
        name.className = "tag-suggestion-name";
        name.textContent = tag.name;
        row.append(swatch, name);
      },
      pick: () => spec.onPick(tag.name),
    };
  }

  input.addEventListener("focus", () => {
    show();
    void spec.source.read().then(() => {
      if (list.isShowing() && input.isConnected) show();
    });
  });
  input.addEventListener("input", show);
  bindSuggestionInput(input, list, show, () => matches.length);

  return { highlighted: () => matches[list.active()]?.name };
}

/** The tags a source suggests: the declared ones, then those only in use. */
export function suggested(source: TagSource): TagDefinition[] {
  return [...source.known(), ...(source.used?.() ?? []).map((name) => ({ name, color: "" }))];
}

// What's typed matches anywhere in a name, case aside: names it begins
// first, then the rest, alphabetical within each. `skip` also drops a tag
// listed twice, in any case.
function rankTags(tags: readonly TagDefinition[], query: string, applied: readonly string[]): TagDefinition[] {
  const skip = new Set(applied.map(tagKey));
  const ranked: { tag: TagDefinition; rank: number }[] = [];
  for (const tag of tags) {
    const key = tagKey(tag.name);
    if (skip.has(key)) continue;
    skip.add(key);
    const at = tag.name.toLowerCase().indexOf(query);
    if (at !== -1) ranked.push({ tag, rank: at === 0 ? 0 : 1 });
  }
  return ranked.sort((a, b) => a.rank - b.rank || a.tag.name.localeCompare(b.tag.name)).map(({ tag }) => tag);
}
