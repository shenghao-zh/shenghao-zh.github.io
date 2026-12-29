// Watches how regularly the browser shows pictures, and chooses how much is drawn for one.
const MAX_PIXELS = 3.2e6;     // also a fast card needs no more
const LEAST_PIXELS = 1.2e5;
const PERIOD = 24;            // pictures between two decisions, or fewer if they take
const MILLISECONDS = 800;
const LEVELS = [[1, 0], [0.85, 0], [0.7, 0], [0.7, 1], [0.55, 1], [0.4, 1]];  // part of width and height, number in DETAILS
const LAST = LEVELS.length - 1;

export class Quality {
  constructor() { Object.assign(this, { level: 0, gaps: [], wait: 1, patience: 6, sum: 0, tried: 0, before: null }); }

  /** Size of the canvas in pixels, the part of it that is drawn, and the number of the details. */
  canvas(width, height) {
    const most = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
    const w = Math.round(width * most), h = Math.round(height * most), [scale, detail] = LEVELS[this.level];
    this.scale = Math.min(1, Math.max(scale, Math.sqrt(LEAST_PIXELS / (w * h))));
    return [w, h, this.scale, detail];
  }

  /** gap: milliseconds between two pictures that the browser wanted. Returns whether something has changed. */
  after(gap) {
    if (gap <= 0) return false;
    this.gaps.push(gap);
    this.sum += gap;
    if (this.gaps.length < PERIOD && !(this.sum > MILLISECONDS && this.gaps.length > 2)) return false;
    const middle = this.gaps.sort((a, b) => a - b)[this.gaps.length >> 1], level = this.level;
    this.gaps = [];
    this.sum = 0;
    this.gap = middle;
    this._decide(middle);
    return level !== this.level;
  }

  _decide(gap) {
    if (this.wait-- > 0) return;  // the first pictures, or a pause after a decision
    this.wait = 0;
    if (gap > 1000 / 50) {
      if (this.rose) this.patience *= 2;  // that was too much
      this.rose = false;
      this.before ??= { level: this.level, gap };
      if (this.level < LAST) this.level = this.tried++ < 2 && gap < 60 ? this.level + 1 : LAST;
      else if (gap < 45 && gap > 0.9 * this.before.gap && this.before.level < LAST) {  // it did not help, so the drawing is not the reason
        this.level = this.before.level;
        this.wait = 60;
        this.tried = 0;
        this.before = null;
      }
    } else {
      this.tried = 0;
      this.before = null;
      this.rose = false;
      if (this.level > 0 && gap < 1000 / 56) {
        if ((this.good = (this.good ?? 0) + 1) < this.patience) return;
        this.level--;
        this.rose = true;
      }
      this.good = 0;
    }
  }
}
