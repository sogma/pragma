// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ProposedFileEdit } from "../../../../src/protocol/api.ts";
import { metadataText } from "../../../../src/protocol/metadata.ts";
import { parseTableFile } from "../../../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../../../src/protocol/tableHtml.ts";
import type { TableFile, TableLayout, TableRow } from "../../../../src/protocol/types.ts";
import type { FileResponse, TableFileResponse } from "../../../../web/core/apiClient.ts";
import { createDialogService } from "../../../../web/services/dialog.ts";
import type { EditorPane } from "../../../../web/services/editorPanes.ts";
import { createFormats } from "../../../../web/services/formats.ts";
import { MEDIA_MENU } from "../../../../web/services/videoMenu.ts";
import { createTablePane, isTablePane, tablePane } from "../../../../web/view/panes/tablePane.ts";
import { polyfillRangeRects } from "../../support/codemirrorJsdom.ts";
import { memoryCardModes, memorySetting, memoryViews } from "../../support/editorLayout.ts";
import { testMetadataProperties } from "../../support/metadataProperties.ts";
import { testPreviewSources } from "../../support/previewSources.ts";
import { listSpace, unlistSpace } from "../../support/spaceListing.ts";
import { testContextMenu } from "../../support/testContextMenu.ts";

// Find measures its matches, which jsdom's Range can't.
polyfillRangeRects();

// A row's card lays its tiles on a grid that measures itself.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function file(overrides: Partial<TableFileResponse> = {}): TableFileResponse {
  return {
    kind: "table",
    path: "models.table.html",
    revision: "rev-1",
    id: "tbl_1",
    version: "1.0",
    name: "Models",
    columns: [{ id: "value", label: "Model", type: "text" }],
    rows: [{ values: { value: "one" } }],
    ...overrides,
  } as TableFileResponse;
}

function setup(loaded: FileResponse = file(), held = memoryViews()) {
  const loadFile = vi.fn(async (_path: string): Promise<FileResponse> => loaded);
  const toolkitsRead = vi.fn();
  const tableTools = memorySetting(false);
  const tableToolsExtra = memorySetting(0);
  const runToolkit = vi.fn();
  const onRendered = vi.fn();
  const scheduleSave =
    vi.fn<(path: string, content: string, onWritten?: () => void, source?: { source: string }) => void>();
  const announce = vi.fn<(text: string) => void>();
  const saveLayout = vi.fn<(path: string, layout: TableLayout) => Promise<void>>(async () => {});
  const openPath = vi.fn<(path: string) => void>();
  // Its right-click listener goes with the test, so none left by an earlier
  // test answers a later one's right-click.
  const contextMenu = testContextMenu();
  onTestFinished(() => contextMenu.dispose());
  let reading = false;
  const cardModes = memoryCardModes();
  const reportReadout = vi.fn<(text: string) => void>();
  const noteRevision = vi.fn<(path: string, revision: string) => void>();
  const pendingContent = vi.fn<(path: string) => string | undefined>(() => undefined);
  const pane = createTablePane({
    loadFile,
    noteRevision,
    pendingContent,
    dialog: createDialogService(),
    contextMenu,
    isReadingView: () => reading,
    canLeaveReadingView: () => true,
    cardModes,
    scheduleSave,
    onRendered,
    openPath,
    reloadPath: vi.fn(),
    previewSources: testPreviewSources(held),
    formats: createFormats(),
    metadataProperties: testMetadataProperties(),
    saveLayout,
    toolkitsRead,
    tableTools,
    tableToolsExtra,
    runToolkit,
    announce,
    reportReadout,
  });
  document.body.append(pane.element);
  const setReadingView = (on: boolean) => {
    reading = on;
    pane.refresh?.();
  };
  return {
    pane,
    announce,
    reportReadout,
    loadFile,
    noteRevision,
    pendingContent,
    onRendered,
    scheduleSave,
    saveLayout,
    openPath,
    contextMenu,
    setReadingView,
    toolkitsRead,
    tableTools,
    tableToolsExtra,
    runToolkit,
    cardModes,
  };
}

const current = { isCurrent: () => true };
const DESCRIPTION = { key: "description", values: ["Local models"] };
const CREATED = { key: "created", values: ["2026-01-02"] };

describe("tablePane", () => {
  it("describes a table pane", () => {
    expect(tablePane(setup().pane as never).kind).toBe("table");
  });

  it("loads the tab's file and renders it into the box it scrolls in, inside the pane's own", async () => {
    const { pane, loadFile, onRendered } = setup();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);

    expect(loadFile).toHaveBeenCalledWith("models.table.html");
    const scroller = pane.element.querySelector(".editor-table") as HTMLElement;
    expect(pane.element.classList.contains("editor-table-pane")).toBe(true);
    expect(scroller.querySelector("table")).not.toBeNull();
    expect(pane.title()).toBe("Models");
    expect(pane.titleHost?.()).toBe(scroller);
    expect(onRendered).toHaveBeenCalled();
  });

  it("uses a prefetched file without loading", async () => {
    const { pane, loadFile } = setup();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current, file({ name: "Prefetched" }));

    expect(loadFile).not.toHaveBeenCalled();
    expect(pane.title()).toBe("Prefetched");
  });

  it("renders nothing when the open went stale while loading", async () => {
    const { pane } = setup();
    await pane.setInput({ kind: "table", path: "models.table.html" }, { isCurrent: () => false });

    expect(pane.element.querySelector("table")).toBeNull();
    expect(pane.title()).toBeUndefined();
  });

  it("refuses a file of another kind", async () => {
    const { pane } = setup({
      kind: "text",
      path: "x.md",
      revision: "rev-1",
      content: "",
      documentType: "note",
      toolkits: [],
      classLinks: [],
      fields: [],
    });
    await expect(pane.setInput({ kind: "table", path: "x.md" }, current)).rejects.toThrow(/not a table/);
  });

  it("puts all of the table's metadata in its Properties-tab section, and nothing of it in Info", async () => {
    const { pane } = setup(file({ metadata: [DESCRIPTION, CREATED] }));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);

    expect(pane.element.querySelector(".property-editor")).toBeNull();
    expect(pane.inspector?.hidden).toBe(true);
    const rows = [...(pane.properties?.querySelectorAll<HTMLElement>(".property-editor-row") ?? [])];
    expect(rows.map((row) => row.dataset.key)).toEqual(["description", "created"]);
  });

  it("edits the description there, saving it with the table, and shows its dates read-only", async () => {
    const { pane, scheduleSave } = setup(file({ metadata: [DESCRIPTION, CREATED] }));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(pane.properties?.querySelector('[data-key="created"] textarea, [data-key="created"] input')).toBeNull();
    expect(pane.properties?.querySelector('[data-key="created"]')?.textContent).toContain("2026-01-02");
    const field = pane.properties?.querySelector<HTMLTextAreaElement>('[data-key="description"] textarea');
    if (!field) throw new Error("no description field");
    expect(field.value).toBe("Local models");

    field.value = "Every model on this machine.";
    field.dispatchEvent(new Event("input"));

    const saved = parseTableFile(scheduleSave.mock.calls.at(-1)?.[1] ?? "");
    expect(metadataText(saved?.metadata, "description")).toBe("Every model on this machine.");
    expect(metadataText(saved?.metadata, "created")).toBe("2026-01-02");
    expect(metadataText(saved?.metadata, "modified")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(saved?.rows).toEqual([{ values: { value: "one" } }]);
  });

  it.each([
    ["America/Los_Angeles", "2026-12-26T02:10:00Z", "2026-12-25"],
    ["Asia/Tokyo", "2026-12-25T23:00:00Z", "2026-12-26"],
  ])("dates a save by the day in %s, not in UTC", async (zone, now, day) => {
    vi.stubEnv("TZ", zone);
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });
    const { pane, scheduleSave } = setup(file({ metadata: [DESCRIPTION] }));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    const field = pane.properties?.querySelector<HTMLTextAreaElement>('[data-key="description"] textarea');
    if (!field) throw new Error("no description field");
    field.value = "Every model on this machine.";
    field.dispatchEvent(new Event("input"));

    const saved = parseTableFile(scheduleSave.mock.calls.at(-1)?.[1] ?? "");
    expect(metadataText(saved?.metadata, "created")).toBe(day);
    expect(metadataText(saved?.metadata, "modified")).toBe(day);
  });

  it("saves an edit to any other key with the table, every key in its place", async () => {
    const tags = { key: "tags", values: ["studio"] };
    const { pane, scheduleSave } = setup(file({ metadata: [DESCRIPTION, tags, CREATED] }));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(pane.properties?.hidden).toBe(false);
    expect(pane.properties?.hasAttribute("data-empty")).toBe(false);

    const input = pane.properties?.querySelector<HTMLInputElement>(".property-editor-tag-input");
    if (!input) throw new Error("no tag input");
    input.value = "reference";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

    const saved = parseTableFile(scheduleSave.mock.calls.at(-1)?.[1] ?? "");
    expect(saved?.metadata?.map((entry) => entry.key)).toEqual(["description", "tags", "created", "modified"]);
    expect(saved?.metadata?.[1]).toEqual({ key: "tags", values: ["studio", "reference"] });
    expect(saved?.rows).toEqual([{ values: { value: "one" } }]);
  });

  it("shows properties read-only in reading view, and marks the section empty with none", async () => {
    const { pane, setReadingView } = setup(file({ metadata: [DESCRIPTION, { key: "status", values: ["draft"] }] }));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    setReadingView(true);
    expect(pane.properties?.querySelector("input, textarea")).toBeNull();
    const rows = [...(pane.properties?.querySelectorAll(".meta-row") ?? [])].map((row) => row.textContent);
    expect(rows).toEqual(["descriptionLocal models", "statusdraft"]);

    await pane.setInput({ kind: "table", path: "models.table.html" }, current, file({ metadata: [] }));
    expect(pane.properties?.hasAttribute("data-empty")).toBe(true);
    expect(pane.properties?.textContent).toBe("No properties.");
  });

  it("offers a property to add to a table with none", async () => {
    const { pane, scheduleSave } = setup();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(pane.properties?.hasAttribute("data-empty")).toBe(true);

    pane.properties?.querySelector<HTMLButtonElement>(".data-table-add-row")?.click();
    const saved = parseTableFile(scheduleSave.mock.calls.at(-1)?.[1] ?? "");
    expect(saved?.metadata?.map((entry) => entry.key)).toEqual(["property", "created", "modified"]);
  });

  it("opens on the copy still queued for it, not the fetch, and builds the next change on that", async () => {
    const { pane, scheduleSave, noteRevision, pendingContent } = setup(file({ metadata: [DESCRIPTION] }));
    const queued = serializeTableFile({
      version: "1.0",
      name: "Models",
      metadata: [{ key: "description", values: ["Queued"] }],
      columns: [{ id: "value", label: "Model", type: "text" }],
      rows: [{ values: { value: "one" } }, { values: { value: "two" } }],
    });
    pendingContent.mockImplementation((path) => (path === "models.table.html" ? queued : undefined));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);

    expect(noteRevision).not.toHaveBeenCalled();
    expect([...pane.element.querySelectorAll("tbody tr")].map((row) => row.textContent?.trim())).toEqual([
      "one",
      "two",
    ]);
    const field = pane.properties?.querySelector<HTMLTextAreaElement>('[data-key="description"] textarea');
    if (!field) throw new Error("no description field");
    expect(field.value).toBe("Queued");
    field.value = "Every model.";
    field.dispatchEvent(new Event("input"));

    const saved = parseTableFile(scheduleSave.mock.calls.at(-1)?.[1] ?? "");
    expect(metadataText(saved?.metadata, "description")).toBe("Every model.");
    expect(saved?.rows).toEqual([{ values: { value: "one" } }, { values: { value: "two" } }]);
  });

  it("takes the fetch's revision when nothing is queued for it", async () => {
    const { pane, noteRevision } = setup();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(noteRevision).toHaveBeenCalledWith("models.table.html", "rev-1");
  });

  it("clearInput empties the pane", async () => {
    const { pane } = setup(file({ metadata: [DESCRIPTION] }));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    pane.clearInput();

    expect(pane.title()).toBeUndefined();
    expect(pane.properties?.hidden).toBe(true);
  });

  it("draws a picked layout at once and keeps it for the table's next open, never in the file", async () => {
    const { pane, loadFile, saveLayout, scheduleSave } = setup();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    pane.layout?.set("list");
    expect(saveLayout).not.toHaveBeenCalled();

    pane.layout?.set("cards");
    expect(pane.layout?.current()).toBe("cards");
    expect(pane.element.querySelector(".data-cards-card")).not.toBeNull();
    expect(saveLayout).toHaveBeenCalledWith("models.table.html", "cards");
    expect(scheduleSave).not.toHaveBeenCalled();

    pane.clearInput();
    loadFile.mockResolvedValueOnce(file({ localLayout: "cards" }));
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(pane.layout?.current()).toBe("cards");
  });

  it("says when a pick could not be kept, and still shows it", async () => {
    const { pane, saveLayout } = setup();
    saveLayout.mockRejectedValueOnce(new Error("Changing the layout failed"));
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    try {
      await pane.setInput({ kind: "table", path: "models.table.html" }, current);
      pane.layout?.set("cards");
      await vi.waitFor(() => expect(alert).toHaveBeenCalledWith("Changing the layout failed"));
      expect(pane.layout?.current()).toBe("cards");
    } finally {
      alert.mockRestore();
    }
  });
});

// A media cell's picture shows over the table, as a gallery's tile does.
describe("a media cell's preview", () => {
  // A close or an open by click leaves the window taking the rest of its
  // double-click until a press starts a new run.
  afterEach(() => {
    window.dispatchEvent(new MouseEvent("mousedown", { detail: 1 }));
  });

  const shots = () =>
    file({
      columns: [
        { id: "take", label: "Take", type: "text" },
        { id: "shot", label: "Shot", type: "media" },
      ],
      rows: [
        { values: { take: "one", shot: "stills/a.png" } },
        { values: { take: "two", shot: "" } },
        { values: { take: "three", shot: "stills/b.mp4" } },
        { values: { take: "four", shot: "stills/sheet.pdf" } },
        { values: { take: "five", shot: "stills/c.png" } },
      ],
    });
  const thumbs = (pane: EditorPane) => [...pane.element.querySelectorAll<HTMLButtonElement>(".media-field-thumb")];
  const previewOf = (pane: EditorPane) => pane.element.querySelector(".file-preview") as HTMLElement;
  const shown = (pane: EditorPane) =>
    previewOf(pane).querySelector(".file-preview-frame > :is(img, video)")?.getAttribute("src");
  const press = (pane: EditorPane, key: string) =>
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  const fire = (target: Element, type: string, detail: number) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));

  it("shows the file over the table, its arrows stepping down the column past cells with nothing to show", async () => {
    const { pane } = setup(shots());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    thumbs(pane)[0].click();
    expect(previewOf(pane).hidden).toBe(false);
    expect(shown(pane)).toBe("/raw?path=stills/a.png");
    expect(document.activeElement).toBe(pane.element);
    expect(pane.hasTransient?.()).toBe(true);
    // A cell holds only a path, which names the file along the bottom, by its ⋮.
    const bottom = [...previewOf(pane).querySelectorAll(".media-hud-bar:last-child > *")];
    expect(bottom.map((cell) => cell.className)).toEqual(["media-hud-name", "icon-button media-hud-more"]);
    expect(bottom[0].textContent).toBe("a.png");

    press(pane, "ArrowRight");
    expect(shown(pane)).toBe("/raw?path=stills/b.mp4");
    press(pane, "ArrowRight");
    expect(shown(pane)).toBe("/raw?path=stills/c.png");
    expect(previewOf(pane).querySelector(".file-preview-nav.is-next")?.getAttribute("aria-disabled")).toBe("true");

    // Closed, focus is on the cell the preview ended on.
    pane.dismissTransient?.();
    expect(previewOf(pane).hidden).toBe(true);
    expect(document.activeElement).toBe(thumbs(pane)[4]);
  });

  it("shows a picture on a row's card alone, over the card, which steps on from it once it closes", async () => {
    const { pane } = setup(shots());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    pane.element.querySelectorAll<HTMLButtonElement>(".editor-table tbody .row-open")[0].click();
    const cardTitle = () => pane.element.querySelector(".row-card-title")?.textContent;
    const onCard = () => pane.element.querySelector(".row-card-page .media-field-thumb") as HTMLButtonElement;
    onCard().click();
    expect(previewOf(pane).hidden).toBe(false);
    expect(shown(pane)).toBe("/raw?path=stills/a.png");
    const arrows = [...previewOf(pane).querySelectorAll(".file-preview-nav")];
    expect(arrows.map((arrow) => arrow.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
    // The card beneath takes none of the keys meanwhile.
    for (const each of ["ArrowRight", "ArrowDown", "PageDown"]) press(pane, each);
    expect(shown(pane)).toBe("/raw?path=stills/a.png");
    expect(cardTitle()).toBe("one");

    pane.dismissTransient?.();
    expect(previewOf(pane).hidden).toBe(true);
    expect(cardTitle()).toBe("one");
    expect(document.activeElement).toBe(onCard());
    onCard().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(cardTitle()).toBe("two");
  });

  // A project's Table showing a library's stills: they are seen in the
  // project's context, taking its look and guides, never the library's.
  it("previews a library's still in the context of the Table's project", async () => {
    await listSpace({
      files: ["projects/film/models.table.html"],
      folders: ["projects", "projects/film"],
      scopes: ["projects/film"],
    });
    try {
      const held = memoryViews();
      held.of("projects/film").look.set({ lut: "panchromatic", on: true });
      const loaded = file({
        columns: [{ id: "shot", label: "Shot", type: "media" }],
        rows: [{ values: { shot: "lib:footage/a.png" } }],
      });
      const { pane, contextMenu } = setup(loaded, held);
      await pane.setInput({ kind: "table", path: "projects/film/models.table.html" }, current);
      thumbs(pane)[0].click();
      const badge = previewOf(pane).querySelector(".media-hud-badge");
      expect([badge?.textContent, badge?.getAttribute("aria-pressed")]).toEqual(["LOOK", "true"]);

      const open = vi.spyOn(contextMenu, "open");
      (previewOf(pane).querySelector(".media-hud-more") as HTMLButtonElement).click();
      expect(open.mock.lastCall?.[0].arg).toMatchObject({ file: "lib:footage/a.png", context: "projects/film" });
    } finally {
      await unlistSpace();
    }
  });

  it("points the assistant and the Info tab at the file its preview shows, and at nothing once it closes", async () => {
    const { pane } = setup(shots());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    const info = () => [
      pane.inspector?.hidden,
      pane.inspector?.querySelector(".inspector-section-title")?.textContent,
      pane.inspector?.querySelector(".meta-value")?.textContent,
    ];
    expect(pane.selectedFile?.()).toBeUndefined();

    thumbs(pane)[0].click();
    expect(pane.selectedFile?.()).toEqual({ path: "stills/a.png", previewing: true });
    expect(info()).toEqual([false, "Selected Image", "a.png"]);
    press(pane, "ArrowRight");
    expect(pane.selectedFile?.()).toEqual({ path: "stills/b.mp4", previewing: true });
    expect(info()).toEqual([false, "Selected Video", "b.mp4"]);

    pane.dismissTransient?.();
    expect(pane.selectedFile?.()).toBeUndefined();
    expect(pane.inspector?.hidden).toBe(true);
  });

  it("opens the file in place on a double-click begun on the cell, and offers the other ways from its ⋮", async () => {
    const { pane, openPath, contextMenu } = setup(shots());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    const thumb = thumbs(pane)[0];
    fire(thumb, "mousedown", 1);
    thumb.click();
    const preview = previewOf(pane);
    fire(preview, "mousedown", 2);
    fire(preview, "click", 2);
    expect(preview.hidden).toBe(false);
    fire(preview, "dblclick", 2);
    expect(openPath).toHaveBeenCalledWith("stills/a.png");

    const open = vi.spyOn(contextMenu, "open");
    (preview.querySelector(".media-hud-more") as HTMLButtonElement).click();
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        menu: MEDIA_MENU,
        arg: { file: "stills/a.png", bookmark: "stills/a.png", context: "" },
      }),
    );
  });

  it("opens a file it has no preview of in place, as a click did", async () => {
    const { pane, openPath } = setup(shots());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    thumbs(pane)[3].click();
    expect(openPath).toHaveBeenLastCalledWith("stills/sheet.pdf");
    expect(previewOf(pane).hidden).toBe(true);
  });

  // The cell says what became of a file that has gone, in a modal of its own.
  it("opens neither the preview nor the path of a file that has gone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not found", { status: 404 })),
    );
    try {
      const { pane, openPath } = setup(shots());
      await pane.setInput({ kind: "table", path: "models.table.html" }, current);
      thumbs(pane)[0].querySelector("img")?.dispatchEvent(new Event("error"));
      thumbs(pane)[0].click();
      const title = () => document.querySelector(".dialog-panel .dialog-title")?.textContent;
      await vi.waitFor(() => expect(title()).toBe("Media offline"));
      expect(openPath).not.toHaveBeenCalled();
      expect(previewOf(pane).hidden).toBe(true);
      (document.querySelector(".dialog-panel .dialog-actions button") as HTMLButtonElement).click();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("steps through the cards' pictures as through the column", async () => {
    const { pane } = setup(shots());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    pane.layout?.set("cards");
    thumbs(pane)[0].click();
    expect(shown(pane)).toBe("/raw?path=stills/a.png");
    press(pane, "ArrowRight");
    expect(shown(pane)).toBe("/raw?path=stills/b.mp4");
  });

  it("closes when the pane shows another table, and stays over a reload of this one", async () => {
    const { pane } = setup(shots());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    thumbs(pane)[0].click();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current, shots());
    expect(previewOf(pane).hidden).toBe(false);
    await pane.setInput({ kind: "table", path: "other.table.html" }, current, file({ path: "other.table.html" }));
    expect(previewOf(pane).hidden).toBe(true);
  });
});

// Find over a Table's values: the editor's card with Find alone.
describe("tablePane find", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  const takes = () =>
    file({
      columns: [
        { id: "take", label: "Take", type: "text" },
        { id: "status", label: "Status", type: "select", options: ["draft", "approved"] },
      ],
      rows: [{ values: { take: "wide take", status: "draft" } }, { values: { take: "close", status: "approved" } }],
    });

  async function opened() {
    const context = setup(takes());
    await context.pane.setInput({ kind: "table", path: "models.table.html" }, current);
    const aside = context.pane.toolbarAside;
    if (!aside) throw new Error("the Table pane has no toolbar aside");
    document.body.append(aside);
    const field = () => aside.querySelector(".find-card:not(.is-closing) .find-card-input") as HTMLInputElement;
    const count = () => aside.querySelector(".find-card:not(.is-closing) .find-card-count")?.textContent;
    const type = (value: string) => {
      field().value = value;
      field().dispatchEvent(new Event("input"));
    };
    return { ...context, aside, count, type };
  }

  it("finds the values in every mode, never a column's name, with Find alone", async () => {
    const { pane, aside, type, count, setReadingView } = await opened();
    expect(pane.findable?.()).toBe("find");
    pane.openFind?.(false);
    expect(aside.querySelector<HTMLElement>(".find-card-reveal")?.hidden).toBe(true);

    type("take");
    expect(count()).toBe("1 of 1");
    // Editing draws values as text too, so the match is marked in it, never
    // a whole field.
    expect(pane.element.querySelector("tbody .is-settable")).not.toBeNull();
    expect(pane.element.querySelector("[data-find]")).toBeNull();

    type("approved");
    expect(count()).toBe("1 of 1");

    setReadingView(true);
    await Promise.resolve();
    expect(count()).toBe("1 of 1");
    expect(pane.element.querySelector("[data-find]")).toBeNull();
  });

  it("closes its card from Escape in the pane", async () => {
    const { pane } = await opened();
    pane.openFind?.(false);
    expect(pane.hasTransient?.()).toBe(true);
    pane.dismissTransient?.();
    expect(pane.hasTransient?.()).toBe(false);
  });
});

// A row's full card over the Table, opened from the row's gutter.
describe("a row's card", () => {
  afterEach(() => {
    window.dispatchEvent(new MouseEvent("mousedown", { detail: 1 }));
    document.body.replaceChildren();
  });

  const takes = (
    rows: TableRow[] = [
      { values: { take: "wide", status: "draft" } },
      { values: { take: "close", status: "approved" } },
    ],
  ) =>
    file({
      columns: [
        { id: "take", label: "Take", type: "text" },
        { id: "status", label: "Status", type: "select", options: ["draft", "approved"] },
      ],
      rows,
    });
  const open = (pane: EditorPane, index: number) =>
    pane.element.querySelectorAll<HTMLButtonElement>(".editor-table tbody .row-open")[index].click();
  const cardTitle = (pane: EditorPane) => pane.element.querySelector(".row-card-title")?.textContent;
  const label = (pane: EditorPane, name: string) =>
    [...pane.element.querySelectorAll(".row-card-label")].find((each) => each.textContent === name) as HTMLElement;
  const savedLast = (scheduleSave: ReturnType<typeof setup>["scheduleSave"]) => {
    const saved = parseTableFile(scheduleSave.mock.calls.at(-1)?.[1] ?? "");
    if (!saved) throw new Error("nothing saved");
    return saved;
  };
  const field = (pane: EditorPane, name: string) =>
    label(pane, name).closest(".row-card-tile")?.querySelector("input") as HTMLInputElement;

  it("opens over the table from a row's gutter, and an edit on it saves with the table", async () => {
    const { pane, scheduleSave } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 1);
    expect(cardTitle(pane)).toBe("close");
    expect(pane.element.querySelector(".row-card-facts")?.textContent).toBe("Row 2 of 2 · Models");

    const take = field(pane, "Take");
    take.value = "close up";
    take.dispatchEvent(new Event("input"));
    const saved = savedLast(scheduleSave);
    expect(saved.rows.map((row) => row.values.take)).toEqual(["wide", "close up"]);
    expect(saved.card).toBeUndefined();
  });

  it("reads or edits on its own, from its switch or the reading view command, the table's mode left", async () => {
    const { pane, setReadingView } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    setReadingView(true);
    open(pane, 1);
    const toggle = () => pane.element.querySelector(".row-card-reading") as HTMLButtonElement;
    expect(field(pane, "Take")).toBeNull();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");

    toggle().click();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(field(pane, "Take").value).toBe("close");
    expect(pane.element.querySelector(".editor-table tbody .is-settable")).toBeNull();
    expect(pane.toggleOwnReading?.()).toBe(true);
    expect(field(pane, "Take")).toBeNull();

    pane.dismissTransient?.();
    expect(pane.toggleOwnReading?.()).toBe(false);
    setReadingView(false);
    expect(pane.element.querySelector(".editor-table tbody .is-settable")).not.toBeNull();
    // The card last switched to reading view, so it opens there still.
    open(pane, 0);
    expect(field(pane, "Take")).toBeNull();
  });

  it("opens in the mode a card was last switched to in its context, kept there, whatever the table's", async () => {
    const { pane, setReadingView, cardModes } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    setReadingView(true);
    open(pane, 1);
    (pane.element.querySelector(".row-card-reading") as HTMLButtonElement).click();
    expect(cardModes("").get()).toBe("edit");
    pane.dismissTransient?.();
    open(pane, 0);
    expect(field(pane, "Take").value).toBe("wide");

    pane.dismissTransient?.();
    cardModes("").set("read");
    setReadingView(false);
    open(pane, 0);
    expect(field(pane, "Take")).toBeNull();
  });

  it("arranges in Design mode alone, its values locked there, and never while reading", async () => {
    const { pane, scheduleSave, setReadingView } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 0);
    const page = () => pane.element.querySelector(".row-card-page") as HTMLElement;
    const moveRight = (name: string) =>
      label(pane, name).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true }),
      );
    expect(page().classList.contains("is-arrangeable")).toBe(false);
    moveRight("Take");
    expect(scheduleSave).not.toHaveBeenCalled();

    pane.design?.toggle();
    expect(page().classList.contains("is-arrangeable")).toBe(true);
    expect(pane.element.querySelector(".row-card-value input, .row-card-value select")).toBeNull();
    moveRight("Take");
    expect(savedLast(scheduleSave).card).toEqual([{ field: "status" }, { field: "take" }]);

    scheduleSave.mockClear();
    setReadingView(true);
    expect(pane.hasTransient?.()).toBe(true);
    expect(page().classList.contains("is-arrangeable")).toBe(false);
    moveRight("Status");
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("designs the card in Design mode: a heading added and a column taken off write the card block", async () => {
    const { pane, scheduleSave } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 0);
    expect(pane.element.querySelector(".row-card-design")).toBeNull();
    pane.design?.toggle();
    const tool = (name: string) =>
      [...pane.element.querySelectorAll<HTMLButtonElement>(".row-card-design > button")].find(
        (each) => each.textContent === name,
      ) as HTMLButtonElement;
    tool("+ Heading").click();
    const input = pane.element.querySelector(".row-card-heading input") as HTMLInputElement;
    input.value = "Review & notes";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const remove = label(pane, "Take").closest(".row-card-tile")?.querySelector<HTMLButtonElement>(".tile-grid-remove");
    if (!remove) throw new Error("Take has no x");
    remove.click();
    expect(savedLast(scheduleSave).card).toEqual([{ field: "status" }, { heading: "Review & notes" }]);
    expect(scheduleSave.mock.calls.at(-1)?.[1]).toContain('<li data-heading="Review &amp; notes"></li>');
  });

  it("closes from Escape in the pane onto its row, selected, whose Space opens it again", async () => {
    const { pane } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 1);
    expect(pane.hasTransient?.()).toBe(true);
    pane.dismissTransient?.();
    expect(pane.hasTransient?.()).toBe(false);
    const row = pane.element.querySelectorAll(".editor-table tbody > tr")[1];
    expect(row.classList.contains("is-selected")).toBe(true);
    expect(document.activeElement).toBe(row);

    row.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(cardTitle(pane)).toBe("close");
  });

  it("draws its row again from a reload of the table, and closes when the pane shows another", async () => {
    const { pane } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 1);
    const reloaded = takes([
      { values: { take: "wide", status: "draft" } },
      { values: { take: "medium", status: "draft" } },
    ]);
    await pane.setInput({ kind: "table", path: "models.table.html" }, current, reloaded);
    expect(cardTitle(pane)).toBe("medium");
    expect(field(pane, "Take").value).toBe("medium");

    await pane.setInput({ kind: "table", path: "other.table.html" }, current, file({ path: "other.table.html" }));
    expect(pane.hasTransient?.()).toBe(false);
  });

  it("closes once a reload has no row where it was", async () => {
    const { pane } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 1);
    await pane.setInput({ kind: "table", path: "models.table.html" }, current, takes([{ values: { take: "wide" } }]));
    expect(pane.hasTransient?.()).toBe(false);
  });

  const three = () =>
    takes([
      { values: { take: "wide", status: "draft" } },
      { values: { take: "close", status: "approved" } },
      { values: { take: "insert", status: "draft" } },
    ]);
  const menuItem = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")].find(
      (button) => button.textContent?.trim() === label,
    );
  const closeMenu = () => window.dispatchEvent(new MouseEvent("mousedown", { detail: 1 }));
  const more = (pane: EditorPane) => (pane.element.querySelector(".row-card-more") as HTMLButtonElement).click();
  const confirm = () => document.querySelector<HTMLButtonElement>(".dialog-panel .dialog-primary")?.click();

  it("deletes its row from its ⋮ behind the row's own confirm, closing onto the row in its place", async () => {
    const { pane, scheduleSave } = setup(three());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 1);
    more(pane);
    menuItem("Delete entry")?.click();
    expect(document.querySelector(".dialog-panel")?.textContent).toContain('Delete "close" entry?');
    confirm();
    await vi.waitFor(() => expect(pane.hasTransient?.()).toBe(false));
    expect(savedLast(scheduleSave).rows.map((row) => row.values.take)).toEqual(["wide", "insert"]);
    const row = pane.element.querySelectorAll(".editor-table tbody > tr")[1];
    expect(row.classList.contains("is-selected")).toBe(true);
    expect(document.activeElement).toBe(row);
  });

  it("lands on the row above once the last row is deleted from its card", async () => {
    const { pane } = setup(three());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 2);
    more(pane);
    menuItem("Delete entry")?.click();
    confirm();
    await vi.waitFor(() => expect(pane.hasTransient?.()).toBe(false));
    const rows = pane.element.querySelectorAll(".editor-table tbody > tr");
    expect(rows).toHaveLength(2);
    expect(rows[1].classList.contains("is-selected")).toBe(true);
  });

  it("offers Delete entry only in Edit mode, as the toolbar's Delete: never in Design mode or reading view", async () => {
    const { pane, setReadingView } = setup(three());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    open(pane, 0);
    const offered = () => {
      more(pane);
      const found = menuItem("Delete entry") !== undefined;
      closeMenu();
      return found;
    };
    expect(offered()).toBe(true);
    pane.design?.toggle();
    expect(offered()).toBe(false);
    pane.design?.toggle();
    setReadingView(true);
    expect(offered()).toBe(false);
  });

  it("deletes a row from its right-click, behind the same confirm", async () => {
    const { pane, scheduleSave } = setup(three());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    const gutter = pane.element.querySelectorAll(".editor-table tbody td.row-gutter")[2];
    gutter.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(menuItem("Open card")).toBeDefined();
    menuItem("Delete entry")?.click();
    expect(document.querySelector(".dialog-panel")?.textContent).toContain('Delete "insert" entry?');
    confirm();
    await vi.waitFor(() =>
      expect(savedLast(scheduleSave).rows.map((row) => row.values.take)).toEqual(["wide", "close"]),
    );
    expect(pane.element.querySelectorAll(".editor-table tbody > tr")).toHaveLength(2);
  });

  it("lays out the tiles the file arranges, its headings among them", async () => {
    const { pane } = setup(takes());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current, {
      ...takes(),
      card: [{ heading: "Review" }, { field: "status" }],
    });
    open(pane, 0);
    const tiles = [...pane.element.querySelectorAll(".row-card-grid > *")];
    expect(tiles.map((tile) => tile.querySelector(".row-card-label")?.textContent ?? tile.textContent)).toEqual([
      "Review",
      "Status",
    ]);
  });
});

describe("a Table's toolkits", () => {
  const make = { classPath: "models.table.html", path: "tools/make.flow.html", name: "Make", actions: [] };
  const cut = { classPath: "models.table.html", path: "tools/cut.flow.html", name: "Cut", actions: [] };
  const action = { nodeId: "make", nodeType: "button", label: "Make draft", buttonIcon: "pencil", color: "#0189d2" };
  const drafts = { ...make, actions: [action] };
  const follow = { ...make, actions: [{ nodeId: "follow", nodeType: "activeRow", label: "Active Row" }] };
  const tab = { kind: "table", path: "models.table.html" } as const;
  const rows = [
    { id: "r_one", values: { value: "one" } },
    { id: "r_two", values: { value: "two" } },
  ];

  it("follows a single focused row independently of the ticks and reports edits to it", async () => {
    const { pane } = setup(file({ toolkits: [follow], rows }));
    await pane.setInput(tab, current);
    const changed = vi.fn();
    const off = pane.onActiveRowChanged(changed);
    const grid = pane.element.querySelectorAll<HTMLTableRowElement>("tbody tr");
    expect(pane.activeRow()).toBeUndefined();
    grid[1].querySelector<HTMLInputElement>(".row-select-box")?.click();
    expect(pane.activeRow()).toBeUndefined();
    grid[0].querySelector<HTMLElement>(".data-table-value")?.click();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(grid[0].getAttribute("aria-current")).toBe("true");
    const initial = pane.activeRow();
    expect(initial).toEqual({ row: rows[0], place: 0 });
    const input = grid[0].querySelector("textarea") as HTMLTextAreaElement;
    input.value = "edited";
    input.dispatchEvent(new Event("input"));
    expect(changed).toHaveBeenCalledTimes(2);
    expect(pane.activeRow()?.row.values.value).toBe("edited");
    expect(initial?.row.values.value).toBe("one");
    expect(pane.atClick()?.places).toEqual([1]);
    expect(pane.atClick()?.activeRow).toEqual({ row: { ...rows[0], values: { value: "edited" } }, place: 0 });
    off();
    grid[1].querySelector<HTMLElement>(".data-table-value")?.focus();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(pane.activeRow()?.place).toBe(1);
    expect(grid[0].hasAttribute("aria-current")).toBe(false);
  });

  it("advances in the same column with Mod+Enter and keeps the last row when at the end", async () => {
    const columns = ["source", "translation"].map((id) => ({ id, label: id, type: "text" as const }));
    const { pane, scheduleSave } = setup(file({ toolkits: [follow], columns, rows }));
    await pane.setInput(tab, current);
    const grid = pane.element.querySelectorAll<HTMLTableRowElement>("tbody tr");
    grid[0].querySelectorAll<HTMLElement>(".data-table-value")[1].focus();
    expect(pane.hasNextRow()).toBe(true);
    const input = grid[0].querySelector("textarea") as HTMLTextAreaElement;
    input.value = "translation";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(parseTableFile(scheduleSave.mock.calls[0][1])?.rows[0].values.translation).toBe("translation");
    expect(pane.activeRow()?.place).toBe(1);
    expect(pane.hasNextRow()).toBe(false);
    expect(document.activeElement).toBe(grid[1].querySelector('[aria-label="translation"]'));
    expect(pane.atClick()?.places).toEqual([]);
    pane.nextRow();
    expect(pane.activeRow()?.place).toBe(1);
  });

  it("leaves the marker and shortcut out of an ordinary Table", async () => {
    const { pane } = setup(file({ toolkits: [drafts], rows }));
    await pane.setInput(tab, current);
    const grid = pane.element.querySelectorAll<HTMLTableRowElement>("tbody tr");
    grid[0].querySelector<HTMLElement>(".data-table-value")?.click();
    expect(grid[0].hasAttribute("aria-current")).toBe(false);
    grid[0]
      .querySelector("textarea")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    expect(pane.activeRow()?.place).toBe(0);
  });

  it("follows the row id when a reload moves it and forgets it when removed or the path changes", async () => {
    const { pane } = setup(file({ toolkits: [follow], rows }));
    await pane.setInput(tab, current);
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    await pane.setInput(tab, current, file({ rows: rows.toReversed(), toolkits: [follow] }));
    expect(pane.activeRow()).toEqual({ row: rows[0], place: 1 });
    await pane.setInput(tab, current, file({ rows: [rows[1]], toolkits: [follow] }));
    expect(pane.activeRow()).toBeUndefined();
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    await pane.setInput({ ...tab, path: "other.table.html" }, current, file({ path: "other.table.html", rows }));
    expect(pane.activeRow()).toBeUndefined();
  });

  it("keeps design, private and new empty rows out of an active toolkit", async () => {
    const { pane } = setup(file({ toolkits: [follow], rows }));
    await pane.setInput(tab, current);
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    pane.design?.toggle();
    expect(pane.activeRow()).toBeUndefined();
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    expect(pane.activeRow()).toBeUndefined();
    pane.design?.toggle();
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    pane.element.querySelector<HTMLButtonElement>(".data-table-add-row")?.click();
    expect(pane.activeRow()).toBeUndefined();
    pane.dismissTransient?.();
    await pane.setInput(
      tab,
      current,
      file({ metadata: [{ key: "visibility", values: ["private"] }], rows, toolkits: [follow] }),
    );
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    expect(pane.activeRow()).toBeUndefined();
    expect(pane.atClick()).not.toHaveProperty("activeRow");
    await pane.setInput(tab, current, file({ locked: "newer-format", rows, toolkits: [follow] }));
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    expect(pane.activeRow()).toBeUndefined();
  });

  it("tracks the row in Cards and in an open card while stepping", async () => {
    const { pane } = setup(file({ toolkits: [follow], rows, layout: "cards" }));
    await pane.setInput(tab, current);
    const card = pane.element.querySelector<HTMLElement>(".data-cards-card");
    card?.click();
    expect(pane.activeRow()?.place).toBe(0);
    expect(card?.getAttribute("aria-current")).toBe("true");
    card?.querySelector<HTMLButtonElement>(".row-open")?.click();
    pane.element.querySelector<HTMLButtonElement>(".row-card-nav.is-next")?.click();
    expect(pane.activeRow()?.place).toBe(1);
    await pane.setInput(tab, current, file({ toolkits: [follow], rows: rows.toReversed() }));
    expect(pane.activeRow()).toEqual({ row: rows[1], place: 0 });
    expect(pane.element.querySelector(".row-card-title")?.textContent).toBe("two");
    pane.nextRow();
    expect(pane.element.querySelector(".row-card-title")?.textContent).toBe("one");
    pane.clearInput();
    expect(pane.activeRow()).toBeUndefined();
  });

  it("runs from the Table's column and its picker, keeping the rows ticked in reading view", async () => {
    const { pane, tableTools, tableToolsExtra, runToolkit, setReadingView } = setup(file({ toolkits: [drafts] }));
    const column = pane.toolbarBelow;
    if (!column) throw new Error("no Tools column");
    vi.spyOn(pane.element, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 800));
    document.body.append(column);
    onTestFinished(() => pane.dispose());
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(pane.toolkitColumn?.()).toBe(tableTools);
    expect(column.hidden).toBe(true);
    setReadingView(true);
    pane.element.querySelector<HTMLInputElement>(".row-select-box[aria-label='Select row']")?.click();
    tableTools.set(true);
    expect(column.hidden).toBe(false);
    const button = column.querySelector<HTMLButtonElement>('[aria-label="Make draft"]');
    expect(button?.hidden).toBe(false);
    expect(button?.style.getPropertyValue("--node-glyph")).toBe("var(--icon-pencil)");
    expect(button?.style.getPropertyValue("--node-color")).toBe("#0189d2");
    button?.click();
    expect(runToolkit).toHaveBeenCalledExactlyOnceWith(drafts, action);
    tableToolsExtra.set(-1);
    expect(button?.hidden).toBe(true);
    column.querySelector<HTMLButtonElement>('[aria-label="Tools"]')?.click();
    document.querySelector<HTMLButtonElement>(".context-menu .format-tool-row")?.click();
    expect(runToolkit).toHaveBeenCalledTimes(2);
    expect(pane.atClick()?.places).toEqual([0]);
    column.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click();
    expect(tableTools.get()).toBe(false);
    expect(column.hidden).toBe(true);
  });

  it("drops stale tools on a Table switch and restores the column when actions return", async () => {
    const { pane, tableTools, runToolkit } = setup(file({ toolkits: [drafts] }));
    tableTools.set(true);
    const tab = { kind: "table", path: "models.table.html" } as const;
    await pane.setInput(tab, current);
    const column = pane.toolbarBelow;
    expect(column?.hidden).toBe(false);
    const stale = column?.querySelector<HTMLButtonElement>(".format-column-tool");
    const other = { kind: "table", path: "empty.table.html" } as const;
    await pane.setInput(other, current, file({ path: other.path, toolkits: [cut] }));
    expect(column?.hidden).toBe(true);
    expect(pane.toolkitColumn?.()).toBeUndefined();
    stale?.click();
    expect(runToolkit).not.toHaveBeenCalled();
    await pane.setInput(tab, current);
    expect(column?.hidden).toBe(false);
    pane.clearInput();
    expect(column?.hidden).toBe(true);
    expect(tableTools.get()).toBe(true);
  });

  it("hands the Tools tab the toolkits its read gave, on each open", async () => {
    const { pane, toolkitsRead } = setup(file({ links: ["tools/make.flow.html"], toolkits: [make] }));
    expect(isTablePane(pane)).toBe(true);
    expect(pane.shownTable()).toBeUndefined();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(toolkitsRead).toHaveBeenCalledWith(pane);
    expect(pane.shownTable()).toEqual({ path: "models.table.html", toolkits: [make] });
    pane.clearInput?.();
    expect(pane.shownTable()).toBeUndefined();
  });

  it("reads them again once a change to its links is written", async () => {
    const { pane, loadFile, scheduleSave, toolkitsRead, tableTools } = setup(
      file({ links: ["tools/make.flow.html", "tools/cut.flow.html"], toolkits: [drafts, cut] }),
    );
    tableTools.set(true);
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    expect(pane.toolbarBelow?.hidden).toBe(false);
    const links = [...(pane.toolbar?.querySelectorAll<HTMLButtonElement>(".table-toolbar-button") ?? [])].find(
      (button) => button.textContent?.startsWith("Links"),
    );
    links?.click();
    document.querySelector<HTMLButtonElement>(".class-popover .class-link .class-icon-button")?.click();
    loadFile.mockResolvedValueOnce(file({ links: ["tools/cut.flow.html"], toolkits: [cut] }));
    const written = scheduleSave.mock.lastCall?.[2];
    if (!written) throw new Error("the links change wasn't saved");
    written();
    await vi.waitFor(() => expect(toolkitsRead).toHaveBeenCalledTimes(2));
    expect(loadFile).toHaveBeenLastCalledWith("models.table.html");
    expect(pane.shownTable()?.toolkits).toEqual([cut]);
    expect(pane.toolbarBelow?.hidden).toBe(true);
    expect(pane.toolkitColumn?.()).toBeUndefined();
  });

  it("marks a linked Flow the space no longer has as missing", async () => {
    await listSpace({ files: ["tools/make.flow.html"], folders: ["tools"], scopes: [] });
    try {
      const { pane } = setup(file({ links: ["tools/make.flow.html", "tools/cut.flow.html"], toolkits: [make] }));
      await pane.setInput({ kind: "table", path: "models.table.html" }, current);
      const links = [...(pane.toolbar?.querySelectorAll<HTMLButtonElement>(".table-toolbar-button") ?? [])].find(
        (button) => button.textContent?.startsWith("Links"),
      );
      links?.click();
      const names = [...document.querySelectorAll(".class-popover .class-link-name")].map((name) => name.textContent);
      expect(names).toEqual(["make", "Missing: cut"]);
    } finally {
      await unlistSpace();
    }
  });

  it("takes the Table it shows at a click, with the rows ticked", async () => {
    const { pane } = setup(
      file({
        rows: [{ values: { value: "one" } }, { values: { value: "two" } }],
      }),
    );
    expect(pane.atClick()).toBeUndefined();
    await pane.setInput({ kind: "table", path: "models.table.html" }, current);
    pane.element.querySelectorAll<HTMLInputElement>("tbody td.row-select .row-select-box")[1].click();
    const at = pane.atClick();
    expect(at?.path).toBe("models.table.html");
    expect(at?.rows).toEqual([{ values: { value: "two" } }]);
    expect(at?.places).toEqual([1]);
    expect(at?.private).toBe(false);
  });
});

describe("an assistant's change to the Table", () => {
  const SHOTS = file({
    path: "shots.table.html",
    name: "Shots",
    columns: [
      { id: "shot", label: "Shot", type: "text" },
      { id: "status", label: "Status", type: "select", options: ["Draft", "Scheduled", "Shot"] },
      { id: "lens", label: "Lens", type: "text" },
    ],
    rows: [
      { id: "r_1a", values: { shot: "1A", status: "Draft", lens: "35mm" } },
      { id: "r_1b", values: { shot: "1B", status: "Draft", lens: "50mm" } },
      { id: "r_2a", values: { shot: "2A", status: "Scheduled", lens: "24mm" } },
    ],
  });
  const tableOf = (rows = SHOTS.rows, columns = SHOTS.columns): TableFile => ({
    version: SHOTS.version,
    name: SHOTS.name,
    columns,
    rows,
  });
  // "Schedule 1A, drop 2A and add 4B."
  const THEIRS = tableOf([
    { id: "r_1a", values: { shot: "1A", status: "Scheduled", lens: "35mm" } },
    SHOTS.rows[1],
    { id: "r_4b", values: { shot: "4B", status: "Draft", lens: "85mm" } },
  ]);
  const edit = (theirs = THEIRS): ProposedFileEdit => ({
    path: SHOTS.path,
    before: serializeTableFile(tableOf()),
    newContent: serializeTableFile(theirs),
    revision: "rev-1",
    model: "anthropic/claude-test",
  });

  async function open(loaded: TableFileResponse = SHOTS) {
    const parts = setup(loaded);
    await parts.pane.setInput({ kind: "table", path: SHOTS.path }, current);
    // A change left waiting would be drawn on the next test's Table.
    onTestFinished(() => void parts.pane.decideProposal(SHOTS.path, false));
    const button = (name: string) =>
      [...(parts.pane.toolbarChange?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
        (each) => each.textContent === name,
      );
    const controls = () => parts.pane.toolbarChange;
    const saved = () => parseTableFile(parts.scheduleSave.mock.calls.at(-1)?.[1] ?? "");
    return { ...parts, button, controls, saved };
  }

  // Each row as drawn: its gutter's mark, then its values.
  const rowsShown = (pane: EditorPane) =>
    [...pane.element.querySelectorAll<HTMLTableRowElement>("tbody tr")].map((tr) => {
      const mark = tr.querySelector(".table-review-mark");
      const kind = ["added", "removed", "changed", "kept"].find((each) => mark?.classList.contains(each));
      const values = [...tr.querySelectorAll("td:not(.row-gutter, .row-select)")].map((td) => td.textContent);
      return [kind ?? "", ...values];
    });

  it("draws a Suggesting change over the live rows as a list that takes no edit, saving nothing", async () => {
    const { pane, scheduleSave, controls, button } = await open();
    const settled = vi.fn();
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    expect(pane.activeRow()?.place).toBe(0);
    expect(pane.propose(edit(), settled)).toBe(3);
    expect(pane.activeRow()).toBeUndefined();
    pane.element.querySelector<HTMLElement>("tbody tr")?.click();
    expect(pane.activeRow()).toBeUndefined();

    expect(rowsShown(pane)).toEqual([
      ["changed", "1A", "Scheduled", "35mm"],
      ["", "1B", "Draft", "50mm"],
      ["removed", "2A", "Scheduled", "24mm"],
      ["added", "4B", "Draft", "85mm"],
    ]);
    const changed = pane.element.querySelector<HTMLElement>(".table-review-cell.changed");
    expect([changed?.textContent, changed?.dataset.tooltip, changed?.dataset.tooltipLook]).toEqual([
      "Scheduled",
      "Draft",
      "removed",
    ]);
    expect(pane.element.querySelector("input, select, textarea, .row-open, .data-table-add-row")).toBeNull();
    expect(controls()?.hidden).toBe(false);
    expect(button("Accept")).toBeDefined();
    expect(pane.toolbar?.hidden).toBe(true);
    expect(pane.design?.available?.()).toBe(false);
    expect(pane.layout?.available().map(({ id }) => id)).toEqual(["list"]);
    expect(scheduleSave).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
  });

  it("shows the Table Accept leaves in Edited, what the change adds in green", async () => {
    const { pane, controls } = await open();
    pane.propose(edit(), vi.fn());
    controls()?.querySelector<HTMLButtonElement>(".edit-proposal-show-edited")?.click();

    expect(rowsShown(pane)).toEqual([
      ["", "1A", "Scheduled", "35mm"],
      ["", "1B", "Draft", "50mm"],
      ["added", "4B", "Draft", "85mm"],
    ]);
    const changed = pane.element.querySelector<HTMLElement>(".table-review-cell.changed");
    expect(changed?.textContent).toBe("Scheduled");
    expect(changed?.dataset.tooltip).toBeUndefined();
  });

  it("counts the entries of the view chosen, leaving out one Changes puts back to show it gone", async () => {
    const { pane, controls, button, reportReadout } = await open();
    pane.propose(edit(tableOf(SHOTS.rows.slice(0, 1))), vi.fn());
    const show = (as: string) => controls()?.querySelector<HTMLButtonElement>(`.edit-proposal-show-${as}`)?.click();
    expect(rowsShown(pane)).toHaveLength(3);
    expect(reportReadout).toHaveBeenLastCalledWith("1 entry");
    show("original");
    expect(reportReadout).toHaveBeenLastCalledWith("3 entries");
    show("edited");
    expect(reportReadout).toHaveBeenLastCalledWith("1 entry");
    button("Reject")?.click();
    expect(reportReadout).toHaveBeenLastCalledWith("");
  });

  it("shows the live Table in Original, unmarked and taking no edit", async () => {
    const { pane, controls } = await open();
    pane.propose(edit(tableOf(THEIRS.rows, SHOTS.columns.slice(0, 2))), vi.fn());
    controls()?.querySelector<HTMLButtonElement>(".edit-proposal-show-original")?.click();

    expect(rowsShown(pane)).toEqual([
      ["", "1A", "Draft", "35mm"],
      ["", "1B", "Draft", "50mm"],
      ["", "2A", "Scheduled", "24mm"],
    ]);
    expect(pane.element.querySelector(".table-review-cell, .table-review-column, .table-review-current")).toBeNull();
    expect(pane.element.querySelector("input, select, textarea, .row-open, .data-table-add-row")).toBeNull();
  });

  it("lands an accepted change as the assistant's save, its entries flashed", async () => {
    const { pane, announce, button, controls, saved, scheduleSave } = await open();
    const settled = vi.fn();
    pane.propose(edit(), settled);
    button("Accept")?.click();

    expect(scheduleSave.mock.calls.at(-1)?.[3]).toEqual({ source: "assistant", sourceRef: "anthropic/claude-test" });
    expect(saved()?.rows.map((row) => [row.id, row.values.status])).toEqual([
      ["r_1a", "Scheduled"],
      ["r_1b", "Draft"],
      ["r_4b", "Draft"],
    ]);
    expect(announce).toHaveBeenCalledWith("Accepted the assistant's change.");
    expect(settled).toHaveBeenCalledWith({ accepted: 3, rejected: 0, dropped: 0, replaced: false });
    expect(controls()?.hidden).toBe(true);
    expect(rowsShown(pane).map(([mark]) => mark)).toEqual(["", "", ""]);
    const flashed = [...pane.element.querySelectorAll("tbody tr")].filter((tr) => tr.querySelector("td.flash"));
    expect(flashed.map((tr) => tr.querySelector(".data-table-value")?.textContent)).toEqual(["1A", "4B"]);
  });

  it("leaves the Table as it was on Reject", async () => {
    const { pane, announce, button, scheduleSave } = await open();
    const settled = vi.fn();
    pane.propose(edit(), settled);
    button("Reject")?.click();

    expect(scheduleSave).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith("Rejected the assistant's change.");
    expect(settled).toHaveBeenCalledWith({ accepted: 0, rejected: 3, dropped: 0, replaced: false });
    expect(rowsShown(pane).map(([, shot]) => shot)).toEqual(["1A", "1B", "2A"]);
  });

  it("applies an Editing change at once, keeping a cell the user changed since the read", async () => {
    const mine = { id: "r_1a", values: { shot: "1A", status: "Shot", lens: "35mm" } };
    const { pane, announce, saved } = await open({ ...SHOTS, rows: [mine, ...SHOTS.rows.slice(1)] });
    const settled = vi.fn();
    expect(pane.propose(edit(), settled, true)).toBe(3);

    expect(saved()?.rows.map((row) => [row.values.shot, row.values.status])).toEqual([
      ["1A", "Shot"],
      ["1B", "Draft"],
      ["4B", "Draft"],
    ]);
    expect(announce).toHaveBeenCalledWith("The assistant changed 2 entries and kept 1 edit of yours.");
    expect(settled).toHaveBeenCalledWith({
      accepted: 2,
      rejected: 0,
      dropped: 1,
      replaced: false,
      note: '(The user had changed these in "shots.table.html" since you read it, so theirs stayed: `status` in row `r_1a`.)',
    });
  });

  it("shows a Table's list while a change waits or once one lands, keeping the layout picked for it", async () => {
    const { pane, button, saveLayout } = await open({ ...SHOTS, localLayout: "cards" });
    pane.propose(edit(), vi.fn());
    expect(pane.element.querySelector(".data-cards-card")).toBeNull();
    expect(pane.layout?.current()).toBe("list");
    button("Reject")?.click();
    expect(pane.layout?.current()).toBe("cards");
    expect(pane.element.querySelector(".data-cards-card")).not.toBeNull();

    pane.propose(edit(), vi.fn(), true);
    expect(pane.layout?.current()).toBe("list");
    expect(pane.element.querySelector(".data-cards-card")).toBeNull();
    expect(saveLayout).not.toHaveBeenCalled();
  });

  it("takes an applied change back on Undo, a row given a fresh id included", async () => {
    const mine = { id: "r_4b", values: { shot: "9A", status: "Draft", lens: "" } };
    const { pane, announce, saved } = await open({ ...SHOTS, rows: [...SHOTS.rows, mine] });
    const settled = vi.fn();
    pane.propose(edit(), settled, true);
    const landed = saved()?.rows ?? [];
    const fresh = landed.find((row) => row.values.shot === "4B")?.id;
    expect(fresh).not.toBe("r_4b");
    expect(landed.map((row) => row.values.shot)).toEqual(["1A", "1B", "4B", "9A"]);
    expect(settled.mock.calls[0][0].note).toBe(
      `(Your new rows whose ids the user had used took fresh ones: \`r_4b\` is \`${fresh}\`.)`,
    );

    const { before, newContent } = edit();
    pane.propose({ ...edit(), before: newContent, newContent: before }, vi.fn(), true);
    expect(saved()?.rows).toEqual([...SHOTS.rows, mine]);
    expect(announce).toHaveBeenLastCalledWith("Undid the assistant's change to 3 entries.");
  });

  it("draws a waiting change again when its Table is shown again, and decides it only there", async () => {
    const { pane } = await open();
    const settled = vi.fn();
    pane.propose(edit(), settled);
    pane.clearInput();
    expect(pane.decideProposal(SHOTS.path, false)).toBe(false);

    await pane.setInput({ kind: "table", path: SHOTS.path }, current);
    expect(rowsShown(pane).map(([mark]) => mark)).toEqual(["changed", "", "removed", "added"]);
    expect(pane.decideProposal(SHOTS.path, false)).toBe(true);
    expect(settled).toHaveBeenCalledWith({ accepted: 0, rejected: 3, dropped: 0, replaced: false });
  });

  // jsdom has no scrollIntoView; this records what a shown line brings into view.
  function scrolls() {
    const scrolled = vi.fn<(this: Element) => void>(function (this: Element) {});
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: scrolled, configurable: true });
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
    return () => scrolled.mock.contexts.at(-1);
  }
  const shotOf = (el: Element | undefined) => el?.closest("tr")?.querySelector(".data-table-value")?.textContent;

  it("lists each entry the change touches for the card, the line shown marked and brought into view", async () => {
    const scrolled = scrolls();
    const { pane } = await open();
    const onLines = vi.fn();
    pane.propose(edit(), vi.fn(), false, onLines);

    expect(onLines).toHaveBeenLastCalledWith({
      lines: [
        { target: "r_1a", name: "1A · Status", kind: "changed", said: "Draft → Scheduled" },
        { target: "r_2a", name: "2A", kind: "removed", said: "removed" },
        { target: "r_4b", name: "4B", kind: "added", said: "added" },
      ],
      current: 0,
    });
    const marked = () =>
      [...pane.element.querySelectorAll("tbody tr")].filter((tr) => tr.querySelector(".table-review-current"));
    expect(marked().map(shotOf)).toEqual(["1A"]);
    expect(shotOf(scrolled())).toBe("1A");

    expect(pane.showProposalLine(SHOTS.path, 2)).toBe(true);
    expect(onLines.mock.lastCall?.[0].current).toBe(2);
    expect(marked().map(shotOf)).toEqual(["4B"]);
    expect(shotOf(scrolled())).toBe("4B");
    expect(pane.showProposalLine(SHOTS.path, 3)).toBe(false);
    expect(pane.showProposalLine("other.table.html", 0)).toBe(false);
  });

  it("marks no line in Edited, and shows Changes again for a line picked there", async () => {
    const { pane, controls } = await open();
    const onLines = vi.fn();
    pane.propose(edit(), vi.fn(), false, onLines);
    controls()?.querySelector<HTMLButtonElement>(".edit-proposal-show-edited")?.click();
    expect(onLines.mock.lastCall?.[0].current).toBe(-1);
    expect(pane.element.querySelector(".table-review-current")).toBeNull();

    pane.showProposalLine(SHOTS.path, 1);
    expect(rowsShown(pane).map(([mark]) => mark)).toEqual(["changed", "", "removed", "added"]);
    expect(onLines.mock.lastCall?.[0].current).toBe(1);
  });

  it("names a cell the user kept, and a column the change adds with its values", async () => {
    const mine = { id: "r_1a", values: { shot: "1A", status: "Shot", lens: "35mm" } };
    const { pane } = await open({ ...SHOTS, rows: [mine, ...SHOTS.rows.slice(1)] });
    const onLines = vi.fn();
    const columns = [...SHOTS.columns, { id: "take", label: "Take", type: "text" as const }];
    const rows = THEIRS.rows.map((row) => ({ ...row, values: { ...row.values, take: "1" } }));
    pane.propose(edit(tableOf(rows, columns)), vi.fn(), false, onLines);

    const lines = onLines.mock.lastCall?.[0].lines.map(({ name, said }: { name: string; said: string }) => [
      name,
      said,
    ]);
    expect(lines).toEqual([
      ["Take", "column added"],
      ["1A · Status", "yours kept"],
      ["2A", "removed"],
      ["4B", "added"],
    ]);
  });

  it("brings a decided change's entry into view, flashed, for a line picked on the card", async () => {
    const scrolled = scrolls();
    const { pane } = await open();
    pane.propose(edit(), vi.fn(), true);

    expect(pane.showProposalLine(SHOTS.path, 0, "r_4b")).toBe(true);
    expect(shotOf(scrolled())).toBe("4B");
    const row = [...pane.element.querySelectorAll("tbody tr")].find(
      (tr) => shotOf(tr.firstElementChild ?? undefined) === "4B",
    );
    expect(row?.querySelector(".data-table-value")?.closest("td")?.classList.contains("flash")).toBe(true);
    expect(row?.querySelector(".row-gutter")?.classList.contains("flash")).toBe(false);
    expect(pane.showProposalLine(SHOTS.path, 0, "r_gone")).toBe(false);
  });

  it("puts back a column the change removes, struck through with the values the Table has", async () => {
    const { pane, controls } = await open();
    const rows = SHOTS.rows.map((row) => ({ ...row, values: { shot: row.values.shot, status: row.values.status } }));
    expect(pane.propose(edit(tableOf(rows, SHOTS.columns.slice(0, 2))), vi.fn())).toBe(1);

    const headers = () => [...pane.element.querySelectorAll("thead th:not(.row-gutter)")].map((th) => th.textContent);
    expect(headers()).toEqual(["Shot", "Status", "Lens"]);
    expect(pane.element.querySelector(".table-review-column.removed")?.textContent).toBe("Lens");
    const struck = [...pane.element.querySelectorAll(".table-review-cell.removed")].map((cell) => cell.textContent);
    expect(struck).toEqual(["35mm", "50mm", "24mm"]);

    controls()?.querySelector<HTMLButtonElement>(".edit-proposal-show-edited")?.click();
    expect(headers()).toEqual(["Shot", "Status"]);
  });
});
