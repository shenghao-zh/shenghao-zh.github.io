// The panel with the options and names of the desktop windows, and the keys.
import { addControls } from "./controls.js";
import { Num, written } from "./options.js";

const $ = (id) => document.getElementById(id);

const KEYS = [["left drag", "pull a body, or orbit"], ["right drag", "orbit"], ["middle drag", "pan (or shift + drag)"],
  ["wheel, + -", "zoom (in a frame: after a click)"], ["W A S D", "fly ahead, left, back, right"], ["page up/down", "fly up, down"],
  ["two fingers", "zoom, pan"], ["space", "pause / continue"], ["N", "single step (hold: slow motion)"], ["R", "reset the scene"],
  ["1 2 3", "choose a scene"], ["C", "next camera of the scene"], ["P", "save a picture"], ["H", "hide this panel"]];

/** Adds a slider with a field for typing. get, set: of the value. Returns a function that shows the value again. */
function addNumber(parent, name, number, get, set) {
  const row = document.createElement("div"), slider = document.createElement("input"), field = document.createElement("input");
  const label = document.createElement("label");
  row.className = "number";
  Object.assign(slider, { type: "range", min: 0, max: 1, step: "any" });
  slider.setAttribute("aria-label", name);
  Object.assign(field, { type: "text", inputMode: "text", autocomplete: "off", spellcheck: false, id: `n-${name.replace(/\W+/g, "-")}` });
  label.htmlFor = field.id;
  label.textContent = name;
  row.append(slider, field, label);
  parent.append(row);
  let shown = null;
  const show = (force = false) => {
    const value = get();
    if (!force && (value === shown || document.activeElement === field)) return;
    shown = value;
    field.value = written(value);
    slider.value = number.place(value);
    slider.setAttribute("aria-valuetext", field.value);
  };
  const take = () => {
    if (field.value === written(get())) return;  // not touched: keep the digits that are not shown
    const value = number.read(field.value);
    if (value !== null) set(value);
    show(true);
  };
  slider.addEventListener("input", () => {
    set(number.at(Number(slider.value)));
    shown = get();
    field.value = written(shown);
    slider.setAttribute("aria-valuetext", field.value);
  });
  field.addEventListener("focus", () => field.select());
  field.addEventListener("mousedown", (e) => {  // the click that begins must not take the selection away, as in Firefox
    if (document.activeElement === field) return;
    e.preventDefault();
    field.focus();
    field.select();
  });
  field.addEventListener("change", take);
  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter") take();
    else if (e.key === "Escape") show(true);
    else return;
    field.blur();
  });
  return show;
}

export function addPanel(app, { hidden, open }) {
  const numbers = [], keys = {};
  const refresh = () => {
    $("pause").textContent = app.paused ? "Continue" : "Pause";
    $("scene").value = app.scene.name;
    for (const show of numbers) show();
  };
  const act = (action) => () => { action(); refresh(); app.wake(); };
  const show = (name) => { app.controls.release(); app.show(name); };
  const actions = {
    pause: act(() => { app.paused = !app.paused; }),
    reset: act(() => { app.controls.release(); app.reset(); }),
    camera: act(() => app.camera.next()),
  };
  for (const [id, action] of Object.entries(actions)) $(id).addEventListener("click", action);
  app.scenes.forEach((name, k) => {
    $("scene").add(new Option(name, name));
    keys[k + 1] = act(() => show(name));
  });
  $("scene").addEventListener("change", () => { act(() => show($("scene").value))(); $("scene").blur(); });

  app.controls = addControls(app, { ...keys, " ": actions.pause, r: actions.reset, c: actions.camera, n: act(() => app.step()),
    p: () => app.save(), h: () => { $("panel").hidden = !$("panel").hidden; } });

  const step = $("step"), { held } = app.controls;  // like the key
  step.addEventListener("pointerdown", () => { held.add("n"); act(() => app.step())(); });
  for (const end of ["pointerup", "pointerleave", "pointercancel"]) step.addEventListener(end, () => held.delete("n"));
  step.addEventListener("click", (e) => { if (e.detail === 0) act(() => app.step())(); });  // with the keyboard

  // ------------------------------------------------------------ numbers
  const add = (parent, name, get, set) => numbers.push(addNumber($(parent), name, new Num(app.assets.numbers[name]), get, (v) => { set(v); app.wake(); }));
  const solver = (name, key) => add("solver", name, () => app.config[key], (v) => { app.config[key] = v; app.stir(); });
  const look = (name, key) => add("image", name, () => app.look[key], (v) => { app.look[key] = v; });
  add("solver", "zoom (distance)", () => app.camera.distance, (v) => { app.camera.distance = v; });
  add("solver", "speed", () => app.speed, (v) => { app.speed = v; });
  solver("edge compliance", "edgeCompliance");
  solver("volume compliance", "volCompliance");
  solver("damping 1/s", "kdamp");
  solver("friction", "friction");
  solver("restitution", "restitution");
  add("solver", "gravity", () => app.config.gravity[1], (v) => { app.config.gravity = [0, v, 0]; app.stir(); });
  look("exposure", "exposure");
  look("light", "light");
  look("light turn", "turn");

  for (const [key, what] of KEYS) {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = key;
    dd.textContent = what;
    $("keys").append(dt, dd);
  }

  // ------------------------------------------------------------ size and folding
  let size = 1;
  const resize = (by) => () => {
    size = Math.min(1.8, Math.max(0.7, size * by));
    $("panel").style.fontSize = `${13 * size}px`;
  };
  $("smaller").addEventListener("click", resize(1 / 1.12));
  $("larger").addEventListener("click", resize(1.12));
  const fold = (isOpen) => {
    $("options").hidden = !isOpen;
    $("title").setAttribute("aria-expanded", isOpen);
  };
  $("title").addEventListener("click", () => fold($("options").hidden));
  fold(open);
  $("panel").hidden = hidden;
  refresh();

  /** After each picture; only does something while the panel is open. */
  app.afterPicture = () => {
    if ($("options").hidden || $("panel").hidden) return;
    for (const s of numbers) s();
    const t = app.times();
    if (t) [$("times").textContent, $("counts").textContent] = t;
  };
}
