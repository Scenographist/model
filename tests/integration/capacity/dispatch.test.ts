import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FileJournal } from '../../../src/storage/chained-log.ts';
import { ManualClock, systemClock } from '../../../src/core/clock.ts';
import { sha256 } from '../../../src/core/digest.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { computeSpec, meshTopology } from '../../../src/native-operations/mesh.ts';
import { NativeWorker } from '../../../src/native/worker.ts';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { LocalDispatch } from '../../../src/runtime/capacity/dispatch.ts';
import { MemoryLedger } from '../../../src/runtime/capacity/ledger.ts';
import { HEADERS, readRequest, readResponse, sign, signatureMatches } from '../../../src/service/contract.ts';
import { Replay, scoped } from '../../../src/service/replay/replay.ts';
import { listen } from '../../../src/service/server.ts';
import { ModelService, PATHS } from '../../../src/service/service.ts';
import { workerRig } from '../../../src/testing/native-worker.ts';
import { fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { SCOPE } from '../../../src/testing/synthetic-authority.ts';
import { fresh, KEY } from '../../service/support.ts';
import { NEEDS_SANDBOX } from '../../runtime/supervisor/helpers.ts';

installNetworkGuard('local-only', { relax: true });
const root = fileURLToPath(new URL('../../../', import.meta.url));
const compute = resolve(process.env['SCENO_COMPUTE'] ?? join(root, 'native/target/release/sceno-compute'));
const required = process.env['SCENO_CAPACITY_INTEGRATION'] === '1';
const mb = 1024 ** 2, scope = SCOPE;
const policy = { units: { cores: 4 }, all: { running: 4, waiting: 4 }, project: { running: 4, waiting: 4, share: 1 }, agingMs: 100 };
const tetrahedron = { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], triangles: [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]] } as const;
const schema = '{"type":"object","additionalProperties":false,"required":["answer"],"properties":{"answer":{"type":"string","maxLength":40}}}';

function deferred() {
  let finish!: () => void;
  const waiting = new Promise<void>((done) => { finish = done; });
  return { waiting, finish };
}

async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 15_000;
  while (!check()) {
    assert.ok(Date.now() < end, 'the expected state was never reached');
    await new Promise((done) => setTimeout(done, 10));
  }
}

function rss(pid: number | undefined): number | null {
  if (pid === undefined) return null;
  try {
    const m = /^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Number(m[1]) * 1024 : null;
  } catch { return null; }
}

function signRequest(body: string) {
  const envelope = { keyId: 'k1', timestampMs: String(Date.now()), nonce: randomUUID() };
  const headers = { 'content-type': 'application/json', [HEADERS.keyId]: envelope.keyId, [HEADERS.timestampMs]: envelope.timestampMs, [HEADERS.nonce]: envelope.nonce, [HEADERS.signature]: sign(KEY, 'request', PATHS.request, envelope, body) };
  return async (url: string, signal?: AbortSignal) => {
    const response = await fetch(url + PATHS.request, { method: 'POST', headers, body, ...(signal ? { signal } : {}) });
    const text = await response.text();
    const signed = signatureMatches(KEY, 'response', PATHS.request, { ...envelope, signature: response.headers.get(HEADERS.signature) ?? '' }, text);
    return { status: response.status, text, signed };
  };
}

test('signed service, confined inference and a built Rust worker share one physical-memory ledger', {
  timeout: 120_000, skip: required ? false : existsSync(compute) ? NEEDS_SANDBOX : 'build sceno-compute, or set SCENO_COMPUTE',
}, async (t) => {
  assert.ok(existsSync(compute), 'required integration needs the built sceno-compute');
  assert.equal(NEEDS_SANDBOX, false, 'required integration needs Bubblewrap');
  const temp = mkdtempSync(join(tmpdir(), 'capacity-dispatch-'));
  const replay = await Replay.open({ clock: systemClock, store: new FileJournal(join(temp, 'requests')), create: true });
  const rig = workerRig({ name: 'capacity-proof', profile: {
    identity: { ...fixtureProfile().identity, contextTokens: 4096 },
    limits: { maxOutputTokens: 16, maxWallMs: 20_000, maxResponseBytes: 65_536, loadMs: 30_000, unloadMs: 10_000 },
  } });
  const resident = rig.profile.memory.limitBytes;
  const capacity = resident + 128 * mb;
  const ledger = new MemoryLedger({ stores: { host: capacity }, storeOf: { cpu: 'host' } });
  const dispatch = new LocalDispatch({ clock: systemClock, ledger, policy, reconciled: () => true });
  const releaseResident = dispatch.reserveResident('no-weight-resident', 'cpu', resident, () => rig.backend.process?.state === 'stopped');
  const frees: number[] = [];
  ledger.onFree(() => frees.push(ledger.used('host')));
  t.after(async () => { await rig.gateway.unload(); releaseResident(); dispatch.close(); await replay.close(); rmSync(temp, { recursive: true, force: true }); });
  const { identity } = rig.profile;
  const budgeted = dispatch.service({
    scope, transient: { units: { cores: 1 }, memory: [{ device: 'cpu', bytes: 64 * mb }] },
    allowed: () => {
      const [denial] = rig.admission.denials(rig.profile, rig.gateway.profileDigest);
      return denial ? new Refusal(denial.code, denial.reason) : null;
    },
    ended: () => ['ready', 'closed'].includes(rig.gateway.state),
  });
  const server = await listen(new ModelService({ gateway: rig.gateway, keys: new Map([['k1', KEY]]), clock: systemClock, replay, dispatch: budgeted }), 'http://127.0.0.1:0');
  t.after(() => server.close());
  await rig.gateway.load();
  const process = rig.backend.process;
  assert.ok(process && process.state === 'running', 'the supervisor must have started a real process');
  assert.equal(releaseResident(), false);

  let inferenceCalls = 0, geometryStarts = 0, geometryPid: number | undefined, geometryRss: number | null = null, geometryEnded = false;
  const actual = rig.backend.generate.bind(rig.backend);
  rig.backend.generate = (...args) => { inferenceCalls++; return actual(...args); };
  const inGeometry = deferred(), releaseGeometry = deferred();
  t.after(() => releaseGeometry.finish());
  const geometry = dispatch.run({
    id: 'one-geometry-operation', scope, level: 'engineering', demand: { units: { cores: 1 }, memory: [{ device: 'cpu', bytes: 128 * mb }], model: null },
    deadline: Date.now() + 40_000, expectedMs: null,
  }, async () => {
    geometryStarts++;
    const worker = await NativeWorker.start(computeSpec(compute, root));
    geometryPid = worker.pid;
    geometryRss = rss(geometryPid);
    try {
      const digest = '0'.repeat(64), reply = await worker.ask({
        caller: { accountId: scope.tenant, projectId: scope.project }, scene: null, capability: meshTopology.capability,
        profile: { id: 'fixture', revision: '1', sha256: digest },
        budget: { maxWallMs: 10_000, maxMemoryBytes: 128 * mb, maxOutputBytes: 16_384 },
        input: { schemaId: 'fixture.mesh', schemaSha256: digest, text: '{}' },
        output: { schemaId: 'fixture.topology', schemaSha256: digest }, tensors: meshTopology.tensors(tetrahedron),
      });
      const topology = meshTopology.read(reply, tetrahedron);
      assert.equal(reply.response.evidence.kind, 'computed');
      assert.deepEqual([topology.vertices, topology.edges, topology.faces, topology.watertight], [4, 6, 4, true]);
      inGeometry.finish();
      await releaseGeometry.waiting;
    } finally { await worker.close(); geometryEnded = true; }
  }, () => geometryEnded);
  void geometry.catch(() => inGeometry.finish());
  await inGeometry.waiting;
  assert.ok(geometryPid && rss(geometryPid), 'the geometry worker must be resident while the request waits');
  assert.equal(ledger.used('host'), capacity);
  const now = Date.now();
  const body = fresh([
    { path: '/caller/accountId', value: scope.tenant }, { path: '/caller/projectId', value: scope.project },
    { path: '/issuedAtMs', value: now }, { path: '/expiresAtMs', value: now + 60_000 },
    { path: '/model/id', value: identity.modelId }, { path: '/model/revision', value: identity.modelDigest },
    { path: '/tools', value: [] }, { path: '/budget/maxToolCalls', value: 0 },
    { path: '/budget/maxOutputTokens', value: 16 }, { path: '/budget/maxWallMs', value: 30_000 },
    { path: '/budget/maxMemoryBytes', value: capacity },
    { path: '/output/schemaText', value: schema }, { path: '/output/schemaSha256', value: sha256(schema) },
  ]);
  const parsed = readRequest(body);
  const disconnectedId = randomUUID();
  const disconnectedBody = JSON.stringify({ ...parsed, requestId: disconnectedId, cancellationId: randomUUID() });
  const connection = new AbortController();
  const disconnected = assert.rejects(signRequest(disconnectedBody)(server.endpoint, connection.signal), { name: 'AbortError' });
  await until(() => dispatch.status().waiting === 1);
  connection.abort();
  await disconnected;
  await until(() => dispatch.status().waiting === 0);
  await until(() => replay.find(scoped(scope.tenant, disconnectedId))?.state === 'unknown');
  const abandoned = await signRequest(disconnectedBody)(server.endpoint);
  assert.ok(abandoned.signed);
  assert.ok(['CANCELLED', 'OUTCOME_UNKNOWN'].includes(JSON.parse(abandoned.text).error.code), abandoned.text);
  assert.deepEqual([inferenceCalls, dispatch.status().waiting, ledger.used('host')], [0, 0, capacity]);
  const startedAt = performance.now();
  const send = signRequest(body), call = send(server.endpoint);
  await until(() => dispatch.status().waiting === 1);
  const joined = signRequest(body)(server.endpoint);
  assert.deepEqual([inferenceCalls, geometryStarts, dispatch.status().running, ledger.used('host')], [0, 1, 1, capacity]);
  releaseGeometry.finish();
  await geometry;
  assert.equal(rss(geometryPid), null);
  const first = await call, queuedServiceWallMs = performance.now() - startedAt, same = await joined;
  assert.deepEqual([first.status, first.signed, same.signed], [200, true, true]);
  assert.equal(same.text, first.text);
  const result = readResponse(first.text, readRequest(body), body);
  assert.deepEqual([result.status, result.evidence.kind, result.output?.text], ['completed', 'fixture', '{"answer":"synthetic"}'], result.error?.code);
  const paid = rig.admission.spent;
  assert.ok(paid > 0);
  const replayed = await send(server.endpoint), retry = await signRequest(body)(server.endpoint);
  assert.deepEqual([replayed.status, JSON.parse(replayed.text).error.code, retry.signed, retry.text], [409, 'REPLAYED', true, first.text]);
  const foreign = JSON.stringify({ ...parsed, requestId: randomUUID(), cancellationId: randomUUID(), caller: { ...parsed.caller, accountId: 'foreign-fixture-account' } });
  const refused = await signRequest(foreign)(server.endpoint);
  assert.deepEqual([refused.signed, JSON.parse(refused.text).error.code], [true, 'NOT_PERMITTED']);
  assert.deepEqual([inferenceCalls, geometryStarts, rig.admission.spent, ledger.used('host')], [1, 1, paid, resident]);
  await rig.gateway.unload();
  assert.equal(process.state, 'stopped');
  assert.equal(releaseResident(), true);
  assert.equal(releaseResident(), true);
  assert.deepEqual([ledger.used('host'), ledger.peak('host'), frees.length], [0, capacity, 3]);
  t.diagnostic(JSON.stringify({ queuedServiceWallMs, trackedPeakBytes: ledger.peak('host'), supervisorProcessPeakRssBytes: process.peakBytes, geometrySampleRssBytes: geometryRss, settlements: frees.length }));
});

test('restart uncertainty and an unconfirmed exit keep capacity unavailable', async () => {
  const clock = new ManualClock(), ledger = new MemoryLedger({ stores: { host: 8 }, storeOf: { cpu: 'host' } });
  let reconciled = false;
  const dispatch = new LocalDispatch({ clock, ledger, policy, reconciled: () => reconciled });
  const work = { id: 'fixture', scope, level: 'batch' as const, demand: { units: { cores: 1 }, memory: [{ device: 'cpu', bytes: 8 }], model: null }, deadline: clock.now() + 1_000, expectedMs: null };
  let ran = 0;
  const execute = async (): Promise<void> => { ran++; };
  await assert.rejects(dispatch.run(work, execute, () => true), { code: 'CAPACITY_UNCERTAIN' });
  assert.throws(() => dispatch.reserveResident('unknown', 'cpu', 8, () => true), { code: 'CAPACITY_UNCERTAIN' });
  reconciled = true;
  await dispatch.run(work, execute, () => false);
  assert.deepEqual([ran, ledger.used('host'), dispatch.status().running], [1, 8, 0]);
  const stop = new AbortController();
  const waiting = dispatch.run({ ...work, id: 'waiting' }, execute, () => true, stop.signal);
  stop.abort(new Refusal('CANCELLED', 'fixture connection closed'));
  await assert.rejects(waiting, { code: 'CANCELLED' });
  assert.deepEqual([ran, ledger.used('host'), dispatch.status().waiting], [1, 8, 0]);
  let allowed = true;
  const revoked = dispatch.run({ ...work, id: 'revoked', allowed: () => allowed ? null : new Refusal('ADMISSION_REVOKED', 'the fixture approval ended') }, execute, () => true);
  allowed = false;
  dispatch.recheck();
  await assert.rejects(revoked, { code: 'ADMISSION_REVOKED' });
  assert.equal(ran, 1);
  dispatch.close();
  assert.throws(() => dispatch.reserveResident('closed', 'cpu', 1, () => true), { code: 'UNLOADED' });
});

test('fixture measures uncontended dispatch overhead separately from worker latency', async (t) => {
  const ledger = new MemoryLedger({ stores: { host: 8 }, storeOf: { cpu: 'host' } });
  const dispatch = new LocalDispatch({ clock: systemClock, ledger, policy, reconciled: () => true });
  const demand = { units: { cores: 1 }, memory: [{ device: 'cpu', bytes: 8 }], model: null };
  const samples = 100;
  const collect = async (gated: boolean): Promise<number[]> => {
    const times: number[] = [];
    for (let i = 0; i < samples; i++) {
      const start = performance.now(), work = async (): Promise<number> => i + 1;
      const value = gated ? await dispatch.run({ id: String(i), level: 'interactive', scope, demand, deadline: Date.now() + 1000, expectedMs: null }, work, () => true) : await work();
      assert.equal(value, i + 1);
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b);
  };
  const direct = await collect(false), gated = await collect(true);
  const p95 = (values: number[]): number => values[Math.ceil(values.length * 0.95) - 1]!;
  assert.deepEqual([ledger.used('host'), ledger.peak('host')], [0, 8]);
  dispatch.close();
  t.diagnostic(JSON.stringify({ samples, directP95Ms: p95(direct), gatedP95Ms: p95(gated), addedP95Ms: p95(gated) - p95(direct) }));
});
