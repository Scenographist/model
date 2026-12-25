// The whole way on the real transport (#82) and the simulator (#74), with the
// real profile, policy and ledger (#75, #83, #84): read, capture, assess,
// change the provider, read again, compare.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import type { Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { createWorkerMap, WORKER_FRAGMENT } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { CONTROLS_FRAGMENT, createControls } from '../../../../src/cloudflare/posture/controls/index.ts';
import { createPosture, FINDINGS_FRAGMENT, ruleRefOf, RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { assertNoViolations } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { integrated } from '../../inventory/graph/support/integrated.ts';
import { dataOf, REVIEW } from './support.ts';

/** Preview is the environment that the simulator sets up weaker, in four places. Nothing was declared, and no grants were captured, so these stay open. */
const FOUND = [
  'access-coverage deviation bypass-for-everyone', ...Array.from({ length: 6 }, () => 'binding-drift missing-evidence'), 'grant-excess missing-evidence', 'tls-minimum deviation minimum-1-0', 'tls-mode deviation mode-flexible', 'waf-phase deviation no-active-rule',
];

test('a weak setting is found, stays open while it cannot be read, and is fixed only when a new reading shows it', async () => {
  let ssl: { status: number; result: JsonObject | null } | null = null;
  const inZone = { account: 'main', zone: 'site' };
  const w = await integrated({
    fragments: [INVENTORY_FRAGMENT, WORKER_FRAGMENT, CONTROLS_FRAGMENT, FINDINGS_FRAGMENT], readers: READERS, environment: 'preview', identity: { entitlements: ['sensitive-read'], signs: true },
    intercept: (q) => (ssl && (q as { path: string }).path.endsWith('/settings/ssl')
      ? { status: ssl.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ success: ssl.result !== null, errors: ssl.result ? [] : [{ code: 10_000, message: 'no' }], messages: [], result: ssl.result }) } : null),
    resources: (id) => [
      { alias: 'apex', kind: 'dns-record', providerId: id('dns'), ...inZone }, { alias: 'rate', kind: 'ruleset', providerId: id('ruleset', 2), ...inZone }, { alias: 'admin', kind: 'access-app', providerId: id('access-app'), account: 'main' },
      { alias: 'create', kind: 'api-operation', providerId: id('api-operation', 2), ...inZone },
    ],
  });
  const { session, clock } = w;
  const controls = createControls({ session }), workers = createWorkerMap({ session, worker: null, pages: null });
  const documents = new Map<string, unknown>();
  const posture = createPosture({ session, controls: controls.snapshots, baselines: (ref) => documents.get(ref) ?? null });
  const site = w.ref('site'), project = session.projectRef();
  const baselineRef = session.refOf('baseline');
  documents.set(baselineRef, {
    schema: 'sceno.cloudflare.posture-baseline/v1', ref: baselineRef, revision: 'baseline-1', project: 'aurora', environment: 'preview', reviewedIn: REVIEW, maxAgeMinutes: 60,
    tls: [{ target: site, modes: ['strict'], minimum: '1.2' }], dns: [{ target: w.ref('apex'), recordTypes: ['CNAME'], proxied: true }], dnsZones: [site], waf: [{ target: site, phase: 'http_ratelimit', reach: 'any' }], access: [{ target: w.ref('admin'), public: false }],
    api: [{ target: w.ref('create'), verb: 'POST' }], apiZones: [site], grants: [], bindings: [w.ref('api')], advisories: [],
  });
  const assess = async (): Promise<Result> => {
    const taken: string[] = [];
    for (const view of ['dns', 'tls', 'waf', 'access', 'apiShield']) taken.push(dataOf<{ snapshotRef: string }>(await w.ask(controls, 'controls.inspect', { target: view === 'access' ? w.ref('main') : site, view })).snapshotRef);
    const settings = await w.ask(workers, 'worker.inspect', { target: w.ref('api'), view: 'settings' });
    const snapshotRef = posture.capture({ controls: taken, workers: [settings] });
    const before = w.calls().length;
    const r = await w.ask(posture, 'posture.assess', { target: project, snapshotRef, baselineRef });
    assert.equal(w.calls().length, before, 'an assessment sends nothing');
    assert.equal(r.auditId, w.ledger.records.at(-1).auditId);
    assert.doesNotMatch(JSON.stringify(r), /canary|CANARY|borealis|aurora\.example|"Everyone|Everyone"/);
    return r;
  };
  const tls = async (beforeRef: string, afterRef: string) => {
    const d = dataOf<{ verdict: string; changes: { verdict: string; after: string }[] }>(await w.ask(posture, 'posture.compare', { target: project, beforeRef, afterRef, ruleRef: ruleRefOf(RULES[0]!) }));
    return [d.verdict, d.changes.map((c) => c.after)];
  };
  const found = (r: Result): string[] => dataOf(r).findings.map((f) => [f.ruleId, f.classification, ...f.conditions.filter((c) => !c.startsWith('policies-'))].join(' ')).sort();

  const first = await assess();
  assert.deepEqual(found(first), FOUND);
  clock.advance(60_000);
  ssl = { status: 403, result: null };
  const hidden = await assess();
  assert.ok(found(hidden).includes('tls-mode missing-evidence'));
  const [a, b] = [dataOf(first).assessmentRef, dataOf(hidden).assessmentRef];
  assert.deepEqual(await tls(a, b), ['unknown', ['unknown']]);
  clock.advance(60_000);
  ssl = { status: 200, result: { id: 'ssl', value: 'strict', editable: true, modified_on: '2026-01-01T00:00:00Z' } };
  const fixed = dataOf(await assess()).assessmentRef;
  assert.deepEqual(await tls(a, fixed), ['fixed', ['pass']]);
  assert.ok(w.sim.journal.every((j: { method: string }) => j.method === 'GET'));
  assertNoViolations(w.sim);
});

