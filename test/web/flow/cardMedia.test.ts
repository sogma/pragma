// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { inlineMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import { fullCanvasPicture } from "../../../web/flow/canvasPreviews.ts";
import { mediaDrawing } from "../../../web/flow/cardMedia.ts";
import { livePicture } from "../../../web/flow/livePictures.ts";

vi.mock("../../../web/flow/canvasPreviews.ts", () => ({ fullCanvasPicture: vi.fn() }));
vi.mock("../../../web/flow/livePictures.ts", () => ({ livePicture: vi.fn() }));

it("reports the original arriving and decoding separately while a Flow preview is open", async () => {
  const small = inlineMedia("image/png", "AAAA");
  const original = inlineMedia("image/png", "BBBB");
  const full = Promise.withResolvers<Media>();
  vi.mocked(fullCanvasPicture).mockReturnValueOnce(full.promise);
  const show = vi.fn();
  vi.mocked(livePicture).mockReturnValueOnce({ el: document.createElement("canvas"), show });
  const progress = vi.fn();
  mediaDrawing(small).draw(vi.fn(), progress);
  expect(show).toHaveBeenCalledExactlyOnceWith(small);
  expect(progress).not.toHaveBeenCalled();

  full.resolve(original);
  await full.promise;
  expect(show).toHaveBeenLastCalledWith(original);
  expect(progress).toHaveBeenCalledExactlyOnceWith("loaded");
  vi.mocked(livePicture).mock.calls[0][1]?.decoded?.();
  expect(progress.mock.calls).toEqual([["loaded"], ["decoded"]]);
});
