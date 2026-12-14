import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { entryDescription } from "../../src/server/descriptions.ts";
import { tempDir } from "../support/isolation.ts";

describe("entryDescription", () => {
  it("reads a Canvas's metadata description, and none from a Canvas without one", async () => {
    const dir = tempDir("pragma-descriptions-");
    const metadata = [{ key: "description", values: ["The summer poster."] }];
    await writeFile(
      path.join(dir, "poster.canvas.html"),
      newCanvasHtml({ width: 10, height: 10, layers: [], metadata }, "poster.canvas.html"),
    );
    await writeFile(
      path.join(dir, "blank.canvas.html"),
      newCanvasHtml({ width: 10, height: 10, layers: [] }, "blank.canvas.html"),
    );
    expect(entryDescription(dir, "poster.canvas.html", "file")).toBe("The summer poster.");
    expect(entryDescription(dir, "blank.canvas.html", "file")).toBeUndefined();
  });
});
