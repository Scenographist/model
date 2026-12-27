// Runs what this machine can run of benchmarks/native/manifest.v4.json. What it
// cannot run is written down as blocked, with what is missing.
//   node bin/run.mjs scripts/native-bench.ts run <receipt.json>     builds the programs, then measures for about a minute
//   node bin/run.mjs scripts/native-bench.ts inputs                 the digest of each input, for a new manifest
//   node bin/run.mjs scripts/native-bench.ts table <receipt.json>   computes the table again from the receipt
//   node bin/run.mjs scripts/native-bench.ts page <page.html>       writes one page of all receipts in the repository, newest first
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeHost } from '../src/bench/hardware/host.ts';
import { checkManifest, type Need, type Workload } from '../src/bench/native/manifest.ts';
import { type Blocked, expectedDigest, manifestOf, type Failure, type Measured, missing, readReceipt, type Receipt, RECEIPT_SCHEMA, type Run, table } from '../src/bench/native/receipt.ts';
import { type Exercise, exercise, type Places } from './native-bench-exercises.ts';
import { page } from '../src/bench/native/page.ts';
import { bytesInput, fastTopology, frameMesh, meshSha256 } from '../src/bench/native/workloads.ts';
import { digestJson } from '../src/core/digest.ts';
import { tensor, type Tensor } from '../src/native/frame.ts';
import { computeSpec, countsOf } from '../src/native-operations/mesh.ts';
import { sectionsOf, sectionTensor } from '../src/native/program.ts';
import { digestBytes } from '../src/native/protocol.ts';
import { type Ask, NativeWorker, type Reply, type WorkerSpec } from '../src/native/worker.ts';

const root = fileURLToPath(new URL('../', import.meta.url)), sha = '0'.repeat(64);
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;
const git = (...args: string[]): string => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const PYTHON = '/usr/bin/python3', CRATES = ['sceno-ffi', 'sceno-retrieval'].flatMap((c) => ['-p', c]), RUST = `${root}native/target/release/sceno-native`;
const capability = (name: string) => ({ name, version: 1 });
const python: WorkerSpec = { command: PYTHON, args: ['-s', '-B', 'tests/native/fixtures/worker.py'], cwd: root, env: { PYTHONPATH: `${root}ml/src` }, runtime: { name: 'fixture', version: '1' }, capabilities: ['test.echo', 'test.wait', 'test.trouble'].map(capability), evidence: ['fixture'] };
const rust = computeSpec(RUST, root);

interface Input { readonly tensors: readonly Tensor[]; readonly sha256: string; baseline(): unknown }
function input(w: Workload): Input {
  const size = w.input?.size ?? {};
  if (w.input?.make === 'pseudo-random bytes') { const b = bytesInput(size['bytes'] as number); return { sha256: digestBytes(b), tensors: b.length ? [tensor('data', 'u8', [b.length], b)] : [], baseline: () => null }; }
  const m = frameMesh(size['outer'] as number, size['inner'] as number);
  return { sha256: meshSha256(m), tensors: [sectionTensor({ tag: 1, kind: 'f64', data: m.positions }), sectionTensor({ tag: 2, kind: 'u32', data: m.triangles })], baseline: () => fastTopology(m) };
}
const ask = (w: Workload, name: string, tensors: readonly Tensor[], more: { text?: string; signal?: AbortSignal } = {}): Ask => ({
  caller: { accountId: 'benchmark', projectId: null }, scene: null, capability: capability(name), profile: { id: 'benchmark', revision: '1', sha256: sha },
  budget: { maxWallMs: w.timeoutMs, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 28 }, input: { schemaId: name, schemaSha256: sha, text: more.text ?? '{}' }, output: { schemaId: name, schemaSha256: sha }, tensors, ...(more.signal ? { signal: more.signal } : {}),
});
const has = (seen: Record<string, unknown>, expected: Readonly<Record<string, unknown>>): boolean => Object.entries(expected).every(([k, v]) => digestJson(seen[k] ?? null) === digestJson(v));
const kind = (code: string | undefined): Failure => (code === 'DEADLINE_EXCEEDED' || code === 'WORKER_UNRESPONSIVE' ? 'timeout' : code === 'MEMORY_BUDGET_EXCEEDED' ? 'out-of-memory' : code === 'WORKER_ENDED' ? 'crash' : 'refused');

/** One attempt. The time ends when the answer has arrived and its digests are checked; comparing it with the expected one is not counted. */
type Attempt = () => Promise<{ ms: number; seen: Record<string, unknown>; reply: Reply | null }>;
async function attempts(w: Workload, spec: WorkerSpec, given: Input): Promise<{ run: Attempt; end(): Promise<void> }> {
  const own = await Promise.all(Array.from({ length: w.concurrency }, () => NativeWorker.start(spec)));
  const end = async (): Promise<void> => { await Promise.all(own.map((p) => p.close())); };
  const first = own[0] as NativeWorker;
  if (w.task === 'channel.cancel') return { end, run: async () => {
    const stop = new AbortController(), running = first.ask(ask(w, 'test.wait', [], { signal: stop.signal }));
    await new Promise((r) => { setTimeout(r, 5); });
    const from = performance.now(); stop.abort();
    const reply = await running;
    return { ms: performance.now() - from, seen: { code: reply.response.error?.code }, reply };
  } };
  if (w.task === 'channel.restart') return { end, run: async () => {
    const doomed = await NativeWorker.start(spec), from = performance.now();
    const code = await doomed.ask(ask(w, 'test.trouble', [], { text: '{"kind":"crash"}' })).then(() => 'answered', (e: { code: string }) => e.code);
    const fresh = await NativeWorker.start(spec), reply = await fresh.ask(ask(w, 'test.echo', [])), ms = performance.now() - from;
    await Promise.all([doomed.close(), fresh.close()]);
    return { ms, seen: { code, then: reply.response.status }, reply };
  } };
  const echo = w.task === 'channel.echo';
  return { end, run: async () => {
    const from = performance.now(), replies = await Promise.all(own.map((p) => p.ask(ask(w, echo ? 'test.echo' : (w.task as string), given.tensors)))), ms = performance.now() - from, reply = replies[0] as Reply;
    if (reply.response.status !== 'completed') return { ms, seen: { code: reply.response.error?.code }, reply };
    const same = (r: Reply): boolean => r.tensors.length === given.tensors.length && r.tensors.every((t, i) => Buffer.from(t.data).equals(Buffer.from((given.tensors[i] as Tensor).data)));
    if (echo) return { ms, seen: { same: replies.every(same) }, reply };
    const found = sectionsOf(reply.tensors), v = found.get(2)?.bytes, want = w.expected?.['volume'], seen: Record<string, unknown> = w.task === 'mesh.solid' ? { solid: !found.has(3), defect: found.get(3)?.bytes.toString('utf8') ?? null } : { ...countsOf(found) };
    if (v && typeof want === 'number') {
      // The process says how far its volume can be off. That may be a billionth, and the right one has to lie within it.
      const value = v.readDoubleLE(0), error = v.readDoubleLE(8);
      seen['volume'] = error <= 1e-9 * want && Math.abs(value - want) <= error ? want : value;
    }
    return { ms, seen, reply };
  } };
}
const places: Places = { root, native: RUST, retrieval: `${root}native/target/release/sceno-retrieval`, job: `${root}native/target/release/sceno-job`, python: PYTHON, torch: `${root}ml/.venv/bin/python` };
const rounded = (r: Run): Run => ({ ...r, ms: r.ms === null ? null : Number(r.ms.toFixed(3)) });
async function measureExercise(w: Workload, e: Exercise): Promise<Measured | Blocked> {
  const expected = w.expected as Record<string, unknown>, runs: Run[] = [], inside: number[] = [], before = performance.now(), s = await e.start().catch((f: { code?: string }) => f.code ?? 'no reason');
  // There is no program to name then, so there is no measurement. The command fails all the same.
  if (typeof s === 'string') { process.exitCode = 1; return { workload: w.id, status: 'blocked', missing: [`its program did not start: ${s}`] }; }
  let coldMs = 0, peak = 0, error: number | null = null;
  try {
    for (let i = -w.warmup; i < w.samples; i++) {
      const one = await s.once().then((a): Run => {
        if (i === -w.warmup) coldMs = performance.now() - before;
        peak = Math.max(peak, a.peakBytes ?? 0);
        if (i >= 0 && a.insideMs !== undefined) inside.push(a.insideMs);
        if (a.error !== undefined) error = Math.max(error ?? 0, a.error);
        return has(a.seen, expected) ? { ms: a.ms, failure: null } : { ms: null, failure: 'wrong-answer' };
      }, (f: { code?: string }): Run => ({ ms: null, failure: kind(f.code) }));
      if (i >= 0) runs.push(rounded(one));
    }
  } finally { await s.end(); }
  let baseline: Run[] | null = null;
  if (w.baseline) {
    baseline = [];
    if (e.baseline) for (let i = -w.warmup; i < w.samples; i++) { const from = performance.now(), seen = e.baseline(), ms = performance.now() - from; if (i >= 0) baseline.push(rounded(has(seen, expected) ? { ms, failure: null } : { ms: null, failure: 'wrong-answer' })); }
  }
  return {
    workload: w.id, status: 'ran', evidence: s.evidence, program: s.program, device: s.device, inputSha256: e.inputSha256, expectedSha256: expectedDigest(w), runs, baseline, peakBytes: peak || null,
    insideMs: inside.length === runs.length ? inside : null, ...(coldMs ? { coldMs: Number(coldMs.toFixed(3)) } : {}), ...(error !== null && Number.isFinite(error) ? { error } : {}),
  };
}
async function measure(w: Workload): Promise<Measured | Blocked> {
  const other = exercise(w, places);
  if (other) return measureExercise(w, other);
  const spec = w.class === 'channel' ? python : rust, given = input(w), expected = w.expected as Record<string, unknown>;
  if (!existsSync(spec.command)) return { workload: w.id, status: 'blocked', missing: [`needs the program ${spec.command.replace(root, '')}`] };
  const { run, end } = await attempts(w, spec, given), runs: Run[] = [], inside: number[] = [];
  let last: Reply | null = null, peak = 0;
  try {
    for (let i = -w.warmup; i < w.samples; i++) {
      const one = await run().then(({ ms, seen, reply }): Run => {
        last = reply ?? last;
        if (reply) { peak = Math.max(peak, reply.response.usage.peakMemoryBytes ?? 0); if (i >= 0) inside.push(reply.response.usage.wallMs); }
        return has(seen, expected) ? { ms, failure: null } : { ms: null, failure: typeof seen['code'] === 'string' ? kind(seen['code']) : 'wrong-answer' };
      }, (e: { code?: string }): Run => ({ ms: null, failure: kind(e.code) }));
      if (i >= 0) runs.push(one);
    }
  } finally { await end(); }
  let baseline: Run[] | null = null;
  if (w.baseline) {
    baseline = [];
    for (let i = -w.warmup; i < w.samples; i++) { const from = performance.now(), seen = given.baseline() as Record<string, unknown>, ms = performance.now() - from; if (i >= 0) baseline.push(has(seen, expected) ? { ms, failure: null } : { ms: null, failure: 'wrong-answer' }); }
  }
  const evidence = (last as Reply | null)?.response.evidence;
  if (!evidence) return { workload: w.id, status: 'blocked', missing: ['the program gave no answer at all'] };
  return {
    workload: w.id, status: 'ran', evidence: evidence.kind, program: { name: evidence.runtime.name, version: evidence.runtime.version, sha256: digestBytes(readFileSync(spec.command)) }, device: evidence.device,
    inputSha256: given.sha256, expectedSha256: expectedDigest(w), runs: runs.map((r) => ({ ...r, ms: r.ms === null ? null : Number(r.ms.toFixed(3)) })), baseline: baseline?.map((r) => ({ ...r, ms: r.ms === null ? null : Number(r.ms.toFixed(3)) })) ?? null,
    peakBytes: peak || null, insideMs: inside.length === runs.length ? inside : null,
  };
}

/** Asked with one ray and one box. */
function softwareGpu(): boolean {
  const folder = mkdtempSync(join(tmpdir(), 'sceno-bench-')), from = join(folder, 'in.json');
  try { writeFileSync(from, '{"rays":[[0,0,0,0,1,0,9]],"boxes":[[-1,1,-1,1,2,1]]}'); return spawnSync(places.job, ['rays', 'software', '1', from, join(folder, 'out.json')]).status === 0; } finally { rmSync(folder, { recursive: true }); }
}
const manifests = [1, 2, 3, 4].map((v) => readJson(`${root}benchmarks/native/manifest.v${v}.json`));
const [command, file] = process.argv.slice(2), value = manifests.at(-1), { manifest, digest } = checkManifest(value);
if (command === 'run' && file) {
  const version = (c: string, a: string): string | null => { const r = spawnSync(c, [a], { encoding: 'utf8', cwd: existsSync(`${root}native`) ? `${root}native` : root }); return r.status === 0 ? r.stdout.trim() : null; };
  const clean = git('status', '--porcelain') === '', commit = git('rev-parse', 'HEAD'), results: (Measured | Blocked)[] = [];
  // A program that lies there from an earlier build, or from somebody else, would be measured under the name of this commit.
  for (const args of [['clean', '--release', ...CRATES], ['build', '--locked', '--release', ...CRATES]]) execFileSync('cargo', args, { cwd: `${root}native`, stdio: 'inherit' });
  // The same source gives the same file (#244), so the digest in the receipt is the one that a worker would run.
  execFileSync('sh', [`${root}gpu/worker/build.sh`, 'gpu', places.job], { stdio: 'inherit' });
  // Weights, sealed tasks and Blender have no way in yet.
  const there = new Set<Need>(['cpu', ...(version('nvidia-smi', '-L') ? ['nvidia-gpu' as const] : []), ...(spawnSync(places.torch, ['-c', 'import torch']).status === 0 ? ['torch' as const] : []), ...(softwareGpu() ? ['software-gpu' as const] : [])]);
  for (const w of manifest.workloads) {
    const without = missing(w, there);
    if (w.task === null) without.push('no program for it is connected yet');
    if (w.needs.includes('apple-gpu') && process.platform !== 'darwin') { results.push({ workload: w.id, status: 'unsupported', missing: without }); continue; }
    results.push(without.length ? { workload: w.id, status: 'blocked', missing: without } : await measure(w));
  }
  const receipt: Receipt = { schema: RECEIPT_SCHEMA, manifestSha256: digest, commit, clean: clean && git('status', '--porcelain') === '' && git('rev-parse', 'HEAD') === commit, at: new Date().toISOString(), host: describeHost(), toolchain: { node: process.version, python: version(PYTHON, '--version') ?? 'none', rustc: version('rustc', '--version') ?? 'none' }, results };
  writeFileSync(file, `${JSON.stringify(receipt)}\n`);
  const rows = readReceipt(value, receipt);
  console.log(table(rows));
  // Slow is a result. A wrong or missing answer, or a receipt that does not count, is a failure.
  if (rows.some((r) => r.failures || r.verdict === 'invalid')) process.exitCode = 1;
} else if (command === 'inputs') for (const w of manifest.workloads) { const e = exercise(w, places); if (e) console.log(w.id, e.inputSha256); }
else if (command === 'page' && file) {
  const folder = `${root}benchmarks/native/receipts/`;
  writeFileSync(file, page(readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => { const r = readJson(folder + f) as Receipt; return { file: f, receipt: r, manifest: manifestOf(r, manifests) }; })), { flag: 'wx' });
} else if (command === 'table' && file) console.log(table(readReceipt(manifestOf(readJson(file) as Receipt, manifests), readJson(file) as Receipt)));
else throw new Error('see the first lines of scripts/native-bench.ts');
