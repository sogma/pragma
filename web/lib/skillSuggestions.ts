// The chat composer's `/` list: the skills the assistant can read, narrowed by
// what follows the `/`. A pick writes `/name ` into the message, and the
// server reads each skill a message names that way into its turn, so a name
// typed by hand works the same: the list only spells it.
//
// It offers only what a turn would use. In a space nobody trusted none of
// its skills reaches the assistant, so a Trust space row stands in for their
// matches; the user's own skills are offered in any space, after the
// space's, unless the space has one of the same name.
//
// A skill row is highlighted as it appears, so Enter picks it. A notice row
// never is, so Enter on one still sends: a message may end in a `/`.

import type { SkillEntry, SkillsResponse } from "../../src/protocol/api.ts";
import { isReadableSkill, isShadowedUserSkill, skillNameProblem } from "../../src/protocol/skills.ts";
import { createSuggestionList, type SuggestionAnchor, type SuggestionRow } from "./suggestionList.ts";

export interface SkillSource {
  enabled?(): boolean;
  /** The space's skills and its trust; a read that fails offers nothing. */
  read(): Promise<SkillsResponse>;
  /** Asks whether to trust the space. Never rejects: what went wrong is the
   * source's to show. */
  trust(): Promise<void>;
}

const NONE = "No skills the assistant can use";

interface Offer {
  name: string;
  description?: string;
}

// Where the `/` the text before the caret ends in sits, and what follows it.
// It starts a word, or follows an opening parenthesis, as the server's
// reading of the message has it.
function openName(before: string): { start: number; typed: string } | undefined {
  const match = /(?<=^|[\s(])\/([\p{L}\p{Nd}-]*)$/u.exec(before);
  return match ? { start: match.index, typed: match[1] } : undefined;
}

// The skills whose names hold what's typed, case aside: those it begins
// first, each group in the order listed.
function matching(skills: readonly Offer[], typed: string): Offer[] {
  const query = typed.toLowerCase();
  const begins = skills.filter((skill) => skill.name.startsWith(query));
  return [...begins, ...skills.filter((skill) => !begins.includes(skill) && skill.name.includes(query))];
}

// Only a skill whose folder is a legal name can be named with `/`.
function usable(skills: readonly SkillEntry[]): Offer[] {
  return skills
    .filter((skill) => isReadableSkill(skill) && skillNameProblem(skill.folder) === undefined)
    .map(({ folder, description }) => ({ name: folder, description }));
}

function usableOwn(listed: SkillsResponse): Offer[] {
  return usable((listed.user ?? []).filter((skill) => !isShadowedUserSkill(skill, listed.skills)));
}

export function attachSkillSuggestions(
  field: HTMLTextAreaElement,
  source: SkillSource,
  anchor?: () => SuggestionAnchor,
): void {
  let known: SkillsResponse | undefined;
  let open: { start: number; typed: string } | undefined;
  let shown: SuggestionRow[] = [];
  // Every way the list goes away but a keystroke that matches nothing, which
  // only hides it: a read landing after one of these must not bring it back.
  const list = createSuggestionList(field, {
    id: "skill-suggestions",
    label: "Skills",
    className: "skill-suggestions",
    onClose: () => {
      open = undefined;
      shown = [];
    },
    anchor,
  });

  function refresh(): void {
    if (source.enabled?.() === false) {
      close();
      return;
    }
    const caret = field.selectionStart ?? field.value.length;
    const next = field.selectionEnd === caret ? openName(field.value.slice(0, caret)) : undefined;
    const fresh = next !== undefined && next.start !== open?.start;
    open = next;
    if (fresh) void read();
    draw();
  }

  async function read(): Promise<void> {
    try {
      known = await source.read();
    } catch {
      return;
    }
    if (open) draw();
  }

  function draw(): void {
    if (!open || source.enabled?.() === false) {
      list.close();
      return;
    }
    const space = known ? usable(known.skills) : [];
    const own = known ? usableOwn(known) : [];
    if (known && space.length + own.length === 0 && open.typed === "") {
      show([notice(NONE, close, "skill-suggestion-empty")], -1);
      return;
    }
    const trusted = known?.trusted === true;
    const rows = matching(trusted ? [...space, ...own] : own, open.typed).map(skillRow);
    const waiting = !trusted && matching(space, open.typed).length > 0;
    show(waiting ? [...rows, notice("Trust space to use its skills", trust)] : rows, rows.length > 0 ? 0 : -1);
  }

  function show(rows: SuggestionRow[], active: number): void {
    shown = rows;
    list.show(rows, active);
  }

  function skillRow(skill: Offer): SuggestionRow {
    return {
      fill: (row) => {
        const name = document.createElement("span");
        name.className = "skill-suggestion-name";
        name.textContent = `/${skill.name}`;
        row.append(name);
        if (!skill.description) return;
        const detail = document.createElement("span");
        detail.className = "context-menu-detail";
        detail.textContent = skill.description;
        row.append(detail);
      },
      pick: () => pick(skill.name),
    };
  }

  function notice(text: string, pick: () => void, className?: string): SuggestionRow {
    return {
      fill: (row) => {
        if (className) row.classList.add(className);
        row.textContent = text;
      },
      pick,
    };
  }

  // In place of the `/` and the whole word it begins, the caret after one
  // space, so `/rev|iew` never becomes `/review iew`.
  function pick(name: string): void {
    const start = open?.start;
    list.close();
    if (start === undefined) return;
    const caret = field.selectionStart ?? field.value.length;
    const end = caret + (/^[\p{L}\p{Nd}-]*/u.exec(field.value.slice(caret))?.[0].length ?? 0);
    const spaced = /^\s/.test(field.value.slice(end));
    field.setRangeText(`/${name}${spaced ? "" : " "}`, start, end, "end");
    if (spaced) field.setSelectionRange(field.selectionEnd + 1, field.selectionEnd + 1);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // Read again once answered: whatever was known said the space wasn't
  // trusted.
  function trust(): void {
    list.close();
    known = undefined;
    void source.trust().then(() => {
      field.focus();
      refresh();
    });
  }

  function close(): void {
    list.close();
  }

  field.addEventListener("input", refresh);
  field.addEventListener("blur", close);
  // Enter with nothing highlighted closes the list and goes on to send; Tab
  // goes on to move focus.
  field.addEventListener("keydown", (event) => {
    if (event.isComposing || !list.isOpen()) return;
    const count = shown.length;
    const active = list.active();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const down = event.key === "ArrowDown";
      list.highlight(active < 0 ? (down ? 0 : count - 1) : (active + (down ? 1 : -1) + count) % count);
    } else if (event.key === "Enter" || event.key === "Tab") {
      if (active < 0) return close();
      shown[active]?.pick();
    } else if (event.key === "Escape") {
      close();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
}
