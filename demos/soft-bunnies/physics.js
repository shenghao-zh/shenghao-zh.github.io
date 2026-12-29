// The page's side of worker.js.

export class Physics {
  /** onState is called with each new state, onError with a text when it cannot go on. */
  constructor(assets, onState, onError) {
    const arrays = Object.fromEntries(Object.entries(assets.arrays).filter(([name]) => !/^(arena|light)|\.skin/.test(name)));
    this.worker = new Worker(new URL("worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }) => this._receive(data);
    this.worker.onerror = (e) => onError(e.message ?? "worker");
    Object.assign(this, { onState, onError, asked: 0, busy: false, spare: [], picks: [], reads: [], held: false });
    this._send({ type: "start", assets: { ...assets, arrays } });
  }

  _send(message, moved = []) { this.worker.postMessage(message, moved); }

  _receive(data) {
    if (data.type === "error") this.onError(data.text);
    else if (data.type === "picked") this.picks.shift()?.(data.hit);
    else if (data.type === "read") this.reads.shift()?.(data);
    else if (--this.asked === 0) {  // else a newer one is on its way, perhaps of another scene
      this.busy = false;
      this.onState(data);
    }
  }

  _ask(message, moved) {  // for messages that are answered with a state
    this.asked++;
    this.busy = true;
    this._send(message, moved);
  }

  show(scene, options) {
    this.scene = scene;
    this.spare = [];
    this.held = false;
    this._ask({ type: "show", scene, options });
  }
  reset() { this._ask({ type: "reset" }); }
  setState(x, v) { this._ask({ type: "setState", x, v }); }
  /** stir: something has changed, so the bodies do not count as resting. */
  advance(substeps, config, stir) {
    const shape = this.spare.pop();
    this._ask({ type: "advance", substeps, config, shape, stir }, shape ? [shape.buffer] : []);
  }
  /** The page does not need the numbers of a state any more. */
  giveBack(shape) { if (this.spare.length < 2) this.spare.push(shape); }

  /** The first body on a ray before the arena: { body, distance }, or null. */
  pick(origin, way) {
    this._send({ type: "pick", origin, way });
    return new Promise((resolve) => this.picks.push(resolve));
  }
  read() {
    this._send({ type: "read" });
    return new Promise((resolve) => this.reads.push(resolve));
  }
  grab(body, point, radius) { this.held = true; this._send({ type: "grab", body, point, radius }); }
  moveGrab(point) { if (this.held) this._send({ type: "moveGrab", point }); }
  release() { if (this.held) this._send({ type: "release" }); this.held = false; }
}
