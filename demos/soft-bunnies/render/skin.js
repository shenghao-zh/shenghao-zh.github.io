// The fine surfaces of all bodies of a scene as one mesh, moved by the graphics card. A vertex of it belongs to a tet, with
// weights w for the corners. For corner j the solver knows the place x, and the deformation gradient G around it. Then the
// vertex is at sum w (x + G (X + off - Xj) / 2): X and Xj are places at rest, and off is the way from the point with these
// weights to the vertex, zero unless that lies outside all tets. With x - G Xj / 2 from the solver, only the
// "reach" X + off is left for this side.
import { makeBuffer, makeTexture, makeVertexArray } from "./gl.js";

const WIDTH = 768;  // of the texture with the shape; a multiple of the three texels per vertex

export class Skin {
  constructor(gl, assets) { Object.assign(this, { gl, assets }); }

  show(scene) {
    const { gl, assets } = this, count = (b, key, n) => assets.arrays[`${b.mesh}.${key}`].length / n;
    this.free();
    const vertices = scene.bodies.reduce((n, b) => n + count(b, "skin", 3), 0);
    const rest = new ArrayBuffer(40 * vertices), f = new Float32Array(rest), u = new Uint16Array(rest);
    const indices = new Uint32Array(scene.bodies.reduce((n, b) => n + count(b, "skinFaces", 1), 0));
    let v = 0, i = 0, corner = 0;
    this.radii = [];
    scene.bodies.forEach((b, body) => {
      const a = (key) => assets.arrays[`${b.mesh}.${key}`], X = a("rest"), p = a("skin"), n = a("skinNormals"), c = a("skinCorners");
      const w = a("skinWeights"), first = v;
      for (const k of a("skinFaces")) indices[i++] = first + k;
      for (let k = 0; k < p.length / 3; k++, v++) {
        const sum = w[4 * k] + w[4 * k + 1] + w[4 * k + 2] + w[4 * k + 3];
        for (let r = 0; r < 3; r++) {
          let reach = 2 * p[3 * k + r];
          for (let j = 0; j < 4; j++) reach -= w[4 * k + j] / sum * X[3 * c[4 * k + j] + r];
          f[10 * v + r] = b.scale * reach;
          f[10 * v + 3 + r] = n[3 * k + r];
        }
        for (let j = 0; j < 4; j++) {
          u[20 * v + 12 + j] = corner + c[4 * k + j];
          u[20 * v + 16 + j] = w[4 * k + j];
        }
      }
      corner += X.length / 3;
      this.radii.push(...Array.from(a("sphereRadius"), (r) => r * b.scale));
    });
    const bodyOf = new Uint8Array(vertices);
    v = 0;
    scene.bodies.forEach((b, body) => { bodyOf.fill(body, v, v += count(b, "skin", 3)); });

    this.numVerts = corner;
    this.numFine = vertices;
    this.numIndices = indices.length;
    this.shape = makeTexture(gl, gl.RGBA32F, [WIDTH, Math.ceil(3 * corner / WIDTH)], { filter: gl.NEAREST });
    const buffers = this.buffers = { rest: makeBuffer(gl, gl.ARRAY_BUFFER, rest), bodyOf: makeBuffer(gl, gl.ARRAY_BUFFER, bodyOf),
      moved: makeBuffer(gl, gl.ARRAY_BUFFER, 28 * vertices, gl.DYNAMIC_COPY), indices: makeBuffer(gl, gl.ELEMENT_ARRAY_BUFFER, indices) };
    this.source = makeVertexArray(gl, [[buffers.rest, 3, gl.FLOAT, 40, 0], [buffers.rest, 3, gl.FLOAT, 40, 12],
      [buffers.rest, 4, gl.UNSIGNED_SHORT, 40, 24, "integer"], [buffers.rest, 4, gl.UNSIGNED_SHORT, 40, 32, "normalized"],
      [buffers.bodyOf, 1, gl.UNSIGNED_BYTE]]);
    this.moved = makeVertexArray(gl, [[buffers.moved, 4, gl.FLOAT, 28, 0], [buffers.moved, 3, gl.FLOAT, 28, 16]], buffers.indices);
    this.feedback = gl.createTransformFeedback();
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.feedback);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffers.moved);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
  }

  free() {
    const { gl } = this;
    if (!this.buffers) return;
    for (const b of Object.values(this.buffers)) gl.deleteBuffer(b);
    for (const a of [this.source, this.moved]) gl.deleteVertexArray(a);
    gl.deleteTexture(this.shape);
    gl.deleteTransformFeedback(this.feedback);
  }

  /** shape: what follow() of the solver returns. program: the shader "skin", unit: of its texture. */
  update(shape, program, unit) {
    const { gl } = this, rows = Math.floor(shape.length / 4 / WIDTH), rest = shape.length / 4 - rows * WIDTH;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, this.shape);
    if (rows) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WIDTH, rows, gl.RGBA, gl.FLOAT, shape, 0);
    if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rows, rest, 1, gl.RGBA, gl.FLOAT, shape, 4 * rows * WIDTH);
    program.use();
    gl.bindVertexArray(this.source);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.feedback);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, this.numFine);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
  }

  draw() {
    this.gl.bindVertexArray(this.moved);
    this.gl.drawElements(this.gl.TRIANGLES, this.numIndices, this.gl.UNSIGNED_INT, 0);
  }
}
