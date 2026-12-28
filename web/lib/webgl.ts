// What every renderer here asks of WebGL.

// One triangle over the whole picture.
const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(2.0 * p - 1.0, 0.0, 1.0);
}`;

/** A program over the whole picture, its textures on the units they are listed
 * in, or undefined where the GPU can't build it. */
export function program(gl: WebGL2RenderingContext, fragment: string, textures: readonly string[]) {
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

/** A texture read smoothly, its edges running on, or repeating. */
export function smoothTexture(gl: WebGL2RenderingContext, repeat = false): WebGLTexture {
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
    gl.texParameteri(gl.TEXTURE_2D, param, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  }
  return tex;
}

/** GLSL that rounds to the nearest value a 16-bit float holds. Left to the
 * GPU, the digits it can't hold may be cut off instead, which darkens a
 * picture a little at every step. */
export const HALVES = `
vec3 halves(vec3 value) {
  vec3 grain = exp2(floor(log2(max(value, vec3(6.2e-5)))) - 10.0);
  return round(value / grain) * grain;
}`;
