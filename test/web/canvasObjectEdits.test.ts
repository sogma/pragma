// @vitest-environment jsdom
// How a change to a canvas's 3D objects lands: every picture it needs drawn
// first, then one edit, or nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasLayerModel } from "../../src/protocol/api.ts";
import type { CanvasLayer, CanvasObjectLayer } from "../../src/protocol/canvasFile.ts";
import { DEFAULT_LIGHT, type ObjectLight, type OwnLight, snapshotMark } from "../../src/protocol/canvasObject.ts";
import { createObjectEdits, type ObjectChange, type ObjectScene } from "../../web/canvasObjectEdits.ts";
import { UnreadableModel } from "../../web/lib/modelFile.ts";
import { ModelClosed, No3D } from "../../web/services/objectDrawings.ts";
import { createPaintedImages } from "../../web/services/paintedImages.ts";
import { fakeObjectDrawings } from "../support/objectDrawings.ts";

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

function setup(...layers: CanvasLayer[]) {
  let scene: ObjectScene | undefined = { layers, light: DEFAULT_LIGHT };
  const models: Record<string, CanvasLayerModel | undefined> = Object.fromEntries(
    layers.flatMap((layer) => (layer.kind === "object" ? [[layer.model, model(layer.name)]] : [])),
  );
  const painted = createPaintedImages({ encode: vi.fn(), send: vi.fn(async () => undefined) });
  const drawings = fakeObjectDrawings();
  const gone = new Set<string>();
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
    hasPicture: (layer) => !gone.has(layer.snapshot),
    folder: () => "poster.canvas",
    still: () => press.over,
    expect: expectEdit,
  });
  const change = (at: number, patch: Partial<CanvasObjectLayer>, key?: string): ObjectChange => ({
    key,
    apply: (now) => ({
      ...now,
      layers: now.layers.map((l, i) => (i === at ? ({ ...l, ...patch } as CanvasLayer) : l)),
    }),
  });
  return {
    ...{ edits, drawings, land, lookUp, announce, changed, models, gone, expectEdit, press, painted, change },
    light: (light: ObjectLight): ObjectChange => ({ key: "light", apply: (now) => ({ ...now, light }) }),
    now: () => scene as ObjectScene,
    objects: () => (scene as ObjectScene).layers as CanvasObjectLayer[],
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
    expect(painted.picture(chair.snapshot)?.side).toBe(300);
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
    drawings.open.mockImplementation(async (which) => {
      if (which.path.includes("vase")) throw new UnreadableModel("“vase.glb” isn't a 3D file.");
      await opens?.(which);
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
  const redraw: ObjectChange = { redraws: true, apply: (scene) => scene };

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

  it("opens the model once for a whole drag, then draws at the size on screen", async () => {
    const { edits, objects, drawings, changed } = setup(object("chair"));
    const live = (scale: number) => edits.live(turned(objects()[0]), DEFAULT_LIGHT, "stage", scale);
    expect(live(1)).toBeUndefined();
    expect(live(1)).toBeUndefined();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(true));
    expect(drawings.open).toHaveBeenCalledTimes(1);
    const canvas = live(0.5);
    expect(canvas?.width).toBe(150);
    expect(canvas?.style.width).toBe("300px");
    const said = canvas?.dataset.drawn;
    // Never finer than the picture will be, on the same canvas.
    expect(live(4)).toBe(canvas);
    expect(canvas?.width).toBe(300);
    expect(canvas?.dataset.drawn).not.toBe(said);
  });

  it("follows a light tried out for the whole canvas", async () => {
    const { edits, objects, changed } = setup(object("chair"));
    edits.live(objects()[0], SUNSET, "stage", 1);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(true));
    expect(edits.live(objects()[0], SUNSET, "stage", 1)).toBeDefined();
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
