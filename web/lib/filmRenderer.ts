import type { LayerFilm } from "../../src/protocol/canvasFilm.ts";
import {
  CHROMA_X,
  CHROMA_Y,
  createFilmSource,
  drawFilmPixels,
  drawsFilm,
  type FilmFrame,
  filmBoxes,
  filmDiffusion,
  filmNoise,
  filmParameters,
  LIGHT_SPREADS,
  prepareFilm,
} from "../../src/protocol/filmPixels.ts";

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(2.0 * p - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D source, diffusion, halation, bloom, noiseTile;
uniform vec4 grain, lightGrid;
uniform ivec2 origin;
uniform uint seed;
uniform vec3 tint;
uniform float softness, glow;
out vec4 pixel;

float fine(uvec2 p) {
  uint n = p.x * 1597334677u ^ p.y * 3812015801u ^ seed * 2798796415u;
  n = (n ^ (n >> 16)) * 2246822519u;
  return float((n ^ (n >> 13)) & 0x7fffffu) / 4194304.0 - 1.0;
}

void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  q.y = textureSize(source, 0).y - 1 - q.y;
  vec4 src = texelFetch(source, q, 0);
  if (src.a == 0.0) { pixel = vec4(0.0); return; }
  vec3 rgb = round(src.rgb * (255.0 / src.a));
  float luma = floor(dot(rgb, vec3(24.0, 66.0, 10.0)) / 100.0 + 0.0001) / 255.0;
  vec3 color = rgb;
  if (softness > 0.0) {
    vec4 blurred = texelFetch(diffusion, q, 0);
    if (blurred.a > 0.0) color = mix(color, round(blurred.rgb * (255.0 / blurred.a)), softness);
  }
  vec2 light = (vec2(q) + lightGrid.xy) / lightGrid.zw;
  vec3 scatter = vec3(0.0);
  if (any(greaterThan(tint, vec3(0.0)))) scatter += tint * texture(halation, light).r;
  if (glow > 0.0) scatter += glow * texture(bloom, light).r;
  color += scatter * (1.0 - smoothstep(0.68, 1.0, luma)) * (1.0 - rgb / 255.0);

  if (grain.x > 0.0) {
    vec2 uv = (vec2(q + origin) + vec2(0.3, 0.7)) / grain.y;
    vec4 tile = texture(noiseTile, (uv + 0.5) / 512.0);
    float coarse = texture(noiseTile, (uv * 0.439 + vec2(225.5, 319.5)) / 512.0).r;
    float mono = tile.r + grain.z * coarse + fine(uvec2(q + origin)) * 0.58;
    vec3 noise = mono * (1.0 - grain.w * 0.34) + grain.w * tile.gba;
    float response = 0.08 + 0.92 * sqrt(max(0.0, 4.0 * luma * (1.0 - luma)));
    color += grain.x * response * noise;
  }
  pixel = vec4(clamp(color / 255.0, 0.0, 1.0) * src.a, src.a);
}`;

// The seeds whose grain is kept, 2 MB of video memory each.
const SEEDS = 8;

// Color offsets are whole texels. Packing them alongside the base grain
// lets one filtered texture sample carry all four values.
function packNoise(map: Float32Array): Float32Array {
  const packed = new Float32Array(512 * 512 * 4);
  for (let y = 0, i = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      packed[i++] = map[y * 512 + x];
      for (let c = 0; c < 3; c++) packed[i++] = map[((y + CHROMA_Y[c]) & 511) * 512 + ((x + CHROMA_X[c]) & 511)];
    }
  }
  return packed;
}

// The source stays premultiplied through both blurs. Averaging straight
// colors would leak black from clear pixels into the soft edge.
const EMIT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D source;
uniform ivec2 offset;
uniform int stepSize;
uniform float cut;
out float emission;
void main() {
  ivec2 start = ivec2(gl_FragCoord.xy) * stepSize - offset;
  ivec2 end = min(start + stepSize, textureSize(source, 0));
  start = max(start, ivec2(0));
  float light = 0.0;
  for (int y = start.y; y < end.y; y++) {
    for (int x = start.x; x < end.x; x++) {
      vec3 rgb = texelFetch(source, ivec2(x, y), 0).rgb;
      light += dot(rgb, vec3(0.144, 0.396, 0.06)) + 0.4 * max(max(rgb.r, rgb.g), rgb.b);
    }
  }
  light /= float((end.x - start.x) * (end.y - start.y));
  emission = smoothstep(cut, cut + max(0.1, 1.0 - cut), light) * light * light;
}`;

// Each linear sample halfway between texels contributes a pair of taps.
// Clamp at the edge just as the tiled renderer does.
const BLUR = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D source;
uniform vec2 axis;
uniform int radius;
out vec4 pixel;
void main() {
  vec2 texel = 1.0 / vec2(textureSize(source, 0));
  vec2 at = gl_FragCoord.xy * texel;
  vec2 stride = texel * axis;
  vec4 sum = texture(source, at + float(radius) * stride);
  for (int i = -radius; i < radius; i += 2) {
    sum += 2.0 * texture(source, at + (float(i) + 0.5) * stride);
  }
  pixel = sum / float(radius * 2 + 1);
}`;

const SCATTER = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D narrow, broad, emission;
out float light;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  light = max(0.0, mix(texelFetch(narrow, p, 0).r, texelFetch(broad, p, 0).r, 0.35)
    - texelFetch(emission, p, 0).r);
}`;

function program(gl: WebGL2RenderingContext, fragment: string, textures: string[]) {
  const linked = gl.createProgram();
  for (const [type, code] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(linked, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(linked);
  if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) return;
  gl.useProgram(linked);
  const location = (name: string) => gl.getUniformLocation(linked, name);
  for (const [unit, name] of textures.entries()) gl.uniform1i(location(name), unit);
  return { linked, location };
}

function pipeline(gl: WebGL2RenderingContext) {
  if (!gl.getExtension("EXT_color_buffer_float")) return;
  const mix = program(gl, FRAGMENT, ["source", "diffusion", "halation", "bloom", "noiseTile"]);
  const emit = program(gl, EMIT, ["source"]);
  const sweep = program(gl, BLUR, ["source"]);
  const scatter = program(gl, SCATTER, ["narrow", "broad", "emission"]);
  if (!mix || !emit || !sweep || !scatter) return;
  gl.disable(gl.DITHER);
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const target = gl.createFramebuffer();
  if (!target) return;
  const axis = sweep.location("axis"),
    radius = sweep.location("radius");
  const offset = emit.location("offset"),
    stepSize = emit.location("stepSize"),
    cut = emit.location("cut");
  const grain = mix.location("grain"),
    tint = mix.location("tint"),
    glow = mix.location("glow");
  const soft = mix.location("softness"),
    origin = mix.location("origin"),
    seed = mix.location("seed");
  const lightGrid = mix.location("lightGrid");

  function bind(texture: WebGLTexture, unit = 0) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  function texture(repeat = false) {
    const tex = gl.createTexture();
    bind(tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
      gl.texParameteri(gl.TEXTURE_2D, param, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    }
    return tex;
  }

  // Keep scratch textures across changes of the underlying image. A drag
  // can change every pixel without changing any bitmap dimensions.
  function plane(color = false) {
    const tex = texture();
    let width = 0,
      height = 0;
    return (w: number, h: number) => {
      if (width !== w || height !== h) {
        bind(tex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          color ? gl.RGBA16F : gl.R16F,
          w,
          h,
          0,
          color ? gl.RGBA : gl.RED,
          gl.HALF_FLOAT,
          null,
        );
        width = w;
        height = h;
      }
      return tex;
    };
  }
  function draw(to: WebGLTexture, from: WebGLTexture) {
    bind(from);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  const blur = (from: WebGLTexture, passes: number[], spare: WebGLTexture, to: WebGLTexture) => {
    gl.useProgram(sweep.linked);
    for (const r of passes) {
      if (!r) continue;
      gl.uniform1i(radius, r);
      gl.uniform2f(axis, 1, 0);
      draw(spare, from);
      gl.uniform2f(axis, 0, 1);
      draw(to, spare);
      from = to;
    }
    return from;
  };

  const source = texture();
  // Films stacked with different seeds are drawn in turn, and a grain is slow
  // to make. The one drawn last comes last.
  const tiles = new Map<number, WebGLTexture>();
  function grainOf(seed: number): WebGLTexture {
    let tile = tiles.get(seed);
    tiles.delete(seed);
    if (!tile) {
      tile = texture(true);
      const packed = packNoise(filmNoise(seed).map);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 512, 512, 0, gl.RGBA, gl.FLOAT, packed);
      if (tiles.size === SEEDS) {
        const [[oldest, spent]] = tiles;
        tiles.delete(oldest);
        gl.deleteTexture(spent);
      }
    }
    tiles.set(seed, tile);
    return tile;
  }
  const colorSpare = plane(true),
    diffusion = plane(true);
  const emission = plane(),
    spare = plane(),
    broad = plane(),
    narrow = plane();
  const halo = plane(),
    bloom = plane();
  let softened: WebGLTexture | undefined;
  let lastHalo = "",
    lastBloom = "";
  return (input: HTMLCanvasElement, film: LayerFilm, frame: FilmFrame | undefined, fresh: boolean) => {
    const { width, height } = input;
    if (width > limit || height > limit) return;
    const pass = filmParameters(film, width, height, frame);
    const { grid } = pass;
    if (gl.canvas.width !== width) gl.canvas.width = width;
    if (gl.canvas.height !== height) gl.canvas.height = height;
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) return;
    if (fresh) {
      bind(source);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, input);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      softened = undefined;
      lastHalo = lastBloom = "";
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    if (pass.softness && !softened) {
      gl.viewport(0, 0, width, height);
      softened = blur(source, pass.soft, colorSpare(width, height), diffusion(width, height));
    }
    const light = (size: number, threshold: number, output: WebGLTexture) => {
      const { width: w, height: h, step } = grid;
      const light = emission(w, h);
      gl.viewport(0, 0, w, h);
      gl.useProgram(emit.linked);
      gl.uniform2i(offset, grid.left, grid.top);
      gl.uniform1i(stepSize, step);
      gl.uniform1f(cut, threshold * 0.0092);
      draw(light, source);
      const a = blur(light, filmBoxes((size * LIGHT_SPREADS.narrow) / step), spare(w, h), narrow(w, h));
      const b = blur(light, filmBoxes((size * LIGHT_SPREADS.broad) / step), spare(w, h), broad(w, h));
      gl.useProgram(scatter.linked);
      bind(b, 1);
      bind(light, 2);
      draw(output, a);
    };
    const halation = pass.red ? halo(grid.width, grid.height) : source;
    const haze = pass.strength ? bloom(grid.width, grid.height) : source;
    const haloKey = [pass.radius, film.threshold].join();
    const bloomKey = [pass.bloomRadius, film.bloomThreshold].join();
    if (pass.red && haloKey !== lastHalo) {
      light(pass.radius, film.threshold, halation);
      lastHalo = haloKey;
    }
    if (pass.strength && bloomKey !== lastBloom) {
      light(pass.bloomRadius, film.bloomThreshold, haze);
      lastBloom = bloomKey;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(mix.linked);
    // A new seed's texture is made on the first unit, so before the picture
    // takes it.
    const noise = pass.amp ? grainOf(film.seed) : source;
    bind(source);
    bind(softened ?? source, 1);
    bind(halation, 2);
    bind(haze, 3);
    bind(noise, 4);
    gl.uniform1ui(seed, film.seed);
    gl.uniform2i(origin, pass.x, pass.y);
    gl.uniform4f(lightGrid, grid.left + 0.5, grid.top + 0.5, grid.width * grid.step, grid.height * grid.step);
    gl.uniform4f(grain, pass.amp, pass.size, pass.roughness, pass.chroma);
    gl.uniform3fv(tint, pass.tint);
    gl.uniform1f(glow, pass.strength);
    gl.uniform1f(soft, pass.softness);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return gl.isContextLost() ? undefined : gl.canvas;
  };
}

function scratch(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d");
}

export interface FilmRenderer {
  /** Source canvases are snapshots. Pass a fresh one when their pixels change. */
  draw(source: HTMLCanvasElement, output: HTMLCanvasElement, film: LayerFilm, frame?: FilmFrame): void;
  dispose(): void;
}

export function createFilmRenderer(): FilmRenderer {
  const canvas = document.createElement("canvas");
  let gl: WebGL2RenderingContext | null | undefined;
  let gpu: ReturnType<typeof pipeline>;
  let held: HTMLCanvasElement | undefined;
  let key = "";
  let prepare: ReturnType<typeof createFilmSource> | undefined;
  let painted: CanvasRenderingContext2D | null | undefined;
  let blurred: Uint8ClampedArray | undefined;
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    gpu = held = undefined;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    gl = held = undefined;
  });
  function render(source: HTMLCanvasElement, film: LayerFilm, frame: FilmFrame | undefined) {
    const { width, height } = source;
    if (gl === undefined) {
      gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false });
      if (gl) gpu = pipeline(gl);
    }
    const placement = [width, height, frame?.x, frame?.y, frame?.width, frame?.height, frame?.scale].join();
    const fresh = held !== source || key !== placement;
    const layer = gl?.isContextLost() ? undefined : gpu?.(source, film, frame, fresh);
    if (fresh) {
      key = placement;
      held = source;
      painted = blurred = prepare = undefined;
    }
    if (layer) return layer;
    if (!prepare) {
      const raw = source.getContext("2d")?.getImageData(0, 0, width, height);
      if (!raw) return;
      prepare = createFilmSource(raw.data, width, height, frame);
    }
    const pass = prepareFilm(prepare, film);
    painted ??= scratch(pass.width, pass.height);
    if (!painted) return;
    const image = painted.createImageData(pass.width, pass.height);
    if (pass.softness) blurred ??= filmDiffusion(pass);
    drawFilmPixels(pass, image.data, pass.softness ? blurred : undefined);
    painted.putImageData(image, 0, 0);
    return painted.canvas;
  }
  return {
    draw(source, output, film, frame) {
      const { width, height } = source;
      if (!width || !height) return;
      if (output.width !== width) output.width = width;
      if (output.height !== height) output.height = height;
      const out = output.getContext("2d");
      if (!out) return;
      out.save();
      try {
        out.globalCompositeOperation = "copy";
        if (!drawsFilm(film)) {
          out.drawImage(source, 0, 0);
          return;
        }
        out.drawImage(render(source, film, frame) ?? source, 0, 0);
      } finally {
        out.restore();
      }
    },
    dispose() {
      held = prepare = painted = blurred = gpu = undefined;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      gl = undefined;
    },
  };
}
