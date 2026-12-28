/** Layout search in Rust and in TypeScript on the same questions: node bin/run.mjs scripts/native-layouts-benchmark.ts <sceno-native> [--native] */
import { spawnSync } from 'node:child_process';
import { cpus } from 'node:os';
import { findAlternatives, type Goal, type Limit, type Problem } from '../src/spatial/alternatives/index.ts';
import { layoutQuestion, type NativeProblem, type NativeResult } from '../src/spatial/alternatives/native.ts';
import type { P2 } from '../src/spatial/geometry/exact.ts';
import { containment } from '../src/spatial/geometry/polygon.ts';
import { SCENE_SCHEMA, type RouteScene } from '../src/spatial/routes/contract.ts';
import { assess } from '../src/spatial/routes/index.ts';
import { planQuestion, readPlanFacts } from '../src/spatial/routes/native.ts';
import { frame, readFrames, text } from './native-client.ts';

const program = process.argv[2]!, only = process.argv.includes('--native');
const rect = (x0: number, z0: number, x1: number, z1: number): P2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const solid = (id: string, outline: P2[], locked = false) => ({ id, role: locked ? 'wall' as const : 'object' as const, outline, base: 0, top: 1, opaque: true, locked });
/** Two boxes in a room with a column, and `extra` small ones along the far wall. */
function question(budget: number, extra: number, way: boolean): Problem {
  const solids = [solid('column', rect(4.5, 3.5, 5.5, 4.5), true), solid('a', rect(1, 1, 2, 2)), solid('b', rect(2.5, 1, 3.5, 2)), ...Array.from({ length: extra }, (_, i) => solid(`x${i}`, rect(0.05 + 0.1 * (i % 99), 7.4 + 0.1 * Math.floor(i / 99), 0.1 + 0.1 * (i % 99), 7.45 + 0.1 * Math.floor(i / 99))))];
  const foot = { diameterM: 0.9, marginM: 0, heightM: 1.8 }, limits: Limit[] = [...['a', 'b'].map((o): Limit => ({ id: `${o}-column`, kind: 'separation', objects: [o, 'column'], minM: 1.2 })), { id: 'a-b', kind: 'separation', objects: ['a', 'b'], minM: 1 }, ...(way ? [{ id: 'way', kind: 'passage' as const, from: [0.6, 3] as P2, to: [9.4, 5] as P2, footprint: foot }] : [])];
  const goals: Goal[] = [{ id: 'pa', kind: 'placement', object: 'a', at: [7.1, 4.6], weight: 1, scale: 1 }, { id: 'pb', kind: 'placement', object: 'b', at: [5.3, 6.2], weight: 1, scale: 1 }, { id: 'move', kind: 'movement', weight: 0.1, scale: 1 }];
  return { scene: { schema: SCENE_SCHEMA, id: 'bench', revision: 1, units: 'm', scaleSource: 'authored', portals: [], routes: [], rooms: [{ id: 'room', outline: rect(0, 0, 10, 8) }], solids }, revision: 1, seed: 1, budget, outputs: {}, limits, goals, freedoms: ['a', 'b'].map((object) => ({ object, zone: rect(0, 0, 10, 7.3), maxMoveM: 12 })) };
}
const tried = (r: { effort?: Readonly<Record<'baseline' | 'search', { tried: number }>> | null }) => (r.effort ? r.effort.baseline.tried + r.effort.search.tried : 0);
const show = (ms: number[]) => { const s = [...ms].sort((a, b) => a - b), at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))]!; return `p50 ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms`; };
function native(p: NativeProblem, times: number) {
  const ms: number[] = [];
  let answer!: NativeResult;
  for (let i = 0; i < times; i++) {
    const input = frame({ what: 7, id: 1, sections: [text(1, layoutQuestion(p))] }), t = performance.now(), r = spawnSync(program, [], { input, maxBuffer: 1 << 28 });
    ms.push(performance.now() - t);
    const a = readFrames(r.stdout)[0]!;
    if (a.what) throw new Error(a.sections.get(2)!.bytes.toString());
    answer = JSON.parse(a.sections.get(1)!.bytes.toString()) as NativeResult;
  }
  return { ms, answer };
}
console.log(`${cpus()[0]!.model}, Node ${process.version}`);
for (const [name, budget, extra, way, times] of [['3 solids, 400 tries', 400, 0, false, 20], ['3 solids, 400 tries, way', 400, 0, true, 10], ['500 solids, 400 tries', 400, 497, false, 10], ['500 solids, 100 tries, way', 100, 497, true, 5], ['3 solids, 100,000 tries', 100_000, 0, false, 3]] as const) {
  const p = question(budget, extra, way), n = native({ ...p, keep: 10_000, ...(budget > 2000 ? { grid: 21 } : {}) }, times), count = tried(n.answer as never), p50 = [...n.ms].sort((a, b) => a - b)[Math.floor(n.ms.length / 2)]!;
  console.log(`${name}: native ${show(n.ms)}, ${count} layouts, ${((1000 * p50) / count).toFixed(1)} µs each, ${n.answer.status}`);
  if (only || budget > 2000) continue;
  // The reference is slow with many solids: fewer tries, and the time for each.
  const small = extra ? question(way ? 1 : 3, extra, way) : p, t = performance.now(), r = findAlternatives(small), ms = performance.now() - t;
  console.log(`${' '.repeat(name.length)}  reference ${ms.toFixed(0)} ms, ${tried(r)} layouts, ${(ms / Math.max(1, tried(r))).toFixed(2)} ms each, ${r.status}`);
}

// Facts about a plan (#224): 20 rooms in two rows, the solids among them, and 20 drawn routes from room to room.
function plan(solids: number): RouteScene {
  const rooms = Array.from({ length: 20 }, (_, i) => ({ id: `room${i}`, outline: rect(6 * (i % 10), 6 * Math.floor(i / 10), 6 * (i % 10) + 6, 6 * Math.floor(i / 10) + 6) }));
  const portals = rooms.flatMap((_, i) => (i % 10 === 9 ? [] : [{ id: `door${i}`, rooms: [`room${i}`, `room${i + 1}`] as const, jambs: [[6 * (i % 10) + 6, 6 * Math.floor(i / 10) + 2.4], [6 * (i % 10) + 6, 6 * Math.floor(i / 10) + 3.6]] as const, provenance: 'measured' as const }]));
  const things = Array.from({ length: solids }, (_, i) => { const x = 0.2 + ((i * 7) % 290) / 5, z = 6 * (i % 2) + 0.2 + ((i * 3) % 7) / 5; return solid(`x${i}`, rect(x, z, x + 0.3, z + 0.3)); });
  return { schema: SCENE_SCHEMA, id: 'plan', revision: 1, units: 'm', scaleSource: 'authored', rooms, portals, solids: things, routes: rooms.map((r, i) => ({ id: `route${i}`, name: r.id, points: [[6 * (i % 10) + 1, 6 * Math.floor(i / 10) + 3], [6 * (i % 10) + (i % 10 === 9 ? 5 : 9), 6 * Math.floor(i / 10) + 3]] as P2[] })) };
}
const walker = { diameterM: 0.9, marginM: 0.1, heightM: 1.8 };
for (const n of [50, 500]) {
  const p = plan(n), ms: number[] = [];
  let bytes: number[] = [], answers = '';
  for (let i = 0; i < 20; i++) {
    const t = performance.now(), q = planQuestion(p, 1, walker), input = frame({ what: 14, id: 1, sections: [text(1, q)] });
    const run = spawnSync(program, [], { input, maxBuffer: 1 << 28 });
    if (run.status !== 0) throw new Error(run.stderr.toString() || "native process failed");
    const [a] = readFrames(run.stdout);
    if (!a || a.what !== 0) throw new Error(a?.sections.get(1)?.bytes.toString() ?? "no answer");
    const f = readPlanFacts(a.sections, q);
    ms.push(performance.now() - t);
    if (f.status !== 'facts') throw new Error(f.status);
    bytes = [input.byteLength, run.stdout.byteLength]; answers = f.routes.map((r) => r.clearance!.answer).join(' ');
  }
  console.log(`facts of 20 rooms, ${n} solids, 20 routes: native ${show(ms)}, ${bytes[0]} bytes in, ${bytes[1]} out`);
  if (only) continue;
  const t = performance.now();
  for (const s of p.solids) for (const r of p.rooms) containment(s.outline, r.outline);
  const between = performance.now(), want = p.routes.map((r) => assess(p, { revision: 1, travel: { routeId: r.id, footprint: walker } }).claims.at(-1)!.answer).join(' ');
  console.log(`  reference: ${(between - t).toFixed(0)} ms for what stands in which room, ${(performance.now() - between).toFixed(0)} ms for the routes, ${want === answers ? 'the same answers' : 'OTHER ANSWERS'}`);
}
