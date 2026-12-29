// Small 3D models made in code: boxes, plain or with a picture on every face.
type Three = [number, number, number];

export interface GlbBox {
  size?: Three;
  at?: Three;
  /** Red, green, blue and alpha from 0 to 1, as the file holds them. */
  color?: [number, number, number, number];
  metallic?: number;
  roughness?: number;
  /** The bytes of a PNG on each face. */
  texture?: Uint8Array;
  /** Left out, the box has no material. */
  bare?: boolean;
}

// biome-ignore lint/suspicious/noExplicitAny: a test changes any part of it.
export type GltfJson = Record<string, any>;

const FACES: [Three, Three, Three][] = [
  [
    [0, 0, 1],
    [1, 0, 0],
    [0, 1, 0],
  ],
  [
    [0, 0, -1],
    [-1, 0, 0],
    [0, 1, 0],
  ],
  [
    [1, 0, 0],
    [0, 0, -1],
    [0, 1, 0],
  ],
  [
    [-1, 0, 0],
    [0, 0, 1],
    [0, 1, 0],
  ],
  [
    [0, 1, 0],
    [1, 0, 0],
    [0, 0, -1],
  ],
  [
    [0, -1, 0],
    [1, 0, 0],
    [0, 0, 1],
  ],
];
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;

const padded = (bytes: Uint8Array, fill: number): Uint8Array => {
  const whole = new Uint8Array(Math.ceil(bytes.length / 4) * 4).fill(fill);
  whole.set(bytes);
  return whole;
};

/** A `.glb` around `json` and its binary chunk. */
export function glbOf(json: GltfJson, binary: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const chunks = [
    { type: 0x4e4f534a, bytes: padded(new TextEncoder().encode(JSON.stringify(json)), 0x20) },
    ...(binary.length ? [{ type: 0x004e4942, bytes: padded(binary, 0) }] : []),
  ];
  const length = chunks.reduce((sum, { bytes }) => sum + 8 + bytes.length, 12);
  const file = new Uint8Array(length);
  const view = new DataView(file.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, length, true);
  let at = 12;
  for (const { type, bytes } of chunks) {
    view.setUint32(at, bytes.length, true);
    view.setUint32(at + 4, type, true);
    file.set(bytes, at + 8);
    at += 8 + bytes.length;
  }
  return file;
}

/** A model of `boxes`, its JSON passed through `change` before it is written. */
export function glb(boxes: readonly GlbBox[] = [{}], change?: (json: GltfJson) => void): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const json: GltfJson = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    materials: [],
    textures: [],
    images: [],
    accessors: [],
    bufferViews: [],
    buffers: [],
  };
  const add = (bytes: Uint8Array): number => {
    const byteOffset = parts.reduce((sum, { length }) => sum + length, 0);
    parts.push(padded(bytes, 0));
    return json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length }) - 1;
  };
  const accessor = (values: Float32Array | Uint16Array, type: string, more: object = {}): number =>
    json.accessors.push({
      bufferView: add(new Uint8Array(values.buffer)),
      componentType: values instanceof Float32Array ? 5126 : 5123,
      count: values.length / { VEC3: 3, VEC2: 2, SCALAR: 1 }[type as "VEC3"],
      type,
      ...more,
    }) - 1;
  for (const box of boxes) {
    const half = (box.size ?? [1, 1, 1]).map((side) => side / 2) as Three;
    const corners = FACES.flatMap(([out, right, up]) =>
      CORNERS.map(([r, u]) => ({
        at: out.map((part, axis) => (part + right[axis] * r + up[axis] * u) * half[axis]),
        out,
        uv: [(r + 1) / 2, (1 - u) / 2],
      })),
    );
    const attributes = {
      POSITION: accessor(new Float32Array(corners.flatMap(({ at }) => at)), "VEC3", {
        min: half.map((side) => -side),
        max: half,
      }),
      NORMAL: accessor(new Float32Array(corners.flatMap(({ out }) => out)), "VEC3"),
      TEXCOORD_0: accessor(new Float32Array(corners.flatMap(({ uv }) => uv)), "VEC2"),
    };
    const indices = accessor(
      new Uint16Array(FACES.flatMap((_, face) => [0, 1, 2, 0, 2, 3].map((at) => at + face * 4))),
      "SCALAR",
    );
    const material = {
      pbrMetallicRoughness: {
        baseColorFactor: box.color ?? [1, 1, 1, 1],
        metallicFactor: box.metallic ?? 0,
        roughnessFactor: box.roughness ?? 0.8,
        ...(box.texture ? { baseColorTexture: { index: json.textures.length } } : {}),
      },
      ...(box.color && box.color[3] < 1 ? { alphaMode: "BLEND" } : {}),
    };
    if (box.texture) {
      json.textures.push({ source: json.images.length });
      json.images.push({ bufferView: add(box.texture), mimeType: "image/png" });
    }
    const primitive = { attributes, indices, ...(box.bare ? {} : { material: json.materials.push(material) - 1 }) };
    const mesh = json.meshes.push({ primitives: [primitive] }) - 1;
    json.scenes[0].nodes.push(json.nodes.push({ mesh, ...(box.at ? { translation: box.at } : {}) }) - 1);
  }
  const binary = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  parts.reduce((at, part) => {
    binary.set(part, at);
    return at + part.length;
  }, 0);
  json.buffers.push({ byteLength: binary.length });
  for (const [key, list] of Object.entries(json)) if (Array.isArray(list) && !list.length) delete json[key];
  change?.(json);
  return glbOf(json, binary);
}
