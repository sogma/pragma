// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { type CanvasExportDeps, exportCanvasPng, leftOutText } from "../../../web/services/canvasExport.ts";
import type { DialogService, FormOptions } from "../../../web/services/dialog.ts";

describe("leftOutText", () => {
  it("names each layer left out and why", () => {
    expect(leftOutText([{ name: "Logo", why: "missing" }])).toBe(
      'The PNG will leave out one layer: "Logo" (its image isn\'t in the space).',
    );
    expect(
      leftOutText([
        { name: "Logo", why: "missing" },
        { name: "Shadow", why: "undrawn" },
        { name: "Glow", why: "undrawn" },
      ]),
    ).toBe(
      'The PNG will leave out 3 layers: "Logo" (its image isn\'t in the space), "Shadow" (Pragma can\'t draw it) and "Glow" (Pragma can\'t draw it).',
    );
  });
});

// A dialog whose form submits `typed`, and the deps an export reaches.
function setup(typed: { name: string; folder?: string }, taken: string[] = []) {
  const answers: unknown[] = [];
  const dialog = {
    confirm: vi.fn(async () => true),
    form: vi.fn(async (options: FormOptions) => {
      const values = { name: typed.name, folder: typed.folder ?? "art" };
      answers.push(await options.submit?.(values));
      return values;
    }),
  } as unknown as DialogService & { confirm: ReturnType<typeof vi.fn>; form: ReturnType<typeof vi.fn> };
  const picture = new Blob(["png"]);
  const deps = {
    dialog: () => dialog,
    fetchPicture: vi.fn(async () => picture),
    upload: vi.fn(async () => undefined),
    roots: vi.fn(async () => []),
    namesIn: vi.fn(async () => taken),
  } satisfies CanvasExportDeps;
  return { dialog, deps, picture, answers };
}

describe("exportCanvasPng", () => {
  it("writes the saved canvas's picture as a new PNG, named from the canvas and beside it", async () => {
    const { dialog, deps, picture } = setup({ name: "poster" });
    expect(await exportCanvasPng(deps, "art/poster.canvas.html", [])).toBe("poster.png");
    expect(dialog.confirm).not.toHaveBeenCalled();
    const [{ fields }] = dialog.form.mock.calls[0] as [FormOptions];
    expect(fields.map((field) => ("value" in field ? field.value : undefined))).toEqual(["poster", undefined]);
    expect(deps.fetchPicture).toHaveBeenCalledWith("art/poster.canvas.html");
    expect(deps.upload).toHaveBeenCalledWith("art", "poster.png", picture);
  });

  it("never writes over a file, and asks for another name", async () => {
    const { deps, answers } = setup({ name: "Poster.PNG" }, ["poster.png"]);
    expect(await exportCanvasPng(deps, "art/poster.canvas.html", [])).toBeUndefined();
    expect(answers).toEqual(['"Poster.png" is already in that folder.']);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("says why a canvas couldn't be drawn, and writes nothing", async () => {
    const { deps, answers } = setup({ name: "poster" });
    deps.fetchPicture.mockRejectedValueOnce(new Error("Its size is too large to draw."));
    expect(await exportCanvasPng(deps, "art/poster.canvas.html", [])).toBeUndefined();
    expect(answers).toEqual(["Its size is too large to draw."]);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("stops when the user won't leave a layer out", async () => {
    const { dialog, deps } = setup({ name: "poster" });
    dialog.confirm.mockResolvedValueOnce(false);
    expect(await exportCanvasPng(deps, "art/poster.canvas.html", [{ name: "Logo", why: "missing" }])).toBeUndefined();
    expect(dialog.form).not.toHaveBeenCalled();
    expect(deps.fetchPicture).not.toHaveBeenCalled();
  });
});
