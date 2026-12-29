import { describe, expect, it } from "vitest";
import { MAX_MODEL_BYTES } from "../../../src/protocol/canvasObject.ts";
import { checkModel, MAX_TRIANGLES, UnreadableModel } from "../../../web/lib/modelFile.ts";
import { type GltfJson, glb, glbOf } from "../../support/glb.ts";

const refusal = (bytes: Uint8Array<ArrayBuffer>): string => {
  try {
    checkModel(bytes.buffer, "chair.glb");
  } catch (error) {
    if (error instanceof UnreadableModel) return error.message;
    throw error;
  }
  return "";
};
const changed = (change: (json: GltfJson) => void) => refusal(glb([{ texture: new Uint8Array(8) }], change));

describe("a 3D model's file", () => {
  it("opens when all it needs is inside it, and counts its textures", () => {
    expect(checkModel(glb().buffer, "chair.glb")).toEqual({ textures: 0 });
    expect(checkModel(glb([{ texture: new Uint8Array(4) }, {}, { texture: new Uint8Array(4) }]).buffer, "")).toEqual({
      textures: 2,
    });
    expect(changed((json) => (json.images[0] = { uri: "data:image/png;base64,AAAA" }))).toBe("");
    // An app's own notes, which nothing loads.
    expect(changed((json) => (json.extras = { uri: "https://example.com" }))).toBe("");
  });

  it("is refused for any address that isn't its own bytes, wherever it stands", () => {
    const outside = "“chair.glb” needs a file from outside it. Export it with everything inside.";
    for (const uri of [
      "https://example.com/a.png",
      "//example.com/a",
      "a.png",
      "blob:x",
      "file:///etc/passwd",
      "",
      4,
    ]) {
      expect(changed((json) => (json.images[0] = { uri }))).toBe(outside);
      expect(changed((json) => json.buffers.push({ uri, byteLength: 4 }))).toBe(outside);
      expect(changed((json) => (json.extensions = { EXT_new: { deep: [{ uri }] } }))).toBe(outside);
    }
  });

  it("is refused by the name of what it needs and Pragma can't open", () => {
    const packed = (name: string) =>
      `“chair.glb” uses ${name} compression, which Pragma can't open. Export it without compression.`;
    expect(changed((json) => (json.extensionsUsed = ["KHR_draco_mesh_compression"]))).toBe(packed("Draco"));
    for (const [extension, name] of [
      ["KHR_draco_mesh_compression", "Draco"],
      ["EXT_meshopt_compression", "Meshopt"],
      ["KHR_texture_basisu", "KTX2"],
    ])
      expect(changed((json) => (json.extensionsRequired = [extension]))).toBe(packed(name));
    // Offered beside a copy any reader takes.
    expect(changed((json) => (json.extensionsUsed = ["KHR_texture_basisu", "KHR_materials_unlit"]))).toBe("");
    expect(changed((json) => (json.extensionsRequired = ["KHR_materials_unlit", "KHR_texture_transform"]))).toBe("");
    expect(changed((json) => (json.extensionsRequired = ["ACME_voxels"]))).toBe(
      "“chair.glb” needs ACME_voxels, which Pragma can't draw.",
    );
  });

  it("is refused when it is no model, is cut short, is empty or is too large", () => {
    const unread = "“chair.glb” can't be read as a 3D model.";
    const file = glb();
    const at = (offset: number, value: number) => {
      const copy = file.slice();
      new DataView(copy.buffer).setUint32(offset, value, true);
      return copy;
    };
    for (const broken of [
      new Uint8Array(),
      new Uint8Array(64),
      file.slice(0, 40),
      at(4, 1),
      at(12, file.length),
      at(16, 7),
      glbOf([]),
    ])
      expect(refusal(broken)).toBe(unread);
    const empty = "“chair.glb” holds no 3D shape to draw.";
    expect(refusal(glb([]))).toBe(empty);
    expect(changed((json) => (json.scenes[0].nodes = []))).toBe(empty);
    expect(changed((json) => (json.meshes[0].primitives[0].mode = 1))).toBe(empty);
    expect(refusal(new Uint8Array(MAX_MODEL_BYTES + 1))).toBe("“chair.glb” is larger than 64 MB.");
  });

  it("is refused for more triangles than a graphics card should be asked for, counted each time they are placed", () => {
    const million = MAX_TRIANGLES / 1e6;
    const heavy = (json: GltfJson) => {
      json.accessors[json.meshes[0].primitives[0].indices].count = (MAX_TRIANGLES / 4) * 3;
    };
    expect(changed(heavy)).toBe("");
    expect(
      changed((json) => {
        heavy(json);
        json.nodes = [{ children: [1, 2, 3, 4, 5] }, ...Array.from({ length: 5 }, () => ({ mesh: 0 }))];
        json.scenes[0].nodes = [0];
      }),
    ).toBe(`“chair.glb” has ${(million * 1.25).toFixed(1)} million triangles. Pragma opens up to ${million} million.`);
    expect(
      changed((json) => {
        heavy(json);
        const copies = json.accessors.push({ count: 9 }) - 1;
        json.nodes[0].extensions = { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: copies } } };
      }),
    ).toContain("million triangles");
    // A node that holds itself.
    expect(changed((json) => (json.nodes[0].children = [0]))).toBe("");
  });
});
