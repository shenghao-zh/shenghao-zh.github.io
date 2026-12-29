// The simulation, in a thread of its own so that the page never waits for it. One request, one answer: the page asks for
// some substeps, and gets the new shape of all bodies.
import { Solver } from "./solver.js";

const LOST = -4, BACK = 3;  // a body that has fallen off the edge of the floor to this height comes back from above
const STILL = 0.004;        // less than this is no movement: a pixel or so
const CALM = 2;             // seconds without movement until the bodies count as resting

let started;             // promise of the solver; everything else waits for it
let solver, old, calm = 0;

async function compile() {
  const url = new URL("solver.wasm", import.meta.url), answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  return WebAssembly.compile(await answer.arrayBuffer());  // not while it streams: that needs the right type from the server
}

/** Sends the state to the page. shape: an old buffer of the page, to be used again. */
function answer(shape, ms = 0, substeps = 0) {
  const state = solver.follow();
  if (shape?.length !== state.shape.length) shape = new Float32Array(state.shape.length);
  shape.set(state.shape);
  const centres = state.centres.slice(), perBody = centres.length / 3 / solver.scene.bodies.length;
  if (old?.length !== centres.length || centres.some((c, k) => Math.abs(c - old[k]) > STILL)) {
    old = centres;
    calm = 0;
  } else calm += substeps * solver.config.dt / solver.config.numSubsteps;
  solver.scene.bodies.forEach((_, b) => { if (centres[3 * b * perBody + 1] < LOST) solver.putBack(b, BACK); });
  postMessage({ type: "state", shape, centres, contacts: solver.contacts, resting: calm > CALM, ms, substeps }, [shape.buffer]);
}

const actions = {
  show({ scene, options }) { solver.show(scene, options); old = null; answer(); },
  advance({ substeps, config, shape, stir }) {
    if (stir) calm = 0;
    Object.assign(solver.config, config);
    const begin = performance.now();
    solver.advance(substeps);
    answer(shape, performance.now() - begin, substeps);
  },
  reset() { solver.reset(); old = null; answer(); },
  setState({ x, v }) { solver.setState(x, v); old = null; answer(); },
  pick({ origin, way }) { postMessage({ type: "picked", hit: solver.pick(origin, way) }); },
  grab({ body, point, radius }) { calm = 0; solver.grab(body, point, radius); },
  moveGrab({ point }) { solver.moveGrab(point); },
  release() { calm = 0; solver.release(); },
  read() { postMessage({ type: "read", ...solver.read() }); },
};

onmessage = async ({ data }) => {
  try {
    if (data.type === "start") started = compile().then((module) => Solver.create(module, data.assets));
    solver = await started;
    actions[data.type]?.(data);
  } catch (e) {
    postMessage({ type: "error", text: String(e?.stack ?? e) });
  }
};
