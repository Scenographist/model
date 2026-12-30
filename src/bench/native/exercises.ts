// The workloads of the second manifest that are no mesh and no empty call. Each one makes its input from whole
// numbers and gets its right answer from a formula, so no program that is measured says what is right.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { digestJson } from '../../core/digest.ts';
import { tensor, type Tensor } from '../../native/frame.ts';
import { sectionTensor } from '../../native/program.ts';
import type { Problem } from '../../spatial/alternatives/contract.ts';
import { boxColumns } from '../../spatial/geometry/native-boxes.ts';
import type { P2 } from '../../spatial/geometry/exact.ts';
import type { Aabb } from '../../spatial/geometry/bounds.ts';

type Size = Readonly<Record<string, number>>;
export const need = (size: Size, name: string): number => { const v = size[name]; if (v === undefined) throw new Error(`the size has no ${name}`); return v; };
export const tensorsSha256 = (all: readonly Tensor[]): string => {
  const h = createHash('sha256');
  for (const t of all) h.update(JSON.stringify([t.name, t.dtype, t.shape])).update(Buffer.from(t.data.buffer, t.data.byteOffset, t.data.byteLength));
  return h.digest('hex');
};
/** The largest error. For right answers above one it is a share of the answer. */
export const largest = (got: ArrayLike<number>, want: ArrayLike<number>): number => {
  if (got.length !== want.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < want.length; i++) { const g = got[i] as number, w = want[i] as number, e = Math.abs(g - w) / Math.max(1, Math.abs(w)); if (!(e <= worst)) worst = Number.isNaN(e) ? Infinity : e; }
  return worst;
};

// Boxes: unit cubes at every second place of a lattice. A question covers three of them in each direction, so 27.
export interface Lattice { readonly side: number; readonly corners: readonly (readonly [number, number, number])[] }
export const lattice = (size: Size): Lattice => { const side = need(size, 'side'), room = side - 2; return { side, corners: Array.from({ length: need(size, 'questions') }, (_, i) => [(7 * i) % room, (11 * i + 3) % room, (13 * i + 5) % room] as const) }; };
export function latticeBoxes({ side, corners }: Lattice): { boxes: Aabb[]; asked: Aabb[] } {
  const boxes: Aabb[] = [];
  for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) for (let z = 0; z < side; z++) boxes.push({ min: [2 * x, 2 * y, 2 * z], max: [2 * x + 1, 2 * y + 1, 2 * z + 1] });
  return { boxes, asked: corners.map(([x, y, z]) => ({ min: [2 * x - 0.5, 2 * y - 0.5, 2 * z - 0.5], max: [2 * x + 5.5, 2 * y + 5.5, 2 * z + 5.5] })) };
}
export const latticeHits = ({ side, corners }: Lattice): number[][] => corners.map(([x, y, z]) => { const out: number[] = []; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) out.push(((x + a) * side + y + b) * side + z + c); return out; });
export const latticeTensors = (l: Lattice): Tensor[] => { const { boxes, asked } = latticeBoxes(l); return boxColumns(boxes, asked.map((box) => ({ ask: 'overlap' as const, box }))).map(sectionTensor); };
/** A loop over flat numbers, written for speed. */
export function fastBoxes(boxes: Float64Array, asked: Float64Array): number[][] {
  const out: number[][] = [];
  for (let q = 0; q < asked.length; q += 6) {
    const a = asked[q]!, b = asked[q + 1]!, c = asked[q + 2]!, d = asked[q + 3]!, e = asked[q + 4]!, f = asked[q + 5]!, hits: number[] = [];
    for (let i = 0, n = 0; i < boxes.length; i += 6, n++) if (boxes[i]! <= d && boxes[i + 3]! >= a && boxes[i + 1]! <= e && boxes[i + 4]! >= b && boxes[i + 2]! <= f && boxes[i + 5]! >= c) hits.push(n);
    out.push(hits);
  }
  return out;
}
export const flat = (boxes: readonly Aabb[]): Float64Array => Float64Array.from(boxes.flatMap((b) => [...b.min, ...b.max]));

// Layouts: a row of plinths, each 0.5 m from its column and asked to keep 1 m. Each has to move 0.5 m and none can do with less.
export function gapProblem(size: Size): Problem {
  const pairs = need(size, 'pairs'), square = (x: number, z: number): P2[] => [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]], room: P2[] = [[0, 0], [12, 0], [12, 6 * pairs], [0, 6 * pairs]];
  const solid = (id: string, outline: P2[], locked: boolean) => ({ id, role: 'object', outline, base: 0, top: 1, opaque: true, locked }), each = Array.from({ length: pairs }, (_, i) => i);
  return {
    scene: { schema: 'sceno.model.route-scene/v1', id: 'gaps', revision: 1, units: 'm', scaleSource: 'authored', rooms: [{ id: 'room', outline: room }], portals: [], routes: [], solids: each.flatMap((i) => [solid(`column-${i}`, square(6, 6 * i + 2), true), solid(`plinth-${i}`, square(4.5, 6 * i + 2), false)]) },
    revision: 1, freedoms: each.map((i) => ({ object: `plinth-${i}`, zone: room, maxMoveM: 2 })), limits: each.map((i) => ({ id: `gap-${i}`, kind: 'separation', objects: [`column-${i}`, `plinth-${i}`], minM: 1 })),
    goals: [{ id: 'still', kind: 'movement', weight: 1, scale: 1 }], outputs: {}, seed: 1, budget: need(size, 'budget'),
  } as unknown as Problem;
}

// Attention where every question is zero: each answer is then the plain mean of the values that are no padding.
export function attention(size: Size): { tensors: Tensor[]; want: Float64Array } {
  const rows = need(size, 'rows'), length = need(size, 'length'), width = need(size, 'width'), values = new Float32Array(rows * length * width), lengths = new Int32Array(rows), want = new Float64Array(rows * width);
  for (let r = 0; r < rows; r++) {
    const n = 1 + ((r * 37) % length); lengths[r] = n;
    for (let t = 0; t < length; t++) for (let k = 0; k < width; k++) {
      // Padding is large, so that one place too many is seen.
      const v = t < n ? (r * 5 + t * 3 + k * 7) % 101 : 1_000_000;
      values[(r * length + t) * width + k] = v;
      if (t < n) want[r * width + k]! += v / n;
    }
  }
  return { tensors: [tensor('values', 'f32', [rows, length, width], values), tensor('lengths', 'i32', [rows], lengths)], want };
}
// One step of learning from zero: the gradient of the mean square error is -2/N times X' y, and all sums are whole numbers.
export function gradient(size: Size): { tensors: Tensor[]; want: Float64Array } {
  const rows = need(size, 'rows'), width = need(size, 'width'), x = new Float64Array(rows * width), y = new Float64Array(rows), sums = new Float64Array(width);
  for (let r = 0; r < rows; r++) {
    y[r] = ((r * 17) % 23) - 11;
    for (let k = 0; k < width; k++) { const v = ((r * (k + 3) + k) % 7) - 3; x[r * width + k] = v; sums[k]! += v * y[r]!; }
  }
  return { tensors: [tensor('x', 'f64', [rows, width], x), tensor('y', 'f64', [rows], y)], want: sums.map((s) => (-2 * s) / rows) };
}

// Light on a floor: intensity times the cosine over the square of the distance. The last lamp has a shade right below it.
export function floorLight(size: Size): { input: { points: number[][]; normals: number[][]; lights: number[][]; triangles: number[][] }; want: Float64Array } {
  const side = need(size, 'side'), lamps = need(size, 'lamps'), others = need(size, 'triangles') - 2, points: number[][] = [], lights: number[][] = [];
  for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) points.push([(12 * x) / side, 0, (12 * z) / side]);
  for (let i = 0; i < lamps - 1; i++) lights.push([(5 * i) % 12, 4 - (i % 3) / 2, (7 * i) % 12, 1000 + 100 * i]);
  lights.push([6, 5, 6, 5000]);
  const triangles = [[4, 4.9, 4, 8, 4.9, 4, 8, 4.9, 8], [4, 4.9, 4, 8, 4.9, 8, 4, 4.9, 8]];
  // Below the floor, so in nobody's way, but every one of them has to be ruled out.
  for (let i = 0; i < others; i++) triangles.push([i % 12, -1, (i * 5) % 12, (i % 12) + 0.5, -1, (i * 5) % 12, i % 12, -1.5, ((i * 5) % 12) + 0.5]);
  const want = new Float64Array(points.length * lamps);
  points.forEach(([x, , z], p) => { lights.forEach(([a, h, c, candela], l) => { if (l < lamps - 1) { const d2 = (a! - x!) ** 2 + h! ** 2 + (c! - z!) ** 2; want[p * lamps + l] = (candela! * h!) / (d2 * Math.sqrt(d2)); } }); });
  return { input: { points, normals: points.map(() => [0, 1, 0]), lights, triangles }, want };
}
// Rays straight up into a field of cubes at known heights. Every fifth ray goes up between them and meets nothing.
export function cubeRays(size: Size): { input: { rays: number[][]; boxes: number[][] }; want: ([number, number] | null)[] } {
  const side = need(size, 'side'), height = (i: number, j: number): number => 1 + ((7 * i + 13 * j) % 16) / 4, boxes: number[][] = [], rays: number[][] = [], want: ([number, number] | null)[] = [];
  for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) boxes.push([2 * i, height(i, j), 2 * j, 2 * i + 1, height(i, j) + 1, 2 * j + 1]);
  for (let k = 0; k < need(size, 'rays'); k++) {
    const i = (3 * k) % side, j = (5 * k + 1) % side, misses = k % 5 === 0;
    rays.push([2 * i + (misses ? 1.5 : 0.5), 0, 2 * j + 0.5, 0, 1, 0, 1000]); want.push(misses ? null : [i * side + j, height(i, j)]);
  }
  return { input: { rays, boxes }, want };
}

// Declarations with made-up names. Each has one word that no other has, so there is one right place for each question.
const SOUNDS = ['bak', 'dor', 'fim', 'gul', 'hep', 'jat', 'kor', 'lum', 'mip', 'nok', 'pab', 'rud', 'sif', 'tog', 'vub', 'wex', 'yad', 'zim', 'cop', 'quit'] as const;
export const word = (i: number): string => `${SOUNDS[i % 20]}${SOUNDS[Math.floor(i / 20) % 20]}${SOUNDS[Math.floor(i / 400) % 20]}`;
export const PER_FILE = 50;
export interface Declaration { readonly symbol: string; readonly path: string; readonly line: number; readonly text: string }
export const declarations = (size: Size): Declaration[] => Array.from({ length: need(size, 'declarations') }, (_, i) => {
  const symbol = `make${word(i)[0]!.toUpperCase()}${word(i).slice(1)}`, shared = word(7000 + (i % 300));
  return { symbol, path: `src/part-${Math.floor(i / PER_FILE)}.ts`, line: 3 * (i % PER_FILE) + 1, text: `export function ${symbol}() {\n  return combine('${shared}', '${word(i)}');\n}` };
});
/** Which declaration each question is about. The first ones are withheld from the person who asks. */
export const asked = (size: Size): number[] => Array.from({ length: need(size, 'questions') }, (_, q) => (q * 97 + 11) % need(size, 'declarations'));
export const question = (i: number): string => `Where is ${word(i)} put together with ${word(7000 + (i % 300))}?`;

export const inputDigest = (value: unknown): string => digestJson(value);
