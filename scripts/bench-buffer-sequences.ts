/** Paired, actual sequences. Run with `--offline`, optionally `--out=<receipt>` or `--only=<workload>`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, availableParallelism, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quantile } from '../src/bench/native/buffer-reuse.ts';
import { digestJson } from '../src/core/digest.ts';
import { Refusal } from '../src/core/refusal.ts';
import { BufferSession, type Scope } from '../src/native/buffer-session.ts';
import { passesTransferGate } from '../src/native/buffer-dispatch.ts';
import type { Tensor } from '../src/native/frame.ts';
import { callAsk, nativeSpec } from '../src/native/program.ts';
import type { Request } from '../src/native/protocol.ts';
import { NativeWorker, type Reply } from '../src/native/worker.ts';
import { fixtureDigest, makeFixture, random, type SequenceFixture, type Workload } from './buffer-sequence-fixtures.ts';

interface Manifest {
  readonly schema: string;
  readonly seeds: readonly { readonly split: string; readonly seed: number }[];
  readonly queries: readonly number[];
  readonly rounds: number;
  readonly largeRounds: number;
  readonly workloads: readonly Workload[];
  readonly limits: { readonly singleP95Ratio: number; readonly minExecutionSavings: number; readonly wrongAnswers: number };
}
type Path = 'direct' | 'held' | 'batch' | 'indexed';
interface Sample {
  readonly path: Path;
  readonly ms: number;
  readonly setupMs: number;
  readonly releaseMs: number;
  readonly firstMs: number;
  readonly laterMs: readonly number[];
  readonly payloadBytes: number;
  readonly replyBytes: number;
  readonly repeatedGeometryBytes: number;
  readonly geometryIntakes: number;
  readonly heldSourceBytes: number;
  readonly peakChildBytes: number | null;
  readonly callerRssBytes: number;
}

const root = fileURLToPath(new URL('../', import.meta.url));
const program = fileURLToPath(new URL('../native/target/release/sceno-native', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../benchmarks/native/buffer-sequences.v1.json', import.meta.url), 'utf8')) as Manifest;
const args = process.argv.slice(2);
const only = args.find((s) => s.startsWith('--only='))?.slice(7)?.split(',');
assert.ok(args.includes('--offline'), 'use --offline [--out=<receipt>] [--only=<workload>,...]');
const load = manifest.workloads.filter((w) => !only || only.includes(w.id));
assert.ok(load.length && (!only || load.length === only.length), 'unknown workload');
const out = args.find((s) => s.startsWith('--out='))?.slice(6) || join(mkdtempSync(join(tmpdir(), 'sceno-buffer-sequences-')), 'receipt.json');
console.error(`Sequence receipt will be written to ${out}`);

const fileDigest = (): string => createHash('sha256').update(readFileSync(program)).digest('hex');
const programSha256 = fileDigest();
const budget: Request['budget'] = { maxWallMs: 60_000, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 29 };
const spec = nativeSpec(program, '/');
const bytesOf = (t: readonly Tensor[]): number => t.reduce((n, x) => n + x.data.byteLength, 0);
const completed = (r: Reply): Reply => {
  if (r.response.status !== 'completed') throw new Refusal(r.response.error?.code ?? 'FAILED', r.response.error?.message ?? 'no answer');
  return r;
};
const peak = (pid: number | undefined): number | null => {
  if (!pid) return null;
  const bytes = /^VmHWM:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
  return bytes ? Number(bytes) * 1024 : null;
};
function shuffle<T>(list: readonly T[], pick: (n: number) => number): T[] {
  const values = [...list];
  for (let i = values.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [values[i], values[j]] = [values[j]!, values[i]!];
  }
  return values;
}

async function seq(f: SequenceFixture, count: number, path: Path): Promise<{ sample: Sample; results: readonly unknown[] }> {
  const started = performance.now(), geometryBytes = bytesOf(f.geometry);
  let worker: NativeWorker | undefined, session: BufferSession | undefined;
  let payloadBytes = 0, replyBytes = 0, geometryIntakes = 0;
  let setupMs = 0, releaseMs = 0, firstMs = 0, peakChildBytes = null;
  let heldSourceBytes = 0;
  const laterMs: number[] = [];
  let results: readonly unknown[] = [];
  let elapsed = 0;
  const isCurrent = (scope: Scope) => scope.scene.baseRevision === f.scope.scene.baseRevision;
  if (path === 'indexed') {
    const index = f.indexed!();
    setupMs = performance.now() - started;
    const asked = performance.now();
    results = index(count);
    firstMs = performance.now() - asked;
    elapsed = performance.now() - started;
  } else {
    try {
      if (path === 'held') {
        session = new BufferSession({ spec, budget, programSha256, authorize: (s) => isCurrent(s) ? s.scene.baseRevision : null,
          start: async (actual) => (worker = await NativeWorker.start(actual)) });
      } else {
        assert.equal(fileDigest(), programSha256, 'the program changed');
        worker = await NativeWorker.start(spec);
      }
      const handle = session?.freeze(f.scope, f.capability === 'mesh.topology' ? 'mesh' : f.capability === 'scene.ask' ? 'scene' : 'boxes', f.geometry);
      setupMs = performance.now() - started;
      const one = async (from: number, length: number): Promise<readonly unknown[]> => {
        const asked = performance.now();
        let reply: Reply;
        if (handle && session) {
          reply = await session.ask(handle, f.capability, f.questions(from, length));
        } else {
          const columns = f.direct?.(from, length) ?? [...f.geometry, ...f.questions(from, length)];
          assert.ok(isCurrent(f.scope), 'stale fixture authority');
          const ask = callAsk({ op: f.capability, sections: [] }, budget);
          reply = await worker!.ask({ ...ask, caller: { accountId: f.scope.accountId, projectId: f.scope.projectId }, scene: f.scope.scene, tensors: columns });
          assert.ok(isCurrent(f.scope), 'the fixture authority changed');
          payloadBytes += bytesOf(columns);
          geometryIntakes++;
        }
        completed(reply);
        replyBytes += bytesOf(reply.tensors);
        const value = f.decode(reply.tensors), ms = performance.now() - asked;
        if (from === 0) firstMs = ms;
        else laterMs.push(ms);
        return value;
      };
      if (path === 'batch') results = await one(0, count);
      else {
        const values = [];
        for (let i = 0; i < count; i++) values.push(...await one(i, 1));
        results = values;
      }
      if (session) {
        payloadBytes = session.counts.geometryBytes + session.counts.questionBytes;
        geometryIntakes = session.counts.sent + session.counts.sentAgain;
        heldSourceBytes = session.bytes;
      }
      const beforeSampling = performance.now();
      peakChildBytes = peak(worker?.pid);
      const closing = performance.now();
      if (handle && session) await session.release(handle);
      if (session) await session.close();
      else await worker!.close();
      releaseMs = performance.now() - closing;
      elapsed = beforeSampling - started + releaseMs;
    } catch (error) {
      if (session) await session.close();
      else await worker?.close();
      throw error;
    }
  }
  return { results, sample: {
    path, ms: elapsed, setupMs, releaseMs, firstMs, laterMs, payloadBytes, replyBytes, geometryIntakes,
    repeatedGeometryBytes: Math.max(0, geometryIntakes - 1) * geometryBytes, heldSourceBytes, peakChildBytes, callerRssBytes: process.memoryUsage().rss,
  } };
}

async function revisions(f: SequenceFixture, next: SequenceFixture): Promise<number> {
  let worker: NativeWorker | undefined;
  let epoch = f.scope.scene.baseRevision;
  const session = new BufferSession({
    spec, budget, programSha256,
    authorize: (s) => s.scene.baseRevision === epoch ? epoch : null,
    start: async (actual) => (worker = await NativeWorker.start(actual)),
  });
  const heldKind = f.capability === 'mesh.topology' ? 'mesh' : f.capability === 'boxes.ask' ? 'boxes' : 'scene';
  try {
    const before = session.freeze(f.scope, heldKind, f.geometry);
    const old = completed(await session.ask(before, f.capability, f.questions(0, 1)));
    if (f.expected) assert.deepEqual(f.decode(old.tensors), f.expected.slice(0, 1));
    epoch = next.scope.scene.baseRevision;
    await session.withdraw(f.scope.accountId, f.scope.projectId, epoch);
    await assert.rejects(session.ask(before, f.capability, f.questions(0, 1)), { code: 'NOT_AUTHORIZED' });
    const after = session.freeze(next.scope, heldKind, next.geometry);
    const candidate = completed(await session.ask(after, next.capability, next.questions(0, 1)));
    const direct = await seq(next, 1, 'direct');
    assert.deepEqual(next.decode(candidate.tensors), direct.results);
    if (next.expected) assert.deepEqual(direct.results, next.expected.slice(0, 1));
    const probe = callAsk({ op: next.capability, sections: [] }, budget);
    const reply = completed(await worker!.ask({
      ...probe, input: { ...probe.input, text: '{}' },
      caller: { accountId: next.scope.accountId, projectId: next.scope.projectId },
      scene: next.scope.scene, capability: { name: 'buffers.held', version: 1 },
    }));
    const stats = JSON.parse(reply.response.output!.text) as { bytes: number };
    assert.ok(Number.isSafeInteger(stats.bytes) && stats.bytes > 0);
    return stats.bytes;
  } finally { await session.close(); }
}

const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const source = { commit: git('rev-parse', 'HEAD'), clean: !git('status', '--porcelain') };
const rows = [];
for (const w of load) {
  const rounds = w.size >= 500_000 ? manifest.largeRounds : manifest.rounds;
  for (const { seed, split } of manifest.seeds) {
    const f = await makeFixture(w, seed, Math.max(...manifest.queries), 3);
    const next = await makeFixture(w, seed + 17, 1, 4);
    const heldWorkerBytes = await revisions(f, next);
    const pick = random(seed);
    for (const count of manifest.queries) {
      const paths: Path[] = ['direct', 'held'];
      if (w.kind !== 'mesh') paths.push('batch');
      if (f.indexed) paths.push('indexed');
      const samples: Sample[][] = [];
      let attempts = 0;
      for (let i = 0; i < rounds; i++) {
        const measured = [];
        for (const path of shuffle(paths, pick)) measured.push(await seq(f, count, path));
        const want = f.expected?.slice(0, count) ?? measured.find((r) => r.sample.path === 'direct')!.results;
        assert.equal(want.length, count);
        for (const r of measured) assert.deepEqual(r.results, want, `${w.id} ${split} ${count} ${r.sample.path}`);
        attempts += count * measured.length;
        samples.push(measured.map((r) => r.sample));
      }
      const verdicts = paths.map((path) => {
        const rows = samples.map((s) => s.find((v) => v.path === path)!);
        const direct = samples.map((s) => s.find((v) => v.path === 'direct')!.ms);
        const p50 = quantile(rows.map((s) => s.ms), 0.5), p95 = quantile(rows.map((s) => s.ms), 0.95);
        const directP95 = quantile(direct, 0.95), ratio = quantile(rows.map((s, i) => s.ms / direct[i]!), 0.5);
        const qualified = path !== 'direct' && passesTransferGate({
          count, p95, directP95, pairedMedianRatio: ratio, wrongAnswers: 0,
        }, manifest.limits);
        return { path, p50, p95, directP95, pairedMedianRatio: ratio, qualified };
      });
      rows.push({ workload: w.id, kind: w.kind, size: w.size, split, seed, count, fixtureSha256: fixtureDigest(f, count), heldWorkerBytes, rounds, observedResults: attempts, wrongAnswers: 0, churn: 'old revision refused and new answers agree', verdicts, samples });
      console.error(`${w.id} ${split} ×${count}: ${verdicts.map((v) => `${v.path} ${v.p50?.toFixed(2)} ms`).join(', ')}`);
      const receipt = {
        schema: 'scenographist-model.native-buffer-sequence-receipt/v1',
        manifestSha256: digestJson(manifest), source, programSha256, node: process.version,
        rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim(),
        host: { cpu: cpus()[0]?.model, cpus: availableParallelism(), memoryBytes: totalmem(), kernel: release() },
        rows,
      };
      writeFileSync(out, JSON.stringify(receipt) + '\n');
    }
  }
}
