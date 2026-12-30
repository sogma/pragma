// @vitest-environment jsdom
// The window's one 3D stage and the models open on it. What the stage draws is
// objectStage.spec.ts's.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasLayerModel } from "../../../src/protocol/api.ts";
import { DEFAULT_LIGHT, DEFAULT_VIEW } from "../../../src/protocol/canvasObject.ts";
import type { ObjectStage, SolidLook } from "../../../web/lib/objectStage.ts";
import { TooDetailed } from "../../../web/lib/solidLimits.ts";
import {
  createObjectDrawings,
  type FormedLook,
  ModelClosed,
  NO_3D,
  type ObjectDrawingsDeps,
  type SolidSource,
} from "../../../web/services/objectDrawings.ts";

const LOOK = { view: DEFAULT_VIEW, light: DEFAULT_LIGHT };
const fileOf = (name: string) => new TextEncoder().encode(`the ${name}`).buffer as ArrayBuffer;
const modelOf = (name: string, over: Partial<CanvasLayerModel> = {}): CanvasLayerModel => ({
  ...{ path: `models/${name}.glb`, version: "1", bytes: 100 },
  digest: bytesToHex(sha256(new Uint8Array(fileOf(name)))).slice(0, 32),
  ...over,
});

function setup(over: Partial<ObjectDrawingsDeps> = {}) {
  const stages: { lost: boolean; stage: ObjectStage; lose(): void }[] = [];
  const disposed: string[] = [];
  const createStage = vi.fn((onLoss: () => void): ObjectStage => {
    const held = { lost: false } as (typeof stages)[number];
    held.lose = () => {
      held.lost = true;
      onLoss();
    };
    held.stage = {
      prepareLight: vi.fn(async () => {}),
      lightReady: vi.fn(() => true),
      load: vi.fn(async (_bytes, name) => ({ dispose: () => void disposed.push(name) }) as never),
      draw: vi.fn(),
      detail: vi.fn(() => document.createElement("canvas")),
      picture: vi.fn(async () => new Blob(["png"])),
      solid: vi.fn(({ width }) => ({ dispose: () => void disposed.push(`solid ${width}`) })),
      drawSolid: vi.fn((_target, _solid, { flat }: SolidLook) => ({ left: -5, top: -5, ...grown(flat) })),
      pictureSolid: vi.fn(async (_solid, { flat }: SolidLook) => ({
        ...{ blob: new Blob(["png"]), box: { left: -5, top: -5, ...grown(flat) } },
      })),
      rest: vi.fn(),
      lost: () => held.lost,
      dispose: vi.fn(),
    } as unknown as ObjectStage;
    stages.push(held);
    return held.stage;
  });
  const loadStage = vi.fn(async () => createStage);
  const fetchModel = vi.fn(async ({ path }: CanvasLayerModel) => fileOf(path.slice("models/".length, -4)));
  const decode = vi.fn(async () => document.createElement("img"));
  const drawings = createObjectDrawings({ loadStage, fetchModel, decode, ...over });
  return { drawings, stages, disposed, createStage, loadStage, fetchModel, decode };
}

const canvas = () => document.createElement("canvas");
const grown = ({ width, height }: SolidLook["flat"]) => ({ width: width + 10, height: height + 10 });
const FORM: FormedLook = { ...LOOK, depth: 80, bevel: 6, edge: "round", shine: 40, color: "#f6e3c2" };
// The word `text` in letters this large, three times as wide as they are high.
const word = (text: string, letters = 100): SolidSource & { read: ReturnType<typeof vi.fn> } => ({
  ...{ key: `${text} ${letters}`, like: text, name: "Title", flat: { letters } },
  read: vi.fn(async () => {
    const flat = { width: letters * 3, height: letters };
    return { shape: { loops: [], width: flat.width, height: flat.height }, flat };
  }),
});

beforeEach(() => {
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = vi.fn();
});

describe("opening a model", () => {
  it("reads each version once, on one stage, however many ask", async () => {
    const { drawings, fetchModel, createStage } = setup();
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(false);
    await Promise.all([drawings.open(modelOf("chair"), LOOK), drawings.open(modelOf("chair"), LOOK)]);
    await drawings.open(modelOf("lamp"), LOOK);
    await drawings.open(modelOf("chair"), LOOK);
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(createStage).toHaveBeenCalledTimes(1);
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(true);
  });

  it("waits for a new light on an open model and solid without reading either again", async () => {
    const { drawings, stages, fetchModel } = setup();
    const model = modelOf("chair");
    const solid = word("Title");
    await drawings.open(model, LOOK);
    await drawings.openSolid(solid, FORM);
    const { stage } = stages[0];
    const light = { ...DEFAULT_LIGHT, setup: "neon" as const };
    const pending = Promise.withResolvers<void>();
    vi.mocked(stage.prepareLight).mockReturnValue(pending.promise);
    vi.mocked(stage.lightReady).mockReturnValue(false);
    const opening = Promise.all([
      drawings.open(model, { ...LOOK, light }),
      drawings.openSolid(solid, { ...FORM, light }),
    ]);
    expect(drawings.draw(canvas(), model, { ...LOOK, light }, 100)).toBe(false);
    expect(drawings.drawSolid(canvas(), solid, { ...FORM, light }, 1)).toBeUndefined();
    pending.resolve();
    await opening;
    expect(vi.mocked(stage.prepareLight).mock.calls.slice(-2)).toEqual([[light], [light]]);
    expect(fetchModel).toHaveBeenCalledOnce();
    expect(solid.read).toHaveBeenCalledOnce();
  });

  it("opens and draws an unlit model or solid without a light map until its light is switched on", async () => {
    const { drawings, stages } = setup();
    const chair = modelOf("chair");
    const title = word("Title");
    const unlit = { ...FORM, unlit: true, groundShadow: { amount: 60, softness: 20 } };
    await drawings.open(chair, unlit);
    await drawings.openSolid(title, unlit);
    const { stage } = stages[0];
    expect(stage.prepareLight).not.toHaveBeenCalled();
    vi.mocked(stage.lightReady).mockReturnValue(false);
    expect(drawings.draw(canvas(), chair, unlit, 100)).toBe(true);
    expect(drawings.draw(canvas(), chair, LOOK, 100)).toBe(false);
    expect(drawings.drawSolid(canvas(), title, unlit, 1)?.exact).toBe(true);
    expect(drawings.drawSolid(canvas(), title, FORM, 1)).toBeUndefined();
    await drawings.open(chair, LOOK);
    await drawings.openSolid(title, FORM);
    expect(vi.mocked(stage.prepareLight).mock.calls).toEqual([[LOOK.light], [FORM.light]]);
    expect(stage.load).toHaveBeenCalledOnce();
    expect(title.read).toHaveBeenCalledOnce();
  });

  it("refuses a file that isn't the one the server told of, so no picture is marked as what it isn't", async () => {
    const { drawings } = setup();
    await expect(drawings.open(modelOf("chair", { digest: "0".repeat(32) }), LOOK)).rejects.toThrow(ModelClosed);
  });

  it("never reads one past 64 MB, or one the server couldn't read", async () => {
    const { drawings, fetchModel } = setup();
    await expect(drawings.open(modelOf("chair", { bytes: 64 * 1024 * 1024 + 1 }), LOOK)).rejects.toThrow(
      "“chair.glb” is larger than 64 MB.",
    );
    await expect(drawings.open(modelOf("chair", { digest: undefined }), LOOK)).rejects.toThrow("couldn't be read");
    expect(fetchModel).not.toHaveBeenCalled();
  });

  it("closes the one unused longest once they take too much", async () => {
    const { drawings, disposed } = setup({ maxBytes: 20 });
    await drawings.open(modelOf("chair"), LOOK);
    await drawings.open(modelOf("lamp"), LOOK);
    drawings.draw(canvas(), modelOf("chair"), LOOK, 100);
    await drawings.open(modelOf("vase"), LOOK);
    expect(disposed).toEqual(["lamp.glb"]);
  });
});

describe("a browser with no 3D", () => {
  it("says so, and isn't asked again", async () => {
    const { drawings, loadStage } = setup({
      loadStage: vi.fn(async () => () => {
        throw new Error("no WebGL");
      }),
    });
    expect(drawings.unavailable()).toBe(false);
    await expect(drawings.open(modelOf("chair"), LOOK)).rejects.toThrow(NO_3D);
    expect(drawings.unavailable()).toBe(true);
    await expect(drawings.open(modelOf("chair"), LOOK)).rejects.toThrow(NO_3D);
    expect(loadStage).not.toHaveBeenCalled();
  });

  it("asks again for the 3D code after it failed to load", async () => {
    const { drawings, loadStage } = setup();
    loadStage.mockRejectedValueOnce(new Error("offline"));
    await expect(drawings.open(modelOf("chair"), LOOK)).rejects.toThrow("offline");
    expect(drawings.unavailable()).toBe(false);
    await drawings.open(modelOf("chair"), LOOK);
    expect(loadStage).toHaveBeenCalledTimes(2);
  });
});

describe("a stage the browser took away", () => {
  it("drops detail and notifies only panes still showing it", async () => {
    const { drawings, stages } = setup();
    const pane = vi.fn();
    const closed = vi.fn();
    drawings.onLoss(pane);
    const off = drawings.onLoss(closed);
    const source = word("HARBOR");
    const model = modelOf("chair");
    await drawings.openSolid(source, FORM);
    await drawings.open(model, LOOK);
    const region = { box: { width: 200, height: 120 }, x: 0, y: 0, width: 80, height: 60, across: 240, down: 180 };
    const part = () => drawings.detail({ model, look: LOOK }, region);
    expect(part()).toBeInstanceOf(HTMLCanvasElement);
    expect(drawings.detail({ source, look: FORM }, region)).toBeInstanceOf(HTMLCanvasElement);
    expect(drawings.detail({ source: word("HARBOR", 220), look: FORM }, region)).toBeUndefined();
    expect(stages[0].stage.detail).toHaveBeenCalledTimes(2);
    off();
    stages[0].lose();
    expect(pane).toHaveBeenCalledOnce();
    expect(closed).not.toHaveBeenCalled();
    expect(part()).toBeUndefined();
  });
  it("is made anew, its models read again", async () => {
    const { drawings, stages, createStage, fetchModel } = setup();
    await drawings.open(modelOf("chair"), LOOK);
    stages[0].lost = true;
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(false);
    await expect(drawings.picture(modelOf("chair"), LOOK, 100)).rejects.toThrow(ModelClosed);
    await drawings.open(modelOf("chair"), LOOK);
    expect(stages[0].stage.dispose).toHaveBeenCalled();
    expect([createStage, fetchModel].map((each) => each.mock.calls.length)).toEqual([2, 2]);
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(true);
  });

  it("asks for the picture again when it goes in the middle of one", async () => {
    const { drawings, stages } = setup();
    await drawings.open(modelOf("chair"), LOOK);
    vi.mocked(stages[0].stage.picture).mockImplementationOnce(async () => {
      stages[0].lost = true;
      throw new Error("context lost");
    });
    await expect(drawings.picture(modelOf("chair"), LOOK, 100)).rejects.toThrow(ModelClosed);
  });
});

describe("a picture", () => {
  it("comes decoded, and lets go of its address when it can't be", async () => {
    const { drawings, decode } = setup();
    await drawings.open(modelOf("chair"), LOOK);
    expect(await drawings.picture(modelOf("chair"), LOOK, 100)).toMatchObject({
      ...{ url: "blob:picture", width: 100, height: 100 },
    });
    decode.mockRejectedValueOnce(new Error("bad"));
    await expect(drawings.picture(modelOf("chair"), LOOK, 100)).rejects.toThrow("bad");
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:picture");
  });
});

describe("a solid", () => {
  it("is read once, however many ask, and is drawn from then on", async () => {
    const { drawings, stages } = setup();
    const title = word("HARBOR");
    expect(drawings.drawSolid(canvas(), title, FORM, 1)).toBeUndefined();
    await Promise.all([drawings.openSolid(title, FORM), drawings.openSolid(title, FORM)]);
    await drawings.openSolid(title, FORM);
    expect(title.read).toHaveBeenCalledTimes(1);
    expect(drawings.drawSolid(canvas(), title, FORM, 0.5)).toEqual({
      ...{ box: { left: -5, top: -5, width: 310, height: 110 }, exact: true },
    });
    expect(vi.mocked(stages[0].stage.drawSolid).mock.lastCall?.slice(2)).toEqual([
      { ...FORM, flat: { width: 300, height: 100 } },
      0.5,
    ]);
  });

  it("stands in for the same words in another size, at that size, till those are read", async () => {
    const { drawings } = setup();
    await drawings.openSolid(word("HARBOR"), FORM);
    expect(drawings.drawSolid(canvas(), word("HARBOR", 200), FORM, 1)).toEqual({
      ...{ box: { left: -5, top: -5, width: 610, height: 210 }, exact: false },
    });
    expect(drawings.drawSolid(canvas(), word("PIER"), FORM, 1)).toBeUndefined();
    // No picture is ever kept of a stand-in.
    await expect(drawings.pictureSolid(word("HARBOR", 200), FORM)).rejects.toThrow(ModelClosed);
  });

  it("comes as a picture with its box", async () => {
    const { drawings } = setup();
    await drawings.openSolid(word("HARBOR"), FORM);
    const { picture, box } = await drawings.pictureSolid(word("HARBOR"), FORM);
    expect(box).toEqual({ left: -5, top: -5, width: 310, height: 110 });
    expect(picture).toMatchObject({ url: "blob:picture", width: 310, height: 110 });
  });

  it("closes the one unused longest once too many are open", async () => {
    const { drawings, disposed } = setup({ maxSolids: 2 });
    await drawings.openSolid(word("A", 100), FORM);
    await drawings.openSolid(word("B", 200), FORM);
    drawings.drawSolid(canvas(), word("A", 100), FORM, 1);
    await drawings.openSolid(word("C", 300), FORM);
    expect(disposed).toEqual(["solid 600"]);
  });

  it("names its layer when it can't be read, or has too much in it", async () => {
    const { drawings, stages } = setup();
    const lost = word("HARBOR");
    lost.read.mockRejectedValueOnce(new Error("offline"));
    await expect(drawings.openSolid(lost, FORM)).rejects.toThrow("“Title” couldn't be read.");
    vi.mocked(stages[0].stage.solid).mockImplementationOnce(() => {
      throw new TooDetailed();
    });
    await expect(drawings.openSolid(lost, FORM)).rejects.toThrow("“Title” has too much detail to draw in 3D.");
    await drawings.openSolid(lost, FORM);
    expect(lost.read).toHaveBeenCalledTimes(3);
  });

  it("is read anew on the next stage once the browser took the last one away", async () => {
    const { drawings, stages } = setup();
    const title = word("HARBOR");
    await drawings.openSolid(title, FORM);
    stages[0].lost = true;
    expect(drawings.drawSolid(canvas(), title, FORM, 1)).toBeUndefined();
    await drawings.openSolid(title, FORM);
    expect(title.read).toHaveBeenCalledTimes(2);
    expect(drawings.drawSolid(canvas(), title, FORM, 1)?.exact).toBe(true);
  });
});
