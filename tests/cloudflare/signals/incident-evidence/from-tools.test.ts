import assert from 'node:assert/strict';
import test from 'node:test';
import { INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { createWorkerMap, readPagesProjects, WORKER_FRAGMENT } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { allDocuments, createMetrics, METRICS_FRAGMENT } from '../../../../src/cloudflare/signals/analytics/index.ts';
import { at, MINUTE, NOW, refOf, REFS, RESOURCES, WINDOW } from '../../../../src/cloudflare/signals/incident-evidence/fixtures.ts';
import { broughtIn, countsOf, factsFromTools, type Answer, type EvidenceTools } from '../../../../src/cloudflare/signals/incident-evidence/from-tools.ts';
import { investigate, type Investigation } from '../../../../src/cloudflare/signals/incident-evidence/investigate.ts';
import type { Resource, Window } from '../../../../src/cloudflare/signals/incident-evidence/facts.ts';
import type { TrustedSession } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { integrated, missing } from '../../inventory/graph/support/integrated.ts';

const iso = (ms: number): string => new Date(ms).toISOString(), never = new AbortController().signal;
const SESSION = { subject: 'agent-stage', project: 'stage', environment: 'development', policyRevision: 'r1', credentialGeneration: 0, expiresAt: Number.MAX_SAFE_INTEGER } as TrustedSession;
type Row = Record<string, unknown>;
/** What the two tools say about the release of the documentation, by series and view. A test replaces single answers. */
const said = (): Record<string, Partial<Answer> | ((input: Row) => Partial<Answer>)> => ({
  'error-rate': { data: { sampling: { method: 'adaptive', state: 'unknown' }, items: Array.from({ length: 120 }, (_, m) => ({ at: iso(at(m)), state: 'measured', numerator: m >= 70 ? 25 : 0, denominator: 100, value: m >= 70 ? 0.25 : 0 })) } },
  'queue-backlog': { data: { sampling: { method: 'none', state: 'approximate' }, items: [{ at: iso(at(110)), state: 'measured', value: 3, bytes: 30, oldestAgeSeconds: 30 }] } },
  release: { data: { state: 'unknown', reasons: ['attribution-unknown', 'build-history-unknown'], frontend: refOf('pages 2'), pairs: [{ version: REFS.v2, percentage: 100, state: 'unknown', reason: 'attribution-unknown', build: REFS.build }, { version: REFS.v1, percentage: 0, state: 'unknown', reason: 'attribution-unknown' }] } },
  deployments: { data: { items: [
    { ref: refOf('d2'), createdAt: iso(at(58)), active: 'yes', traffic: [{ version: REFS.v2, percentage: 90 }, { version: REFS.v1, percentage: 10 }] }, { ref: refOf('d1'), createdAt: iso(at(-600)), active: 'no', traffic: [{ version: REFS.v1, percentage: 100 }] },
  ] } },
  pages: { data: { items: [
    { ref: refOf('pages 2'), createdAt: iso(at(30)), stage: 'deploy', status: 'success', skipped: false }, { ref: refOf('pages 3'), createdAt: iso(at(40)), stage: 'build', status: 'failure', skipped: false }, { ref: refOf('pages 5'), createdAt: iso(at(42)), stage: 'deploy', status: 'failure', skipped: false }, { ref: refOf('pages 4'), createdAt: iso(at(41)), stage: 'deploy', status: 'success', skipped: true },
  ] } },
});
function setup(change: ReturnType<typeof said> = {}, resources: readonly Resource[] = RESOURCES) {
  const answers = { ...said(), ...change }, asked: string[] = [], inputs: Row[] = [];
  const tools: EvidenceTools = { async call(tool, input) {
    const name = String(input['series'] ?? input['view']), a = answers[name]!, page = input['page'] as { cursor?: string; limit: number } | undefined;
    asked.push(`${tool} ${name}`); inputs.push(input);
    const { data, ...rest } = typeof a === 'function' ? a(input) : a;
    const items = (data as Row | undefined)?.['items'], start = Number(page?.cursor ?? 0);
    const cut = Array.isArray(items) && page ? { data: { ...(data as Row), items: items.slice(start, start + page.limit) }, ...(items.length > start + page.limit ? { next: String(start + page.limit) } : {}) } : data === undefined ? {} : { data };
    return { status: 'ok', observedAt: iso(NOW), warnings: [], ...cut, ...rest };
  } };
  let n = 0;
  const port = factsFromTools({ tools: (s) => (s.project === 'stage' ? tools : null), release: (_s, ref) => (ref === REFS.release ? { resources } : null), newRequestId: () => `r${++n}` });
  const facts = async (window: Window = WINDOW) => (await port.facts(SESSION, REFS.release, window, never))!;
  const look = async (window: Window = WINDOW, now = NOW): Promise<Investigation> => investigate({ ...(await facts(window)), events: { state: 'not-permitted' } }, window, now);
  return { port, facts, look, asked, inputs };
}
const stateOf = (r: Investigation, ref: string): string => { const c = r.componentStates.find((x) => x.resourceRef === ref)!; return `${c.state} ${c.reason}`; };

test('a release is judged from metrics.query and worker.inspect, and no log is asked for', async () => {
  const s = setup(), r = await s.look();
  assert.deepEqual([REFS.worker, REFS.pages, REFS.db, REFS.queue].map((x) => stateOf(r, x)), ['degraded error-rate', 'unknown metrics-missing', 'unknown logs-missing', 'unknown metrics-incomplete']);
  assert.deepEqual(s.asked, ['metrics.query error-rate', 'metrics.query error-rate', 'metrics.query queue-backlog', 'worker.inspect release', 'worker.inspect pages', 'worker.inspect deployments'], 'and 120 steps are two pages');
  assert.deepEqual([s.inputs[0]!['resolution'], s.inputs[0]!['window'], r.notes.filter((n) => /^(metrics-|queue-)/.test(n))], ['minute', { from: iso(WINDOW.from), to: iso(WINDOW.to) }, ['metrics-may-be-sampled', 'queue-values-are-approximate']]);
  assert.deepEqual([r.signals[0]!.from, r.releasePair], [at(70), { state: 'unknown', reasons: ['attribution-unknown', 'build-history-unknown'], frontendRef: refOf('pages 2'), apiRef: REFS.v2 }]);
  const { changes } = await s.facts();
  assert.ok(changes.state === 'read');
  assert.deepEqual(changes.items.map((c) => [c.ref, c.resourceRef, c.at, c.offByMs, c.versionRef, c.buildRef]), [[refOf('pages 2'), REFS.pages, at(30), null, null, null], [refOf('d2'), REFS.worker, at(58), null, REFS.v2, REFS.build]], 'a failed and a skipped attempt changed nothing');
  // Nobody states how exact the times of deployments are, so the order proves nothing.
  assert.ok(r.missingEvidence.includes('clock-uncertain') && r.possibleCauses.every((c) => c.order !== 'before' && c.level === 'correlation'));
});

test('a partial answer may hide what no item shows, so nothing is healthy with it', async () => {
  const items = Array.from({ length: 120 }, (_, m) => ({ at: iso(at(m)), state: 'measured', numerator: 0, denominator: 100 }));
  const look = async (more: Partial<Answer>) => { const r = await setup({ 'error-rate': { data: { sampling: { state: 'exact' }, items }, ...more } }).look(); return [stateOf(r, REFS.worker).split(' ')[0], r.missingEvidence.includes('metrics-cut')]; };
  assert.deepEqual(await look({}), ['healthy', false]);
  // The provider sent an error next to rows that look whole.
  for (const more of [{ status: 'partial', warnings: ['provider-error'] }, { status: 'partial', warnings: [] }, { status: 'partial', warnings: ['steps-still-open', 'malformed-item'] }]) assert.deepEqual(await look(more), ['unknown', true], JSON.stringify(more));
  assert.deepEqual(await look({ status: 'partial', warnings: ['steps-still-open'] }), ['healthy', false], 'such a step says so itself');
  // Two pages, and only the first one lacks something. The second does not make up for it.
  const pages = await setup({ 'error-rate': (input) => ({ data: { sampling: { state: 'exact' }, items }, ...((input['page'] as { cursor?: string }).cursor === undefined ? { status: 'partial', warnings: ['provider-error'] } : {}) }) }).look();
  assert.deepEqual([stateOf(pages, REFS.worker).split(' ')[0], pages.missingEvidence.includes('metrics-cut')], ['unknown', true]);
  // One deployment could not be read, and it may be the one that matters.
  const { missingEvidence } = await setup({ deployments: { ...said()['deployments'] as Partial<Answer>, status: 'partial', warnings: ['malformed-item'] } }).look();
  assert.ok(missingEvidence.includes('changes-cut'));
  assert.ok((await setup({ release: { ...said()['release'] as Partial<Answer>, status: 'partial', warnings: ['malformed-item'] } }).look()).missingEvidence.includes('release-pair-cut'));
});

test('a step without rows, one that can still grow and one that was lost are never healthy', async () => {
  assert.deepEqual([{ state: 'measured', numerator: 2, denominator: 9 }, { state: 'unknown', numerator: 0, denominator: 0 }, { state: 'unknown' }, { state: 'no-rows' }, { state: 'not-retained' }, { state: 'open', numerator: 0, denominator: 9 }].map(countsOf),
    [{ requests: 9, errors: 2 }, { requests: 0, errors: 0 }, ...Array(4).fill({ requests: null, errors: null })]);
  const rate = (odd: Row | null, sampling = 'exact') => ({ 'error-rate': { data: { sampling: { state: sampling }, items: Array.from({ length: 120 }, (_, m) => ({ at: iso(at(m)), ...(odd && m === 119 ? odd : { state: 'measured', numerator: 0, denominator: 100 }) })) } } });
  const good = await setup(rate(null)).look();
  assert.deepEqual([stateOf(good, REFS.worker), good.notes.includes('metrics-may-be-sampled')], ['healthy errors-low', false]);
  assert.ok((await setup(rate(null, 'estimated')).look()).notes.includes('metrics-are-sampled'));
  for (const state of ['no-rows', 'unknown', 'not-retained']) assert.equal(stateOf(await setup(rate({ state })).look(), REFS.worker), 'unknown metrics-incomplete', state);
  const open = await setup(rate({ state: 'open', numerator: 0, denominator: 100 })).look();
  assert.deepEqual([stateOf(open, REFS.worker), open.missingEvidence.includes('metrics-late')], ['unknown metrics-incomplete', true]);
  // A window that is not on whole steps has ends that nobody measured, and a long one is read by the hour.
  assert.equal(stateOf(await setup(rate(null)).look({ from: WINDOW.from - 1, to: WINDOW.to }), REFS.worker), 'unknown metrics-incomplete');
  const long = setup(rate(null));
  await long.look({ from: at(-240), to: at(120) });
  assert.equal(long.inputs[0]!['resolution'], 'hour');
});

test('a look at a queue can show trouble and never health', async () => {
  const queue = (...items: Row[]) => setup({ 'queue-backlog': { data: { items: items.map((i, n) => ({ at: iso(at(110 - n)), state: 'measured', ...i })) } } });
  assert.equal(stateOf(await queue({ value: 5_000, oldestAgeSeconds: 10 }).look(), REFS.queue), 'degraded backlog');
  assert.equal(stateOf(await queue({ value: 5, oldestAgeSeconds: 7_200 }).look(), REFS.queue), 'degraded messages-stuck');
  for (const calm of [{ value: 0 }, { value: 5 }, { value: 5, oldestAgeSeconds: 1 }, { state: 'unknown' }]) assert.equal(stateOf(await queue(calm).look(), REFS.queue), 'unknown metrics-incomplete', JSON.stringify(calm));
  const present = await queue({ value: 5_000, at: iso(NOW) }).look();
  assert.deepEqual([stateOf(present, REFS.queue), present.notes.includes('metrics-outside')], ['unknown metrics-missing', false], 'the present says nothing about an earlier window');
});

test('what cannot be read is refused or unavailable, and a list that is cut says so', async () => {
  const no = { status: 'unavailable', data: undefined }, denied = { status: 'denied', data: undefined };
  const all = (a: Partial<Answer>) => setup({ 'error-rate': a, 'queue-backlog': a, release: a, deployments: a, pages: a }).facts();
  for (const [a, state] of [[denied, 'not-permitted'], [no, 'unavailable'], [{ ...no, warnings: ['provider-denied'] }, 'not-permitted'], [{ data: { items: 7 } }, 'unavailable']] as const) {
    const f = await all(a);
    assert.deepEqual([f.buckets, f.changes, f.pair], Array(3).fill({ state }), JSON.stringify(a));
  }
  assert.deepEqual((await setup({ 'error-rate': denied, 'queue-backlog': no }).facts()).buckets, { state: 'unavailable' });
  const half = await setup({ 'error-rate': denied, pages: no }).look();
  assert.deepEqual([stateOf(half, REFS.worker), half.missingEvidence.includes('changes-cut')], ['unknown metrics-missing', true], 'the changes of the frontend are missing');
  // The second page does not come.
  const cut = await setup({ 'error-rate': (i) => ((i['page'] as Row)['cursor'] ? no : said()['error-rate'] as Partial<Answer>) }).look();
  assert.ok(cut.missingEvidence.includes('metrics-cut'));
  const timeless = await setup({ deployments: { data: { items: [{ ref: refOf('d2'), active: 'yes', traffic: [] }] } } }).look();
  assert.ok(timeless.missingEvidence.includes('changes-unreadable'));
  const d = said()['deployments'] as { data: { items: Row[] } }, gap = await setup({ deployments: { data: { items: [...d.data.items, { ref: refOf('d0'), active: 'no', traffic: [] }] } } }).facts();
  assert.deepEqual(gap.changes.state === 'read' && gap.changes.items.filter((c) => c.ref === refOf('d2')).map((c) => [c.versionRef, c.buildRef]), [[null, null]], 'which one came before is not known');
  const both = said()['release'] as { data: { pairs: Row[] } }, shared = await setup({ release: { data: { ...both.data, pairs: both.data.pairs.map((p) => ({ ...p, percentage: 50 })) } } }).look();
  assert.equal(shared.releasePair.apiRef, null, 'two versions are live');
  const two = refOf('worker-two'), other = await setup({ release: (i) => (i['target'] === two ? no : said()['release'] as Partial<Answer>) }, [...RESOURCES, { ref: two, component: 'worker' }]).look();
  assert.deepEqual([other.releasePair.reasons, other.missingEvidence.includes('release-pair-cut')], [['pair-not-observed'], true], 'one of two answers is not the answer');
  const none = await setup({}, [{ ref: REFS.db, component: 'database' }]).facts();
  assert.deepEqual([none.buckets, none.changes, none.pair], Array(3).fill({ state: 'unavailable' }));
});

test('a deployment names the one version that it brought in, or none', () => {
  const t = (...v: string[]) => v.map((version) => ({ version, percentage: 100 / v.length })), { v1, v2, build } = REFS;
  assert.deepEqual([broughtIn(t(v2), undefined), broughtIn(t(v1, v2), t(v1)), broughtIn(t(v1, v2), undefined), broughtIn(t(v1, v2), t(build)), broughtIn(t(v1, v2), t(v1, v2)), broughtIn([{ version: 'x' }], t(v1)), broughtIn('x', t(v1))], [v2, v2, null, null, null, null, null]);
});

test('tied deployment times cannot identify the predecessor of split traffic', async () => {
  const row = (name: string, minute: number, ...versions: string[]) => ({
    ref: refOf(name), createdAt: iso(at(minute)), traffic: versions.map((version) => ({ version, percentage: 100 / versions.length })),
  });
  const first = row('old', 10, REFS.v1);
  const peer = row('peer', 58, REFS.v1);
  const split = row('split', 58, REFS.v1, REFS.v2);
  const after = row('after', 59, REFS.v1, REFS.v2);
  const pick = async (items: Row[]) => {
    const { changes } = await setup({ deployments: { data: { items } } }).facts();
    assert.equal(changes.state, 'read');
    return changes.items.filter(({ ref }) => ref === split.ref || ref === after.ref)
      .map(({ versionRef, buildRef }) => [versionRef, buildRef]);
  };
  assert.deepEqual(await pick([first, peer, split, after]), [[null, null], [null, null]]);
  assert.deepEqual(await pick([first, split, peer, after]), [[null, null], [null, null]]);
  assert.deepEqual(await pick([first, split]), [[REFS.v2, REFS.build]], 'an unambiguous earlier deployment identifies the new version');
});

test('a stranger learns nothing, and nothing is asked', async () => {
  const s = setup();
  assert.deepEqual([await s.port.facts(SESSION, REFS.gallery, WINDOW, never), await s.port.facts({ ...SESSION, project: 'gallery' }, REFS.release, WINDOW, never), s.asked], [null, null, []]);
});

test('on the real tools, transport and simulator', { skip: missing }, async () => {
  const w = await integrated({
    fragments: [INVENTORY_FRAGMENT, WORKER_FRAGMENT, METRICS_FRAGMENT], readers: { ...READERS, 'pages-project': readPagesProjects }, templates: Object.fromEntries(allDocuments().map((d) => [d.id, d.text])), startsAfterMs: 30 * 60 * MINUTE,
    // The simulator has no limits of a dataset, no figures of a queue and no builds of a version.
    intercept: ({ operationId, body }) => {
      const answer = (value: object) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
      if (operationId.startsWith('metrics.read-queue/')) return answer({ success: true, result: { backlog_count: 7, backlog_bytes: 700, oldest_message_timestamp_ms: Date.parse('2026-01-02T05:59:00Z') } });
      if (operationId.startsWith('worker.read-version-builds')) return answer({ success: true, errors: [], result: { builds: {} } });
      if (!operationId.includes('-limits/')) return null;
      const [, side, dataset] = /\b(accounts|zones)\(.*?settings \{ (\w+)/s.exec(body.query)!;
      return answer({ data: { viewer: { [side!]: [{ settings: { [dataset!]: { enabled: true, maxDuration: 86_400, maxNumberOfFields: 30, maxPageSize: 10_000, notOlderThan: 2_678_400 } } }] } }, errors: null });
    },
  });
  const metrics = createMetrics({ session: w.session }), map = createWorkerMap({ session: w.session, worker: null, pages: null }), resources: Resource[] = [{ ref: w.ref('web'), component: 'frontend' }, { ref: w.ref('api'), component: 'worker', uses: [w.ref('db')] }, { ref: w.ref('db'), component: 'database' }, { ref: w.ref('jobs'), component: 'queue' }];
  const statuses: string[] = [], port = factsFromTools({
    release: () => ({ resources }), newRequestId: () => '00000000-0000-4000-8000-0000000000bb',
    tools: () => ({ call: async (tool, input) => { const r = await w.ask(tool === 'metrics.query' ? metrics : map, tool, input); statuses.push(`${input['series'] ?? input['view']} ${r.status}`); return r; } }),
  });
  const window = { from: Date.parse('2026-01-01T00:00:00.000Z'), to: Date.parse('2026-01-02T00:00:00.000Z') };
  const f = (await port.facts(SESSION, REFS.release, window, never))!, r = investigate({ ...f, events: { state: 'not-permitted' } }, window, w.clock.now());
  assert.deepEqual(statuses, ['error-rate ok', 'queue-backlog ok', 'release ok', 'pages ok', 'deployments ok']);
  assert.ok(f.buckets.state === 'read' && f.changes.state === 'read');
  assert.deepEqual([f.buckets.items.reduce((n, b) => n + (b.requests ?? 0), 0), f.buckets.items.reduce((n, b) => n + (b.errors ?? 0), 0)], [2676, 28], "the totals of the simulator's reference");
  assert.deepEqual([w.ref('api'), w.ref('web'), w.ref('db'), w.ref('jobs')].map((x) => stateOf(r, x)), ['healthy recovered', 'unknown metrics-missing', 'unknown logs-missing', 'unknown metrics-missing']);
  assert.ok(!r.missingEvidence.some((m) => /unreadable|conflicting/.test(m)), String(r.missingEvidence));
  assert.deepEqual([r.releasePair.state, w.calls().filter((c) => /telemetry|logs/.test(c))], ['unknown', []]);
  assert.doesNotMatch(JSON.stringify([f, r]), /CANARY|canary|borealis|stage-app/);
});
