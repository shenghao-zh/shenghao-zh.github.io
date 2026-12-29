// Draws the bodies and the arena. Per picture: the fine surfaces, the bodies from the lamp, the places where the view leaves the
// first body, everything behind it, the first body itself, and the grading.
import { cross, dot, normalize } from "../camera.js";
import { getContext, makeBuffer, makePrograms, makeTexture, makeVertexArray } from "./gl.js";
import { LIGHTS, MOST_BODIES, SPHERES } from "./shaders.js";
import { Skin } from "./skin.js";

const UNITS = ["skyVolume", "lampVolume", "lampMap", "exitDepth", "behind", "image", "image2", "heightMap", "walls", "shape"];
const UNIT = Object.fromEntries(UNITS.map((name, k) => [name, k]));
const HDR = "RGBA16F", DEPTH = "DEPTH_COMPONENT24";
// The lights of the path tracer: degrees around the vertical axis and above the horizon
const LAMP = [-5, 46], RIM = [-110, 32], TOP = [100, 62], LAMP_SIZE = 0.24;
const LAMP_CELLS = [192, 192, 32], WALL_MAP = 512, WALL_WIDTH = 14;  // for the light of the lamp between the walls
const LAMP_MAP_WIDTH = 9;                                              // as in shaders.js
// Colours of the bodies, as in surface.py; linear
const COLOURS = [[0.93, 0.07, 0.16], [0.38, 0.86, 0.06], [0.06, 0.30, 0.93], [0.98, 0.50, 0.03], [0.52, 0.12, 0.88], [0.05, 0.82, 0.62]];
/** What a picture costs, from the best to the one for weak graphics. */
export const DETAILS = [
  { samples: 4, taps: 8, steps: 4, lampMap: 1024, spheres: 1 },
  { samples: 0, taps: 5, steps: 2, lampMap: 512, spheres: 3 },
];

export class Renderer {
  static async create(canvas, assets) {
    const r = new Renderer(), gl = r.gl = getContext(canvas);
    Object.assign(r, { canvas, assets, skin: new Skin(gl, assets), detail: 0 });
    r.programs = await makePrograms(gl, Object.fromEntries(UNITS.map((name, k) => [k, name])));
    r.samples = Math.max(0, ...[...gl.getInternalformatParameter(gl.RENDERBUFFER, gl[HDR], gl.SAMPLES)].filter((n) => n <= 4));
    r.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    r._makeFixed();
    return r;
  }

  /** What does not depend on the scene or the size. */
  _makeFixed() {
    const { gl, assets } = this, { arrays, light } = assets;
    const v = arrays["arena.v"], n = arrays["arena.normals"], corners = [], r = 60;
    for (let i = 0; i < v.length; i += 3) corners.push(...v.subarray(i, i + 3), ...n.subarray(i, i + 3));
    const first = v.length / 3, faces = [...arrays["arena.faces"], ...[0, 1, 2, 0, 2, 3].map((k) => first + k)];
    for (const [x, z] of [[-r, -r], [-r, r], [r, r], [r, -r]]) corners.push(x, 0, z, 0, 1, 0);  // the floor
    const mesh = (vertices, indices, attributes) => {
      const buffer = makeBuffer(gl, gl.ARRAY_BUFFER, Float32Array.from(vertices));
      return { array: makeVertexArray(gl, attributes.map((a) => [buffer, ...a]), makeBuffer(gl, gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(indices))),
        count: indices.length };
    };
    this.arena = mesh(corners, faces, [[3, gl.FLOAT, 24, 0], [3, gl.FLOAT, 24, 12]]);
    const walls = [], wallFaces = [];  // closed, unlike the mesh that is drawn
    for (const name of assets.statics) {
      for (const k of arrays[`${name}.faces`]) wallFaces.push(walls.length / 3 + k);
      walls.push(...arrays[`${name}.v`]);
    }
    this.walls = mesh(walls, wallFaces, [[3, gl.FLOAT]]);
    this.nothing = gl.createVertexArray();

    this.sky = makeTexture(gl, gl.RGBA8, light.skySize, { type: gl.TEXTURE_3D });
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, ...light.skySize, gl.RGBA, gl.UNSIGNED_BYTE, arrays["light.sky"]);
    this.lampVolume = makeTexture(gl, gl.R8, LAMP_CELLS, { type: gl.TEXTURE_3D });
    this.wallMaps = makeTexture(gl, gl.DEPTH_COMPONENT16, [WALL_MAP, WALL_MAP, LIGHTS], { type: gl.TEXTURE_2D_ARRAY });
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    this.layer = gl.createFramebuffer();
    this.frameData = new Float32Array(32 + 32 + 4 * MOST_BODIES * (1 + SPHERES));
    this.frame = makeBuffer(gl, gl.UNIFORM_BUFFER, this.frameData.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.frame);
  }

  _target(attachments) {
    const { gl } = this, frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    for (const [at, [texture, level = 0]] of Object.entries(attachments)) {
      if (texture instanceof WebGLRenderbuffer) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl[at], gl.RENDERBUFFER, texture);
      else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl[at], gl.TEXTURE_2D, texture, level);
    }
    const colours = Object.keys(attachments).filter((at) => at.startsWith("COLOR"));
    gl.drawBuffers(colours.length ? colours.map((at) => gl[at]) : [gl.NONE]);
    return frame;
  }

  show(scene) {
    this.skin.show(scene);
    this.bodies = scene.bodies.length;
  }

  _makeLampMap(size) {
    const { gl } = this, levels = Math.log2(size) - 3;  // the last one always has 16 points
    for (const t of this.lamp?.textures ?? []) gl.deleteTexture(t);
    for (const f of this.lamp ? [this.lamp.optical, ...this.lamp.levels] : []) gl.deleteFramebuffer(f);
    const depth = makeTexture(gl, gl[HDR], [size, size], { filter: gl.NEAREST });
    const [map, heights] = [0, 1].map(() => makeTexture(gl, gl[HDR], [size, size], { levels }));
    this.lamp = { size, textures: [depth, map, heights], optical: this._target({ COLOR_ATTACHMENT0: [depth] }),
      levels: Array.from({ length: levels }, (_, k) => this._target({ COLOR_ATTACHMENT0: [map, k], COLOR_ATTACHMENT1: [heights, k] })) };
  }

  /** width, height: of the canvas in pixels. scale: of the drawing, which is less when time is short. */
  resize(width, height, scale, detail) {
    const { gl } = this, w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (this.canvas.width !== width || this.canvas.height !== height) Object.assign(this.canvas, { width, height });
    if (this.targets?.width === w && this.targets.height === h && this.detail === detail) return;
    this.detail = detail;
    if (this.lamp?.size !== DETAILS[detail].lampMap) this._makeLampMap(DETAILS[detail].lampMap);
    for (const t of this.targets?.textures ?? []) t instanceof WebGLRenderbuffer ? gl.deleteRenderbuffer(t) : gl.deleteTexture(t);
    for (const f of Object.values(this.targets?.frames ?? {})) gl.deleteFramebuffer(f);
    const many = (format) => {
      const b = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, Math.min(DETAILS[detail].samples, this.samples), gl[format], w, h);
      return b;
    };
    const colour = many(HDR), depth = many(DEPTH), exit = makeTexture(gl, gl[DEPTH], [w, h], { filter: gl.NEAREST });
    const behind = makeTexture(gl, gl[HDR], [w, h]), image = makeTexture(gl, gl[HDR], [w, h]);
    this.targets = { width: w, height: h, exit, behind, image, textures: [colour, depth, exit, behind, image], frames: {
      drawing: this._target({ COLOR_ATTACHMENT0: [colour], DEPTH_ATTACHMENT: [depth] }), exit: this._target({ DEPTH_ATTACHMENT: [exit] }),
      behind: this._target({ COLOR_ATTACHMENT0: [behind] }), image: this._target({ COLOR_ATTACHMENT0: [image] }) } };
  }

  // ------------------------------------------------------------ light
  /** Turns the lights, in degrees as in the window, and looks again how the lamp shines between the walls. */
  _turnLight(turn) {
    const { gl } = this, { lo, hi } = this.assets.light;
    const [lamp, rim, top] = [LAMP, RIM, TOP].map(([azimuth, height]) => {
      const a = (azimuth - turn) * Math.PI / 180, e = height * Math.PI / 180;
      return [Math.cos(e) * Math.sin(a), Math.sin(e), -Math.cos(e) * Math.cos(a)];
    });
    this.lights = { turn, lamp, rim, top };
    // Shadows of the walls from many places of the lamp. Only the far sides of the walls are drawn: so the light reaches a
    // little way into the near ones, for the interpolation at their surface.
    const u = normalize(cross(lamp, [0, 0, 1])), v = cross(lamp, u), middle = [0, 0.7, 0], projections = [];
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT);
    gl.viewport(0, 0, WALL_MAP, WALL_MAP);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.layer);
    gl.drawBuffers([gl.NONE]);
    this.programs.walls.use();
    gl.bindVertexArray(this.walls.array);
    this._bind(UNIT.walls, null, gl.TEXTURE_2D_ARRAY);
    for (let k = 0; k < LIGHTS; k++) {
      const r = LAMP_SIZE * Math.sqrt((k + 0.5) / LIGHTS), a = 2.399963 * k;
      const d = normalize(lamp.map((x, i) => x + r * (Math.cos(a) * u[i] + Math.sin(a) * v[i])));
      projections.push(...this._fromLight(d, middle, WALL_WIDTH));
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this.wallMaps, 0, k);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(this.programs.walls.uniform("projection"), false, projections.slice(16 * k));
      gl.drawElements(gl.TRIANGLES, this.walls.count, gl.UNSIGNED_INT, 0);
    }
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, null, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    this.frameData.set([...lo, 1, ...hi.map((x, k) => x - lo[k]), 0], 48);
    this._sendFrame();
    this._bind(UNIT.lampVolume, null, gl.TEXTURE_3D);
    this._bind(UNIT.walls, this.wallMaps, gl.TEXTURE_2D_ARRAY);
    const p = this.programs.lampLayer, [w, h, layers] = LAMP_CELLS;
    p.use();
    gl.uniformMatrix4fv(p.uniform("projections[0]"), false, projections);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.viewport(0, 0, w, h);
    for (let k = 0; k < layers; k++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.lampVolume, 0, k);
      gl.uniform3f(p.uniform("cell"), w, h, (k + 0.5) / layers);
      this._whole();
    }
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
  }

  /** A parallel view along -d, `width` wide and high. */
  _fromLight(d, middle, width) {
    const u = normalize(cross([0, 1, 0], d)), v = cross(d, u), k = 2 / width;
    return [...[0, 1, 2].flatMap((c) => [k * u[c], k * v[c], -k * d[c], 0]), -k * dot(u, middle), -k * dot(v, middle), k * dot(d, middle), 1];
  }

  // ------------------------------------------------------------ the picture
  _bind(unit, texture, type = this.gl.TEXTURE_2D) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(type, texture);
  }
  _whole() {
    this.gl.bindVertexArray(this.nothing);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }
  _sendFrame() {
    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, this.frame);
    this.gl.bufferSubData(this.gl.UNIFORM_BUFFER, 0, this.frameData);
  }

  _writeFrame(camera, centres, look) {
    const f = this.frameData, { lamp, rim, top } = this.lights, detail = DETAILS[this.detail], { skin } = this;
    f.set(camera.viewProjection(), 0);
    f.set(this._fromLight(lamp, [0, 0.5, 0], LAMP_MAP_WIDTH), 16);
    f.set([...camera.eye, this.bodies, ...lamp, LAMP_SIZE, ...rim, 0, ...top, 0], 32);
    f[51] = detail.spheres;
    f.set([this.canvas.width, this.canvas.height, look.exposure, look.light, detail.taps, detail.steps, this.lamp.size, this.lamp.levels.length], 56);
    for (let b = 0; b < this.bodies; b++) f.set(COLOURS[b % COLOURS.length], 64 + 4 * b);
    const first = 64 + 4 * MOST_BODIES;
    for (let k = 0; k < skin.radii.length; k++) f.set([centres[3 * k], centres[3 * k + 1], centres[3 * k + 2], skin.radii[k]], first + 4 * k);
    this._sendFrame();
  }

  /** state: { shape, centres } of the solver. look: { exposure, light, turn }. */
  draw(camera, state, look) {
    const { gl, programs, targets: t, skin, lamp } = this, { width, height } = t;
    camera.aspect = this.canvas.width / this.canvas.height;
    const query = this._startTimer();
    if (this.lights?.turn !== look.turn) this._turnLight(look.turn);
    this._writeFrame(camera, state.centres, look);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, lamp.optical);  // a complete one is wanted, also where nothing is drawn
    skin.update(state.shape, programs.skin, UNIT.shape);
    this._bind(UNIT.skyVolume, this.sky, gl.TEXTURE_3D);
    this._bind(UNIT.lampVolume, this.lampVolume, gl.TEXTURE_3D);
    for (const unit of ["lampMap", "heightMap", "exitDepth", "behind"]) this._bind(UNIT[unit], null);

    // From the lamp
    gl.viewport(0, 0, lamp.size, lamp.size);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, -20]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.blendEquationSeparate(gl.FUNC_ADD, gl.MAX);
    programs.opticalDepth.use();
    skin.draw();
    gl.disable(gl.BLEND);
    const [depth, map, heights] = lamp.textures;
    this._bind(UNIT.image, depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, lamp.levels[0]);
    programs.transmittance.use();
    this._whole();
    this._bind(UNIT.image2, heights);
    this._bind(UNIT.image, map);
    programs.halve.use();
    const levels = (first, last) => {
      for (const unit of [UNIT.image2, UNIT.image]) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, first);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, last);
      }
    };
    for (let k = 1; k < lamp.levels.length; k++) {
      levels(k - 1, k - 1);  // so that it does not read what it writes
      gl.bindFramebuffer(gl.FRAMEBUFFER, lamp.levels[k]);
      gl.viewport(0, 0, lamp.size >> k, lamp.size >> k);
      this._whole();
    }
    levels(0, lamp.levels.length - 1);
    this._bind(UNIT.image2, null);
    this._bind(UNIT.image, null);
    this._bind(UNIT.lampMap, map);
    this._bind(UNIT.heightMap, heights);

    // Where the view leaves the first body
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.viewport(0, 0, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frames.exit);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.cullFace(gl.FRONT);
    programs.exit.use();
    skin.draw();
    gl.cullFace(gl.BACK);
    this._bind(UNIT.exitDepth, t.exit);

    // What is behind it, then the body itself
    const copy = (to) => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.frames.drawing);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.frames.drawing);
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frames.drawing);
    gl.clearBufferfv(gl.COLOR, 0, [0.02, 0.025, 0.034, 1]);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.CULL_FACE);
    programs.arena.use();
    gl.bindVertexArray(this.arena.array);
    gl.drawElements(gl.TRIANGLES, this.arena.count, gl.UNSIGNED_INT, 0);
    gl.enable(gl.CULL_FACE);
    programs.farBody.use();
    skin.draw();
    copy(t.frames.behind);
    this._bind(UNIT.behind, t.behind);
    programs.nearBody.use();
    skin.draw();
    copy(t.frames.image);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this._bind(UNIT.image, t.image);
    programs.finish.use();
    this._whole();
    this._bind(UNIT.image, null);
    if (query) gl.endQuery(this.timer.TIME_ELAPSED_EXT);
  }

  // ------------------------------------------------------------ time
  /** Where the browser allows it: `ms`, what the graphics card needs for a picture. */
  _startTimer() {
    const { gl, timer } = this;
    if (!timer) return null;
    if (this.query) {
      if (!gl.getQueryParameter(this.query, gl.QUERY_RESULT_AVAILABLE)) return null;
      const ms = gl.getQueryParameter(this.query, gl.QUERY_RESULT) / 1e6;
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) this.ms = this.ms === undefined ? ms : 0.9 * this.ms + 0.1 * ms;
    }
    this.query ??= gl.createQuery();
    gl.beginQuery(timer.TIME_ELAPSED_EXT, this.query);
    return this.query;
  }
}
