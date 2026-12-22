// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryFile, HistoryVersion } from "../../../../web/core/apiClient.ts";

// jsdom has no scrollIntoView, which a revealed row calls.
Element.prototype.scrollIntoView ??= () => {};

const files: HistoryFile[] = [];
const versions = new Map<string, HistoryVersion[]>();

vi.mock("../../../../web/core/apiClient.ts", () => ({
  fetchHistoryFiles: vi.fn(async () => files),
  fetchHistoryVersions: vi.fn(async (path: string) => versions.get(path) ?? []),
}));

const { createHistorySection } = await import("../../../../web/view/sidebar/history.ts");
const { replacedBy } = await import("../../../../web/core/versionText.ts");

const NOW = new Date(2026, 10, 1, 15, 30).getTime();
const HOUR = 60 * 60 * 1000;

function section(exists: (path: string) => boolean = () => true) {
  const openVersion = vi.fn();
  const setCount = vi.fn();
  const history = createHistorySection({ exists, showExtensions: () => false, openVersion });
  history.showCountIn(setCount);
  const rows = () => [...history.body.querySelectorAll<HTMLElement>(".history-file > .node-label")];
  return { history, openVersion, setCount, rows };
}

describe("the History section", () => {
  beforeEach(() => {
    files.length = 0;
    versions.clear();
  });

  it("lists the files with versions, newest first, and counts them", async () => {
    files.push({ path: "notes/today.md", latest: NOW - HOUR }, { path: "draft.fountain", latest: NOW - 30 * HOUR });
    const { history, setCount, rows } = section();
    history.refresh();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((row) => row.querySelector(".node-name")?.textContent)).toEqual(["today", "draft"]);
    expect(rows()[0].querySelector(".history-folder")?.textContent).toBe("notes");
    expect(setCount).toHaveBeenLastCalledWith("2");
  });

  it("says when no versions are kept yet", async () => {
    const { history, setCount } = section();
    history.refresh();
    await vi.waitFor(() =>
      expect(history.body.querySelector(".stack-section-message")?.textContent).toBe("No earlier versions yet."),
    );
    expect(setCount).toHaveBeenLastCalledWith("");
  });

  it("opens a file to its versions, each opening beside it", async () => {
    files.push({ path: "a.md", latest: NOW });
    const edited: HistoryVersion = { id: "v2", time: NOW, source: "edit" };
    const flowed: HistoryVersion = { id: "v1", time: NOW - HOUR, source: "flow", sourceRef: "flows/tidy.flow.html" };
    versions.set("a.md", [edited, flowed]);
    const { history, openVersion, rows } = section();
    history.refresh();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));

    rows()[0].click();
    const versionRows = () => [...history.body.querySelectorAll<HTMLElement>(".history-version > .node-label")];
    await vi.waitFor(() => expect(versionRows()).toHaveLength(2));
    expect(versionRows().map((row) => row.querySelector(".history-source")?.textContent)).toEqual([
      "You",
      "Flow: tidy",
    ]);
    versionRows()[1].click();
    expect(openVersion).toHaveBeenCalledWith("a.md", flowed);

    rows()[0].click();
    expect(versionRows()).toHaveLength(0);
  });

  it("reveals a file read afresh, its changes open and its row flashed", async () => {
    files.push({ path: "a.md", latest: NOW });
    const { history, rows } = section();
    history.refresh();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    // A save since the last read kept the second file's first version.
    files.unshift({ path: "notes/b.md", latest: NOW + HOUR });
    versions.set("notes/b.md", [{ id: "v1", time: NOW + HOUR, source: "assistant" }]);

    await history.reveal("notes/b.md");
    const row = rows()[0];
    expect(row.dataset.path).toBe("notes/b.md");
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(row.classList.contains("flash")).toBe(true);
    expect([...history.body.querySelectorAll(".history-source")].map((source) => source.textContent)).toEqual([
      "Assistant",
    ]);
  });

  it("says a revealed file has no versions in its row's place", async () => {
    files.push({ path: "a.md", latest: NOW });
    const { history, rows } = section();
    await history.reveal("plans/new.md");
    const message = history.body.querySelector<HTMLElement>(".stack-section-message");
    expect(message?.textContent).toBe("No earlier versions of new yet.");
    expect(message?.hidden).toBe(false);
    expect(message?.classList.contains("flash")).toBe(true);
    expect(rows()).toHaveLength(1);
  });

  it("draws only its latest read, so an earlier one landing late can't redraw over a reveal", async () => {
    const { fetchHistoryFiles } = await import("../../../../web/core/apiClient.ts");
    let land: (files: HistoryFile[]) => void = () => undefined;
    vi.mocked(fetchHistoryFiles).mockImplementationOnce(() => new Promise((resolve) => (land = resolve)));
    files.push({ path: "a.md", latest: NOW });
    const { history, rows } = section();
    history.refresh();
    await history.reveal("a.md");
    const revealed = rows()[0];
    expect(revealed.classList.contains("flash")).toBe(true);

    land([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rows()[0]).toBe(revealed);
  });

  it("marks a file the space no longer holds as deleted", async () => {
    files.push({ path: "gone.md", latest: NOW });
    const { history, rows } = section((path) => path !== "gone.md");
    history.refresh();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].closest(".history-file")?.classList.contains("gone")).toBe(true);
    expect(rows()[0].dataset.tooltip).toBe("gone.md, deleted");
  });

  // As a skill's tab names its file: SKILL.md by its skill, any other file
  // by its own name under the skill's.
  it("names a skill's files as their tabs do, and one it can't find as deleted", async () => {
    files.push(
      { path: ".agents/skills/review/SKILL.md", latest: NOW },
      { path: ".agents/skills/review/refs/style.md", latest: NOW - HOUR },
    );
    const { history, rows } = section((path) => !path.endsWith("style.md"));
    history.refresh();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const shown = rows().map((row) => ({
      name: row.querySelector(".node-name")?.textContent,
      folder: row.querySelector(".history-folder")?.textContent,
      icon: row.querySelector<HTMLElement>("[data-entry-icon]")?.dataset.entryIcon,
    }));
    expect(shown).toEqual([
      { name: "review", folder: undefined, icon: "skill" },
      { name: "style", folder: "review", icon: "markdown" },
    ]);
    expect(rows()[1].dataset.tooltip).toBe(".agents/skills/review/refs/style.md, deleted");

    await history.reveal(".agents/skills/critique/SKILL.md");
    expect(history.body.querySelector(".stack-section-message")?.textContent).toBe(
      "No earlier versions of critique yet.",
    );
  });
});

describe("how History names a writer", () => {
  it("names who made each change", () => {
    const named = (source: HistoryVersion["source"]) => replacedBy({ id: "x", time: 0, source });
    expect(
      ["edit", "assistant", "links", "published", "restored", "outside"].map((source) => named(source as never)),
    ).toEqual(["You", "Assistant", "Links updated", "Published", "Restored", "Changed outside Pragma"]);
  });

  it("says when a stored entry names a writer it doesn't know", () => {
    expect(replacedBy({ id: "x", time: 0, source: "someone" as never })).toBe("Unknown");
  });
});
