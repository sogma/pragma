// An outline made solid, as the points and triangles a stage draws. Its front
// is a net that knows how far each point lies from the outline, so a bevel of
// any width or kind only moves points back. Which way the bevel faces is read
// pixel by pixel from a map of those distances: worked out at the points, the
// light on it would show the net.
import Delaunator from "delaunator";
import { DataUtils } from "three";
import {
  bendAt,
  boxOf,
  hullOf,
  joinLoops,
  type Loop,
  loopLength,
  type Piece,
  type Point,
  piecesOf,
  windings,
} from "./outlineLoops.ts";
import { TooDetailed, WIDEST_BEVEL } from "./solidLimits.ts";

/** A mesh about the origin of the outlines it is made from. */
export interface SolidMesh {
  /** How long its unit is in the ones the outlines were given in: more than 1
   * for outlines too long to mesh as finely. */
  unit: number;
  /** Its points lie flat, three numbers each. `places` has two, where a point
   * is on the map, and `distances` how far it lies from the outline. */
  front: { points: Float32Array; places: Float32Array; distances: Float32Array; triangles: Uint32Array };
  /** What stands behind the outline, from -1 to 1 deep: three numbers a
   * corner, and two for where the front lies a little way in from it. */
  wall: { points: Float32Array; normals: Float32Array; inside: Float32Array };
  map: DistanceMap;
  /** The points of its outlines that no other lies beyond. */
  hull: readonly Point[];
}

/** Four half floats a texel: which way the nearest outline lies, x and y, then
 * how far off it is, below 0 outside the solid. */
export interface DistanceMap {
  data: Uint16Array;
  width: number;
  height: number;
}

// How far apart the net's points are where it slopes, and the outline's.
const CELL = 4;
const STEP = CELL * 0.72;
const TEXEL = CELL / 3;
// How far from the outline the map reaches.
const REACH = WIDEST_BEVEL + 2 * CELL;
// A turn this sharp is a corner, in radians. Less is a curve.
const CORNER = 0.35;
// How far in from the outline a wall reads the front, where an image cut out
// of its background has a color of its own.
const INSIDE = 2.4;
// The longest outlines meshed as they are given. Longer ones are made smaller
// first, down to a third: as fine, a page of text would fill a graphics card.
const FINE_LENGTH = 240_000;
const COARSEST = 3;

/** The mesh of everything the loops go around together. */
export function solidMesh(given: readonly Loop[]): SolidMesh {
  const coarser = Math.max(1, given.reduce((sum, loop) => sum + loopLength(loop), 0) / FINE_LENGTH);
  if (coarser > COARSEST) throw new TooDetailed();
  const loops =
    coarser === 1 ? given : given.map((loop) => loop.map(({ x, y }) => ({ x: x / coarser, y: y / coarser })));
  return assembled(piecesOf(joinLoops(loops)), coarser);
}

const isCorner = (a: Point, b: Point, c: Point) => Math.abs(bendAt(a, b, c)) > CORNER;
const wrapped = <T>(ring: readonly T[], i: number): T => ring[(i + ring.length) % ring.length];

// The outline without points too close together to matter, its corners kept.
function slimmed(loop: Loop): Loop {
  const slim: Point[] = [];
  loop.forEach((p, i) => {
    const last = slim.at(-1);
    const near = last && Math.hypot(p.x - last.x, p.y - last.y) < STEP * 0.45;
    if (!near || isCorner(wrapped(loop, i - 1), p, wrapped(loop, i + 1))) slim.push(p);
  });
  return slim;
}

// The same outline with no two points further apart than a step, spaced alike
// on both sides of a corner.
function divided(slim: Loop): Loop {
  return slim.flatMap((a, i) => {
    const b = wrapped(slim, i + 1);
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    if (long <= STEP) return [a];
    const out: number[] = [];
    for (let at = STEP; at < long / 2 - STEP * 0.25; at += STEP) out.push(at);
    const open = long - 2 * (out.at(-1) ?? 0);
    const marks = [...out, ...(open > STEP * 1.2 ? [long / 2] : []), ...out.map((at) => long - at).reverse()];
    return [a, ...marks.map((at) => ({ x: a.x + ((b.x - a.x) * at) / long, y: a.y + ((b.y - a.y) * at) / long }))];
  });
}

interface Field {
  left: number;
  bottom: number;
  width: number;
  height: number;
  /** How far each texel lies from the outline, below 0 outside. */
  distances: Float32Array;
  data: Uint16Array;
  /** The edge nearest to each texel, by its place in `edges`, four numbers
   * each. */
  nearest: Int32Array;
  edges: Float64Array;
}

function fieldOf(loops: readonly Loop[]): Field {
  const box = boxOf(loops);
  // Off by a little that is no whole texel, so none lies along a straight edge.
  const left = box.left - 3 * TEXEL - 0.0137;
  const bottom = box.bottom - 3 * TEXEL - 0.0171;
  const width = Math.ceil((box.right - left) / TEXEL) + 4;
  const height = Math.ceil((box.top - bottom) / TEXEL) + 4;
  const size = width * height;
  const distances = new Float32Array(size).fill(REACH * REACH);
  const ways = new Float32Array(size * 2);
  const nearest = new Int32Array(size).fill(-1);
  const inside = new Uint8Array(size);
  const crossings: number[][] = Array.from({ length: height }, () => []);
  const edges = new Float64Array(loops.reduce((sum, loop) => sum + loop.length, 0) * 4);
  const column = (x: number) => (x - left) / TEXEL;
  const row = (y: number) => (y - bottom) / TEXEL;
  let edge = 0;
  for (const loop of loops) {
    loop.forEach((a, i) => {
      const b = wrapped(loop, i + 1);
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const square = dx * dx + dy * dy;
      const long = Math.sqrt(square);
      edges.set([a.x, a.y, b.x, b.y], edge * 4);
      const i0 = Math.max(0, Math.floor(column(Math.min(a.x, b.x) - REACH)));
      const i1 = Math.min(width - 1, Math.ceil(column(Math.max(a.x, b.x) + REACH)));
      const j0 = Math.max(0, Math.floor(row(Math.min(a.y, b.y) - REACH)));
      const j1 = Math.min(height - 1, Math.ceil(row(Math.max(a.y, b.y) + REACH)));
      for (let j = j0; j <= j1; j++) {
        const py = bottom + j * TEXEL - a.y;
        let px = left + i0 * TEXEL - a.x;
        for (let k = j * width + i0; k <= j * width + i1; k++, px += TEXEL) {
          const at = Math.max(0, Math.min(1, (px * dx + py * dy) / square));
          const ex = px - at * dx;
          const ey = py - at * dy;
          const away = ex * ex + ey * ey;
          if (away >= distances[k]) continue;
          distances[k] = away;
          nearest[k] = edge;
          // One on the outline itself has no way to it, so it takes the edge's.
          const far = Math.sqrt(away);
          ways[2 * k] = far < 1e-4 ? dy / long : ex / far;
          ways[2 * k + 1] = far < 1e-4 ? -dx / long : ey / far;
        }
      }
      const [low, high] = a.y < b.y ? [a, b] : [b, a];
      for (let j = Math.max(0, Math.ceil(row(low.y))); j < height; j++) {
        const y = bottom + j * TEXEL;
        if (y >= high.y) break;
        if (y >= low.y) crossings[j].push(low.x + ((high.x - low.x) * (y - low.y)) / (high.y - low.y));
      }
      edge++;
    });
  }
  crossings.forEach((cuts, j) => {
    cuts.sort((a, b) => a - b);
    for (let c = 0; c + 1 < cuts.length; c += 2) {
      const from = Math.max(0, Math.ceil(column(cuts[c])));
      inside.fill(1, j * width + from, j * width + Math.max(from, Math.min(width, Math.ceil(column(cuts[c + 1])))));
    }
  });
  const data = new Uint16Array(size * 4);
  const half = DataUtils.toHalfFloat;
  const [whole, beyond] = [half(1), [half(-REACH), half(REACH)]];
  for (let k = 0; k < size; k++) {
    const side = inside[k] ? 1 : -1;
    const far = Math.sqrt(distances[k]);
    distances[k] = far * side;
    data[4 * k + 3] = whole;
    if (nearest[k] < 0) {
      data[4 * k + 2] = beyond[inside[k]];
      continue;
    }
    // Away from the solid's middle on both sides of the outline.
    const way = far < 1e-4 ? 1 : -side;
    data[4 * k] = half(ways[2 * k] * way);
    data[4 * k + 1] = half(ways[2 * k + 1] * way);
    data[4 * k + 2] = half(distances[k]);
  }
  return { left, bottom, width, height, distances, data, nearest, edges };
}

// How far a point lies from the outline, from the edges nearest to the texels
// around it.
function distanceAt({ left, bottom, width, height, nearest, edges }: Field, { x, y }: Point): number {
  const i = Math.floor((x - left) / TEXEL);
  const j = Math.floor((y - bottom) / TEXEL);
  let least = Number.POSITIVE_INFINITY;
  if (i < 0 || j < 0 || i + 1 >= width || j + 1 >= height) return least;
  for (let corner = 0; corner < 4; corner++) {
    const at = 4 * nearest[(j + (corner >> 1)) * width + i + (corner & 1)];
    if (at < 0) continue;
    const dx = edges[at + 2] - edges[at];
    const dy = edges[at + 3] - edges[at + 1];
    const px = x - edges[at];
    const py = y - edges[at + 1];
    const along = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
    least = Math.min(least, Math.hypot(px - along * dx, py - along * dy));
  }
  return least;
}

// Rows of points along the inside of a ring, each at one distance from the
// outline and close together where a round bevel is steepest. Without them the
// edge of a bevel wobbles against what is behind it.
function rows(ring: Loop, field: Field, put: (p: Point, distance: number) => void): void {
  for (let d = CELL * 0.1; ; d = Math.min(WIDEST_BEVEL, d * 1.55 + CELL * 0.14)) {
    const gap = STEP * (d < CELL * 1.5 ? 0.6 : d < CELL * 4 ? 1.4 : 3);
    let last: Point | undefined;
    ring.forEach((p, i) => {
      const a = wrapped(ring, i - 1);
      const turn = bendAt(a, p, wrapped(ring, i + 1));
      const corner = Math.abs(turn) > CORNER;
      const long = Math.hypot(p.x - a.x, p.y - a.y);
      const [nx, ny] = [(a.y - p.y) / long, (p.x - a.x) / long];
      const add = (angle: number, away: number) => {
        const [cos, sin] = [Math.cos(angle) * away, Math.sin(angle) * away];
        const next = { x: p.x + nx * cos - ny * sin, y: p.y + nx * sin + ny * cos };
        if (!corner && last && Math.hypot(next.x - last.x, next.y - last.y) < gap) return;
        // Another part of the outline is nearer: this lies past a ridge.
        if (Math.abs(distanceAt(field, next) - d) > 0.02 * d + 1e-3) return;
        put(next, d);
        last = next;
      };
      if (turn >= -CORNER) {
        add(turn / 2, d / Math.cos(turn / 2));
        return;
      }
      // Around a corner that points into the solid the row is an arc.
      const parts = Math.max(Math.ceil(-turn / 0.3), Math.ceil((-turn * d) / (STEP * 2)));
      for (let k = 0; k <= parts; k++) add((turn * k) / parts, d);
    });
    if (d >= WIDEST_BEVEL) return;
  }
}

// One piece's mesh, its box's lower left corner at the origin.
interface PieceMesh {
  points: Float32Array;
  distances: Float32Array;
  triangles: Uint32Array;
  wall: SolidMesh["wall"];
  field: Pick<Field, "left" | "bottom" | "width" | "height" | "data">;
}

function pieceMesh(piece: Piece): PieceMesh {
  const loops = piece.map(slimmed);
  const rings = loops.map(divided);
  const field = fieldOf(loops);
  const { left, bottom, width, height } = field;
  const xy: number[] = rings.flatMap((ring) => ring.flatMap(({ x, y }) => [x, y]));
  const edge = xy.length / 2;
  const distances: number[] = new Array(edge).fill(0);
  const taken = new Uint8Array(width * height);
  const texelAt = (x: number, y: number) => Math.round((y - bottom) / TEXEL) * width + Math.round((x - left) / TEXEL);
  for (const ring of rings) {
    rows(ring, field, ({ x, y }, d) => {
      xy.push(x, y);
      distances.push(d);
      // The map runs on past the outline, so none of these is off its edge.
      for (let at = texelAt(x, y) - 2 * width, last = at + 4 * width; at <= last; at += width)
        taken.fill(1, at - 2, at + 3);
    });
  }
  // What the rows leave open: ridges, and the edge of the flat middle.
  for (let j = 0; j < height; j += 3) {
    for (let i = j % 2; i < width; i += 3) {
      const k = j * width + i;
      const d = field.distances[k];
      if (d <= CELL * 0.6 || d >= REACH || taken[k]) continue;
      xy.push(left + i * TEXEL, bottom + j * TEXEL);
      distances.push(d);
    }
  }
  const { triangles } = new Delaunator(Float64Array.from(xy));
  const kept: number[] = [];
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t];
    const b = triangles[t + 1];
    const c = triangles[t + 2];
    // Only one between three points of the outline can lie outside it.
    if (a < edge && b < edge && c < edge) {
      const x = (xy[2 * a] + xy[2 * b] + xy[2 * c]) / 3;
      const y = (xy[2 * a + 1] + xy[2 * b + 1] + xy[2 * c + 1]) / 3;
      const d = field.distances[texelAt(x, y)];
      if (Math.abs(d) > TEXEL ? d < 0 : windings(rings, { x, y }) === 0) continue;
    }
    const turn =
      (xy[2 * b] - xy[2 * a]) * (xy[2 * c + 1] - xy[2 * a + 1]) -
      (xy[2 * c] - xy[2 * a]) * (xy[2 * b + 1] - xy[2 * a + 1]);
    if (turn > 1e-6) kept.push(a, b, c);
    else if (turn < -1e-6) kept.push(a, c, b);
  }
  return {
    points: Float32Array.from(xy),
    distances: Float32Array.from(distances),
    triangles: Uint32Array.from(kept),
    wall: wallOf(rings),
    field: { left, bottom, width, height, data: field.data },
  };
}

function wallOf(rings: readonly Loop[]): SolidMesh["wall"] {
  const count = rings.reduce((sum, ring) => sum + ring.length, 0) * 6;
  const wall = {
    points: new Float32Array(count * 3),
    normals: new Float32Array(count * 3),
    inside: new Float32Array(count * 2),
  };
  let at = 0;
  for (const ring of rings) {
    ring.forEach((a, i) => {
      const b = wrapped(ring, i + 1);
      const long = Math.hypot(b.x - a.x, b.y - a.y);
      const [nx, ny] = [(b.y - a.y) / long, (a.x - b.x) / long];
      // The light goes around a curve without a seam, and stops at a corner.
      const facing = (turn: number) => {
        const lean = Math.abs(turn) < CORNER ? turn / 2 : 0;
        const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
        return [nx * cos - ny * sin, nx * sin + ny * cos];
      };
      const [na, nb] = [facing(-bendAt(wrapped(ring, i - 1), a, b)), facing(bendAt(a, b, wrapped(ring, i + 2)))];
      const corners = [[a, 1, na] as const, [a, -1, na] as const, [b, -1, nb] as const, [b, 1, nb] as const];
      for (const corner of [0, 1, 2, 0, 2, 3]) {
        const [p, z, [x, y]] = corners[corner];
        wall.points.set([p.x, p.y, z], at * 3);
        wall.normals.set([x, y, 0], at * 3);
        wall.inside.set([p.x - x * INSIDE, p.y - y * INSIDE], at * 2);
        at++;
      }
    });
  }
  return wall;
}

// The pieces made last, by their shape: typing in a text makes one new letter,
// and one used twice is made once.
const MAX_HELD_BYTES = 64 * 1024 * 1024;
const pieces = new Map<string, PieceMesh>();
let heldBytes = 0;

const bytesOf = ({ points, triangles, wall, field }: PieceMesh): number =>
  [points, triangles, wall.points, wall.normals, field.data].reduce((sum, { byteLength }) => sum + byteLength, 0);

function meshOf(piece: Piece): PieceMesh {
  const key = piece.map((loop) => loop.map(({ x, y }) => `${x.toFixed(3)} ${y.toFixed(3)}`).join()).join(";");
  const held = pieces.get(key);
  const mesh = held ?? pieceMesh(piece);
  if (held) pieces.delete(key);
  else heldBytes += bytesOf(mesh);
  pieces.set(key, mesh);
  for (const [oldest, old] of pieces) {
    if (heldBytes <= MAX_HELD_BYTES || oldest === key) break;
    heldBytes -= bytesOf(old);
    pieces.delete(oldest);
  }
  return mesh;
}

// The pieces put where they lie, and their maps laid side by side on one.
function assembled(given: readonly Piece[], unit: number): SolidMesh {
  const placed = given.map((piece) => {
    const { left, bottom } = boxOf(piece);
    const about = piece.map((loop) => loop.map(({ x, y }) => ({ x: x - left, y: y - bottom }))) as unknown as Piece;
    return { left, bottom, mesh: meshOf(about) };
  });
  const { map, corners } = laidOut([...new Set(placed.map(({ mesh }) => mesh))]);
  const total = (length: (mesh: PieceMesh) => number) => placed.reduce((sum, { mesh }) => sum + length(mesh), 0);
  const count = total(({ distances }) => distances.length);
  const walls = total(({ wall }) => wall.points.length / 3);
  const front = {
    points: new Float32Array(count * 3),
    places: new Float32Array(count * 2),
    distances: new Float32Array(count),
    triangles: new Uint32Array(total(({ triangles }) => triangles.length)),
  };
  const wall = {
    points: new Float32Array(walls * 3),
    normals: new Float32Array(walls * 3),
    inside: new Float32Array(walls * 2),
  };
  let [point, triangle, corner] = [0, 0, 0];
  for (const { left, bottom, mesh } of placed) {
    const { field, points } = mesh;
    const { x, y } = corners.get(mesh) as Point;
    front.distances.set(mesh.distances, point);
    for (let i = 0; i < mesh.distances.length; i++) {
      const at = point + i;
      front.points[3 * at] = points[2 * i] + left;
      front.points[3 * at + 1] = points[2 * i + 1] + bottom;
      front.places[2 * at] = ((points[2 * i] - field.left) / TEXEL + 0.5 + x) / map.width;
      front.places[2 * at + 1] = ((points[2 * i + 1] - field.bottom) / TEXEL + 0.5 + y) / map.height;
    }
    for (let i = 0; i < mesh.triangles.length; i++) front.triangles[triangle + i] = mesh.triangles[i] + point;
    wall.points.set(mesh.wall.points, corner * 3);
    wall.normals.set(mesh.wall.normals, corner * 3);
    wall.inside.set(mesh.wall.inside, corner * 2);
    for (let i = 0; i < mesh.wall.points.length / 3; i++) {
      const at = corner + i;
      wall.points[3 * at] += left;
      wall.points[3 * at + 1] += bottom;
      wall.inside[2 * at] += left;
      wall.inside[2 * at + 1] += bottom;
    }
    point += mesh.distances.length;
    triangle += mesh.triangles.length;
    corner += mesh.wall.points.length / 3;
  }
  return { unit, front, wall, map, hull: hullOf(given.map(([outline]) => outline)) };
}

// The meshes' maps in rows on one map, and the corner each has there.
function laidOut(meshes: readonly PieceMesh[]): { map: DistanceMap; corners: Map<PieceMesh, Point> } {
  const area = meshes.reduce((sum, { field }) => sum + field.width * field.height, 0);
  const width = Math.max(1, Math.ceil(Math.sqrt(area)), ...meshes.map(({ field }) => field.width));
  const corners = new Map<PieceMesh, Point>();
  let [x, y, tall] = [0, 0, 0];
  for (const mesh of [...meshes].sort((a, b) => b.field.height - a.field.height)) {
    if (x + mesh.field.width > width) [x, y, tall] = [0, y + tall, 0];
    corners.set(mesh, { x, y });
    x += mesh.field.width;
    tall = Math.max(tall, mesh.field.height);
  }
  const height = Math.max(1, y + tall);
  const data = new Uint16Array(width * height * 4);
  for (const [{ field }, corner] of corners) {
    for (let j = 0; j < field.height; j++) {
      const row = field.data.subarray(j * field.width * 4, (j + 1) * field.width * 4);
      data.set(row, ((corner.y + j) * width + corner.x) * 4);
    }
  }
  return { map: { data, width, height }, corners };
}
