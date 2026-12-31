// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import { FLOW_NODE_REGISTRY } from "../../../src/protocol/flowNodes.ts";
import { adjustMedia } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { changeVolume } from "../../../src/protocol/volume.ts";
import { ApiError, type FlowReadResult } from "../../../web/core/apiClient.ts";
import { type AppModeDeps, createAppMode, placeExposedNode } from "../../../web/flow/appMode.ts";
import { chipClearOf } from "../../../web/lib/fileChip.ts";
import type { MenuOpenOptions } from "../../../web/services/menus.ts";
import { drop } from "../support/drag.ts";
import { fakeModelFields } from "../support/fakeModelFields.ts";
import { shownOn } from "../support/livePictures.ts";
import { fakePlayers } from "../support/players.ts";

vi.mock("../../../web/flow/livePictures.ts", async () =>
  (await import("../support/livePictures.ts")).fakeLivePictures(),
);
vi.mock("../../../web/services/waveforms.ts", () => ({
  audioWaveforms: () => ({ peek: () => undefined, load: async () => undefined }),
}));

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
// A Load Image field's picture zone, beside its chip, which is a drop
// target too.
const pictureZone = (pane: HTMLElement) =>
  pane.querySelector(".flow-node-image-picker > .flow-dropzone:not(.flow-space-drop)") as HTMLElement;
// jsdom lays nothing out, so there is no resize to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function node(type: string, config: Record<string, unknown> = {}, exposed?: string[]): FlowNodeInstance {
  return { id: `${type}-1`, type, position: { x: 0, y: 0 }, config, exposed } as FlowNodeInstance;
}

const table: FlowReadResult = {
  kind: "table",
  columns: [{ id: "name", label: "Name", type: "text" }],
  rows: [{ values: { name: "A" } }, { values: { name: "B" } }],
};

function setup(nodes: FlowNodeInstance[], overrides: Partial<AppModeDeps> = {}) {
  const graph: FlowGraph = { nodes, edges: [] };
  const opened: MenuOpenOptions[] = [];
  const el = () => document.createElement("div");
  const elements = { pane: el(), hud: el(), viewportToolbar: el(), appModePane: el() };
  document.body.append(elements.appModePane);
  const deps: AppModeDeps = {
    elements,
    fileLocked: () => false,
    graph: () => graph,
    persistGraph: vi.fn(),
    saveGraphNow: vi.fn(async () => true),
    ensureCapability: vi.fn(async () => true),
    ensureCapabilities: vi.fn(async () => ({ allowed: true, asked: [] })),
    read: vi.fn(async () => table),
    pickedImages: new Map(),
    imagePicked: () => {},
    directoryChildren: vi.fn(() => undefined),
    flowPath: () => "story.flow.html",
    modelFields: fakeModelFields(),
    contextMenu: { open: (options) => void opened.push(options), close() {}, isOpen: () => false },
    openChipMenu: vi.fn(),
    generate: vi.fn(),
    run: vi.fn(async () => undefined),
    showRuns: vi.fn(),
    remountNodes: vi.fn(),
    loadApplet: vi.fn(async () => {
      throw new Error("no files in this test");
    }),
    injectAppletRuntime: vi.fn(() => ""),
    wholeInputs: vi.fn(async () => ({})),
    previewResult: vi.fn(),
    viewContext: () => "projects/film",
    ...overrides,
  };
  return { appMode: createAppMode(deps), deps, elements, graph, opened };
}

describe("appMode", () => {
  it("entering swaps the panes and shows the empty notice with nothing exposed; leaving restores them", () => {
    const { appMode, elements, graph } = setup([node("prompt", { text: "hi" })]);
    appMode.setActive(true);
    expect(appMode.isActive()).toBe(true);
    // The graph keeps the Flow's default view: a switch never writes it.
    expect(graph.appModeActive).toBeUndefined();
    expect([elements.pane.hidden, elements.hud.hidden, elements.viewportToolbar.hidden]).toEqual([true, true, true]);
    expect(elements.appModePane.hidden).toBe(false);
    expect(elements.appModePane.querySelector(".flow-app-empty")?.textContent).toMatch(/Nothing exposed yet/);

    appMode.setActive(false);
    expect(appMode.isActive()).toBe(false);
    expect(graph.appModeActive).toBeUndefined();
    expect(elements.pane.hidden).toBe(false);
    expect(elements.appModePane.hidden).toBe(true);
    expect(elements.appModePane.childElementCount).toBe(0);
  });

  it("an exposed checkbox widget is a switch that edits the config; leaving remounts the edited card", () => {
    const toggle = node("toggleText", { true: "true" }, ["true"]);
    const { appMode, deps, elements } = setup([toggle]);
    appMode.setActive(true);
    const section = elements.appModePane.querySelector<HTMLElement>(".flow-app-node");
    expect(section?.dataset.nodeId).toBe("toggleText-1");
    expect(section?.querySelector(".flow-app-node-title")?.textContent).toBe("Toggle");
    const control = section?.querySelector<HTMLButtonElement>(".toggle-switch");
    expect(control?.getAttribute("aria-checked")).toBe("true");

    control?.click();
    expect(toggle.config.true).toBe("false");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);

    appMode.setActive(false);
    expect(deps.remountNodes).toHaveBeenCalledWith(["toggleText-1"]);
    appMode.setActive(true);
    appMode.setActive(false);
    expect(deps.remountNodes).toHaveBeenCalledTimes(1); // nothing edited the second time
  });

  it("an exposed Applet is loaded as the space keeps it, and says why when it can't be", async () => {
    const { appMode, deps, elements } = setup([node("applet", { appletPath: "Dials.applet.html" }, ["state"])]);
    appMode.setActive(true);
    await tick();
    expect(deps.loadApplet).toHaveBeenCalledWith("Dials.applet.html");
    expect(elements.appModePane.querySelector(".flow-app-applet")?.textContent).toContain("no files in this test");
  });

  it("a model input is a text-model picker, and a text widget edits in place", async () => {
    const generate = node("generateText", {}, ["model"]);
    const toggle = node("toggleText", { on_true: "yes" }, ["on_true"]);
    const modelFields = fakeModelFields();
    const { appMode, elements } = setup([generate, toggle], { modelFields });
    appMode.setActive(true);
    await tick();
    const [field] = modelFields.fields;
    expect(field.kind).toBe("text");
    expect(elements.appModePane.contains(field.button)).toBe(true);
    field.onPick("m1");
    expect(generate.config.model).toBe("m1");

    const input = elements.appModePane.querySelector<HTMLInputElement>('input[type="text"]') as HTMLInputElement;
    expect(input.value).toBe("yes");
    input.value = "no";
    input.dispatchEvent(new Event("input"));
    expect(toggle.config.on_true).toBe("no");
  });

  it("a select widget is the card's picker, keeping a stored value its options lack", () => {
    const generated = node("generateImage", { aspect_ratio: "2.39:1" }, ["aspect_ratio"]);
    const { appMode, deps, elements, opened } = setup([generated]);
    appMode.setActive(true);
    const button = elements.appModePane.querySelector(".flow-config-field button.picker") as HTMLButtonElement;
    expect(button.getAttribute("aria-label")).toBe("aspect ratio: 2.39:1");

    button.click();
    const items = opened[0].items ?? [];
    expect([items[0].label, items.at(-1)?.label]).toEqual(["1:1", "2.39:1"]);
    items.find((item) => item.label === "16:9")?.run?.({ tab: { kind: "empty" }, pane: undefined }, undefined);
    expect(generated.config.aspect_ratio).toBe("16:9");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
  });

  it("offers a Generate Image's resolution as the sizes its model lists, the model's own first", () => {
    const generated = node("generateImage", { model: "higgsfield/flux_2" }, ["resolution"]);
    const modelFields = fakeModelFields();
    modelFields.resolutionLists.set("higgsfield/flux_2", ["1k", "2k"]);
    const { appMode, elements, opened } = setup([generated], { modelFields });
    appMode.setActive(true);
    (elements.appModePane.querySelector(".flow-config-field button.picker") as HTMLButtonElement).click();
    expect((opened[0].items ?? []).map((item) => item.label)).toEqual(["Default", "1k", "2k"]);
  });

  it("describes an exposed input over its field, and no output", () => {
    // `path` names the output: App mode matches an exposed id to an output first.
    const resolve = node("resolvePath", { base: "notes/" }, ["base", "path"]);
    const { appMode, elements } = setup([resolve]);
    appMode.setActive(true);
    const description = FLOW_NODE_REGISTRY.resolvePath.inputs.find((port) => port.id === "base")?.description;
    expect(description).toBeTruthy();
    expect(FLOW_NODE_REGISTRY.resolvePath.outputs.find((port) => port.id === "path")?.description).toBeTruthy();
    const input = elements.appModePane.querySelector<HTMLInputElement>('input[type="text"]') as HTMLInputElement;
    expect(input.closest<HTMLElement>(".flow-config-field")?.dataset.tooltip).toBe(description);
    const output = elements.appModePane.querySelector<HTMLElement>(".flow-app-output") as HTMLElement;
    expect(output.querySelector("[data-tooltip]")).toBeNull();
    expect(output.dataset.tooltip).toBeUndefined();
  });

  it("puts Generate on the image output of a Generate node, and on no other output", () => {
    const generated = node("generateImage", {}, ["image", "path"]);
    const loaded = node("loadImage", {}, ["image"]);
    const { appMode, deps, elements } = setup([generated, loaded]);
    appMode.setActive(true);
    const generate = [...elements.appModePane.querySelectorAll("button")].filter(
      (button) => button.textContent === "Generate",
    );
    expect(generate).toHaveLength(1);
    expect(generate[0].closest(".flow-app-node")?.getAttribute("data-node-id")).toBe("generateImage-1");
    // The card's own button, which the stylesheet draws with its die.
    expect(generate[0].classList.contains("flow-generate")).toBe(true);
    // The form's Run makes the first, so it waits for one.
    expect(generate[0].hidden).toBe(true);
    appMode.showResults({
      outputs: new Map([["generateImage-1", { image: { type: "image", ...inlineMedia("image/png", "AAAA") } }]]),
      errors: new Map(),
    });
    expect(generate[0].hidden).toBe(false);
    generate[0].click();
    expect(deps.generate).toHaveBeenCalledWith("generateImage-1");
  });

  it("shows a Generate Video node's exposed path as its clip, with Generate for a new take", () => {
    const generated = node("generateVideo", {}, ["path"]);
    const { appMode, elements } = setup([generated]);
    appMode.setActive(true);
    const tile = elements.appModePane.querySelector('[data-node-id="generateVideo-1"]') as HTMLElement;
    const value = tile.querySelector(".flow-app-output-value") as HTMLElement;
    const generate = [...tile.querySelectorAll("button")].find(
      (button) => button.textContent === "Generate",
    ) as HTMLButtonElement;
    expect(value.textContent).toBe("Not run yet");
    expect(generate.hidden).toBe(true);
    expect(generate.dataset.tooltip).toBe(
      "A new take from this node. What feeds it runs too, reusing each result whose inputs repeat.",
    );

    appMode.showResults({
      outputs: new Map([["generateVideo-1", { path: { type: "text", value: "/clips/a.mp4" } }]]),
      errors: new Map(),
    });
    expect(value.classList.contains("has-clip")).toBe(true);
    expect(value.querySelector("video")?.getAttribute("src")).toBe("/api/file/raw?path=clips%2Fa.mp4");
    expect(generate.hidden).toBe(false);

    appMode.showResults({ outputs: new Map(), errors: new Map([["generateVideo-1", "Video generation failed"]]) });
    expect(value.className).toBe("flow-app-output-value error");
    expect(value.textContent).toBe("Video generation failed");
    expect(value.querySelector("video")).toBeNull();

    appMode.showResults({
      outputs: new Map(),
      errors: new Map([["generateVideo-1", "No video model."]]),
      needs: new Map([["generateVideo-1", { kind: "defaultModel", output: "video" }]]),
    });
    expect(value.querySelector(".inline-error-message")?.textContent).toBe("No video model.");
    expect(value.querySelector(".setting-link")?.textContent).toBe("Go to AI Models settings");
  });

  it("previews an exposed adjustment's image from the run", () => {
    const { appMode, deps, elements } = setup([node("invert", {}, ["media"])]);
    appMode.setActive(true);
    const media = adjustMedia(inlineMedia("image/png", "AAAA"), { filter: "invert", amount: 100 });
    const result = { type: "image" as const, ...media };
    appMode.showResults({ outputs: new Map([["invert-1", { media: result }]]), errors: new Map() });
    const picture = elements.appModePane.querySelector(".flow-app-output-value > canvas") as HTMLCanvasElement;
    picture.click();
    expect(deps.previewResult).toHaveBeenCalledWith({ name: "Invert", media: result });
    appMode.setActive(false);
  });

  it("plays a clip or a sound a node changed as its card does, and a file's own clip as a result", () => {
    fakePlayers();
    const clip = fileMedia("space:clips/a.mp4", "a".repeat(64), "video/mp4", { width: 1280, height: 720 });
    const song = fileMedia("space:song.wav", "b".repeat(64), "audio/wav", { duration: 12 });
    const { appMode, elements, deps } = setup([
      node("sepia", { mediaKind: "video" }, ["media"]),
      node("volume", { gain: "-6" }, ["media"]),
    ]);
    appMode.setActive(true);
    const tile = (type: string) => elements.appModePane.querySelector(`[data-node-id="${type}-1"]`) as HTMLElement;
    expect(["sepia", "volume"].map((type) => tile(type).querySelector(".empty")?.textContent)).toEqual([
      "Not run yet",
      "Not run yet",
    ]);
    const show = (video: Media, audio: Media) =>
      appMode.showResults({
        outputs: new Map<string, Record<string, PortValue>>([
          ["sepia-1", { media: { type: "video", ...video } }],
          ["volume-1", { media: { type: "audio", ...audio } }],
        ]),
        errors: new Map(),
      });
    const brown = adjustMedia(clip, { filter: "sepia", amount: 100 });
    show(brown, changeVolume(song, { gain: -6, fadeIn: 0, fadeOut: 0 }));
    expect(shownOn(tile("sepia"))).toBe(brown.id);
    expect(tile("sepia").querySelector(".video-player")).not.toBeNull();
    tile("sepia").querySelector<HTMLCanvasElement>(".flow-card-picture")?.click();
    expect(deps.previewResult).toHaveBeenCalledWith({ name: "Sepia", media: { type: "video", ...brown } });
    expect(tile("volume").querySelector(".flow-card-sound > .audio-track")).not.toBeNull();

    show(clip, song);
    expect(shownOn(tile("sepia"))).toBeUndefined();
    expect(tile("sepia").querySelector("video")?.getAttribute("src")).toBe("/api/file/raw?path=clips%2Fa.mp4");
    appMode.setActive(false);
    vi.restoreAllMocks();
  });

  // The picture shown is the run's copy; the preview reads the file it was saved as.
  it("previews a Generate node's file from a click on its picture or its clip, and no loaded picture", () => {
    const media = [
      vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {}),
      vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {}),
      vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => undefined),
    ];
    const nodes = [
      node("generateImage", {}, ["image"]),
      node("generateVideo", {}, ["path"]),
      node("loadImage", {}, ["image"]),
    ];
    const { appMode, deps, elements } = setup(nodes);
    appMode.setActive(true);
    const picture = { type: "image", ...inlineMedia("image/png", "AAAA") } as const;
    appMode.showResults({
      outputs: new Map([
        ["generateImage-1", { image: picture, path: { type: "text", value: "/art/take #3-0123456789ab.png" } }],
        ["generateVideo-1", { path: { type: "text", value: "/clips/50%25.mp4" } }],
        ["loadImage-1", { image: picture }],
      ]),
      errors: new Map(),
    });
    const tile = (id: string) => elements.appModePane.querySelector(`[data-node-id="${id}"]`) as HTMLElement;

    (tile("generateImage-1").querySelector("img") as HTMLImageElement).click();
    expect(deps.previewResult).toHaveBeenLastCalledWith("art/take #3-0123456789ab.png");

    media[1].mockClear();
    (tile("generateVideo-1").querySelector("video") as HTMLVideoElement).click();
    expect(deps.previewResult).toHaveBeenLastCalledWith("clips/50%25.mp4");
    expect([media[1].mock.calls.length, media[2].mock.calls.length]).toEqual([1, 0]);

    const loaded = tile("loadImage-1").querySelector("img") as HTMLImageElement;
    expect(loaded.classList.contains("is-previewable")).toBe(false);
    loaded.click();
    expect(deps.previewResult).toHaveBeenCalledTimes(2);
    for (const spy of media) spy.mockRestore();
  });

  it("keeps the last rendered Canvas clickable until its replacement decodes", async ({ onTestFinished }) => {
    const decode = vi.fn(async () => {});
    HTMLImageElement.prototype.decode = decode;
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    });
    const { appMode, deps, elements } = setup([
      node("loadCanvas", { canvasPath: "art/poster%201.canvas.html" }, ["image"]),
    ]);
    appMode.setActive(true);
    const picture = () => elements.appModePane.querySelector<HTMLImageElement>(".flow-app-output-value img");
    const show = (data: string) => {
      const image = { type: "image", ...inlineMedia("image/png", data) } as const;
      const path = { type: "text", value: "/art/poster 1.canvas.html" } as const;
      appMode.showResults({ outputs: new Map([["loadCanvas-1", { image, path }]]), errors: new Map() });
    };
    show("AAAA");
    await Promise.resolve();
    const first = picture();
    expect(first?.src).toBe("data:image/png;base64,AAAA");
    appMode.clearResults();
    expect(picture()).toBe(first);
    appMode.showResults({ outputs: new Map(), errors: new Map([["loadCanvas-1", "Render failed"]]) });
    expect(elements.appModePane.textContent).toContain("Render failed");
    expect(picture()).toBe(first);

    appMode.clearResults(["loadCanvas-1"]);
    expect(elements.appModePane.textContent).not.toContain("Render failed");
    const pending = Promise.withResolvers<void>();
    decode.mockReturnValueOnce(pending.promise);
    show("BBBB");
    picture()?.click();
    expect(deps.previewResult).toHaveBeenCalledExactlyOnceWith({ name: "poster 1.png", url: first?.src });
    pending.resolve();
    await pending.promise;
    expect(picture()?.src).toBe("data:image/png;base64,BBBB");
  });

  it("names each switch for its field, a widget's and a config field's alike", () => {
    const { appMode, elements } = setup([
      node("toggleText", { true: "true" }, ["true", "on_true"]),
      node("loadImage", { optional: "false" }, ["optional"]),
    ]);
    appMode.setActive(true);
    const toggle = (nodeId: string) => elements.appModePane.querySelector(`[data-node-id="${nodeId}"] .toggle-switch`);
    const widget = toggle("toggleText-1");
    expect(widget?.previousElementSibling?.textContent).toBe("true");
    expect(widget?.getAttribute("aria-label")).toBe("true");
    expect(toggle("loadImage-1")?.getAttribute("aria-label")).toBe("Optional");
  });

  // The form's Run asks again for every reply, Generate for this one alone.
  it("puts Generate on a text node's result once it has one", () => {
    const node1 = node("generateText", {}, ["text"]);
    const { appMode, deps, elements } = setup([node1]);
    appMode.setActive(true);
    const generate = [...elements.appModePane.querySelectorAll("button")].find(
      (button) => button.textContent === "Generate",
    );
    const reply = {
      outputs: new Map([["generateText-1", { text: { type: "text" as const, value: "r" } }]]),
      errors: new Map(),
    };
    expect(generate?.hidden).toBe(true);
    appMode.showResults(reply);
    expect(generate?.hidden).toBe(false);
    generate?.click();
    expect(deps.generate).toHaveBeenCalledWith("generateText-1");

    appMode.clearResults();
    expect(generate?.hidden).toBe(true);
    appMode.showResults({ outputs: new Map(), errors: new Map([["generateText-1", "the model refused"]]) });
    expect(generate?.hidden).toBe(true);
  });

  it("the Run item sits last, runs the graph while runs go, and counts them, revealing them", () => {
    const { appMode, deps, elements } = setup([node("toggleText", {}, ["true"])]);
    appMode.setRunCount(2);
    appMode.setActive(true);
    const tile = elements.appModePane.querySelector(".flow-app-grid")?.lastElementChild as HTMLElement;
    expect(tile.classList.contains("flow-app-run-item")).toBe(true);
    const run = tile.querySelector(".flow-app-run-button") as HTMLButtonElement;
    const count = tile.querySelector(".flow-run-count") as HTMLButtonElement;
    expect([count.hidden, count.textContent]).toEqual([false, "2 running"]);
    run.click();
    run.click();
    expect(deps.run).toHaveBeenCalledTimes(2);
    expect(run.disabled).toBe(false);

    count.click();
    expect(deps.showRuns).toHaveBeenCalledTimes(1);
    appMode.setRunCount(0);
    expect(count.hidden).toBe(true);
  });

  it("output fields show a run's values or its errors, even while the form is hidden", () => {
    const generate = node("generateText", {}, ["text"]);
    const { appMode, elements } = setup([generate]);
    appMode.setActive(true);
    const value = () => elements.appModePane.querySelector(".flow-app-output-value") as HTMLElement;
    expect(value().textContent).toBe("Not run yet");

    appMode.showResults({
      outputs: new Map([["generateText-1", { text: { type: "text", value: "hello" } }]]),
      errors: new Map(),
    });
    expect(value().textContent).toBe("hello");
    expect(value().classList.contains("empty")).toBe(false);

    appMode.showResults({ outputs: new Map(), errors: new Map([["generateText-1", "boom"]]) });
    expect(value().className).toBe("flow-app-output-value error");
    expect(value().textContent).toBe("boom");

    appMode.showResults({
      outputs: new Map(),
      errors: new Map([["generateText-1", "No model selected."]]),
      needs: new Map([["generateText-1", { kind: "defaultModel", output: "text" }]]),
    });
    expect(value().querySelector(".inline-error-message")?.textContent).toBe("No model selected.");
    expect(value().querySelector(".setting-link")?.textContent).toBe("Go to AI Models settings");
  });

  it("the table-row field reads the table through the gate and fills its dropdown", async () => {
    const load = node("loadRow", { tablePath: "t.table.html" }, ["selectedValue"]);
    const { appMode, deps, elements } = setup([load]);
    appMode.setActive(true);
    await tick();
    await tick();
    // A path from the saved file is never a drag, so the read asks.
    expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "readFile", path: "t.table.html" }, false);
    const select = elements.appModePane.querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["A", "B"]);
    expect(elements.appModePane.querySelector(".flow-config-label")?.textContent).toBe("Select Name");
    expect(load.config.selectedValue).toBe("A");
  });

  // The folder's grant covers a pick by matching its parent exactly as
  // written, so a space: folder's picks carry space: too.
  it("an exposed folder pick lists the folder from the tree, read from the Flow's folder", () => {
    const children = vi.fn((dirPath: string) =>
      dirPath === "refs"
        ? [
            { name: "a.md", path: "refs/a.md", type: "file" },
            { name: "b.md", path: "refs/b.md", type: "file" },
          ]
        : undefined,
    ) as unknown as AppModeDeps["directoryChildren"];
    const folder = node("loadFolderNote", { folderPath: "../refs/" }, ["notePath"]);
    const flowPath = () => "projects/story.flow.html";
    const { appMode, elements } = setup([folder], { directoryChildren: children, flowPath });
    appMode.setActive(true);
    const select = elements.appModePane.querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([
      ["../refs/a.md", "a"],
      ["../refs/b.md", "b"],
    ]);
    expect(folder.config.notePath).toBe("../refs/a.md");
  });

  it("an exposed Prompt is a text box and an exposed Choice a dropdown, each editing the node's own value", () => {
    const prompt = node("prompt", { text: "A racing driver" }, ["text"]);
    const choice = { ...node("choice", { options: "Wide\nClose-up" }, ["text"]), id: "choice-1" };
    const { appMode, elements } = setup([prompt, choice]);
    appMode.setActive(true);

    const textarea = elements.appModePane.querySelector('[data-node-id="prompt-1"] textarea') as HTMLTextAreaElement;
    expect(textarea.value).toBe("A racing driver");
    textarea.value = "A diver";
    textarea.dispatchEvent(new Event("input"));
    expect(prompt.config.text).toBe("A diver");

    const select = elements.appModePane.querySelector('[data-node-id="choice-1"] select') as HTMLSelectElement;
    expect(select.value).toBe("Wide");
    select.value = "Close-up";
    select.dispatchEvent(new Event("change"));
    expect(choice.config.text).toBe("Close-up");
    // Fields, not results: nothing waits on a run to fill them.
    expect(elements.appModePane.querySelector(".flow-app-output")).toBeNull();
  });

  it("an exposed Prompt with a prompt wired into it is a result, its typed text no field", () => {
    const prompt = node("prompt", { text: "Kept for later" }, ["text"]);
    const { appMode, elements, graph } = setup([prompt]);
    graph.edges.push({ id: "e", source: "refs", sourcePort: "prompt", target: "prompt-1", targetPort: "prompt" });
    appMode.setActive(true);
    const tile = elements.appModePane.querySelector('[data-node-id="prompt-1"]') as HTMLElement;
    expect(tile.querySelector("textarea")).toBeNull();
    expect(tile.querySelector(".flow-app-output-value")?.textContent).toBe("Not run yet");
  });

  // Text another app drops reads as a path too, but nobody picked it from what
  // Pragma shows: only Pragma's own drag skips the prompt, as on the card.
  it("an exposed video picker takes a dropped clip as consent only when Pragma's own drag brought it", async () => {
    const ensureCapability = vi.fn(async () => true);
    const loadVideo = node("loadVideo", {}, ["videoPath"]);
    const { appMode, elements } = setup([loadVideo], { ensureCapability });
    appMode.setActive(true);
    const zone = elements.appModePane.querySelector(".flow-space-drop") as HTMLElement;
    const asked = { type: "readFile", path: "clips/take.mp4" };
    drop(zone, "clips/take.mp4", true);
    await vi.waitFor(() => expect(ensureCapability).toHaveBeenLastCalledWith(asked, false));
    expect(loadVideo.config.videoPath).toBe("clips/take.mp4");
    drop(zone, "clips/take.mp4");
    await vi.waitFor(() => expect(ensureCapability).toHaveBeenLastCalledWith(asked, true));
  });

  // The chip and its states are the card's: a stored image whose file is gone
  // reads as missing, and the picture's place goes back to its prompt.
  it("an exposed image picker shows a stored file that is gone as a missing chip", async () => {
    const read = vi.fn(async () => Promise.reject(new ApiError('No file at "refs/gone.png"', 404)));
    const loadImage = node("loadImage", { imagePath: "refs/gone.png" }, ["imagePath"]);
    const { appMode, elements } = setup([loadImage], { read });
    appMode.setActive(true);
    const chip = elements.appModePane.querySelector(".flow-node-image-picker > .flow-space-drop") as HTMLElement;
    await vi.waitFor(() => expect(chip.classList.contains("missing")).toBe(true));
    expect(pictureZone(elements.appModePane).textContent).toBe("Click or drop an image");
  });

  // Expose is the graph's, and every field here is exposed already, so a
  // right-click offers only the picture's own actions.
  it("an exposed image picker's right-click offers Choose image and Clear, and no Expose", async () => {
    const facts = { digest: "a".repeat(64), size: 3, width: 40, height: 30 };
    const image: FlowReadResult = { kind: "image", mediaType: "image/png", ...facts };
    const loadImage = node("loadImage", { imagePath: "refs/plate.png" }, ["imagePath"]);
    const { appMode, elements, opened } = setup([loadImage], { read: vi.fn(async () => image) });
    appMode.setActive(true);
    const zone = pictureZone(elements.appModePane);
    await vi.waitFor(() => expect(zone.querySelector(".flow-picture")).not.toBeNull());
    zone.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const items = opened.at(-1)?.items ?? [];
    expect(items.map((item) => item.label)).toEqual(["Choose image…", "Clear"]);
    void items[1].run?.({ tab: { kind: "empty" }, pane: undefined }, undefined);
    expect([loadImage.config.imagePath, zone.textContent]).toEqual([undefined, "Click or drop an image"]);
  });

  // A Clear draws the card again; here it draws the picker again, in its
  // place, and the card still remounts on leaving.
  it("an exposed video picker's Clear draws the picker again in its place", () => {
    const loadVideo = node("loadVideo", { videoPath: "clips/take.mp4" }, ["videoPath"]);
    const { appMode, elements, deps } = setup([loadVideo]);
    appMode.setActive(true);
    const field = elements.appModePane.querySelector('[data-node-id="loadVideo-1"] .flow-app-field') as HTMLElement;
    const chip = field.querySelector(".flow-space-drop") as HTMLElement;
    chip.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }));
    const clear = expect.any(Function);
    expect(deps.openChipMenu).toHaveBeenLastCalledWith(5, 6, { file: "clips/take.mp4", clear });

    chipClearOf(vi.mocked(deps.openChipMenu).mock.calls.at(-1)?.[2])?.();
    expect(loadVideo.config.videoPath).toBeUndefined();
    const redrawn = field.querySelector(".flow-space-drop") as HTMLElement;
    expect(redrawn).not.toBe(chip);
    expect(redrawn.textContent).toBe("Drag a clip from your space here");
    appMode.setActive(false);
    expect(deps.remountNodes).toHaveBeenCalledWith(["loadVideo-1"]);
  });

  it("shows no card for an unregistered node type or for a node none of whose exposed fields builds", () => {
    const ghost = { ...node("pickImage", { imagePath: "a.png" }, ["imagePath"]), appModeOrder: 0 };
    const stale = { ...node("prompt", { text: "hi" }, ["gone"]), appModeOrder: 1 };
    const { appMode, elements } = setup([ghost, stale, node("toggleText", {}, ["true"])]);
    appMode.setActive(true);
    const cards = [...elements.appModePane.querySelectorAll<HTMLElement>(".flow-app-node")];
    expect(cards.map((card) => card.dataset.nodeId)).toEqual(["toggleText-1"]);

    const { appMode: ghostOnly, elements: ghostElements } = setup([ghost]);
    ghostOnly.setActive(true);
    expect(ghostElements.appModePane.querySelector(".flow-app-empty")).not.toBeNull();
    expect(ghostElements.appModePane.querySelector(".flow-app-run-item")).toBeNull();
  });
});

describe("App mode tiles", () => {
  afterEach(() => vi.restoreAllMocks());

  // jsdom lays nothing out, so the grid reads as a 1,238px pane: 6 columns.
  function wideGrid() {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("flow-app-grid") ? 1238 : 0;
    });
  }

  function spans(pane: HTMLElement): Record<string, string> {
    const tiles = [...(pane.querySelector(".flow-app-grid")?.children ?? [])] as HTMLElement[];
    return Object.fromEntries(
      tiles.map((tile) => [
        tile.dataset.nodeId ?? "run",
        `${tile.style.getPropertyValue("--tile-columns")}x${tile.style.getPropertyValue("--tile-rows")}`,
      ]),
    );
  }

  it("sizes a tile by what its fields show, unless the file stores a size, and fits it to the grid", () => {
    wideGrid();
    const generate = (id: string, exposed: string[]) => ({ ...node("generateText", {}, exposed), id });
    const { appMode, elements, graph } = setup([
      node("prompt", { text: "hi" }, ["text"]),
      node("choice", { options: "a\nb" }, ["text"]),
      node("loadImage", {}, ["imagePath"]),
      node("toggleText", {}, ["true"]),
      generate("generateText-1", ["text"]),
      generate("generate-2", ["model", "text"]),
      { ...generate("generate-3", ["model"]), appModeSize: { columns: 12, rows: 9 } },
      node("int", {}, ["value", "control", "int"]),
    ]);
    graph.runAppModeSize = { columns: 3, rows: 1 };
    appMode.setActive(true);
    expect(spans(elements.appModePane)).toEqual({
      "prompt-1": "3x2",
      "choice-1": "2x1",
      "loadImage-1": "2x3",
      "toggleText-1": "1x1",
      "generateText-1": "6x3",
      "generate-2": "6x4",
      "generate-3": "6x8",
      "int-1": "2x3",
      run: "3x1",
    });
  });

  it("heads a tile with its type's glyph and its title, edged in the node's colour or its category's", () => {
    const { appMode, elements } = setup([
      { ...node("loadImage", {}, ["imagePath"]), color: "#0b6e99" },
      node("generateText", {}, ["text"]),
      node("prompt", { text: "" }, ["text"]),
      { ...node("loadImage", {}, ["imagePath"]), id: "loadImage-2" },
    ]);
    appMode.setActive(true);
    const [image, generate, prompt, plainImage] = [
      ...elements.appModePane.querySelectorAll<HTMLElement>(".flow-app-node"),
    ];
    expect(image.dataset.nodeType).toBe("loadImage");
    expect(image.querySelector(".flow-app-node-title > .flow-node-dot")).not.toBeNull();
    expect(image.querySelector(".flow-app-node-name")?.textContent).toBe("Load Image");
    expect(image.style.getPropertyValue("--node-color")).toBe("#0b6e99");
    expect(generate.style.getPropertyValue("--node-color")).toBe("var(--type-prompt)");
    expect(prompt.style.getPropertyValue("--node-color")).toBe("");
    expect(plainImage.style.getPropertyValue("--node-color")).toBe("");
  });

  it("titles an unnamed Chart by its columns, and keeps a Chart's own label or the type's when a column is unset", () => {
    const { appMode, elements } = setup([
      node("chart", { x: "Scene", y: "Takes" }, ["rows"]),
      { ...node("chart", { x: "Scene", y: "Minutes" }, ["rows"]), id: "chart-2", label: "Running time" },
      { ...node("chart", { x: "Scene" }, ["rows"]), id: "chart-3" },
    ]);
    appMode.setActive(true);
    const names = [...elements.appModePane.querySelectorAll(".flow-app-node-name")].map((name) => name.textContent);
    expect(names).toEqual(["Takes by Scene", "Running time", "Chart"]);
  });

  it("moves a lone result's copy button into the title, and leaves it by its label beside other fields", () => {
    const { appMode, elements } = setup([
      node("generateText", {}, ["text"]),
      { ...node("generateText", {}, ["model", "text"]), id: "generate-2" },
    ]);
    appMode.setActive(true);
    const [alone, shared] = [...elements.appModePane.querySelectorAll<HTMLElement>(".flow-app-node")];
    expect(alone.querySelector(".flow-app-node-title > .flow-node-textbox-copy")).not.toBeNull();
    expect(shared.querySelector(".flow-app-node-title > .flow-node-textbox-copy")).toBeNull();
    expect(shared.querySelector(".flow-app-output-header > .flow-node-textbox-copy")).not.toBeNull();
  });

  it("makes a tile whose one field is a boolean its switch, flipped from anywhere and lit while on", () => {
    const toggle = node("toggleText", { true: "false" }, ["true"]);
    const { appMode, deps, elements } = setup([toggle]);
    appMode.setActive(true);
    const tile = elements.appModePane.querySelector<HTMLElement>(".flow-app-node") as HTMLElement;
    const control = tile.querySelector<HTMLButtonElement>(".flow-app-node-title > .toggle-switch") as HTMLButtonElement;
    expect(tile.classList.contains("flow-app-toggle")).toBe(true);
    expect(tile.querySelector(".flow-app-node-fields")).toBeNull();
    expect(tile.classList.contains("on")).toBe(false);

    tile.click();
    expect([toggle.config.true, tile.classList.contains("on")]).toEqual(["true", true]);
    control.click(); // once, not again on its way through the tile
    expect([toggle.config.true, tile.classList.contains("on")]).toEqual(["false", false]);
    tile.querySelector<HTMLElement>(".flow-app-node-name")?.click();
    expect([toggle.config.true, tile.classList.contains("on")]).toEqual(["true", true]);
    expect(deps.persistGraph).toHaveBeenCalledTimes(3);
  });
});

// jsdom has no pointer capture and hit-tests nothing; a gesture test brings
// its own.
function stubPointerCapture() {
  for (const name of ["setPointerCapture", "releasePointerCapture"] as const) {
    Object.assign(HTMLElement.prototype, { [name]: vi.fn() });
  }
  Object.assign(HTMLElement.prototype, { hasPointerCapture: vi.fn(() => true) });
}

function unstubGestures() {
  vi.restoreAllMocks();
  for (const name of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) {
    Reflect.deleteProperty(HTMLElement.prototype, name);
  }
  Reflect.deleteProperty(document, "elementFromPoint");
}

const pointer = (type: string, on: EventTarget, x: number, y = 40) =>
  on.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1 }));

const click = (on: Element) => on.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

describe("moving an App mode tile", () => {
  afterEach(unstubGestures);

  // One row of three 100px tiles, toggle, prompt and Run, and the point under
  // the pointer resolved by that row: jsdom lays nothing out and hit-tests
  // nothing.
  function row() {
    const toggle = node("toggleText", { true: "false" }, ["true"]);
    const prompt = node("prompt", { text: "" }, ["text"]);
    const { appMode, deps, elements, graph } = setup([toggle, prompt]);
    appMode.setActive(true);
    appMode.setDesigning(true);
    const grid = elements.appModePane.querySelector(".flow-app-grid") as HTMLElement;
    const [toggleTile, promptTile, runTile] = [...grid.children] as HTMLElement[];
    [toggleTile, promptTile, runTile].forEach((tile, index) => {
      tile.getBoundingClientRect = () => ({ left: index * 100, width: 100, top: 0, bottom: 80 }) as DOMRect;
    });
    grid.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, bottom: 80 }) as DOMRect;
    const titleOf = (tile: Element) => (tile.querySelector(".flow-app-node-title") ?? tile) as Element;
    const pointAt = (x: number, y: number): Element =>
      y > 80 ? elements.appModePane : x >= 300 ? grid : titleOf([toggleTile, promptTile, runTile][Math.floor(x / 100)]);
    Object.assign(document, { elementFromPoint: vi.fn(pointAt) });
    stubPointerCapture();
    const order = () => [...grid.children].map((tile) => (tile as HTMLElement).dataset.nodeId ?? "run");
    // Run fills its tile, so a press on the tile lands on it.
    const runButton = runTile.querySelector(".flow-app-run-button") as HTMLButtonElement;
    return { deps, elements, graph, grid, toggle, prompt, toggleTile, promptTile, runTile, runButton, titleOf, order };
  }

  // A press on `handle`, carried to (x, y) and released there, then the
  // click a browser sends after a release.
  function drag(handle: Element, x: number, y = 40) {
    pointer("pointerdown", handle, 0);
    pointer("pointermove", document, 10);
    pointer("pointermove", document, x, y);
    pointer("pointerup", document, x, y);
    click(handle);
  }

  it("moves a tile onto the half of the tile under the pointer, saves once, and clicks nothing", () => {
    const { deps, graph, toggle, prompt, toggleTile, runTile, runButton, order } = row();
    pointer("pointerdown", runButton, 250);
    pointer("pointermove", document, 260);
    pointer("pointermove", document, 10);
    expect(document.querySelector(".flow-app-move-ghost")).not.toBeNull();
    expect(runTile.classList.contains("moving")).toBe(true);
    expect(toggleTile.classList.contains("drop-before")).toBe(true);

    pointer("pointerup", document, 10);
    click(runButton);
    expect(order()).toEqual(["run", "toggleText-1", "prompt-1"]);
    expect([graph.runAppModeOrder, toggle.appModeOrder, prompt.appModeOrder]).toEqual([0, 1, 2]);
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
    expect(deps.run).not.toHaveBeenCalled();
    expect(document.querySelector(".flow-app-move-ghost")).toBeNull();
    expect(toggleTile.classList.contains("drop-before")).toBe(false);
  });

  it("presses nothing in Design mode: a short press neither flips a toggle tile nor runs", () => {
    const { deps, toggle, toggleTile, runButton } = row();
    pointer("pointerdown", toggleTile, 50);
    pointer("pointermove", document, 53);
    pointer("pointerup", document, 53);
    click(toggleTile);
    expect(toggle.config.true).toBe("false");
    expect(document.querySelector(".flow-app-move-ghost")).toBeNull();

    pointer("pointerdown", runButton, 250);
    pointer("pointerup", document, 250);
    runButton.click();
    expect(deps.run).not.toHaveBeenCalled();
    expect(runButton.getAttribute("aria-disabled")).toBe("true");
  });

  it("puts a tile last when it drops on the grid's background or below its last row", () => {
    const { toggleTile, promptTile, titleOf, order } = row();
    drag(toggleTile, 350);
    expect(order()).toEqual(["prompt-1", "run", "toggleText-1"]);
    drag(titleOf(promptTile), 150, 300);
    expect(order()).toEqual(["run", "toggleText-1", "prompt-1"]);
  });

  it("cancels a move on Escape, and its release clicks nothing", () => {
    const { deps, toggle, toggleTile, runTile, order } = row();
    pointer("pointerdown", toggleTile, 50);
    pointer("pointermove", document, 150);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".flow-app-move-ghost")).toBeNull();
    pointer("pointermove", document, 250);
    pointer("pointerup", document, 250);
    click(toggleTile);
    expect(order()).toEqual(["toggleText-1", "prompt-1", "run"]);
    expect(toggle.config.true).toBe("false");
    expect(deps.persistGraph).not.toHaveBeenCalled();
    expect(runTile.classList.contains("drop-before")).toBe(false);
  });

  it("never starts a move from a field, only from a title or a one-control tile", () => {
    const { promptTile } = row();
    const textarea = promptTile.querySelector("textarea") as HTMLTextAreaElement;
    pointer("pointerdown", textarea, 150);
    pointer("pointermove", document, 250);
    expect(document.querySelector(".flow-app-move-ghost")).toBeNull();
    pointer("pointerup", document, 250);
  });
});

describe("resizing an App mode tile", () => {
  afterEach(unstubGestures);

  // A grid `width` px wide, in which every tile's box is the span it shows,
  // in cells of 140 by 80px: jsdom lays nothing out, and reads gaps as 0.
  function sized(nodes: FlowNodeInstance[], width = 1120) {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("flow-app-grid") ? width : 0;
    });
    stubPointerCapture();
    const { appMode, deps, elements, graph } = setup(nodes);
    appMode.setActive(true);
    appMode.setDesigning(true);
    const board = elements.appModePane.querySelector(".flow-app-board") as HTMLElement;
    const tiles = [...(board.querySelector(".flow-app-grid")?.children ?? [])] as HTMLElement[];
    const span = (tile: HTMLElement) =>
      `${tile.style.getPropertyValue("--tile-columns")}x${tile.style.getPropertyValue("--tile-rows")}`;
    for (const tile of tiles) {
      tile.getBoundingClientRect = () => {
        const [columns, rows] = span(tile).split("x").map(Number);
        return { left: 0, top: 0, width: columns * 140, height: rows * 80 } as DOMRect;
      };
    }
    return { deps, graph, board, tiles, span };
  }

  // Presses `tile`'s grip at its corner and carries it by (dx, dy).
  function pull(tile: HTMLElement, dx: number, dy: number) {
    const { width, height } = tile.getBoundingClientRect();
    pointer("pointerdown", tile.querySelector(".flow-app-tile-grip") as Element, width, height);
    pointer("pointermove", document, width + dx, height + dy);
  }

  it("resizes a tile from its grip in whole cells, live, and saves the size once on release", () => {
    const prompt = node("prompt", { text: "" }, ["text"]);
    const { deps, board, tiles, span } = sized([prompt]);
    const [tile] = tiles;
    pull(tile, 150, 70);
    expect(span(tile)).toBe("4x3");
    expect(tile.querySelector(".flow-app-tile-badge")?.textContent).toBe("4 × 3");
    expect(board.classList.contains("arranging")).toBe(true);
    expect(deps.persistGraph).not.toHaveBeenCalled();

    pointer("pointerup", document, 0);
    expect(prompt.appModeSize).toEqual({ columns: 4, rows: 3 });
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
    expect(tile.querySelector(".flow-app-tile-badge")).toBeNull();
    // Design mode keeps the guides showing once the resize ends.
    expect(board.classList.contains("arranging")).toBe(true);
  });

  it("keeps a tile within the grid's columns and 8 rows, and at least one cell", () => {
    const prompt = node("prompt", { text: "" }, ["text"]);
    const { tiles, span } = sized([prompt]);
    pull(tiles[0], 2000, 2000);
    expect(span(tiles[0])).toBe("6x8");
    pointer("pointermove", document, -2000, -2000);
    expect(span(tiles[0])).toBe("1x1");
    pointer("pointerup", document, 0);
    expect(prompt.appModeSize).toEqual({ columns: 1, rows: 1 });
  });

  it("puts a tile back unsaved on Escape or an unchanged release, and a grip press never clicks", () => {
    const { deps, graph, tiles, span } = sized([node("prompt", { text: "" }, ["text"])]);
    const run = tiles[1];
    pull(run, 300, 0);
    expect(span(run)).toBe("4x1");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(span(run)).toBe("2x1");
    pointer("pointerup", document, 0);
    click(run);

    pull(run, 30, 10);
    pointer("pointerup", document, 0);
    click(run);
    expect(graph.runAppModeSize).toBeUndefined();
    expect(deps.persistGraph).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();

    pull(run, 140, 0);
    pointer("pointerup", document, 0);
    expect(graph.runAppModeSize).toEqual({ columns: 3, rows: 1 });
  });

  it("keeps the dimension a resize left alone, as stored rather than as a narrow grid shows it", () => {
    const prompt = { ...node("prompt", { text: "" }, ["text"]), appModeSize: { columns: 4, rows: 3 } };
    const result = node("generateText", {}, ["text"]);
    const { tiles, span } = sized([prompt, result], 420);
    expect(span(tiles[0])).toBe("2x3");
    pull(tiles[0], 0, 80);
    pointer("pointerup", document, 0);
    expect(prompt.appModeSize).toEqual({ columns: 4, rows: 4 });
    expect(span(tiles[0])).toBe("2x4");

    // A full-row result has no width of its own to keep: it takes the one it shows.
    pull(tiles[1], 0, 80);
    pointer("pointerup", document, 0);
    expect(result.appModeSize).toEqual({ columns: 2, rows: 4 });
  });
});

describe("arranging an App mode tile from the keyboard", () => {
  afterEach(unstubGestures);

  const key = (on: Element, name: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: name,
      altKey: true,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    on.dispatchEvent(event);
    return event;
  };

  it("moves a focused title's tile a place with Alt+Arrow, and the title keeps its focus", () => {
    const toggle = node("toggleText", {}, ["true"]);
    const prompt = node("prompt", { text: "" }, ["text"]);
    const { appMode, deps, elements, graph } = setup([toggle, prompt]);
    appMode.setActive(true);
    appMode.setDesigning(true);
    const grid = elements.appModePane.querySelector(".flow-app-grid") as HTMLElement;
    const order = () => [...grid.children].map((tile) => (tile as HTMLElement).dataset.nodeId ?? "run");
    const title = grid.querySelector('[data-node-id="prompt-1"] > .flow-app-node-title') as HTMLElement;
    expect(title.tabIndex).toBe(0);
    title.focus();

    expect(key(title, "ArrowLeft").defaultPrevented).toBe(true);
    expect(order()).toEqual(["prompt-1", "toggleText-1", "run"]);
    expect(document.activeElement).toBe(title);
    key(title, "ArrowUp"); // already first
    key(title, "ArrowDown");
    key(title, "ArrowRight");
    expect(order()).toEqual(["toggleText-1", "run", "prompt-1"]);
    expect([toggle.appModeOrder, graph.runAppModeOrder, prompt.appModeOrder]).toEqual([0, 1, 2]);
    expect(deps.persistGraph).toHaveBeenCalledTimes(3);
    expect(document.activeElement).toBe(title);
  });

  it("resizes a focused tile a cell with Alt+Shift+Arrow, within the grid's columns", () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("flow-app-grid") ? 420 : 0; // narrow: 2 columns
    });
    const prompt = node("prompt", { text: "" }, ["text"]);
    const { appMode, deps, elements, graph } = setup([prompt]);
    appMode.setActive(true);
    appMode.setDesigning(true);
    const tile = elements.appModePane.querySelector(".flow-app-node") as HTMLElement;
    const title = tile.querySelector(".flow-app-node-title") as HTMLElement;
    const span = () => `${tile.style.getPropertyValue("--tile-columns")}x${tile.style.getPropertyValue("--tile-rows")}`;
    key(title, "ArrowRight", { shiftKey: true }); // already the grid's 2 columns
    expect(deps.persistGraph).not.toHaveBeenCalled();
    key(title, "ArrowLeft", { shiftKey: true });
    key(title, "ArrowDown", { shiftKey: true });
    expect(span()).toBe("1x3");
    expect(prompt.appModeSize).toEqual({ columns: 1, rows: 3 });

    const run = elements.appModePane.querySelector(".flow-app-run-item > .flow-app-run-button") as HTMLElement;
    expect(run.getAttribute("aria-keyshortcuts")).toContain("Alt+Shift+ArrowRight");
    key(run, "ArrowUp", { shiftKey: true }); // a row is the least
    key(run, "ArrowLeft", { shiftKey: true });
    expect(graph.runAppModeSize).toEqual({ columns: 1, rows: 1 });
  });

  it("leaves the arrows to a field, and Mod+Alt+Arrow to Back and Forward", () => {
    const { appMode, deps, elements } = setup([node("prompt", { text: "" }, ["text"])]);
    appMode.setActive(true);
    appMode.setDesigning(true);
    const textarea = elements.appModePane.querySelector("textarea") as HTMLTextAreaElement;
    const title = elements.appModePane.querySelector(".flow-app-node-title") as HTMLElement;
    expect(key(textarea, "ArrowRight").defaultPrevented).toBe(false);
    expect(key(title, "ArrowRight", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(key(title, "ArrowRight", { metaKey: true }).defaultPrevented).toBe(false);
    expect(key(title, "ArrowRight", { altKey: false }).defaultPrevented).toBe(false);
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });
});

describe("App mode's Design mode", () => {
  afterEach(unstubGestures);

  it("arranges nothing outside Design mode, where a press clicks as always", () => {
    const toggle = node("toggleText", { true: "false" }, ["true"]);
    const prompt = node("prompt", { text: "" }, ["text"]);
    const { appMode, deps, elements } = setup([toggle, prompt]);
    appMode.setActive(true);
    const board = elements.appModePane.querySelector(".flow-app-board") as HTMLElement;
    const title = board.querySelector('[data-node-id="prompt-1"] > .flow-app-node-title') as HTMLElement;
    expect(board.classList.contains("is-arrangeable")).toBe(false);
    expect(title.hasAttribute("tabindex")).toBe(false);
    title.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true }),
    );
    expect(deps.persistGraph).not.toHaveBeenCalled();

    (board.querySelector('[data-node-id="toggleText-1"]') as HTMLElement).click();
    expect(toggle.config.true).toBe("true");
    (board.querySelector(".flow-app-run-button") as HTMLButtonElement).click();
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it("locks the fields, holds Run and shows the guides in place, and ends with App mode", () => {
    const { appMode, elements } = setup([node("prompt", { text: "" }, ["text"])]);
    appMode.setActive(true);
    const pane = elements.appModePane;
    const textarea = pane.querySelector("textarea");
    const fields = () => pane.querySelector(".flow-app-node-fields") as HTMLElement;
    const run = () => pane.querySelector(".flow-app-run-button") as HTMLElement;
    const board = () => pane.querySelector(".flow-app-board") as HTMLElement;

    appMode.setDesigning(true);
    expect(appMode.isDesigning()).toBe(true);
    expect(pane.querySelector("textarea")).toBe(textarea);
    expect(fields().inert).toBe(true);
    expect(run().getAttribute("aria-disabled")).toBe("true");
    expect([board().classList.contains("is-arrangeable"), board().classList.contains("arranging")]).toEqual([
      true,
      true,
    ]);
    expect((pane.querySelector(".flow-app-node-title") as HTMLElement).tabIndex).toBe(0);

    appMode.setDesigning(false);
    expect([fields().inert, run().hasAttribute("aria-disabled")]).toEqual([false, false]);
    expect(board().classList.contains("arranging")).toBe(false);

    appMode.setDesigning(true);
    appMode.setActive(false);
    expect(appMode.isDesigning()).toBe(false);
    appMode.setDesigning(true);
    expect(appMode.isDesigning()).toBe(false);
    appMode.setActive(true);
    expect([appMode.isDesigning(), board().classList.contains("is-arrangeable")]).toEqual([false, false]);
  });
});

describe("placeExposedNode", () => {
  function orderedGraph() {
    const toggle = { ...node("toggleText", {}, ["true"]), appModeOrder: 0 };
    const show = { ...node("showText", {}, ["text"]), appModeOrder: 2 };
    const graph: FlowGraph = { nodes: [toggle, show], edges: [], runAppModeOrder: 1 };
    return { graph, toggle, show };
  }

  it("puts a newly exposed input just before Run", () => {
    const { graph, toggle, show } = orderedGraph();
    const image = node("loadImage", {}, ["imagePath"]);
    graph.nodes.push(image);
    placeExposedNode(graph, image);
    expect([toggle.appModeOrder, image.appModeOrder, graph.runAppModeOrder, show.appModeOrder]).toEqual([0, 1, 2, 3]);
  });

  it("puts a newly exposed Prompt before Run, as the field it is", () => {
    const { graph, toggle, show } = orderedGraph();
    const prompt = node("prompt", {}, ["text"]);
    graph.nodes.push(prompt);
    placeExposedNode(graph, prompt);
    expect([toggle.appModeOrder, prompt.appModeOrder, graph.runAppModeOrder, show.appModeOrder]).toEqual([0, 1, 2, 3]);
  });

  it("puts a newly exposed output-only node last", () => {
    const { graph, toggle, show } = orderedGraph();
    const generate = node("generateText", {}, ["text"]);
    graph.nodes.push(generate);
    placeExposedNode(graph, generate);
    expect([toggle.appModeOrder, graph.runAppModeOrder, show.appModeOrder, generate.appModeOrder]).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it("leaves a graph nobody has ordered alone, dropping the node's stale position and size", () => {
    const toggle = node("toggleText", {}, ["true"]);
    const image = { ...node("loadImage", {}, ["imagePath"]), appModeOrder: 0, appModeSize: { columns: 4, rows: 4 } };
    const graph: FlowGraph = { nodes: [toggle, image], edges: [] };
    placeExposedNode(graph, image);
    expect([toggle.appModeOrder, image.appModeOrder, graph.runAppModeOrder]).toEqual([undefined, undefined, undefined]);
    expect(image.appModeSize).toBeUndefined();
  });

  it("ignores an unregistered node's stale position", () => {
    const { graph, toggle } = orderedGraph();
    graph.nodes.push({ ...node("pickImage", {}, ["imagePath"]), appModeOrder: 0 });
    const image = node("loadImage", {}, ["imagePath"]);
    graph.nodes.push(image);
    placeExposedNode(graph, image);
    expect([toggle.appModeOrder, image.appModeOrder, graph.runAppModeOrder]).toEqual([0, 1, 2]);
  });
});

describe("Match Rows inputs in App mode", () => {
  it("offers the Table's column names and the same step controls as the card", async () => {
    const load = node("loadTableRows", { tablePath: "t.table.html" });
    const match = node("matchRows", {}, ["column", "min_score", "limit"]);
    const { appMode, deps, elements, graph } = setup([load, match]);
    graph.edges.push({ id: "e", source: load.id, sourcePort: "rows", target: match.id, targetPort: "rows" });
    appMode.setActive(true);
    await tick();
    const select = elements.appModePane.querySelector(".flow-field-key select") as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual(["Choose", "Name"]);
    select.value = "name";
    select.dispatchEvent(new Event("change"));
    const [score, limit] = elements.appModePane.querySelectorAll<HTMLInputElement>(".flow-int-stepper input");
    expect(score.getAttribute("aria-valuetext")).toBe("70%");
    score.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    limit.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
    expect(match.config).toEqual({ column: "name", min_score: "69", limit: "4" });
    expect(deps.persistGraph).toHaveBeenCalledTimes(3);
  });

  it("ignores a Table's stored columns with a wired path and prevents stepping locked inputs", async () => {
    const path = node("prompt");
    const load = node("loadTableRows", { tablePath: "t.table.html" });
    const match = node("matchRows", { column: "en" }, ["column", "min_score"]);
    const { appMode, deps, elements, graph } = setup([path, load, match], { fileLocked: () => true });
    graph.edges.push(
      { id: "path", source: path.id, sourcePort: "text", target: load.id, targetPort: "path" },
      { id: "rows", source: load.id, sourcePort: "rows", target: match.id, targetPort: "rows" },
    );
    appMode.setActive(true);
    await tick();
    expect(deps.read).not.toHaveBeenCalled();
    const column = elements.appModePane.querySelector(".flow-field-key input") as HTMLInputElement;
    expect([column.hidden, column.readOnly, column.value]).toEqual([false, true, "en"]);
    const score = elements.appModePane.querySelector(".flow-int-stepper input") as HTMLInputElement;
    score.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(score.value).toBe("70");
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });
});

describe("Select Item in App mode", () => {
  it("exposes Markdown as a switch and keeps its value on a locked form", () => {
    const pick = node("selectItem", {}, ["markdown"]);
    const { appMode, elements } = setup([pick]);
    appMode.setActive(true);
    const toggle = elements.appModePane.querySelector(".toggle-switch") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    toggle.click();
    expect(pick.config.markdown).toBe("true");
    appMode.setActive(false);
    const locked = setup([pick], { fileLocked: () => true });
    locked.appMode.setActive(true);
    const reopened = locked.elements.appModePane.querySelector(".toggle-switch") as HTMLButtonElement;
    expect(reopened.getAttribute("aria-checked")).toBe("true");
    expect(reopened.disabled).toBe(true);
  });

  it("edits the comparison text and selects a field by its Table label", async () => {
    const load = node("loadTableRows", { tablePath: "t.table.html" });
    const pick = node("selectItem", {}, ["compare_to", "compare_field"]);
    const { appMode, deps, elements, graph } = setup([load, pick]);
    vi.mocked(deps.read).mockResolvedValue({
      kind: "table",
      columns: [{ id: "source", label: "English", type: "text" }],
      rows: [],
    });
    graph.edges.push({ id: "list", source: load.id, sourcePort: "rows", target: pick.id, targetPort: "list" });
    appMode.setActive(true);
    await tick();
    const text = elements.appModePane.querySelector('input[placeholder="Reference text"]') as HTMLInputElement;
    const select = elements.appModePane.querySelector(".flow-field-key select") as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual(["None", "English (source)"]);
    text.value = "Spring";
    text.dispatchEvent(new Event("input"));
    select.value = "source";
    select.dispatchEvent(new Event("change"));
    expect(select.dataset.tooltip).toBe("source");
    expect(pick.config).toEqual({ compare_to: "Spring", compare_field: "source" });
  });

  it("edits a multiline template and keeps it selectable when reopened locked", () => {
    const pick = node("selectItem", { template: "{{source}}\n{{translation}}" }, ["template"]);
    const { appMode, deps, elements } = setup([pick]);
    appMode.setActive(true);
    const text = elements.appModePane.querySelector("textarea") as HTMLTextAreaElement;
    expect(text.value).toBe(pick.config.template);
    text.value = "{{index}}\n{{source}}";
    text.dispatchEvent(new Event("input"));
    expect(pick.config.template).toBe(text.value);
    expect(deps.persistGraph).toHaveBeenCalledOnce();
    appMode.setActive(false);
    const locked = setup([pick], { fileLocked: () => true });
    locked.appMode.setActive(true);
    const reopened = locked.elements.appModePane.querySelector("textarea") as HTMLTextAreaElement;
    expect([reopened.readOnly, reopened.value]).toEqual([true, text.value]);
  });
});

describe("an exposed Int in App mode", () => {
  it("steps its value with the card's arrows, and picks its control with blank shown as fixed", () => {
    const int = node("int", { value: "4" }, ["value", "control"]);
    const { appMode, deps, elements, opened } = setup([int]);
    appMode.setActive(true);
    const input = elements.appModePane.querySelector<HTMLInputElement>(".flow-int-stepper input");
    expect(input?.value).toBe("4");
    elements.appModePane.querySelector<HTMLButtonElement>('.flow-int-stepper [aria-label="Add 1"]')?.click();
    expect(int.config.value).toBe("5");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);

    const picker = elements.appModePane.querySelector<HTMLButtonElement>("button.picker");
    expect(picker?.querySelector(".picker-choice.current")?.textContent).toBe("fixed");
    picker?.click();
    expect(opened[0].items?.map((item) => item.label)).toEqual(["fixed", "increment", "decrement", "randomize"]);
  });

  // A run moves an Int's value on under the form's own control.
  it("shows a value a run moved on, from the node's config", () => {
    const int = node("int", { value: "4" }, ["value"]);
    const { appMode, elements } = setup([int]);
    appMode.setActive(true);
    int.config.value = "9";
    appMode.showConfig(["int-1"]);
    expect(elements.appModePane.querySelector<HTMLInputElement>(".flow-int-stepper input")?.value).toBe("9");
  });
});

describe("App mode and a disabled node", () => {
  // Its place in the order stays, so it comes back where it was.
  it("shows no tile for a node a run leaves out, and says so when that is every tile", () => {
    const disabled = { ...node("prompt", { text: "hi" }, ["text"]), mode: "disabled" as const };
    const fed = { ...node("showText", {}, ["text"]), id: "showText-2" };
    const other = { ...node("choice", { options: "a" }, ["text"]), id: "choice-3" };
    const { appMode, elements, graph } = setup([disabled, fed, other]);
    graph.edges.push({ id: "e", source: "prompt-1", sourcePort: "text", target: "showText-2", targetPort: "text" });
    appMode.setActive(true);
    const tiles = () =>
      [...elements.appModePane.querySelectorAll<HTMLElement>(".flow-app-node")].map((t) => t.dataset.nodeId);
    expect(tiles()).toEqual(["choice-3"]);

    appMode.setActive(false);
    graph.nodes.splice(2, 1);
    appMode.setActive(true);
    expect(tiles()).toEqual([]);
    expect(elements.appModePane.querySelector(".flow-app-empty")?.textContent).toMatch(/left out of a run/);
  });
});

describe("App mode and a For Each zone", () => {
  const zone = () => {
    const each = node("forEach");
    const field = { ...node("getField", { field1Key: "title" }, ["field_1"]), id: "getField-2" };
    return { each, field };
  };

  it("draws no result for an output the zone gives per item", () => {
    const { each, field } = zone();
    const { appMode, elements, graph } = setup([each, field]);
    graph.edges.push({ id: "e1", source: "forEach-1", sourcePort: "item", target: "getField-2", targetPort: "object" });
    appMode.setActive(true);
    expect(elements.appModePane.querySelector(".flow-app-output-value")).toBeNull();
  });

  it("asks above its results after a zone's first generation, with what the item made", () => {
    const { appMode, deps, elements } = setup([node("prompt", { text: "hi" }, ["text"])]);
    appMode.setActive(true);
    const answer = vi.fn();
    const ask = { flowPath: "story.flow.html", title: "Row 1 done", files: ["/clips/one #1.mp4"], rest: 11, answer };
    const remove = appMode.showAsk(ask);
    const shown = elements.appModePane.firstElementChild as HTMLElement;
    expect(shown.className).toBe("flow-app-ask");
    expect([...shown.querySelectorAll("span, button")].map((part) => part.textContent)).toEqual([
      "Row 1 done",
      "one #1.mp4",
      "Continue with 11 moreStop",
      "Continue with 11 more",
      "Stop",
    ]);
    (shown.querySelector(".flow-app-ask-file") as HTMLButtonElement).click();
    expect(deps.previewResult).toHaveBeenCalledWith("clips/one #1.mp4");
    const [go, stop] = [...shown.querySelectorAll(".flow-app-ask-buttons button")] as HTMLButtonElement[];
    go.click();
    stop.click();
    expect(answer.mock.calls).toEqual([[true], [false]]);

    appMode.setActive(false);
    appMode.setActive(true);
    expect(elements.appModePane.firstElementChild?.className).toBe("flow-app-ask");
    remove();
    expect(elements.appModePane.querySelector(".flow-app-ask")).toBeNull();
  });

  // The view shows every Flow its group opens, and a Continue answers the
  // run that asked, whichever Flow shows.
  it("shows an ask only while the Flow whose run asked shows", () => {
    const { appMode, deps, elements } = setup([node("prompt", { text: "hi" }, ["text"])]);
    let shown = "other.flow.html";
    deps.flowPath = () => shown;
    appMode.setActive(true);
    const answer = vi.fn();
    const remove = appMode.showAsk({ flowPath: "story.flow.html", title: "Row 1 done", files: [], rest: 2, answer });
    expect(elements.appModePane.querySelector(".flow-app-ask")).toBeNull();

    shown = "story.flow.html";
    appMode.setActive(false);
    appMode.setActive(true);
    expect(elements.appModePane.querySelector(".flow-app-ask")).not.toBeNull();
    remove();
    expect(elements.appModePane.querySelector(".flow-app-ask")).toBeNull();
  });
});
