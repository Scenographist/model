/**
 * What the store costs: the same fixture requests with and without it, one after the other.
 *
 *   node bin/run.mjs scripts/service-replay-bench.ts [requests] [folder]
 *
 * No model runs, so the times are those of the service alone. The folder decides which disk is measured.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileJournal } from '../src/cloudflare/identity/audit/journal.ts';
import { ManualClock } from '../src/core/clock.ts';
import { digestJson } from '../src/core/digest.ts';
import { Gateway } from '../src/runtime/gateway.ts';
import { casesText, HEADERS, type ServiceRequest, sign } from '../src/service/contract.ts';
import { Replay } from '../src/service/replay/replay.ts';
import { ModelService, PATHS } from '../src/service/service.ts';
import { fixtureBackend, fixtureGrant, fixtureProfile } from '../src/testing/fixture-backend.ts';

const n = Number(process.argv[2] ?? 2000), dir = mkdtempSync(join(process.argv[3] ?? tmpdir(), 'replay-bench-')), path = join(dir, 'log'), KEY = Buffer.alloc(32, 7);
const base = JSON.parse((JSON.parse(casesText()) as { request: { text: string } }).request.text) as ServiceRequest, clock = new ManualClock(base.issuedAtMs);
const profile = fixtureProfile({ identity: { ...fixtureProfile().identity, modelId: base.model.id, modelDigest: base.model.revision, contextTokens: 8192 }, limits: { maxOutputTokens: 512, maxWallMs: 20_000, maxResponseBytes: 65_536, loadMs: 500, unloadMs: 200 } });
const at = (sorted: readonly number[], q: number): number => Number(sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!.toFixed(3));

async function measure(replay: Replay) {
  const gateway = new Gateway({ profile, clock, epoch: () => 1, deviceBytes: 8192, grant: fixtureGrant(digestJson(profile), clock.now()), backend: fixtureBackend(profile, { clock, respond: () => '{"answer":{"calls":[]}}' }) });
  await gateway.load();
  const service = new ModelService({ gateway, clock, keys: new Map([['k1', KEY]]), replay }), ms: number[] = [];
  let largest = 0;
  for (let i = 0; i < n; i++) {
    const body = JSON.stringify({ ...base, requestId: randomUUID(), cancellationId: randomUUID() }), e = { keyId: 'k1', timestampMs: String(clock.now()), nonce: randomUUID() as string };
    const headers = { [HEADERS.keyId]: e.keyId, [HEADERS.timestampMs]: e.timestampMs, [HEADERS.nonce]: e.nonce, [HEADERS.signature]: sign(KEY, 'request', PATHS.request, e, body) };
    const from = performance.now(), out = await service.handle({ method: 'POST', path: PATHS.request, headers, body });
    ms.push(performance.now() - from);
    if (out.status !== 200 || !out.body.includes('"completed"')) throw new Error(out.body.slice(0, 200));
    if (replay.durable) largest = Math.max(largest, statSync(path).size);
  }
  ms.sort((a, b) => a - b);
  return { requests: n, p50Ms: at(ms, 0.5), p95Ms: at(ms, 0.95), largestBytes: largest };
}
try {
  const warm = await measure(Replay.memory(clock, 1e6)), memory = await measure(Replay.memory(clock, 1e6));
  const open = (create: boolean): Promise<Replay> => Replay.open({ store: new FileJournal(path, { takeOver: !create }), clock, limit: 1e6, create });
  const first = await open(true), file = await measure(first);
  await first.close();
  const from = performance.now(), second = await open(false), reopenMs = Number((performance.now() - from).toFixed(1));
  await second.close();
  console.log(JSON.stringify({ evidence: 'fixture, no model', machine: { cpu: cpus()[0]?.model, cores: cpus().length, node: process.version }, warmUp: warm.p50Ms, memory, file: { ...file, bytesForEach: Math.round(file.largestBytes / n), reopenMs } }, null, 2));
} finally { rmSync(dir, { recursive: true, force: true }); }
