import * as THREE from "three";
import type { ObjectLight, ObjectSetup } from "../../src/protocol/canvasObject.ts";
import { makeLightRoom } from "./lightRoom.ts";

// Each cube face holds the sharp reflection first, down to the diffuse one.
const SIDES = [256, 128, 64, 32, 16, 8];
const PIXELS = 6 * SIDES.reduce((n, side) => n + side * side, 0);

async function loadMap(setup: ObjectSetup): Promise<THREE.Texture> {
  const response = await fetch(new URL(`./lighting/${setup}.bin`, import.meta.url));
  if (!response.ok || !response.body) throw new Error("Missing light map");
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  const deltas = new Uint16Array(await new Response(stream).arrayBuffer());
  if (deltas.length !== PIXELS * 3) throw new Error("Invalid light map");

  // The deltas are of half-float bits, in three planes: green, red minus
  // green and blue minus green. The room is opaque (0x3c00 is 1).
  const rgba = new Uint16Array(4 * PIXELS);
  let green = 0;
  let red = 0;
  let blue = 0;
  for (let i = 0; i < PIXELS; i++) {
    green = (green + deltas[i]) & 0xffff;
    red = (red + deltas[i + PIXELS]) & 0xffff;
    blue = (blue + deltas[i + PIXELS * 2]) & 0xffff;
    rgba[i * 4] = red + green;
    rgba[i * 4 + 1] = green;
    rgba[i * 4 + 2] = blue + green;
    rgba[i * 4 + 3] = 0x3c00;
  }

  let offset = 0;
  const faces = Array.from({ length: 6 }, () => {
    const mipmaps = SIDES.map((side) => {
      const data = rgba.subarray(offset, offset + 4 * side * side);
      offset += data.length;
      return { width: side, height: side, data };
    });
    return { width: SIDES[0], height: SIDES[0], mipmaps };
  });
  // This cube layout includes the base level in each face's mip chain.
  // The maps came from a render target, so Three must neither flip X
  // nor filter the reflections a second time.
  const texture = new THREE.CompressedCubeTexture(faces, undefined, THREE.HalfFloatType);
  texture.isRenderTargetTexture = true;
  texture.isPMREMTexture = true;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  // Keep the mip dimensions for shader selection, but release the 4 MiB
  // CPU copy after upload. A lost context gets a new stage and new maps.
  texture.onUpdate = () => {
    for (const face of faces) for (const level of face.mipmaps) level.data = new Uint16Array(0);
    texture.onUpdate = null;
  };
  texture.needsUpdate = true;
  return texture;
}

interface Room {
  texture: THREE.Texture;
  dispose(): void;
}

// A fill-color drag can make a different room on every frame.
const ROOMS = 8;
const nameOf = ({ setup, fillColor }: ObjectLight) => (fillColor ? `${setup} ${fillColor}` : setup);

export function createLightMaps(renderer: THREE.WebGLRenderer) {
  let generator: THREE.PMREMGenerator | undefined;
  const rooms = new Map<string, Room>();
  const loading = new Map<ObjectSetup, Promise<void>>();
  const unavailable = new Set<ObjectSetup>();
  let disposed = false;

  function keep(name: string, room: Room) {
    rooms.delete(name);
    rooms.set(name, room);
    if (rooms.size > ROOMS) {
      const [[oldest, unused]] = rooms;
      unused.dispose();
      rooms.delete(oldest);
    }
  }

  function lightReady(light: ObjectLight): boolean {
    return !!light.fillColor || rooms.has(light.setup) || unavailable.has(light.setup);
  }

  async function read(setup: ObjectSetup): Promise<void> {
    const texture = await loadMap(setup).catch(() => undefined);
    loading.delete(setup);
    // If the asset is missing, generate the room on first use, like a custom fill.
    if (!texture) unavailable.add(setup);
    else if (disposed || rooms.has(setup)) texture.dispose();
    else keep(setup, { texture, dispose: () => texture.dispose() });
  }

  return {
    lightReady,
    async prepareLight(light: ObjectLight): Promise<void> {
      if (lightReady(light)) return;
      const { setup } = light;
      const pending = loading.get(setup) ?? read(setup);
      loading.set(setup, pending);
      await pending;
    },
    environmentOf(light: ObjectLight): THREE.Texture {
      const name = nameOf(light);
      let room = rooms.get(name);
      if (!room) {
        generator ??= new THREE.PMREMGenerator(renderer);
        room = makeLightRoom(generator, light.setup, light.fillColor);
      }
      keep(name, room);
      return room.texture;
    },
    dispose() {
      disposed = true;
      for (const room of rooms.values()) room.dispose();
      rooms.clear();
      generator?.dispose();
    },
  };
}
