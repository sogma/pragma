// Draws a canvas's 3D objects, and its texts and images made solid, live while
// one is changed and once more for the picture the canvas keeps. It holds the
// window's one WebGL context for them, since a browser drops the oldest of
// many. Only an edit or a view finer than the saved picture needs it.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EXTRUSION_LIMITS, type SnapshotBox, snapshotBox, snapshotPixels } from "../../src/protocol/canvasExtrusion.ts";
import type { GroundShadow, ObjectLight, ObjectView } from "../../src/protocol/canvasObject.ts";
import { createLightMaps } from "./lightMaps.ts";
import { LIGHT_SETUPS } from "./lightSetups.ts";
import { checkModel, MAX_TEXTURE_PIXELS, UnreadableModel } from "./modelFile.ts";
import { createSolid, createSolidBody, type Solid, type SolidForm, type SolidShape } from "./solidBody.ts";

/** What one object is drawn from, its model aside. */
export interface ObjectLook {
  view: ObjectView;
  light: ObjectLight;
  unlit?: boolean;
  /** Signed percent on a model, with zero keeping the file's finish. */
  shine?: number;
  groundShadow?: GroundShadow;
  /** The layer's turn on the canvas, which its light doesn't follow. */
  rotation?: number;
}

/** What a text or an image made solid is drawn from, its shape aside. */
export type SolidLook = ObjectLook & SolidForm;

/** A model that is ready to draw. */
export interface ObjectModel {
  dispose(): void;
}

/** A layer's shape that is ready to draw solid. */
export interface SolidModel {
  dispose(): void;
}

/** The part of a saved picture to draw more finely, in its own coordinates. */
export interface ObjectRegion {
  box: { width: number; height: number };
  x: number;
  y: number;
  width: number;
  height: number;
  across: number;
  down: number;
}

export interface ObjectStage {
  /** Load the setup alongside its model, before the first synchronous frame. */
  prepareLight(light: ObjectLight): Promise<void>;
  lightReady(light: ObjectLight): boolean;
  /** Rejects with a sentence that names the file when it can't be opened. */
  load(bytes: ArrayBuffer, name: string): Promise<ObjectModel>;
  /** Draws into `target`, `side` pixels a side, in this frame. */
  draw(target: HTMLCanvasElement, model: ObjectModel, look: ObjectLook, side: number): void;
  /** A PNG of the object, `side` pixels a side. */
  picture(model: ObjectModel, look: ObjectLook, side: number): Promise<Blob>;
  /** Throws a `TooDetailed` for a shape with too much in it. */
  solid(shape: SolidShape): SolidModel;
  /** Draws a solid into `target` in this frame, with this many pixels to one
   * of the canvas's where that isn't too many, and answers the box the drawing
   * takes, from the corner of its flat layer. */
  drawSolid(target: HTMLCanvasElement, solid: SolidModel, look: SolidLook, scale: number): SnapshotBox;
  /** A PNG of the solid, no larger than what it shows, and the box it takes. */
  pictureSolid(solid: SolidModel, look: SolidLook): Promise<{ blob: Blob; box: SnapshotBox }>;
  detail(
    subject: { model: ObjectModel; look: ObjectLook } | { solid: SolidModel; look: SolidLook },
    region: ObjectRegion,
  ): HTMLCanvasElement;
  /** Gives back the memory a drawing took, keeping the models. */
  rest(): void;
  /** Whether the browser took the context away, which ends this stage. */
  lost(): boolean;
  dispose(): void;
}

// The camera's room around the sphere the model fits in, as a share of it.
const SPARE = 1.06;
// Half the side of the square a solid is drawn in, in reaches of it: a turn, a
// near corner and most of a ground shadow stay within. A wide lens stands so
// close that a corner turned to it needs more: this much of how far out it is
// seen.
const ROOM = 1.5;
const NEAR_ROOM = 1.28;
// The most pixels a side while the view changes with every pointer move.
const LIVE_SIDE = 3072;
// The side of the small drawing that tells how far a solid's ground shadow
// goes.
const PROBE = 512;
const DEGREES = Math.PI / 180;
// How far in from the box's edge a ground shadow fades out, as a share of it.
const FADE = 0.07;
// How soft the shadows on the object itself are. They keep to this whatever
// the ground shadow's softness is, so switching that one off changes only it.
const OWN_SOFTNESS = 40;
const KEY_POWER = 3.2;
// How high the key light stands at the least: from beneath the ground it would
// light the object through it.
const LOWEST_KEY = 0.12;
// The ground and the objects are drawn apart, each on a layer of its own. The
// light and its shadows see both.
const GROUND = 0;
const OBJECTS = 1;
// How many upright strips a model's outline is kept in: enough that the ground
// it finds is off by less than the gap left under the object.
const STRIPS = 2048;

interface Placed extends ObjectModel {
  /** Holds the model, its middle at the origin and its reach 1. */
  holder(unlit?: boolean, shine?: number): THREE.Group;
  /** The height of its lowest point as it leans `roll` radians. */
  floor(roll: number): number;
}

type Primitive = THREE.Mesh | THREE.Line | THREE.Points;
const isPrimitive = (each: THREE.Object3D): each is Primitive =>
  each instanceof THREE.Mesh || each instanceof THREE.Line || each instanceof THREE.Points;

// Layers can share a model and meshes can share a material. Keep both
// appearances on first use, borrowing textures from the originals.
function modelMaterials(model: THREE.Object3D) {
  const copies = new Map<THREE.Material, THREE.Material>();
  const parts: { mesh: Primitive; lit: Primitive["material"]; unlit: Primitive["material"] }[] = [];
  let showingPlain = false;

  // Apply the scale and offset after sampling the texture. Changing only
  // the material's roughness would leave a black texel glossy even at -100.
  const finish = { value: new THREE.Vector2(1, 0) };
  const adjust: THREE.Material["onBeforeCompile"] = (shader) => {
    shader.uniforms.modelFinish = finish;
    shader.fragmentShader = `uniform vec2 modelFinish;\n${shader.fragmentShader.replace(
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
      roughnessFactor = roughnessFactor * modelFinish.x + modelFinish.y;`,
    )}`;
  };
  model.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    for (const material of [mesh.material].flat())
      if (material instanceof THREE.MeshStandardMaterial) material.onBeforeCompile = adjust;
  });

  function plain(source: THREE.Material) {
    const known = copies.get(source);
    if (known) return known;
    // The loader gives lines, points and unlit meshes basic materials.
    // For a lit mesh keep its base color and all the common alpha and
    // drawing settings, leaving out maps that describe its lighting.
    let material: THREE.Material;
    if (source instanceof THREE.MeshStandardMaterial) {
      material = new THREE.MeshBasicMaterial({ color: source.color, map: source.map, alphaMap: source.alphaMap });
      THREE.Material.prototype.copy.call(material, source);
    } else material = source.clone();
    material.toneMapped = false;
    copies.set(source, material);
    return material;
  }

  function show(unlit = false, shine = 0) {
    finish.value.set(1 - Math.abs(shine) / 100, Math.max(0, -shine) / 100);
    if (showingPlain === unlit) return;
    if (!parts.length) {
      model.traverse((mesh) => {
        if (!isPrimitive(mesh)) return;
        const lit = mesh.material;
        parts.push({ mesh, lit, unlit: Array.isArray(lit) ? lit.map(plain) : plain(lit) });
      });
    }
    for (const part of parts) part.mesh.material = unlit ? part.unlit : part.lit;
    showingPlain = unlit;
  }

  return {
    show,
    dispose() {
      // Only the original materials hold every texture that needs freeing.
      show(false);
      for (const material of copies.values()) material.dispose();
      disposeOf(model);
    },
  };
}

// The lowest and the highest point in each upright strip of a model seen from
// the front. One of these is its lowest however it leans, so a drag never goes
// through every vertex again to find the ground.
function outlineOf({ min, max }: THREE.Box3) {
  const lowest = Array.from({ length: STRIPS }, () => ({ x: 0, y: Number.POSITIVE_INFINITY }));
  const highest = Array.from({ length: STRIPS }, () => ({ x: 0, y: Number.NEGATIVE_INFINITY }));
  const across = STRIPS / (max.x - min.x || 1);
  return {
    add({ x, y }: { x: number; y: number }): void {
      const strip = Math.max(0, Math.min(STRIPS - 1, Math.floor((x - min.x) * across)));
      if (y < lowest[strip].y) Object.assign(lowest[strip], { x, y });
      if (y > highest[strip].y) Object.assign(highest[strip], { x, y });
    },
    /** The points held, from `middle` and `scale` times as far. */
    points: (middle: THREE.Vector3, scale: number) =>
      [...lowest, ...highest]
        .filter(({ y }) => Number.isFinite(y))
        .map(({ x, y }) => ({ x: (x - middle.x) * scale, y: (y - middle.y) * scale })),
  };
}

// The model turned about its middle, scaled so nothing in it reaches further
// than 1: no turn takes it out of its box.
function place(model: THREE.Object3D): Placed | undefined {
  const box = new THREE.Box3().setFromObject(model, true);
  if (box.isEmpty()) return undefined;
  const middle = box.getCenter(new THREE.Vector3());
  const corner = new THREE.Vector3();
  const outline = outlineOf(box);
  let reach = 0;
  model.traverse((each) => {
    if (!(each instanceof THREE.Mesh)) return;
    each.castShadow = each.receiveShadow = true;
    const instances = each instanceof THREE.InstancedMesh ? each.count : 0;
    const positions = each.geometry.getAttribute("position");
    if (!positions || instances) {
      // A box's corners stand in for vertices that are drawn many times.
      const own = new THREE.Box3().setFromObject(each);
      reach = Math.max(reach, own.getCenter(corner).distanceTo(middle) + own.getSize(corner).length() / 2);
      for (const x of [own.min.x, own.max.x]) for (const y of [own.min.y, own.max.y]) outline.add({ x, y });
      return;
    }
    for (let at = 0; at < positions.count; at++) {
      each.getVertexPosition(at, corner).applyMatrix4(each.matrixWorld);
      outline.add(corner);
      reach = Math.max(reach, corner.distanceToSquared(middle) ** 0.5);
    }
  });
  if (!(reach > 0) || !Number.isFinite(reach)) return undefined;
  model.traverse((each) => each.layers.set(OBJECTS));
  model.position.sub(middle);
  const holder = new THREE.Group();
  holder.scale.setScalar(1 / reach);
  holder.add(model);
  const points = outline.points(middle, 1 / reach);
  const materials = modelMaterials(model);
  return {
    holder(unlit, shine) {
      materials.show(unlit, shine);
      return holder;
    },
    floor(roll) {
      const [cos, sin] = [Math.cos(roll), Math.sin(roll)];
      return points.reduce((low, { x, y }) => Math.min(low, y * cos - x * sin), Number.POSITIVE_INFINITY);
    },
    dispose: materials.dispose,
  };
}

function texturesOf(model: THREE.Object3D): Set<THREE.Texture> {
  const textures = new Set<THREE.Texture>();
  model.traverse((each) => {
    if (!isPrimitive(each)) return;
    for (const material of [each.material].flat())
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
  });
  return textures;
}

function disposeOf(model: THREE.Object3D): void {
  for (const texture of texturesOf(model)) {
    texture.dispose();
    if (texture.image instanceof ImageBitmap) texture.image.close();
  }
  const materials = new Set<THREE.Material>();
  model.traverse((each) => {
    if (!isPrimitive(each)) return;
    each.geometry.dispose();
    for (const material of [each.material].flat()) materials.add(material);
  });
  for (const material of materials) material.dispose();
}

/** Where the camera stands before something with a reach of 1. */
interface Sight {
  view: ObjectView;
  /** Half the height it sees at a distance of 1. */
  half: number;
  distance: number;
  /** A solid's shape in the holder shared by all solids. */
  shape?: string;
}

/** A part of the square the camera sees, `side` units a side, from its top left
 * corner, and the pixels it is drawn on. */
type Part = Record<"side" | "x" | "y" | "width" | "height" | "across" | "down", number>;

/** A picture is drawn in tiles `tileSide` wide, so what the graphics card
 * holds doesn't grow with it. */
export function createObjectStage({
  tileSide = 2048,
  onLoss,
}: {
  tileSide?: number;
  onLoss?(): void;
} = {}): ObjectStage {
  const canvas = document.createElement("canvas");
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(1);
  // A new canvas is 300 by 150, wide enough to pass for a square that fits.
  renderer.setSize(1, 1, false);
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;
  // The film-like curves wash a model's colors out.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap;
  let lost = false;
  canvas.addEventListener("webglcontextlost", () => {
    lost = true;
    onLoss?.();
  });
  const tile = Math.min(tileSide, renderer.capabilities.maxTextureSize);

  const lights = createLightMaps(renderer);
  const scene = new THREE.Scene();
  const key = new THREE.DirectionalLight();
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.blurSamples = 16;
  key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 0.1, far: 12 });
  key.shadow.camera.layers.enableAll();
  scene.add(key, key.target);
  // Variance shadows include the ground itself while it is visible. Even at
  // equal softness its map would shade the object differently.
  key.shadow.autoUpdate = false;
  const ownMap = key.shadow;
  const groundMap = ownMap.clone();
  let casting = "";

  // Where the drawing's lower left corner lies in the square, and a pixel's size
  // there, as shares of its side: a low light's shadow runs past the square, and
  // fades out at its edge. Fading the whole drawing would take a wide model's
  // corners too.
  const square = { value: new THREE.Vector4() };
  const shade = new THREE.ShadowMaterial();
  shade.onBeforeCompile = (shader) => {
    shader.uniforms.square = square;
    shader.fragmentShader = `uniform vec4 square;\n${shader.fragmentShader.replace(
      "#include <fog_fragment>",
      `vec2 at = square.xy + gl_FragCoord.xy * square.zw;
      vec2 edge = smoothstep(vec2(0.0), vec2(${FADE}), at) * smoothstep(vec2(0.0), vec2(${FADE}), 1.0 - at);
      gl_FragColor.a *= edge.x * edge.y;`,
    )}`;
  };
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), shade);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const camera = new THREE.PerspectiveCamera();

  const rollOf = ({ roll = 0 }: ObjectView) => roll * DEGREES;

  // The light is set as seen on the canvas, so it holds still while the
  // object, its camera or its layer turns.
  function light({ light, view, rotation = 0, unlit }: ObjectLook): void {
    // An unlit object still casts a ground shadow. Skip only the shadow map
    // for light falling on the object itself.
    key.layers.set(GROUND);
    if (!unlit) key.layers.enable(OBJECTS);
    scene.environment = unlit ? null : lights.environmentOf(light);
    scene.environmentIntensity = light.fill / 100;
    key.color.set(light.keyColor ?? LIGHT_SETUPS[light.setup].key);
    key.intensity = (light.key / 100) * KEY_POWER;
    const [right, up] = [light.right * DEGREES, light.up * DEGREES];
    const from = new THREE.Vector3(Math.sin(right) * Math.cos(up), Math.sin(up), Math.cos(right) * Math.cos(up))
      .applyAxisAngle(new THREE.Vector3(0, 0, 1), rotation * DEGREES)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), -view.tilt * DEGREES);
    from.y = Math.max(from.y, LOWEST_KEY);
    key.position.copy(from.normalize().multiplyScalar(6));
  }

  // The lens is in millimeters on a frame 24 mm high.
  const distanceOf = ({ lens }: ObjectView) => SPARE / Math.sin(Math.atan(12 / lens));

  function look(holder: THREE.Group, { view, half, distance }: Sight): void {
    // It leans first and turns after, so a turn is always about an upright axis.
    holder.rotation.set(0, view.turn * DEGREES, -rollOf(view), "XYZ");
    const tilt = view.tilt * DEGREES;
    camera.fov = (2 * Math.atan(half)) / DEGREES;
    camera.near = distance / 20;
    camera.far = distance + 20;
    camera.position.set(0, Math.sin(tilt) * distance, Math.cos(tilt) * distance);
    // Looking straight down or up, the top of the picture is the object's back.
    camera.up.set(0, Math.cos(tilt), -Math.sin(tilt));
    camera.lookAt(0, 0, 0);
  }

  // One part of the square, or with `only` one layer of it, drawn in the
  // drawing's lower left corner. The ground goes first and the object over it:
  // the object stands on it, so none of it is behind.
  function drawPart(floor: number, { groundShadow, view }: ObjectLook, part: Part, only?: number): void {
    const { side, x, y, width, height, across, down } = part;
    camera.setViewOffset(side, side, x, y, width, height);
    square.value.set(x / side, (side - y - height) / side, width / across / side, height / down / side);
    renderer.setViewport(0, 0, across, down);
    renderer.clear();
    const pass = (layer: number, softness: number) => {
      ground.visible = layer === GROUND;
      key.shadow = ground.visible ? groundMap : ownMap;
      const radius = 1 + (softness / 100) * 14;
      if (key.shadow.radius !== radius) {
        key.shadow.radius = radius;
        key.shadow.needsUpdate = true;
      }
      camera.layers.set(layer);
      renderer.render(scene, camera);
    };
    if (groundShadow && view.tilt > 0) {
      shade.opacity = groundShadow.amount / 100;
      ground.position.y = floor - 0.002;
      pass(GROUND, groundShadow.softness);
      renderer.clearDepth();
    }
    if (only !== GROUND) pass(OBJECTS, OWN_SOFTNESS);
  }

  function ready(holder: THREE.Group, wanted: ObjectLook, sight: Sight, wide: number): void {
    if (lost) throw new Error("The 3D drawing stopped.");
    // Grown in steps, as each new size is new memory on the graphics card.
    const size = Math.max(wide, Math.min(tile, Math.ceil(wide / 256) * 256));
    if (canvas.width < size) renderer.setSize(size, size, false);
    light(wanted);
    look(holder, sight);
    scene.add(holder);
    // The light sees the same geometry across tiles, the ground probe and
    // zooms. Keep only the last pose, without holding the model open.
    const { x, y, z } = key.position;
    const { turn, roll = 0 } = sight.view;
    const next = [holder.id, sight.shape, turn, roll, x, y, z].join(" ");
    if (casting !== next) {
      ownMap.needsUpdate = groundMap.needsUpdate = true;
      casting = next;
    }
  }

  function show(target: HTMLCanvasElement, across: number, down: number): void {
    if (target.width !== across || target.height !== down) [target.width, target.height] = [across, down];
    const context = target.getContext("2d");
    if (!context) return;
    context.globalCompositeOperation = "copy";
    context.drawImage(canvas, 0, canvas.height - down, across, down, 0, 0, across, down);
  }

  // `whole`, a part of the square, drawn tile by tile.
  function pictured(draw: (part: Part) => void, whole: Part): HTMLCanvasElement {
    const { across, down, width, height } = whole;
    const picture = document.createElement("canvas");
    [picture.width, picture.height] = [across, down];
    const context = picture.getContext("2d");
    if (!context) throw new Error("The picture is too large to draw.");
    const [wide, high] = [width / across, height / down];
    for (let y = 0; y < down; y += tile) {
      for (let x = 0; x < across; x += tile) {
        const [w, h] = [Math.min(tile, across - x), Math.min(tile, down - y)];
        draw({
          side: whole.side,
          ...{ x: whole.x + x * wide, y: whole.y + y * high, width: w * wide, height: h * high, across: w, down: h },
        });
        context.drawImage(canvas, 0, canvas.height - h, w, h, x, y, w, h);
      }
    }
    return picture;
  }

  async function pngOf(picture: HTMLCanvasElement): Promise<Blob> {
    if (lost) throw new Error("The 3D drawing stopped.");
    const made = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, "image/png"));
    picture.width = picture.height = 0;
    if (!made) throw new Error("The picture couldn't be made.");
    return made;
  }

  function standModel(model: ObjectModel, { view, unlit, shine }: ObjectLook) {
    const placed = model as Placed;
    return {
      holder: placed.holder(unlit, shine),
      floor: placed.floor(rollOf(view)),
      sight: { view, half: 12 / view.lens, distance: distanceOf(view) },
    };
  }

  const boxed = (side: number): Part => ({ side, x: 0, y: 0, width: side, height: side, across: side, down: side });

  const body = createSolidBody();
  body.holder.traverse((each) => each.layers.set(OBJECTS));

  function stand(solid: Solid, wanted: SolidLook) {
    const { reach, radius, hull } = body.take(solid, wanted);
    const { view, depth } = wanted;
    const shape = [solid.front.id, solid.cut, wanted.flat.width, wanted.flat.height, depth].join(" ");
    // Keep the camera a fixed number of canvas pixels from the front as depth
    // changes. From behind, allow for the full travel of the back toward it.
    const toward = Math.max(0, -Math.cos(view.turn * DEGREES) * Math.cos(view.tilt * DEGREES));
    const maxZ = (radius + toward * EXTRUSION_LIMITS.depth.max) / reach;
    const distance = distanceOf(view) * maxZ;
    // The unit sphere projects widest at z = 1 / distance. A long solid
    // can put the camera inside that sphere, so stop at the nearest slice
    // the solid can reach.
    const z = Math.min(1 / distance, maxZ);
    const room = Math.max(ROOM, (NEAR_ROOM * Math.sqrt(1 - z ** 2)) / (1 - z / distance));
    const [cos, sin] = [Math.cos(rollOf(view)), Math.sin(rollOf(view))];
    return {
      sight: { view, half: room / distance, distance, shape },
      floor: Math.min(0, ...hull.map(({ x, y }) => y * cos - x * sin)),
      half: room * reach,
      corners: hull.flatMap(({ x, y }) => [new THREE.Vector3(x, y, 0), new THREE.Vector3(x, y, -depth / reach)]),
    };
  }

  // The part of the square, `half` canvas pixels to a side of its middle, that
  // lies in the solid's box.
  function partOf(half: number, { width, height }: SnapshotBox, scale: number): Part {
    return {
      side: 2 * half,
      ...{ x: half - width / 2, y: half - height / 2, width, height },
      ...{ across: Math.max(1, Math.round(width * scale)), down: Math.max(1, Math.round(height * scale)) },
    };
  }

  // How far a solid and its ground shadow reach from the middle of the square,
  // in shares of its half side.
  function extentOf(corners: readonly THREE.Vector3[], floor: number, wanted: SolidLook) {
    camera.clearViewOffset();
    camera.updateMatrixWorld();
    body.holder.updateMatrixWorld();
    const seen = corners.map((corner) => corner.applyMatrix4(body.holder.matrixWorld).project(camera));
    let across = Math.max(0, ...seen.map(({ x }) => Math.abs(x)));
    let down = Math.max(0, ...seen.map(({ y }) => Math.abs(y)));
    if (wanted.groundShadow && wanted.view.tilt > 0) {
      drawPart(floor, wanted, boxed(PROBE), GROUND);
      const probe = document.createElement("canvas");
      const context = probe.getContext("2d", { willReadFrequently: true });
      show(probe, PROBE, PROBE);
      const pixels = context?.getImageData(0, 0, PROBE, PROBE).data ?? [];
      for (let at = 3; at < pixels.length; at += 4) {
        if (!pixels[at]) continue;
        const [x, y] = [(at >> 2) % PROBE, Math.floor((at >> 2) / PROBE)];
        // One pixel more: the probe may have stepped over the shadow's last.
        across = Math.max(across, (Math.abs(x + 0.5 - PROBE / 2) + 1.5) / (PROBE / 2));
        down = Math.max(down, (Math.abs(y + 0.5 - PROBE / 2) + 1.5) / (PROBE / 2));
      }
    }
    return { across: Math.min(1, across), down: Math.min(1, down) };
  }

  return {
    prepareLight: lights.prepareLight,
    lightReady: lights.lightReady,
    async load(bytes, name) {
      const { textures } = checkModel(bytes, name);
      const manager = new THREE.LoadingManager();
      // The file names nothing outside itself by now. This holds should the
      // check miss one: a texture in the file's own bytes is a `blob:` address
      // the loader makes, and anything else loads as empty.
      manager.setURLModifier((url) => (/^(?:data|blob):/i.test(url) ? url : "data:,"));
      const unread = () => new UnreadableModel(`“${name}” can't be read as a 3D model.`);
      const loaded = await new GLTFLoader(manager).parseAsync(bytes, "").catch(() => {
        throw unread();
      });
      // The loader draws a model whose texture failed in plain white, and says
      // so nowhere, so each one the file names is asked for.
      const read = await Promise.all(
        Array.from({ length: textures }, (_, at) =>
          (loaded.parser.getDependency("texture", at) as Promise<THREE.Texture | null>).catch(() => null),
        ),
      );
      const refuse = (why: string): never => {
        disposeOf(loaded.scene);
        for (const each of read) each?.dispose();
        throw new UnreadableModel(`“${name}” ${why}`);
      };
      if (read.some((texture) => !texture)) refuse("has a texture that can't be read.");
      const images = new Set(
        [...texturesOf(loaded.scene)].map(({ image }) => image as { width: number; height: number }),
      );
      const pixels = [...images].reduce((sum, { width, height }) => sum + width * height, 0);
      if (pixels > MAX_TEXTURE_PIXELS)
        refuse(
          `has ${Math.round(pixels / 1e6)} megapixels of textures. Pragma opens up to ${MAX_TEXTURE_PIXELS / 1e6}.`,
        );
      // The file's own lights would add to the canvas's. One may hold meshes,
      // so it is put out rather than taken away.
      loaded.scene.traverse((each) => {
        if (each instanceof THREE.Light) each.intensity = 0;
      });
      loaded.scene.updateMatrixWorld(true);
      const model = place(loaded.scene);
      if (!model) return refuse("holds no 3D shape to draw.");
      return model;
    },
    draw(target, model, wanted, side) {
      side = Math.min(side, LIVE_SIDE);
      const { holder, floor, sight } = standModel(model, wanted);
      ready(holder, wanted, sight, side);
      drawPart(floor, wanted, boxed(side));
      show(target, side, side);
      holder.removeFromParent();
    },
    async picture(model, wanted, side) {
      const { holder, floor, sight } = standModel(model, wanted);
      ready(holder, wanted, sight, Math.min(side, tile));
      const drawn = pictured((part) => drawPart(floor, wanted, part), boxed(side));
      holder.removeFromParent();
      return pngOf(drawn);
    },
    solid(shape) {
      return createSolid(shape, renderer.capabilities.getMaxAnisotropy());
    },
    drawSolid(target, solid, wanted, scale) {
      const { sight, floor, half } = stand(solid as Solid, wanted);
      const box = snapshotBox(wanted.flat, { across: half, down: half });
      const part = partOf(half, box, Math.min(scale, LIVE_SIDE / Math.max(box.width, box.height)));
      ready(body.holder, wanted, sight, Math.max(part.across, part.down));
      drawPart(floor, wanted, part);
      show(target, part.across, part.down);
      body.holder.removeFromParent();
      return box;
    },
    async pictureSolid(solid, wanted) {
      const { sight, floor, half, corners } = stand(solid as Solid, wanted);
      ready(body.holder, wanted, sight, Math.min(PROBE, tile));
      const extent = extentOf(corners, floor, wanted);
      // One pixel more, for the soft edge around what is drawn.
      const box = snapshotBox(wanted.flat, { across: extent.across * half + 1, down: extent.down * half + 1 });
      const pixels = snapshotPixels(box);
      const part = { ...partOf(half, box, 1), across: pixels.width, down: pixels.height };
      ready(body.holder, wanted, sight, Math.min(tile, Math.max(part.across, part.down)));
      const drawn = pictured((each) => drawPart(floor, wanted, each), part);
      body.holder.removeFromParent();
      return { blob: await pngOf(drawn), box };
    },
    detail(subject, { box, ...region }) {
      const wanted = subject.look;
      const { holder, half, floor, sight } =
        "model" in subject
          ? { half: box.width / 2, ...standModel(subject.model, wanted) }
          : { holder: body.holder, ...stand(subject.solid as Solid, subject.look) };
      // The saved box is centered on the camera. Its size, unlike the room
      // for a turn, already accounts for what the ground shadow reaches.
      const part = {
        ...region,
        side: half * 2,
        x: half - box.width / 2 + region.x,
        y: half - box.height / 2 + region.y,
      };
      ready(holder, wanted, sight, Math.min(tile, Math.max(part.across, part.down)));
      try {
        return pictured((each) => drawPart(floor, wanted, each), part);
      } finally {
        holder.removeFromParent();
      }
    },
    rest: () => renderer.setSize(1, 1, false),
    lost: () => lost,
    dispose() {
      lights.dispose();
      shade.dispose();
      body.dispose();
      ground.geometry.dispose();
      groundMap.dispose();
      key.shadow = ownMap;
      key.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
