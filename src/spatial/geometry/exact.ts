/**
 * Exact rational arithmetic and the exact predicates the references are built
 * on. Every finite double is a rational number, so for finite input the signs
 * and values here are mathematically exact, not tolerance-based.
 *
 * Written from the definitions. Nothing here is imported or copied from the
 * product: its geometry code is the candidate these references judge.
 */
import { GeometryError } from './contract.ts';

const abs = (x: bigint) => (x < 0n ? -x : x);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}
const bitLength = (x: bigint) => (x === 0n ? 0 : abs(x).toString(2).length);

/** Denominators above this are worth reducing before they grow further. */
const LARGE = 1n << 2048n;

/**
 * An exact rational with a positive denominator. Doubles have power-of-two
 * denominators, where one always divides the other, so sums and products stay
 * small without a gcd. Fractions are reduced after a division, when they grow
 * large, and when printed.
 */
export class Q {
  readonly n: bigint;
  readonly d: bigint;
  constructor(n: bigint, d = 1n) {
    if (d === 0n) throw new GeometryError('DIVISION_BY_ZERO', 'zero denominator');
    if (d < 0n) [n, d] = [-n, -d];
    this.n = n;
    this.d = d;
  }
  reduced(): Q {
    const g = this.d === 1n ? 1n : gcd(this.n, this.d);
    return g === 1n ? this : new Q(this.n / g, this.d / g);
  }
  /** The exact value of a double: 0.1 becomes 3602879701896397/2^55, not 1/10. */
  static of(x: number): Q {
    if (typeof x !== 'number' || !Number.isFinite(x)) throw new GeometryError('NON_FINITE', `${String(x)} is not a finite number`);
    let d = 1n;
    // Doubling is exact for every finite double with a fractional part.
    while (!Number.isInteger(x)) {
      x *= 2;
      d *= 2n;
    }
    return new Q(BigInt(x), d);
  }
  /** The exact value of a decimal literal: '0.1' is 1/10. Use it for authored dimensions. */
  static dec(s: string): Q {
    const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
    if (!m) throw new GeometryError('MALFORMED_INPUT', `not a decimal literal: ${s}`);
    const f = m[3] ?? '';
    const n = BigInt(m[2] + f);
    return new Q(m[1] ? -n : n, 10n ** BigInt(f.length));
  }
  add(o: Q): Q {
    if (this.d === o.d) return new Q(this.n + o.n, this.d);
    if (this.d % o.d === 0n) return new Q(this.n + o.n * (this.d / o.d), this.d);
    if (o.d % this.d === 0n) return new Q(this.n * (o.d / this.d) + o.n, o.d);
    return new Q(this.n * o.d + o.n * this.d, this.d * o.d).reduced();
  }
  sub(o: Q): Q { return this.add(o.neg()); }
  mul(o: Q): Q {
    const d = this.d * o.d;
    return d > LARGE ? new Q(this.n * o.n, d).reduced() : new Q(this.n * o.n, d);
  }
  div(o: Q): Q { return new Q(this.n * o.d, this.d * o.n).reduced(); }
  neg() { return new Q(-this.n, this.d); }
  abs() { return this.n < 0n ? this.neg() : this; }
  sign(): -1 | 0 | 1 { return this.n > 0n ? 1 : this.n < 0n ? -1 : 0; }
  cmp(o: Q): -1 | 0 | 1 { const l = this.n * o.d, r = o.n * this.d; return l > r ? 1 : l < r ? -1 : 0; }
  eq(o: Q) { return this.n * o.d === o.n * this.d; }
  /** Nearest double to within one unit in the last place. */
  toNumber(): number {
    if (this.n === 0n) return 0;
    const shift = 64 - (bitLength(this.n) - bitLength(this.d));
    const q = shift >= 0 ? (this.n << BigInt(shift)) / this.d : this.n / (this.d << BigInt(-shift));
    let x = Number(q), k = -shift;
    // Scale in steps: 2 ** k alone can overflow or underflow.
    for (; k > 1000; k -= 1000) x *= 2 ** 1000;
    for (; k < -1000; k += 1000) x *= 2 ** -1000;
    return x * 2 ** k;
  }
  toString() { const { n, d } = this.reduced(); return d === 1n ? `${n}` : `${n}/${d}`; }
}
export const ZERO = new Q(0n);
export const ONE = new Q(1n);
export const qmin = (a: Q, b: Q) => (a.cmp(b) <= 0 ? a : b);
export const qmax = (a: Q, b: Q) => (a.cmp(b) >= 0 ? a : b);

export type P2 = readonly [number, number];
export type P3 = readonly [number, number, number];
export type Q2 = readonly [Q, Q];
export type Q3 = readonly [Q, Q, Q];

export const q2 = (p: P2): Q2 => [Q.of(p[0]), Q.of(p[1])];
export const q3 = (p: P3): Q3 => [Q.of(p[0]), Q.of(p[1]), Q.of(p[2])];
export const toP2 = (p: Q2): P2 => [p[0].toNumber(), p[1].toNumber()];
export const toP3 = (p: Q3): P3 => [p[0].toNumber(), p[1].toNumber(), p[2].toNumber()];
export const eq2 = (a: Q2, b: Q2) => a[0].eq(b[0]) && a[1].eq(b[1]);
export const eq3 = (a: Q3, b: Q3) => a[0].eq(b[0]) && a[1].eq(b[1]) && a[2].eq(b[2]);

export const sub2 = (a: Q2, b: Q2): Q2 => [a[0].sub(b[0]), a[1].sub(b[1])];
export const cross2 = (a: Q2, b: Q2) => a[0].mul(b[1]).sub(a[1].mul(b[0]));
export const dotQ = (a: Q2, b: Q2) => a[0].mul(b[0]).add(a[1].mul(b[1]));
export const lerp2 = (a: Q2, b: Q2, t: Q): Q2 => [a[0].add(b[0].sub(a[0]).mul(t)), a[1].add(b[1].sub(a[1]).mul(t))];

export const sub3 = (a: Q3, b: Q3): Q3 => [a[0].sub(b[0]), a[1].sub(b[1]), a[2].sub(b[2])];
export const add3 = (a: Q3, b: Q3): Q3 => [a[0].add(b[0]), a[1].add(b[1]), a[2].add(b[2])];
export const dot3 = (a: Q3, b: Q3) => a[0].mul(b[0]).add(a[1].mul(b[1])).add(a[2].mul(b[2]));
export const cross3 = (a: Q3, b: Q3): Q3 => [
  a[1].mul(b[2]).sub(a[2].mul(b[1])),
  a[2].mul(b[0]).sub(a[0].mul(b[2])),
  a[0].mul(b[1]).sub(a[1].mul(b[0])),
];
export const lerp3 = (a: Q3, b: Q3, t: Q): Q3 => add3(a, sub3(b, a).map((x) => x.mul(t)) as unknown as Q3);

/** Sign of the turn a → b → c: 1 anticlockwise, −1 clockwise, 0 collinear. */
export const orient2 = (a: Q2, b: Q2, c: Q2) => cross2(sub2(b, a), sub2(c, a)).sign();
/** Six times the signed volume of tetrahedron abcd: positive when d is on the (b−a)×(c−a) side. */
export const det3 = (a: Q3, b: Q3, c: Q3, d: Q3) => dot3(cross3(sub3(b, a), sub3(c, a)), sub3(d, a));
export const orient3 = (a: Q3, b: Q3, c: Q3, d: Q3) => det3(a, b, c, d).sign();
