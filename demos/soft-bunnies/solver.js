// The solver: native/core.cpp of the project, compiled to WebAssembly (web/build.sh). This file only passes numbers to it.

export class Solver {
  /** module: a WebAssembly.Module. assets: what loadAssets returns; of the arrays only those of the solver are used. */
  static async create(module, assets) {
    const solver = new Solver();
    solver.assets = assets;
    solver.meshes = new Map();
    // What C++ may ask of the system: the clock, for the phases; memory grows by itself. The rest is never needed.
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(module)) (imports[from] ??= {})[name] = () => { throw new Error(name); };
    const given = { emscripten_notify_memory_growth() {}, clock_time_get(id, precision, at) {
      new DataView(solver.memory.buffer).setBigUint64(at, BigInt(Math.round(performance.now() * 1e6)), true);
      return 0;
    } };
    for (const list of Object.values(imports)) for (const name in list) if (given[name]) list[name] = given[name];
    solver.wasm = (await WebAssembly.instantiate(module, imports)).exports;
    solver.wasm._initialize?.();
    return solver;
  }

  get memory() { return this.wasm.memory; }

  /** Calls a function with typed arrays in the place of its pointers. */
  _call(name, ...values) {
    const kept = values.map((v) => {
      if (!ArrayBuffer.isView(v)) return 0;
      const at = this.wasm.reserve(Math.max(v.byteLength, 1));
      new Uint8Array(this.memory.buffer).set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at);
      return at;
    });
    const result = this.wasm[name](...values.map((v, k) => kept[k] || v));
    for (const at of kept) if (at) this.wasm.discard(at);
    return result;
  }

  _floats(at, count) { return new Float32Array(this.memory.buffer, at, count); }

  /** Number of a mesh in the module; its arrays are given to it once for each size. */
  _mesh(name, scale) {
    const key = `${name} ${scale}`, a = (k) => this.assets.arrays[`${name}.${k}`];
    if (!this.meshes.has(key)) this.meshes.set(key, this._call("add_mesh", a("rest").length / 3, a("rest").map((x) => x * scale), a("edges"),
      a("edgeColours").length, a("edgeColours"), a("tets"), a("tetColours").length, a("tetColours"), a("faces").length / 3, a("faces"),
      a("spherePoints").length, a("spherePoints")));
    return this.meshes.get(key);
  }

  /** Simulate this scene from now on. For the tests, plain: without SIMD and shortcuts; factors: false for the compliances as
   * they are, without what makes the coarser meshes as soft as the finer ones. */
  show(scene, { plain = false, factors = true } = {}) {
    this.scene = scene;
    this.config = { ...scene.config };
    this.wasm.clear_scene(!plain, !plain);
    for (const name of this.assets.statics) {
      const v = this.assets.arrays[`${name}.v`], f = this.assets.arrays[`${name}.faces`];
      this._call("add_static", v.length / 3, v, f.length / 3, f);
    }
    for (const b of scene.bodies) {
      const { edges, volume } = factors ? this.assets.factors[b.mesh] : { edges: 1, volume: 1 };
      this._call("add_body", this._mesh(b.mesh, b.scale), Float32Array.from(b.location), Float32Array.from(b.rotation), edges, volume);
    }
    this.numVerts = this.wasm.vertex_count();
  }

  /** Substeps of the usual length. */
  advance(substeps) {
    const c = this.config;
    this._call("set_params", Float32Array.of(...c.gravity, c.edgeCompliance, c.volCompliance, c.youngsModulus, c.poissonRatio, c.kdamp,
      c.friction, c.restitution, c.contactOffset, c.material === "strain"));
    this.wasm.step(c.dt * substeps / c.numSubsteps, substeps);
  }

  reset() { this.wasm.reset(); }
  putBack(body, height) { this.wasm.put_back(body, height); }
  get contacts() { return this.wasm.contact_count(); }

  /** Three numbers per vertex. */
  read() {
    const copy = (at) => this._floats(at, 3 * this.numVerts).slice();
    return { x: copy(this.wasm.read_positions()), v: copy(this.wasm.read_velocities()) };
  }
  setState(x, v) { this._call("set_state", x, v); }

  /** For drawing. shape: 12 numbers per vertex, see page.cpp. centres: of the stand-in spheres. Only valid until the next call. */
  follow() {
    const spheres = this.scene.bodies.reduce((n, b) => n + this.assets.arrays[`${b.mesh}.sphereRadius`].length, 0);
    const shape = this.wasm.follow();
    return { shape: this._floats(shape, 12 * this.numVerts), centres: this._floats(this.wasm.sphere_centres(), 3 * spheres) };
  }

  // ------------------------------------------------------------ dragging
  /** The first body on a ray: { body, distance in lengths of `way` }, or null if there is none or the arena is before it. */
  pick(origin, way) {
    const at = this.wasm.reserve(4), body = this._call("pick", Float32Array.from(origin), Float32Array.from(way), at);
    const distance = this._floats(at, 1)[0];
    this.wasm.discard(at);
    return body < 0 ? null : { body, distance };
  }
  /** Hold the vertices of a body within `radius` of a point; the nearest ones the most. */
  grab(body, point, radius) { this.wasm.grab(body, ...point, radius); }
  moveGrab(point) { this.wasm.move_grab(...point); }
  release() { this.wasm.release_grab(); }
}
