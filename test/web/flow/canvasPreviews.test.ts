import { beforeEach, describe, expect, it, vi } from "vitest";
import { adjustMedia, throughLutFile } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import type { FlowGraph } from "../../../src/protocol/types.ts";
import { requestFlowCanvasPicture } from "../../../web/core/apiClient.ts";
import { canvasPreviews, fullCanvasPicture } from "../../../web/flow/canvasPreviews.ts";

vi.mock("../../../web/core/apiClient.ts", () => ({ requestFlowCanvasPicture: vi.fn() }));

const path = "a.flow.html";
const target = "a.canvas.html";
const replacements = [{ id: "title", name: "Title", text: "Hello" }];
const size = { width: 942, height: 1261 };
const request = vi.mocked(requestFlowCanvasPicture);
const response = (preview: boolean, version = "first") => ({
  kind: "image" as const,
  mediaType: "image/png",
  data: preview ? "AAAA" : "BBBB",
  canvas: { ...size, preview, version },
});
const node = (id: string, type: string) => ({ id, type, position: { x: 0, y: 0 }, config: {} });
const graph: FlowGraph = {
  nodes: [node("card", "loadCanvas"), node("dim", "curves")],
  edges: [{ id: "one", source: "card", sourcePort: "image", target: "dim", targetPort: "media" }],
};

describe("the canvas on a live Flow card", () => {
  beforeEach(() => {
    request.mockReset().mockResolvedValueOnce(response(true)).mockResolvedValueOnce(response(false));
  });

  async function card() {
    const value = await canvasPreviews(path, graph)("card", target, replacements);
    if (!value) throw new Error("Expected a preview");
    return value.picture;
  }

  it("opens the same adjustments on the original picture, only when asked", async () => {
    const lut = fileMedia("space:grade.cube", "e".repeat(64), "text/plain");
    const grade = (image: Media) => throughLutFile(adjustMedia(image, { filter: "invert", amount: 80 }), lut);
    const preview = grade(await card());
    expect(preview).toMatchObject(size);
    const body = { kind: "flow", path, targetPath: target, replacements };
    expect(request).toHaveBeenCalledExactlyOnceWith({ ...body, preview: true }, undefined);
    const full = await fullCanvasPicture(preview);
    expect(full).toEqual(grade(inlineMedia("image/png", "BBBB", size)));
    expect(request).toHaveBeenLastCalledWith(body, undefined);
    expect(full && fullCanvasPicture(full)).toBeUndefined();
  });

  it("refuses to substitute a different canvas revision when opening a preview", async () => {
    request.mockReset().mockResolvedValueOnce(response(true)).mockResolvedValueOnce(response(false, "other"));
    await expect(fullCanvasPicture(await card())).rejects.toThrow("changed since the card was drawn");
  });

  it("does not request another picture when the canvas already fits", async () => {
    const small = response(false);
    request.mockReset().mockResolvedValueOnce({ ...small, canvas: { ...small.canvas, width: 4, height: 4 } });
    expect(fullCanvasPicture(await card())).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(["loadCanvas", "applet"])("keeps the original when an adjustment feeds a %s", (type) => {
    const draw = canvasPreviews(path, {
      nodes: [...graph.nodes, node("other", type)],
      edges: [
        ...graph.edges,
        { id: "two", source: "dim", sourcePort: "media", target: "other", targetPort: "layer.image" },
      ],
    });
    expect(draw("card", target, replacements)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });
});
