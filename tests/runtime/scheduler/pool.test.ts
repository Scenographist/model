import assert from 'node:assert/strict';
import { test } from 'node:test';
import { available } from '../../../src/bench/hardware/observation.ts';
import { summarize } from '../../../src/bench/hardware/receipt.ts';
import type { ServingCell } from '../../../src/bench/hardware/serving.ts';
import { NativeAdmission } from '../../../src/admission/native-grant.ts';
import { FIXTURE_EPOCH, ManualClock } from '../../../src/core/clock.ts';
import { digestJson } from '../../../src/core/digest.ts';
import { BackendError } from '../../../src/runtime/backend.ts';
import { Gateway } from '../../../src/runtime/gateway.ts';
import { sealProfile } from '../../../src/runtime/profile.ts';
import { type PoolOptions, serve, WarmPool } from '../../../src/runtime/scheduler/pool.ts';
import type { RuntimeOption } from '../../../src/runtime/scheduler/select.ts';
import { type FixtureBackend, fixtureBackend, type FixtureBackendOptions, fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority, type SyntheticAuthority } from '../../../src/testing/synthetic-authority.ts';
import { checkedFact, fixtureBuild, fixtureCandidate, fixtureRegistry, fixtureResult, fixtureTask } from '../../../src/testing/synthetic-models.ts';
import { refusal } from '../supervisor/helpers.ts';

const text = { kind: 'text' } as const, LIMIT = 4096;
interface Made { readonly option: RuntimeOption; readonly authority: SyntheticAuthority; readonly backends: FixtureBackend[] }

function make(clock: ManualClock, id: string, { lanes = 1, shared = true, requests, limitBytes = LIMIT, project = SCOPE.project, approvedBy = 'owner', ...backend }: FixtureBackendOptions & { lanes?: number; shared?: boolean; requests?: number; limitBytes?: number; project?: string; approvedBy?: string } = {}): Made {
  const profile = fixtureProfile({ endpoint: `inproc:${id}`, memory: { ...fixtureProfile().memory, limitBytes } }), authority = syntheticAuthority(), scope = { ...SCOPE, project }, first = nativeGrant(profile, { scope, approvedBy }), backends: FixtureBackend[] = [];
  const admission = new NativeAdmission({ signed: authority.issue({ ...first, budgets: { ...first.budgets, ...(requests ? { requests } : {}) } }), authority, scope, purpose: 'evaluation', machine: MACHINE, clock });
  const open = (): readonly Gateway[] => Array.from({ length: lanes }, () => { const b = fixtureBackend(profile, { clock, ...backend }); backends.push(b); return new Gateway({ profile, shared, backend: b, grant: admission, epoch: () => 1, deviceBytes: 2 ** 30, clock }); });
  return { authority, backends, option: { id, candidate: id, build: id, runtime: 'fixture-runtime', platform: 'cpu', profile, admission, lanes, structured: 'checked', open } };
}
const pool = (clock: ManualClock, more: Partial<PoolOptions> = {}): WarmPool => new WarmPool({ clock, budgetBytes: () => 2 * LIMIT, maxWaiting: 1, idleMs: 10_000, ...more });
const settle = async (): Promise<void> => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
const loads = (m: Made): number => m.backends.filter((b) => b.calls.includes('load')).length;

test('a model is loaded once, waits in turn, and its queue is bounded', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), a = make(clock, 'a');
  const first = await p.lease(a.option);
  const second = p.lease(a.option);
  await settle();
  assert.equal(await refusal(p.lease(a.option)), 'QUEUE_FULL');
  await first.release(); await first.release();
  const l = await second;
  assert.ok((await l.gateway.generate({ prompt: 'x', output: text })).ok);
  const stop = new AbortController(), waiting = p.lease(a.option, stop.signal);
  await settle();
  stop.abort();
  assert.equal(await refusal(waiting), 'CANCELLED');
  assert.equal(await refusal(p.lease(a.option, stop.signal)), 'CANCELLED');
  await l.release();
  assert.deepEqual([loads(a), p.status()], [1, [{ option: 'a', state: 'ready', busy: 0, waiting: 0, bytes: LIMIT }]]);
  await p.close();
  assert.deepEqual([p.status(), await refusal(p.lease(a.option))], [[], 'UNLOADED']);
});

test('a caller with a short limit does not take the model from the others', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), a = make(clock, 'a', { lanes: 2, respond: (r) => (r.prompt === 'slow' ? [{ work: 5 }, { text: 'late' }] : 'ok') });
  const [x, y] = [await p.lease(a.option), await p.lease(a.option)];
  const late = await x.gateway.generate({ prompt: 'slow', output: text, maxWallMs: 1 });
  assert.equal(!late.ok && late.code, 'WALL_BUDGET_EXCEEDED');
  await x.release();
  assert.ok((await y.gateway.generate({ prompt: 'y', output: text })).ok);
  assert.deepEqual([p.failure(a.option.admission.cacheKey()), p.status()[0]?.state], [null, 'ready']);
  await y.release(); await p.close();
  assert.equal(await refusal(pool(clock).lease(make(clock, 'b', { shared: false }).option)), 'PROTOCOL_ERROR');
});

test('a loaded model is not lent to a caller whose own grant does not hold', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), a = make(clock, 'a');
  await (await p.lease(a.option)).release();
  const { grant } = a.option.admission, other = syntheticAuthority(), signed = other.issue(grant!);
  const as = (admission: NativeAdmission): Promise<string> => refusal(p.lease({ ...a.option, admission }));
  const forged = new NativeAdmission({ signed: { ...signed, signature: Buffer.alloc(64).toString('base64') }, authority: other, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock });
  assert.equal(forged.cacheKey(), a.option.admission.cacheKey());
  assert.equal(await as(forged), 'SIGNATURE_INVALID');
  other.stop(true);
  assert.equal(await as(new NativeAdmission({ signed, authority: other, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock })), 'KILL_SWITCH');
  // It is still there for the one it belongs to.
  await (await p.lease(a.option)).release();
  assert.equal(loads(a), 1);
  await p.close();
});

test('two projects never share what is loaded, even for the same model', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), a = make(clock, 'same'), b = make(clock, 'same', { project: 'other-project' });
  const [x, y] = [await p.lease(a.option), await p.lease(b.option)];
  assert.notEqual(x.gateway, y.gateway);
  assert.equal(p.warm().size, 2);
  assert.notEqual(a.option.admission.cacheKey(), b.option.admission.cacheKey());
  await x.release(); await y.release(); await p.close();
});

test('room is made only by unloading what nobody uses, the oldest first', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), [a, b, c] = [make(clock, 'a'), make(clock, 'b'), make(clock, 'c')] as const;
  const [x, y] = [await p.lease(a.option), await p.lease(b.option)];
  assert.equal(await refusal(p.lease(c.option)), 'MEMORY_BUDGET');
  await y.release(); await x.release();
  await (await p.lease(a.option)).release(); // now b is the oldest
  await (await p.lease(c.option)).release();
  assert.deepEqual(p.status().map((s) => s.option), ['a', 'c']);
  assert.ok(b.backends[0]!.calls.includes('unload'));
  // One in use and one idle: unloading the idle one would not be enough, so it stays.
  const q = pool(clock), [d, e] = [make(clock, 'd'), make(clock, 'e')], big = make(clock, 'big', { limitBytes: 2 * LIMIT });
  const busy = await q.lease(d.option);
  await (await q.lease(e.option)).release();
  assert.equal(await refusal(q.lease(big.option)), 'MEMORY_BUDGET');
  assert.deepEqual(q.status().map((s) => s.option), ['d', 'e']);
  await busy.release(); await q.close();
  const tiny = pool(clock, { budgetBytes: () => LIMIT - 1 });
  assert.equal(await refusal(tiny.lease(a.option)), 'MEMORY_BUDGET');
  await p.close();
});

test('memory that was not given back stays counted, and nothing takes its place', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock, { budgetBytes: () => LIMIT }), a = make(clock, 'a', { unload: async () => ({ released: false }) }), b = make(clock, 'b');
  await (await p.lease(a.option)).release();
  assert.equal(await refusal(p.lease(b.option)), 'MEMORY_BUDGET');
  assert.deepEqual(p.status().map((s) => s.state), ['lost']);
  assert.equal(await refusal(p.lease(a.option)), 'RUNTIME_UNAVAILABLE');
});

test('a revoked permission ends a loaded model, also for whoever waits', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), a = make(clock, 'a'), b = make(clock, 'b');
  await (await p.lease(a.option)).release();
  a.authority.revoke();
  assert.equal(await refusal(p.lease(a.option)), 'ADMISSION_REVOKED');
  assert.ok(a.backends[0]!.calls.includes('unload'));
  const held = await p.lease(b.option), waiting = refusal(p.lease(b.option));
  await settle();
  b.authority.revoke();
  await held.release();
  assert.deepEqual([await waiting, p.status()], ['ADMISSION_REVOKED', []]);
  const c = make(clock, 'c');
  await (await p.lease(c.option)).release();
  c.authority.stop(true);
  await p.recheck();
  assert.deepEqual(p.status(), []);
  // That was a decision and not a failure: with the switch off it can run again.
  c.authority.stop(false);
  await (await p.lease(c.option)).release();
  await p.close();
});

test('the last paid requests finish, although the grant is spent when the first comes back', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), a = make(clock, 'a', { lanes: 2, requests: 2 });
  const [x, y] = [await p.lease(a.option), await p.lease(a.option)], waiting = refusal(p.lease(a.option));
  assert.ok((await x.gateway.generate({ prompt: 'x', output: text })).ok);
  assert.ok((await y.gateway.generate({ prompt: 'y', output: text })).ok);
  await x.release();
  const unloads = (): number => a.backends.filter((b) => b.calls.includes('unload')).length;
  // One lane is still in use: nobody new gets in, and nothing is stopped.
  assert.deepEqual([await waiting, await refusal(p.lease(a.option)), unloads(), p.status()[0]?.busy], ['BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', 0, 1]);
  await p.recheck();
  assert.equal(unloads(), 0);
  await y.release();
  assert.deepEqual([unloads(), p.status()], [2, []]);
  // Any other end of the permission does not wait.
  const b = make(clock, 'b', { lanes: 2 }), held = await p.lease(b.option);
  b.authority.revoke();
  await p.recheck();
  assert.deepEqual(p.status(), []);
  await held.release();
});

test('a runtime that failed is not started again without a new grant', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock);
  const oom = make(clock, 'oom', { load: async () => { throw new BackendError('OUT_OF_MEMORY'); } });
  assert.equal(await refusal(p.lease(oom.option)), 'OUT_OF_MEMORY');
  assert.deepEqual([await refusal(p.lease(oom.option)), loads(oom), p.failure(oom.option.admission.cacheKey())], ['RUNTIME_FAILED_BEFORE', 1, 'OUT_OF_MEMORY']);
  const breaks = make(clock, 'breaks', { respond: () => [{ fail: new BackendError('RUNTIME_UNREACHABLE') }] });
  const l = await p.lease(breaks.option), waiting = refusal(p.lease(breaks.option));
  await settle();
  const a = await l.gateway.generate({ prompt: 'x', output: text });
  assert.equal(!a.ok && a.code, 'RUNTIME_UNREACHABLE');
  await l.release();
  assert.deepEqual([await waiting, await refusal(p.lease(breaks.option)), p.status()], ['RUNTIME_LOST', 'RUNTIME_FAILED_BEFORE', []]);
  // The same grant signed again is not a new one.
  assert.equal(await refusal(p.lease(make(clock, 'breaks').option)), 'RUNTIME_FAILED_BEFORE');
  await (await p.lease(make(clock, 'breaks', { approvedBy: 'second-owner' }).option)).release();
  await p.close();
});

test('an unused model is unloaded after its time, and one in use is not', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), a = make(clock, 'a', { lanes: 2 });
  const [x, y] = [await p.lease(a.option), await p.lease(a.option)];
  assert.notEqual(x.gateway, y.gateway);
  await x.release();
  clock.advance(20_000); await settle();
  assert.equal(p.status()[0]!.busy, 1);
  await y.release();
  clock.advance(9_999); await settle();
  assert.equal(p.status().length, 1);
  clock.advance(1); await settle();
  assert.deepEqual(p.status(), []);
});

test('serving chooses once: when the chosen runtime fails, no other one is tried', async () => {
  const clock = new ManualClock(FIXTURE_EPOCH), p = pool(clock), good = make(clock, 'good'), bad = make(clock, 'bad', { load: async () => { throw new BackendError('OUT_OF_MEMORY'); } });
  const s = served([bad.option, good.option], clock);
  const first = await serve(p, s, { prompt: 'x', output: text }), again = await serve(p, s, { prompt: 'x', output: text });
  assert.deepEqual([first.selection.outcome === 'selected' && first.selection.option, first.refusal, again.refusal, loads(good)], ['bad', 'OUT_OF_MEMORY', 'RUNTIME_FAILED_BEFORE', 0]);
  const fine = await serve(p, served([good.option], clock), { prompt: 'x', output: text });
  assert.deepEqual([fine.refusal, fine.result?.ok, p.status()[0]!.busy], [null, true, 0]);
  const none = await serve(p, { ...s, receipts: [] }, { prompt: 'x', output: text });
  assert.deepEqual([none.result, none.refusal], [null, 'NONE_ELIGIBLE']);
  await p.close();
});

/** Two options that are equal but for their names, so that the first name wins. */
function served(options: readonly RuntimeOption[], clock: ManualClock): Parameters<typeof serve>[1] {
  const one = summarize([available(1), available(1)]), GIB = 2 ** 30;
  const candidates = options.map(({ id, profile: { identity } }) => fixtureCandidate({ id, builds: [fixtureBuild({ id, tokenizerSha256: checkedFact(identity.tokenizerDigest), chatTemplateSha256: checkedFact(identity.chatTemplateDigest), files: checkedFact([{ name: 'w', bytes: 2 * GIB, sha256: identity.modelDigest }]), runtimes: checkedFact([{ name: 'fixture-runtime', platform: 'cpu', modalities: ['text'] }]) })] }));
  const cells = options.map((o): ServingCell => ({ id: o.id, subject: o.id, runtime: o.runtime, device: 'cpu', contextTokens: 64, concurrency: 1, state: 'synthetic', reason: null, launchDigest: o.admission.grant!.runtime.launchDigest, profileDigest: sealProfile(o.profile).digest, model: null, inputTokens: available(1), firstLoadMs: available(1), repeatLoadMs: available(1), peakBytes: available(1), attempts: 1, failures: {}, metrics: { firstTextMs: one, inputTokensPerSecond: one, decodeTokensPerSecond: one, wallMs: one, cancelMs: one } }));
  const body = { schema: 'sceno.model.serving-receipt/v1', measuredAt: new Date(FIXTURE_EPOCH).toISOString(), hostFingerprint: MACHINE.fingerprint, plan: { contexts: [64], concurrency: [1], outputTokens: 4, warmups: 1, repetitions: 1, cancellations: 0, seed: 1 }, cells, counts: { measured: 0, synthetic: cells.length, unsupported: 0, blocked: 0, failed: 0 } } as const;
  return {
    options, registry: fixtureRegistry(candidates), results: candidates.map((c) => fixtureResult(c, { platform: 'cpu' })), receipts: [{ ...body, digest: digestJson(body) }], now: clock.now(),
    machine: { fingerprint: MACHINE.fingerprint, memory: () => ({ totalBytes: 16 * GIB, freeBytes: 8 * GIB }) },
    need: { scope: SCOPE, purpose: 'evaluation', task: fixtureTask({ contextTokens: 64 }), structured: null, concurrency: 1, outputTokens: 4, maxFirstTextMs: 10, minDecodeTokensPerSecond: 1, maxCancelMs: 10, maxMemoryBytes: GIB },
  };
}
