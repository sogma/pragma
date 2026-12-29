import { afterEach, describe, expect, it, vi } from "vitest";
import { type FlowCanvasSolid, MAX_FLOW_SOLID_DATA } from "../../../src/protocol/api.ts";
import { DEFAULT_LIGHT } from "../../../src/protocol/canvasObject.ts";
import { canvasPreviews, flowCanvasPicture, fullCanvasPicture } from "../../../web/flow/canvasPreviews.ts";
import { UnreadableModel } from "../../../web/lib/modelFile.ts";
import { layerSolids } from "../../../web/services/layerSolids.ts";
import { No3D, objectDrawings } from "../../../web/services/objectDrawings.ts";

const flat = { width: 60, height: 40 };
const look: FlowCanvasSolid["look"] = {
  view: { turn: -32, tilt: 14, lens: 50 },
  light: DEFAULT_LIGHT,
  depth: 4,
  bevel: 3,
  edge: "round",
  shine: 40,
  color: "#fe0101",
};
const title: FlowCanvasSolid = {
  id: "l_1",
  name: "tag line",
  key: "words",
  look,
  flat,
  size: 190,
  outlines: {
    ...{ boxWidth: 60, boxHeight: 40, left: 0, top: 0, ...flat, frame: { x: 0, y: 0, ...flat } },
    svg: '<svg><path transform="matrix(1 0 0 1 10 0)" d="M0 0L0 40L40 40L40 0Z"/></svg>',
  },
};
const image = { mediaType: "image/png", data: "AAAA" };
const photo: FlowCanvasSolid = { id: "l_2", name: "Photo", key: "blue", look, flat, image };
const path = "a.flow.html";
const targetPath = "poster.canvas.html";
const replacements = [{ id: title.id, name: title.name, text: "Hello" }];
const picture = { image: {} as HTMLImageElement, url: "blob:temporary", blob: new Blob(["png"]), ...flat };
const box = { left: -4, top: -2, width: 68, height: 44 };

function setup(solids: FlowCanvasSolid[] = [title]) {
  const bodies: unknown[] = [];
  const ask = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    const canvas = { ...flat, version: "a", preview: !!body.preview };
    const response = body.drawn ? { kind: "image", ...image, canvas } : { kind: "solids", request: "ticket", solids };
    return Response.json(response);
  });
  vi.stubGlobal("fetch", ask);
  const open = vi.spyOn(objectDrawings, "openSolid").mockResolvedValue();
  const draw = vi.spyOn(objectDrawings, "pictureSolid").mockResolvedValue({ picture, box });
  const free = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const stop = new AbortController();
  const run = () => flowCanvasPicture("flow", path, targetPath, replacements, { run: "r", signal: stop.signal });
  return { ask, bodies, open, draw, free, stop, run };
}

describe("a Load Canvas replacement drawn in 3D", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses the supplied outlines and pixels and returns each PNG with its new box on the same run", async () => {
    const { ask, bodies, open, draw, free, stop, run } = setup([title, photo]);
    const cut = vi.spyOn(layerSolids, "image");
    await expect(run()).resolves.toMatchObject({ kind: "image", ...image });
    const body = { kind: "flow", path, targetPath, replacements, run: "r" };
    const pictures = [title, photo].map(({ id }) => ({ id, box, data: "cG5n" }));
    expect(bodies).toEqual([body, { ...body, drawn: { request: "ticket", pictures } }]);
    expect(
      ask.mock.calls.every(([url, init]) => url === "/api/flow/canvas-picture" && init.signal === stop.signal),
    ).toBe(true);
    const text = open.mock.calls[0][0];
    expect(await text.read()).toMatchObject({ flat, shape: { width: 120, height: 80, loops: [expect.any(Array)] } });
    expect(open).toHaveBeenCalledWith(text, look.light);
    expect(draw).toHaveBeenCalledWith(text, look);
    expect(cut).toHaveBeenCalledWith("Photo", expect.objectContaining({ from: "data:image/png;base64,AAAA" }), flat, 2);
    expect(free).toHaveBeenCalledTimes(2);
  });

  it("draws the original on demand even after the card refresh ended", async () => {
    const { stop, bodies } = setup();
    const preview = canvasPreviews(path, { nodes: [], edges: [] }, stop.signal);
    const card = await preview("node", targetPath, replacements);
    if (!card) throw new Error("Missing preview");
    stop.abort();
    await expect(fullCanvasPicture(card.picture)).resolves.toBeDefined();
    expect(bodies).toMatchObject([{ preview: true }, { preview: true }, {}, {}]);
    expect(bodies[3]).not.toHaveProperty("preview");
  });

  it("frees a cancelled picture without submitting it or starting the next layer", async () => {
    const { stop, ask, draw, open, free, run } = setup([title, photo]);
    draw.mockImplementationOnce(async () => {
      stop.abort(new Error("stopped"));
      return { picture, box };
    });
    await expect(run()).rejects.toThrow("stopped");
    expect(open).toHaveBeenCalledOnce();
    expect(ask).toHaveBeenCalledOnce();
    expect(free).toHaveBeenCalledExactlyOnceWith(picture.url);
  });

  it("refuses the first layer over the total limit before encoding or posting the PNG", async () => {
    const { draw, free, ask, run } = setup([title, photo]);
    const blob = new Blob();
    vi.spyOn(blob, "size", "get").mockReturnValue((MAX_FLOW_SOLID_DATA / 4) * 3);
    const read = vi.spyOn(blob, "arrayBuffer");
    draw.mockResolvedValueOnce({ picture, box }).mockResolvedValueOnce({ picture: { ...picture, blob }, box });
    await expect(run()).rejects.toThrow(/Too much picture data.*Photo/);
    expect(read).not.toHaveBeenCalled();
    expect(free).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenCalledOnce();
  });

  it("names a layer needing WebGL and keeps a specific problem with the geometry", async () => {
    const { open, run, draw } = setup();
    open
      .mockRejectedValueOnce(new No3D())
      .mockRejectedValueOnce(new UnreadableModel("“tag line” has too much detail."));
    await expect(run()).rejects.toThrow(/tag line.*WebGL/);
    await expect(run()).rejects.toThrow("“tag line” has too much detail.");
    expect(draw).not.toHaveBeenCalled();
  });
});
