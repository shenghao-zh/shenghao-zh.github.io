// The few helpers that the drawing needs around WebGL2.
import { OUTPUTS, PROGRAMS } from "./shaders.js";

/** Why there is no picture here; the message is for the visitor. */
export class NoDrawing extends Error {}

export function getContext(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
  // Pictures with more than 8 bits, to draw into
  if (!gl || !(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"))) throw new NoDrawing();
  return gl;
}

/** Compiles everything; the browser may do that in parallel. Returns { name: { use(), uniform(name) } }. */
export async function makePrograms(gl, units) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile"), programs = {};
  const shader = (type, source) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  for (const [name, [vertex, fragment]] of Object.entries(PROGRAMS)) {
    const p = gl.createProgram(), parts = [shader(gl.VERTEX_SHADER, vertex), shader(gl.FRAGMENT_SHADER, fragment)];
    for (const s of parts) gl.attachShader(p, s);
    if (OUTPUTS[name]) gl.transformFeedbackVaryings(p, OUTPUTS[name], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    programs[name] = { p, parts };
  }
  for (const [name, { p, parts }] of Object.entries(programs)) {
    while (parallel && !gl.isContextLost() && !gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR)) await new Promise((r) => setTimeout(r, 5));
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`${name}: ${parts.map((s) => gl.getShaderInfoLog(s)).join("\n")}\n${gl.getProgramInfoLog(p)}`);
    for (const s of parts) gl.deleteShader(s);
    gl.useProgram(p);
    const frame = gl.getUniformBlockIndex(p, "Frame");
    if (frame !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, frame, 0);
    for (const [unit, texture] of Object.entries(units)) gl.uniform1i(gl.getUniformLocation(p, texture), unit);
    const places = {};
    programs[name] = { use: () => gl.useProgram(p), uniform: (key) => places[key] ??= gl.getUniformLocation(p, key) };
  }
  return programs;
}

/** A texture of fixed size. type: gl.TEXTURE_2D (default), gl.TEXTURE_3D or gl.TEXTURE_2D_ARRAY. */
export function makeTexture(gl, format, [width, height, depth], { type = gl.TEXTURE_2D, filter = gl.LINEAR, levels = 1 } = {}) {
  const texture = gl.createTexture();
  gl.bindTexture(type, texture);
  if (depth) gl.texStorage3D(type, levels, format, width, height, depth);
  else gl.texStorage2D(type, levels, format, width, height);
  gl.texParameteri(type, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : filter);
  gl.texParameteri(type, gl.TEXTURE_MAG_FILTER, filter);
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(type, axis, gl.CLAMP_TO_EDGE);
  return texture;
}

export function makeBuffer(gl, type, data, usage = gl.STATIC_DRAW) {
  const buffer = gl.createBuffer();
  gl.bindBuffer(type, buffer);
  gl.bufferData(type, data, usage);
  gl.bindBuffer(type, null);
  return buffer;
}

/** attributes: [buffer, components, type, stride, offset, kind] in the order of their locations; kind: "integer", "normalized". */
export function makeVertexArray(gl, attributes, indices = null) {
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  attributes.forEach(([buffer, size, type, stride = 0, offset = 0, kind], location) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(location);
    if (kind === "integer") gl.vertexAttribIPointer(location, size, type, stride, offset);
    else gl.vertexAttribPointer(location, size, type, kind === "normalized", stride, offset);
  });
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  return array;
}
