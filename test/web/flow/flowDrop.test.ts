// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { dragConsents, wireFlowDrop } from "../../../web/flow/flowDrop.ts";

function drop(pane: HTMLElement, path: string): void {
  const event = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, "dataTransfer", { value: { getData: () => path, files: [] } });
  pane.dispatchEvent(event);
}

describe("a tree drop onto empty pane", () => {
  // A vector image is not a raster image, and no Load node takes one.
  it("makes a Load Image node for a raster image, and nothing for a vector image", () => {
    const pane = document.createElement("div");
    const createNode = vi.fn();
    wireFlowDrop(pane, { transform: () => [0, 0, 1], flowPath: () => "story.flow.html", createNode });

    drop(pane, "art/cover.png");
    expect(createNode).toHaveBeenCalledExactlyOnceWith("loadImage", expect.any(Number), expect.any(Number), {
      imagePath: "art/cover.png",
    });

    createNode.mockClear();
    drop(pane, "art/logo.svg");
    expect(createNode).not.toHaveBeenCalled();
  });

  // A library hands a Flow only its raster images and clips.
  it("makes a Load Canvas node for a space's canvas, and nothing for a library's", () => {
    const pane = document.createElement("div");
    const createNode = vi.fn();
    wireFlowDrop(pane, { transform: () => [0, 0, 1], flowPath: () => "story.flow.html", createNode });

    drop(pane, "art/poster.canvas.html");
    expect(createNode).toHaveBeenCalledExactlyOnceWith("loadCanvas", expect.any(Number), expect.any(Number), {
      canvasPath: "art/poster.canvas.html",
    });
    createNode.mockClear();
    drop(pane, "lib:footage/poster.canvas.html");
    expect(createNode).not.toHaveBeenCalled();
  });

  it("makes a Load Video node for a clip, a library's included", () => {
    const pane = document.createElement("div");
    const createNode = vi.fn();
    wireFlowDrop(pane, { transform: () => [0, 0, 1], flowPath: () => "story.flow.html", createNode });

    drop(pane, "shots/take.mov");
    expect(createNode).toHaveBeenCalledExactlyOnceWith("loadVideo", expect.any(Number), expect.any(Number), {
      videoPath: "shots/take.mov",
    });
    createNode.mockClear();
    drop(pane, "lib:footage/take.mp4");
    expect(createNode).toHaveBeenCalledExactlyOnceWith("loadVideo", expect.any(Number), expect.any(Number), {
      videoPath: "lib:footage/take.mp4",
    });
  });

  it("makes a LUT node for a LUT file, a library's included", () => {
    const pane = document.createElement("div");
    const createNode = vi.fn();
    wireFlowDrop(pane, { transform: () => [0, 0, 1], flowPath: () => "tools/story.flow.html", createNode });

    drop(pane, "tools/looks/teal.cube");
    drop(pane, "lib:film/teal.cube");
    expect(createNode.mock.calls.map(([type, , , seed]) => [type, seed])).toEqual([
      ["lut", { lutPath: "looks/teal.cube" }],
      ["lut", { lutPath: "lib:film/teal.cube" }],
    ]);
  });

  // Load Class reads no library's Class.
  it("makes a Load Class node for a space's Class, and nothing for a library's", () => {
    const pane = document.createElement("div");
    const createNode = vi.fn();
    wireFlowDrop(pane, { transform: () => [0, 0, 1], flowPath: () => "tools/story.flow.html", createNode });

    drop(pane, "tools/movie/world-elements.class.html");
    expect(createNode).toHaveBeenCalledExactlyOnceWith("loadClass", expect.any(Number), expect.any(Number), {
      classPath: "movie/world-elements.class.html",
    });
    createNode.mockClear();
    drop(pane, "lib:kit/shots.class.html");
    expect(createNode).not.toHaveBeenCalled();
  });
});

describe("what a drag consents to", () => {
  it("is the read of the one file dragged, never a Class's rows", () => {
    expect(dragConsents({ type: "loadNote", config: { notePath: "notes/a.md" } })).toEqual([
      { type: "readFile", path: "notes/a.md" },
    ]);
    expect(dragConsents({ type: "lut", config: { lutPath: "looks/teal.cube" } })).toEqual([
      { type: "readFile", path: "looks/teal.cube" },
    ]);
    expect(dragConsents({ type: "loadClass", config: { classPath: "movie/world-elements.class.html" } })).toEqual([]);
  });
});
