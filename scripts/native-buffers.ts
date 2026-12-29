/**
 * What a question costs when the program already holds the geometry (#326), against a first question and against TypeScript.
 * benchmarks/native/buffers/manifest.v1.json has the inputs and limits, and was committed before the first run.
 *
 *   (cd native && cargo build --release --locked --all-targets)
 *   node bin/run.mjs scripts/native-buffers.ts [receipt.json]     about three minutes; one after the other, so that nothing disturbs the times
 *   node bin/run.mjs scripts/native-buffers.ts --only topology-100k   one part, for a quick look and without a receipt
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeHost } from '../src/bench/hardware/host.ts';
import { fastBoxes, flat, latticeBoxes, latticeHits } from '../src/bench/native/exercises.ts';
import { fastTopology, frameAnswer, frameMesh, meshSha256 } from '../src/bench/native/workloads.ts';
import { digestJson } from '../src/core/digest.ts';
import { BufferSession, Geometry, type Scope } from '../src/native/buffer-session.ts';
import { describe, encodeFrame, KEY_BYTES } from '../src/native/frame.ts';
import { countsOf } from '../src/native-operations/mesh.ts';
import { type Call, callAsk, nativeSpec, type Section, sectionsOf } from '../src/native/program.ts';
import { digestBytes, PROTOCOL, type Request } from '../src/native/protocol.ts';
import { type Ask, NativeWorker, type Reply } from '../src/native/worker.ts';
import { boxColumns, readFound } from '../src/spatial/geometry/native-boxes.ts';

interface Manifest {
  readonly rounds: number; readonly warmup: number; readonly seed: number; readonly uses: readonly number[];
  readonly topology: readonly { readonly id: string; readonly outer: number; readonly inner: number; readonly faces: number }[];
  readonly boxes: { readonly sides: readonly number[]; readonly questions: readonly number[] };
  readonly limits: Readonly<Record<'warmSpeedup' | 'warmPayloadBytes' | 'warmControlBytes' | 'wrongAnswers' | 'peakGrowth', { readonly value: number }>>;
}
const root = fileURLToPath(new URL('../', import.meta.url)), PROGRAM = `${root}native/target/release/sceno-native`, STAGES = `${root}native/target/release/examples/stages`;
const manifestText = readFileSync(`${root}benchmarks/native/buffers/manifest.v1.json`, 'utf8'), manifest = JSON.parse(manifestText) as Manifest, limits = manifest.limits, only = process.argv[2] === '--only' ? process.argv[3] ?? '' : null, file = only === null ? process.argv[2] : undefined;
const at = (ms: readonly number[], q: number): number => [...ms].sort((a, b) => a - b)[Math.min(ms.length - 1, Math.floor(ms.length * q))]!;
const spread = (ms: readonly number[]) => ({ p50: Number(at(ms, 0.5).toFixed(3)), p95: Number(at(ms, 0.95).toFixed(3)) });
let state = manifest.seed;
const random = (): number => { state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff; return state / 0x80000000; };
const shuffled = <T>(xs: readonly T[]): T[] => { const out = [...xs]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; };
const scope: Scope = { accountId: 'benchmark', projectId: 'benchmark', purpose: 'benchmark', scene: { sceneId: 'made-up', baseRevision: 1, snapshotSha256: '0'.repeat(64) } };
/** The bytes of one request as it is sent, with a fixed key and ids. */
const KEY = Buffer.alloc(KEY_BYTES, 7), ID = '00000000-0000-4000-8000-000000000001';
const requestOf = ({ tensors = [], signal: _, ...rest }: Ask): Request => ({ ...rest, protocol: PROTOCOL, kind: 'request', requestId: ID, cancellationId: ID, buffers: describe(tensors) });

/** What went over, counted at the one place where everything goes over. */
let watched: { control: number; payload: number }[] = [], watching = false;
const start = async (): Promise<NativeWorker> => {
  const w = await NativeWorker.start(nativeSpec(PROGRAM, '/')), ask = w.ask.bind(w);
  w.ask = (a) => { if (watching) watched.push({ control: encodeFrame(requestOf(a), a.tensors ?? [], KEY, 1).parts[1]!.length, payload: (a.tensors ?? []).reduce((n, t) => n + t.data.length, 0) }); return ask(a); };
  return w;
};
const session = (): BufferSession => new BufferSession({ start, rights: { epoch: () => 1, allows: () => true } });
const need = (r: Reply): Reply => { if (r.response.status !== 'completed') throw new Error(`the program refused: ${r.response.error?.code}`); return r; };

interface Subject { readonly id: string; readonly things: number; readonly inputSha256: string; readonly geometry: Geometry; readonly call: Call; readonly questions: readonly Section[]; typescript(): unknown; right(answer: unknown): boolean; read(r: Reply): unknown }
async function measure(s: Subject) {
  const cold = await start(), own = session(), warmAsk = () => own.ask({ scope, geometry: s.geometry, op: s.call.op, questions: s.questions });
  const ms = { typescript: [] as number[], cold: [] as number[], warm: [] as number[] }, inside = { cold: [] as number[], warm: [] as number[] };
  let wrong = 0;
  const from = performance.now();
  if (!s.right(s.read(need((await warmAsk()).reply)))) wrong++;
  const firstMs = performance.now() - from;
  const ways = {
    typescript: async () => { const t = performance.now(), a = s.typescript(); return { took: performance.now() - t, ok: s.right(a) }; },
    cold: async () => { const t = performance.now(), r = need(await cold.ask(callAsk(s.call))), took = performance.now() - t; return { took, ok: s.right(s.read(r)), r }; },
    warm: async () => { const t = performance.now(), { reply, reused } = await warmAsk(), took = performance.now() - t; return { took, ok: reused && s.right(s.read(need(reply))), r: reply }; },
  };
  for (let i = -manifest.warmup; i < manifest.rounds; i++) for (const way of shuffled(['typescript', 'cold', 'warm'] as const)) {
    const x = await ways[way]();
    if (!x.ok) wrong++;
    if (i < 0) continue;
    ms[way].push(x.took);
    if (way !== 'typescript') inside[way].push((x as unknown as { r: Reply }).r.response.usage.wallMs);
  }
  watched = []; watching = true;
  const bytes = { warm: 0, cold: s.geometry.bytes + s.questions.reduce((n, q) => n + q.data.byteLength, 0) };
  bytes.warm = (await warmAsk()).sentBytes;
  watching = false;
  const controlBytes = Math.max(...watched.map((w) => w.control));
  await Promise.all([cold.close(), own.close()]);
  const p = { typescript: spread(ms.typescript), cold: spread(ms.cold), warm: spread(ms.warm) }, over = (a: number, b: number): number => Number((a / b).toFixed(2));
  const row = {
    id: s.id, things: s.things, inputSha256: s.inputSha256, content: s.geometry.content, ms: p, firstMs: Number(firstMs.toFixed(3)), insideMs: { cold: at(inside.cold, 0.5), warm: at(inside.warm, 0.5) },
    coldSpeedup: over(p.typescript.p50, p.cold.p50), warmSpeedup: over(p.typescript.p50, p.warm.p50), warmAgainstCold: over(p.cold.p50, p.warm.p50), payloadBytes: bytes, newQuestionBytes: s.questions.reduce((n, q) => n + q.data.byteLength, 0), warmControlBytes: controlBytes, wrong, raw: { typescript: ms.typescript.map(round3), cold: ms.cold.map(round3), warm: ms.warm.map(round3) },
  };
  const met = row.warmSpeedup >= limits.warmSpeedup.value && row.payloadBytes.warm - row.newQuestionBytes <= limits.warmPayloadBytes.value && controlBytes <= limits.warmControlBytes.value && wrong <= limits.wrongAnswers.value;
  console.log(`${s.id.padEnd(22)} TypeScript ${show(p.typescript)}  first ${show(p.cold)}  held ${show(p.warm)} ms  ${row.warmSpeedup}x ${met ? 'met' : 'not met'}, wrong ${wrong}`);
  return { ...row, met };
}
const round3 = (x: number): number => Number(x.toFixed(3)), show = (x: { p50: number; p95: number }): string => `${x.p50.toFixed(2)} / ${x.p95.toFixed(2)}`.padEnd(17);

/** One intake and then `n` questions, in a process of its own, and the most memory that it ever had. */
async function uses(s: Subject, n: number, repeats: number) {
  const ms: number[] = [];
  let peak = 0;
  for (let i = 0; i < repeats; i++) {
    const own = session(), started = await own.ask({ scope, geometry: new Geometry(s.geometry.kind, [{ tag: 1, kind: 'f64', data: new Float64Array(9) }, { tag: 2, kind: 'u32', data: Uint32Array.of(0, 1, 2) }]), op: 'mesh.topology' });
    need(started.reply);
    const t = performance.now();
    for (let j = 0; j < n; j++) { const r = need((await own.ask({ scope, geometry: s.geometry, op: s.call.op, questions: s.questions })).reply); peak = Math.max(peak, r.response.usage.peakMemoryBytes ?? 0); }
    ms.push(performance.now() - t);
    await own.close();
  }
  return { uses: n, repeats, p50: round3(at(ms, 0.5)), peakBytes: peak };
}
/** The parts of a first question, each timed on its own with the same bytes. */
function stages(s: Subject, folder: string) {
  const ask = callAsk(s.call), request = requestOf(ask), tensors = ask.tensors ?? [], timed = (f: () => unknown) => { const all: number[] = []; for (let i = -3; i < manifest.rounds; i++) { const t = performance.now(); f(); if (i >= 0) all.push(performance.now() - t); } return spread(all); };
  const path = join(folder, 'frame');
  writeFileSync(path, Buffer.concat(encodeFrame(request, tensors, KEY, 1).parts));
  const r = spawnSync(STAGES, [path, String(manifest.rounds)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  const inside = JSON.parse(r.stdout) as { p50p95: Record<string, [number, number]>; peakMb: number }, of = (k: string) => { const [p50, p95] = inside.p50p95[k]!; return { p50: round3(p50), p95: round3(p95) }; };
  return {
    callerSha256: timed(() => describe(tensors)), callerDocumentAndMac: timed(() => encodeFrame(request, tensors, KEY, 1)), oneCopy: timed(() => tensors.map((t) => t.data.slice())),
    programReadAndSha256: of('readAndHash'), programCopyAndCheckNumbers: of('copyOut'), programValidateAgain: of('validate'), kernel: of('topology'), programAnswer: of('describe'),
  };
}

const topologySubjects = function* (): Generator<Subject> {
  for (const { id, outer, inner, faces } of manifest.topology) {
    const m = frameMesh(outer, inner), { volume: _, ...want } = frameAnswer(outer, inner), sections: Section[] = [{ tag: 1, kind: 'f64', data: m.positions }, { tag: 2, kind: 'u32', data: m.triangles }];
    if (want.faces !== faces) throw new Error(`${id} has ${want.faces} faces`);
    yield { id, things: faces, inputSha256: meshSha256(m), geometry: new Geometry('mesh', sections), call: { op: 'mesh.topology', sections }, questions: [], typescript: () => fastTopology(m), read: (r) => countsOf(sectionsOf(r.tensors)), right: (a) => Object.entries(want).every(([k, v]) => (a as Record<string, unknown>)[k] === v) };
  }
};
const boxSubjects = function* (): Generator<Subject> {
  for (const side of manifest.boxes.sides) {
    const room = side - 2, all = { side, corners: Array.from({ length: Math.max(...manifest.boxes.questions) }, (_, i) => [(7 * i) % room, (11 * i + 3) % room, (13 * i + 5) % room] as const) }, { boxes, asked } = latticeBoxes(all), hits = latticeHits(all), numbers = flat(boxes);
    const columns = boxColumns([], asked.map((box) => ({ ask: 'overlap' as const, box }))), held: Section[] = [{ tag: 1, kind: 'f64', data: numbers }, { tag: 2, kind: 'u32', data: new Uint32Array(boxes.length).fill(1) }], geometry = new Geometry('boxes', held);
    for (const n of manifest.boxes.questions) {
      const questions: Section[] = [{ tag: 3, kind: 'u32', data: (columns[2].data as Uint32Array).slice(0, 4 * n) }, { tag: 4, kind: 'f64', data: (columns[3].data as Float64Array).slice(0, 10 * n) }], some = flat(asked.slice(0, n)), want = digestJson(hits.slice(0, n));
      yield { id: `boxes-${boxes.length}-ask-${n}`, things: boxes.length, inputSha256: digestBytes(new Uint8Array(numbers.buffer)), geometry, call: { op: 'boxes.ask', sections: [...held, ...questions] }, questions, typescript: () => fastBoxes(numbers, some), read: (r) => readFound(sectionsOf(r.tensors)).map((f) => f.map((x) => x.item)), right: (a) => digestJson(a) === want };
    }
  }
};

const git = (...a: string[]): string => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim(), clean = git('status', '--porcelain') === '', commit = git('rev-parse', 'HEAD');
const folder = mkdtempSync(join(tmpdir(), 'sceno-buffers-')), rows: object[] = [];
let wrong = 0;
try {
  const w = await start(), empty: number[] = [];
  for (let i = -3; i < manifest.rounds; i++) { const t = performance.now(); need(await w.ask(callAsk({ op: 'native.describe', sections: [] }))); if (i >= 0) empty.push(performance.now() - t); }
  await w.close();
  const nothing = spread(empty);
  console.log(`a question about nothing: ${show(nothing)} ms`);
  for (const s of topologySubjects()) {
    if (only !== null && !s.id.startsWith(only)) continue;
    const row = await measure(s), parts = stages(s, folder), many = [];
    for (const n of manifest.uses) many.push(await uses(s, n, s.things > 500_000 ? 1 : 5));
    const growth = round3(many.at(-1)!.peakBytes / many[0]!.peakBytes), first = many.map((m) => ({ ...m, asFirstQuestions: round3(m.uses * row.ms.cold.p50), typescript: round3(m.uses * row.ms.typescript.p50) }));
    for (const m of first) console.log(`  ${String(m.uses).padStart(3)} uses: ${m.p50.toFixed(1)} ms with intake, ${m.asFirstQuestions.toFixed(1)} as first questions, ${m.typescript.toFixed(1)} in TypeScript`);
    for (const [k, v] of Object.entries(parts)) console.log(`  ${k.padEnd(28)} ${show(v)}`);
    console.log(`  peak grows by ${growth}${growth <= limits.peakGrowth.value ? '' : ', which is too much'}`);
    rows.push({ ...row, uses: first, peakGrowth: growth, peakGrowthMet: growth <= limits.peakGrowth.value, stages: parts });
    wrong += row.wrong;
  }
  for (const s of boxSubjects()) { if (only !== null && !s.id.startsWith(only)) continue; const row = await measure(s); rows.push(row); wrong += row.wrong; }
  if (file) writeFileSync(file, `${JSON.stringify({ schema: 'scenographist-model.buffer-reuse-receipt/v1', manifestSha256: digestBytes(Buffer.from(manifestText)), commit, clean: clean && git('rev-parse', 'HEAD') === commit, at: new Date().toISOString(), programSha256: digestBytes(readFileSync(PROGRAM)), host: describeHost(), node: process.version, unit: 'ms', emptyQuestion: nothing, rows })}\n`);
} finally { rmSync(folder, { recursive: true }); }
// Slow is a result. A wrong answer is a failure.
if (wrong) process.exitCode = 1;
