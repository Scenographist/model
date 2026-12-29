// Runs the workloads of src/bench/native/exercises.ts against the real programs. scripts/native-bench.ts calls it.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Workload } from '../src/bench/native/manifest.ts';
import * as x from '../src/bench/native/exercises.ts';
import { digestJson, sha256 } from '../src/core/digest.ts';
import { type PlanAsk, plannerDigest, plannerRank, plannerSpec } from '../src/native-operations/planner.ts';
import { tensor, type Tensor } from '../src/native/frame.ts';
import { nativeSpec, sectionsOf, sectionTensor, text } from '../src/native/program.ts';
import { digestBytes } from '../src/native/protocol.ts';
import { type Ask, NativeWorker, type Reply, type WorkerSpec } from '../src/native/worker.ts';
import { CodeIndex } from '../src/retrieval/code-index.ts';
import { subjectOf, symbolChunks } from '../src/retrieval/corpus.ts';
import { NativeRetrieval, startRetrieval } from '../src/retrieval/native.ts';
import { idOf } from '../src/spatial/alternatives/check.ts';
import { layoutQuestion, type NativeResult } from '../src/spatial/alternatives/native.ts';
import { readFound } from '../src/spatial/geometry/native-boxes.ts';

export interface Attempted { readonly ms: number; readonly seen: Record<string, unknown>; readonly error?: number; readonly peakBytes?: number | null; readonly insideMs?: number }
export interface Session {
  readonly program: { readonly name: string; readonly version: string; readonly sha256: string };
  device: { readonly kind: 'cpu' | 'software-gpu' | 'gpu'; readonly name: string };
  readonly evidence: 'fixture' | 'computed' | 'model';
  once(): Promise<Attempted>;
  end(): Promise<void>;
}
export interface Exercise { readonly inputSha256: string; readonly baseline?: () => Record<string, unknown>; start(): Promise<Session> }
export interface Places { readonly root: string; readonly native: string; readonly retrieval: string; readonly job: string; readonly python: string; readonly torch: string }

const cpu = { kind: 'cpu', name: 'cpu' } as const, sha = '0'.repeat(64), fileSha = (path: string): string => digestBytes(readFileSync(path));
const refused = (code: string): never => { throw Object.assign(new Error(code), { code }); };
const now = (): number => performance.now();
/** Up to the bound counts as right, and then the bound itself is what is compared with the frozen answer. */
const within = (w: Workload, error: number): number => { const bound = w.expected!['within'] as number; return error <= bound ? bound : error; };

/** A process on the shared channel. `judge` runs after the clock has stopped. */
export const plannerInput = (rows: readonly { readonly sample: unknown; readonly labels: unknown }[]): string => digestJson(rows.map(({ sample, labels }) => ({ sample, labels })));
async function channel(spec: WorkerSpec, program: { name: string; version: string; sha256: string }, w: Workload, name: string, make: () => readonly Tensor[], judge: (reply: Reply) => Pick<Attempted, 'seen' | 'error'>): Promise<Session> {
  const worker = await NativeWorker.start(spec);
  return { program, device: cpu, evidence: spec.evidence[0]!, end: () => worker.close(), once: async () => {
    const from = now(), reply = await worker.ask(question(w, name, make())), ms = now() - from, { status, error, usage } = reply.response;
    if (status !== 'completed') return refused(error?.code ?? status);
    return { ms, ...judge(reply), peakBytes: usage.peakMemoryBytes ?? null, insideMs: usage.wallMs };
  } };
}
const question = (w: Workload, name: string, tensors: readonly Tensor[]): Ask => ({
  caller: { accountId: 'benchmark', projectId: null }, scene: null, capability: { name, version: 1 }, profile: { id: 'benchmark', revision: '1', sha256: sha },
  budget: { maxWallMs: w.timeoutMs, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 28 }, input: { schemaId: name, schemaSha256: sha, text: '{}' }, output: { schemaId: name, schemaSha256: sha }, tensors,
});
const numbers = (t: Tensor): Float64Array | Float32Array => { const b = Uint8Array.from(Buffer.from(t.data.buffer, t.data.byteOffset, t.data.byteLength)); return t.dtype === 'f32' ? new Float32Array(b.buffer) : new Float64Array(b.buffer); };

/** A job is one process for one file, as on a worker. So its time holds the start, the reading and the writing. */
function job(w: Workload, at: Places, work: 'light' | 'rays', device: string, input: unknown, judge: (output: unknown) => Pick<Attempted, 'seen' | 'error'>): Session {
  const folder = mkdtempSync(join(tmpdir(), 'sceno-bench-')), from = join(folder, 'in.json'), to = join(folder, 'out.json');
  writeFileSync(from, JSON.stringify(input));
  const s: Session = { program: { name: 'sceno-job', version: '1', sha256: fileSha(at.job) }, device: cpu, evidence: 'computed', end: async () => { rmSync(folder, { recursive: true }); }, once: async () => {
    const start = now(), r = spawnSync(at.job, [work, device, '4', from, to], { encoding: 'utf8', timeout: w.timeoutMs }), ms = now() - start;
    if (r.status !== 0) return refused(r.signal ? 'DEADLINE_EXCEEDED' : /refused (\w+)/.exec(r.stderr)?.[1] ?? 'WORKER_ENDED');
    const d = (JSON.parse(r.stdout) as { device: { class: string; name: string } }).device;
    s.device = { kind: d.class === 'gpu' ? 'gpu' : d.class === 'cpu' ? 'cpu' : 'software-gpu', name: d.name };
    return { ms, ...judge(JSON.parse(readFileSync(to, 'utf8'))) };
  } };
  return s;
}

/** The same rays with the same program on the CPU, with everything that a job costs. */
function jobOnce(at: Places, w: Workload, input: unknown, judge: (output: unknown) => Pick<Attempted, 'seen'>): Record<string, unknown> {
  const folder = mkdtempSync(join(tmpdir(), 'sceno-bench-')), from = join(folder, 'in.json'), to = join(folder, 'out.json');
  try {
    writeFileSync(from, JSON.stringify(input));
    return spawnSync(at.job, ['rays', 'cpu', '4', from, to], { timeout: w.timeoutMs }).status === 0 ? judge(JSON.parse(readFileSync(to, 'utf8'))).seen : {};
  } finally { rmSync(folder, { recursive: true }); }
}
/** Null when it is not one of these. */
export function exercise(w: Workload, at: Places): Exercise | null {
  const size = w.input?.size ?? {}, rust = () => ({ name: 'sceno-native', version: '0.1.0', sha256: fileSha(at.native) });
  switch (w.task) {
    case 'channel.json': {
      const values = Float64Array.from({ length: x.need(size, 'numbers') }, (_, i) => i / 10), sent = [tensor('data', 'f64', [values.length], values)], spec: WorkerSpec = { command: at.python, args: ['-s', '-B', 'tests/native/fixtures/worker.py'], cwd: at.root, env: { PYTHONPATH: join(at.root, 'ml/src') }, runtime: { name: 'fixture', version: '1' }, capabilities: [{ name: 'test.echo', version: 1 }], evidence: ['fixture'] };
      return { inputSha256: x.tensorsSha256(sent), start: () => channel(spec, { name: 'fixture', version: '1', sha256: fileSha(at.python) }, w, 'test.echo', () => sent, (r) => ({ seen: { same: Buffer.from(r.tensors[0]!.data).equals(Buffer.from(values.buffer)) } })),
        baseline: () => { const back = JSON.parse(JSON.stringify(Array.from(values))) as number[]; return { same: back.length === values.length && back.at(-1) === values.at(-1) }; } };
    }
    case 'boxes.ask': {
      const l = x.lattice(size), want = x.latticeHits(l), { boxes, asked } = x.latticeBoxes(l), a = x.flat(boxes), b = x.flat(asked);
      const judge = (got: readonly (readonly number[])[]) => ({ hits: got.reduce((n, g) => n + g.length, 0), wrong: want.filter((e, i) => e.join() !== got[i]?.join()).length });
      return { inputSha256: x.tensorsSha256(x.latticeTensors(l)), baseline: () => judge(x.fastBoxes(a, b)), start: () => channel(nativeSpec(at.native, at.root, ['boxes.ask']), rust(), w, 'boxes.ask', () => x.latticeTensors(l), (r) => ({ seen: judge(readFound(sectionsOf(r.tensors)).map((f) => f.map((h) => h.item))) })) };
    }
    case 'layout.solve': {
      const problem = x.gapProblem(size), sent = [sectionTensor(text(1, layoutQuestion(problem)))], least = 0.5 * x.need(size, 'pairs');
      return { inputSha256: x.tensorsSha256(sent), start: () => channel(nativeSpec(at.native, at.root, ['layout.solve']), rust(), w, 'layout.solve', () => sent, (r) => {
        const got = JSON.parse(sectionsOf(r.tensors).get(1)!.bytes.toString('utf8')) as NativeResult;
        if (got.status !== 'alternatives') return { seen: { status: got.status } };
        // Every plinth has to be 1 m from its column afterwards, and none can have moved less than the half metre that is missing.
        const bad = got.alternatives.filter(({ id, moves: all }) => { const moves = all.filter((m) => 'by' in m); return idOf(moves) !== id || moves.length !== x.need(size, 'pairs') || moves.some((m) => Math.hypot(m.by[0], m.by[1]) < 0.5 - 1e-9); });
        return { seen: { status: got.status, wrong: bad.length }, error: Math.abs((got.alternatives[0]!.values['still'] ?? Infinity) - least) / least };
      }) };
    }
    case 'tensor.attend': case 'tensor.gradient': {
      const { tensors, want } = w.task === 'tensor.attend' ? x.attention(size) : x.gradient(size), file = join(at.root, 'benchmarks/native/tensors.py');
      const version = spawnSync(at.torch, ['-c', 'import torch; print(torch.__version__)'], { encoding: 'utf8' }).stdout?.trim().replace('+', '-') ?? '', name = w.task;
      const spec: WorkerSpec = { command: at.torch, args: ['-s', '-B', file], cwd: at.root, env: { PYTHONPATH: join(at.root, 'ml/src') }, runtime: { name: 'bench-tensors', version }, capabilities: ['tensor.attend', 'tensor.gradient'].map((n) => ({ name: n, version: 1 })), evidence: ['computed'] };
      return { inputSha256: x.tensorsSha256(tensors), start: () => channel(spec, { name: 'pytorch', version, sha256: sha256(`${fileSha(at.torch)}${fileSha(file)}`) }, w, name, () => tensors, (r) => { const error = x.largest(numbers(r.tensors[0]!), want); return { seen: { within: within(w, error) }, error }; }) };
    }
    case 'planner.rank': {
      const rows = (JSON.parse(readFileSync(join(at.root, w.input!.make), 'utf8')) as { rows: { sample: PlanAsk['sample']; labels: { expected: string; candidates: Record<string, { feasible: boolean }> } }[] }).rows;
      // Only what is asked and what is right. The file also holds features, and a new version of those makes no other question.
      return { inputSha256: plannerInput(rows), start: async () => {
        const worker = await NativeWorker.start(plannerSpec(at.python, at.root));
        return { program: { name: 'scenographist-planner', version: '1', sha256: plannerDigest(at.python, at.root) }, device: cpu, evidence: 'computed', end: () => worker.close(), once: async () => {
          const from = now(), all: Reply[] = [];
          for (const { sample } of rows) all.push(await worker.ask(question(w, 'planner.rank', plannerRank.tensors({ sample }))));
          const ms = now() - from;
          const right = rows.filter(({ sample, labels }, i) => {
            const got = plannerRank.read(all[i]!, { sample }), possible = Object.keys(labels.candidates).filter((c) => labels.candidates[c]!.feasible);
            return got.decision === labels.expected && [...got.order].sort().join() === (got.decision === 'rank' ? possible.sort().join() : '');
          }).length;
          return { ms, seen: { right }, peakBytes: Math.max(...all.map((r) => r.response.usage.peakMemoryBytes ?? 0)) || null, insideMs: all.reduce((n, r) => n + r.response.usage.wallMs, 0) };
        } };
      } };
    }
    case 'retrieval.search': {
      const all = x.declarations(size), commit = 'a'.repeat(40), about = x.asked(size), hidden = new Set(about.slice(0, x.need(size, 'withheld')).map((i) => all[i]!.symbol));
      const chunks = symbolChunks(all.map((d) => ({ symbol: d.symbol, kind: 'function', signature: d.text.split('\n')[0]!, path: d.path, startLine: d.line, endLine: d.line + 2, blob: commit, commit, text: d.text, stale: false, note: '', header: '' })), { project: 'p', license: null, classification: ['public'], context: true });
      const open = chunks.filter((c) => !hidden.has(c.keys[0]!)), granted = new Set(open.map(subjectOf)), named = new Map(chunks.map((c) => [c.id, c.keys[0]!]));
      const rights = { principal: 'me', project: 'p', commit, now: () => 0, policy: { decide: () => ({ allow: true, reason: 'benchmark' }) }, admission: { epoch: () => 1, check: ({ subjectDigest }: { subjectDigest: string }) => ({ granted: granted.has(subjectDigest), epoch: 1, reason: 'benchmark' }) } };
      const judge = (hits: readonly (readonly string[])[]) => ({ first: about.filter((i, q) => named.get(hits[q]![0] ?? '') === all[i]!.symbol).length, shown: hits.flat().filter((id) => hidden.has(named.get(id)!)).length }), other = new CodeIndex(open);
      return { inputSha256: x.inputDigest({ all, about: about.map(x.question), hidden: [...hidden] }), baseline: () => judge(about.map((i) => other.search(x.question(i), 10, 0))), start: async () => {
        const process = await startRetrieval(at.retrieval), index = await NativeRetrieval.open(process, chunks, rights);
        return { program: { name: 'sceno-retrieval', version: '0.1.0', sha256: fileSha(at.retrieval) }, device: cpu, evidence: 'computed', end: async () => { process.close(); }, once: async () => {
          const from = now(), hits: string[][] = [];
          for (const i of about) hits.push((await index.search(x.question(i), { limit: 10 })).hits.map((h) => h.id));
          return { ms: now() - from, seen: judge(hits) };
        } };
      } };
    }
    case 'light': {
      const { input, want } = x.floorLight(size);
      return { inputSha256: x.inputDigest(input), start: async () => job(w, at, 'light', 'cpu', input, (o) => { const error = x.largest((o as { lux: number[][] }).lux.flat(), want); return { seen: { within: within(w, error) }, error }; }) };
    }
    case 'rays.software': case 'rays.hardware': {
      const { input, want } = x.cubeRays(size), judge = (o: unknown) => {
        const { hits } = o as { hits: ([number, number] | null)[] }, wrong = hits.length === want.length ? want.filter((e, i) => e?.[0] !== hits[i]?.[0]).length : want.length;
        const error = x.largest(want.map((e, i) => (e ? hits[i]?.[1] ?? Infinity : 0)), want.map((e) => e?.[1] ?? 0));
        return { seen: { wrong, within: within(w, error) }, error };
      }, start = async (device: string): Promise<Session> => job(w, at, 'rays', device, input, judge);
      return { inputSha256: x.inputDigest(input), start: () => start(w.task === 'rays.software' ? 'software' : 'hardware'), baseline: () => jobOnce(at, w, input, judge) };
    }
    default: return null;
  }
}
