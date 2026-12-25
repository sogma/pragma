import type { LayerFilm } from "../../src/protocol/canvasFilm.ts";
import {
  CHROMA_X,
  CHROMA_Y,
  createFilmSource,
  drawFilmPixels,
  drawsFilm,
  type FilmFrame,
  type FilmPass,
  filmDiffusion,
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
  vec3 rgb = round(src.rgb * 255.0);
  float luma = floor(dot(rgb, vec3(24.0, 66.0, 10.0)) / 100.0 + 0.0001) / 255.0;
  vec3 color = rgb;
  if (softness > 0.0) color = mix(color, texelFetch(diffusion, q, 0).rgb * 255.0, softness);
  vec2 light = (vec2(q) + lightGrid.xy) / lightGrid.zw;
  vec3 scatter = vec3(0.0);
  if (any(greaterThan(tint, vec3(0.0)))) scatter += tint * texture(halation, light).r;
  if (glow > 0.0) scatter += glow * texture(bloom, light).r;
  color += scatter * (1.0 - smoothstep(0.68, 1.0, luma)) * (1.0 - src.rgb);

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

function pipeline(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  for (const [type, code] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  gl.disable(gl.DITHER);
  const location = (name: string) => gl.getUniformLocation(program, name);
  const grain = location("grain");
  const tint = location("tint");
  const glow = location("glow");
  const soft = location("softness");
  const origin = location("origin");
  const seed = location("seed");
  const lightGrid = location("lightGrid");
  let next = 0;
  function texture(name: string, storage: number, format: number, type: number, repeat = false) {
    const unit = next++;
    gl.uniform1i(location(name), unit);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
      gl.texParameteri(gl.TEXTURE_2D, param, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    }
    function upload(w: number, h: number, pixels: ArrayBufferView | null) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texImage2D(gl.TEXTURE_2D, 0, storage, w, h, 0, format, type, pixels);
    }
    upload(1, 1, null);
    return upload;
  }
  const source = texture("source", gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const diffusion = texture("diffusion", gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const halo = texture("halation", gl.R16F, gl.RED, gl.FLOAT);
  const bloom = texture("bloom", gl.R16F, gl.RED, gl.FLOAT);
  const tile = texture("noiseTile", gl.RGBA16F, gl.RGBA, gl.FLOAT, true);
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  let lastInput: FilmPass["pixels"] | undefined;
  let lastHalo: FilmPass["halo"], lastGlow: FilmPass["glow"], lastSeed: number | undefined;
  let softened = false;
  return (pass: FilmPass) => {
    const { width, height, grid, pixels, noise } = pass;
    if (width > limit || height > limit) return;
    if (pixels !== lastInput) {
      gl.canvas.width = width;
      gl.canvas.height = height;
      gl.viewport(0, 0, width, height);
      source(width, height, pixels);
      gl.uniform2i(origin, pass.x, pass.y);
      gl.uniform4f(lightGrid, grid.left + 0.5, grid.top + 0.5, grid.width * grid.step, grid.height * grid.step);
      lastInput = pixels;
      softened = false;
      lastHalo = lastGlow = undefined;
    }
    if (pass.softness && !softened) {
      diffusion(width, height, filmDiffusion(pass));
      softened = true;
    }
    if (pass.halo && pass.halo !== lastHalo) {
      halo(grid.width, grid.height, pass.halo);
      lastHalo = pass.halo;
    }
    if (pass.glow && pass.glow !== lastGlow) {
      bloom(grid.width, grid.height, pass.glow);
      lastGlow = pass.glow;
    }
    if (noise && noise.seed !== lastSeed) {
      tile(512, 512, packNoise(noise.map));
      gl.uniform1ui(seed, noise.seed);
      lastSeed = noise.seed;
    }
    gl.uniform4f(grain, pass.amp, pass.size, pass.roughness, pass.chroma);
    gl.uniform3fv(tint, pass.tint);
    gl.uniform1f(glow, pass.strength);
    gl.uniform1f(soft, pass.softness);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return gl.canvas;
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
    gpu = undefined;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    gl = undefined;
  });
  function render(pass: FilmPass) {
    if (gl === undefined) {
      gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false });
      if (gl) gpu = pipeline(gl);
    }
    const layer = gl?.isContextLost() ? undefined : gpu?.(pass);
    if (layer) return layer;
    painted ??= scratch(pass.width, pass.height);
    if (!painted) return;
    const frame = painted.createImageData(pass.width, pass.height);
    if (pass.softness) blurred ??= filmDiffusion(pass);
    drawFilmPixels(pass, frame.data, pass.softness ? blurred : undefined);
    painted.putImageData(frame, 0, 0);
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
        const placement = [width, height, frame?.x, frame?.y, frame?.width, frame?.height, frame?.scale].join();
        if (held !== source || key !== placement || !prepare) {
          const raw = source.getContext("2d")?.getImageData(0, 0, width, height);
          if (!raw) return;
          prepare = createFilmSource(raw.data, width, height, frame);
          key = placement;
          held = source;
          painted = blurred = undefined;
        }
        out.drawImage(render(prepareFilm(prepare, film)) ?? source, 0, 0);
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
