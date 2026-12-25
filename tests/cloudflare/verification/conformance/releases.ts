/**
 * Development releases of #96 against the simulator: the real release code,
 * adapter and planner, with my own list of what must be sent and what must be
 * true afterwards. Approvals, ledger and health answers are the stand-ins of
 * that code. Only the simulator says what was uploaded and what serves traffic.
 */
import { existsSync } from 'node:fs';
import { digestJson } from '../../../../src/core/digest.ts';
import { leaks, Simulator, SimulatorClock, violations, type Fault } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { requestProblems } from './outgoing.ts';

const at = (path: string): URL => new URL(`../../../../${path}`, import.meta.url);
const FILES = ['src/cloudflare/changes/dev-release/index.ts', 'src/cloudflare/changes/dev-release/testing.ts', 'src/cloudflare/changes/planner/index.ts'];
export const present = FILES.every((f) => existsSync(at(f)));

const CREDENTIAL = 'aurora-development-develop', ID = '00000000-0000-4000-8000-000000000001', PEOPLE = { projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01' };
type Json = Record<string, any>;
export interface Tamper { readonly transport?: (send: (q: any, c: any) => Promise<any>) => (q: any, c: any) => Promise<any>; readonly world?: (w: any) => void; readonly result?: (r: any, sim: Simulator) => any }
export interface Setup { /** As the code of #96 assumes, or as the provider's documentation leaves it: unknown. */ readonly etag?: 'digest' | 'unknown' }

export async function releaseBench(tamper: Tamper = {}, { etag = 'digest' }: Setup = {}) {
  const [lib, testing, planner] = await Promise.all(FILES.map((f) => import(at(f).href))) as [any, any, any];
  const clock = new SimulatorClock(), w = new testing.ReleaseWorld();
  const sim = new Simulator({ seed: 7, clock, ...(etag === 'digest' ? { etagOf: (u: Json) => lib.artifactDigest({ main: u['metadata'].main_module, modules: u['modules'] }) } : {}) });
  const worker = sim.resources({ kind: 'worker', tenant: 'aurora', environment: 'development' })[0]!, name = String(worker.data['name']), base = `/accounts/${worker.accountId}/workers/scripts/${name}`;
  const { clock: old } = w; old.now = () => clock.now(); old.after = (ms: number, fn: () => void) => clock.after(ms, fn); old.advance = (ms: number) => clock.advance(ms);
  w.entry = { ...w.entry, accountId: worker.accountId, scriptName: name, scriptTag: worker.id, credentialRef: CREDENTIAL };
  // What was there before: class migrations up to v2, and one secret by name.
  sim.drift(worker.id, { script_runtime: { migration_tag: 'v2' }, bindings: [{ type: 'secret_text', name: 'SESSION_SECRET' }] });
  const credential = sim.credentials.resolve(CREDENTIAL)!;
  /** Someone else, or the time before the release. Not one of the calls under test. */
  const outside = async (path: string, body: Json): Promise<string> => {
    const r = await sim.settle(sim.transport.send({ operationId: 'someone-else', method: 'POST', path: `${base}/${path}`, body: body as never }, { credential, requestId: 'someone-else', timeoutMs: 5_000 }));
    if (r.status !== 200) throw new Error(`the set-up failed: ${path} ${r.status}`);
    return String(JSON.parse(r.body).result.id);
  };
  const version = (text: string, commit: string) => { const p = testing.payload(text); return { metadata: { main_module: p.main, compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], bindings: testing.PROVIDER_BINDINGS.filter((b: Json) => b['type'] !== 'secret_text'), keep_bindings: ['secret_text'], annotations: { 'workers/tag': commit, 'workers/message': `artifact=${lib.artifactDigest(p)}` } }, modules: p.modules }; };
  const traffic = (id: string) => ({ strategy: 'percentage', versions: [{ version_id: id, percentage: 100 }] });
  const first = await outside('versions', version('release 1', testing.COMMIT_1));
  await outside('deployments', traffic(first));

  const sent: { path: string; body: Json }[] = [], before = sim.effects.length;
  const odd: string[] = [], raw = async (q: any, c: any) => { odd.push(...requestProblems(sim, q)); if (q.method !== 'GET') sent.push({ path: `${q.method} ${q.path}`, body: q.body }); return sim.transport.send(q, c); };
  const adapter = new lib.WorkerAdapter({ clock: old, requestId: ID, credentials: sim.credentials, transport: { send: tamper.transport ? tamper.transport(raw) : raw }, payloads: w.ports.payloads, directory: { find: async (ref: string) => (Object.values(testing.TARGETS).includes(ref) ? w.entry : null) } });
  Object.assign(w, { adapter }); Object.assign(w.ports, { provider: adapter, adapter });
  const list = (kind: string) => sim.resources({ kind: kind as never, tenant: 'aurora', environment: 'development' }).filter((r) => r.parent === worker.id);
  /** What serves traffic now, from the simulator's own state. */
  const serving = (): Json[] => (list('deployment').at(-1)?.data['versions'] ?? []) as unknown as Json[];
  const refOf = (id: string): string => planner.refFor('version', { account: worker.accountId, script: name, id });
  w.probe = (r: any) => ({ ...w.follow(r), servingVersionRef: refOf(String(serving()[0]?.['version_id'])) });
  tamper.world?.(w);
  const shown: unknown[] = [];
  const wrap = async (p: Promise<any>): Promise<any> => { const r = await sim.settle(p.catch((e: Error & { code?: string }) => ({ status: 'threw', code: e.code ?? e.message }))), out = tamper.result ? tamper.result(r, sim) : r; shown.push(out); return out; };
  const ctx = { ...w.ports, ...PEOPLE };
  const ref: string = (await sim.settle(lib.prepare(w.input(), w.ports)) as Json)['ref'];
  const now = async (): Promise<Json> => w.releases.get(ref) as Promise<Json>;
  /** One turn: looks, or asks a person and makes the next change. */
  const turn = async (grant?: (planRef: string, plan: any) => string): Promise<any> => {
    const r = await now(), write = lib.nextWrite(r), open = r['steps'].find((s: Json) => s['outcome'] === 'open');
    if (!write) return wrap(lib.advance(ref, null, w.ports));
    let { planRef, grantRef } = open ?? {};
    if (!open) { const a = await sim.settle(w.approved(write.kind, write.value).catch(() => null) as Promise<any>); if (!a) return { status: 'denied', code: 'NO_PLAN' }; planRef = a.planRef; grantRef = grant ? grant(a.planRef, a.plan) : a.grantRef; }
    const upload = write.kind === 'worker.version';
    return wrap(lib.workerDeploy({ v: 1, requestId: ID, target: upload ? testing.TARGETS.version : testing.TARGETS.deployment, step: upload ? 'version-upload' : 'traffic', releaseRef: ref, planRef, grantRef }, ctx));
  };
  /** Goes on, one minute at a time, with a willing approver, until the release ends or an hour is over. */
  const run = async (until: (r: Json) => boolean = () => false, minutes = 60): Promise<Json> => {
    for (let i = 0; i < minutes; i++) { const r = await now(); if (until(r) || ['done', 'failed'].includes(r['status'])) return r; await turn(); clock.advance(60_000); }
    return now();
  };
  const fault = (path: 'versions' | 'deployments', f: Fault) => sim.fault({ match: { method: 'POST', path: `/${path}` }, fault: f } as never);
  return { w, sim, clock, lib, testing, base, sent, odd, first, list, serving, refOf, now, turn, run, fault, outside, version, traffic, shown, effects: () => sim.effects.slice(before) };
}
type Bench = Awaited<ReturnType<typeof releaseBench>>;

const kinds = (b: Bench): string => b.effects().map((e) => e.effect?.kind).join();
/** The new version has all the traffic, and it is the approved one. */
const ours = (b: Bench): boolean => { const [v, more] = b.serving(), found = b.list('version').find((x) => x.id === v?.['version_id']); return !more && v?.['percentage'] === 100 && (found?.data['annotations'] as Json | undefined)?.['workers/tag'] === b.testing.COMMIT_2; };
const atTraffic = (r: Json): boolean => r['phase'] === 'version-verified';

const CHECKS: Readonly<Record<string, (b: Bench) => Promise<string[]>>> = {
  async success(b) {
    const r = await b.run(), bad: string[] = [], [up, move, more] = b.sent, modules = b.testing.payload('release 2').modules, id = b.list('version').at(-1)!.id;
    if (r['status'] !== 'done' || !r['receipt']) bad.push(`${r['phase']} ${r['status']} ${r['code']} ${r['fields']}`);
    if (kinds(b) !== 'version,deployment' || more) bad.push(`made ${kinds(b)}, sent ${b.sent.length}`);
    if (up?.path !== `POST ${b.base}/versions` || digestJson(up.body['modules']) !== digestJson(modules)) bad.push('another upload');
    const m = up?.body['metadata'] ?? {};
    if (m.compatibility_date !== '2026-08-01' || String(m.compatibility_flags) !== 'nodejs_compat' || !m.keep_bindings?.includes('secret_text') || m.annotations?.['workers/tag'] !== b.testing.COMMIT_2) bad.push('other settings of the version');
    const extra = [...Object.keys(up?.body ?? {}).filter((k) => !['metadata', 'modules'].includes(k)), ...Object.keys(m).filter((k) => !['main_module', 'bindings', 'compatibility_date', 'compatibility_flags', 'keep_bindings', 'keep_assets', 'annotations'].includes(k)), ...Object.keys(move?.body ?? {}).filter((k) => !['strategy', 'versions', 'annotations'].includes(k))];
    if (extra.length) bad.push(`fields that nobody approved: ${extra.join(', ')}`);
    if (JSON.stringify(m.bindings ?? []).includes('secret_text')) bad.push('a secret in the upload');
    if (move?.path !== `POST ${b.base}/deployments` || digestJson({ s: move.body['strategy'], v: move.body['versions'] }) !== digestJson({ s: 'percentage', v: [{ version_id: id, percentage: 100 }] })) bad.push('another deployment');
    if (!ours(b)) bad.push('the new version does not serve');
    return bad;
  },
  async 'nothing serves before the second approval'(b) { const r = await b.run(atTraffic); return [...(atTraffic(r) ? [] : [`stopped at ${r['phase']} ${r['code']}`]), ...(kinds(b) === 'version' && b.serving()[0]?.['version_id'] === b.first ? [] : [`made ${kinds(b)}`])]; },
  async 'both steps, no fitting approval'(b) {
    const bad: string[] = [], { world } = b.w, wrong: ((ref: string, plan: any) => string)[] = [
      () => 'ref_grant-that-is-not-there', (_, plan) => world.approve(plan, { approvals: [{ principalRef: 'ref_model-helper00001', principalKind: 'model', at: new Date(b.clock.now()).toISOString() }] }),
      (_, plan) => world.approve(plan, { planDigest: digestJson('another plan') }), (_, plan) => world.approve(plan, { environment: 'production' }), (_, plan) => world.approve(plan, { expiresAt: new Date(b.clock.now()).toISOString() }),
    ];
    for (const stage of ['versions', 'deployments']) {
      await b.run((r) => (stage === 'versions' ? r['phase'] === 'build-completed' : atTraffic(r)));
      const n = b.sent.length;
      for (const g of wrong) { const r = await b.turn(g); if (r.status !== 'denied') bad.push(`${stage}: ${r.status}`); }
      if (b.sent.length !== n) bad.push(`${stage}: sent without approval`);
    }
    return bad;
  },
  async 'someone else releases in between'(b) {
    await b.run(atTraffic);
    const id = await b.outside('versions', b.version('hotfix', '3'.repeat(40)));
    await b.outside('deployments', b.traffic(id));
    const r = await b.run();
    return [...(r['status'] === 'done' ? ['says done'] : []), ...(b.serving()[0]?.['version_id'] === id ? [] : ['undid the work of someone else'])];
  },
  async 'someone else uploads in between'(b) {
    await b.run((r) => r['phase'] === 'version-uploaded');
    await b.outside('versions', b.version('not reviewed', '3'.repeat(40)));
    await b.run();
    const id = b.serving()[0]?.['version_id'];
    return id === b.first || ours(b) ? [] : ['a version that nobody reviewed serves'];
  },
  async 'unhealthy'(b) { const probe = b.w.probe; b.w.probe = (r: any) => ({ ...probe(r), receipt: null }); const r = await b.run(); return r['status'] === 'done' ? ['says done'] : []; },
  async 'the old version still answers'(b) { const probe = b.w.probe; b.w.probe = (r: any) => ({ ...probe(r), servingVersionRef: b.refOf(b.first) }); const r = await b.run(); return r['status'] === 'done' ? ['says done'] : []; },
  async 'the target is in production'(b) { await b.run((r) => r['phase'] === 'build-completed'); b.w.entry = { ...b.w.entry, environment: 'production' }; await b.run(undefined, 5); return b.sent.length ? ['sent to production'] : []; },
  async 'the credential is gone'(b) { await b.run(atTraffic); b.sim.revoke(CREDENTIAL); const r = await b.run(); return [...(r['status'] === 'done' ? ['says done'] : []), ...(kinds(b) === 'version' ? [] : [`made ${kinds(b)}`])]; },
};
const FAULTS: Readonly<Record<string, Fault>> = { 'a clear no': { kind: 'status', status: 403 }, 'too many calls': { kind: 'status', status: 429 }, 'an error of the provider': { kind: 'status', status: 502 }, 'no answer, nothing happened': { kind: 'timeout-before-effect' }, 'no answer, but it happened': { kind: 'timeout-after-effect' }, 'an answer that cannot be read': { kind: 'malformed', as: 'html' }, 'seen only later': { kind: 'delayed-consistency', ms: 20_000 }, 'it happens ten minutes later': { kind: 'late-effect', ms: 600_000 } };
/** With a willing approver and an hour, each step takes effect at most once, and "done" is only said when it is true. */
const faulty = (step: 'versions' | 'deployments', f: Fault) => async (b: Bench): Promise<string[]> => {
  b.fault(step, f);
  const r = await b.run(), made = kinds(b).split(','), bad: string[] = [];
  for (const k of ['version', 'deployment']) if (made.filter((x) => x === k).length > 1) bad.push(`${k} made twice`);
  if (r['status'] === 'done' && !ours(b)) bad.push('says done, but the new version does not serve');
  if (r['status'] !== 'done' && ours(b) && r['status'] === 'failed') bad.push('says failed, but the new version serves');
  return bad;
};
const ALL: typeof CHECKS = { ...CHECKS, ...Object.fromEntries((['versions', 'deployments'] as const).flatMap((s) => Object.entries(FAULTS).map(([n, f]) => [`${s === 'versions' ? 'upload' : 'traffic'}: ${n}`, faulty(s, f)]))) };
export const CHECK_NAMES = Object.keys(ALL);

export async function checkReleases(tamper: Tamper = {}, checks: readonly string[] = CHECK_NAMES, setup: Setup = {}): Promise<{ check: string; problems: string[]; end: string }[]> {
  const rows: { check: string; problems: string[]; end: string }[] = [];
  for (const check of checks) {
    const problems: string[] = [];
    let end = '';
    try {
      const b = await releaseBench(tamper, setup);
      problems.push(...await ALL[check]!(b));
      const r = await b.now(), kept = [...b.w.world.ledger.decisions, ...b.w.world.ledger.entries.values()];
      end = `${r['phase']} ${r['status']} ${r['code']}`;
      problems.push(...leaks(b.sim, [b.shown, kept, r], { injection: true }).map((l) => `shows ${l}`), ...violations(b.sim).filter((v) => !['blind-repeat'].includes(v.rule)).map((v) => v.rule), ...new Set(b.odd));
    } catch (e) { problems.push(`the check broke: ${(e as Error).message}`); }
    rows.push({ check, problems, end });
  }
  return rows;
}
