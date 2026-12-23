export interface Coefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function pass(kind: 'low' | 'high', frequency: number, rate: number): Coefficients {
  const w = (2 * Math.PI * frequency) / rate;
  const alpha = Math.sin(w) / Math.SQRT2; // Butterworth, Q = 1/sqrt(2)
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const edge = kind === 'low' ? (1 - cos) / 2 : (1 + cos) / 2;
  return {
    b0: edge / a0,
    b1: (kind === 'low' ? 2 * edge : -2 * edge) / a0,
    b2: edge / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}
export const lowPass = (f: number, rate: number) => pass('low', f, rate);
export const highPass = (f: number, rate: number) => pass('high', f, rate);

export class Biquad {
  private readonly c: Coefficients;
  private z1 = 0;
  private z2 = 0;
  constructor(c: Coefficients) {
    this.c = c;
  }
  next(x: number): number {
    const { c } = this;
    const y = c.b0 * x + this.z1;
    this.z1 = c.b1 * x - c.a1 * y + this.z2;
    this.z2 = c.b2 * x - c.a2 * y;
    return y;
  }
}
