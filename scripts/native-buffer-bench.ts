/**
 * What it saves to send a geometry once (#326): one question with the geometry, one without it, and the present way in TypeScript,
 * in a random order in every round. The answers come from a formula. benchmarks/native/buffer-reuse.v1.json has the limits.
 *
 *   (cd native && cargo build --release --locked --all-targets)
 *   node bin/run.mjs scripts/native-buffer-bench.ts receipt.json [workload ...]
 *   node bin/run.mjs scripts/native-buffer-bench.ts table receipt.json
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge, quantile, type ReuseManifest, type ReuseReceipt, type ReuseWorkload } from '../src/bench/native/buffer-reuse.ts';
import { fastBoxes, flat, lattice, latticeBoxes, latticeHits } from '../src/bench/native/exercises.ts';
import { fastTopology, frameAnswer, frameMesh, type MeshBuffers } from '../src/bench/native/workloads.ts';
import { digestJson } from '../src/core/digest.ts';
import { BufferSession, type HeldBuffer, type Scope } from '../src/native/buffer-session.ts';
import { describe, encodeFrame, KEY_BYTES, type Tensor, tensor } from '../src/native/frame.ts';
import { callAsk, nativeSpec, sectionsOf, sectionTensor } from '../src/native/program.ts';
import { canonical, PROTOCOL, type Request, readControl } from '../src/native/protocol.ts';
import { NativeWorker } from '../src/native/worker.ts';
import { boxColumns, readFound } from '../src/spatial/geometry/native-boxes.ts';

const root = fileURLToPath(new URL('../', import.meta.url)), program = `${root}native/target/release/sceno-native`, ROUNDS = 20, WARMUP = 3;
const manifest = JSON.parse(readFileSync(`${root}benchmarks/native/buffer-reuse.v1.json`, 'utf8')) as ReuseManifest;
const show = (x: number | null): string => (x === null ? '–' : x >= 100 ? x.toFixed(0) : x.toFixed(2));

function table(receipt: ReuseReceipt): void {
  console.log('| Workload | Sent along, p50 / p95 ms | Held, p50 / p95 ms | TypeScript, p50 / p95 ms | Sent along, times as fast | Held, times as fast | Verdict |\n|---|---|---|---|---|---|---|');
  for (const v of judge(manifest, receipt)) console.log(`| \`${v.workload}\` | ${show(v.p50.cold)} / ${show(v.p95.cold)} | ${show(v.p50.warm)} / ${show(v.p95.warm)} | ${show(v.p50.incumbent)} / ${show(v.p95.incumbent)} | ${show(v.coldSpeedup)} | ${show(v.warmSpeedup)} | ${v.missed.length ? `not met: ${v.missed.join('; ')}` : 'met'} |`);
}

const [file, ...only] = process.argv.slice(2);
if (!file) throw new Error('usage: native-buffer-bench.ts <receipt.json> [workload ...]');
if (file === 'table') { table(JSON.parse(readFileSync(only[0]!, 'utf8')) as ReuseReceipt); process.exit(); }

/** Marsaglia's xorshift with 32 bits. The same seed gives the same order. */
const random = (seed: number) => (n: number): number => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % n; };
const shuffled = <T>(xs: readonly T[], r: (n: number) => number): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = r(i + 1); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; };
function mixed(m: MeshBuffers): MeshBuffers {
  const r = random(1), V = m.positions.length / 3, F = m.triangles.length / 3, name = shuffled(Array.from({ length: V }, (_, i) => i), r), faces = shuffled(Array.from({ length: F }, (_, i) => i), r), positions = new Float64Array(3 * V), triangles = new Uint32Array(3 * F);
  name.forEach((to, from) => positions.set(m.positions.subarray(3 * from, 3 * from + 3), 3 * to));
  faces.forEach((from, to) => { const turn = r(3); for (let k = 0; k < 3; k++) triangles[3 * to + k] = name[m.triangles[3 * from + ((k + turn) % 3)]!]!; });
  return { positions, triangles };
}
/** Boxes by the cells of 4 m that they touch, for a caller who keeps an index in TypeScript too. */
function grid(boxes: Float64Array): (asked: Float64Array) => number[][] {
  const CELL = 4, cells = new Map<number, number[]>(), at = (x: number) => Math.floor(x / CELL) + 1, key = (x: number, y: number, z: number) => (x * 1024 + y) * 1024 + z;
  const each = (b: Float64Array, i: number, f: (k: number) => void) => { for (let x = at(b[i]!); x <= at(b[i + 3]!); x++) for (let y = at(b[i + 1]!); y <= at(b[i + 4]!); y++) for (let z = at(b[i + 2]!); z <= at(b[i + 5]!); z++) f(key(x, y, z)); };
  for (let i = 0; i < boxes.length; i += 6) each(boxes, i, (k) => { const c = cells.get(k); if (c) c.push(i); else cells.set(k, [i]); });
  return (asked) => Array.from({ length: asked.length / 6 }, (_, q) => {
    const hits = new Set<number>(), o = 6 * q;
    each(asked, o, (k) => { for (const i of cells.get(k) ?? []) if (boxes[i]! <= asked[o + 3]! && boxes[i + 3]! >= asked[o]! && boxes[i + 1]! <= asked[o + 4]! && boxes[i + 4]! >= asked[o + 1]! && boxes[i + 2]! <= asked[o + 5]! && boxes[i + 5]! >= asked[o + 2]!) hits.add(i / 6); });
    return [...hits].sort((a, b) => a - b);
  });
}
interface Case { readonly geometry: readonly Tensor[]; /** The questions of round `i`. */ question(i: number): readonly Tensor[]; right(tensors: readonly Tensor[], i: number): boolean; incumbent(i: number): boolean; /** Not judged: a TypeScript index that is kept as well. */ keptIndex?(i: number): boolean }
function made(w: ReuseWorkload): Case {
  if (w.kind === 'mesh') {
    const plain = frameMesh(w.outer!, w.inner!), m = w.order ? mixed(plain) : plain, { volume: _, ...want } = frameAnswer(w.outer!, w.inner!), said = JSON.stringify(want);
    if (want.faces !== w.faces) throw new Error(`${w.id}: ${want.faces} faces`);
    return {
      geometry: [tensor('data_1', 'f64', [m.positions.length], m.positions), tensor('data_2', 'u32', [m.triangles.length], m.triangles)], question: () => [],
      right: (ts) => { const b = sectionsOf(ts).get(1)!.bytes, n = (i: number) => Number(b.readBigUInt64LE(8 * i)); return JSON.stringify({ faces: n(2), edges: n(1), vertices: n(0), components: n(3), watertight: n(13) === 1, genus: n(15) }) === said; },
      incumbent: () => { const a = fastTopology(m); return JSON.stringify({ faces: a.faces, edges: a.edges, vertices: a.vertices, components: a.components, watertight: a.watertight, genus: a.genus }) === said; },
    };
  }
  const side = w.side!, all = latticeBoxes({ side, corners: [] }).boxes, numbers = flat(all);
  if (all.length !== w.boxes) throw new Error(`${w.id}: ${all.length} boxes`);
  // Every round asks about other places, so that nobody can answer from memory.
  const kept = new Map<number, { columns: Tensor[]; asked: Float64Array; want: string }>();
  const at = (i: number) => {
    let q = kept.get(i);
    if (!q) {
      const l = { side, corners: lattice({ side, questions: w.questions! }).corners.map(([x, y, z]) => [(x + 5 * i) % (side - 2), (y + 3 * i) % (side - 2), (z + i) % (side - 2)] as const) }, { asked } = latticeBoxes({ side: 0, corners: l.corners });
      kept.set(i, (q = { columns: boxColumns([], asked.map((box) => ({ ask: 'overlap', box }))).slice(2).map(sectionTensor), asked: flat(asked), want: JSON.stringify(latticeHits(l)) }));
    }
    return q;
  };
  const index = grid(numbers);
  return {
    keptIndex: (i) => JSON.stringify(index(at(i).asked)) === at(i).want,
    geometry: [tensor('data_1', 'f64', [numbers.length], numbers), tensor('data_2', 'u32', [all.length], new Uint32Array(all.length).fill(1))], question: (i) => at(i).columns,
    right: (ts, i) => JSON.stringify(readFound(sectionsOf(ts)).map((q) => q.map((f) => f.item))) === at(i).want,
    incumbent: (i) => JSON.stringify(fastBoxes(numbers, at(i).asked)) === at(i).want,
  };
}

/** Counts what the program asks of the system for memory, from outside, so the program itself stays as it is. */
const COUNTER = `#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
extern void *__libc_malloc(size_t); extern void *__libc_calloc(size_t, size_t); extern void *__libc_realloc(void *, size_t); extern void *__libc_memalign(size_t, size_t);
static unsigned long calls, bytes;
static void add(size_t n) { __atomic_fetch_add(&calls, 1, __ATOMIC_RELAXED); __atomic_fetch_add(&bytes, n, __ATOMIC_RELAXED); }
void *malloc(size_t n) { add(n); return __libc_malloc(n); }
void *calloc(size_t a, size_t b) { add(a * b); return __libc_calloc(a, b); }
void *realloc(void *p, size_t n) { add(n); return __libc_realloc(p, n); }
int posix_memalign(void **p, size_t a, size_t n) { add(n); *p = __libc_memalign(a, n); return *p ? 0 : 12; }
__attribute__((destructor)) static void say(void) { const char *to = getenv("COUNTED"); FILE *f = to ? fopen(to, "w") : NULL; if (f) { fprintf(f, "%lu %lu", calls, bytes); fclose(f); } }
`;
const sha = createHash('sha256').update(readFileSync(program)).digest('hex'), scope: Scope = { accountId: 'bench', projectId: 'bench', scene: { sceneId: 'bench', baseRevision: 1, snapshotSha256: 'a'.repeat(64) }, purpose: 'bench' };
const session = (env: Readonly<Record<string, string>> = {}): BufferSession => { const spec = nativeSpec(program, '/'); return new BufferSession({ spec: { ...spec, env: { ...spec.env, ...env } }, programSha256: sha, authorize: () => 1, budget: { maxWallMs: 60_000, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 29 } }); };
const memory = (pid: number): { rss: number; peak: number } => { const s = readFileSync(`/proc/${pid}/status`, 'utf8'), n = (k: string) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(s)![1]) * 1024; return { rss: n('VmRSS'), peak: n('VmHWM') }; };
const timed = async (f: () => unknown): Promise<number> => { const t = performance.now(); await f(); return performance.now() - t; };
const p50 = (xs: readonly number[]): number => quantile(xs, 0.5)!;
async function samples(f: () => unknown, n = ROUNDS): Promise<number[]> { const ms: number[] = []; for (let i = -WARMUP; i < n; i++) { const t = await timed(f); if (i >= 0) ms.push(t); } return ms; }
const summaries = (stages: Record<string, number[]>, q: number): Record<string, number | null> =>
  Object.fromEntries(Object.entries(stages).map(([name, durations]) => [name, quantile(durations, q)]));

const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8', cwd: root }).trim(), source = { commit: git('rev-parse', 'HEAD'), clean: git('status', '--porcelain') === '' };
const folder = mkdtempSync(join(tmpdir(), 'buffer-reuse-')), results = [];
try {
  writeFileSync(join(folder, 'counter.c'), COUNTER);
  execFileSync('cc', ['-O2', '-shared', '-fPIC', '-o', join(folder, 'counter.so'), join(folder, 'counter.c')]);
  const kernel = manifest.workloads.filter((w) => !only.length || only.includes(w.id));
  for (const w of kernel) {
    const c = made(w), order = random(2 + results.length), op = w.capability, large = (w.faces ?? w.boxes ?? 0) > 500_000;
    const plain = await NativeWorker.start(nativeSpec(program, '/')), held = session(), ms = { cold: [] as number[], warm: [] as number[], incumbent: [] as number[] };
    const ask = async (i: number) => (await plain.ask({ ...callAsk({ op, sections: [] }), tensors: [...c.geometry, ...c.question(i)] })).tensors;
    let wrong = 0, attempts = 0;
    const buffer = held.freeze(scope, w.kind, c.geometry), rss = { empty: memory(plain.pid!).rss, held: 0, after100: 0, peak: 0 };
    await held.ask(buffer, op, c.question(0));
    rss.held = memory(held.pid!).rss;
    for (let i = -WARMUP; i < ROUNDS; i++) for (const kind of shuffled(['cold', 'warm', 'incumbent'] as const, order)) {
      const n = i + WARMUP;
      c.question(n);
      let good = false, tensors: readonly Tensor[] | null = null;
      const t = await timed(async () => { if (kind === 'incumbent') good = c.incumbent(n); else tensors = kind === 'cold' ? await ask(n) : (await held.ask(buffer, op, c.question(n))).tensors; });
      if (tensors) good = c.right(tensors, n);
      attempts++; if (!good) wrong++;
      if (i >= 0) ms[kind].push(t);
    }
    const keptIndex = c.keptIndex ? p50(await samples(() => { if (!c.keptIndex!(0)) wrong++; })) : null;
    // The whole way for 1, 10 and 100 questions: with a new geometry each time, and with the geometry sent once.
    const series = []; let runs = 0;
    for (const q of manifest.queries) {
      const once = async () => { const s = held.freeze({ ...scope, purpose: `series ${runs++}` }, w.kind, c.geometry); for (let i = 0; i < q; i++) await held.ask(s, op, c.question(i)); await held.release(s); };
      const repeat = large ? 1 : 3, all: number[] = [];
      for (let i = 0; i < repeat; i++) all.push(await timed(once));
      // Many questions the slow way take minutes, so from ten on this is ten times the middle of the single ones.
      series.push({ questions: q, sentOnceMs: p50(all), sentEachTimeMs: q * p50(ms.cold), incumbentMs: q * p50(ms.incumbent), sentEachTimeAndIncumbent: 'questions times the p50 of one' });
    }
    for (let i = 0; i < 100; i++) await held.ask(buffer, op, c.question(i % 20));
    ({ rss: rss.after100, peak: rss.peak } = memory(held.pid!));
    const { counts } = held, sentAgain = counts.geometryBytes - (1 + runs) * buffer.bytes;
    // Hold the second request behind the first, with both already queued.
    const queue = await samples(async () => {
      const first = held.ask(buffer, op, c.question(0));
      const second = held.ask(buffer, op, c.question(1));
      await Promise.all([first, second]);
    });
    await plain.close(); await held.close();

    // The parts. What is left of a whole question is the pipe, the wake-up of both processes, and the header.
    const tensors = [...c.geometry, ...c.question(0)], { tensors: _t, ...rest } = callAsk({ op, sections: [] }), request: Request = { ...rest, protocol: PROTOCOL, kind: 'request', requestId: '00000000-0000-4000-8000-000000000001', cancellationId: '00000000-0000-4000-8000-000000000002', buffers: describe(tensors) };
    const path = join(folder, w.id), key = Buffer.alloc(KEY_BYTES, 7), answer = (await (async () => { const p = await NativeWorker.start(nativeSpec(program, '/')); try { return await p.ask({ ...callAsk({ op, sections: [] }), tensors }); } finally { await p.close(); } })());
    writeFileSync(path, Buffer.concat(encodeFrame(request, tensors, key, 1).parts));
    const processSamples = JSON.parse(execFileSync(`${root}native/target/release/examples/held`, [w.kind, path, String(ROUNDS)], { encoding: 'utf8' })) as Record<string, number[]>;
    const control = Buffer.from(canonical(request));
    const callerSamples = {
      hashing: await samples(() => describe(tensors)),
      canonicalJson: await samples(() => canonical(request)),
      parseAndValidate: await samples(() => readControl('request', control)),
      copyPayload: await samples(() => tensors.map((t) => new Uint8Array(t.data))),
      frameAndMac: await samples(() => encodeFrame(request, tensors, key, 1)),
      readingTheAnswer: await samples(() => c.right(answer.tensors, 0)),
    };
    const caller = summaries(callerSamples, 0.5), inside = summaries(processSamples, 0.5);
    const left = p50(ms.cold) - caller['hashing']! - caller['frameAndMac']! - inside['readHashAndUnpack']! - inside['wholeAnswer']!;
    // Memory asked for by one question, as a difference between runs of two lengths.
    const counted = async (run: (s: BufferSession, b: HeldBuffer) => Promise<void>): Promise<[number, number]> => { const to = join(folder, 'counted'), s = session({ LD_PRELOAD: join(folder, 'counter.so'), COUNTED: to }); await run(s, s.freeze(scope, w.kind, c.geometry)); await s.close(); return readFileSync(to, 'utf8').split(' ').map(Number) as [number, number]; };
    const first = await counted(async (s, b) => { await s.ask(b, op, c.question(0)); }), eleven = await counted(async (s, b) => { for (let i = 0; i < 11; i++) await s.ask(b, op, c.question(0)); });
    const plainRuns = async (n: number): Promise<[number, number]> => { const to = join(folder, 'counted'), spec = nativeSpec(program, '/'), p = await NativeWorker.start({ ...spec, env: { ...spec.env, LD_PRELOAD: join(folder, 'counter.so'), COUNTED: to } }); for (let i = 0; i < n; i++) await p.ask({ ...callAsk({ op, sections: [] }), tensors }); await p.close(); return readFileSync(to, 'utf8').split(' ').map(Number) as [number, number]; };
    const one = await plainRuns(1), eleventh = await plainRuns(11), each = (a: [number, number], b: [number, number]) => ({ calls: Math.round((b[0] - a[0]) / 10), bytes: Math.round((b[1] - a[1]) / 10) });
    const r = {
      workload: w.id, ms, attempts, wrong, keptTypeScriptIndexP50Ms: keptIndex, geometryBytes: buffer.bytes, questionBytes: c.question(0).reduce((n, t) => n + t.data.byteLength, 0), geometryBytesSentAgain: sentAgain, heldBytes: await kept(w, c), series,
      queueMs: Math.max(0, p50(queue) - p50(ms.warm)), memory: rss, allocations: { sentAlong: each(one, eleventh), held: each(first, eleven) },
      stagesP50Ms: { caller, process: inside, pipeAndWaking: left },
      stagesP95Ms: { caller: summaries(callerSamples, 0.95), process: summaries(processSamples, 0.95), queuedPair: quantile(queue, 0.95) },
      stageSamplesMs: { caller: callerSamples, process: processSamples, queuedPair: queue },
    };
    results.push(r);
    console.error(`${w.id}: sent along ${show(p50(ms.cold))}, held ${show(p50(ms.warm))}, TypeScript ${show(p50(ms.incumbent))} ms, ${wrong} wrong`);
  }
} finally { rmSync(folder, { recursive: true }); }
/** What the process says that it keeps for this geometry. */
async function kept(w: ReuseWorkload, c: Case): Promise<number> {
  const p = await NativeWorker.start(nativeSpec(program, '/')), text = JSON.stringify({ capabilities: [w.capability], epoch: 1, kind: w.kind, purpose: 'bench', steps: 0 }), base = callAsk({ op: w.capability, sections: [] });
  try { return (JSON.parse((await p.ask({ ...base, caller: { accountId: 'bench', projectId: 'bench' }, scene: scope.scene, capability: { name: 'buffers.hold', version: 1 }, input: { ...base.input, text }, tensors: c.geometry })).response.output!.text) as { bytes: number }).bytes; } finally { await p.close(); }
}
const receipt = {
  schema: 'scenographist-model.native-buffer-reuse-receipt/v1', manifestSha256: digestJson(manifest), commit: source.commit, clean: source.clean && git('status', '--porcelain') === '' && git('rev-parse', 'HEAD') === source.commit, at: new Date().toISOString(),
  host: { cpu: cpus()[0]!.model, cores: cpus().length, memoryBytes: totalmem(), kernel: release(), node: process.version, rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8', cwd: `${root}native` }).trim() }, programSha256: sha, results,
};
writeFileSync(file, `${JSON.stringify(receipt)}\n`);
if (!only.length) table(receipt);
