// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDialogService } from "../../../web/services/dialog.ts";
import { createFormats } from "../../../web/services/formats.ts";
import { createStagePreview } from "../../../web/services/stagePreview.ts";

// Files a side panel shows over the editor, its groups and their tab strips
// as one: a root's entries, each with its ⋮, a thread's images, each named by
// its name, or pictures still on this computer; one shown at a time.

afterEach(() => {
  document.body.innerHTML = "";
});

function setUp() {
  document.body.innerHTML = `<button id="opener"></button><div id="strips"></div><div id="pane-host"></div>`;
  const host = document.getElementById("pane-host") as HTMLElement;
  const strips = document.getElementById("strips") as HTMLElement;
  const preview = createStagePreview({
    host,
    covers: [strips, host],
    context: () => "art",
    loadFile: vi.fn(),
    formats: createFormats(),
    contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
    dialog: createDialogService(),
    openPath: vi.fn(),
  });
  const boxes = () => [...host.querySelectorAll<HTMLElement>(":scope > .stage-preview")];
  // Each source's overlay in the one box: whether it shows.
  const shown = () => [...host.querySelectorAll<HTMLElement>(".file-preview")].map((overlay) => !overlay.hidden);
  const press = (box: HTMLElement, key: string) =>
    box.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  return { host, strips, preview, boxes, shown, press };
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
    const { preview, boxes, shown } = setUp();
    preview.showFiles(["renders/dawn.png"], 0);
    preview.showChatImages([{ thread: "c1", name: "fox.png" }], 0);
    expect(shown()).toEqual([false, true]);
    expect(boxes()[0].querySelector(".media-hud-more")).toBeNull();

    preview.showFiles(["renders/dusk.png"], 0);
    expect(boxes()).toHaveLength(1);
    expect(shown()).toEqual([true, false]);
  });

  it("closes at the ask only when it shows that very file, of its own kind", () => {
    const { preview, shown } = setUp();
    expect(preview.closeIfShowing({ path: "renders/dawn.png" })).toBe(false);

    preview.showFiles(["renders/dawn.png", "renders/dusk.png"], 0);
    expect(preview.closeIfShowing({ path: "renders/dusk.png" })).toBe(false);
    expect(preview.closeIfShowing({ thread: "c1", name: "renders/dawn.png" })).toBe(false);
    expect(preview.closeIfShowing({ path: "renders/dawn.png" })).toBe(true);
    expect(shown()).toEqual([false]);

    preview.showChatImages([{ thread: "c1", name: "fox.png" }], 0);
    expect(preview.closeIfShowing({ thread: "c2", name: "fox.png" })).toBe(false);
    expect(preview.closeIfShowing({ thread: "c1", name: "fox.png" })).toBe(true);

    preview.showPictures([{ name: "a.png", url: "blob:a" }], 0);
    expect(preview.closeIfShowing({ url: "blob:b" })).toBe(false);
    expect(preview.closeIfShowing({ url: "blob:a" })).toBe(true);
    expect(shown()).toEqual([false, false, false]);
  });

  it("covers the tab strips and the groups as one box", () => {
    const { host, strips, preview, boxes } = setUp();
    const at = (left: number, top: number, width: number, height: number) => () =>
      DOMRect.fromRect({ x: left, y: top, width, height });
    strips.getBoundingClientRect = at(240, 0, 800, 40);
    host.getBoundingClientRect = at(240, 40, 800, 600);
    preview.showPictures([{ name: "fox.png", url: "blob:fox" }], 0);
    const { left, top, width, height } = boxes()[0].style;
    expect([left, top, width, height]).toEqual(["240px", "0px", "800px", "640px"]);
  });

  it("shows pictures still on this computer by their names, two of one name apart, dragging none", () => {
    const { preview, boxes, press } = setUp();
    preview.showPictures(
      [
        { name: "Pasted image.png", url: "blob:first" },
        { name: "Pasted image.png", url: "blob:second" },
      ],
      1,
    );
    const [box] = boxes();
    const img = () => box.querySelector<HTMLImageElement>(".file-preview-frame img");
    expect(img()?.getAttribute("src")).toBe("blob:second");
    expect(box.querySelector(".media-hud-name")?.textContent).toBe("Pasted image.png");
    expect(box.querySelector(".media-hud-more")).toBeNull();
    press(box, "ArrowLeft");
    expect(img()?.getAttribute("src")).toBe("blob:first");

    const transfer = { effectAllowed: "all", setData: vi.fn() } as unknown as DataTransfer;
    const drag = new Event("dragstart", { bubbles: true, cancelable: true });
    Object.assign(drag, { dataTransfer: transfer });
    img()?.dispatchEvent(drag);
    expect(transfer.effectAllowed).toBe("none");
    expect(transfer.setData).not.toHaveBeenCalled();
  });
});
