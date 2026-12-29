// Mouse, touch and keyboard, as in the windows. In a frame of another page the scrolling of that page must go on working:
// the wheel zooms only after a click into the view (until the pointer leaves) or with ctrl, one finger beside the bodies
// scrolls, and keys only arrive after a click into the frame.
import { add, dot } from "./camera.js";

const GRAB_RADIUS = 0.28;

/** app: { camera, physics, spheres, canvas, wake(), stir() }. keys: { key: function }.
 * Returns { release(), held: the keys that are down now }. */
export function addControls(app, keys) {
  const { canvas } = app, pointers = new Map(), held = new Set(), embedded = window !== window.top;
  let mode = null;       // "pull", "turn", "pan", "pinch", or "ask" until it is known what was hit
  let depth = 0;         // distance of the point that is pulled, in units of the ray
  let last = null;       // place of the pointer that pulls
  let wheelZooms = !embedded;
  canvas.style.touchAction = embedded ? "pan-y" : "none";

  const ray = (e) => {
    const r = canvas.getBoundingClientRect();
    return app.camera.ray((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  };
  /** Is there probably a body? From the spheres that follow the bodies, without asking the solver. */
  const guess = (e) => {
    const s = app.spheres, way = ray(e), eye = app.camera.eye, q = dot(way, way);
    for (let k = 0; k < s.length; k += 4) {
      const d = add([s[k], s[k + 1], s[k + 2]], eye, -1), t = dot(d, way) / q, off = add(d, way, -t);
      if (t > 0 && dot(off, off) < (1.5 * s[k + 3]) ** 2) return true;
    }
    return false;
  };
  const release = () => {
    app.physics.release();
    mode = null;
    canvas.style.cursor = "";
  };

  async function pull(e) {
    last = e;
    const eye = app.camera.eye, way = ray(e), hit = await app.physics.pick(eye, way);
    if (mode !== "ask") return;  // released in the meantime
    if (!hit) {
      mode = "turn";
      return;
    }
    mode = "pull";
    depth = hit.distance;
    app.physics.grab(hit.body, add(eye, way, depth), GRAB_RADIUS);
    follow();
    canvas.style.cursor = "grabbing";
    app.stir();
  }
  /** The held point stays under the pointer, also when the camera moves, but not below the floor. */
  function follow() {
    if (mode !== "pull") return;
    const p = add(app.camera.eye, ray(last), depth);
    app.physics.moveGrab([p[0], Math.max(p[1], 0), p[2]]);
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") wheelZooms = true;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer has gone already */ }
    pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    if (pointers.size > 1) {
      release();
      mode = "pinch";
    } else if (e.button === 1 || e.shiftKey) mode = "pan";
    else if (e.button === 0 && guess(e)) {
      mode = "ask";
      pull(e);
    } else mode = "turn";
  });

  canvas.addEventListener("pointermove", (e) => {
    const before = pointers.get(e.pointerId);
    if (!before) {
      if (e.pointerType === "mouse") canvas.style.cursor = !e.shiftKey && guess(e) ? "grab" : "";
      return;
    }
    const size = () => { const [a, b] = pointers.values(); return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };
    const h = canvas.clientHeight, dx = (e.clientX - before.clientX) / h, dy = (e.clientY - before.clientY) / h;
    const apart = mode === "pinch" && size();
    Object.assign(before, { clientX: e.clientX, clientY: e.clientY });
    if (mode === "pull" || mode === "ask") {
      last = e;
      follow();
    } else if (mode === "turn") app.camera.turn(dx, dy);
    else if (mode === "pan") app.camera.pan(dx, dy);
    else if (mode === "pinch") {
      app.camera.zoom(Math.log(apart / Math.max(size(), 1)) / Math.log(0.9));
      app.camera.pan(dx / 2, dy / 2);
    }
    app.wake();
  });

  const end = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (mode === "pull") app.stir();
    release();
    if (pointers.size === 1) mode = "turn";
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });  // no automatic scrolling

  // A finger on a body pulls it, and two fingers move the view: then the page around must not scroll.
  canvas.addEventListener("touchstart", (e) => {
    if (e.touches.length > 1 || guess(e.touches[0])) e.preventDefault();
  }, { passive: false });

  canvas.addEventListener("wheel", (e) => {
    if (!wheelZooms && !e.ctrlKey) return;
    e.preventDefault();
    const lines = e.deltaMode === 0 ? e.deltaY / 100 : e.deltaMode === 1 ? e.deltaY / 3 : e.deltaY;
    app.camera.zoom(-Math.max(-3, Math.min(3, e.ctrlKey ? 4 * lines : lines)));
    follow();
    app.wake();
  }, { passive: false });
  canvas.addEventListener("pointerleave", () => { wheelZooms = !embedded; });

  // ------------------------------------------------------------ keys
  const HELD = ["w", "a", "s", "d", "pageup", "pagedown", "+", "=", "-", "n"];
  window.addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase(), at = e.target;
    if (e.ctrlKey || e.metaKey || e.altKey || at.matches?.("input[type=text], select")) return;  // somebody types
    if (key === " " && at.matches?.("button, summary")) return;                                   // it presses the button
    if (key.startsWith("page") && at.matches?.("input")) return;                                  // it moves the slider
    if (!HELD.includes(key) && !keys[key]) return;
    e.preventDefault();
    if (HELD.includes(key)) held.add(key);
    if (!e.repeat) keys[key]?.();
    app.wake();
  });
  window.addEventListener("keyup", (e) => held.delete(e.key.toLowerCase()));
  window.addEventListener("blur", () => {
    wheelZooms = !embedded;
    held.clear();
    pointers.clear();
    release();
  });

  /** Moves the camera while keys are down. */
  function fly(seconds) {
    const on = (...names) => Number(names.some((k) => held.has(k))), way = 0.6 * seconds;
    app.camera.fly(way * (on("d") - on("a")), way * (on("pageup") - on("pagedown")), way * (on("w") - on("s")));
    app.camera.zoom(8 * seconds * (on("+", "=") - on("-")));
    follow();
  }

  return { release, held, fly };
}
