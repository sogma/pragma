// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Tab } from "../../../../web/core/apiClient.ts";
import type { DialogService } from "../../../../web/services/dialog.ts";
import type { EditorPane } from "../../../../web/services/editorPanes.ts";
import { createTrashPane } from "../../../../web/view/panes/trashPane.ts";
import { fakeContextMenu } from "../../support/fakeContextMenu.ts";
import { testFormats } from "../../support/formats.ts";
import { fakePaneGroup } from "../../support/paneGroup.ts";

const current = { isCurrent: () => true };

// A media kind's pane as the trash is handed it, recording what it was asked
// to show.
function fakeMedia(kind: string) {
  const element = document.createElement("div");
  element.className = `fake-${kind}`;
  const pane = {
    kind,
    element,
    setInput: vi.fn(async (_tab: Tab) => {}),
    clearInput: vi.fn(),
    title: () => undefined,
    dispose: vi.fn(),
  } as unknown as EditorPane & { setInput: ReturnType<typeof vi.fn> };
  return pane;
}

function setup() {
  const image = fakeMedia("image");
  const video = fakeMedia("video");
  const pdf = fakeMedia("pdf");
  const audio = fakeMedia("audio");
  const made = {
    image: vi.fn(() => image),
    video: vi.fn(() => video),
    audio: vi.fn(() => audio),
    pdf: vi.fn(() => pdf),
  };
  const group = fakePaneGroup();
  const pane = createTrashPane(
    {
      readingResolvers: () => ({}) as never,
      formats: testFormats(),
      dialog: {} as DialogService,
      contextMenu: fakeContextMenu(),
      media: made,
    },
    group,
  );
  return { pane, group, image, video, pdf, made };
}

afterEach(() => vi.unstubAllGlobals());

describe("the trash pane", () => {
  it("hands a picture, a clip or a PDF to its kind's pane by its name, made once", async () => {
    const { pane, group, image, video, pdf, made } = setup();
    await pane.setInput({ kind: "trash", name: "cover.png" }, current);
    expect(image.setInput).toHaveBeenCalledWith({ kind: "image", path: "cover.png" }, current);
    expect(pane.element.firstElementChild).toBe(image.element);
    expect(group.rendered).toHaveBeenCalled();

    await pane.setInput({ kind: "trash", name: "take.mov" }, current);
    expect(image.clearInput).toHaveBeenCalled();
    expect(video.setInput).toHaveBeenCalledWith({ kind: "video", path: "take.mov" }, current);
    expect([...pane.element.children]).toEqual([video.element]);

    await pane.setInput({ kind: "trash", name: "script.pdf" }, current);
    expect(pdf.setInput).toHaveBeenCalledWith({ kind: "pdf", path: "script.pdf" }, current);
    await pane.setInput({ kind: "trash", name: "other.png" }, current);
    expect(made.image).toHaveBeenCalledTimes(1);

    pane.dispose();
    for (const each of [image, video, pdf]) expect(each.dispose).toHaveBeenCalled();
  });

  it("draws a note on its page in place of a picture shown before", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          kind: "text",
          path: "gone.md",
          revision: "r",
          content: "Still here.\n",
          documentType: "note",
          toolkits: [],
          classLinks: [],
          fields: [],
        }),
      ),
    );
    const { pane, group, image } = setup();
    await pane.setInput({ kind: "trash", name: "cover.png" }, current);
    await pane.setInput({ kind: "trash", name: "gone.md" }, current);
    expect(image.clearInput).toHaveBeenCalled();
    expect(pane.element.querySelector(".note-page")?.textContent).toContain("Still here.");
    expect(pane.element.contains(image.element)).toBe(false);
    expect(group.reportReadout).toHaveBeenCalledWith(expect.stringContaining("2 words"));
  });
});
