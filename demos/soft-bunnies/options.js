// The numbers in the panel, with the behaviour of options.py. What the sliders reach and what may be typed is taken from there by
// make_assets.py.

export class Num {
  /** low, high: ends of the slider. typed: the limits for typing. log: the slider sets the exponent. */
  constructor(ranges) { Object.assign(this, ranges); }

  /** Where the slider stands, from 0 to 1. */
  place(value) {
    const f = this.log ? Math.log10 : (x) => x, v = Math.min(Math.max(value, this.low), this.high);
    return (f(v) - f(this.low)) / (f(this.high) - f(this.low));
  }

  /** The value for a place of the slider, rounded to what a hand can choose. */
  at(place) {
    if (!this.log) return Math.round(1000 * (this.low + place * (this.high - this.low))) / 1000 + 0;
    return Number((this.low * (this.high / this.low) ** place).toPrecision(3));
  }

  /** The value that was typed, moved inside the limits; null if it is not a number. */
  read(text) {
    const value = text.trim() === "" ? NaN : Number(text.trim().replace(",", "."));
    return Number.isNaN(value) ? null : Math.min(Math.max(value, this.typed[0]), this.typed[1]);
  }
}

/** All digits that single precision has, and never an exponent: 0.00001 */
export function written(value) {
  let digits = 1;
  while (digits < 9 && Math.fround(value.toPrecision(digits)) !== Math.fround(value)) digits++;
  const short = Number(value.toPrecision(digits)), after = short === 0 ? 0 : digits - 1 - Math.floor(Math.log10(Math.abs(short)));
  return short.toFixed(Math.min(Math.max(after, 0), 20)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}
