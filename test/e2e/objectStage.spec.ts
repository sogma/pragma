import type { Page } from "@playwright/test";
import sharp from "sharp";
import { DEFAULT_LIGHT, type ObjectLight } from "../../src/protocol/canvasObject.ts";
import type * as Stage from "../../web/lib/objectStage.ts";
import { type GltfJson, glb } from "../support/glb.ts";
import { expect, test } from "./fixtures.ts";

// A canvas's 3D objects, drawn by the module the editor draws them with. The
// test browser draws 3D in software, whose pixels are its own, so a drawing
// is compared with another one or read for its colors, never with a stored
// picture.

const FRONT = { turn: 0, tilt: 0, lens: 50 };
const CORNER = { turn: -32, tilt: 24, lens: 50 };

interface Wanted {
  model: Uint8Array;
  name?: string;
  look: Stage.ObjectLook;
  side: number;
  tileSide?: number;
  computeLight?: boolean;
  live?: boolean;
}

type Drawn = { data: Buffer; side: number };

/** Draws in the page, or answers why the model was refused. */
async function drawn(page: Page, wanted: Wanted): Promise<Drawn | string> {
  const answer = await page.evaluate(
    async ({ model, name, look, side, tileSide, computeLight, live }) => {
      const { createObjectStage } = (await import(`${location.origin}/lib/objectStage.ts`)) as typeof Stage;
      const stage = createObjectStage({ tileSide });
      try {
        const bytes = Uint8Array.from(atob(model), (char) => char.charCodeAt(0));
        const loaded = await stage.load(bytes.buffer, name);
        if (!computeLight) await stage.prepareLight(look.light);
        let png = await stage.picture(loaded, look, side);
        if (live) {
          if (!computeLight) await stage.prepareLight(look.light);
          const target = document.createElement("canvas");
          stage.draw(target, loaded, look, side);
          png = await new Promise<Blob>((resolve) => target.toBlob((blob) => resolve(blob as Blob)));
        }
        const held = new Uint8Array(await png.arrayBuffer());
        return { png: btoa(Array.from(held, (byte) => String.fromCharCode(byte)).join("")) };
      } catch (error) {
        return { refused: (error as Error).message };
      } finally {
        stage.dispose();
      }
    },
    {
      model: Buffer.from(wanted.model).toString("base64"),
      name: wanted.name ?? "chair.glb",
      look: wanted.look,
      side: wanted.side,
      tileSide: wanted.tileSide,
      computeLight: wanted.computeLight,
      live: wanted.live,
    },
  );
  if (answer.refused !== undefined) return answer.refused;
  const png = sharp(Buffer.from(answer.png as string, "base64"));
  return { data: await png.ensureAlpha().raw().toBuffer(), side: wanted.side };
}

async function picture(page: Page, wanted: Wanted): Promise<Drawn> {
  const answer = await drawn(page, wanted);
  if (typeof answer === "string") throw new Error(answer);
  return answer;
}

const at = ({ data, side }: Drawn, x: number, y: number): number[] => {
  const from = (Math.round(y * side) * side + Math.round(x * side)) * 4;
  return [...data.subarray(from, from + 4)];
};

function difference(one: Drawn, other: Drawn): { most: number; mean: number } {
  let [most, sum] = [0, 0];
  for (let each = 0; each < one.data.length; each++) {
    const off = Math.abs(one.data[each] - other.data[each]);
    most = Math.max(most, off);
    sum += off;
  }
  return { most, mean: sum / one.data.length };
}

const lit = (change: Partial<ObjectLight> = {}): ObjectLight => ({ ...DEFAULT_LIGHT, ...change });

// Red and green over blue and yellow.
async function quarters(): Promise<Uint8Array> {
  const colors = [
    [220, 30, 30],
    [30, 190, 40],
    [40, 60, 220],
    [230, 210, 30],
  ];
  const side = 64;
  const pixels = Buffer.alloc(side * side * 3);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      pixels.set(colors[(y < side / 2 ? 0 : 2) + (x < side / 2 ? 0 : 1)], (y * side + x) * 3);
  return sharp(pixels, { raw: { width: side, height: side, channels: 3 } })
    .png()
    .toBuffer();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("a textured model keeps its colors, on a clear background", async ({ page }) => {
  const model = glb([{ texture: await quarters() }]);
  const seen = await picture(page, { model, look: { view: FRONT, light: lit() }, side: 400 });

  const [red, green, blue, yellow] = [
    [0.35, 0.35],
    [0.65, 0.35],
    [0.35, 0.65],
    [0.65, 0.65],
  ].map(([x, y]) => at(seen, x, y));
  expect(red[0]).toBeGreaterThan(2 * Math.max(red[1], red[2]));
  expect(green[1]).toBeGreaterThan(2 * Math.max(green[0], green[2]));
  expect(blue[2]).toBeGreaterThan(1.8 * Math.max(blue[0], blue[1]));
  expect(Math.min(yellow[0], yellow[1])).toBeGreaterThan(2 * yellow[2]);
  expect([red, green, blue, yellow].map(([, , , alpha]) => alpha)).toEqual([255, 255, 255, 255]);
  expect(at(seen, 0.02, 0.02)).toEqual([0, 0, 0, 0]);
});

test("a model whose texture is damaged is refused rather than drawn white", async ({ page }) => {
  const texture = (await quarters()).slice();
  texture.fill(7, 20);
  expect(await drawn(page, { model: glb([{ texture }]), look: { view: FRONT, light: lit() }, side: 100 })).toBe(
    "“chair.glb” has a texture that can't be read.",
  );
});

test("a model that names an outside address is refused, and nothing is requested", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await page.route("**/outside.example/**", (route) => route.abort());
  const texture = await quarters();
  const outside = (change: (json: GltfJson) => void) =>
    drawn(page, { model: glb([{ texture }], change), look: { view: FRONT, light: lit() }, side: 100 });

  const says = "“chair.glb” needs a file from outside it. Export it with everything inside.";
  expect(await outside(({ images }) => (images[0] = { uri: "https://outside.example/wood.png" }))).toBe(says);
  expect(await outside(({ buffers }) => (buffers[0].uri = "//outside.example/shape.bin"))).toBe(says);
  expect(asked.filter((url) => url.includes("outside.example"))).toEqual([]);
});

test("a picture drawn in tiles is the one drawn whole, and what a drag shows", async ({ page }) => {
  const wanted = {
    model: glb([
      { size: [2, 1, 1], texture: await quarters() },
      { at: [0.4, 1, 0], color: [0.1, 0.5, 0.8, 1] },
    ]),
    look: { view: CORNER, light: lit(), groundShadow: { amount: 80, softness: 40 } },
    side: 500,
  };
  const whole = await picture(page, wanted);
  const tiled = await picture(page, { ...wanted, tileSide: 200 });
  const live = await picture(page, { ...wanted, live: true });

  // An edge may be smoothed another way where its pixels lie in another tile.
  expect(difference(tiled, whole).mean).toBeLessThan(0.1);
  // A seam would show as a line: the rows and columns on both sides of each.
  const seams = [199, 200, 399, 400].flatMap((line) =>
    Array.from({ length: 500 }, (_, along) => [
      [line, along],
      [along, line],
    ]).flat(),
  );
  const off = seams.map(([x, y]) => {
    const from = (y * 500 + x) * 4;
    return Math.max(...[0, 1, 2, 3].map((part) => Math.abs(tiled.data[from + part] - whole.data[from + part])));
  });
  expect(off.filter((each) => each > 8).length).toBeLessThan(seams.length / 100);
  expect(difference(live, whole).most).toBeLessThanOrEqual(2);
});

test("every turn stays inside the box, and a long shadow fades out at its edge", async ({ page }) => {
  const model = glb([{ size: [4, 0.4, 0.4], color: [0.9, 0.4, 0.1, 1] }]);
  const edge = (seen: Drawn): number =>
    Math.max(
      ...Array.from({ length: seen.side }, (_, along) => along / seen.side).flatMap((along) => {
        const last = (seen.side - 1) / seen.side;
        return [at(seen, along, 0), at(seen, along, last), at(seen, 0, along), at(seen, last, along)].map(
          ([, , , alpha]) => alpha,
        );
      }),
    );
  for (const turn of [0, 45, 90]) {
    const view = { turn, tilt: 20, lens: 8 };
    const low = lit({ right: -80, up: 8 });
    const seen = await picture(page, {
      model,
      look: { view, light: low, groundShadow: { amount: 100, softness: 0 } },
      side: 240,
    });
    expect(edge(seen)).toBeLessThanOrEqual(8);
  }
});

test("a rolled object leans clockwise from its front, inside its box and with its ground right under it", async ({
  page,
}) => {
  // Standing, a red block over a green one, the ground at the green one's foot.
  const blocks = [
    { at: [0, 0.5, 0] as [number, number, number], color: [0.8, 0.02, 0.02, 1] as [number, number, number, number] },
    { at: [0, -0.5, 0] as [number, number, number], color: [0.02, 0.6, 0.05, 1] as [number, number, number, number] },
  ];
  const model = glb(blocks);
  const seen = (roll: number, turn = 0, tilt = 0) =>
    picture(page, { model, look: { view: { turn, tilt, lens: 50, roll }, light: lit() }, side: 200 });
  const isRed = (color: number[]) => color[0] > 2 * color[1];

  const lying = await seen(90);
  expect(isRed(at(lying, 0.65, 0.5))).toBe(true);
  expect(isRed(at(lying, 0.35, 0.5))).toBe(false);
  // Turned after, it still lies down: from behind, its top is on the left.
  expect(isRed(at(await seen(90, 180), 0.35, 0.5))).toBe(true);

  // Lying down, it is drawn as a model made lying down, its shadow too.
  const flat = glb(blocks.map(({ at: [x, y, z], color }) => ({ at: [y, -x, z] as [number, number, number], color })));
  const look = { light: lit(), groundShadow: { amount: 100, softness: 20 } };
  const view = { turn: -32, tilt: 24, lens: 50 };
  const rolled = await picture(page, { model, look: { ...look, view: { ...view, roll: 90 } }, side: 300 });
  const made = await picture(page, { model: flat, look: { ...look, view }, side: 300 });
  expect(difference(rolled, made).mean).toBeLessThan(0.3);
});

test("the light stays put on the canvas as the layer turns", async ({ page }) => {
  const model = glb([{ color: [0.7, 0.7, 0.7, 1] }]);
  const view = { turn: 45, tilt: 0, lens: 50 };
  // Lit from the right alone, so one side is bright and the other dark.
  const light = lit({ right: 90, up: 0, fill: 5 });
  const upright = await picture(page, { model, look: { view, light }, side: 200 });
  const turned = await picture(page, { model, look: { view, light, rotation: 180 }, side: 200 });

  const brightness = (seen: Drawn, x: number) => at(seen, x, 0.5)[1];
  expect(brightness(upright, 0.6)).toBeGreaterThan(brightness(upright, 0.4) + 40);
  // Upside down, its own left is the canvas's right.
  expect(brightness(turned, 0.4)).toBeGreaterThan(brightness(turned, 0.6) + 40);
});

test("a preset loads once and matches the browser's own lighting on matte and glossy faces", async ({ page }) => {
  const rooms: string[] = [];
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (response.request().resourceType() === "fetch" && pathname.endsWith(".bin"))
      rooms.push(`${response.status()} ${pathname}`);
  });
  const wanted = {
    model: glb([{}, { size: [1, 0.4, 1], at: [0, 0.7, 0], metallic: 1, roughness: 0.12 }]),
    look: { view: CORNER, light: lit({ setup: "sunset", key: 0 }) },
    side: 200,
  };
  const drawnHere = await picture(page, { ...wanted, computeLight: true });
  expect(rooms).toEqual([]);
  const prepared = await picture(page, { ...wanted, live: true });
  expect(rooms).toEqual(["200 /lib/lighting/sunset.bin"]);
  const off = difference(prepared, drawnHere);
  expect(off.mean).toBeLessThan(0.1);
  expect(off.most).toBeLessThanOrEqual(2);
});

test("a missing room still lights the model and custom key and fill colors replace its own", async ({ page }) => {
  const asked: string[] = [];
  await page.route("**/lighting/*.bin*", (route) => {
    if (route.request().resourceType() !== "fetch") return route.continue();
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404 });
  });
  const model = glb([{ color: [0.8, 0.8, 0.8, 1] }]);
  // One side faces the key and the other the fill alone.
  const view = { turn: 45, tilt: 0, lens: 50 };
  const sides = async (change: Partial<ObjectLight>) => {
    const light = lit({ setup: "neon", right: 90, up: 0, ...change });
    const seen = await picture(page, { model, look: { view, light }, side: 200 });
    return { shaded: at(seen, 0.4, 0.5), lit: at(seen, 0.6, 0.5) };
  };
  const [red, green] = ["#ff0000", "#00ff00"];
  const filled = await sides({ fillColor: green });
  expect(asked).toEqual([]);
  const own = await sides({});
  expect(asked).toEqual(["/lib/lighting/neon.bin"]);
  // Neon's own fill is pink on that side.
  expect(own.shaded[0]).toBeGreaterThan(own.shaded[1]);
  expect(filled.shaded[1]).toBeGreaterThan(2 * Math.max(filled.shaded[0], filled.shaded[2]));
  const keyed = await sides({ keyColor: red, fillColor: green, fill: 20 });
  expect(keyed.lit[0]).toBeGreaterThan(2 * Math.max(keyed.lit[1], keyed.lit[2]));
  expect(keyed.shaded[1]).toBeGreaterThan(2 * keyed.shaded[0]);
});

interface SolidPicture {
  data: Buffer;
  width: number;
  height: number;
  /** The color at a point of the flat layer, as shares of its size. */
  over(x: number, y: number): number[];
}

/** Rectangles of these sizes made solid, all drawn in the page on one stage. */
async function solidPictures(page: Page, looks: Omit<Stage.SolidLook, "light">[]): Promise<SolidPicture[]> {
  const drawn = await page.evaluate(
    async (looks) => {
      const { createObjectStage } = (await import(`${location.origin}/lib/objectStage.ts`)) as typeof Stage;
      const stage = createObjectStage();
      const made: { png: string; box: { left: number; top: number; width: number; height: number } }[] = [];
      try {
        for (const look of looks) {
          const { width, height } = look.flat;
          const [x, y] = [width / 2, height / 2];
          const corners = [
            [-x, -y],
            [-x, y],
            [x, y],
            [x, -y],
          ];
          const solid = stage.solid({ loops: [corners.map(([x, y]) => ({ x, y }))], width, height });
          await stage.prepareLight(look.light);
          const { blob, box } = await stage.pictureSolid(solid, look);
          solid.dispose();
          const held = new Uint8Array(await blob.arrayBuffer());
          made.push({ png: btoa(Array.from(held, (byte) => String.fromCharCode(byte)).join("")), box });
        }
        return made;
      } finally {
        stage.dispose();
      }
    },
    looks.map((look) => ({ ...look, light: lit() })),
  );
  return Promise.all(
    drawn.map(async ({ png, box }, index) => {
      const { flat } = looks[index];
      const { data, info } = await sharp(Buffer.from(png, "base64"))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return {
        ...{ data, width: info.width, height: info.height },
        over(x: number, y: number) {
          const across = Math.round(((x * flat.width - box.left) * info.width) / box.width);
          const down = Math.round(((y * flat.height - box.top) * info.height) / box.height);
          const from = (down * info.width + across) * 4;
          return [...data.subarray(from, from + 4)];
        },
      };
    }),
  );
}

const PLATE = { depth: 100, bevel: 40, edge: "flat", shine: 0, color: "#d01010" } as const;

test("a solid's sides and its bevel take colors of their own, or match what they stand beside", async ({ page }) => {
  const flat = { width: 200, height: 200 };
  const named = ([r, g, b, alpha]: number[]) => {
    if (alpha < 255) return "empty";
    return r > 2 * Math.max(g, b) ? "red" : g > 2 * Math.max(r, b) ? "green" : "blue";
  };
  const [depthColor, bevelColor] = ["#1020d0", "#10a010"];
  const colors = [{}, { depthColor }, { bevelColor }, { depthColor, bevelColor }];
  // From the front, from behind, and from above, where the wall between the
  // bevels is all there is.
  const turns = [
    { turn: 0, tilt: 0 },
    { turn: 180, tilt: 0 },
    { turn: 0, tilt: 90 },
  ];
  const drawn = await solidPictures(
    page,
    colors.flatMap((own) => turns.map((turn) => ({ ...PLATE, ...own, flat, view: { ...turn, lens: 200 } }))),
  );
  const seen = colors.map((_, at) => {
    const [front, back, above] = drawn.slice(3 * at);
    // The bevel's left part and the middle. From above, the solid lies behind
    // the flat layer's middle, its wall halfway along its depth.
    return [
      ...[front.over(0.1, 0.5), front.over(0.5, 0.5)],
      ...[back.over(0.1, 0.5), back.over(0.5, 0.5), above.over(0.5, 0.25)],
    ].map(named);
  });
  expect(seen).toEqual([
    ["red", "red", "red", "red", "red"],
    ["red", "red", "blue", "red", "blue"],
    ["green", "red", "green", "red", "red"],
    ["green", "red", "green", "red", "blue"],
  ]);
});

test("the widest lens cuts nothing off a solid turned to a near corner", async ({ page }) => {
  const look = { ...PLATE, depth: 4, bevel: 0, flat: { width: 400, height: 20 } };
  const turns = [35, 52, 65, 90];
  const drawn = await solidPictures(
    page,
    turns.map((turn) => ({ ...look, view: { turn, tilt: 0, lens: 8 } })),
  );
  for (const { data, width, height } of drawn) {
    const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
    const rows = Array.from({ length: height }, (_, y) => Math.max(alpha(0, y), alpha(width - 1, y)));
    const columns = Array.from({ length: width }, (_, x) => Math.max(alpha(x, 0), alpha(x, height - 1)));
    expect(Math.max(...rows, ...columns)).toBe(0);
  }
});
