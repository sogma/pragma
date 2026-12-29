// The mesh an outline is made into: closed, as large as the outline, and sure
// of how far each of its points lies from it.
import { DataUtils } from "three";
import { describe, expect, it } from "vitest";
import { type Loop, loopArea } from "../../../web/lib/outlineLoops.ts";
import { TooDetailed } from "../../../web/lib/solidLimits.ts";
import { type SolidMesh, solidMesh } from "../../../web/lib/solidMesh.ts";

const box = (width: number, height: number, x = 0, y = 0): Loop => [
  { x: x - width / 2, y: y - height / 2 },
  { x: x + width / 2, y: y - height / 2 },
  { x: x + width / 2, y: y + height / 2 },
  { x: x - width / 2, y: y + height / 2 },
];
const round = (radius: number, x = 0, steps = 120): Loop =>
  Array.from({ length: steps }, (_, i) => {
    const angle = (2 * Math.PI * i) / steps;
    return { x: x + radius * Math.cos(angle), y: radius * Math.sin(angle) };
  });
const hole = (loop: Loop): Loop => [...loop].reverse();

// The area of the front, and how many triangles are on each of its edges.
function measured({ front: { points, triangles } }: SolidMesh) {
  const uses = new Map<string, number>();
  let area = 0;
  const at = (i: number) => [points[3 * i], points[3 * i + 1]];
  const use = (a: number, b: number) => {
    const edge = [at(a).join(), at(b).join()].sort().join(" ");
    uses.set(edge, (uses.get(edge) ?? 0) + 1);
  };
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = triangles.subarray(t, t + 3);
    const [[ax, ay], [bx, by], [cx, cy]] = [at(a), at(b), at(c)];
    area += ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
    use(a, b);
    use(b, c);
    use(c, a);
  }
  const open = [...uses].filter(([, count]) => count === 1).map(([edge]) => edge);
  return { area, open, crowded: [...uses.values()].filter((count) => count > 2).length };
}

const SHAPES: Record<string, Loop[]> = {
  "a rectangle": [box(600, 400)],
  "a ring": [round(200), hole(round(120))],
  "two letters apart": [box(80, 300, -200), round(100, 100), hole(round(50, 100))],
  "a thin stroke": [box(400, 6)],
};

describe.each(Object.entries(SHAPES))("the front of %s", (_, loops) => {
  const mesh = solidMesh(loops);
  const { area, open, crowded } = measured(mesh);

  it("covers what its outline does, with nothing doubled", () => {
    const outline = loops.reduce((sum, loop) => sum + loopArea(loop), 0);
    expect(area / outline).toBeCloseTo(1, 3);
    expect(crowded).toBe(0);
  });

  it("ends along its outline alone, where the wall begins", () => {
    const { points } = mesh.wall;
    const wall = new Set<string>();
    // Each stretch of the wall is two triangles of six corners.
    for (let i = 0; i < points.length; i += 18)
      wall.add([`${points[i]},${points[i + 1]}`, `${points[i + 6]},${points[i + 7]}`].sort().join(" "));
    expect(new Set(open)).toEqual(wall);
  });
});

describe("the distances", () => {
  it("say how far each point of the front lies from the outline", () => {
    const { front } = solidMesh([box(600, 400)]);
    front.distances.forEach((distance, i) => {
      const [x, y] = [front.points[3 * i], front.points[3 * i + 1]];
      expect(Math.abs(distance - Math.min(300 - Math.abs(x), 200 - Math.abs(y)))).toBeLessThan(0.05 + 0.02 * distance);
    });
    // Close together where a narrow bevel is cut, far apart on the flat middle.
    expect([...front.distances].some((d) => d > 0.2 && d < 1)).toBe(true);
    expect(front.distances.length).toBeLessThan(30_000);
  });

  it("are on the map with the way to the outline, whose edge is where they pass 0", () => {
    const { front, map } = solidMesh([box(600, 400)]);
    const texel = (i: number) => {
      const [u, v] = [front.places[2 * i] * map.width, front.places[2 * i + 1] * map.height];
      const at = 4 * (Math.floor(v) * map.width + Math.floor(u));
      return [0, 1, 2].map((k) => DataUtils.fromHalfFloat(map.data[at + k]));
    };
    let checked = 0;
    front.distances.forEach((distance, i) => {
      const [x, y] = [front.points[3 * i], front.points[3 * i + 1]];
      if (Math.abs(y) > 80 || x < 260 || distance < 4) return;
      const [toX, toY, far] = texel(i);
      expect(toX).toBeCloseTo(1, 1);
      expect(toY).toBeCloseTo(0, 1);
      expect(Math.abs(far - distance)).toBeLessThan(1.5);
      checked++;
    });
    expect(checked).toBeGreaterThan(20);
  });
});

describe("a mesh", () => {
  it("is the same for a shape that was made before, wherever it lies", () => {
    const [one, two] = [solidMesh([round(90)]), solidMesh([round(90), round(90, 300)])];
    expect(two.front.triangles.length).toBe(2 * one.front.triangles.length);
    // Both use the one map.
    expect(two.map.width * two.map.height).toBe(one.map.width * one.map.height);
  });

  it("knows the outermost points of its outline", () => {
    expect(solidMesh([box(600, 400), box(10, 10, 0, 0)]).hull).toHaveLength(4);
  });

  it("is coarser for a very long outline, and refused for one past all use", () => {
    const comb = (teeth: number) => Array.from({ length: teeth }, (_, i) => box(4, 5000, i * 12));
    const { unit, front } = solidMesh(comb(30));
    expect(unit).toBeGreaterThan(1.2);
    const top = front.points.reduce((high, y, i) => (i % 3 === 1 ? Math.max(high, y) : high), 0);
    expect(top * unit).toBeCloseTo(2500, 0);
    expect(() => solidMesh(comb(80))).toThrow(TooDetailed);
  });

  it("is empty for an empty outline", () => {
    expect(solidMesh([])).toMatchObject({ unit: 1, hull: [], map: { width: 1, height: 1 } });
  });
});
