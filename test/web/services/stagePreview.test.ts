// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDialogService } from "../../../web/services/dialog.ts";
import { createFormats } from "../../../web/services/formats.ts";
import { createStagePreview } from "../../../web/services/stagePreview.ts";

// Files a side panel shows over the open tab: a root's entries, each with its
// ⋮, or a chat's images, each named by its name; one shown at a time.

afterEach(() => {
  document.body.innerHTML = "";
});

function setUp() {
  document.body.innerHTML = `<button id="opener"></button><div id="pane-host"></div>`;
  const host = document.getElementById("pane-host") as HTMLElement;
  const preview = createStagePreview({
    stage: () => ({ host, context: "art" }),
    loadFile: vi.fn(),
    formats: createFormats(),
    contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
    dialog: createDialogService(),
    openPath: vi.fn(),
  });
  const boxes = () => [...host.querySelectorAll<HTMLElement>(":scope > .stage-preview")];
  const shownIn = (box: HTMLElement) => !(box.querySelector<HTMLElement>(".file-preview")?.hidden ?? true);
  const press = (box: HTMLElement, key: string) =>
    box.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  return { host, preview, boxes, shownIn, press };
}

describe("createStagePreview", () => {
  it("shows a root's file with its ⋮, the arrows stepping through the files it came with", () => {
    const { preview, boxes, press } = setUp();
    const opener = document.getElementById("opener") as HTMLButtonElement;
    opener.focus();
    preview.showFiles(["renders/dawn.png", "renders/dusk.png"], 1);
    const [box] = boxes();
    const shownSrc = () => box.querySelector(".file-preview-frame img")?.getAttribute("src");
    expect(shownSrc()).toBe("/api/file/raw?path=renders%2Fdusk.png");
    expect(box.querySelector(".media-hud-name")?.textContent).toBe("dusk.png");
    expect(box.querySelector(".media-hud-more")).not.toBeNull();
    expect(document.activeElement).toBe(box);

    press(box, "ArrowLeft");
    expect(shownSrc()).toBe("/api/file/raw?path=renders%2Fdawn.png");
    press(box, "Escape");
    expect(box.querySelector<HTMLElement>(".file-preview")?.hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it("closes what it shows when it shows something else", () => {
    const { preview, boxes, shownIn } = setUp();
    preview.showFiles(["renders/dawn.png"], 0);
    preview.showChatImages([{ chat: "c1", name: "fox.png" }], 0);
    const [files, chat] = boxes();
    expect(shownIn(files)).toBe(false);
    expect(shownIn(chat)).toBe(true);
    expect(chat.querySelector(".media-hud-more")).toBeNull();

    preview.showFiles(["renders/dusk.png"], 0);
    expect(boxes()).toHaveLength(2);
    expect(shownIn(files)).toBe(true);
    expect(shownIn(chat)).toBe(false);
  });
});
