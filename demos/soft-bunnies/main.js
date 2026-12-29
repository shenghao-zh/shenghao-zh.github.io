// The page: starts the simulation and the drawing, and keeps the time.
//
// Options in the address: ?scene=pile|bunnies|slimes, ?panel=0 (no panel) or 1 (open), ?paused=1
import { loadAssets } from "./assets.js";
import { Camera } from "./camera.js";
import { addPanel } from "./panel.js";
import { Physics } from "./physics.js";
import { Quality } from "./quality.js";
import { NoDrawing } from "./render/gl.js";
import { Renderer } from "./render/renderer.js";

const $ = (id) => document.getElementById(id);
const options = new URLSearchParams(location.search);
// As in the window of the path tracer
const LOOK = { exposure: 0.95, light: 0.95, turn: 55 };
const BUDGET = 20;       // milliseconds that the simulation may need for one picture; then the scene gets slower
const SLOW_MOTION = 0.2, HOLD = 300;  // speed while N is held, and milliseconds until that begins

function say(text, restart = false) {
  $("message").querySelector("p").textContent = text;
  $("message").querySelector("button").hidden = !restart;
  $("message").hidden = !text;
}

class App {
  static async start(canvas) {
    const app = new App();
    Object.assign(app, { canvas, look: { ...LOOK }, speed: 1, paused: options.get("paused") === "1", quality: new Quality(), clock: 0,
      substeps: 0, pictures: [], costs: [], spheres: [], visible: true, last: null });
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      app.stop("The graphics card took a break.");
    });
    if (!hasSimd()) throw new NoDrawing();
    app.assets = await loadAssets(new URL("bunnies.bin", import.meta.url));
    app.renderer = await Renderer.create(canvas, app.assets);
    app.physics = new Physics(app.assets, (state) => app._receive(state), (text) => {
      console.warn("Soft bodies:", text);
      app.stop("The simulation could not go on.");
    });
    app.show(options.get("scene"));
    addPanel(app, { hidden: options.get("panel") === "0", open: options.get("panel") === "1" });
    app._watch();
    return app;
  }

  get scenes() { return this.assets.scenes.map((s) => s.name); }

  /** A scene from its start, with its own settings. */
  show(name) {
    const find = (n) => this.assets.scenes.find((s) => s.name === n);
    this.scene = find(name) ?? find(this.assets.start);
    this.config = structuredClone(this.scene.config);
    const count = (key, n) => this.scene.bodies.reduce((sum, b) => sum + this.assets.arrays[`${b.mesh}.${key}`].length / n, 0);
    this.sizes = `${count("rest", 3)} vertices, ${count("tets", 4)} tets`;
    this.camera = new Camera(this.scene.views);
    this.state = null;
    this.clock = this.cost = 0;
    this.renderer.show(this.scene);
    this.physics.show(this.scene, {});
    this.stir();
  }

  reset() {
    this.clock = 0;
    this.physics.reset();
    this.stir();
  }

  /** Pause, and go on by one step of 1/60 s. While N is held, slow motion follows. */
  step() {
    this.paused = this.single = true;
    this.heldSince = performance.now();
    this.stir();
  }

  // ------------------------------------------------------------ when to draw
  _watch() {
    new ResizeObserver(([entry]) => {
      const about = [entry.contentRect.width, entry.contentRect.height].map((n) => Math.round(n * window.devicePixelRatio));
      const box = entry.devicePixelContentBoxSize?.[0], exact = box && [box.inlineSize, box.blockSize];  // not in every browser
      this.size = exact && Math.abs(exact[0] - about[0]) < 3 ? exact : about;
      this.wake();
    }).observe(this.canvas);
    new IntersectionObserver((entries) => {  // also tells when a page around this frame scrolls it away
      this.visible = entries.at(-1).isIntersecting;
      this.wake();
    }).observe(this.canvas);
    document.addEventListener("visibilitychange", () => this.wake());
  }

  /** Draw again, if there is something to see. */
  wake() {
    this.dirty = true;
    this._go();
  }

  /** The same, and the bodies move again if they had come to rest. */
  stir() {
    this.stirred = true;
    this.wake();
  }

  get _awake() { return !this.stopped && !document.hidden && this.visible && this.size?.[0] > 0 && this.size[1] > 0; }
  get _slow() { return this.controls?.held.has("n") && performance.now() - this.heldSince > HOLD; }
  /** Do the bodies move, or could they? */
  get _moving() {
    if (this.paused) return this.single || this._slow || this.controls?.held.has("n");
    return !this.state?.resting || this.stirred || this.physics.held;
  }

  _go() {
    if (this.request || !this._awake) return;
    this.last = null;  // the time that has passed while nothing was drawn does not count
    this.request = requestAnimationFrame((now) => this._frame(now));
  }

  _frame(now) {
    this.request = 0;
    if (!this._awake) return;
    const gap = this.last === null ? 0 : now - this.last, elapsed = Math.min(gap / 1000, 0.1), held = this.controls?.held.size > 0;
    this.last = now;
    if (held) {
      this.controls.fly(elapsed);
      this.dirty = true;
    }
    this._simulate(elapsed);
    if (this.dirty && this.state) this._draw(now);
    if (this._moving || held) {
      if (this.quality.after(gap)) this.dirty = true;
      this.request = requestAnimationFrame((next) => this._frame(next));
    } else {
      this.last = null;
      this.afterPicture?.();
    }
  }

  // ------------------------------------------------------------ the simulation
  /** Asks for as many whole substeps as belong to the time that has passed. One request at a time: when the processor is too
   * slow, the clock stops at what fits into a picture, so the scene gets slower and nothing piles up. */
  _simulate(elapsed) {
    const { config } = this, length = config.dt / config.numSubsteps;
    const most = this.cost ? Math.min(Math.max(Math.floor(BUDGET / this.cost), 2), 60) : config.numSubsteps;
    if (!this._moving) this.clock = 0;
    else if (!this.paused || this._slow) this.clock = Math.min(this.clock + elapsed * (this.paused ? SLOW_MOTION : this.speed), most * length);
    if (this.physics.busy) return;
    const count = this.single ? config.numSubsteps : Math.floor(this.clock / length + 0.01);
    if (count < 1) return;
    this.clock = this.single ? 0 : Math.max(this.clock - count * length, 0);
    this.physics.advance(count, config, this.stirred);
    this.single = this.stirred = false;
  }

  _receive(state) {
    if (this.state) this.physics.giveBack(this.state.shape);
    this.state = state;
    this.substeps += state.substeps;
    if (state.substeps) {
      const cost = state.ms / state.substeps;
      this.cost = this.cost ? 0.8 * this.cost + 0.2 * cost : cost;
      this.costs.push(cost);
    }
    const { radii } = this.renderer.skin;
    this.spheres = radii.flatMap((r, k) => [state.centres[3 * k], state.centres[3 * k + 1], state.centres[3 * k + 2], r]);
    this.wake();
    if (this._awake) this._simulate(0);
  }

  // ------------------------------------------------------------ the picture
  _draw(now = performance.now()) {
    this.renderer.resize(...this.quality.canvas(...this.size));
    this.renderer.draw(this.camera, this.state, this.look);
    this.dirty = false;
    this.pictures.push(now);
    if (!this.shown) {
      this.shown = true;
      this.canvas.classList.add("running");
      say("");
    }
    this.afterPicture?.();
  }

  /** The two lines of numbers in the panel, twice a second. */
  times() {
    const now = performance.now(), { config } = this;
    if (this._moving && now - (this.told ?? 0) < 500) return null;
    this.told = now;
    const list = this.pictures.filter((t) => t > now - 1000), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    this.pictures = list;
    const fps = !this._moving ? (this.paused ? "paused" : "at rest")
      : `${list.length > 1 ? (1000 * (list.length - 1) / (list.at(-1) - list[0])).toFixed(1) : 0} fps`;
    if (this.costs.length) this.stepTime = mean(this.costs) * config.numSubsteps;
    this.costs = [];
    const { ms } = this.renderer, scale = this.quality.scale;
    return [`${fps}   step ${(this.stepTime ?? 0).toFixed(1)}${ms === undefined ? "" : `   draw ${ms.toFixed(1)}`} ms`
      + (scale < 1 ? `   drawn at ${Math.round(100 * scale)} %` : ""), `${this.sizes}, ${this.state?.contacts ?? 0} contacts`];
  }

  /** The picture as a file. */
  save() {
    this._draw();
    this.canvas.toBlob((blob) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `softbody-${this.scene.name}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }

  /** For good, with a message. */
  stop(text) {
    if (this.stopped) return;
    this.stopped = true;
    this.physics?.worker.terminate();
    this.canvas.classList.remove("running");
    $("panel").hidden = true;
    say(text, true);
  }
}

/** Does the browser know the instructions that the solver is made of? A small module with two of them. */
function hasSimd() {
  return typeof WebAssembly === "object" && WebAssembly.validate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1,
    0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11));
}

$("message").querySelector("button").addEventListener("click", () => location.reload());
App.start($("view")).then((app) => { window.softbody = app; }, (error) => {  // to play with in the console, and for the tests
  if (error instanceof NoDrawing) say("To see them move, open this page in a browser with WebGL 2.");
  else {
    console.warn("Soft bodies:", error);
    say("The soft bodies could not be loaded.", true);
  }
});
