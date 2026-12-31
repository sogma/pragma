// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { must } from "../../../web/lib/dom.ts";
import { node, setup } from "../support/nodeCards.ts";

const hits = [
  { source: "The house", translation: "La casa", match_score: 100 },
  { source: "The mouse", translation: "El ratón", match_score: 89 },
];

function inspectMatches(locked = false) {
  const { cards, graph, deps } = setup();
  deps.fileLocked = deps.locked = () => locked;
  const match = node("matchRows", { text: "The house", column: "source", limit: "2" });
  graph.nodes.push(match);
  const card = cards.build(match);
  document.body.append(card);
  const pins = [...card.querySelectorAll<HTMLButtonElement>(".flow-match-pin")];
  const show = (rows = hits, count = 9) => {
    const result = {
      rows: { type: "object", value: rows },
      top_row: { type: "object", value: rows[0] ?? {} },
      top_score: { type: "number", value: rows[0]?.match_score ?? 0 },
      count: { type: "number", value: count },
    } as const;
    cards.showRunResult({ outputs: new Map([[match.id, result]]), errors: new Map() });
  };
  return { card, pins, show, cards, match, deps };
}

describe("Match Rows output preview", () => {
  it("selects a match without changing the best row, its score or the total", () => {
    const { card, pins, show, cards, match, deps } = inspectMatches(true);
    expect(pins.map((pin) => pin.textContent)).toEqual(["rows", "top_row", "top_score", "count"]);
    show();
    pins[0].click();
    const preview = must(".flow-match-output");
    const tabs = preview.querySelectorAll<HTMLButtonElement>(".segmented-option");
    expect(must(".caption", preview).textContent).toContain("2 of 9 matches");
    const second = preview.querySelectorAll<HTMLButtonElement>(".match-output-item")[1];
    second.click();
    expect(second.getAttribute("aria-pressed")).toBe("true");
    expect(must(".flow-match-head", card).textContent).toContain("2 / 2");
    tabs[1].click();
    expect(preview.textContent).toContain("La casa");
    expect(preview.textContent).not.toContain("El ratón");
    tabs[2].click();
    expect(must(".match-output-number", preview).textContent).toBe("100");
    tabs[3].click();
    expect(must(".match-output-number", preview).textContent).toBe("9");
    expect(deps.persistGraph).not.toHaveBeenCalled();
    cards.forget(match.id);
    expect(preview.isConnected).toBe(false);
    card.remove();
  });

  it("reflects live updates in raw values and keeps the output label's pin menu", () => {
    const { card, pins, show, cards, match, deps } = inspectMatches();
    pins[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    expect(deps.menus.openPinMenu).toHaveBeenCalledOnce();
    pins[1].click();
    const preview = must(".flow-match-output");
    const format = must<HTMLButtonElement>('[aria-label="Show JSON"]', preview);
    expect(format.disabled).toBe(true);
    show();
    format.click();
    expect(JSON.parse(must("pre", preview).textContent)).toEqual(hits[0]);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    must<HTMLButtonElement>(".match-output-head button:last-child", preview).click();
    vi.unstubAllGlobals();
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(hits[0], null, 2));
    show([], 0);
    expect(must("pre", preview).textContent).toBe("{}");
    cards.emptyResults([match.id]);
    expect(format.disabled).toBe(true);
    expect(preview.querySelector("pre")).toBeNull();
    pins[1].click();
    expect(preview.isConnected).toBe(false);
    cards.forget(match.id);
    card.remove();
  });
});
