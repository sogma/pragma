import { describe, expect, it } from "vitest";
import { createPassageSearch } from "../../src/server/passageSearch.ts";

function search(query: string, files: Record<string, string>, length?: number) {
  const search = createPassageSearch(query, length);
  for (const [path, text] of Object.entries(files)) search.add(path, text);
  return search.results();
}

describe("ranking passages", () => {
  it("scores by section frequency and length, including sections without matches and counting each query word once", () => {
    const files = { "long.md": "Green green petals\n\n## Sky\nBlue", "short.md": "Green" };
    const { matches } = search("green", files);
    expect(matches.map((hit) => hit.path)).toEqual(["short.md", "long.md"]);
    const weight = Math.log(1 + 1.5 / 2.5);
    expect(matches[0].score).toBeCloseTo((weight * 2.2) / (1 + 1.2 * (0.25 + 0.75 / 2)), 10);
    expect(matches[1].score).toBeCloseTo((weight * 4.4) / (2 + 1.2 * (0.25 + (0.75 * 3) / 2)), 10);
    expect(search("Green green GREEN unknown", files).matches).toEqual(matches);
  });

  it("ranks by the best non-overlapping section, with path and earlier line breaking ties", () => {
    const text = "---\nother: needle\n---\n# Title\n\n## First\nBetween\n### Repeat\nNeedle\n### Repeat\nNeedle";
    const { matches } = search("needle", { "z.md": text, "a.md": text });
    expect(matches.map(({ path, line, heading, anchor }) => ({ path, line, heading, anchor }))).toEqual([
      { path: "a.md", line: 8, heading: "Repeat", anchor: "repeat" },
      { path: "z.md", line: 8, heading: "Repeat", anchor: "repeat" },
    ]);
    expect(search("other", { "a.md": text }).matches).toEqual([]);
  });

  it("respects code fences and gives a document title without inventing a section anchor", () => {
    const text = "---\nkey: value\n---\n\n# My note\n\n~~~\n## Sample\nneedle\n~~~";
    const { matches } = search("needle", { "a.md": text });
    expect(matches[0]).toMatchObject({ heading: "My note", line: 5, passage: expect.stringContaining("needle") });
    expect(matches[0].anchor).toBeUndefined();
  });

  it("matches whole words including numbers, decimals, identifiers and non-English letters", () => {
    const files = { "a.md": "H6 0.45 E_G café 物理", "b.md": "H2 0 45 E G cafe" };
    for (const term of ["h6", "0.45", "e_g", "CAFÉ", "物理"]) {
      expect(search(term, files).matches.map((hit) => hit.path)).toEqual(["a.md"]);
    }
    expect(search("...", files)).toEqual({ matches: [], references: [] });
    expect(search("h", files).matches).toEqual([]);
  });

  it("keeps a short decision in full even when the best match is on its first line", () => {
    const text = "## Design\nOrchard set aside.\n\nReopen if the bridge is repaired.";
    expect(search("orchard", { "plan.md": text }, 60).matches[0].passage).toBe(
      "Orchard set aside. Reopen if the bridge is repaired.",
    );
  });

  it("keeps the decision and the distinctive match in a bounded excerpt", () => {
    const note = `## Design decision\nSet aside. Original proposal needs work.\n\n${"common ".repeat(100)}\nReopen when the bridge is ready.`;
    const hit = search("bridge common", { "a.md": note, "b.md": "common" }, 80).matches.find((h) => h.path === "a.md");
    expect(hit?.passage).toBe("Set aside. Original … Reopen when the bridge is ready.");
    expect(hit?.passage.length).toBeLessThanOrEqual(80);
  });

  it("shows a late match inside a single long paragraph and bounds headings", () => {
    const text = `## ${"x".repeat(400)}\n${"🙂 ".repeat(500)}first_frame 0.45 ${"🙂 ".repeat(500)}`;
    for (const term of ["first_frame", "0.45"]) {
      const [hit] = search(term, { "a.md": text }, 100).matches;
      expect(hit.passage).toContain(term);
      expect(hit.passage.isWellFormed()).toBe(true);
      expect(hit.passage.length).toBeLessThanOrEqual(100);
      expect(hit.heading?.length).toBeLessThanOrEqual(160);
      expect(hit.anchor).toBeUndefined();
    }
  });
});

describe("possible references", () => {
  const primary = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`notes/${i}.md`, "orchard"]));
  const log = (link: string) => `## Decision\nThe orchard plan was set aside.\n\n## Sources\n${link}`;

  it("adds at most two other matching notes by their own best passages even when links are elsewhere", () => {
    const { matches, references } = search("orchard", {
      ...primary,
      "log/c.md": log("[[/notes/0]]"),
      "log/b.md": log("[note](../notes/1.md#start)"),
      "log/a.md": log("[[/notes/0]]"),
      "log/no-match.md": "[[/notes/0]]",
      "log/closer.md": "orchard, planting trees",
    });
    expect(matches.map((hit) => hit.path)).toEqual(Object.keys(primary));
    expect(references).toMatchObject([
      { path: "log/a.md", heading: "Decision", linksTo: "notes/0.md", passage: "The orchard plan was set aside." },
      { path: "log/b.md", heading: "Decision", linksTo: "notes/1.md" },
    ]);
  });

  it("does not guess when a visible spelling is ambiguous, even if the other note scores nothing", () => {
    const files = { ...primary, "log.md": log("[[/notes/0]]") };
    expect(search("orchard", files).references).toHaveLength(1);
    expect(search("orchard", { ...files, "notes/0.MD": "x" }).references).toEqual([]);
  });
});
