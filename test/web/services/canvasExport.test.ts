// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { type CanvasExportDeps, exportCanvas, leftOutText } from "../../../web/services/canvasExport.ts";
import type { DialogService, FormField, FormOptions } from "../../../web/services/dialog.ts";

describe("leftOutText", () => {
  it("names each layer left out and why", () => {
    expect(leftOutText([{ name: "Logo", why: "missing" }])).toBe(
      'The export will leave out one layer: "Logo" (its image isn\'t in the space).',
    );
    expect(
      leftOutText([
        { name: "Logo", why: "missing" },
        { name: "Shadow", why: "undrawn" },
        { name: "Glow", why: "undrawn" },
      ]),
    ).toBe(
      'The export will leave out 3 layers: "Logo" (its image isn\'t in the space), "Shadow" (Pragma can\'t draw it) and "Glow" (Pragma can\'t draw it).',
    );
  });
});

// A dialog whose form submits `typed`, and the deps an export reaches.
function setup(
  typed: { name: string; type?: string; folder?: string; transparency?: string; quality?: string; target?: string },
  taken: string[] = [],
) {
  const answers: unknown[] = [];
  const dialog = {
    confirm: vi.fn(async () => true),
    form: vi.fn(async (options: FormOptions) => {
      const values = { type: "png", folder: "art", transparency: "true", quality: "90", target: "space", ...typed };
      answers.push(await options.submit?.(values));
      return values;
    }),
  } as unknown as DialogService & { confirm: ReturnType<typeof vi.fn>; form: ReturnType<typeof vi.fn> };
  const picture = new Blob(["png"]);
  const deps = {
    dialog: () => dialog,
    fetchPicture: vi.fn(async () => picture),
    upload: vi.fn(async () => undefined),
    download: vi.fn(),
    roots: vi.fn(async () => []),
    namesIn: vi.fn(async () => taken),
  } satisfies CanvasExportDeps;
  return { dialog, deps, picture, answers };
}

describe("exportCanvas", () => {
  it("writes the saved canvas's picture as a new PNG, named from the canvas and beside it", async () => {
    const { dialog, deps, picture } = setup({ name: "poster" });
    expect(await exportCanvas(deps, "art/poster.canvas.html", [])).toEqual({ name: "poster.png", target: "space" });
    expect(dialog.confirm).not.toHaveBeenCalled();
    const [{ fields }] = dialog.form.mock.calls[0] as [FormOptions];
    expect(fields.map((field) => [field.id, field.value])).toEqual([
      ["name", "poster"],
      ["type", undefined],
      ["transparency", "true"],
      ["quality", undefined],
      ["target", undefined],
      ["folder", undefined],
    ]);
    expect(deps.fetchPicture).toHaveBeenCalledWith("art/poster.canvas.html", { type: "png" });
    expect(deps.upload).toHaveBeenCalledWith("art", "poster.png", picture);
  });

  it("writes the type picked, under its own extension", async () => {
    const jpeg = setup({ name: "poster", type: "jpeg" }, ["poster.png"]);
    expect(await exportCanvas(jpeg.deps, "art/poster.canvas.html", [])).toEqual({
      name: "poster.jpg",
      target: "space",
    });
    expect(jpeg.deps.fetchPicture).toHaveBeenCalledWith("art/poster.canvas.html", { type: "jpeg", quality: 90 });
    expect(jpeg.deps.upload).toHaveBeenCalledWith("art", "poster.jpg", jpeg.picture);

    const webp = setup({ name: "poster.webp", type: "webp" });
    expect(await exportCanvas(webp.deps, "art/poster.canvas.html", [])).toEqual({
      name: "poster.webp",
      target: "space",
    });
    expect(webp.deps.fetchPicture).toHaveBeenCalledWith("art/poster.canvas.html", { type: "webp", quality: 90 });
  });

  it("asks for the quality and the transparency set, each only of a type that takes it", async () => {
    const asked = async (type: string) => {
      const { deps } = setup({ name: "poster", type, transparency: "false", quality: "40" });
      await exportCanvas(deps, "art/poster.canvas.html", []);
      return deps.fetchPicture.mock.calls[0];
    };
    const at = "art/poster.canvas.html";
    expect(await asked("png")).toEqual([at, { type: "png", opaque: true }]);
    expect(await asked("jpeg")).toEqual([at, { type: "jpeg", quality: 40 }]);
    expect(await asked("webp")).toEqual([at, { type: "webp", quality: 40, opaque: true }]);
  });

  it("offers PNG first, and shows the extension and what each type does to the picture", async () => {
    const { dialog, deps } = setup({ name: "poster" });
    await exportCanvas(deps, "art/poster.canvas.html", []);
    const [{ fields }] = dialog.form.mock.calls[0] as [FormOptions];
    const [name, type] = fields;
    expect(type.choices?.map(({ label }) => label)).toEqual(["PNG", "JPEG", "WebP"]);
    const shown = (text: FormField["suffix"], picked: string, transparency = "true") =>
      typeof text === "function" ? text({ type: picked, transparency }) : text;
    expect(["png", "jpeg", "webp"].map((picked) => shown(name.suffix, picked))).toEqual([".png", ".jpg", ".webp"]);
    expect(["png", "jpeg", "webp"].map((picked) => shown(type.description, picked))).toEqual([
      "",
      "A smaller file. Transparent areas turn white.",
      "A smaller file that keeps transparency.",
    ]);
    expect(["png", "webp"].map((picked) => shown(type.description, picked, "false"))).toEqual([
      "Transparent areas turn white.",
      "A smaller file. Transparent areas turn white.",
    ]);
    const shows = (picked: string) =>
      fields.filter(({ when }) => when?.({ type: picked, transparency: "true", target: "device" })).map(({ id }) => id);
    expect(shows("png")).toEqual(["transparency"]);
    expect(shows("jpeg")).toEqual(["quality"]);
    expect(shows("webp")).toEqual(["transparency", "quality"]);
  });

  it("never writes over a file, and asks for another name", async () => {
    const { deps, answers } = setup({ name: "Poster.PNG" }, ["poster.png"]);
    expect(await exportCanvas(deps, "art/poster.canvas.html", [])).toBeUndefined();
    expect(answers).toEqual(['"Poster.png" is already in that folder.']);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("says why a canvas couldn't be drawn, and writes nothing", async () => {
    const { deps, answers } = setup({ name: "poster" });
    deps.fetchPicture.mockRejectedValueOnce(new Error("Its size is too large to draw."));
    expect(await exportCanvas(deps, "art/poster.canvas.html", [])).toBeUndefined();
    expect(answers).toEqual(["Its size is too large to draw."]);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("downloads to the device, whatever a folder of the space holds, and writes nothing there", async () => {
    const { deps, picture } = setup({ name: "poster", type: "jpeg", target: "device" }, ["poster.jpg"]);
    expect(await exportCanvas(deps, "art/poster.canvas.html", [])).toEqual({ name: "poster.jpg", target: "device" });
    expect(deps.download).toHaveBeenCalledWith("poster.jpg", picture);
    expect(deps.upload).not.toHaveBeenCalled();
    expect(deps.namesIn).not.toHaveBeenCalled();
  });

  it("refuses a name no file can have on the device too", async () => {
    const { deps, answers } = setup({ name: "a/b", target: "device" });
    expect(await exportCanvas(deps, "art/poster.canvas.html", [])).toBeUndefined();
    expect(answers).toEqual(["A name can't contain a slash."]);
    expect(deps.download).not.toHaveBeenCalled();
  });

  it("starts on the space, tells the form when the device is picked, and hides the folder then", async () => {
    const { dialog, deps } = setup({ name: "poster" });
    await exportCanvas(deps, "art/poster.canvas.html", []);
    const [{ fields }] = dialog.form.mock.calls[0] as [FormOptions];
    const target = fields.find(({ id }) => id === "target")?.control;
    const folder = fields.find(({ id }) => id === "folder");
    const told = vi.fn();
    target?.element.addEventListener("input", told);
    const pressed = () =>
      [...(target?.element.querySelectorAll("button") ?? [])].map((button) => [
        button.textContent,
        button.getAttribute("aria-pressed"),
      ]);
    expect(target?.value()).toBe("space");
    expect(target?.element.getAttribute("aria-label")).toBe("Save to");
    expect(folder?.when?.({ target: "space" })).toBe(true);

    target?.element.querySelectorAll("button")[1].click();
    expect(pressed()).toEqual([
      ["Space", "false"],
      ["This device", "true"],
    ]);
    expect(told).toHaveBeenCalledTimes(1);
    expect(target?.value()).toBe("device");
    expect(folder?.when?.({ target: "device" })).toBe(false);
  });

  it("stops when the user won't leave a layer out", async () => {
    const { dialog, deps } = setup({ name: "poster" });
    dialog.confirm.mockResolvedValueOnce(false);
    expect(await exportCanvas(deps, "art/poster.canvas.html", [{ name: "Logo", why: "missing" }])).toBeUndefined();
    expect(dialog.form).not.toHaveBeenCalled();
    expect(deps.fetchPicture).not.toHaveBeenCalled();
  });
});
