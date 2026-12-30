// @vitest-environment jsdom
// How a change to what a canvas draws in 3D lands: every picture it needs drawn
// first, then one edit, or nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasLayerModel } from "../../src/protocol/api.ts";
import { type ExtrudedLayer, extrusionMark, type LayerExtrusion } from "../../src/protocol/canvasExtrusion.ts";
import type {
  CanvasImageLayer,
  CanvasLayer,
  CanvasObjectLayer,
  CanvasTextLayer,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_LIGHT, type ObjectLight, type OwnLight, snapshotMark } from "../../src/protocol/canvasObject.ts";
import { createObjectEdits, type ObjectChange, type ObjectScene } from "../../web/canvasObjectEdits.ts";
import { UnreadableModel } from "../../web/lib/modelFile.ts";
import { ModelClosed, No3D, type ObjectDrawings } from "../../web/services/objectDrawings.ts";
import { createPaintedImages } from "../../web/services/paintedImages.ts";
import { EXTRUSION } from "../support/extrusion.ts";
import { fakeObjectDrawings, solidBox } from "../support/objectDrawings.ts";

const model = (name: string, version = "1"): CanvasLayerModel => ({
  ...{ path: `models/${name}.glb`, version, bytes: 100 },
  digest: `${name}-${version}`,
});
let keys = 0;
const VIEW = { turn: -32, tilt: 14, lens: 50 };
const SUNSET: ObjectLight = { ...DEFAULT_LIGHT, setup: "sunset" };

// At rest: its picture is drawn from what the file holds.
function object(name: string, over: Partial<CanvasObjectLayer> = {}): CanvasObjectLayer {
  const layer: CanvasObjectLayer = {
    ...{ kind: "object", key: ++keys, name, model: `${name}.glb`, snapshot: `poster.canvas/${name}.png` },
    ...{ x: 0, y: 0, width: 300, height: 300, view: VIEW, opacity: 1 },
    ...over,
  };
  return { mark: snapshotMark(layer, DEFAULT_LIGHT, model(name).digest ?? ""), ...layer };
}

// The same for a text or an image given depth, by default one that is there.
const solid = <Layer extends ExtrudedLayer>(layer: Layer, contents: string): Layer => {
  const flat = layer.kind === "text" ? undefined : { width: layer.width ?? 0, height: layer.height ?? 0 };
  const mark = extrusionMark(layer, flat, DEFAULT_LIGHT, contents);
  return { ...layer, extrusion: { ...layer.extrusion, mark } };
};
const text = (name: string, over: Partial<LayerExtrusion> = {}) =>
  solid<CanvasTextLayer & { extrusion: LayerExtrusion }>(
    {
      ...{ kind: "text", key: ++keys, name, text: name, x: 0, y: 0, opacity: 1, size: 100, lineHeight: 1.2 },
      ...{ color: "#f6e3c2", align: "left", font: "Anton.ttf" },
      extrusion: { ...EXTRUSION, snapshot: `poster.canvas/${name}.png`, ...over },
    },
    "Anton.ttf-1",
  );
const photo = (name: string, over: Partial<LayerExtrusion> = {}) =>
  solid<CanvasImageLayer & { extrusion: LayerExtrusion }>(
    {
      ...{ key: ++keys, name, src: `${name}.jpg`, x: 0, y: 0, width: 600, height: 400, opacity: 1 },
      extrusion: { ...EXTRUSION, snapshot: `poster.canvas/${name}.png`, ...over },
    },
    `${name}.jpg-1`,
  );

function setup(...layers: CanvasLayer[]) {
  let scene: ObjectScene | undefined = { width: 1000, height: 800, layers, light: DEFAULT_LIGHT };
  const models: Record<string, CanvasLayerModel | undefined> = Object.fromEntries(
    layers.flatMap((layer) => (layer.kind === "object" ? [[layer.model, model(layer.name)]] : [])),
  );
  const painted = createPaintedImages({ encode: vi.fn(), send: vi.fn(async () => undefined) });
  const drawings = fakeObjectDrawings();
  const gone = new Set<string>();
  // What the server told of each file, by its path: a missing one is null.
  const contents = new Map<string, string | null | undefined>();
  const told = (src: string) => (contents.has(src) ? contents.get(src) : `${src}-1`);
  const land = vi.fn((next: ObjectScene) => {
    scene = next;
    return true;
  });
  const lookUp = vi.fn(async (_srcs: readonly string[]) => undefined);
  const announce = vi.fn();
  const changed = vi.fn();
  const expectEdit = vi.fn();
  const press = { over: Promise.resolve() };
  const edits = createObjectEdits({
    ...{ drawings, painted, lookUp, land, changed, announce },
    scene: () => scene && { path: "poster.canvas.html", ...scene },
    model: (src) => models[src],
    solid(layer) {
      const src = layer.kind === "text" ? layer.font : layer.kind === "shape" ? undefined : layer.src;
      const held = src === undefined ? "" : told(src);
      if (held === null && layer.kind !== "text") return undefined;
      const words = layer.kind === "text" ? `${layer.text}/${layer.size}/${layer.width}` : `${layer.width}`;
      const flat = layer.kind === "text" ? { letters: layer.size } : { width: layer.width ?? 0, height: 400 };
      const like = `${src}/${layer.kind === "text" ? layer.text : ""}`;
      return {
        source: { key: `${src}/${held}/${words}`, like, name: layer.name, flat, read: vi.fn() },
        contents: held ?? undefined,
      };
    },
    flat: (layer) => (layer.kind === "text" ? undefined : { width: layer.width ?? 0, height: layer.height ?? 0 }),
    hasPicture: (snapshot) => !gone.has(snapshot),
    folder: () => "poster.canvas",
    still: () => press.over,
    expect: expectEdit,
  });
  const change = (at: number, patch: object, key?: string): ObjectChange => ({
    label: "Change Object",
    key,
    apply: (now) => ({
      ...now,
      layers: now.layers.map((l, i) => (i === at ? ({ ...l, ...patch } as CanvasLayer) : l)),
    }),
  });
  return {
    ...{ edits, drawings, land, lookUp, announce, changed, models, gone, contents, expectEdit, press, painted, change },
    light: (light: ObjectLight): ObjectChange => ({
      label: "Change Light",
      key: "light",
      apply: (now) => ({ ...now, light }),
    }),
    now: () => scene as ObjectScene,
    objects: () => (scene as ObjectScene).layers as CanvasObjectLayer[],
    solids: () => (scene as ObjectScene).layers as ExtrudedLayer[],
    set: (next: ObjectScene | undefined) => {
      scene = next;
    },
  };
}

const drawnAll = async (drawings: ReturnType<typeof fakeObjectDrawings>, count: number) => {
  for (let i = 0; i < count; i++) {
    await vi.waitFor(() => expect(drawings.pending.length).toBeGreaterThan(i));
    drawings.pending[i].done();
  }
};

beforeEach(() => {
  let urls = 0;
  URL.createObjectURL = () => `blob:${++urls}`;
  URL.revokeObjectURL = vi.fn();
});

describe("a change to one object", () => {
  it("lands its new picture and its mark with it, as one edit", async () => {
    const { edits, land, objects, change, painted, drawings, expectEdit } = setup(object("chair"));
    const view = { ...VIEW, turn: 90 };
    const made = edits.land(change(0, { view }));
    expect(edits.busy()).toBe(true);
    expect(land).not.toHaveBeenCalled();
    expect(expectEdit).toHaveBeenCalledWith("poster.canvas.html", expect.any(Promise));
    expect(await made).toBe(true);
    expect(land).toHaveBeenCalledTimes(1);
    const [chair] = objects();
    expect(chair).toMatchObject({ view, mark: snapshotMark(chair, DEFAULT_LIGHT, "chair-1") });
    expect(chair.snapshot).toMatch(/^poster\.canvas\/[0-9a-f]{32}\.png$/);
    expect(painted.picture(chair.snapshot)).toMatchObject({ width: 300, height: 300 });
    expect(drawings.rest).toHaveBeenCalled();
    expect(edits.busy()).toBe(false);
  });

  it("lands at once when nothing it shows is new, as a change taken back or a light it doesn't use", async () => {
    const { edits, land, drawings, change, objects } = setup(object("chair"));
    const hidden: OwnLight = { ...SUNSET, hidden: true };
    void edits.land(change(0, { light: hidden }));
    expect(land).toHaveBeenCalledTimes(1);
    expect(objects()[0]).toMatchObject({ light: hidden, snapshot: "poster.canvas/chair.png" });
    expect(drawings.picture).not.toHaveBeenCalled();
  });

  it("uses the saved shine on redraw without changing a model's unlit picture", async () => {
    const chair = object("chair", { unlit: true });
    const { edits, drawings, change, objects } = setup(chair);
    expect(await edits.land(change(0, { shine: -50 }))).toBe(true);
    expect(objects()[0]).toMatchObject({ shine: -50, snapshot: chair.snapshot, mark: chair.mark });
    expect(drawings.picture).not.toHaveBeenCalled();
    expect(await edits.land(change(0, { unlit: undefined }))).toBe(true);
    expect(drawings.picture.mock.calls[0][1].shine).toBe(-50);
    expect(objects()[0].mark).toBe(snapshotMark(objects()[0], DEFAULT_LIGHT, "chair-1"));
  });

  it("shows the change until it lands, with an edit tried out on top of it", async () => {
    const { edits, now, change, drawings, objects } = setup(object("chair"));
    drawings.held = true;
    const view = { ...VIEW, turn: 90 };
    const made = edits.land(change(0, { view }));
    expect(edits.shown(now()).layers[0]).toMatchObject({ view });
    expect(objects()[0]).toMatchObject({ view: VIEW });
    const moved = [{ ...objects()[0], x: 40 }];
    expect(edits.over(moved)[0]).toMatchObject({ x: 40, view });
    await drawnAll(drawings, 1);
    await made;
    expect(edits.shown(now())).toEqual(now());
  });

  it("draws again when an edit meanwhile changes what the picture shows, and not for any other", async () => {
    const { edits, now, set, change, drawings, objects } = setup(object("chair"));
    drawings.held = true;
    const made = edits.land(change(0, { view: { ...VIEW, turn: 90 } }));
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    set({ ...now(), layers: [{ ...objects()[0], x: 77, rotation: 30 }] });
    await drawnAll(drawings, 2);
    expect(await made).toBe(true);
    expect(drawings.pending.map(({ look }) => look.rotation)).toEqual([undefined, 30]);
    const [chair] = objects();
    expect(chair).toMatchObject({ x: 77, rotation: 30, mark: snapshotMark(chair, DEFAULT_LIGHT, "chair-1") });
  });

  it("draws again when the model's file changes while it is being drawn", async () => {
    const { edits, change, drawings, objects, lookUp, models } = setup(object("chair"));
    lookUp.mockImplementationOnce(async () => {
      models["chair.glb"] = model("chair", "2");
      return undefined;
    });
    expect(await edits.land(change(0, { view: { ...VIEW, turn: 90 } }))).toBe(true);
    expect(drawings.picture).toHaveBeenCalledTimes(2);
    expect(objects()[0].mark).toBe(snapshotMark(objects()[0], DEFAULT_LIGHT, "chair-2"));
  });

  it("gives up on a model whose file never stops changing", async () => {
    const { edits, change, drawings, land, announce } = setup(object("chair"));
    drawings.open.mockRejectedValue(new ModelClosed("changed"));
    expect(await edits.land(change(0, { view: { ...VIEW, turn: 90 } }))).toBe(false);
    expect(land).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith("“chair” couldn't be drawn, so nothing changed.");
  });

  it("waits for a press to end before it draws or lands", async () => {
    const { edits, change, drawings, press } = setup(object("chair"));
    const held = Promise.withResolvers<void>();
    press.over = held.promise;
    const made = edits.land(change(0, { view: { ...VIEW, turn: 90 } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(drawings.picture).not.toHaveBeenCalled();
    held.resolve();
    expect(await made).toBe(true);
  });

  it("never draws more pixels than a painted image may hold", async () => {
    const { edits, change, drawings } = setup(object("chair"));
    await edits.land(change(0, { width: 20_000, height: 20_000 }));
    expect(drawings.picture.mock.calls[0][2]).toBe(6324);
  });
});

describe("a change to several objects", () => {
  const three = () => [object("chair"), object("lamp", { hidden: true }), object("vase", { locked: true })];

  it("lights every object using the canvas's light in one edit, hidden and locked ones too", async () => {
    const own = object("sign", { light: { ...SUNSET, setup: "neon" } });
    const { edits, light, land, objects, now } = setup(...three(), own);
    expect(await edits.land(light(SUNSET))).toBe(true);
    expect(land).toHaveBeenCalledTimes(1);
    expect(now().light).toEqual(SUNSET);
    for (const each of objects().slice(0, 3)) expect(each.mark).toBe(snapshotMark(each, SUNSET, `${each.name}-1`));
    expect(objects()[3]).toBe(own);
  });

  it("redraws only the unlit model whose shadow a new light direction moves", async () => {
    const chair = object("chair", { unlit: true, groundShadow: { amount: 45, softness: 20 } });
    const lamp = object("lamp", { unlit: true });
    const { edits, light, objects, drawings } = setup(chair, lamp);
    expect(await edits.land(light(SUNSET))).toBe(true);
    expect(drawings.picture).not.toHaveBeenCalled();
    const moved = { ...SUNSET, right: 10 };
    expect(await edits.land(light(moved))).toBe(true);
    expect(drawings.picture).toHaveBeenCalledOnce();
    expect(drawings.picture.mock.calls[0][1]).toMatchObject({
      unlit: true,
      light: moved,
      groundShadow: chair.groundShadow,
    });
    expect(objects()[0].mark).toBe(snapshotMark(chair, moved, "chair-1"));
    expect(objects()[1]).toBe(lamp);
  });

  it("changes nothing when the second of three can't be drawn", async () => {
    const { edits, light, land, announce, drawings, now } = setup(...three());
    const before = now();
    drawings.held = true;
    const made = edits.land(light(SUNSET));
    await drawnAll(drawings, 1);
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(2));
    drawings.pending[1].fail(new Error("out of memory"));
    expect(await made).toBe(false);
    expect(land).not.toHaveBeenCalled();
    expect(now()).toBe(before);
    expect(announce).toHaveBeenCalledWith("“lamp” couldn't be drawn, so nothing changed.");
    // The one drawn is let go.
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it("leaves out one whose model is missing or can't be read, and lights the others", async () => {
    const { edits, light, objects, models, drawings, now } = setup(...three());
    delete models["lamp.glb"];
    const opens = drawings.open.getMockImplementation();
    drawings.open.mockImplementation(async (which, look) => {
      if (which.path.includes("vase")) throw new UnreadableModel("“vase.glb” isn't a 3D file.");
      await opens?.(which, look);
    });
    const [, lamp, vase] = objects();
    expect(await edits.land(light(SUNSET))).toBe(true);
    expect(now().light).toEqual(SUNSET);
    expect(objects()[0].mark).toBe(snapshotMark(objects()[0], SUNSET, "chair-1"));
    expect(objects().slice(1)).toEqual([lamp, vase]);
  });

  it("says why nothing changed when the one object it was for can't be drawn", async () => {
    const { edits, change, models, land, announce } = setup(object("chair"));
    delete models["chair.glb"];
    expect(await edits.land(change(0, { view: { ...VIEW, turn: 90 } }))).toBe(false);
    expect(land).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith("“chair.glb” is missing.");
  });

  it("draws one picture for two objects that look alike", async () => {
    const { edits, light, objects, drawings } = setup(object("chair"), { ...object("chair"), key: ++keys, x: 50 });
    await edits.land(light(SUNSET));
    expect(drawings.picture).toHaveBeenCalledTimes(1);
    expect(objects()[0].snapshot).toBe(objects()[1].snapshot);
  });

  it("changes nothing past 192 MB of new pictures", async () => {
    const { edits, light, drawings, land, announce } = setup(...three());
    const picture = drawings.picture.getMockImplementation();
    drawings.picture.mockImplementation(async (...args) => {
      const drawn = await picture?.(...args);
      if (!drawn) throw new Error("not drawn");
      Object.defineProperty(drawn.blob, "size", { value: 70 * 1024 * 1024 });
      return drawn;
    });
    expect(await edits.land(light(SUNSET))).toBe(false);
    expect(land).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith("The new pictures would take more than 192 MB, so nothing changed.");
  });
});

describe("redrawing", () => {
  const redraw: ObjectChange = { label: "Update 3D", redraws: true, apply: (scene) => scene };

  it("covers what is out of date or has no picture, and leaves the rest", async () => {
    const { edits, objects, models, gone, land } = setup(object("chair"), object("lamp"), object("vase"));
    models["chair.glb"] = model("chair", "2");
    gone.add("poster.canvas/lamp.png");
    const [, , vase] = objects();
    expect(await edits.land(redraw)).toBe(true);
    expect(land).toHaveBeenCalledTimes(1);
    expect(objects().map(({ mark }) => mark)).toEqual([
      snapshotMark(objects()[0], DEFAULT_LIGHT, "chair-2"),
      snapshotMark(objects()[1], DEFAULT_LIGHT, "lamp-1"),
      vase.mark,
    ]);
    expect(objects()[1].snapshot).not.toBe("poster.canvas/lamp.png");
    expect(objects()[2]).toBe(vase);
  });

  it("leaves an object out of date through any change that isn't its own", async () => {
    const { edits, change, objects, models } = setup(object("chair"), object("lamp"));
    models["chair.glb"] = model("chair", "2");
    const [chair] = objects();
    await edits.land(change(1, { view: { ...VIEW, turn: 5 } }));
    expect(objects()[0]).toBe(chair);
  });
});

describe("changes one after another", () => {
  it("makes each on what the one before it left", async () => {
    const { edits, change, light, land, objects, now } = setup(object("chair"));
    const first = edits.land(change(0, { view: { ...VIEW, turn: 90 } }));
    const second = edits.land(light(SUNSET));
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(land).toHaveBeenCalledTimes(2);
    expect(now().light).toEqual(SUNSET);
    expect(objects()[0]).toMatchObject({ view: { turn: 90 }, mark: snapshotMark(objects()[0], SUNSET, "chair-1") });
  });

  it("drops one that is still waiting when a later one sets the same thing", async () => {
    const { edits, change, drawings, land, objects } = setup(object("chair"));
    drawings.held = true;
    const turn = (to: number) => edits.land(change(0, { view: { ...VIEW, turn: to } }, "view"));
    turn(10);
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    turn(20);
    turn(30);
    const last = turn(40);
    await drawnAll(drawings, 2);
    expect(await last).toBe(true);
    expect(land).toHaveBeenCalledTimes(2);
    expect(drawings.pending.map(({ look }) => look.view.turn)).toEqual([10, 40]);
    expect(objects()[0].view.turn).toBe(40);
  });

  it("goes on with the next after one that failed", async () => {
    const { edits, change, drawings, objects } = setup(object("chair"), object("lamp"));
    drawings.picture.mockRejectedValueOnce(new Error("no"));
    void edits.land(change(0, { view: { ...VIEW, turn: 90 } }));
    expect(await edits.land(change(1, { view: { ...VIEW, turn: 90 } }))).toBe(true);
    expect(objects().map(({ view }) => view.turn)).toEqual([-32, 90]);
  });

  it("never lands on another canvas", async () => {
    const { edits, change, drawings, land, announce } = setup(object("chair"));
    drawings.held = true;
    const made = edits.land(change(0, { view: { ...VIEW, turn: 90 } }));
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    edits.drop();
    drawings.pending[0].done();
    expect(await made).toBe(false);
    expect(land).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    expect(edits.busy()).toBe(false);
  });

  it("says so when the canvas stopped taking changes meanwhile", async () => {
    const { edits, change, press, set, announce } = setup(object("chair"));
    const held = Promise.withResolvers<void>();
    press.over = held.promise;
    const made = edits.land(change(0, { view: { ...VIEW, turn: 90 } }));
    set(undefined);
    held.resolve();
    expect(await made).toBe(false);
    expect(announce).toHaveBeenCalledWith("The canvas can't be changed now, so nothing changed.");
  });
});

describe("the live drawing", () => {
  const turned = (layer: CanvasObjectLayer) => ({ ...layer, view: { ...VIEW, turn: 90 } });

  it("is none for an object at rest", () => {
    const { edits, objects } = setup(object("chair"));
    expect(edits.live(objects()[0], DEFAULT_LIGHT, "stage", 1)).toBeUndefined();
  });

  it("refines a saved picture only from the same model, image, font and settings, apart from edits", async () => {
    const [chair, sky, title] = [object("chair"), photo("sky"), text("Harbor")];
    const { edits, now, contents, models, gone, drawings, land, expectEdit } = setup(chair, sky, title);
    const layers = [chair, sky, title];
    for (const layer of layers) {
      const detail = edits.detail(layer, now());
      expect(detail).toBeDefined();
      await detail?.open();
      expect(
        detail?.drawRegion({
          box: { width: 200, height: 120 },
          x: 0,
          y: 0,
          width: 80,
          height: 60,
          across: 240,
          down: 180,
        }),
      ).toBeDefined();
    }
    expect(edits.busy()).toBe(false);
    expect(drawings.picture).not.toHaveBeenCalled();
    expect(drawings.pictureSolid).not.toHaveBeenCalled();
    expect(land).not.toHaveBeenCalled();
    expect(expectEdit).not.toHaveBeenCalled();
    expect(edits.detail(turned(chair), now())).toBeUndefined();
    gone.add(chair.snapshot);
    expect(edits.detail(chair, now())).toBeUndefined();
    gone.clear();
    contents.set("sky.jpg", "version2");
    contents.set("Anton.ttf", "version2");
    models[chair.model] = model("chair", "2");
    for (const layer of layers) expect(edits.detail(layer, now())).toBeUndefined();
    contents.set("sky.jpg", null);
    contents.set("Anton.ttf", null);
    models[chair.model] = undefined;
    for (const layer of layers) expect(edits.detail(layer, now())).toBeUndefined();
  });

  it("opens the model once for a whole drag, then draws at the size on screen", async () => {
    const { edits, objects, drawings, changed } = setup(object("chair"));
    const live = (scale: number) => edits.live(turned(objects()[0]), DEFAULT_LIGHT, "stage", scale)?.canvas;
    expect(live(1)).toBeUndefined();
    expect(live(1)).toBeUndefined();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(true));
    expect(drawings.open).toHaveBeenCalledTimes(1);
    const canvas = live(0.5);
    expect(canvas?.width).toBe(150);
    expect(canvas?.style.width).toBe("300px");
    const said = canvas?.dataset.drawn;
    expect(live(4)).toBe(canvas);
    expect(canvas?.width).toBe(1200);
    expect(canvas?.dataset.drawn).not.toBe(said);
  });

  it("follows a light tried out for the whole canvas", async () => {
    const { edits, objects, changed } = setup(object("chair"));
    edits.live(objects()[0], SUNSET, "stage", 1);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(true));
    expect(edits.live(objects()[0], SUNSET, "stage", 1)).toBeDefined();
  });

  it("reuses the same pixels and their mark only for the same view, light, scale, side and model", async () => {
    const chair = object("chair");
    const { edits, drawings, models } = setup(chair);
    await drawings.open(model("chair"), { view: VIEW, light: DEFAULT_LIGHT });
    const tried = turned(chair);
    const live = (layer = tried, light = DEFAULT_LIGHT, scale = 1, side = "stage") =>
      edits.live(layer, light, side, scale)?.canvas;
    const first = live();
    const said = first?.dataset.drawn;
    expect(live({ ...turned(chair), x: 20, opacity: 0.5 })).toBe(first);
    expect(first?.dataset.drawn).toBe(said);
    expect(drawings.draw).toHaveBeenCalledTimes(1);
    expect(live(tried, DEFAULT_LIGHT, 1, "original")).not.toBe(first);
    expect(live(tried, SUNSET)).toBe(first);
    expect(first?.dataset.drawn).not.toBe(said);
    live(tried, SUNSET, 2);
    live({ ...tried, rotation: 70 }, SUNSET, 2);
    expect(drawings.draw).toHaveBeenCalledTimes(5);
    models[chair.model] = model("chair", "2");
    expect(live({ ...tried, rotation: 70 }, SUNSET, 2)).toBeUndefined();
  });

  it("redraws after a failed attempt, a lost context or another canvas opening", async () => {
    const chair = object("chair");
    const { edits, drawings } = setup(chair);
    await drawings.open(model("chair"), { view: VIEW, light: DEFAULT_LIGHT });
    const live = (scale = 1) => edits.live(turned(chair), DEFAULT_LIGHT, "stage", scale)?.canvas;
    const first = live();
    if (!first) throw new Error("No live drawing");
    first.width = 0;
    expect(live()?.width).toBe(300);
    drawings.draw.mockReturnValueOnce(false);
    expect(live(2)).toBeUndefined();
    const retried = live();
    expect(drawings.draw).toHaveBeenCalledTimes(4);
    const [lost] = vi.mocked<ObjectDrawings["onLoss"]>(drawings.onLoss).mock.calls[0];
    lost();
    const second = live();
    expect(second).not.toBe(retried);
    edits.drop();
    expect(live()).not.toBe(second);
    expect(drawings.draw).toHaveBeenCalledTimes(6);
  });

  it("keeps a menu preview through the click that chooses it and releases it on dismissal", async () => {
    const chair = object("chair");
    const { edits, drawings } = setup(chair);
    await drawings.open(model("chair"), { view: VIEW, light: DEFAULT_LIGHT });
    const live = (layer: CanvasObjectLayer) => edits.live(layer, DEFAULT_LIGHT, "stage", 1);
    const preview = live(turned(chair));
    expect(live(chair)).toBeUndefined();
    expect(live(turned(chair))).toBe(preview);
    await Promise.resolve();
    expect(live(turned(chair))).toBe(preview);
    expect(drawings.draw).toHaveBeenCalledTimes(1);
    live(chair);
    await Promise.resolve();
    expect(live(turned(chair))).not.toBe(preview);
    expect(drawings.draw).toHaveBeenCalledTimes(2);
  });

  it("asks once for a model that can't be read, and looks one up anew whose file changed", async () => {
    const { edits, objects, drawings, changed, lookUp } = setup(object("chair"));
    drawings.open.mockRejectedValueOnce(new ModelClosed("changed")).mockRejectedValue(new No3D("no"));
    const live = () => edits.live(turned(objects()[0]), DEFAULT_LIGHT, "stage", 1);
    live();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(lookUp).toHaveBeenCalledWith(["chair.glb"]);
    live();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    live();
    live();
    expect(drawings.open).toHaveBeenCalledTimes(2);
  });
});

describe("a text or an image given depth", () => {
  const deep = (layer: ExtrudedLayer, over: Partial<LayerExtrusion>) => ({
    extrusion: { ...layer.extrusion, ...over },
  });

  it("lands its new picture with the picture's box and mark, as one edit", async () => {
    const { edits, land, solids, change, painted, lookUp } = setup(text("HARBOR"));
    expect(await edits.land(change(0, deep(solids()[0], { depth: 90 })))).toBe(true);
    expect(land).toHaveBeenCalledTimes(1);
    const [title] = solids();
    const box = solidBox({ flat: { letters: 100 } });
    expect(title.extrusion).toMatchObject({
      ...{ depth: 90, box, mark: extrusionMark(title, undefined, DEFAULT_LIGHT, "Anton.ttf-1") },
    });
    expect(title.extrusion.snapshot).toMatch(/^poster\.canvas\/[0-9a-f]{32}\.png$/);
    expect(painted.picture(title.extrusion.snapshot)).toMatchObject({ width: box.width, height: box.height });
    // Its font is looked at again before anything lands.
    expect(lookUp).toHaveBeenCalledWith(["Anton.ttf"]);
  });

  it("needs a new picture for what it says and how it is set, not for its place or opacity", async () => {
    const { edits, change, drawings, solids } = setup(text("HARBOR"));
    void edits.land(change(0, { x: 50, y: 20, opacity: 0.5, name: "Sign" }));
    expect(solids()[0]).toMatchObject({ x: 50, name: "Sign" });
    expect(drawings.pictureSolid).not.toHaveBeenCalled();
    const type = [{ size: 120 }, { weight: 700 }, { thicken: 1.5 }, { color: "#ff0000" }, { tracking: 40 }];
    const said = [{ text: "PIER" }, ...type, { rotation: 12 }];
    for (const each of said) expect(await edits.land(change(0, each))).toBe(true);
    expect(drawings.pictureSolid).toHaveBeenCalledTimes(said.length);
  });

  it("is given depth in one edit, its picture drawn first", async () => {
    const { extrusion, ...flat } = photo("harbor");
    const { edits, change, solids, land, now, drawings } = setup(flat);
    drawings.held = true;
    const made = edits.land(change(0, { extrusion: { ...extrusion, snapshot: "", mark: undefined } }));
    await vi.waitFor(() => expect(drawings.pending).toHaveLength(1));
    expect(land).not.toHaveBeenCalled();
    expect(edits.shown(now()).layers[0]).toMatchObject({ extrusion: { snapshot: "" } });
    drawings.pending[0].done();
    expect(await made).toBe(true);
    expect(solids()[0].extrusion.mark).toBe(
      extrusionMark(solids()[0], { width: 600, height: 400 }, DEFAULT_LIGHT, "harbor.jpg-1"),
    );
  });

  it("asks what its file holds before it marks a picture", async () => {
    const { edits, change, solids, contents, lookUp, drawings } = setup(photo("harbor"));
    contents.set("harbor.jpg", undefined);
    lookUp.mockImplementation(async () => {
      contents.set("harbor.jpg", "harbor.jpg-1");
      return undefined;
    });
    expect(await edits.land(change(0, deep(solids()[0], { depth: 90 })))).toBe(true);
    expect(drawings.pictureSolid).toHaveBeenCalledTimes(1);
    expect(solids()[0].extrusion.mark).toBe(
      extrusionMark(solids()[0], { width: 600, height: 400 }, DEFAULT_LIGHT, "harbor.jpg-1"),
    );
  });

  it("is left as it is when its image is missing or can't be read", async () => {
    const { edits, change, solids, contents, land, announce } = setup(photo("harbor"));
    contents.set("harbor.jpg", null);
    expect(await edits.land(change(0, deep(solids()[0], { depth: 90 })))).toBe(false);
    expect(announce).toHaveBeenLastCalledWith("“harbor.jpg” is missing.");
    contents.set("harbor.jpg", undefined);
    expect(await edits.land(change(0, deep(solids()[0], { depth: 90 })))).toBe(false);
    expect(announce).toHaveBeenLastCalledWith("“harbor.jpg” couldn't be read.");
    expect(land).not.toHaveBeenCalled();
  });

  it("is set in the default font once the server has none of its own, and marked so", async () => {
    const { edits, change, solids, contents } = setup(text("HARBOR"));
    contents.set("Anton.ttf", null);
    expect(edits.markOf(solids()[0] as never, { width: 1000, height: 800, light: DEFAULT_LIGHT })).toBeUndefined();
    expect(await edits.land(change(0, { text: "PIER" }))).toBe(true);
    expect(solids()[0].extrusion.mark).toBe(extrusionMark(solids()[0], undefined, DEFAULT_LIGHT, ""));
  });

  it("says when it has too much detail, and changes nothing", async () => {
    const { edits, change, drawings, land, announce } = setup(text("HARBOR"));
    drawings.openSolid.mockRejectedValueOnce(new UnreadableModel("“HARBOR” has too much detail to draw in 3D."));
    expect(await edits.land(change(0, { text: "A long story" }))).toBe(false);
    expect(land).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith("“HARBOR” has too much detail to draw in 3D.");
  });

  it("hands what can't be drawn back to who asked, the canvas already without it", async () => {
    const { edits, change, solids, drawings, contents, land, announce, changed, now } = setup(
      ...[text("HARBOR"), photo("harbor")],
    );
    const story = "A long story";
    const kept = (why: string) => {
      expect(edits.busy()).toBe(false);
      expect(edits.shown(now()).layers[0]).toMatchObject({ text: "HARBOR" });
      told.push(why);
      void edits.land(change(0, { text: story, ...deep(solids()[0], { hidden: true }) }));
    };
    const told: string[] = [];
    drawings.openSolid.mockRejectedValueOnce(new UnreadableModel("“HARBOR” has too much detail to draw in 3D."));
    expect(await edits.land({ ...change(0, { text: story }), refused: kept })).toBe(false);
    expect(told).toEqual(["“HARBOR” has too much detail to draw in 3D."]);
    expect(land).toHaveBeenCalledTimes(1);
    expect(solids()[0]).toMatchObject({ text: story, extrusion: { hidden: true } });
    // One known at once not to be drawable, and one that turns out so.
    const refused = vi.fn();
    contents.set("harbor.jpg", null);
    changed.mockClear();
    expect(await edits.land({ ...change(1, deep(solids()[1], { depth: 90 })), refused })).toBe(false);
    expect(refused).toHaveBeenLastCalledWith("“harbor.jpg” is missing.");
    // For the settings, which show the value typed, to go back.
    expect(changed).toHaveBeenCalledWith(false);
    contents.delete("harbor.jpg");
    drawings.pictureSolid.mockRejectedValueOnce(new Error("out of memory"));
    expect(await edits.land({ ...change(1, deep(solids()[1], { depth: 90 })), refused })).toBe(false);
    expect(refused).toHaveBeenLastCalledWith("“harbor” couldn't be drawn.");
    expect(announce).not.toHaveBeenCalled();
  });

  it("follows the canvas's light unless it is switched off, whose picture is drawn once it's back on", async () => {
    const { edits, light, change, solids, drawings } = setup(text("HARBOR"), photo("harbor"), text("PIER"));
    void edits.land(change(2, deep(solids()[2], { hidden: true })));
    expect(drawings.pictureSolid).not.toHaveBeenCalled();
    const off = solids()[2];
    expect(await edits.land(light(SUNSET))).toBe(true);
    expect(drawings.pictureSolid).toHaveBeenCalledTimes(2);
    expect(solids()[2]).toBe(off);
    expect(solids()[1].extrusion.mark).toBe(
      extrusionMark(solids()[1], { width: 600, height: 400 }, SUNSET, "harbor.jpg-1"),
    );
    expect(await edits.land(change(2, deep(off, { hidden: undefined })))).toBe(true);
    expect(drawings.pictureSolid).toHaveBeenCalledTimes(3);
  });

  it("redraws unlit layers under a shared light only when their ground shadow moves", async () => {
    const { edits, light, solids, drawings } = setup(
      text("HARBOR", { unlit: true }),
      photo("harbor", { unlit: true, groundShadow: undefined }),
    );
    const [title, image] = solids();
    expect(await edits.land(light(SUNSET))).toBe(true);
    expect(drawings.pictureSolid).not.toHaveBeenCalled();
    expect(await edits.land(light({ ...SUNSET, right: 15 }))).toBe(true);
    expect(drawings.pictureSolid).toHaveBeenCalledTimes(1);
    expect(solids()[0].extrusion.snapshot).not.toBe(title.extrusion.snapshot);
    expect(solids()[1]).toBe(image);
  });

  it("is switched back on at once while its picture still shows it as it is", () => {
    const { edits, change, solids, drawings, land } = setup(text("HARBOR", { hidden: true }));
    void edits.land(change(0, deep(solids()[0], { hidden: undefined })));
    expect(land).toHaveBeenCalledTimes(1);
    expect(drawings.pictureSolid).not.toHaveBeenCalled();
  });

  it("is drawn anew with what else a new size of the canvas sets", async () => {
    const { edits, solids, land, now } = setup(photo("harbor"));
    const made = edits.land({
      label: "Resize Canvas",
      waits: true,
      apply: (scene) => ({
        ...{ ...scene, width: 500, height: 400, ppi: 300, infinite: false },
        layers: [{ ...solids()[0], width: 300, height: 200 }],
      }),
    });
    // Till then the canvas shows as it was.
    expect(edits.shown(now()).width).toBe(1000);
    expect(await made).toBe(true);
    expect(land.mock.lastCall?.[0]).toMatchObject({ width: 500, height: 400, ppi: 300, infinite: false });
  });

  describe("live", () => {
    const live = (edits: ReturnType<typeof setup>["edits"], layer: ExtrudedLayer, scale = 1) =>
      edits.live(layer, DEFAULT_LIGHT, "stage", scale);

    it("is none at rest, and has the box it takes while it is changed", async () => {
      const { edits, solids, changed } = setup(text("HARBOR"));
      expect(live(edits, solids()[0])).toBeUndefined();
      const tried = { ...solids()[0], ...deep(solids()[0], { depth: 90 }) } as ExtrudedLayer;
      expect(live(edits, tried)?.canvas).toBeUndefined();
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(true));
      const box = solidBox({ flat: { letters: 100 } });
      const drawn = live(edits, tried, 4);
      expect(drawn).toMatchObject({ box, sized: true });
      expect(drawn?.canvas?.width).toBe(4 * box.width);
      expect(drawn?.canvas?.style.width).toBe(`${box.width}px`);
    });

    it("keeps an exact solid until its form or source changes", async () => {
      const sky = photo("sky");
      const { edits, changed, drawings, contents } = setup(sky);
      contents.set("sky.jpg", undefined);
      const tried = (depth: number) => ({ ...sky, ...deep(sky, { depth }) });
      live(edits, tried(90));
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(true));
      const first = live(edits, tried(90));
      expect(first?.sized).toBe(true);
      drawings.drawSolid.mockClear();
      expect(live(edits, tried(90))).toBe(first);
      expect(drawings.drawSolid).not.toHaveBeenCalled();
      live(edits, tried(80));
      contents.set("sky.jpg", "changed");
      live(edits, tried(80));
      expect(drawings.drawSolid).toHaveBeenCalledTimes(2);
      edits.drop();
    });

    it("grows its last picture with its layer till what it is made of is open", () => {
      const { edits, solids } = setup(text("HARBOR"), photo("harbor"), text("PIER", { snapshot: "" }));
      const [title, picture, bare] = solids();
      const grown = { box: { left: -70, top: -40, width: 1340, height: 560 }, sized: true };
      expect(live(edits, { ...title, size: 200 } as ExtrudedLayer)).toEqual(grown);
      expect(live(edits, { ...picture, width: 1200, height: 800 } as ExtrudedLayer)).toEqual(grown);
      // Other words or letters, or lines that break elsewhere, have a size of
      // their own.
      for (const other of [{ text: "HARBORS" }, { weight: 700 }, { thicken: 1 }])
        expect(live(edits, { ...title, ...other } as ExtrudedLayer)).toEqual({
          box: title.extrusion.box,
          sized: false,
        });
      expect(live(edits, { ...bare, size: 200 } as ExtrudedLayer)).toBeUndefined();
    });

    it("has nothing to show of a layer just given depth till it is open", async () => {
      const { edits, solids, set, now, changed } = setup(text("HARBOR"));
      const [given] = solids();
      set({ ...now(), layers: [{ ...given, extrusion: undefined }] });
      expect(live(edits, given)).toBeUndefined();
      await vi.waitFor(() => expect(changed).toHaveBeenCalled());
      expect(live(edits, given)).toMatchObject({ canvas: expect.any(HTMLCanvasElement), sized: true });
    });

    it("keeps its last drawing while new words are made solid, one after another", async () => {
      const { edits, solids, changed, drawings } = setup(text("HARBOR"));
      const says = (said: string) => ({ ...solids()[0], text: said }) as ExtrudedLayer;
      live(edits, says("P"));
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      const first = live(edits, says("P"));
      expect(first?.sized).toBe(true);
      const pressed = Promise.withResolvers<void>();
      drawings.openSolid.mockImplementationOnce(() => pressed.promise);
      expect(live(edits, says("PI"))).toEqual({ ...first, sized: false });
      expect(live(edits, says("PIE"))).toEqual({ ...first, sized: false });
      expect(drawings.openSolid).toHaveBeenCalledTimes(2);
      pressed.resolve();
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
      live(edits, says("PIE"));
      expect(drawings.openSolid).toHaveBeenCalledTimes(3);
    });

    it("draws another size from the one it has, and reads its own once it keeps still", async () => {
      vi.useFakeTimers();
      try {
        const { edits, solids, changed, drawings } = setup(text("HARBOR"));
        const sized = (size: number) => ({ ...solids()[0], size }) as ExtrudedLayer;
        live(edits, sized(110));
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        for (const size of [120, 130, 140]) {
          expect(live(edits, sized(size))).toMatchObject({ box: solidBox({ flat: { letters: size } }), sized: true });
          vi.advanceTimersByTime(100);
        }
        expect(drawings.openSolid).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(100);
        expect(drawings.openSolid).toHaveBeenCalledTimes(2);
        expect(drawings.openSolid.mock.lastCall?.[0].flat).toEqual({ letters: 140 });
      } finally {
        vi.useRealTimers();
      }
    });

    it("tells the size of a text whose lines break anew only once its own solid is read", async () => {
      vi.useFakeTimers();
      try {
        const { edits, solids, changed, drawings } = setup(text("HARBOR"));
        // The solids drawn here are three times as wide as their letters are high.
        const wide = (width: number) => ({ ...solids()[0], width }) as ExtrudedLayer;
        live(edits, wide(300));
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        expect(live(edits, wide(300))?.sized).toBe(true);
        expect(live(edits, wide(200))?.sized).toBe(false);
        await vi.runAllTimersAsync();
        const exact = live(edits, wide(200));
        expect(exact?.sized).toBe(true);
        drawings.drawSolid.mockClear();
        expect(live(edits, wide(200))).toBe(exact);
        expect(drawings.drawSolid).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("forgets a drawing once its layer is at rest again", async () => {
      const { edits, solids, changed } = setup(text("HARBOR"));
      const tried = (depth: number) => ({ ...solids()[0], ...deep(solids()[0], { depth }) }) as ExtrudedLayer;
      live(edits, tried(90));
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      expect(live(edits, tried(90))).toBeDefined();
      live(edits, solids()[0]);
      // Other words, not open: nothing of the last try shows.
      expect(live(edits, { ...solids()[0], text: "PIER" } as ExtrudedLayer)?.canvas).toBeUndefined();
    });
  });
});
