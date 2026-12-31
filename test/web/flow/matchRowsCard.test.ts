// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { readClock } from "../../../src/protocol/datePlaceholders.ts";
import type { MatchRow } from "../../../src/protocol/matchRowsNode.ts";
import { createMatchRowsCard } from "../../../web/flow/matchRowsCard.ts";
import type { NodeRunOutcome } from "../../../web/flow/nodeCard.ts";
import { must } from "../../../web/lib/dom.ts";
import { node, setup } from "../support/nodeCards.ts";

const matches = [
  { source: "Rooms from $95", translation: "Habitaciones desde $95", match_score: 86 },
  { source: "Rooms from $115", translation: "Habitaciones desde $115", match_score: 80 },
];

function outputs(rows: MatchRow[]) {
  return {
    rows: { type: "object", value: rows },
    top_row: { type: "object", value: rows[0] ?? {} },
    top_score: { type: "number", value: rows[0]?.match_score ?? 0 },
    count: { type: "number", value: rows.length },
  } as const;
}

describe("Match Rows preview", () => {
  it("compares against the typed date as it was when the run began", () => {
    const { cards, graph } = setup();
    const match = node("matchRows", { column: "source", text: "Rates in {{$date:%Y}}" });
    graph.nodes.push(match);
    const preview = must(".flow-match-preview", cards.build(match));
    const rows = [{ source: "Rates in 2024", match_score: 92 }];
    cards.showRunResult({
      outputs: new Map([[match.id, outputs(rows)]]),
      errors: new Map(),
      clock: readClock(new Date(2025, 0, 1)),
    });
    expect(must("ins", preview).textContent).toBe("2025");
  });

  it("pages through the returned rows on a locked graph, copying the displayed translation", () => {
    const { cards, deps, graph } = setup();
    deps.fileLocked = () => true;
    const match = node("matchRows", { column: "source", text: "  Rooms from $80 " });
    graph.nodes.push(match);
    const preview = must<HTMLElement>(".flow-match-preview", cards.build(match));
    expect(preview.hidden).toBe(true);
    expect(cards.refreshes(match.id)).toBe(true);
    cards.showRunResult({ outputs: new Map([[match.id, outputs(matches)]]), errors: new Map() });
    expect(preview.hidden).toBe(false);
    const previous = must<HTMLButtonElement>('[aria-label="Previous match"]', preview);
    const next = must<HTMLButtonElement>('[aria-label="Next match"]', preview);
    const header = () => [...must(".flow-match-head", preview).children].map((child) => child.textContent);
    expect(header()).toEqual(["Best match", "1 / 2", "86%"]);
    expect(previous.disabled).toBe(true);
    expect(must("del", preview).textContent).toBe("95");
    expect(must("ins", preview).textContent).toBe("80");
    expect(must(".flow-config-label", preview).textContent).toBe("Stored translation");
    next.click();
    expect(next.disabled).toBe(true);
    expect(header()).toEqual(["Match", "2 / 2", "80%"]);
    expect(must("del", preview).textContent).toBe("115");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    must<HTMLButtonElement>('[aria-label="Copy stored value"]', preview).click();
    vi.unstubAllGlobals();
    expect(writeText).toHaveBeenCalledWith(matches[1].translation);
    previous.click();
    expect(must("del", preview).textContent).toBe("95");
    expect(deps.persistGraph).not.toHaveBeenCalled();
    expect(deps.onLayoutChange).toHaveBeenCalledWith(match.id);
    cards.forget(match.id);
    expect(cards.refreshes(match.id)).toBe(false);
  });

  it("uses wired text and column, and clears stale matches on errors, skipped nodes and resets", () => {
    const match = node("matchRows", { column: "translation", text: "unused" });
    const { cards, graph } = setup(
      ["column", "text"].map((key) => ({
        id: key,
        source: key,
        sourcePort: "text",
        target: match.id,
        targetPort: key,
      })),
    );
    graph.nodes.push(match);
    const preview = must<HTMLElement>(".flow-match-preview", cards.build(match));
    cards.syncWiring(match);
    function run(text: string, rows: MatchRow[]) {
      const results: NodeRunOutcome["outputs"] = new Map([[match.id, outputs(rows)]]);
      results.set("column", { text: { type: "text", value: "source" } });
      results.set("text", { text: { type: "text", value: text } });
      cards.showRunResult({ outputs: results, errors: new Map() });
    }
    run("Rooms from $65", matches);
    expect(must("ins", preview).textContent).toBe("65");
    expect(must("del", preview).textContent).toBe("95");
    run("", []);
    expect(preview.textContent).toBe("Enter text to match");
    run("Other", []);
    expect(preview.textContent).toBe("No matches");
    cards.showRunResult({ outputs: new Map(), errors: new Map([[match.id, "Missing column"]]) });
    expect(preview.hidden).toBe(true);
    run("Rooms from $70", matches);
    cards.showRunResult({ outputs: new Map(), errors: new Map(), skipped: new Map([[match.id, "text"]]) });
    expect(preview.hidden).toBe(true);
    run("Rooms from $75", matches);
    cards.emptyResults([match.id]);
    expect(preview.hidden).toBe(true);
  });

  it("keeps the top pins stable during browsing and resets the selection for each result", () => {
    const card = createMatchRowsCard(node("matchRows", { column: "source", text: "Rooms from $80" }), vi.fn());
    const changes: number[] = [];
    const subscription = card.onChange(() => changes.push(card.index()));
    card.show(outputs(matches));
    card.select(1);
    expect(card.outputs()?.top_row).toEqual({ type: "object", value: matches[0] });
    expect(card.outputs()?.top_score).toEqual({ type: "number", value: matches[0].match_score });
    card.show(outputs([]));
    subscription.dispose();
    card.show(undefined);
    expect(changes).toEqual([0, 0, 1, 0]);
    expect(card.outputs()).toBeUndefined();
    expect(card.rows()).toEqual([]);
  });

  it("shows plain text and the first other scalar field when available", () => {
    const card = createMatchRowsCard(node("matchRows", { column: "title", text: "<i>Hello</i>" }), vi.fn());
    const row = { title: "<i>Hello</i>", metadata: {}, match_score: 100 };
    card.show(outputs([{ ...row, list_price: 0 }]));
    expect(must<HTMLElement>(".flow-match-pager", card.el).hidden).toBe(true);
    expect(must(".flow-match-text", card.el).textContent).toBe(row.title);
    expect(card.el.querySelector("i, del, ins")).toBeNull();
    expect(must(".flow-config-label", card.el).textContent).toBe("Stored list price");
    expect(must(".flow-match-field + div", card.el).textContent).toBe("0");
    card.show(outputs([row]));
    expect(must<HTMLElement>(".flow-match-field", card.el).hidden).toBe(true);
  });
});
