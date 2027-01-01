// Draws a chain's steps on the GPU. Each picture is kept in 16-bit floats, its
// colors premultiplied and its first row first, and rounded once, onto a card.
// The server draws by the same math, including the blur at transparent edges.
import { rgbOf } from "../../src/protocol/canvasColor.ts";
import type { FilmFrame } from "../../src/protocol/filmPixels.ts";
import { gradingMatrix, gradingTable, LUMA } from "../../src/protocol/gradingPixels.ts";
import type { Lut } from "../../src/protocol/lutFile.ts";
import type { ColorChange } from "../../src/protocol/pictureStack.ts";
import type { Vignette } from "../../src/protocol/vignette.ts";
import { createFilmPasses } from "./filmPasses.ts";
import { createScaler, type PictureDrawer, putOnCard } from "./pictureDrawer.ts";
import { PREVIEW_PIXELS, PREVIEW_SIDE } from "./previewScale.ts";
import { HALVES, program, smoothTexture } from "./webgl.ts";

interface GpuPicture {
  texture: WebGLTexture;
  width: number;
  height: number;
  /** Holds 16-bit floats, as each does but a source, which has bytes. */
  floats: boolean;
}

// A program changing each pixel's straight color while keeping its alpha.
const recolored = (changed: string) => `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
uniform sampler2D source;
out vec4 pixel;
${HALVES}
${changed}
void main() {
  vec4 was = texelFetch(source, ivec2(gl_FragCoord.xy), 0);
  pixel = vec4(0.0);
  if (was.a == 0.0) return;
  vec3 color = clamp(was.rgb / was.a, 0.0, 1.0);
  pixel = vec4(halves(clamp(changed(color), 0.0, 1.0) * was.a), was.a);
}`;

const MATRICES = recolored(`
uniform int count;
uniform vec4 rows[6];
vec3 changed(vec3 color) {
  for (int i = 0; i < count; i++) {
    vec4 from = vec4(color, 1.0);
    color = vec3(dot(rows[3 * i], from), dot(rows[3 * i + 1], from), dot(rows[3 * i + 2], from));
    color = clamp(color, 0.0, 1.0);
  }
  return color;
}`);

const CURVES = recolored(`
uniform sampler2D curves;
vec3 changed(vec3 color) {
  for (int turn = 0; turn < textureSize(curves, 0).y; turn++) {
    vec3 place = color * 255.0;
    ivec3 below = min(ivec3(place), 254);
    for (int i = 0; i < 3; i++) {
      float low = texelFetch(curves, ivec2(below[i], turn), 0)[i];
      float high = texelFetch(curves, ivec2(below[i] + 1, turn), 0)[i];
      color[i] = mix(low, high, place[i] - float(below[i]));
    }
  }
  return color;
}`);

const GRADING = recolored(`
uniform sampler2D tones;
uniform vec3 rotation[3];
uniform float detail;
const vec3 luma = vec3(${LUMA.join(", ")});
float blurredLuma() {
  const float kernel[5] = float[5](1.0, 4.0, 6.0, 4.0, 1.0);
  ivec2 size = textureSize(source, 0);
  vec4 sum = vec4(0.0);
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      ivec2 at = ivec2(gl_FragCoord.xy) + ivec2(x, y);
      if (any(lessThan(at, ivec2(0))) || any(greaterThanEqual(at, size))) continue;
      sum += texelFetch(source, at, 0) * kernel[x + 2] * kernel[y + 2];
    }
  }
  return dot(sum.rgb, luma) / sum.a;
}
vec3 changed(vec3 color) {
  float y = dot(color, luma);
  int low = min(int(y * 255.0), 254);
  vec4 a = texelFetch(tones, ivec2(low, 0), 0);
  vec4 b = texelFetch(tones, ivec2(low + 1, 0), 0);
  vec4 tone = mix(a, b, y * 255.0 - float(low));
  vec3 turned = vec3(dot(rotation[0], color), dot(rotation[1], color), dot(rotation[2], color));
  float local = 0.0;
  if (detail != 0.0) {
    float diff = y - blurredLuma();
    local = detail * 4.0 * y * (1.0 - y) * diff / (1.0 + 25.0 * diff * diff);
  }
  return y + tone.a * (turned - y) + tone.rgb + local;
}`);

// The cube's outermost points are texel centers, half a texel in from its
// edges.
const LUT = recolored(`
uniform sampler3D cube;
uniform vec3 domainMin, domainMax;
vec3 changed(vec3 color) {
  float size = float(textureSize(cube, 0).x);
  vec3 placed = clamp((color - domainMin) / (domainMax - domainMin), 0.0, 1.0);
  return texture(cube, (placed * (size - 1.0) + 0.5) / size).rgb;
}`);

// `shape` holds the amount, the size, the softness and the roundness.
const VIGNETTE = recolored(`
uniform vec4 shape;
uniform vec3 tint;
float far(vec2 squares) { return sqrt((squares.x + squares.y) / 2.0); }
vec3 changed(vec3 color) {
  vec2 size = vec2(textureSize(source, 0));
  vec2 place = (2.0 * gl_FragCoord.xy - size) / size;
  vec2 squares = place * place;
  float distance = far(squares);
  if (shape.w != 0.0) {
    vec2 wide = size / min(size.x, size.y);
    vec2 fourth = squares * squares * squares * squares;
    float other = shape.w > 0.0 ? far(squares * wide * wide) : sqrt(sqrt(far(fourth)));
    distance += (other - distance) * abs(shape.w) / 100.0;
  }
  float start = (shape.y - shape.z / 2.0) / 100.0;
  float t = clamp((distance - start) * 100.0 / shape.z, 0.0, 1.0);
  float share = shape.x / 100.0 * t * t * (3.0 - 2.0 * t);
  return mix(color, tint, share);
}`);

// Averages all that lies under a card's pixel, or a fine grain would show as
// too coarse a one. A smooth sample averages two pixels each way.
const SHOW = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D source;
uniform vec2 card;
out vec4 pixel;
void main() {
  vec2 size = vec2(textureSize(source, 0));
  vec2 scale = size / card;
  vec2 corner = vec2(gl_FragCoord.x - 0.5, card.y - gl_FragCoord.y - 0.5) * scale;
  ivec2 taps = max(ivec2(1), ivec2(ceil(scale / 2.0 - 0.001)));
  vec2 stride = scale / vec2(taps);
  vec4 sum = vec4(0.0);
  for (int y = 0; y < taps.y; y++) {
    for (int x = 0; x < taps.x; x++) sum += texture(source, (corner + (vec2(x, y) + 0.5) * stride) / size);
  }
  pixel = sum / float(taps.x * taps.y);
}`;

// The LUT files whose cubes are kept, 13 MB of video memory for the largest.
const CUBES = 4;

/** Draws on one GPU context, or undefined where the page gets none that can.
 * `reset` hears that the GPU dropped every picture, and that it is back. */
export function createGpuDrawer(reset: () => void): PictureDrawer<GpuPicture> | undefined {
  if (typeof OffscreenCanvas !== "function") return undefined;
  const surface = new OffscreenCanvas(1, 1);
  const context = surface.getContext("webgl2", { antialias: false, depth: false, stencil: false });
  if (!context) return undefined;
  const gl = context;
  const built = build(gl, surface);
  if (!built) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return undefined;
  }
  let drawer: ReturnType<typeof build> = built;
  // Without the default prevented, a lost context never comes back.
  surface.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    drawer = undefined;
    reset();
  });
  surface.addEventListener("webglcontextrestored", () => {
    drawer = build(gl, surface);
    reset();
  });
  const now = () => {
    if (!drawer) throw new Error("The GPU was reset");
    return drawer;
  };
  return {
    most: PREVIEW_PIXELS,
    ready: () => drawer !== undefined && !gl.isContextLost(),
    load: (...given) => now().load(...given),
    change: (...given) => now().change(...given),
    show: (...given) => now().show(...given),
    free: (picture) => drawer?.free(picture),
    rest: () => drawer?.rest(),
    finished() {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      return new Promise((resolve) => {
        const look = () => {
          if (sync && !gl.isContextLost() && gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED) {
            setTimeout(look, 4);
            return;
          }
          gl.deleteSync(sync);
          resolve();
        };
        setTimeout(look);
      });
    },
  };
}

function build(gl: WebGL2RenderingContext, surface: OffscreenCanvas) {
  if (gl.getParameter(gl.MAX_TEXTURE_SIZE) < PREVIEW_SIDE) return undefined;
  const film = createFilmPasses(gl, true);
  const matrices = program(gl, MATRICES, ["source"]);
  const curves = program(gl, CURVES, ["source", "curves"]);
  const grading = program(gl, GRADING, ["source", "tones"]);
  const lookup = program(gl, LUT, ["source", "cube"]);
  const vignette = program(gl, VIGNETTE, ["source"]);
  const show = program(gl, SHOW, ["source"]);
  const target = gl.createFramebuffer();
  if (!film || !matrices || !curves || !grading || !lookup || !vignette || !show || !target) return undefined;
  const samples = smoothTexture(gl);
  // Read a value at a time: a 32-bit float texture has no smooth reading.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const cubes = new Map<Lut, WebGLTexture>();
  const spare: GpuPicture[] = [];
  const scaled = createScaler();
  let filmed: GpuPicture | undefined;

  function bind(texture: WebGLTexture, unit = 0): void {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  function blank(width: number, height: number, floats: boolean): GpuPicture {
    const fits = (each: GpuPicture) => each.width === width && each.height === height && each.floats === floats;
    const at = spare.findIndex(fits);
    if (at >= 0) return spare.splice(at, 1)[0];
    const texture = smoothTexture(gl);
    gl.texStorage2D(gl.TEXTURE_2D, 1, floats ? gl.RGBA16F : gl.RGBA8, width, height);
    return { texture, width, height, floats };
  }

  function cubeOf(lut: Lut): WebGLTexture {
    const known = cubes.get(lut);
    cubes.delete(lut);
    const texture = known ?? gl.createTexture();
    cubes.set(lut, texture);
    if (known) return known;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R] as const) {
      gl.texParameteri(gl.TEXTURE_3D, wrap, gl.CLAMP_TO_EDGE);
    }
    const { size, table } = lut;
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, size, size, size, 0, gl.RGB, gl.FLOAT, table);
    if (cubes.size > CUBES) {
      const [[oldest, spent]] = cubes;
      cubes.delete(oldest);
      gl.deleteTexture(spent);
    }
    return texture;
  }

  // Sets up the program that makes the change, its uniforms and its textures
  // but the picture's own.
  function use(change: Exclude<ColorChange, { film: unknown }>): void {
    if ("matrices" in change) {
      const rows = change.matrices.flatMap((matrix) => matrix.flat());
      gl.useProgram(matrices?.linked ?? null);
      gl.uniform1i(matrices?.location("count") ?? null, change.matrices.length);
      gl.uniform4fv(matrices?.location("rows") ?? null, rows);
    } else if ("curves" in change) {
      const turns = change.curves.length;
      const values = new Float32Array(256 * turns * 4);
      for (const [turn, channels] of change.curves.entries()) {
        for (const [c, channel] of channels.entries()) {
          for (let i = 0; i < 256; i++) values[(turn * 256 + i) * 4 + c] = channel[i] / 255;
        }
      }
      gl.useProgram(curves?.linked ?? null);
      bind(samples, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, turns, 0, gl.RGBA, gl.FLOAT, values);
    } else if ("grading" in change) {
      gl.useProgram(grading?.linked ?? null);
      gl.uniform3fv(grading?.location("rotation") ?? null, gradingMatrix(change.grading).flat());
      gl.uniform1f(grading?.location("detail") ?? null, change.grading.detail / 100);
      bind(samples, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 1, 0, gl.RGBA, gl.FLOAT, gradingTable(change.grading));
    } else if ("lut" in change) {
      const { domainMin, domainMax } = change.lut;
      const cube = cubeOf(change.lut);
      gl.useProgram(lookup?.linked ?? null);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, cube);
      gl.uniform3fv(lookup?.location("domainMin") ?? null, domainMin);
      gl.uniform3fv(lookup?.location("domainMax") ?? null, domainMax);
    } else {
      const { color, amount, size, softness, roundness = 0 }: Vignette = change.vignette;
      const [r, g, b] = rgbOf(color);
      gl.useProgram(vignette?.linked ?? null);
      gl.uniform4f(vignette?.location("shape") ?? null, amount, size, softness, roundness);
      gl.uniform3f(vignette?.location("tint") ?? null, r / 255, g / 255, b / 255);
    }
  }

  return {
    load(image: CanvasImageSource, width: number, height: number): GpuPicture {
      const { canvas } = scaled(image, width, height);
      const made = blank(width, height, false);
      bind(made.texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      return made;
    },
    change(picture: GpuPicture, change: ColorChange, frame: FilmFrame): GpuPicture {
      const { texture: source, width, height } = picture;
      const made = blank(width, height, true);
      if ("film" in change) {
        film({ source, width, height, film: change.film, frame, fresh: filmed !== picture, to: made.texture });
        filmed = picture;
        return made;
      }
      use(change);
      bind(source);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.texture, 0);
      gl.viewport(0, 0, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return made;
    },
    show(picture: GpuPicture, card: HTMLCanvasElement, width: number, height: number): boolean {
      // It only grows: cards of many sizes would make it anew at every one.
      if (surface.width < width) surface.width = width;
      if (surface.height < height) surface.height = height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      gl.useProgram(show.linked);
      bind(picture.texture);
      gl.uniform2f(show.location("card"), width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (gl.isContextLost()) return false;
      return putOnCard(card, width, height, (context) =>
        context.drawImage(surface, 0, surface.height - height, width, height, 0, 0, width, height),
      );
    },
    free(picture: GpuPicture): void {
      if (filmed === picture) filmed = undefined;
      spare.push(picture);
    },
    rest(): void {
      for (const { texture } of spare.splice(0)) gl.deleteTexture(texture);
    },
  };
}
