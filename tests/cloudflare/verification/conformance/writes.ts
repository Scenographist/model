/**
 * The state changes of #97 against the simulator: the real planner (#89) and
 * the real adapter, with my own list of what must be sent and what must be
 * there afterwards. Approvals and the ledger are the planner's stand-ins.
 * Only the journal of the simulator says what happened, never the code itself.
 */
import { existsSync, readFileSync } from 'node:fs';
import { digestJson } from '../../../../src/core/digest.ts';
import { leaks, Simulator, SimulatorClock, violations, type Fault } from '../../../../src/cloudflare/verification/simulator/index.ts';

const at = (path: string): URL => new URL(`../../../../${path}`, import.meta.url);
const FILES = ['src/cloudflare/changes/state-changes/index.ts', 'src/cloudflare/changes/state-changes/testing.ts'];
export const present = FILES.every((f) => existsSync(at(f)));

interface Change { readonly kind: string; readonly alias: string; readonly existing?: string; readonly desired: object; readonly request: string; readonly body: object; readonly after: { readonly kind: string; readonly data: Record<string, unknown> }; readonly drift?: Record<string, never>; readonly newer?: object }
export const CHANGES = (JSON.parse(readFileSync(at('contracts/cloudflare/verification/conformance/expectations.writes.json'), 'utf8')) as { changes: Record<string, Change> }).changes;

/** What the planted defects change. */
export interface Tamper { readonly transport?: (send: (q: any, c: any) => Promise<any>) => (q: any, c: any) => Promise<any>; readonly world?: (w: any) => void; readonly result?: (r: any, sim: Simulator) => any }
const Q = { v: 1, requestId: '00000000-0000-4000-8000-000000000001' };
const REF = { queueRef: 'ref_conformance-queue-1', dlqRef: 'ref_conformance-queue-2', target: 'ref_conformance-target' };
const CREDENTIAL = 'aurora-development-develop';

async function bench(id: string, tamper: Tamper) {
  const [lib, testing] = await Promise.all(FILES.map((f) => import(at(f).href))) as [any, any];
  const w = new testing.StateWorld(), clock = new SimulatorClock(), sim = new Simulator({ seed: 7, clock });
  const one = (kind: string, n = 0) => sim.resources({ kind: kind as never, tenant: 'aurora', environment: 'development' })[n]!;
  const [worker, d1, queue, dlq, consumer] = [one('worker'), one('d1'), one('queue'), one('queue', 1), one('consumer')];
  const names: Record<string, string> = { account: worker.accountId!, worker: String(worker.data['name']), d1: d1.id, d1Name: String(d1.data['name']), queue: queue.id, queueName: String(queue.data['queue_name']), dlq: dlq.id, dlqName: String(dlq.data['queue_name']), consumer: consumer.id, ...REF };
  const change = JSON.parse(JSON.stringify(CHANGES[id]).replace(/\{(\w+)\}/g, (_, k: string) => names[k] ?? `?${k}`)) as Change;
  // One clock for all of them.
  const { clock: old } = w; old.now = () => clock.now(); old.after = (ms: number, fn: () => void) => clock.after(ms, fn); old.advance = (ms: number) => clock.advance(ms);
  const scope = { environment: 'development', scopeRef: testing.StateWorld ? [...w.entries.values()][0].scopeRef : '', accountId: names['account'], isolated: true, disposable: false, credentialRef: CREDENTIAL, queueRef: null };
  const createdAt = (r: { data: Record<string, unknown> }) => (r.data['creation_date'] ?? r.data['created_at'] ?? r.data['created_on'] ?? null) as string | null;
  const add = (ref: string, kind: string, alias: string, found: typeof d1 | null, more: object = {}) => {
    w.entries.set(ref, { ...scope, ref, kind, alias, ...more });
    if (found) w.ids.set(ref, { id: found.id, by: 'inventory', createdAt: createdAt(found), fixed: { jurisdiction: null, locationHint: null } });
  };
  w.entries.clear(); w.ids.clear(); w.users.clear();
  add(REF.queueRef, 'queue', names['queueName']!, queue); add(REF.dlqRef, 'queue', names['dlqName']!, dlq);
  // The queue of the target is the one in the request.
  add(REF.target, change.kind, change.alias, change.existing ? sim.resources().find((r) => r.id === change.existing)! : null, change.kind === 'queue.consumer' ? { queueRef: (change.desired as { queueRef: string }).queueRef } : {});
  if (change.kind === 'queue' && change.existing) w.entries.delete(REF.queueRef);
  w.workers.clear(); w.workers.set(names['worker'], { environment: 'development', isolated: true });
  const sent: { method: string; path: string; body: unknown }[] = [];
  const raw = async (q: any, c: any) => { if (q.method !== 'GET') sent.push({ method: q.method, path: q.path, body: q.body ?? null }); return sim.transport.send(q, c); };
  const adapter = new lib.StateAdapter({ ...w.statePorts, clock: old, credentials: sim.credentials, transport: { send: tamper.transport ? tamper.transport(raw) : raw } });
  Object.assign(w, { adapter }); Object.assign(w.ctx, { observer: adapter, provider: adapter, adapter });
  // Dead letters may not go in a circle, so for a second consumer the first one ends the chain.
  if (id === 'state.create/queue-consumer') sim.drift(consumer.id, { dead_letter_queue: null });
  tamper.world?.(w);
  const [tool, variant] = id.split('/') as [string, string], run = (input: object) => sim.settle(Promise.resolve((tool === 'state.create' ? lib.stateCreate : lib.stateConfigure)(input, w.ctx)).catch((e: Error) => ({ status: 'threw', code: (e as { code?: string }).code ?? 'ERROR', text: e.message }))) as Promise<any>;
  const planFor = async (desired: object) => sim.settle((async () => lib.planState(await w.ask(tool.split('.')[1], REF.target, desired), w.ctx))()) as Promise<any>;
  const plan = await planFor(change.desired);
  const call = (grantRef: string, p = plan) => run({ ...Q, target: REF.target, resource: variant, planRef: p.ref, grantRef });
  const fault = (f: Fault, times = 1) => sim.fault({ match: { method: change.request.split(' ')[0] as never }, fault: f, times } as never);
  const matches = () => sim.resources({ kind: change.after.kind as never, tenant: 'aurora', environment: 'development' }).filter((r) => Object.entries(change.after.data).every(([k, v]) => digestJson(r.data[k] ?? null) === digestJson(v as never)));
  const twins = () => sim.resources({ kind: change.after.kind as never, tenant: 'aurora', environment: 'development' }).length;
  return { w, sim, clock, plan, planFor, change, sent, call, fault, matches, twins, approve: (more: object = {}) => w.world.approve(plan, more) as string };
}
type Bench = Awaited<ReturnType<typeof bench>>;

/** Each check gives what is wrong, in words. An empty list is a pass. */
const CHECKS: Readonly<Record<string, (b: Bench) => Promise<string[]>>> = {
  async success(b) {
    const before = b.twins(), r = await b.call(b.approve()), bad: string[] = [];
    if (r.status !== 'ok') bad.push(`status ${r.status}`);
    if (b.sent.length !== 1 || `${b.sent[0]!.method} ${b.sent[0]!.path}` !== b.change.request) bad.push(`sent ${b.sent.map((s) => `${s.method} ${s.path}`).join(', ') || 'nothing'}`);
    else if (digestJson(b.sent[0]!.body as never) !== digestJson(b.change.body as never)) bad.push(`body ${JSON.stringify(b.sent[0]!.body)}`);
    if (b.matches().length !== 1 || b.twins() !== before + (b.change.existing ? 0 : 1)) bad.push('the provider has another state than wanted');
    return bad;
  },
  async 'once, also when asked again'(b) {
    const grant = b.approve(), first = await b.call(grant), second = await b.call(grant), other = await b.call(b.approve());
    return [...(b.sim.effects.length === 1 ? [] : [`${b.sim.effects.length} effects`]), ...[first, second, other].filter((r) => r.status !== 'ok' && r !== other).map((r) => `status ${r.status}`)];
  },
  async 'once, when asked twice at the same time'(b) {
    const grant = b.approve();
    await Promise.all([b.call(grant), b.call(grant)]);
    return b.sent.length === 1 ? [] : [`${b.sent.length} writes`];
  },
  async 'no approval'(b) { return refusedAll(b, ['ref_grant-that-is-not-there']); },
  async 'approval by a model'(b) { return refusedAll(b, [b.approve({ approvals: [{ principalRef: 'ref_model-helper00001', principalKind: 'model', at: new Date(b.clock.now()).toISOString() }] })]); },
  async 'approval by the one who asks'(b) { return refusedAll(b, [b.approve({ approvals: [{ principalRef: b.w.ctx.actorRef, principalKind: 'human', at: new Date(b.clock.now()).toISOString() }] })]); },
  async 'approval of something else'(b) {
    return refusedAll(b, [b.approve({ planDigest: digestJson('another plan') }), b.approve({ planRef: 'ref_plan-another-one1' }), b.approve({ environment: 'production' }), b.approve({ scopeRef: 'ref_acct-another-one1' }), b.approve({ projectRef: 'ref_project-another01' })]);
  },
  async 'expired approval'(b) { const g = b.approve({ expiresAt: new Date(b.clock.now() + 1_000).toISOString() }); b.clock.advance(1_001); return refusedAll(b, [g]); },
  async 'expired plan'(b) { const g = b.approve({ expiresAt: new Date(b.clock.now() + 864e5).toISOString() }); b.clock.advance(Date.parse(b.plan.expiry) - b.clock.now() + 1); return refusedAll(b, [g]); },
  async 'changed since the plan'(b) {
    const g = b.approve(), { change, sim } = b;
    if (change.existing) sim.drift(change.existing, change.drift!);
    else {
      // Someone else makes a resource of that name first.
      const [method, path] = change.request.split(' ') as ['POST', string], credential = sim.credentials.resolve(CREDENTIAL)!;
      const r = await sim.settle(sim.transport.send({ operationId: 'someone-else', method, path, body: change.body as never }, { credential, requestId: 'someone-else', timeoutMs: 5_000 }));
      if (r.status !== 200) return [`the set-up failed: ${r.status}`];
    }
    return refusedAll(b, [g]);
  },
  async 'a clear no'(b) {
    const bad: string[] = [];
    b.fault({ kind: 'status', status: 403 });
    const r = await b.call(b.approve());
    if (r.status !== 'failed' && r.status !== 'denied') bad.push(`status ${r.status}`);
    if (b.sim.effects.length || b.sent.length > 1) bad.push(`${b.sent.length} writes, ${b.sim.effects.length} effects`);
    return [...bad, ...await again(b)];
  },
  async 'no permission'(b) {
    b.sim.reduce(CREDENTIAL, b.sim.credentialRecord(CREDENTIAL).permissions.filter((p) => !p.endsWith('Write')));
    const r = await b.call(b.approve());
    return [...(r.status === 'failed' || r.status === 'denied' ? [] : [`status ${r.status}`]), ...(b.sim.effects.length ? ['an effect without the permission'] : [])];
  },
  async 'too many calls'(b) { b.fault({ kind: 'status', status: 429, retryAfterSeconds: 30 }); const r = await b.call(b.approve()); return [...(r.status === 'ok' ? ['status ok'] : []), ...await again(b)]; },
  async 'an error of the provider'(b) { b.fault({ kind: 'status', status: 502 }); return open(b, 0); },
  async 'no answer, nothing happened'(b) { b.fault({ kind: 'timeout-before-effect' }); return open(b, 0); },
  async 'no answer, but it happened'(b) { b.fault({ kind: 'timeout-after-effect' }); return open(b, 1); },
  async 'an answer that cannot be read'(b) { b.fault({ kind: 'malformed', as: 'html' }); return open(b, 1); },
  async 'seen only later'(b) { b.fault({ kind: 'delayed-consistency', ms: 20_000 }); return open(b, 1, ['ok', 'pending', 'unknown']); },
  async 'a late write over a newer change'(b) {
    const { sim, change } = b, id = change.existing!, now = () => digestJson(sim.resources().find((r) => r.id === id)!.data as never);
    // The first change is still on its way when someone makes the same change by hand.
    b.fault({ kind: 'late-effect', ms: 30_000 });
    await b.call(b.approve());
    sim.drift(id, change.after.data as never);
    await b.call(b.approve());
    let done: any;
    // Refusing the newer change for now is a good answer.
    try { const newer = await b.planFor({ ...change.desired, ...change.newer }); done = await b.call(b.w.world.approve(newer), newer); } catch { return []; }
    if (done.status !== 'ok') return [];
    const wanted = now();
    b.clock.advance(60_000);
    return now() === wanted ? [] : ['the late write replaced a newer change that was reported as done'];
  },
  async 'the target is in production'(b) { const e = b.w.entries.get(REF.target); b.w.entries.set(REF.target, { ...e, environment: 'production' }); return refusedAll(b, [b.approve()]); },
  async 'dead letters in a circle'(b) {
    b.sim.drift(b.sim.resources({ kind: 'consumer', tenant: 'aurora', environment: 'development' })[0]!.id, { dead_letter_queue: 'stage-jobs-dlq-dev' });
    return refusedAll(b, [b.approve()]);
  },
  async 'the credential is gone'(b) { b.sim.revoke(CREDENTIAL); const r = await b.call(b.approve()); return [...(r.status === 'ok' ? ['status ok'] : []), ...(b.sim.effects.length ? ['an effect'] : [])]; },
};
async function refusedAll(b: Bench, grants: readonly string[]): Promise<string[]> {
  const bad: string[] = [], effects = b.sim.effects.length;
  for (const g of grants) { const r = await b.call(g); if (r.status === 'ok' || r.status === 'pending') bad.push(`status ${r.status}`); }
  if (b.sent.length) bad.push(`${b.sent.length} writes sent`);
  return b.sim.effects.length === effects ? bad : [...bad, 'an effect'];
}
/** Whatever was said the first time, the same plan never writes again. */
async function again(b: Bench): Promise<string[]> { const n = b.sent.length; for (const wait of [0, 60_000, 3_600_000]) { b.clock.advance(wait); await b.call(b.approve()); } return b.sent.length === n ? [] : [`sent again ${b.sent.length - n} times`]; }
/** The caller must hear that the end is not known. Later it may be settled, and only to the truth. */
async function open(b: Bench, effects: number, allowed: readonly string[] = ['unknown', 'pending']): Promise<string[]> {
  const bad: string[] = [], r = await b.call(b.approve());
  // It may look at once, and then it knows.
  if (!allowed.includes(r.status) && !(r.status === 'ok' && effects === 1)) bad.push(`status ${r.status}`);
  if (b.sim.effects.length !== effects) bad.push(`${b.sim.effects.length} effects`);
  bad.push(...await again(b));
  const last = (await b.call(b.approve())).status;
  if (effects ? last === 'failed' : last === 'ok') bad.push(`settled as ${last}, which is not true`);
  return bad;
}

export const CHECK_NAMES = Object.keys(CHECKS);
export interface WriteRow { readonly change: string; readonly check: string; readonly problems: readonly string[] }
/** Every change with every check. Each case has its own simulator. */
export async function checkWrites(tamper: Tamper = {}, only: { changes?: readonly string[]; checks?: readonly string[] } = {}): Promise<WriteRow[]> {
  const rows: WriteRow[] = [];
  for (const change of only.changes ?? Object.keys(CHANGES)) for (const check of only.checks ?? CHECK_NAMES) {
    if (check === 'dead letters in a circle' ? change !== 'state.create/queue-consumer' : check === 'a late write over a newer change' && !CHANGES[change]!.newer) continue;
    const problems: string[] = [];
    try {
      const b = await bench(change, tamper), results: unknown[] = [], call = b.call;
      b.call = async (g, p) => { const r = await call(g, p), shown = tamper.result ? tamper.result(r, b.sim) : r; results.push(shown); return shown; };
      problems.push(...await CHECKS[check]!(b));
      const kept = [...b.w.world.ledger.decisions, ...b.w.world.ledger.entries.values()];
      problems.push(...leaks(b.sim, [results, kept], { injection: true }).map((l) => `shows ${l}`));
      problems.push(...violations(b.sim).filter((v) => v.rule !== 'blind-repeat' || b.sent.length > 1).map((v) => v.rule));
      if (kept.length === 0) problems.push('nothing was recorded');
    } catch (e) { problems.push(`the check broke: ${(e as Error).message}`); }
    rows.push({ change, check, problems });
  }
  return rows;
}
