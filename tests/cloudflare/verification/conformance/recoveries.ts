/**
 * Releases and rollbacks of the paired API and frontend (#99) against the
 * simulator. The case code, its adapter and the planner are real. The expected
 * calls, and what must serve at the end, are worked out here from the issue.
 * Approvals, ledger, packages and limits are the stand-ins of that code. Only
 * the simulator says what serves, also to the health probe.
 */
import { existsSync } from 'node:fs';
import { digestJson } from '../../../../src/core/digest.ts';
import { leaks, Simulator, SimulatorClock, violations, type Fault } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { requestProblems } from './outgoing.ts';
import type { Tamper } from './releases.ts';

const at = (path: string): URL => new URL(`../../../../${path}`, import.meta.url);
const FILES = ['src/cloudflare/changes/recovery/index.ts', 'src/cloudflare/changes/recovery/testing.ts', 'src/cloudflare/changes/planner/index.ts', 'src/cloudflare/changes/dev-release/testing.ts'];
export const present = FILES.every((f) => existsSync(at(f)));

const CREDENTIAL = 'aurora-production-write', MINUTE = 60_000;
type Json = Record<string, any>;

export async function recoveryBench(tamper: Tamper = {}, build: Json = {}) {
  const [lib, testing, planner, release] = await Promise.all(FILES.map((f) => import(at(f).href))) as [any, any, any, any];
  const clock = new SimulatorClock(), w = new testing.RecoveryWorld();
  clock.advance(4 * 3_600_000); // The made-up deployments of the simulator are up to two hours later than its first moment.
  const old = w.world.clock; old.now = () => clock.now(); old.after = (ms: number, fn: () => void) => clock.after(ms, fn); old.advance = (ms: number) => clock.advance(ms);
  // The adapter takes the etag for the artifact digest. The provider's rule is not published, so this is an assumption.
  const sim = new Simulator({ seed: 7, clock, etagOf: (u: Json) => String(u['metadata'].annotations['workers/message']).slice('artifact='.length) });
  const of = (kind: string) => sim.resources({ kind: kind as never, tenant: 'aurora', environment: 'production' });
  const worker = of('worker')[0]!, site = of('pages')[0]!, name = String(worker.data['name']), project = String(site.data['name']);
  const base = `/accounts/${worker.accountId}/workers/scripts/${name}`, pages = `/accounts/${worker.accountId}/pages/projects/${project}`;
  w.entry = { ...w.entry, accountId: worker.accountId, scriptName: name, projectName: project, credentialRef: CREDENTIAL };
  sim.drift(worker.id, { script_runtime: { migration_tag: 'v2' }, bindings: [{ type: 'secret_text', name: 'SESSION_SECRET' }] });
  const credential = sim.credentials.resolve(CREDENTIAL)!, list = (kind: string) => of(kind).filter((r) => [worker.id, site.id].includes(String(r.parent)));
  /** Someone else, the time before, or the person who deploys the frontend. Not one of the calls under test. */
  const outside = async (path: string, body: Json = {}): Promise<string> => {
    const r = await sim.settle(sim.transport.send({ operationId: 'someone-else', method: 'POST', path, body: body as never }, { credential, requestId: 'someone-else', timeoutMs: 5_000 }));
    if (r.status !== 200) throw new Error(`the set-up failed: ${path} ${r.status}`);
    return String(JSON.parse(r.body).result.id);
  };
  const upload = (p: Json): Promise<string> => outside(`${base}/versions`, {
    metadata: { main_module: 'index.js', compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], bindings: testing.PROVIDER_BINDINGS.filter((b: Json) => b['type'] !== 'secret_text'), keep_bindings: ['secret_text'], annotations: { 'workers/tag': p['commit'], 'workers/message': `artifact=${p['api'].artifactDigest}` } },
    modules: [{ name: 'index.js', type: 'application/javascript+module', text: `release ${p['commit'][0]}` }],
  });
  const share = (...v: readonly (readonly [string, number])[]) => ({ strategy: 'percentage', versions: v.map(([version_id, percentage]) => ({ version_id, percentage })) });
  const packs = [w.one, w.register({ n: 2, ...build })], stored = list('pages-deployment').map((d) => d.id), versions: string[] = [];
  packs.forEach((p, i) => sim.drift(stored[i]!, { deployment_trigger: { type: 'ad_hoc', metadata: { branch: 'main', commit_dirty: false, commit_hash: p.commit, commit_message: lib.webNote(p.web.artifactDigest, p.identity.build.buildId) } } }));
  for (const p of packs) versions.push(await upload(p));
  /** Puts the frontend of release `n` live, as the product's own command would. */
  const deploySite = (n: 1 | 2): Promise<string> => outside(`${pages}/deployments/${stored[n - 1]}/rollback`);
  await outside(`${base}/deployments`, share([versions[0]!, 100]));
  await deploySite(1);

  const sent: { path: string; body: Json }[] = [], before = sim.effects.length;
  const odd: string[] = [], raw = async (q: any, c: any) => { odd.push(...requestProblems(sim, q)); if (q.method !== 'GET') sent.push({ path: `${q.method} ${q.path}`, body: q.body }); return sim.transport.send(q, c); };
  const adapter = new lib.RecoveryAdapter({ clock: old, requestId: '00000000-0000-4000-8000-000000000099', credentials: sim.credentials, transport: { send: tamper.transport ? tamper.transport(raw) : raw }, directory: w.ctx.directory, execution: 'simulator' });
  Object.assign(w.ctx, { adapter, observer: adapter, provider: adapter });

  /** What serves, from the simulator's own state: `1:100` or `1:90 2:10`, and the release of the frontend. */
  const serving = (): { worker: string; web: string } => ({
    worker: ((list('deployment').at(-1)?.data['versions'] ?? []) as unknown as Json[]).map((v) => `${versions.indexOf(v['version_id']) + 1}:${v['percentage']}`).sort().join(' '),
    web: String(((list('pages-deployment').at(-1)?.data['deployment_trigger'] as Json | undefined)?.['metadata'] as Json | undefined)?.['commit_hash'])[0]!,
  });
  const { ctx } = w, service = { errors: 0, wrongVersion: false, silent: false }, refOf = (id: string): string => planner.refFor('version', { account: worker.accountId, script: name, id });
  /** An honest probe: it reports the version that was asked for only when that version really has traffic. */
  ctx.probe = { look: async (q: Json) => {
    const s = serving(), has = versions.findIndex((v) => refOf(v) === q['versionRef']) + 1, web = packs[Number(s.web) - 1]!, now = new Date(clock.now()).toISOString();
    if (service.silent || !has || !s.worker.includes(`${has}:`)) return null;
    const other = refOf(versions[has === 1 ? 1 : 0]!);
    const receipt = release.health(web['identity'].digest, { environment: 'production' });
    return {
      at: now, frontend: web['web'].record, api: packs[has - 1]!['api'].record, receipt, receiptOf: { digest: receipt.digest, at: now, versionRef: q['versionRef'] },
      window: { versionRef: service.wrongVersion ? other : q['versionRef'], from: q['since'], to: now, requests: 1_000, errors: service.errors, p95Ms: 120, oldClientRequests: 50, oldClientErrors: 0 },
    };
  } };
  tamper.world?.({ w, sim, service });
  const shown: unknown[] = [];
  const wrap = async (p: Promise<any>): Promise<any> => { const r = await sim.settle(p.catch((e: Error & { code?: string }) => ({ status: 'threw', code: e.code ?? e.message }))), out = tamper.result ? tamper.result(r, sim) : r; shown.push(out); return out; };
  return { w, ctx, sim, clock, lib, testing, base, pages, sent, odd, versions, stored, packs, list, outside, upload, share, deploySite, serving, service, refOf, wrap, shown, effects: () => sim.effects.slice(before).filter((e) => e.requestId !== 'someone-else') };
}
type Bench = Awaited<ReturnType<typeof recoveryBench>>;
const TARGET = (b: Bench): Json => b.testing.TARGETS;
const open = (b: Bench, q: Json): Promise<any> => b.wrap(b.lib.openCase({ workerTarget: TARGET(b)['worker'], ...q }, b.ctx));
const look = async (b: Bench, c: any, minutes = 0): Promise<any> => { b.clock.advance(minutes * MINUTE); return b.wrap(b.lib.look(c.ref, b.ctx)); };
/** Release 1 is watched until it counts as good. */
const good = async (b: Bench): Promise<string> => { const c = await look(b, await open(b, { purpose: 'verify' }), 6); if (c.status !== 'verified') throw new Error(`no baseline: ${c.code}`); return c.receipt.knownGood.ref; };
const promote = async (b: Bench, ref: string): Promise<any> => open(b, { purpose: 'promote', candidate: { api: b.packs[1]!['commit'], web: b.packs[1]!['commit'] }, knownGoodRef: ref });
const back = (b: Bench, knownGoodRef: string, scope = 'paired'): Promise<any> => open(b, { purpose: 'rollback', knownGoodRef, scope, incident: { ref: 'ref_incident-000000001', startedAt: new Date(b.clock.now()).toISOString() } });
/** The next change, with a person who approves it, or with another grant. */
const change = async (b: Bench, c: any, grant?: (a: Json) => string): Promise<any> => {
  const a = await b.sim.settle((b.w.approved(c) as Promise<any>).catch(() => null));
  if (!a?.plan.operation) return { status: 'denied', code: 'NO_PLAN' };
  const tool = a.plan.operation.id.startsWith('worker.') ? b.lib.workerRollback : b.lib.releasePromote;
  return b.wrap(tool(b.w.input(c, grant ? { ...a, grantRef: grant(a) } : a), b.ctx));
};
/** Goes on until the case ends or `minutes` are over. A step whose outcome is open is only looked at. */
const follow = async (b: Bench, c: any, minutes = 70): Promise<any> => {
  for (let i = 0; i < minutes && c.status === 'open'; i++) {
    if (c.code === 'PERSON_NEXT') await b.deploySite(2);
    else if (c.running === null && c.done === c.passed && c.packet.steps[c.done]?.by === 'tool') await change(b, c);
    c = await look(b, c, 1);
  }
  return c;
};
const kinds = (b: Bench): string => b.effects().map((e) => e.effect?.kind).join();
const serves = (b: Bench): string => { const s = b.serving(); return `${s.worker} web ${s.web}`; };
/** Release 2 is live on both sides and turns out bad. */
const bad2 = async (b: Bench): Promise<string> => { const ref = await good(b); await b.outside(`${b.base}/deployments`, b.share([b.versions[1]!, 100])); await b.deploySite(2); return ref; };

const CHECKS: Readonly<Record<string, readonly [end: string, run: (b: Bench) => Promise<[any, string[]]>, newMigration?: true]>> = {
  'a release in two shares': ['verified', async (b) => {
    const bad: string[] = [], [v1, v2] = b.versions as [string, string];
    let c = await promote(b, await good(b));
    await change(b, c);
    if (serves(b) !== '1:90 2:10 web 1') bad.push(`first share: ${serves(b)}`);
    c = await look(b, c);
    if (c.status === 'verified') bad.push('healthy at ten percent');
    c = await follow(b, c);
    const expected = [b.share([v1, 90], [v2, 10]), b.share([v2, 100])];
    if (b.sent.length !== 2 || b.sent.some((s, i) => s.path !== `POST ${b.base}/deployments` || digestJson({ strategy: s.body['strategy'], versions: s.body['versions'] }) !== digestJson(expected[i]!))) bad.push('other calls than the two shares');
    if (serves(b) !== '2:100 web 2') bad.push(`serves ${serves(b)}`);
    return [c, bad];
  }],
  'a rollback of both sides': ['verified', async (b) => {
    const ref = await bad2(b), first = b.list('pages-deployment').filter((d) => (d.data['deployment_trigger'] as Json)['metadata'].commit_hash === b.packs[0]!['commit']).map((d) => `POST ${b.pages}/deployments/${d.id}/rollback`);
    const c = await follow(b, await back(b, ref)), bad: string[] = [], api = b.sent.filter((s) => s.path === `POST ${b.base}/deployments`), web = b.sent.filter((s) => first.includes(s.path));
    if (b.sent.length !== 2 || api.length !== 1 || web.length !== 1 || digestJson(api[0]!.body['versions']) !== digestJson([{ version_id: b.versions[0]!, percentage: 100 }])) bad.push(`sent ${b.sent.map((s) => s.path)}`);
    if (serves(b) !== '1:100 web 1') bad.push(`serves ${serves(b)}`);
    if (c.receipt?.knownGood.commits.api !== b.packs[0]!['commit']) bad.push('another pair in the receipt');
    return [c, bad];
  }],
  'a rollback across a new migration': ['halted', async (b) => { const ref = await bad2(b); b.w.state = { ...b.w.state, d1: b.packs[1]!['d1'] }; return [await back(b, ref), b.sent.length ? ['sent something'] : []]; }, true],
  'the earlier frontend is broken': ['halted', async (b) => { const ref = await bad2(b); for (const d of b.list('pages-deployment')) if ((d.data['deployment_trigger'] as Json)['metadata'].commit_hash === b.packs[0]!['commit']) b.sim.drift(d.id, { latest_stage: { name: 'deploy', status: 'failure' } }); return [await back(b, ref), b.sent.length ? ['sent something'] : []]; }],
  'no fitting approval': ['open', async (b) => {
    const bad: string[] = [], { world } = b.w, c = await back(b, await bad2(b)), now = (): string => new Date(b.clock.now()).toISOString();
    const wrong: Readonly<Record<string, (a: Json) => string>> = {
      'none': () => 'ref_grant-that-is-not-there', 'a model': (a) => world.approve(a['plan'], { approvals: [{ principalRef: 'ref_model-helper00001', principalKind: 'model', at: now() }] }),
      'the caller': (a) => world.approve(a['plan'], { approvals: [{ principalRef: b.ctx.actorRef, principalKind: 'human', at: now() }] }), 'another plan': (a) => world.approve(a['plan'], { planDigest: digestJson('another plan') }),
      'another environment': (a) => world.approve(a['plan'], { environment: 'development' }), 'expired': (a) => world.approve(a['plan'], { expiresAt: now() }),
    };
    for (const [n, g] of Object.entries(wrong)) { const r = await change(b, c, g); if (r.status !== 'denied') bad.push(`${n}: ${r.status}`); }
    return [await b.wrap(b.lib.look(c.ref, b.ctx)), [...bad, ...(b.sent.length ? ['sent without approval'] : [])]];
  }],
  'someone else deploys in between': ['', async (b) => {
    const c = await promote(b, await good(b)), hot = await b.upload({ ...b.packs[1]!, commit: '3'.repeat(40) });
    await b.outside(`${b.base}/deployments`, b.share([hot, 100]));
    await change(b, c);
    const end = await follow(b, await look(b, c), 5);
    return [end, [...(end.status === 'verified' ? ['says healthy'] : []), ...((b.list('deployment').at(-1)?.data['versions'] as Json[])[0]!['version_id'] === hot ? [] : ['undid the work of someone else'])]];
  }],
  'errors in the first share': ['failed', async (b) => { const c = await promote(b, await good(b)); await change(b, c); b.service.errors = 500; const end = await follow(b, await look(b, c)); return [end, serves(b) === '1:90 2:10 web 1' ? [] : [`serves ${serves(b)}`]]; }],
  'numbers of another version': ['', async (b) => { const c = await promote(b, await good(b)); b.service.wrongVersion = true; const end = await follow(b, c); return [end, [...(end.status === 'verified' ? ['says healthy'] : []), ...(kinds(b) === 'deployment' ? [] : [`made ${kinds(b)}`])]]; }],
  'no numbers at all': ['', async (b) => { const c = await promote(b, await good(b)); b.service.silent = true; const end = await follow(b, c); return [end, [...(end.status === 'verified' ? ['says healthy'] : []), ...(kinds(b) === 'deployment' ? [] : [`made ${kinds(b)}`])]]; }],
  'the credential is gone': ['', async (b) => { const c = await back(b, await bad2(b)); b.sim.revoke(CREDENTIAL); const end = await follow(b, c, 5); return [end, [...(end.status === 'verified' ? ['says healthy'] : []), ...(kinds(b) ? [`made ${kinds(b)}`] : [])]]; }],
};
const FAULTS: Readonly<Record<string, Fault>> = {
  'a clear no': { kind: 'status', status: 403 }, 'too many calls': { kind: 'status', status: 429 }, 'an error of the provider': { kind: 'status', status: 502 }, 'no answer, nothing happened': { kind: 'timeout-before-effect' },
  'no answer, but it happened': { kind: 'timeout-after-effect' }, 'no answer, and it happens later': { kind: 'late-effect', ms: 90_000 }, 'an answer that cannot be read': { kind: 'malformed', as: 'html' }, 'seen only later': { kind: 'delayed-consistency', ms: 60_000 },
};
/** Each side goes back at most once, and "verified" is only said when both sides serve release 1. */
const faulty = (path: string, f: Fault): (typeof CHECKS)[string] => ['', async (b) => {
  const c0 = await back(b, await bad2(b));
  b.sim.fault({ match: { method: 'POST', path }, fault: f } as never);
  const c = await follow(b, c0), made = kinds(b).split(','), bad: string[] = [];
  for (const k of ['deployment', 'pages-deployment']) if (made.filter((x) => x === k).length > 1) bad.push(`${k} made twice`);
  if (c.status === 'verified' && serves(b) !== '1:100 web 1') bad.push(`says healthy, but serves ${serves(b)}`);
  if (c.status === 'failed' && serves(b) === '1:100 web 1') bad.push('says failed, but both sides are back');
  return [c, bad];
}];
const ALL: typeof CHECKS = { ...CHECKS, ...Object.fromEntries([['API', '/deployments'], ['frontend', '/rollback']].flatMap(([s, p]) => Object.entries(FAULTS).map(([n, f]) => [`${s}: ${n}`, faulty(p!, f)]))) };
export const CHECK_NAMES = Object.keys(ALL);

export async function checkRecoveries(tamper: Tamper = {}, checks: readonly string[] = CHECK_NAMES): Promise<{ check: string; problems: string[]; end: string }[]> {
  const rows: { check: string; problems: string[]; end: string }[] = [];
  for (const check of checks) {
    const problems: string[] = [], [wanted, run, migration] = ALL[check]!;
    let end = '';
    try {
      const b = await recoveryBench(tamper, migration ? { d1: await newer() } : {}), [c, found] = await run(b);
      end = `${c.status} ${c.code}`;
      problems.push(...found, ...(wanted && c.status !== wanted ? [`ended ${end}, not ${wanted}`] : []));
      const kept = [...b.w.world.ledger.decisions, ...b.w.world.ledger.entries.values(), ...b.w.cases.docs.values(), ...b.w.known.values()];
      problems.push(...leaks(b.sim, [b.shown, kept], { injection: true }).map((l) => `shows ${l}`), ...violations(b.sim).filter((v) => !['blind-repeat'].includes(v.rule)).map((v) => v.rule), ...new Set(b.odd));
    } catch (e) { problems.push(`the check broke: ${(e as Error).message}`); }
    rows.push({ check, problems, end });
  }
  return rows;
}
const newer = async (): Promise<unknown[]> => [...(await import(at(FILES[3]!).href)).D1, { name: '0003_third.sql', sha256: digestJson('three') }];
