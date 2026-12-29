// A camera on a sphere around a target, like the one of the windows, and the few vector functions that it needs.

export const NEAR = 0.1, FAR = 120;
export const add = (a, b, s = 1) => a.map((x, k) => x + s * b[k]);
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const normalize = (a) => a.map((x) => x / Math.hypot(...a));
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

export class Camera {
  /** views: the cameras of a scene, each { position, lookat, fov }. */
  constructor(views) {
    this.views = views;
    this.aspect = 16 / 9;
    this.use(0);
  }

  use(number) {
    const { position, lookat, fov } = this.views[this.view = number % this.views.length], d = add(position, lookat, -1);
    this.target = [...lookat];
    this.distance = Math.hypot(...d);
    this.yaw = Math.atan2(d[0], d[2]);
    this.pitch = Math.asin(d[1] / this.distance);
    this.fov = fov;
  }
  next() { this.use(this.view + 1); }

  /** A narrow picture steps back, so that the same width fits in. */
  get far() { return this.distance * Math.max(1, 1.25 / this.aspect); }

  get eye() {
    const c = Math.cos(this.pitch);
    const e = add(this.target, [c * Math.sin(this.yaw), Math.sin(this.pitch), c * Math.cos(this.yaw)], this.far);
    return [e[0], Math.max(e[1], 0.05), e[2]];
  }

  /** Right, up and forward. */
  axes() {
    const w = normalize(add(this.target, this.eye, -1)), u = normalize(cross(w, [0, 1, 0]));
    return [u, cross(u, w), w];
  }

  /** Direction through a place in the picture, from (0, 0) at the top left to (1, 1). Its length along the view is 1. */
  ray(x, y) {
    const [u, v, w] = this.axes(), h = Math.tan(this.fov * Math.PI / 360);
    return add(add(w, u, (2 * x - 1) * h * this.aspect), v, (1 - 2 * y) * h);
  }

  /** dx, dy: in heights of the picture. */
  turn(dx, dy) {
    this.yaw -= 3.5 * dx;
    this.pitch = clamp(this.pitch + 3.5 * dy, -0.2, 1.5);
  }

  /** The target stays under the pointer. */
  pan(dx, dy) {
    const [u, v] = this.axes(), k = 2 * this.far * Math.tan(this.fov * Math.PI / 360);
    this.target = add(add(this.target, u, -k * dx), v, k * dy);
  }

  zoom(notches) { this.distance = clamp(this.distance * 0.9 ** notches, 0.5, 40); }

  /** Move together with the target, but not into the floor. Parts of the distance: fast far away, slow close up. */
  fly(right, up, ahead) {
    const [u, , w] = this.axes(), d = this.distance;
    const step = add(add([0, up * d, 0], u, right * d), w, ahead * d), height = this.target[1] + this.far * Math.sin(this.pitch);
    step[1] = Math.max(step[1], Math.min(0.05 - height, 0));
    this.target = add(this.target, step);
  }

  /** Column by column, for WebGL. */
  viewProjection() {
    const [u, v, w] = this.axes(), e = this.eye, f = 1 / Math.tan(this.fov * Math.PI / 360), k = (FAR + NEAR) / (FAR - NEAR);
    const rows = [[...u.map((x) => x * f / this.aspect), -dot(u, e) * f / this.aspect], [...v.map((x) => x * f), -dot(v, e) * f],
      [...w.map((x) => x * k), -dot(w, e) * k - 2 * FAR * NEAR / (FAR - NEAR)], [...w, -dot(w, e)]];
    return [0, 1, 2, 3].flatMap((c) => rows.map((r) => r[c]));
  }
}
