// Truth by construction: sets of tetrahedra of a grid. The winding of each tetrahedron is known, so a mesh is a solid exactly if every winding is 0 or 1 and no triangle is used twice.
// Neither program under test takes part in the answer. The kind 'crossing' looks for shells that overlap, most of the others are easy.
//   node bin/run.mjs scripts/mesh-oracle.ts <seed> <meshes> <all|crossing> [native/target/release/sceno-native]
import { spawnSync } from 'node:child_process';
import { solidDefect, topology, type Mesh } from '../src/spatial/geometry/mesh.ts';
import { frame, readFrames } from './native-client.ts';
let s = Number(process.argv[2] ?? 1) >>> 0; const target = Number(process.argv[3] ?? 2000);
const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const int = (n: number) => Math.floor(rnd() * n), G = 2, id = (p: number[]) => p[0]! * 9 + p[1]! * 3 + p[2]!;
const pts: number[][] = []; for (let i = 0; i < 27; i++) pts.push([Math.floor(i / 9), Math.floor(i / 3) % 3, i % 3]);
const det = (a: number[], b: number[], c: number[]) => a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]!);
const tets: number[][] = [];
for (let c = 0; c < G ** 3; c++) for (const o of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
  const p = [c >> 2, (c >> 1) & 1, c & 1], t = [id(p)]; for (const a of o) { p[a]!++; t.push(id(p)); }
  if (det(sub(pts[t[1]!]!, pts[t[0]!]!), sub(pts[t[2]!]!, pts[t[0]!]!), sub(pts[t[3]!]!, pts[t[0]!]!)) < 0) [t[2], t[3]] = [t[3]!, t[2]!];
  tets.push(t);
}
const key = (f: number[]) => [...f].sort((a, b) => a - b).join();
const byFace = new Map<string, number[]>(); tets.forEach((t, i) => { for (const f of faces(t)) byFace.set(key(f), [...(byFace.get(key(f)) ?? []), i]); });
function faces(t: number[]) { const [a, b, c, d] = t as [number, number, number, number]; return [[a, c, b], [a, b, d], [b, c, d], [a, d, c]]; }
const near = tets.map((t, i) => faces(t).flatMap((f) => byFace.get(key(f))!).filter((j) => j !== i));
/** Outward boundary of a set, split where it touches itself, so that it is manifold. Null where the split fails. */
function boundary(set: Set<number>): { at: number[]; tri: number[][] } | null {
  const tri: number[][] = [], owner: number[] = []; for (const i of set) for (const f of faces(tets[i]!)) if (byFace.get(key(f))!.filter((j) => set.has(j)).length === 1) { tri.push(f); owner.push(i); }
  const up = tri.flatMap((_, i) => [3 * i, 3 * i + 1, 3 * i + 2]), find = (x: number): number => (up[x] === x ? x : (up[x] = find(up[x]!)));
  const edges = new Map<string, [number, number][]>(); tri.forEach((t, i) => { for (let k = 0; k < 3; k++) { const e = [t[k]!, t[(k + 1) % 3]!].sort((a, b) => a - b).join(); edges.set(e, [...(edges.get(e) ?? []), [i, k]]); } });
  for (const [e, l] of edges) {
    const [x, y] = e.split(',').map(Number) as [number, number], join = ([i, k]: [number, number], [j, h]: [number, number]) => { up[find(3 * i + k)] = find(3 * j + ((h + 1) % 3)); up[find(3 * i + ((k + 1) % 3))] = find(3 * j + h); };
    if (l.length === 2) { join(l[0]!, l[1]!); continue; }
    // Around the edge, faces of one tetrahedron fan of the set (or of the empty fan) belong together.
    const inside = rnd() < 0.5, fan = (from: number, solid: boolean) => { // tets around the edge reachable from `from` through faces holding the edge
      const seen = new Set([from]), todo = [from]; while (todo.length) { const t = todo.pop()!; for (const f of faces(tets[t]!)) if (f.includes(x) && f.includes(y)) for (const j of byFace.get(key(f))!) if (!seen.has(j) && set.has(j) === solid) { seen.add(j); todo.push(j); } } return seen; };
    const rest = [...l];
    while (rest.length) {
      const a = rest.pop()!, across = byFace.get(key(tri[a[0]]!))!.find((j) => !set.has(j));
      if (!inside && across === undefined) return null;
      const f = fan(inside ? owner[a[0]]! : across!, inside), h = rest.findIndex((b) => (inside ? f.has(owner[b[0]]!) : byFace.get(key(tri[b[0]]!))!.some((j) => f.has(j) && !set.has(j))));
      if (h < 0) return null; join(a, rest.splice(h, 1)[0]!);
    }
  }
  const names = new Map<number, number>(), at: number[] = [], out = tri.map((t, i) => t.map((p, k) => { const r = find(3 * i + k); if (!names.has(r)) { names.set(r, at.length); at.push(p); } return names.get(r)!; }));
  return { at, tri: out };
}
const blob = (n: number) => { const set = new Set([int(48)]); for (let k = 0; k < 6 * n && set.size < n; k++) { const l = [...set]; set.add(rnd() < 0.15 ? int(48) : near[l[int(l.length)]!]![0 + int(near[l[0]!]!.length)] ?? int(48)); } return set; };
const crossing = process.argv[4] === 'crossing', program = process.argv[5] ?? 'native/target/release/sceno-native', tally: Record<string, number> = {}, wrong: string[] = []; let done = 0, tries = 0;
type Case = { m: Mesh; solid: boolean }; const cases: Case[] = [];
while (done < target && tries++ < 400 * target) {
  const parts = (crossing ? 2 + int(2) : 1 + int(3)), wind = Array<number>(48).fill(0), used = new Set<string>(), v: number[][] = [], tr: number[][] = []; let ok = true;
  for (let p = 0; p < parts && ok; p++) {
    const set = blob(1 + int(12)), sign = p > 0 && rnd() < (crossing ? 0.1 : 0.4) ? -1 : 1, b = boundary(set); if (!b) { ok = false; break; }
    for (const t of b.tri) { const k = key(t.map((i) => b.at[i]!)); if (used.has(k)) ok = false; used.add(k); }
    const n = v.length; for (const q of b.at) v.push(pts[q]!); for (const t of b.tri) tr.push((sign > 0 ? t : [t[0]!, t[2]!, t[1]!]).map((i) => i + n)); for (const i of set) wind[i]! += sign;
  }
  if (!ok || tr.length > 150) continue;
  const solid = wind.every((w) => w === 0 || w === 1), hi = Math.max(0, ...wind); if (crossing ? (solid ? rnd() < 0.9 : hi < 2) : solid && rnd() < 0.5) continue;
  // An exact affine picture with small whole numbers, and another order of vertices and faces.
  let M: number[][]; do M = [0, 1, 2].map(() => [int(9) - 4, int(9) - 4, int(9) - 4]); while (det(M[0]!, M[1]!, M[2]!) <= 0);
  const o = [int(9), int(9), int(9)], unit = [1, 0.125, 64][int(3)]!, order = v.map((_, i) => i).sort(() => rnd() - 0.5), place = order.map(() => 0); order.forEach((x, i) => { place[x] = i; });
  const m = { vertices: order.map((i) => M.map((r, k) => unit * (o[k]! + r[0]! * v[i]![0]! + r[1]! * v[i]![1]! + r[2]! * v[i]![2]!))), triangles: tr.map((t) => { const k = int(3); return [0, 1, 2].map((j) => place[t[(j + k) % 3]!]!); }).sort(() => rnd() - 0.5) } as unknown as Mesh;
  const t = topology(m); if (!t.watertight) { tally['split did not work'] = (tally['split did not work'] ?? 0) + 1; continue; }
  cases.push({ m, solid }); done++;
}
for (let at = 0; at < cases.length; at += 500) {
  const part = cases.slice(at, at + 500), r = spawnSync(program, [], { maxBuffer: 1 << 28, input: Buffer.concat(part.map((c, i) => frame({ what: 4, id: i + 1, sections: [{ tag: 1, kind: 'f64', data: Float64Array.from(c.m.vertices.flat()) }, { tag: 2, kind: 'u32', data: Uint32Array.from(c.m.triangles.flat()) }] }))) });
  const answers = readFrames(r.stdout); if (answers.length !== part.length) throw new Error(`${answers.length} answers: ${r.stderr}`);
  part.forEach((c, i) => {
    const ts = solidDefect(c.m), says = answers[i]!.sections, rust = says.get(3)?.bytes.toString('utf8') ?? 'null';
    const k = `${c.solid ? 'solid' : 'not solid'} | ts ${ts} | rust ${rust}`; tally[k] = (tally[k] ?? 0) + 1;
    if ((c.solid !== (ts === null) || c.solid !== (rust === 'null')) && wrong.length < 3) wrong.push(JSON.stringify(c.m));
  });
}
console.log(JSON.stringify({ tries, tally, wrong }, null, 1));
if (wrong.length) process.exitCode = 1;
