import type { LayerFilm } from "../../src/protocol/canvasFilm.ts";
import {
  createFilmSource,
  drawFilmPixels,
  drawsFilm,
  type FilmFrame,
  filmDiffusion,
} from "../../src/protocol/filmPixels.ts";
import { createFilmPasses } from "./filmPasses.ts";
import { smoothTexture } from "./webgl.ts";

function pipeline(gl: WebGL2RenderingContext) {
  const draw = createFilmPasses(gl);
  if (!draw) return;
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const source = smoothTexture(gl);
  return (input: HTMLCanvasElement, film: LayerFilm, frame: FilmFrame | undefined, fresh: boolean) => {
    const { width, height } = input;
    if (width > limit || height > limit) return;
    if (gl.canvas.width !== width) gl.canvas.width = width;
    if (gl.canvas.height !== height) gl.canvas.height = height;
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) return;
    if (fresh) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, input);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    }
    draw({ source, width, height, film, frame, fresh });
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
  let blurred: Float32Array | undefined;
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
    const pass = prepare(film);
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
