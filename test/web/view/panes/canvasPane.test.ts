// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasFileResponse, CanvasLayerImage } from "../../../../src/protocol/api.ts";
import { type CanvasLayer, newCanvasHtml } from "../../../../src/protocol/canvasFile.ts";
import { stillFileUrl } from "../../../../web/core/apiClient.ts";
import type { DialogService } from "../../../../web/services/dialog.ts";
import { type CanvasPaneDeps, createCanvasPane } from "../../../../web/view/panes/canvasPane.ts";

// The gestures need a page laid out, which a test has none of; the pane
// only hands them a viewport.
vi.mock("../../../../web/lib/panZoom.ts", () => ({
  createPanZoom: () => ({
    setViewport: vi.fn(async () => true),
    scaleTo: vi.fn(async () => true),
    destroy: vi.fn(),
  }),
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const PATH = "poster.canvas.html";

// Each image's size as a probe reads it, by its still's address.
const naturalSizes = new Map<string, [number, number]>();

beforeEach(() => {
  naturalSizes.clear();
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 0;
      naturalHeight = 0;
      private loaded?: () => void;
      addEventListener(type: string, listener: () => void) {
        if (type === "load") this.loaded = listener;
      }
      set src(url: string) {
        const [width, height] = naturalSizes.get(url) ?? [0, 0];
        this.naturalWidth = width;
        this.naturalHeight = height;
        queueMicrotask(() => this.loaded?.());
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const layer = (fields: Partial<CanvasLayer> & Pick<CanvasLayer, "name" | "src">): Omit<CanvasLayer, "key"> => ({
  x: 0,
  y: 0,
  opacity: 1,
  ...fields,
});

const TOP = layer({ name: "Top", src: "art/top.png", x: 1, y: 1, opacity: 0.8 });
const UNDER = layer({ name: "Under", src: "art/under.png" });

function canvasFile(content: string, images: Record<string, CanvasLayerImage>): CanvasFileResponse {
  return { kind: "canvas", path: PATH, revision: "r1", content, images };
}

function setup(content: string, images: Record<string, CanvasLayerImage> = {}) {
  let found = images;
  const dialog = {
    confirm: vi.fn(async () => false),
    form: vi.fn(async () => null),
  } as unknown as DialogService & { confirm: ReturnType<typeof vi.fn>; form: ReturnType<typeof vi.fn> };
  const deps = {
    loadFile: vi.fn(async () => canvasFile(content, images)),
    fetchImages: vi.fn(async (_path: string, srcs: readonly string[]) => ({
      images: Object.fromEntries(srcs.flatMap((src) => (found[src] ? [[src, found[src]]] : []))),
    })),
    noteRevision: vi.fn(),
    scheduleSave: vi.fn(),
    flush: vi.fn(async () => true),
    dialog: () => dialog,
    contextMenu: { open: vi.fn() },
    openPath: vi.fn(),
    pickImage: vi.fn(),
    fetchPicture: vi.fn(async () => new Blob()),
    upload: vi.fn(async () => undefined),
  } satisfies CanvasPaneDeps;
  const group = {
    element: document.createElement("div"),
    reportReadout: vi.fn(),
    announce: vi.fn(),
    rendered: vi.fn(),
  };
  const pane = createCanvasPane(group, deps);
  document.body.replaceChildren(pane.element, pane.layers as HTMLElement, pane.inspector as HTMLElement);
  const open = () => pane.setInput({ kind: "canvas", path: PATH }, { isCurrent: () => true });
  const stage = () => [...pane.element.querySelectorAll<HTMLElement>(".canvas-box > li")];
  const rows = () =>
    [...(pane.layers?.querySelectorAll(".canvas-layer-row") ?? [])].map((row) => [
      row.querySelector(".canvas-layer-name")?.textContent,
      row.querySelector(".canvas-layer-detail")?.textContent,
    ]);
  const info = () =>
    [...(pane.inspector?.querySelectorAll(".meta-row") ?? [])].map((row) => [
      row.querySelector(".meta-key")?.textContent,
      row.querySelector(".meta-value")?.textContent,
    ]);
  const saved = () => deps.scheduleSave.mock.calls.at(-1)?.[1] as string | undefined;
  const replaceImages = (next: Record<string, CanvasLayerImage>) => {
    found = next;
  };
  return { pane, deps, group, dialog, open, stage, rows, info, saved, replaceImages };
}

const BOTH = {
  "art/top.png": { path: "art/top.png", version: "t1" },
  "art/under.png": { path: "art/under.png", version: "u1" },
};

// The lines of `after` that differ from `before`'s, which keep their count.
function changedLines(before: string, after: string): string[] {
  const old = before.split("\n");
  return after.split("\n").filter((line, index) => line !== old[index]);
}

describe("an open canvas", () => {
  it("draws each layer with its own style, top first, its image as a still under its version", async () => {
    const { open, pane, stage, rows, info, group, deps } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();

    expect(stage().map((item) => item.dataset.name)).toEqual(["Top", "Under"]);
    expect(stage()[0].getAttribute("style")).toBe("left: 1px; top: 1px; opacity: 0.8; z-index: 2");
    expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/top.png", "t1"));
    expect(rows()).toEqual([
      ["Top", "80%"],
      ["Under", ""],
    ]);
    expect(info()).toEqual([
      ["Dimensions", "4 × 4px (1:1)"],
      ["Layers", "2 images"],
      ["Linked", "2 files"],
    ]);
    expect(group.reportReadout).toHaveBeenLastCalledWith("2 layers · 4 × 4");
    expect(deps.noteRevision).toHaveBeenCalledWith(PATH, "r1");
    expect(pane.canEdit()).toBe(true);
  });

  it("saves an opacity change as that layer's data-opacity and style alone", async () => {
    const content = newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH);
    const { open, pane, saved, stage } = setup(content, BOTH);
    await open();
    const slider = pane.layers?.querySelector<HTMLInputElement>('input[aria-label="Opacity"]');
    if (!slider) throw new Error("no opacity slider");

    slider.value = "50";
    slider.dispatchEvent(new Event("input"));
    expect(stage()[0].getAttribute("style")).toContain("opacity: 0.5");
    expect(saved()).toBeUndefined();

    slider.dispatchEvent(new Event("change"));
    const after = saved() ?? "";
    expect(changedLines(content, after)).toEqual([
      '    <li data-name="Top" data-src="art/top.png" data-x="1" data-y="1" data-opacity="0.5" style="left: 1px; top: 1px; opacity: 0.5; z-index: 2"><img src="art/top.png" alt=""></li>',
    ]);
  });

  it("moves a dragged row, restacking the layers", async () => {
    const { open, pane, saved, rows } = setup(newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH), BOTH);
    await open();
    const list = [...(pane.layers?.querySelectorAll<HTMLElement>(".canvas-layer-row") ?? [])];
    for (const [index, row] of list.entries()) {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 200, 40));
    }
    const pointer = (type: string, target: EventTarget, clientY: number) =>
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientY }));

    pointer("pointerdown", list[0], 20);
    pointer("pointermove", window, 100);
    pointer("pointerup", window, 100);

    expect(rows().map(([name]) => name)).toEqual(["Under", "Top"]);
    const after = saved() ?? "";
    expect(after.indexOf('data-name="Under"')).toBeLessThan(after.indexOf('data-name="Top"'));
    expect(after).toContain('data-name="Under" data-src="art/under.png" style="left: 0px; top: 0px; z-index: 2"');
  });

  it("reads a file that isn't a canvas as one it can't open, and edits nothing", async () => {
    const { open, pane, group } = setup("<p>Not a canvas</p>");
    await open();
    expect(pane.element.querySelector(".canvas-notice")?.textContent).toBe("This file isn't a canvas Pragma can read.");
    expect(pane.isOpen()).toBe(false);
    expect(pane.layers?.hasAttribute("data-empty")).toBe(true);
    expect(group.reportReadout).toHaveBeenLastCalledWith("");
  });
});

describe("a canvas Pragma can't fully draw", () => {
  const multiply = `<!DOCTYPE html>
<html data-format="canvas" data-format-version="1.0">
<body>
  <ol data-role="layers" data-width="4" data-height="4">
    <li data-name="Shadow" data-src="art/top.png" data-blend="multiply"></li>
    <li data-name="Under" data-src="art/under.png"></li>
  </ol>
</body>
</html>
`;

  it("opens read-only, says why, and changes nothing", async () => {
    const { open, pane, info, deps } = setup(multiply, BOTH);
    await open();
    expect(pane.isOpen()).toBe(true);
    expect(pane.canEdit()).toBe(false);
    expect(pane.element.querySelector(".canvas-notice")?.textContent).toBe(
      'This canvas is read-only. Layer "Shadow" uses data-blend, which this version of Pragma can\'t draw.',
    );
    expect(pane.layers?.querySelector<HTMLButtonElement>(".canvas-layers-add")?.disabled).toBe(true);
    expect(pane.layers?.querySelector<HTMLInputElement>('input[aria-label="Opacity"]')?.disabled).toBe(true);
    expect(info()).toContainEqual(["Layers", "1 image, 1 Pragma can't draw"]);
    pane.addImage();
    expect(deps.pickImage).not.toHaveBeenCalled();
  });

  it("names the layer an export leaves out before it asks where", async () => {
    const { open, pane, dialog, deps } = setup(multiply, BOTH);
    await open();
    await pane.exportPng();
    expect(deps.flush).toHaveBeenCalledWith(PATH);
    expect(dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'The PNG will leave out one layer: "Shadow" (Pragma can\'t draw it).',
      }),
    );
    expect(dialog.form).not.toHaveBeenCalled();
    expect(deps.upload).not.toHaveBeenCalled();
  });
});

describe("a missing image", () => {
  const content = newCanvasHtml(
    { width: 4, height: 4, layers: [layer({ name: "Logo", src: "art/logo.png" }), UNDER] },
    PATH,
  );
  const UNDER_ONLY = { "art/under.png": BOTH["art/under.png"] };

  it("leaves the canvas editable, its row Missing, and an export names it", async () => {
    const { open, pane, rows, stage, dialog, info } = setup(content, UNDER_ONLY);
    await open();
    expect(pane.canEdit()).toBe(true);
    expect(rows()).toEqual([
      ["Logo", "Missing"],
      ["Under", ""],
    ]);
    expect(stage()[0].querySelector("img")).toBeNull();
    expect(pane.layers?.querySelector(".canvas-layer-settings-body .inline-warning")?.textContent).toBe(
      "art/logo.png isn't in the space. The canvas draws without it.",
    );
    expect(info()).toContainEqual(["Linked", "2 files, 1 missing"]);

    await pane.exportPng();
    expect(dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'The PNG will leave out one layer: "Logo" (its image isn\'t in the space).',
      }),
    );
  });

  it("draws again once relinked, its path written from the canvas's folder", async () => {
    const { open, pane, deps, rows, stage, saved, replaceImages } = setup(content, UNDER_ONLY);
    await open();
    pane.layers?.querySelector<HTMLButtonElement>(".canvas-layer-settings-body .btn")?.click();
    expect(deps.pickImage).toHaveBeenCalledTimes(1);

    replaceImages({ ...UNDER_ONLY, "art/new%20logo.png": { path: "art/new logo.png", version: "n1" } });
    const [, , , onPick] = deps.pickImage.mock.calls[0];
    onPick("art/new logo.png");
    await vi.waitFor(() => expect(saved()).toBeDefined());

    expect(saved()).toContain('data-src="art/new%20logo.png"');
    expect(rows()[0]).toEqual(["Logo", ""]);
    expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/new logo.png", "n1"));
  });
});

describe("an image replaced under an open canvas", () => {
  it("draws its new pixels and keeps the edit not yet saved", async () => {
    const { open, pane, stage, replaceImages } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    const slider = pane.layers?.querySelector<HTMLInputElement>('input[aria-label="Opacity"]');
    if (!slider) throw new Error("no opacity slider");
    slider.value = "50";
    slider.dispatchEvent(new Event("change"));

    replaceImages({ ...BOTH, "art/top.png": { path: "art/top.png", version: "t2" } });
    pane.spaceChanged?.();
    await vi.waitFor(() =>
      expect(stage()[0].querySelector("img")?.getAttribute("src")).toBe(stillFileUrl("art/top.png", "t2")),
    );
    expect(stage()[0].getAttribute("style")).toContain("opacity: 0.5");
  });

  it("is exported only once the canvas is saved", async () => {
    const { open, pane, deps, dialog, group } = setup(
      newCanvasHtml({ width: 4, height: 4, layers: [TOP, UNDER] }, PATH),
      BOTH,
    );
    await open();
    deps.flush.mockResolvedValueOnce(false);
    await pane.exportPng();
    expect(group.announce).toHaveBeenCalledWith("The canvas isn't saved yet, so it can't be exported.");
    expect(dialog.confirm).not.toHaveBeenCalled();
    expect(dialog.form).not.toHaveBeenCalled();
  });
});

describe("adding an image", () => {
  it("sizes an empty canvas to its first image, and centers a later one above the selected layer", async () => {
    const sun = { path: "art/sun.png", version: "s1" };
    const moon = { path: "art/moon.png", version: "m1" };
    naturalSizes.set(stillFileUrl(sun.path, sun.version), [240, 160]);
    naturalSizes.set(stillFileUrl(moon.path, moon.version), [101, 61]);
    const { open, pane, deps, saved, rows, replaceImages } = setup("");
    replaceImages({ "art/sun.png": sun, "art/moon.png": moon });
    await open();
    expect(pane.element.querySelector<HTMLElement>(".canvas-hint")?.hidden).toBe(false);

    const pick = async (target: string) => {
      pane.addImage();
      const [, , , onPick] = deps.pickImage.mock.calls.at(-1) ?? [];
      const before = deps.scheduleSave.mock.calls.length;
      onPick(target);
      await vi.waitFor(() => expect(deps.scheduleSave.mock.calls.length).toBe(before + 1));
    };

    await pick("art/sun.png");
    expect(saved()).toContain('data-width="240" data-height="160"');
    expect(saved()).toContain('<li data-name="sun" data-src="art/sun.png" style="left: 0px; top: 0px; z-index: 1">');

    await pick("art/moon.png");
    expect(saved()).toContain('data-name="moon" data-src="art/moon.png" data-x="69" data-y="49"');
    expect(rows().map(([name]) => name)).toEqual(["moon", "sun"]);
    expect(pane.element.querySelector<HTMLElement>(".canvas-hint")?.hidden).toBe(true);
  });
});
