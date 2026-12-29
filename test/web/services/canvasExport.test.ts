// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasExportSettings } from "../../../src/protocol/canvasExports.ts";
import { type CanvasExportDeps, exportCanvas, leftOutText } from "../../../web/services/canvasExport.ts";
import {
  createDialogService,
  type DialogService,
  type FormField,
  type FormOptions,
} from "../../../web/services/dialog.ts";

describe("leftOutText", () => {
  it("names each layer left out and why", () => {
    expect(leftOutText([{ name: "Logo", why: "missing" }])).toBe(
      'The export will leave out one layer: "Logo" (its image isn\'t in the space).',
    );
    expect(leftOutText([{ name: "Sky", why: "missing mask" }])).toBe(
      'The export will leave out one layer: "Sky" (its mask isn\'t in the space).',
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
  typed: {
    name: string;
    type?: string;
    pngDepth?: string;
    exrDepth?: string;
    folder?: string;
    library?: string;
    transparency?: string;
    quality?: string;
    target?: string;
    extent?: string;
  },
  taken: string[] = [],
  libraries: { id: string; writable: boolean }[] = [],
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
    fetchPicture: vi.fn(async (_path: string, _settings: CanvasExportSettings) => picture),
    drawnFrom: vi.fn((): { width: number; height: number } | undefined => undefined),
    upload: vi.fn(async () => undefined),
    download: vi.fn(),
    libraries: vi.fn(async () => libraries),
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
      ["pngDepth", undefined],
      ["exrDepth", undefined],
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

  it("asks for bit depth, quality and transparency only when the selected format takes them", async () => {
    const asked = async (type: string) => {
      const { deps } = setup({
        name: "poster",
        type,
        pngDepth: "16",
        exrDepth: "32",
        transparency: "false",
        quality: "40",
      });
      await exportCanvas(deps, "art/poster.canvas.html", []);
      return deps.fetchPicture.mock.calls[0];
    };
    const at = "art/poster.canvas.html";
    expect(await asked("png")).toEqual([at, { type: "png", depth: 16, opaque: true }]);
    expect(await asked("exr")).toEqual([at, { type: "exr", depth: 32, opaque: true }]);
    expect(await asked("jpeg")).toEqual([at, { type: "jpeg", quality: 40 }]);
    expect(await asked("webp")).toEqual([at, { type: "webp", quality: 40, opaque: true }]);
  });

  it("downloads an OpenEXR as a 16-bit float by default", async () => {
    const { deps, picture } = setup({ name: "poster.EXR", type: "exr", target: "device" });
    await exportCanvas(deps, "art/poster.canvas.html", []);
    expect(deps.fetchPicture).toHaveBeenCalledWith("art/poster.canvas.html", { type: "exr", depth: 16 });
    expect(deps.download).toHaveBeenCalledWith("poster.exr", picture);
  });

  it("offers PNG first, and shows the extension and what each type does to the picture", async () => {
    const { dialog, deps } = setup({ name: "poster" });
    await exportCanvas(deps, "art/poster.canvas.html", []);
    const [{ fields }] = dialog.form.mock.calls[0] as [FormOptions];
    const [name, type] = fields;
    expect(type.choices?.map(({ label }) => label)).toEqual(["PNG", "JPEG", "WebP", "OpenEXR"]);
    const shown = (text: FormField["suffix"], picked: string, transparency = "true") =>
      typeof text === "function" ? text({ type: picked, transparency }) : text;
    expect(["png", "jpeg", "webp", "exr"].map((picked) => shown(name.suffix, picked))).toEqual([
      ".png",
      ".jpg",
      ".webp",
      ".exr",
    ]);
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
    expect(shows("png")).toEqual(["pngDepth", "transparency"]);
    expect(shows("exr")).toEqual(["exrDepth", "transparency"]);
    expect(shows("jpeg")).toEqual(["quality"]);
    expect(shows("webp")).toEqual(["transparency", "quality"]);
  });

  it("names the 3D objects whose picture is out of date before it asks where", async () => {
    const { dialog, deps } = setup({ name: "poster" });
    dialog.confirm.mockResolvedValueOnce(false);
    expect(await exportCanvas(deps, "art/poster.canvas.html", [], ["Chair"])).toBeUndefined();
    expect(dialog.form).not.toHaveBeenCalled();
    expect(dialog.confirm.mock.calls[0][0].message).toBe(
      'The picture of "Chair" is out of date, and the export shows it as it is.',
    );
    dialog.confirm.mockResolvedValueOnce(true);
    await exportCanvas(
      deps,
      "art/poster.canvas.html",
      [{ name: "Lamp", why: "missing picture" }],
      ["Chair", "Vase", "Sign"],
    );
    expect(dialog.confirm.mock.calls[1][0].message).toBe(
      'The export will leave out one layer: "Lamp" (its picture isn\'t in the space). ' +
        'The pictures of "Chair", "Vase" and "Sign" are out of date, and the export shows them as they are.',
    );
    expect(dialog.form).toHaveBeenCalledTimes(1);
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

  // What the dialog opens with: its segments, the one picked, and the folder
  // each place starts at, as its path label says it.
  async function opened(path: string, libraries: { id: string; writable: boolean }[]) {
    const { dialog, deps } = setup({ name: "poster" }, [], libraries);
    await exportCanvas(deps, path, []);
    const [{ fields }] = dialog.form.mock.calls[0] as [FormOptions];
    const control = (id: string) => fields.find((field) => field.id === id)?.control;
    const target = control("target");
    return {
      deps,
      fields,
      target,
      segments: [...(target?.element.querySelectorAll("button") ?? [])],
      folders: { space: control("folder")?.value(), library: control("library")?.value() },
    };
  }

  it("offers Library between the two others only in a space that has one", async () => {
    const none = await opened("art/poster.canvas.html", []);
    expect(none.segments.map((segment) => segment.textContent)).toEqual(["Space", "This device"]);
    const some = await opened("art/poster.canvas.html", [
      { id: "locked", writable: false },
      { id: "footage", writable: true },
    ]);
    expect(some.segments.map((segment) => segment.textContent)).toEqual(["Space", "Library", "This device"]);
    expect(some.target?.value()).toBe("space");
    expect(some.folders).toEqual({ space: "art", library: "lib:footage" });
    some.segments[1].click();
    expect(some.target?.value()).toBe("library");
    const shown = (target: string) =>
      some.fields.filter(({ id, when }) => id !== "quality" && id !== "transparency" && when?.({ target }));
    expect(["space", "library", "device"].map((target) => shown(target).map(({ id }) => id))).toEqual([
      ["folder"],
      ["library"],
      [],
    ]);
  });

  it("says why no library can be picked where none can be written to", async () => {
    const { segments, target, folders } = await opened("art/poster.canvas.html", [{ id: "locked", writable: false }]);
    expect(segments[1].getAttribute("aria-disabled")).toBe("true");
    expect(segments[1].dataset.tooltip).toBe("Pragma can't save to any library on this computer");
    segments[1].click();
    expect(target?.value()).toBe("space");
    expect(folders.library).toBeUndefined();
  });

  it("starts beside a canvas in a library, or in the space when that library is read only", async () => {
    const at = "lib:footage/posters/poster.canvas.html";
    const other = { id: "other", writable: true };
    const beside = await opened(at, [other, { id: "footage", writable: true }]);
    expect(beside.target?.value()).toBe("library");
    expect(beside.folders).toEqual({ space: "", library: "lib:footage/posters" });
    const locked = await opened(at, [{ id: "footage", writable: false }, other]);
    expect(locked.target?.value()).toBe("space");
    expect(locked.folders).toEqual({ space: "", library: "lib:other" });
  });

  it("writes to the library's folder, never over a file there, and leaves the space's alone", async () => {
    const libraries = [{ id: "footage", writable: true }];
    const typed = { name: "poster", target: "library", library: "lib:footage/stills" };
    const free = setup(typed, [], libraries);
    expect(await exportCanvas(free.deps, "art/poster.canvas.html", [])).toEqual({
      name: "poster.png",
      target: "library",
    });
    expect(free.deps.namesIn).toHaveBeenCalledWith("lib:footage/stills");
    expect(free.deps.upload).toHaveBeenCalledWith("lib:footage/stills", "poster.png", free.picture);
    const taken = setup(typed, ["poster.png"], libraries);
    expect(await exportCanvas(taken.deps, "art/poster.canvas.html", [])).toBeUndefined();
    expect(taken.answers).toEqual(['"poster.png" is already in that folder.']);
    expect(taken.deps.upload).not.toHaveBeenCalled();
  });

  it("stops when the user won't leave a layer out", async () => {
    const { dialog, deps } = setup({ name: "poster" });
    dialog.confirm.mockResolvedValueOnce(false);
    expect(await exportCanvas(deps, "art/poster.canvas.html", [{ name: "Logo", why: "missing" }])).toBeUndefined();
    expect(dialog.form).not.toHaveBeenCalled();
    expect(deps.fetchPicture).not.toHaveBeenCalled();
  });
});

describe("exportCanvas of one layer", () => {
  const AT = "art/poster.canvas.html";
  const LOGO = { name: "Logo", kind: "image", trims: true } as const;
  const formOf = ({ dialog }: ReturnType<typeof setup>) => (dialog.form.mock.calls[0] as [FormOptions])[0];

  it("asks for its size too, titled and named for the layer, and writes beside the canvas", async () => {
    const all = setup({ name: "Logo", extent: "trimmed" });
    expect(await exportCanvas(all.deps, AT, [], [], LOGO)).toEqual({
      name: "Logo.png",
      target: "space",
    });
    const { title, fields } = formOf(all);
    expect(title).toBe("Export layer");
    expect(fields.map((field) => [field.id, field.value])).toEqual([
      ["name", "Logo"],
      ["extent", undefined],
      ["type", undefined],
      ["pngDepth", undefined],
      ["exrDepth", undefined],
      ["transparency", "true"],
      ["quality", undefined],
      ["target", undefined],
      ["folder", undefined],
    ]);
    expect(all.deps.fetchPicture).toHaveBeenCalledWith(AT, { type: "png", trimmed: true });
    expect(all.deps.upload).toHaveBeenCalledWith("art", "Logo.png", all.picture);
  });

  it("starts on Trimmed, whatever the format, and tells the form when Full canvas is picked", async () => {
    const all = setup({ name: "Logo" });
    await exportCanvas(all.deps, AT, [], [], LOGO);
    const size = formOf(all).fields.find(({ id }) => id === "extent");
    expect(size?.label).toBe("Size");
    const segments = [...(size?.control?.element.querySelectorAll("button") ?? [])];
    expect(segments.map((segment) => segment.textContent)).toEqual(["Trimmed", "Full canvas"]);
    expect(size?.control?.value()).toBe("trimmed");
    const told = vi.fn();
    size?.control?.element.addEventListener("input", told);
    segments[1].click();
    expect(told).toHaveBeenCalledTimes(1);
    expect(size?.control?.value()).toBe("canvas");
  });

  it("asks for each format trimmed only while Trimmed is picked", async () => {
    const asked = async (type: string, extent: string) => {
      const { deps } = setup({ name: "Logo", type, extent, pngDepth: "8", exrDepth: "16" });
      await exportCanvas(deps, AT, [], [], LOGO);
      return (deps.fetchPicture.mock.calls[0] as unknown[])[1];
    };
    expect(await asked("png", "canvas")).toEqual({ type: "png" });
    expect(await asked("jpeg", "canvas")).toEqual({ type: "jpeg", quality: 90 });
    expect(await asked("jpeg", "trimmed")).toEqual({ type: "jpeg", quality: 90, trimmed: true });
    expect(await asked("webp", "trimmed")).toEqual({ type: "webp", quality: 90, trimmed: true });
    expect(await asked("exr", "trimmed")).toEqual({ type: "exr", depth: 16, trimmed: true });
  });

  it("writes the file it measured, or a new one once the canvas changed beside the dialog", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const values = { name: "Logo", type: "jpeg", quality: "90", extent: "trimmed", target: "device" };
    const { dialog, deps } = setup({ name: "Logo" });
    const asItWas = { width: 40, height: 30 };
    for (const [canvas, made] of [
      [asItWas, 1],
      [{ ...asItWas }, 3],
    ] as const) {
      deps.drawnFrom.mockReturnValue(asItWas);
      dialog.form.mockImplementationOnce(async ({ onChange, submit }: FormOptions) => {
        onChange?.(values);
        await vi.advanceTimersByTimeAsync(200);
        deps.drawnFrom.mockReturnValue(canvas);
        await submit?.(values);
        return values;
      });
      await exportCanvas(deps, AT, [], [], LOGO);
      const jpegs = deps.fetchPicture.mock.calls.filter(([, { type }]) => type === "jpeg");
      expect(jpegs).toHaveLength(made);
    }
  });

  it("calls a group a group, in the confirmation too", async () => {
    const all = setup({ name: "Header" });
    await exportCanvas(all.deps, AT, [{ name: "Logo", why: "missing" }], [], {
      name: "Header",
      kind: "group",
      trims: true,
    });
    expect(all.dialog.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Export group" }));
    expect(formOf(all).title).toBe("Export group");
  });

  it.each([
    ["Logo.png", "Logo"],
    ["v1.2 final", "v1.2 final"],
    ["Front/Back", "Front-Back"],
    ["Sale: today only?", "Sale - today only"],
    ["???", "poster"],
  ])("offers a name a file can have for a layer named %s", async (name, offered) => {
    const all = setup({ name: offered });
    await exportCanvas(all.deps, AT, [], [], { ...LOGO, name });
    expect(formOf(all).fields[0].value).toBe(offered);
  });
});

describe("the Size of a layer's export, in the dialog itself", () => {
  const AT = "art/poster.canvas.html";
  const CANVAS = { width: 40, height: 30 };

  // As much of a PNG as says its size.
  function pngOf(width: number, height: number): Blob {
    const header = new DataView(new ArrayBuffer(24));
    header.setUint32(16, width);
    header.setUint32(20, height);
    return new Blob([header]);
  }

  // What was read before this has been acted on after it.
  async function acted(): Promise<void> {
    await pngOf(1, 1).slice(16, 24).arrayBuffer();
    await new Promise((done) => setTimeout(done));
  }

  // The dialog open on a layer that seems to trim or not, or on the canvas.
  async function openOn(trims: boolean | undefined, picture: Promise<Blob>) {
    const { deps } = setup({ name: "Logo" });
    const service = createDialogService();
    deps.drawnFrom.mockReturnValue(CANVAS);
    deps.fetchPicture.mockReturnValue(picture);
    onTestFinished(() => document.body.replaceChildren());
    const layer = trims === undefined ? undefined : ({ name: "Logo", kind: "image", trims } as const);
    const exported = exportCanvas({ ...deps, dialog: () => service }, AT, [], [], layer);
    const panel = await vi.waitFor(() => {
      const open = document.querySelector<HTMLElement>(".dialog-panel");
      if (!open) throw new Error("no dialog");
      return open;
    });
    const rows = () =>
      [...panel.querySelectorAll<HTMLElement>(".dialog-field:not([hidden]) > .dialog-field-label")].map(
        (label) => label.textContent,
      );
    const press = (label: string) =>
      [...panel.querySelectorAll("button")].find((button) => button.textContent === label)?.click();
    return { deps, exported, panel, rows, press, offered: () => rows().includes("Size") };
  }

  it.each([
    ["stays off for one that fills the canvas", false, [40, 30], false],
    ["goes once the image fills the canvas after all", true, [40, 30], false],
    ["stays for a smaller one", true, [10, 10], true],
    ["comes once the image is narrower than the canvas", false, [39, 30], true],
    ["comes once the image is lower than the canvas", false, [40, 29], true],
    ["comes where nothing shows to trim to", false, undefined, true],
  ] as const)("%s", async (_, trims, size, then) => {
    const { promise, resolve, reject } = Promise.withResolvers<Blob>();
    const { deps, offered } = await openOn(trims, promise);
    expect(offered()).toBe(trims);
    expect(deps.fetchPicture).toHaveBeenCalledExactlyOnceWith(AT, { type: "png", trimmed: true });
    if (size) resolve(pngOf(size[0], size[1]));
    else reject(new Error("Nothing of this layer shows on the canvas."));
    await acted();
    expect(offered()).toBe(then);
  });

  it("sits between the name and the format", async () => {
    const { rows } = await openOn(true, Promise.resolve(pngOf(10, 10)));
    expect(rows().slice(0, 3)).toEqual(["Name", "Size", "Format"]);
  });

  it("writes the image it was judged by", async () => {
    const picture = pngOf(10, 10);
    const { deps, exported, press } = await openOn(true, Promise.resolve(picture));
    await acted();
    press("Export");
    expect(await exported).toEqual({ name: "Logo.png", target: "space" });
    expect(deps.fetchPicture).toHaveBeenCalledTimes(1);
    expect(deps.upload).toHaveBeenCalledWith("art", "Logo.png", picture);
  });

  it.each(["pointerenter", "focusin"])("is judged again once the canvas changed, on %s", async (back) => {
    const { deps, panel, offered } = await openOn(false, Promise.resolve(pngOf(40, 30)));
    await acted();
    panel.dispatchEvent(new Event(back));
    expect(deps.fetchPicture).toHaveBeenCalledTimes(1);
    deps.drawnFrom.mockReturnValue({ ...CANVAS });
    deps.fetchPicture.mockResolvedValue(pngOf(20, 30));
    panel.dispatchEvent(new Event(back));
    await acted();
    expect(deps.fetchPicture).toHaveBeenCalledTimes(2);
    expect(offered()).toBe(true);
  });

  it("leaves the export the file its quality was measured on", async () => {
    const { deps, exported, panel, press } = await openOn(true, Promise.resolve(pngOf(10, 10)));
    await acted();
    const jpeg = new Blob(["jpeg"]);
    deps.fetchPicture.mockResolvedValue(jpeg);
    const format = panel.querySelector("select");
    if (!format) throw new Error("no format");
    format.value = "jpeg";
    format.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(deps.fetchPicture).toHaveBeenCalledTimes(2));
    panel.dispatchEvent(new Event("pointerenter"));
    press("Export");
    await exported;
    expect(deps.fetchPicture).toHaveBeenCalledTimes(2);
    expect(deps.upload).toHaveBeenCalledWith("art", "Logo.jpg", jpeg);
  });

  // Told, it would measure a file again for a dialog that is gone.
  it("tells a dialog closed by then nothing", async () => {
    const { promise, resolve } = Promise.withResolvers<Blob>();
    const { exported, offered, press } = await openOn(false, promise);
    press("Cancel");
    expect(await exported).toBeUndefined();
    resolve(pngOf(10, 10));
    await acted();
    expect(offered()).toBe(false);
  });

  it("is never asked of the whole canvas, which draws nothing until it is exported", async () => {
    const { deps, offered } = await openOn(undefined, Promise.resolve(pngOf(10, 10)));
    await acted();
    expect(offered()).toBe(false);
    expect(deps.fetchPicture).not.toHaveBeenCalled();
  });
});
