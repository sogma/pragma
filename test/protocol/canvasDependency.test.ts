import { assert, describe, expect, it } from "vitest";
import { canvasDependencyProblem } from "../../src/protocol/canvasDependency.ts";
import { parseCanvasFile } from "../../src/protocol/canvasFile.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";

const node: FlowNodeInstance = {
  id: "card",
  type: "loadCanvas",
  position: { x: 0, y: 0 },
  config: {
    canvasPath: "card.canvas.html",
    layers: [
      { id: "title", name: "Headline", kind: "text" },
      { id: "photo", name: "Portrait", kind: "image" },
    ],
  },
};

function problem(layers: string, ...wired: string[]) {
  const canvas = parseCanvasFile(`<html data-format="canvas" data-format-version="0.5"><body>
    <ol data-role="layers" data-width="320" data-height="180">${layers}</ol>
  </body></html>`);
  assert.isDefined(canvas);
  return canvasDependencyProblem(node, new Set(wired), canvas);
}

describe("Load Canvas dependencies", () => {
  const title = '<li data-type="text" data-id="title" data-name="New name">Draft</li>';
  const photo = '<li data-id="photo" data-name="New name" data-src="face.png"></li>';

  it("accepts renamed pins with identical labels in a hidden group, including the default image kind", () => {
    const group = `<li data-type="group" data-visibility="hidden"><ol>${title}${photo}</ol></li>`;
    expect(problem(group, "title.text", "photo.image")).toBeUndefined();
  });

  it("accepts missing and retyped unwired layers, including a canvas drawing entirely from defaults", () => {
    expect(problem(title, "title.text")).toBeUndefined();
    expect(problem(`${title}<li data-id="photo" data-type="text">New</li>`, "title.text")).toBeUndefined();
    expect(problem("")).toBeUndefined();
  });

  it("reports the saved name and pin when a replacement layer is removed, even if its name survives", () => {
    expect(problem('<li data-type="text" data-id="other" data-name="Headline">Draft</li>', "title.text")).toContain(
      '"Headline" (title.text)',
    );
  });

  it("rejects a wired id shared with a group and ignores the same ambiguity on an unwired layer", () => {
    const shared = `<li data-type="group" data-id="photo"><ol>${photo}</ol></li>`;
    expect(problem(title + shared, "title.text", "photo.image")).toContain('share the id of the wired pin "Portrait"');
    expect(problem(title + shared, "title.text")).toBeUndefined();
  });

  it("rejects a changed layer kind in either direction", () => {
    expect(problem('<li data-id="title" data-src="face.png"></li>', "title.text")).toContain("expects a text layer");
    expect(problem('<li data-id="photo" data-type="text">Draft</li>', "photo.image")).toContain("expects an image");
  });

  it("rejects a canvas that cannot be drawn but allows a readable, write-protected canvas", () => {
    const canvas = parseCanvasFile("");
    assert.isDefined(canvas);
    const wired = new Set<string>();
    expect(canvasDependencyProblem(node, wired, { ...canvas, width: 0 })).toContain("no size");
    expect(canvasDependencyProblem(node, wired, { ...canvas, width: 20_000, height: 20_000 })).toContain("too large");
    expect(canvasDependencyProblem(node, wired, { ...canvas, readOnly: "Newer format" })).toBeUndefined();
  });
});
