import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bundled } from "../../src/config/bundled.ts";
import { parseCanvasFile, writeCanvas } from "../../src/protocol/canvasFile.ts";
import { canvasPinId, canvasPinLayers } from "../../src/protocol/loadCanvasNode.ts";

const reference = readFileSync(new URL("../../docs/canvas.md", import.meta.url), "utf8");

describe("docs/canvas.md", () => {
  it("shows an editable Canvas whose markup survives a save", () => {
    const html = /^```html\n([\s\S]*?\n)```$/m.exec(reference)?.[1];
    expect.assert(html);
    const canvas = parseCanvasFile(html);
    expect.assert(canvas);
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.problems).toEqual([]);
    expect(canvas.undrawn).toEqual([]);
    expect(writeCanvas(canvas, canvas, "poster.canvas.html")).toBe(html);
  });

  it("names the title pin of the example poster", () => {
    const poster = path.join(bundled.space, "projects/getting-started/poster.canvas.html");
    const canvas = parseCanvasFile(readFileSync(poster, "utf8"));
    expect.assert(canvas);
    const title = canvasPinLayers(canvas.layers).find((layer) => layer.kind === "text");
    expect.assert(title);
    expect(reference).toContain(`\`${canvasPinId(title)}\``);
  });
});
