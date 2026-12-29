// @vitest-environment jsdom
// The window's one 3D stage and the models open on it. What the stage draws is
// objectStage.spec.ts's.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasLayerModel } from "../../../src/protocol/api.ts";
import { DEFAULT_LIGHT, DEFAULT_VIEW } from "../../../src/protocol/canvasObject.ts";
import type { ObjectStage } from "../../../web/lib/objectStage.ts";
import {
  createObjectDrawings,
  ModelClosed,
  NO_3D,
  type ObjectDrawingsDeps,
} from "../../../web/services/objectDrawings.ts";

const LOOK = { view: DEFAULT_VIEW, light: DEFAULT_LIGHT };
const fileOf = (name: string) => new TextEncoder().encode(`the ${name}`).buffer as ArrayBuffer;
const modelOf = (name: string, over: Partial<CanvasLayerModel> = {}): CanvasLayerModel => ({
  ...{ path: `models/${name}.glb`, version: "1", bytes: 100 },
  digest: bytesToHex(sha256(new Uint8Array(fileOf(name)))).slice(0, 32),
  ...over,
});

function setup(over: Partial<ObjectDrawingsDeps> = {}) {
  const stages: { lost: boolean; stage: ObjectStage }[] = [];
  const disposed: string[] = [];
  const createStage = vi.fn((): ObjectStage => {
    const held = { lost: false } as (typeof stages)[number];
    held.stage = {
      load: vi.fn(async (_bytes, name) => ({ dispose: () => void disposed.push(name) }) as never),
      draw: vi.fn(),
      picture: vi.fn(async () => new Blob(["png"])),
      rest: vi.fn(),
      lost: () => held.lost,
      dispose: vi.fn(),
    } as unknown as ObjectStage;
    stages.push(held);
    return held.stage;
  });
  const loadStage = vi.fn(async () => createStage as () => ObjectStage);
  const fetchModel = vi.fn(async ({ path }: CanvasLayerModel) => fileOf(path.slice("models/".length, -4)));
  const decode = vi.fn(async () => document.createElement("img"));
  const drawings = createObjectDrawings({ loadStage, fetchModel, decode, ...over });
  return { drawings, stages, disposed, createStage, loadStage, fetchModel, decode };
}

const canvas = () => document.createElement("canvas");

beforeEach(() => {
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = vi.fn();
});

describe("opening a model", () => {
  it("reads each version once, on one stage, however many ask", async () => {
    const { drawings, fetchModel, createStage } = setup();
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(false);
    await Promise.all([drawings.open(modelOf("chair")), drawings.open(modelOf("chair"))]);
    await drawings.open(modelOf("lamp"));
    await drawings.open(modelOf("chair"));
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(createStage).toHaveBeenCalledTimes(1);
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(true);
  });

  it("refuses a file that isn't the one the server told of, so no picture is marked as what it isn't", async () => {
    const { drawings } = setup();
    await expect(drawings.open(modelOf("chair", { digest: "0".repeat(32) }))).rejects.toThrow(ModelClosed);
  });

  it("never reads one past 64 MB, or one the server couldn't read", async () => {
    const { drawings, fetchModel } = setup();
    await expect(drawings.open(modelOf("chair", { bytes: 64 * 1024 * 1024 + 1 }))).rejects.toThrow(
      "“chair.glb” is larger than 64 MB.",
    );
    await expect(drawings.open(modelOf("chair", { digest: undefined }))).rejects.toThrow("couldn't be read");
    expect(fetchModel).not.toHaveBeenCalled();
  });

  it("closes the one unused longest once they take too much", async () => {
    const { drawings, disposed } = setup({ maxBytes: 20 });
    await drawings.open(modelOf("chair"));
    await drawings.open(modelOf("lamp"));
    drawings.draw(canvas(), modelOf("chair"), LOOK, 100);
    await drawings.open(modelOf("vase"));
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
    await expect(drawings.open(modelOf("chair"))).rejects.toThrow(NO_3D);
    expect(drawings.unavailable()).toBe(true);
    await expect(drawings.open(modelOf("chair"))).rejects.toThrow(NO_3D);
    expect(loadStage).not.toHaveBeenCalled();
  });

  it("asks again for the 3D code after it failed to load", async () => {
    const { drawings, loadStage } = setup();
    loadStage.mockRejectedValueOnce(new Error("offline"));
    await expect(drawings.open(modelOf("chair"))).rejects.toThrow("offline");
    expect(drawings.unavailable()).toBe(false);
    await drawings.open(modelOf("chair"));
    expect(loadStage).toHaveBeenCalledTimes(2);
  });
});

describe("a stage the browser took away", () => {
  it("is made anew, its models read again", async () => {
    const { drawings, stages, createStage, fetchModel } = setup();
    await drawings.open(modelOf("chair"));
    stages[0].lost = true;
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(false);
    await expect(drawings.picture(modelOf("chair"), LOOK, 100)).rejects.toThrow(ModelClosed);
    await drawings.open(modelOf("chair"));
    expect(stages[0].stage.dispose).toHaveBeenCalled();
    expect([createStage, fetchModel].map((each) => each.mock.calls.length)).toEqual([2, 2]);
    expect(drawings.draw(canvas(), modelOf("chair"), LOOK, 100)).toBe(true);
  });

  it("asks for the picture again when it goes in the middle of one", async () => {
    const { drawings, stages } = setup();
    await drawings.open(modelOf("chair"));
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
    await drawings.open(modelOf("chair"));
    expect(await drawings.picture(modelOf("chair"), LOOK, 100)).toMatchObject({ url: "blob:picture", side: 100 });
    decode.mockRejectedValueOnce(new Error("bad"));
    await expect(drawings.picture(modelOf("chair"), LOOK, 100)).rejects.toThrow("bad");
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:picture");
  });
});
