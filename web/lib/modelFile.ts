// What a `.glb` says of itself, read before any loader sees it. A model comes
// from anywhere, and a loader fetches whatever address the file names, so one
// that names anything outside itself is refused here.
import { MAX_MODEL_BYTES } from "../../src/protocol/canvasObject.ts";

/** Why a model can't be opened, as a sentence that names the file. */
export class UnreadableModel extends Error {}

// What one model may ask of the graphics card. Its triangles are counted once
// for each time the scene places them, and its textures as they decode.
export const MAX_TRIANGLES = 4_000_000;
/** Eight textures of 4096 by 4096, or two of 8192. */
export const MAX_TEXTURE_PIXELS = 150_000_000;

const GLB = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const TRIANGLES = 4;

const COMPRESSION: Record<string, string> = {
  KHR_draco_mesh_compression: "Draco",
  EXT_meshopt_compression: "Meshopt",
  KHR_meshopt_compression: "Meshopt",
  KHR_texture_basisu: "KTX2",
};
// Extensions a file may need that the loader draws, or that draw nothing here.
const DRAWN =
  /^(?:KHR_materials_\w+|KHR_texture_transform|KHR_mesh_quantization|KHR_lights_punctual|EXT_texture_(?:webp|avif)|EXT_mesh_gpu_instancing|EXT_materials_bump)$/;

interface Gltf {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  accessors?: { count?: number }[];
  meshes?: { primitives?: { attributes?: { POSITION?: number }; indices?: number; mode?: number }[] }[];
  nodes?: {
    mesh?: number;
    children?: number[];
    extensions?: { EXT_mesh_gpu_instancing?: { attributes?: Record<string, number> } };
  }[];
  scene?: number;
  scenes?: { nodes?: number[] }[];
  textures?: unknown[];
}

/** Checks a model's file, `name` as its problems say it, and counts the
 * textures it names. */
export function checkModel(bytes: ArrayBuffer, name: string): { textures: number } {
  const refuse = (why: string): never => {
    throw new UnreadableModel(`“${name}” ${why}`);
  };
  if (bytes.byteLength > MAX_MODEL_BYTES) refuse("is larger than 64 MB.");
  const gltf = readJson(bytes);
  if (!gltf) return refuse("can't be read as a 3D model.");
  if (namesOutside(gltf)) refuse("needs a file from outside it. Export it with everything inside.");
  const [used, required] = [wordsOf(gltf.extensionsUsed), wordsOf(gltf.extensionsRequired)];
  // The loader gives up on Draco when a file names it at all. A file may offer
  // the others beside a copy that anything reads.
  const packed = [...used.filter((each) => COMPRESSION[each] === "Draco"), ...required].find(
    (each) => COMPRESSION[each],
  );
  if (packed)
    refuse(`uses ${COMPRESSION[packed]} compression, which Pragma can't open. Export it without compression.`);
  const unknown = required.find((each) => !DRAWN.test(each));
  if (unknown) refuse(`needs ${unknown}, which Pragma can't draw.`);
  const triangles = countTriangles(gltf);
  if (!triangles) refuse("holds no 3D shape to draw.");
  if (triangles > MAX_TRIANGLES)
    refuse(`has ${(triangles / 1e6).toFixed(1)} million triangles. Pragma opens up to ${MAX_TRIANGLES / 1e6} million.`);
  return { textures: Array.isArray(gltf.textures) ? gltf.textures.length : 0 };
}

const wordsOf = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((each): each is string => typeof each === "string") : [];

function readJson(bytes: ArrayBuffer): Gltf | undefined {
  if (bytes.byteLength < 20) return undefined;
  const head = new DataView(bytes);
  const size = head.getUint32(12, true);
  if (head.getUint32(0, true) !== GLB || head.getUint32(4, true) !== 2 || head.getUint32(16, true) !== JSON_CHUNK)
    return undefined;
  if (head.getUint32(8, true) > bytes.byteLength || 20 + size > bytes.byteLength) return undefined;
  try {
    const read: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes, 20, size)));
    return read !== null && typeof read === "object" && !Array.isArray(read) ? (read as Gltf) : undefined;
  } catch {
    return undefined;
  }
}

// Whether a `uri` anywhere in the file, an extension's too, isn't the bytes
// themselves. `extras` are an app's own notes, which nothing loads.
function namesOutside(gltf: Gltf): boolean {
  const left: unknown[] = [gltf];
  while (left.length) {
    const each = left.pop();
    if (each === null || typeof each !== "object") continue;
    for (const [key, value] of Object.entries(each)) {
      if (key === "uri" && !(typeof value === "string" && /^data:/i.test(value))) return true;
      if (key !== "extras") left.push(value);
    }
  }
  return false;
}

// The triangles the shown scene draws, a mesh counted at each node that
// places it. A node reached twice, which no valid file has, ends the count.
function countTriangles({ accessors = [], meshes = [], nodes = [], scene = 0, scenes = [] }: Gltf): number {
  const countOf = (accessor: number | undefined) => (accessor === undefined ? 0 : (accessors[accessor]?.count ?? 0));
  const inMesh = meshes.map(({ primitives = [] }) =>
    primitives.reduce((sum, { attributes, indices, mode = TRIANGLES }) => {
      const corners = countOf(indices ?? attributes?.POSITION);
      return sum + (mode === TRIANGLES ? Math.floor(corners / 3) : mode > TRIANGLES ? Math.max(0, corners - 2) : 0);
    }, 0),
  );
  let triangles = 0;
  const seen = new Set<number>();
  const left = [...(scenes[scene]?.nodes ?? [])];
  while (left.length) {
    const at = left.pop() as number;
    const node = nodes[at];
    if (!node || seen.has(at)) continue;
    seen.add(at);
    left.push(...(node.children ?? []));
    const placed = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
    const times = placed ? Math.max(1, ...Object.values(placed).map(countOf)) : 1;
    if (node.mesh !== undefined) triangles += times * (inMesh[node.mesh] ?? 0);
  }
  return triangles;
}
