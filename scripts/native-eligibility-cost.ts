/**
 * What the checks before a native answer cost. A stand-in answers at once, so only the route is measured.
 *
 *   node bin/run.mjs scripts/native-eligibility-cost.ts [questions]
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Manifest } from '../src/bench/native/manifest.ts';
import { type Receipt } from '../src/bench/native/receipt.ts';
import { FileJournal } from '../src/cloudflare/identity/audit/journal.ts';
import { evidenceDenials, receiptsIn, type StageDecision } from '../src/native-operations/promotion/decision.ts';
import { NativeRoute, type Operation, type RouteOptions, type Setting } from '../src/native/route.ts';
import { Trips } from '../src/native-operations/promotion/trips.ts';
import type { NativeWorker, WorkerSpec } from '../src/native/worker.ts';
import { HOST, promote } from '../src/testing/stage-decisions.ts';

const n = Number(process.argv[2] ?? 20_000), PROGRAM = 'a'.repeat(64), folder = mkdtempSync(join(tmpdir(), 'eligibility-cost-'));
const spec = { command: '/none', args: [], cwd: '/', runtime: { name: 'fixture', version: '1' }, capabilities: [], evidence: ['fixture'] } as unknown as WorkerSpec;
const setting = (stage: Setting['stage']): Setting => ({ capability: 'test.echo', version: 1, stage, approval: stage === 'active' ? { by: 'nobody', at: '2026-01-01', programSha256: PROGRAM, receiptSha256: PROGRAM, percent: 100 } : null, blockedBy: null });
const op: Operation<null, number> = { capability: { name: 'test.echo', version: 1 }, check: () => undefined, present: () => 1, tensors: () => [], read: () => 1, same: (a, b) => a === b };
const start: NonNullable<RouteOptions['start']> = () => Promise.resolve({ problem: null, ask: () => Promise.resolve({ response: { status: 'completed', error: null }, tensors: [] }), close: () => Promise.resolve() } as unknown as NativeWorker);
const at = (ms: number[], q: number): number => { ms.sort((a, b) => a - b); return Number((1000 * ms[Math.ceil(q * ms.length) - 1]!).toFixed(1)); };

async function route(stage: Setting['stage']): Promise<object> {
  const trips = await Trips.open({ store: new FileJournal(join(folder, stage)), create: true }), p = promote({ settings: [setting(stage)], spec, programSha256: PROGRAM }, { trips });
  const r = new NativeRoute({ settings: p.settings, spec, programSha256: PROGRAM, digestOf: () => PROGRAM, log: () => undefined, eligibility: p.eligibility, trips, start }), ms: number[] = [], check: number[] = [];
  for (let i = 0; i < n; i++) {
    let from = performance.now();
    await r.ask(op, null, { accountId: 'a', projectId: null });
    ms.push(performance.now() - from);
    from = performance.now(); r.standing(op.capability); check.push(performance.now() - from);
    if (stage === 'shadow') await r.idle();
  }
  const seen = r.standing(op.capability).stage;
  await r.close(); await trips.close();
  if (seen !== stage) throw new Error(`it ran in ${seen}`);
  return { p50us: at(ms, 0.5), p95us: at(ms, 0.95), oneCheck: { p50us: at(check, 0.5), p95us: at(check, 0.95) } };
}
try {
  const result = { shadow: await route('shadow'), active: await route('active') };
  // The real receipts of this repository. None is an approval: this only times the work, and shows the verdict.
  const base = new URL('../benchmarks/native/', import.meta.url).pathname, manifest = JSON.parse(readFileSync(`${base}${readdirSync(base).filter((f) => f.startsWith('manifest.')).sort().at(-1)}`, 'utf8')) as Manifest;
  let from = performance.now();
  const receipts = receiptsIn(`${base}receipts`), loadMs = performance.now() - from, verdicts = [];
  for (const f of readdirSync(`${base}receipts`).sort()) {
    const { sha256 } = await import('../src/core/digest.ts'), bytes = readFileSync(`${base}receipts/${f}`), r = JSON.parse(bytes.toString('utf8')) as Receipt, m = r.results.find((x) => x.workload === 'mesh-solid-10k');
    if (m?.status !== 'ran') continue;
    from = performance.now();
    const denials = evidenceDenials({ capability: 'mesh.solid', programSha256: m.program.sha256, runtime: { name: m.program.name, version: m.program.version }, manifestSha256: r.manifestSha256, receiptSha256: sha256(bytes), hardwareSha256: PROGRAM, samples: 40 } as unknown as StageDecision, { receipts, manifest, host: HOST });
    verdicts.push({ receipt: f, ms: Number((performance.now() - from).toFixed(1)), codes: denials.map((d) => d.code) });
  }
  console.log(JSON.stringify({ evidence: 'stand-in, no native program', cpu: cpus()[0]?.model, node: process.version, questions: n, ...result, readReceiptsMs: Number(loadMs.toFixed(1)), verdicts }, null, 2));
} finally { rmSync(folder, { recursive: true, force: true }); }
