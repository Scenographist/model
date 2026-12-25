// One case for each finding of the second independent review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { refFor, type Action, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import {
  accessFindings, applyEdge, compensation, dnsFindings, lagSeconds, planEdge, propagation, tlsFindings, wafFindings, type Condition, type Finding, type RecordFact, type RouteFact, type Sample,
} from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { EdgeWorld, REFS } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const codes = (list: readonly Finding[] | undefined): string[] => (list ?? []).map((f) => `${f.level === 'stop' ? '!' : ''}${f.code}`).sort();
const plan = async (w: EdgeWorld, action: Action, ref: string, change: Value) => planEdge(await w.ask(action, ref, action === 'create' ? change : { ...await w.value(ref), ...change }, {}), w.ctx);
const apply = async (w: EdgeWorld, ref: string, change: Value) => { const { plan: p } = await plan(w, ref === REFS.record ? 'update' : 'configure', ref, change); return { p, r: await applyEdge(p, w.approve(p.ref), Q, w.ctx) }; };
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };

const v = (change: Value = {}): Value => ({ zoneRef: 'z', name: 'a.lab.example', type: 'A', content: '192.0.2.1', textRef: null, priority: null, proxied: true, ttlSeconds: 'auto', ...change });
const at = (change: Partial<RecordFact> = {}): RecordFact => ({ ref: 'other', name: 'a.lab.example', type: 'A', content: 'x', proxied: false, ttlSeconds: 300, ...change });
const routes: RouteFact[] = [{ ref: 'r1', pattern: 'a.lab.example/*', worker: 'one' }, { ref: 'r2', pattern: 'a.lab.example/api/*', worker: 'two' }];
const zone = (records: RecordFact[], some: RouteFact[] = []) => ({ zone: 'lab.example', records, routes: some });

test('2. the wait also covers a wildcard and records of the same name', () => {
  const plain = v({ proxied: false, ttlSeconds: 300 });
  assert.equal(lagSeconds(null, plain, zone([at({ name: '*.lab.example', ttlSeconds: 86_400 })])), 86_400);
  assert.equal(lagSeconds(null, plain, zone([at({ ttlSeconds: 86_400 })])), 86_400);
  assert.equal(lagSeconds(plain, plain, zone([at({ ttlSeconds: 86_400 })])), 86_400);
  assert.equal(lagSeconds(null, plain, zone([at({ type: 'TXT', ttlSeconds: 86_400 }), at({ name: 'b.lab.example', ttlSeconds: 86_400 })])), 1_800);
  assert.equal(lagSeconds(plain, plain, zone([at({ name: '*.lab.example', ttlSeconds: 86_400 })])), 300, 'the name did not use the wildcard');
});

test('3. the clock of a change that shows up late starts when it is first seen', async () => {
  const w = new EdgeWorld();
  w.lab.faults.push({ fault: 'late', delayMs: 600_000 });
  w.lagMs = 86_400_000;
  const { p, r } = await apply(w, REFS.record, { content: '192.0.2.30' });
  assert.equal(r.status, 'unknown');
  w.clock.advance(601_000);
  const { resume } = await import('../../../../src/cloudflare/changes/planner/index.ts');
  assert.equal((await resume(String(r.entryRef), p, w.ctx)).status, 'ok');
  assert.equal((await propagation(p, w.ctx)).status, 'pending');
  w.clock.advance(300_000);
  assert.equal((await propagation(p, w.ctx)).status, 'pending');
  w.clock.advance(61_000);
  assert.equal((await propagation(p, w.ctx)).status, 'overdue');
});

test('4, 7, 11. what a DNS change takes away is named', () => {
  const look = (before: Value | null, after: Value, records: RecordFact[], some = routes): string[] => codes(dnsFindings(before, after, zone(records, some)));
  const wild = at({ name: '*.lab.example', proxied: true });
  const bare = look(null, v({ proxied: false }), [wild]);
  assert.ok(['HIDES_WILDCARD', 'LOSES_PROXY', 'ROUTES_BYPASSED'].every((c) => bare.includes(c)), bare.join());
  assert.ok(!look(null, v(), [wild]).includes('LOSES_PROXY'));
  assert.ok(!look(null, v({ proxied: false }), [{ ...wild, proxied: false }]).includes('LOSES_PROXY'));
  const text = v({ type: 'TXT', content: null, textRef: 't', proxied: false });
  assert.deepEqual(dnsFindings(v(), text, zone([], routes)).find((f) => f.code === 'STOPS_ANSWERING')?.refs, ['r1', 'r2']);
  assert.ok(look(null, text, [wild]).includes('STOPS_ANSWERING'));
  assert.ok(!look(v(), text, [at()]).includes('STOPS_ANSWERING'), 'another address is still there');
  const ttl = (from: Value['x'], to: Value['x']): boolean => look(v({ proxied: false, ttlSeconds: from ?? null }), v({ proxied: false, ttlSeconds: to ?? null }), []).includes('TTL_RAISED');
  assert.deepEqual([ttl(60, 86_400), ttl('auto', 301), ttl(86_400, 60), ttl(300, 'auto')], [true, true, false, false]);
});

test('5, 6. a way back that would be refused is not promised', async () => {
  const w = new EdgeWorld();
  w.lab.settings.set('ssl', { id: 'ssl', value: 'flexible', editable: true });
  const { plan: p, review } = await plan(w, 'configure', REFS.ssl, { value: 'full' });
  assert.deepEqual([codes(review?.findings), review?.recovery], [['ORIGIN_HTTPS_REQUIRED', 'WHOLE_ZONE'], { method: 'person', needs: ['UNENCRYPTED_ORIGIN'] }]);
  assert.equal((await applyEdge(p, w.approve(p.ref), Q, w.ctx)).status, 'ok');
  await assert.rejects(compensation(p, w.ctx), refuses('PERSON_ONLY'));
  assert.ok(!codes(tlsFindings({ setting: 'ssl', value: 'full' }, { setting: 'ssl', value: 'strict' }, null)).includes('ORIGIN_HTTPS_REQUIRED'));
  const open = new EdgeWorld();
  open.lab.policies.set('policy-admin', { ...open.lab.policies.get('policy-admin'), decision: 'bypass', include: [{ everyone: {} }] });
  const value = await open.value(REFS.policy);
  const closed = await planEdge(await open.ask('update', REFS.policy, { ...value, decision: 'allow', include: (await new EdgeWorld().value(REFS.policy))['include'] ?? null }, { removes: ['/include'] }), open.ctx);
  assert.deepEqual(closed.review?.recovery, { method: 'person', needs: ['ADMIN_OPEN_TO_ALL'] });
});

test('8. a blocking rule that no longer covers everything it did is weaker', () => {
  const samples: Sample[] = [{ ref: 's1', expect: 'pass', request: {} }, { ref: 's2', expect: 'stopped', request: {} }].map((s) => ({ ...s, request: { 'http.request.uri.path': s.expect === 'pass' ? '/' : '/admin', 'ip.src': '192.0.2.1', 'cf.threat_score': '1', 'http.host': 'a' } })) as Sample[];
  const path = (operator: Condition['operator'], ...values: string[]): Condition => ({ field: 'http.request.uri.path', operator, values });
  const weaker = (a: Condition[], b: Condition[], more: Value = {}): boolean => {
    const rule = (conditions: Condition[], extra: Value = {}): Value => ({ action: 'block', enabled: true, position: 1, match: 'all', conditions: conditions as unknown as Value[], ...extra });
    return codes(wafFindings('me', rule(a, more), rule(b, more), [], samples)).includes('PROTECTION_WEAKER');
  };
  assert.ok(weaker([path('prefix', '/admin', '/internal')], [path('prefix', '/admin')]));
  assert.ok(!weaker([path('prefix', '/admin')], [path('prefix', '/admin', '/internal')]));
  const [admin, inner] = [path('prefix', '/admin'), path('prefix', '/internal')];
  assert.deepEqual([weaker([admin, inner], [admin, inner], {}), weaker([admin], [admin], { enabled: false })], [false, false]);
  const switched = (from: string, to: string): boolean => { const r = (match: string): Value => ({ action: 'block', enabled: true, position: 1, match, conditions: [admin, inner] as unknown as Value[] }); return codes(wafFindings('me', r(from), r(to), [], samples.filter((s) => s.expect === 'pass').concat({ ref: 's3', expect: 'stopped', request: { 'http.request.uri.path': '/admin' } }))).includes('PROTECTION_WEAKER'); };
  assert.deepEqual([switched('any', 'all'), switched('all', 'any')], [true, false]);
  assert.ok(!weaker([path('prefix', '/admin/x', '/admin')], [path('prefix', '/admin')]), 'the shorter one covers both');
  const ip = (operator: Condition['operator'], ...values: string[]): Condition => ({ field: 'ip.src', operator, values });
  assert.ok(weaker([path('prefix', '/admin')], [path('prefix', '/admin'), ip('not_in', '198.51.100.1')]), 'one more thing has to fit');
  assert.ok(!weaker([path('prefix', '/admin'), ip('not_in', '198.51.100.1')], [path('prefix', '/admin')]));
  assert.ok(weaker([ip('not_in', '198.51.100.1')], [ip('not_in', '198.51.100.1', '198.51.100.2')]));
  const score = (n: string): Condition => ({ field: 'cf.threat_score', operator: 'ge', values: [n] });
  assert.deepEqual([weaker([path('prefix', '/admin'), score('1')], [path('prefix', '/admin'), score('50')]), weaker([path('prefix', '/admin'), score('1')], [path('prefix', '/admin'), score('0')])], [true, false]);
});

test('9. a longer session is named', async () => {
  const w = new EdgeWorld();
  const now = await w.value(REFS.policy);
  const look = (sessionMinutes: number): boolean => codes(accessFindings(REFS.policy, { ...now, sessionMinutes }, [], [{ ref: 'a', admin: true, service: false, holds: ['x'] }, { ref: 's', admin: false, service: false, holds: [] }], { ...now, sessionMinutes: 480 })).includes('SESSION_LONGER');
  assert.deepEqual([look(43_200), look(480), look(60)], [true, false, false]);
  assert.ok(codes((await plan(w, 'update', REFS.policy, { sessionMinutes: 43_200 })).review?.findings).includes('SESSION_LONGER'));
});

test('10. an older plan is not taken back over a newer one', async () => {
  const w = new EdgeWorld();
  const a = await apply(w, REFS.tls, { value: '1.3' });
  assert.equal((await compensation(a.p, w.ctx)).value?.['value'], '1.2');
  w.clock.advance(1_000);
  const b = await apply(w, REFS.tls, { value: '1.1' });
  assert.deepEqual([a.r.status, b.r.status], ['ok', 'ok']);
  await assert.rejects(compensation(a.p, w.ctx), refuses('NEWER_CHANGE'));
  assert.equal((await compensation(b.p, w.ctx)).value?.['value'], '1.3');
});

test('12. the handle of a plain setting cannot be guessed from the setting', async () => {
  const w = new EdgeWorld();
  const list = (await w.value(REFS.settings))['bindings'] as readonly { type: string; ref: string | null }[];
  const texts = (w.lab.script['bindings'] as readonly { type?: string; text?: string }[]).filter((b) => b.type === 'plain_text').map((b) => String(b.text));
  assert.ok(texts.length > 0);
  for (const t of texts) assert.ok(!list.some((b) => b.ref === refFor('setting', t)));
  const none = new EdgeWorld('short');
  await assert.rejects(none.value(REFS.settings));
});
