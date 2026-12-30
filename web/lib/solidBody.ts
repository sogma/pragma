// A canvas layer made solid, for the stage that draws 3D objects:
// its front, the same turned about for its back, and the wall between them.
import * as THREE from "three";
import type { ExtrusionEdge } from "../../src/protocol/canvasExtrusion.ts";
import type { Loop } from "./outlineLoops.ts";
import { WIDEST_BEVEL } from "./solidLimits.ts";
import { type SolidMesh, solidMesh } from "./solidMesh.ts";

/** What a layer is made solid from. */
export interface SolidShape {
  /** Its outlines, about the middle of its flat box. */
  loops: readonly Loop[];
  /** That box, in the units the outlines are in. */
  width: number;
  height: number;
  /** What covers it. Without one it has one color. */
  cover?: HTMLCanvasElement;
  /** The cover's center and size in outline units when it extends beyond
   * the layer's flat box. */
  coverBox?: { x: number; y: number; width: number; height: number };
}

/** How a solid is made, in the canvas's pixels. */
export interface SolidForm {
  /** The size its layer has when it is flat. */
  flat: { width: number; height: number };
  depth: number;
  bevel: number;
  edge: ExtrusionEdge;
  shine: number;
  unlit?: boolean;
  /** What a solid with no cover is colored. */
  color: string;
  /** Its sides' own color. Without one they match the front. */
  depthColor?: string;
  /** Its bevel's own color, front and back. Without one it shows what covers
   * the front, or on the back the sides' own color. */
  bevelColor?: string;
}

/** A shape's mesh, ready to give to a body. */
export interface Solid {
  dispose(): void;
  mesh: SolidMesh;
  shape: SolidShape;
  front: THREE.BufferGeometry;
  wall: THREE.BufferGeometry;
  map: THREE.DataTexture;
  cover?: THREE.Texture;
  /** The bevel its front's points stand at. */
  cut: string;
}

/** A solid as a body holds it. */
export interface Stance {
  /** The furthest a point lies from the front's center, in canvas pixels. */
  reach: number;
  /** The same distance on the flat layer alone. */
  radius: number;
  /** Its outline's outermost points, as shares of its reach. */
  hull: { x: number; y: number }[];
}

export interface SolidBody {
  /** The center of its front at the origin and its reach 1. */
  holder: THREE.Group;
  /** Takes a solid's shape and form. */
  take(solid: Solid, form: SolidForm): Stance;
  dispose(): void;
}

// The least of the front a bevel leaves standing, so its two sides never meet.
const LEAST_WALL = 0.5;

export function createSolid(shape: SolidShape, anisotropy: number): Solid {
  const mesh = solidMesh(shape.loops);
  const count = mesh.front.distances.length;
  const front = new THREE.BufferGeometry();
  front.setAttribute("position", new THREE.BufferAttribute(mesh.front.points, 3));
  // The bevel's own facing comes from the map, over this one.
  const facing = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) facing[3 * i + 2] = 1;
  front.setAttribute("normal", new THREE.BufferAttribute(facing, 3));
  front.setAttribute("place", new THREE.BufferAttribute(mesh.front.places, 2));
  front.setIndex(new THREE.BufferAttribute(mesh.front.triangles, 1));
  const wall = new THREE.BufferGeometry();
  wall.setAttribute("position", new THREE.BufferAttribute(mesh.wall.points, 3));
  wall.setAttribute("normal", new THREE.BufferAttribute(mesh.wall.normals, 3));

  const map = new THREE.DataTexture(
    mesh.map.data,
    mesh.map.width,
    mesh.map.height,
    THREE.RGBAFormat,
    THREE.HalfFloatType,
  );
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  let cover: THREE.Texture | undefined;
  if (shape.cover) {
    cover = new THREE.CanvasTexture(shape.cover);
    cover.colorSpace = THREE.SRGBColorSpace;
    cover.anisotropy = anisotropy;
    const { x, y, width, height } = shape.coverBox ?? { x: 0, y: 0, width: shape.width, height: shape.height };
    const over = (points: Float32Array, size: number) => {
      const places = new Float32Array((points.length / size) * 2);
      for (let i = 0; i < places.length / 2; i++) {
        places[2 * i] = (points[size * i] * mesh.unit - x) / width + 0.5;
        places[2 * i + 1] = (points[size * i + 1] * mesh.unit - y) / height + 0.5;
      }
      return new THREE.BufferAttribute(places, 2);
    };
    front.setAttribute("uv", over(mesh.front.points, 3));
    wall.setAttribute("uv", over(mesh.wall.inside, 2));
  }
  const dispose = () => {
    for (const each of [front, wall, map, cover]) each?.dispose();
  };
  return { mesh, shape, front, wall, map, cover, cut: "", dispose };
}

// Stands the front's points where a bevel this wide has them.
function cutFront(solid: Solid, wide: number, edge: ExtrusionEdge): void {
  const cut = `${wide} ${edge}`;
  if (solid.cut === cut) return;
  solid.cut = cut;
  const position = solid.front.getAttribute("position") as THREE.BufferAttribute;
  const points = position.array as Float32Array;
  solid.mesh.front.distances.forEach((d, i) => {
    const down = d >= wide ? 0 : edge === "round" ? wide - Math.sqrt(2 * wide * d - d * d) : wide - d;
    points[3 * i + 2] = -down;
  });
  position.needsUpdate = true;
}

export function createSolidBody(): SolidBody {
  const map = { value: null as THREE.Texture | null };
  // How wide the bevel is, then 1 for a round one.
  const bevel = { value: new THREE.Vector2() };
  // A bevel's own color, then 1 where it has one.
  const frontRim = { value: new THREE.Vector4() };
  const backRim = { value: new THREE.Vector4() };

  function surface(unlit: boolean, rim?: typeof frontRim) {
    // A basic material skips light but still takes the camera's tone curve
    // unless opted out. Both materials need the same bevel color at the edge.
    const material = unlit ? new THREE.MeshBasicMaterial({ toneMapped: false }) : new THREE.MeshStandardMaterial();
    if (!rim) return material;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { solidMap: map, solidBevel: bevel, solidRim: rim });
      shader.vertexShader = `attribute vec2 place;\nvarying vec2 onMap;\n${shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nonMap = place;",
      )}`;
      shader.fragmentShader = `uniform sampler2D solidMap;\nuniform vec2 solidBevel;\nuniform vec4 solidRim;\nuniform mat3 normalMatrix;\nvarying vec2 onMap;\n${shader.fragmentShader
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          vec3 outline = texture2D(solidMap, onMap).xyz;
          float inward = max(outline.z, 0.0);
          float blur = max(fwidth(inward), 1e-4) * 0.75;
          float past = solidBevel.x <= 0.0 ? 1.0 : smoothstep(solidBevel.x - blur, solidBevel.x + blur, inward);
          // Blended about as the picture's other edges are, after their light
          // is encoded: as light, red beside blue leaves a bright seam.
          vec3 blended = mix(sqrt(diffuseColor.rgb), sqrt(solidRim.rgb), solidRim.a * (1.0 - past));
          diffuseColor.rgb = blended * blended;`,
        )
        .replace(
          "#include <normal_fragment_begin>",
          `#include <normal_fragment_begin>
          float lean = solidBevel.x <= 0.0 ? 0.0
            : solidBevel.y > 0.5 ? clamp(1.0 - inward / solidBevel.x, 0.0, 1.0)
            : 0.70710678 * (1.0 - past);
          vec2 outward = length(outline.xy) > 1e-3 ? normalize(outline.xy) : vec2(0.0);
          normal = normalize(normalMatrix * vec3(outward * lean, sqrt(1.0 - lean * lean)));
          nonPerturbedNormal = normal;`,
        )}`;
    };
    return material;
  }

  const materials = (unlit: boolean) => ({
    front: surface(unlit, frontRim),
    back: surface(unlit, backRim),
    wall: surface(unlit),
  });
  const lit = materials(false);
  const unlit = materials(true);
  const meshes = {
    front: new THREE.Mesh(undefined, lit.front),
    back: new THREE.Mesh(undefined, lit.back),
    wall: new THREE.Mesh(undefined, lit.wall),
  };
  const about = new THREE.Group();
  const holder = new THREE.Group();
  holder.add(about);
  for (const mesh of Object.values(meshes)) {
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    about.add(mesh);
  }

  return {
    holder,
    take(solid, form) {
      const { mesh, shape, cover } = solid;
      // A layer being stretched shows the shape it had, stretched, till the new
      // one is made.
      const [across, down] = [form.flat.width / shape.width, form.flat.height / shape.height];
      const pixels = Math.sqrt(across * down) * mesh.unit;
      const half = form.depth / 2;
      const wide = Math.max(0, Math.min(form.bevel, half - LEAST_WALL, WIDEST_BEVEL * pixels));
      cutFront(solid, wide / pixels, form.edge);
      map.value = solid.map;
      bevel.value.set(wide / pixels, form.edge === "round" ? 1 : 0);
      const paint = (rim: typeof frontRim, own: string | undefined) => {
        const { r, g, b } = new THREE.Color(own ?? 0);
        rim.value.set(r, g, b, own ? 1 : 0);
      };
      paint(frontRim, form.bevelColor);
      paint(backRim, form.bevelColor ?? form.depthColor);

      const outermost = mesh.hull.map(({ x, y }) => ({ x: x * mesh.unit * across, y: y * mesh.unit * down }));
      const radius = Math.max(0, ...outermost.map(({ x, y }) => Math.hypot(x, y))) || 1;
      const reach = Math.hypot(radius, form.depth);
      about.scale.set((mesh.unit * across) / reach, (mesh.unit * down) / reach, pixels / reach);
      meshes.front.geometry = meshes.back.geometry = solid.front;
      meshes.wall.geometry = solid.wall;
      meshes.back.position.z = -form.depth / pixels;
      meshes.back.scale.z = -1;
      meshes.wall.position.z = -half / pixels;
      meshes.wall.scale.z = (half - wide) / pixels;

      for (const part of ["front", "back", "wall"] as const) {
        const material = (form.unlit ? unlit : lit)[part];
        meshes[part].material = material;
        const own = part === "wall" ? form.depthColor : undefined;
        const next = own === undefined ? (cover ?? null) : null;
        if (!!material.map !== !!next) material.needsUpdate = true;
        material.map = next;
        material.color.set(own ?? (cover ? "#ffffff" : form.color));
        if (material instanceof THREE.MeshStandardMaterial) material.roughness = 0.92 - 0.84 * (form.shine / 100);
      }
      return { reach, radius, hull: outermost.map(({ x, y }) => ({ x: x / reach, y: y / reach })) };
    },
    dispose() {
      for (const material of [...Object.values(lit), ...Object.values(unlit)]) material.dispose();
    },
  };
}
