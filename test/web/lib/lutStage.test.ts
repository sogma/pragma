// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { grayLut } from "../../../src/protocol/looks.ts";

// jsdom draws no HTML in a canvas: these stand in for a browser that does,
// with a GPU or without one.
function drawingBrowser(webgl2: boolean): () => void {
  const prototype = HTMLCanvasElement.prototype as HTMLCanvasElement & { requestPaint?: () => void };
  const context = globalThis as { CanvasRenderingContext2D?: unknown };
  const hadContext = "CanvasRenderingContext2D" in context;
  context.CanvasRenderingContext2D ??= class {};
  const drawing = (context.CanvasRenderingContext2D as { prototype: Record<string, unknown> }).prototype;
  drawing.drawElementImage = () => undefined;
  prototype.requestPaint = () => undefined;
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return webgl2 ? { getExtension: () => null } : null;
      }
    },
  );
  return () => {
    delete drawing.drawElementImage;
    delete prototype.requestPaint;
    if (!hadContext) delete context.CanvasRenderingContext2D;
  };
}

let undo: (() => void) | undefined;

afterEach(() => {
  undo?.();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("whether the stage draws a LUT file's look", () => {
  it("needs HTML in a canvas and WebGL2 both", async () => {
    undo = drawingBrowser(true);
    expect((await import("../../../web/lib/lutStage.ts")).drawsLutFiles()).toBe(true);
  });

  it("says no where WebGL2 isn't there, so the pane says the look shows only in Export", async () => {
    undo = drawingBrowser(false);
    expect((await import("../../../web/lib/lutStage.ts")).drawsLutFiles()).toBe(false);
  });
});

it("on zoom redraws from the first resized LUT, or from the bottom for a pending mask change", async () => {
  undo = drawingBrowser(true);
  const { createLutStage } = await import("../../../web/lib/lutStage.ts");
  const box = document.createElement("ol");
  let zoom = 1;
  const stage = createLutStage(box, () => zoom);
  const copied: string[] = [];
  const layer = (key: string) => ({
    key,
    item: box.appendChild(document.createElement("li")),
    width: 100,
    height: 80,
    beneath() {
      copied.push(key);
      return document.createElement("ol");
    },
  });
  const film = (key: string) => ({ ...layer(key), scale: () => 1, paint: vi.fn() });
  const under = film("under");
  const lut = { ...layer("lut"), lut: grayLut([1, 0, 0], 2) };
  stage.draw([under, lut, film("over")]);
  expect(copied.splice(0)).toEqual(["under", "lut", "over"]);
  zoom = 1.001;
  stage.rescale();
  expect(copied).toEqual([]);
  zoom = 2;
  stage.rescale();
  expect(copied.splice(0)).toEqual(["lut", "over"]);
  expect(under.item.querySelector("canvas")?.width).toBe(100);
  expect(lut.item.querySelector("canvas")?.width).toBe(200);
  box.dataset.masks = "1";
  stage.rescale();
  expect(copied.splice(0)).toEqual(["under", "lut", "over"]);
  box.dataset.masks = "2";
  await Promise.resolve();
  stage.rescale();
  await new Promise<number>(requestAnimationFrame);
  expect(copied).toEqual(["under", "lut", "over"]);
  stage.dispose();
});

it("lays a copy out at one screen pixel to a canvas pixel at any display scale", async () => {
  undo = drawingBrowser(true);
  const { createLutStage } = await import("../../../web/lib/lutStage.ts");
  const box = document.createElement("ol");
  const stage = createLutStage(box, () => 1);
  for (const ratio of [1.5, 2]) {
    vi.stubGlobal("devicePixelRatio", ratio);
    const item = box.appendChild(document.createElement("li"));
    const root = document.createElement("ol");
    const film = { width: 100, height: 80, beneath: () => root, scale: () => 1, paint: vi.fn() };
    stage.draw([{ key: `at ${ratio}`, item, ...film }]);
    expect(Number(root.style.getPropertyValue("zoom")) * ratio).toBeCloseTo(1, 5);
  }
  stage.dispose();
});

it("at a step of a stroke on a mask redraws what lies over its layer alone, and all at any other change", async () => {
  undo = drawingBrowser(true);
  const { createLutStage } = await import("../../../web/lib/lutStage.ts");
  const box = document.body.appendChild(document.createElement("ol"));
  const stage = createLutStage(box, () => 1);
  const live = document.createElement("li");
  live.className = "canvas-live-mask-box";
  const drawing = live.appendChild(document.createElement("canvas"));
  const copied: string[] = [];
  const roots: HTMLElement[] = [];
  const film = (key: string, holds: boolean) => ({
    ...{ key, width: 100, height: 80, scale: () => 1, paint: vi.fn() },
    item: box.appendChild(document.createElement("li")),
    beneath() {
      copied.push(key);
      const root = document.createElement("ol");
      if (holds) root.append(live.cloneNode(true));
      roots.push(root);
      return root;
    },
  });
  stage.draw([film("under", false), film("over", true)]);
  box.append(live);
  const settled = async () => {
    await new Promise<number>(requestAnimationFrame);
    await new Promise<number>(requestAnimationFrame);
    return copied.splice(0);
  };
  await settled();
  drawing.dataset.drawn = "1";
  expect(await settled()).toEqual(["over"]);
  drawing.dataset.drawn = "2";
  box.dataset.masks = "1";
  expect(await settled()).toEqual(["under", "over"]);
  // Its own item may be hidden while the stroke is drawn beside it.
  expect(roots.map(({ style }) => style.visibility)).toEqual(roots.map(() => "visible"));
  stage.dispose();
  box.remove();
});

// A browser that draws HTML in a canvas, each canvas told in words: a picture
// by its name, an adjustment by its name around all it read. A write to a
// canvas in another's copy has the browser ask for that one again.
function tellingBrowser() {
  const drawn = new Map<HTMLCanvasElement, string>();
  const asked = new Set<HTMLCanvasElement>();
  const refused = new Set<HTMLCanvasElement>();
  const draws = new Map<HTMLCanvasElement, number>();
  const clock = { currentTime: 0 };
  const told = (canvas: HTMLCanvasElement) => drawn.get(canvas) ?? "";
  function write(canvas: HTMLCanvasElement, text: string) {
    drawn.set(canvas, text);
    const outer = canvas.parentElement?.closest("canvas");
    if (outer) asked.add(outer);
  }
  const contextOf = (canvas: HTMLCanvasElement) => ({
    reset: () => write(canvas, ""),
    clearRect: () => write(canvas, ""),
    drawImage: (from: HTMLCanvasElement) => write(canvas, `${told(canvas)} ${told(from)}`.trim()),
    drawElementImage(root: Element) {
      if (refused.delete(canvas)) throw new DOMException("No cached paint record for element.", "InvalidStateError");
      const layers = Array.from(root.children, ({ firstChild }) =>
        firstChild instanceof HTMLCanvasElement ? told(firstChild) : firstChild?.textContent,
      );
      write(canvas, layers.join(" "));
    },
  });
  /** Its look in place of what `canvas` shows, or of `input`. */
  function look(name: string, canvas: HTMLCanvasElement, input = canvas) {
    draws.set(canvas, (draws.get(canvas) ?? 0) + 1);
    return `${name}(${told(input)})`;
  }

  const undoDrawing = drawingBrowser(true);
  const prototype = HTMLCanvasElement.prototype as HTMLCanvasElement & { requestPaint(): void };
  prototype.requestPaint = function () {
    asked.add(this);
  };
  // Setting a canvas's size clears it, the size it has included.
  const resize = Object.getOwnPropertyDescriptor(prototype, "width")?.set;
  vi.spyOn(prototype, "width", "set").mockImplementation(function (this: HTMLCanvasElement, width) {
    resize?.call(this, width);
    drawn.delete(this);
  });
  vi.spyOn(prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return contextOf(this) as unknown as RenderingContext;
  });
  Object.defineProperty(document, "timeline", { value: clock, configurable: true });
  vi.doMock("../../../web/lib/videoLut.ts", () => ({
    createLutRenderer: () => ({
      draw(canvas: HTMLCanvasElement) {
        const looked = document.createElement("canvas");
        drawn.set(looked, look("lut", canvas));
        return looked;
      },
      dispose: () => undefined,
    }),
  }));
  undo = () => {
    undoDrawing();
    vi.doUnmock("../../../web/lib/videoLut.ts");
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, "timeline");
  };
  return {
    ...{ told, write, look, asked, refused, draws },
    /** Asks for each canvas that changed, in the order `rank` gives them. */
    frame(rank: (canvas: HTMLCanvasElement) => number) {
      clock.currentTime += 16;
      const now = [...asked].sort((a, b) => rank(a) - rank(b));
      asked.clear();
      draws.clear();
      for (const canvas of now) canvas.dispatchEvent(new Event("paint"));
    },
  };
}

describe("a stack of adjustments", () => {
  // Lowest first. One right on another of its kind reads its pixels, and any
  // other a copy: a masked one isn't all that lies there.
  const STACKS = {
    "three Films": ["low", "mid", "top"],
    "a masked Film between two": ["low", "masked", "top"],
    "a LUT between two Films": ["low", "lut", "top"],
    "two LUTs under a Film": ["lut", "lut", "top"],
    "two LUTs over a Film": ["low", "lut", "lut"],
  };
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const everyWay = Object.entries(STACKS).flatMap(([kind, names]) => orders.map((order) => ({ kind, names, order })));

  async function stacked(names: readonly string[], order: readonly number[]) {
    const browser = tellingBrowser();
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    const items = names.map(() => document.createElement("li"));
    // All an adjustment reads: the photo, then each one below it.
    function copy(below: number) {
      const root = document.createElement("ol");
      root.appendChild(document.createElement("li")).textContent = "photo";
      for (let index = 0; index < below; index++) {
        const canvas = root.appendChild(document.createElement("li")).appendChild(document.createElement("canvas"));
        canvas.dataset.copyOf = String(index);
      }
      return root;
    }
    stage.draw(
      names.map((name, index) => {
        const lower = names[index - 1];
        const alike = lower !== undefined && lower !== "masked" && (lower === "lut") === (name === "lut");
        const base = {
          ...{ key: String(index), item: items[index], width: 8, height: 8, beneath: () => copy(index) },
          under: alike ? String(index - 1) : undefined,
        };
        if (name === "lut") return { ...base, lut: grayLut([1, 0, 0], 2) };
        return {
          ...{ ...base, scale: () => 1 },
          paint: (output, input) => browser.write(output, browser.look(name, output, input)),
        };
      }),
    );
    const canvases = items.map((item) => item.firstElementChild as HTMLCanvasElement);
    return {
      ...{ ...browser, stage, copy, canvases },
      frame: () => browser.frame((canvas) => order.indexOf(canvases.indexOf(canvas))),
      shown: () => canvases.map(browser.told),
      mostDraws: () => Math.max(0, ...browser.draws.values()),
    };
  }

  // What each shows once it has read all that lies under it as drawn now.
  function wanted(names: readonly string[], photo = "photo"): string[] {
    const read = [photo];
    for (const name of names) read.push(`${name}(${read.join(" ")})`);
    return read.slice(1);
  }

  it.each(everyWay)("draws $kind whole in one frame, each once, the browser asking $order", async (way) => {
    const { shown, frame, mostDraws, asked, stage } = await stacked(way.names, way.order);
    // One that wrote in its copy is asked for again, and so is each over it.
    for (const _ of way.names) {
      frame();
      expect(shown()).toEqual(wanted(way.names));
      expect(mostDraws()).toBeLessThan(2);
    }
    expect(asked.size).toBe(0);
    stage.dispose();
  });

  it.each(everyWay)("shows a picture that lands late in the copies of $kind, in turn $order", async (way) => {
    const { shown, frame, canvases, asked, stage } = await stacked(way.names, [0, 1, 2]);
    for (const _ of way.names) frame();
    for (const index of way.order) {
      const photo = canvases[index].querySelector("li");
      if (!photo) continue;
      photo.textContent = "late";
      asked.add(canvases[index]);
      frame();
    }
    expect(shown()).toEqual(wanted(way.names, "late"));
    stage.dispose();
  });

  it.each(everyWay)("carries a change to the lowest of $kind up in one frame, asked $order", async (way) => {
    const { shown, frame, canvases, mostDraws, draws, write, stage } = await stacked(way.names, way.order);
    for (const _ of way.names) frame();
    write(canvases[0], "changed(photo)");
    stage.redrawAbove("0");
    frame();
    expect(shown()).toEqual(wanted(["changed", ...way.names.slice(1)]));
    expect([mostDraws(), draws.has(canvases[0])]).toEqual([1, false]);
    stage.dispose();
  });

  it("draws one the browser refused once it asks for that one", async () => {
    const names = STACKS["a masked Film between two"];
    const { shown, frame, canvases, refused, stage } = await stacked(names, [0, 1, 2]);
    refused.add(canvases[2]);
    frame();
    expect(shown()).toEqual(wanted(names));
    stage.dispose();
  });

  it("fills a sample of what lies under one with the adjustments there, as drawn and as each changes", async () => {
    const names = STACKS["a masked Film between two"];
    const { frame, canvases, copy, told, write, asked, stage } = await stacked(names, [0, 1, 2]);
    const sampler = stage.sampler(vi.fn());
    if (!sampler) throw new Error("No sampler");
    document.body.append(sampler.element);
    sampler.draw(copy(2), 8, 8);
    // Asked for ahead of the stack itself.
    sampler.element.dispatchEvent(new Event("paint"));
    expect(told(sampler.element)).toBe(["photo", ...wanted(names).slice(0, 2)].join(" "));
    for (const _ of [sampler, ...names]) frame();
    expect(asked.size).toBe(0);
    write(canvases[0], "changed(photo)");
    stage.redrawAbove("0");
    for (let k = 0; k < 2; k++) frame();
    expect(told(sampler.element)).toBe(["photo", ...wanted(["changed", "masked"])].join(" "));
    sampler.element.remove();
    stage.dispose();
  });
});

describe("sampling the input to an adjustment", () => {
  it("offers no sampler where a canvas cannot draw HTML", async () => {
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    expect(stage.sampler(vi.fn())).toBeUndefined();
    stage.dispose();
  });

  it("reads a bounded copy without WebGL, and clears the sample on a refused read", async () => {
    undo = drawingBrowser(false);
    const { createLutStage, samplePixels } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 4);
    const sample = vi.fn();
    const sampler = stage.sampler((image) => sample(samplePixels(image)));
    if (!sampler) throw new Error("No sampler");
    const { element } = sampler;
    const pixels = new Uint8ClampedArray([12, 34, 56, 255]);
    const context = { reset: vi.fn(), drawElementImage: vi.fn(), getImageData: vi.fn(() => ({ data: pixels })) };
    Object.defineProperty(element, "getContext", { value: () => context });
    const root = document.createElement("ol");
    root.innerHTML = `<li style="filter: url('#ink')"></li><svg><filter id="ink"></filter></svg>`;
    sampler.draw(root, 1200, 2400);
    expect([element.width, element.height]).toEqual([256, 512]);
    const id = root.querySelector("filter")?.id;
    expect(id).not.toBe("ink");
    expect(root.querySelector("li")?.getAttribute("style")).toBe(`filter: url('#${id}')`);
    element.dispatchEvent(new Event("paint"));
    expect(context.drawElementImage).toHaveBeenCalledWith(root, 0, 0, 256, 512);
    expect(sample).toHaveBeenCalledExactlyOnceWith(pixels);
    sampler.draw(document.createElement("ol"), 4, 1);
    expect([element.width, element.height]).toEqual([4, 1]);
    context.getImageData.mockImplementationOnce(() => {
      throw new DOMException("Tainted canvas", "SecurityError");
    });
    element.dispatchEvent(new Event("paint"));
    expect(sample).toHaveBeenLastCalledWith(new Uint8ClampedArray());
    stage.dispose();
  });

  it("gives a copy's masks ids of their own, what softens them too", async () => {
    undo = drawingBrowser(false);
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    const root = document.createElement("ol");
    root.innerHTML = `<li style="mask: url(&quot;#m&quot;)"></li><svg><filter id="m-soft"></filter><mask id="m"><g filter="url(#m-soft)"></g></mask></svg>`;
    stage.sampler(vi.fn())?.draw(root, 10, 10);
    const [mask, soft] = ["mask", "filter"].map((name) => root.querySelector(name)?.id);
    expect([mask, soft]).not.toEqual(["m", "m-soft"]);
    expect(root.querySelector("li")?.getAttribute("style")).toBe(`mask: url('#${mask}')`);
    expect(root.querySelector("g")?.getAttribute("filter")).toBe(`url('#${soft}')`);
    stage.dispose();
  });

  it("gives a copy's gradients ids of their own, and the shapes they fill follow", async () => {
    undo = drawingBrowser(false);
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    const root = document.createElement("ol");
    root.innerHTML = ["linearGradient", "radialGradient"]
      .map((kind) => `<li><svg><${kind} id="${kind}"></${kind}><path fill="url(#${kind})"/></svg></li>`)
      .join("");
    stage.sampler(vi.fn())?.draw(root, 10, 10);
    for (const svg of root.querySelectorAll("svg")) {
      const [gradient, path] = svg.children;
      expect(gradient.id).not.toBe(gradient.localName);
      expect(path.getAttribute("fill")).toBe(`url('#${gradient.id}')`);
    }
    stage.dispose();
  });

  it("gives a shape's mask an id of its own, and the stroke it cuts follows", async () => {
    undo = drawingBrowser(false);
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    const root = document.createElement("ol");
    root.innerHTML = `<li><svg><mask id="outside"></mask><path mask="url(#outside)"/></svg></li>`;
    stage.sampler(vi.fn())?.draw(root, 10, 10);
    const mask = root.querySelector("mask");
    expect(mask?.id).not.toBe("outside");
    expect(root.querySelector("svg > path")?.getAttribute("mask")).toBe(`url('#${mask?.id}')`);
    stage.dispose();
  });

  it("reads one pixel at the copy's full size, and none before the copy has painted", async () => {
    undo = drawingBrowser(false);
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    const sampler = stage.sampler(vi.fn());
    if (!sampler) throw new Error("No sampler");
    const pixel = new Uint8ClampedArray([1, 2, 3, 255]);
    const context = {
      reset: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      drawElementImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: pixel })),
    };
    Object.defineProperty(sampler.element, "getContext", { value: () => context });
    expect(sampler.pixel(0, 0)).toBeUndefined();
    const root = document.createElement("ol");
    sampler.draw(root, 4000, 3000);
    context.drawElementImage.mockImplementationOnce(() => {
      throw new DOMException("No cached paint record for element.", "InvalidStateError");
    });
    expect(sampler.pixel(10, 20)).toBeUndefined();
    expect(sampler.pixel(1200.7, 800.2)).toBe(pixel);
    expect(context.rect).toHaveBeenLastCalledWith(0, 0, 1, 1);
    expect(context.drawElementImage).toHaveBeenLastCalledWith(root, -1200, -800, 4000, 3000);
    stage.dispose();
  });
});
