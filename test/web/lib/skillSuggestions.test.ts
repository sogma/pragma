// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillEntry, SkillsResponse } from "../../../src/protocol/api.ts";
import { attachSkillSuggestions, type SkillSource } from "../../../web/lib/skillSuggestions.ts";

Element.prototype.scrollIntoView ??= () => {};

const skill = (folder: string, description?: string, more: Partial<SkillEntry> = {}): SkillEntry => ({
  folder,
  ...(description !== undefined && { description }),
  problems: [],
  private: false,
  files: [{ path: "SKILL.md" }],
  ...more,
});

const SKILLS: SkillEntry[] = [
  skill("review", "Reviews a draft for pacing."),
  skill("outline", "Outlines a story from its scenes."),
  skill("preview-notes"),
  skill("secret", "Kept back.", { private: true }),
  skill("loose", "No SKILL.md.", { files: [{ path: "notes.md" }] }),
  skill("Bad_Name", "Can't be named."),
];

function setup(listed: Partial<SkillsResponse> = {}) {
  const field = document.createElement("textarea");
  document.body.appendChild(field);
  field.focus();
  let response: SkillsResponse = { version: "1", trusted: true, skills: SKILLS, ...listed };
  const source = {
    read: vi.fn(async () => response),
    trust: vi.fn(async () => {
      response = { ...response, trusted: true };
    }),
  } satisfies SkillSource;
  const onInput = vi.fn();
  field.addEventListener("input", onInput);
  attachSkillSuggestions(field, source);
  return { field, source, onInput };
}

const rows = () => [...document.querySelectorAll<HTMLElement>(".skill-suggestions [role=option]")];
const names = () => rows().map((row) => row.querySelector(".skill-suggestion-name")?.textContent ?? row.textContent);
const highlighted = () => rows().findIndex((row) => row.classList.contains("highlighted"));

// Types `text` with the caret at `caret`, the end by default.
function type(field: HTMLTextAreaElement, text: string, caret = text.length): void {
  field.value = text;
  field.setSelectionRange(caret, caret);
  field.dispatchEvent(new Event("input"));
}

function press(field: HTMLTextAreaElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  field.dispatchEvent(event);
  return event;
}

async function shown(field: HTMLTextAreaElement, text: string, caret?: number): Promise<void> {
  type(field, text, caret);
  await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
}

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  document.body.replaceChildren();
});

describe("the `/` list", () => {
  it("lists the skills the assistant can read, each with its description, the first highlighted", async () => {
    const { field } = setup();
    await shown(field, "/");
    expect(names()).toEqual(["/review", "/outline", "/preview-notes"]);
    expect(rows()[0].querySelector(".context-menu-detail")?.textContent).toBe("Reviews a draft for pacing.");
    expect(rows()[2].querySelector(".context-menu-detail")).toBeNull();
    expect(highlighted()).toBe(0);
  });

  it("narrows to the names holding what's typed, case aside, those it begins first", async () => {
    const { field } = setup();
    await shown(field, "Read it, then /Rev");
    expect(names()).toEqual(["/review", "/preview-notes"]);
    type(field, "Read it, then /revx");
    expect(rows()).toEqual([]);
  });

  it("opens only for a `/` starting a word or following an opening parenthesis", async () => {
    const { field, source } = setup();
    type(field, "notes/re");
    type(field, "a/");
    expect(source.read).not.toHaveBeenCalled();
    await shown(field, "(/re");
    expect(names()).toEqual(["/review", "/preview-notes"]);
  });

  it("writes the pick as `/name ` over the whole word, the caret after the space", async () => {
    const { field, onInput } = setup();
    await shown(field, "Try /rev!", 7);
    expect(press(field, "Enter").defaultPrevented).toBe(true);
    expect(field.value).toBe("Try /review !");
    expect(field.selectionStart).toBe(12);
    expect(onInput).toHaveBeenCalled();
    expect(rows()).toEqual([]);

    await shown(field, "/re then", 3);
    press(field, "Tab");
    expect(field.value).toBe("/review then");
    expect(field.selectionStart).toBe(8);
  });

  it("moves the highlight round with the arrows and picks it with a click too", async () => {
    const { field } = setup();
    await shown(field, "/");
    press(field, "ArrowUp");
    expect(highlighted()).toBe(2);
    press(field, "ArrowDown");
    expect(highlighted()).toBe(0);
    press(field, "ArrowDown");
    rows()[highlighted()].click();
    expect(field.value).toBe("/outline ");
  });

  it("closes on Escape, keeping the key, and a read landing later leaves it closed", async () => {
    const { field, source } = setup();
    await shown(field, "/");
    expect(press(field, "Escape").defaultPrevented).toBe(true);
    expect(rows()).toEqual([]);

    let land: (listed: SkillsResponse) => void = () => {};
    source.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    type(field, "/");
    expect(names()).toEqual(["/review", "/outline", "/preview-notes"]);
    press(field, "Escape");
    land({ version: "1", trusted: true, skills: SKILLS });
    await Promise.resolve();
    expect(rows()).toEqual([]);
  });

  it("closes when the field loses focus", async () => {
    const { field } = setup();
    await shown(field, "/");
    field.dispatchEvent(new Event("blur"));
    expect(rows()).toEqual([]);
  });
});

describe("the `/` list in a space nobody trusted", () => {
  it("offers Trust space in place of the skills, leaving Enter to send", async () => {
    const { field } = setup({ trusted: false });
    await shown(field, "/re");
    expect(names()).toEqual(["Trust space to use its skills"]);
    expect(highlighted()).toBe(-1);
    expect(press(field, "Enter").defaultPrevented).toBe(false);
    expect(rows()).toEqual([]);
    type(field, "/nothing-like-it");
    await Promise.resolve();
    expect(rows()).toEqual([]);
  });

  it("asks for trust from the row, then lists the skills", async () => {
    const { field, source } = setup({ trusted: false });
    await shown(field, "/out");
    rows()[0].click();
    expect(source.trust).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(names()).toEqual(["/outline"]));
  });
});

describe("the `/` list with the user's own skills", () => {
  const own = [skill("voice", "Keeps a character's voice."), skill("review", "My own review.")];

  it("offers them after the space's, a name the space has only once", async () => {
    const { field } = setup({ user: own });
    await shown(field, "/");
    expect(names()).toEqual(["/review", "/outline", "/preview-notes", "/voice"]);
    expect(rows()[0].querySelector(".context-menu-detail")?.textContent).toBe("Reviews a draft for pacing.");
  });

  // They are the user's, so trust holds back only the space's.
  it("offers them in a space nobody trusted, Trust space after them for the space's", async () => {
    const { field } = setup({ trusted: false, user: own });
    await shown(field, "/v");
    expect(names()).toEqual(["/voice", "Trust space to use its skills"]);
    expect(highlighted()).toBe(0);
    type(field, "/voi");
    await vi.waitFor(() => expect(names()).toEqual(["/voice"]));
  });
});

describe("the `/` list with no skill to offer", () => {
  it("says so while nothing follows the `/`, and closes once a word does", async () => {
    const { field } = setup({ skills: [skill("secret", "Kept back.", { private: true })] });
    await shown(field, "/");
    expect(names()).toEqual(["No skills the assistant can use"]);
    expect(highlighted()).toBe(-1);
    type(field, "/usr");
    expect(rows()).toEqual([]);
  });
});
