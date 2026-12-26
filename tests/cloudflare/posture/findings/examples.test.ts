import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalJson, checkSchema, validate } from '../../../../src/core/json-schema.ts';
import { reviewedAs } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { BASELINE_SCHEMA, CHANGE, EXCEPTIONS_SCHEMA, FINDING, ruleRefOf, RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { findingsOfAll, score } from './evaluate.ts';
import { catalog, dataOf, FOUND_V1, LABELS, setup, worldOf } from './support.ts';

const ROOT = new URL('../../../../contracts/cloudflare/posture/findings/', import.meta.url);
/** The pull request that last changed each operation. */
const PULL: Readonly<Record<string, string>> = { 'posture.assess': 'https://github.com/Scenographist/model/pull/150', 'posture.compare': 'https://github.com/Scenographist/model/pull/137' };
const schema = (id: string, title: string, body: object): object => ({ $schema: 'https://json-schema.org/draft/2020-12/schema', $id: id, title, ...body });

/** These come from the code, so they cannot drift. Set UPDATE_EXAMPLES=1 to rewrite them. */
async function files(): Promise<Record<string, unknown>> {
  const s = setup(worldOf({ '/provider/ssl/value': 'flexible', '/provider/dns/www/proxied': false, '/provider/minTls': 'DENIED' }));
  const [baseline, exceptions] = [s.baseline(), s.exceptions([{ id: 'www-move', rule: 'dns-exposure', version: 3, targetRef: '@www', subject: null, conditions: ['not-proxied'], reason: 'migration', requestedBy: 'person:asks', approvedBy: 'person:decides', approvedAt: '2025-12-30T00:00:00.000Z', expiresAt: '2026-01-10T00:00:00.000Z' }])];
  const assess = async () => s.ask('posture.assess', { snapshotRef: s.posture.capture(await s.readings()), baselineRef: s.store(baseline), exceptionsRef: s.store(exceptions) });
  const before = await assess();
  s.w.ports.clock.advance(300_000);
  const hidden = await (s.become(worldOf({ '/provider/ssl': 'DENIED' })), assess());
  s.w.ports.clock.advance(300_000);
  const after = await (s.become(worldOf()), assess());
  const compare = (r: typeof after) => s.ask('posture.compare', { beforeRef: dataOf(before).assessmentRef, afterRef: dataOf(r).assessmentRef, ruleRef: ruleRefOf(RULES[0]!) });
  const found = await findingsOfAll();
  return {
    'baseline.v1.schema.json': schema('sceno.cloudflare.posture-baseline/v1', 'What a project expects of its configuration', BASELINE_SCHEMA),
    'exceptions.v1.schema.json': schema('sceno.cloudflare.posture-exceptions/v1', 'Deviations that people accepted for a limited time', EXCEPTIONS_SCHEMA),
    'finding.v1.schema.json': schema('sceno.cloudflare.finding/v1', 'One finding of posture.assess', FINDING),
    'rules.v1.json': RULES.map(({ id, version, title, impact, step, verify, source, limits }) => ({ ruleRef: ruleRefOf({ id, version }), id, version, title, impact, step, verify, source, limits })),
    'examples.json': {
      baseline, exceptions, 'success: findings': before, 'success: a fix that a new reading shows': await compare(after), 'unknown: no reading after the change': await compare(hidden),
      'refusal: a posture that is not known': await s.ask('posture.assess', { snapshotRef: `ref_${'0'.repeat(40)}`, baselineRef: baseline['ref'] }), 'refusal: a baseline that the broker does not hold': await s.ask('posture.assess', { snapshotRef: dataOf(before).snapshotRef, baselineRef: `ref_${'0'.repeat(40)}` }),
    },
    // One entry for each set of labels. The author's follow the current rules. Every other set belongs to version 1.
    'evaluation.v1.json': [...LABELS].map(([name, labels]) => (name === 'author' ? { labels: name, rules: RULES.map(ruleRefOf), ...score(labels, found) } : { labels: name, rules: FOUND_V1.rules, ...score(labels, new Map(Object.entries(FOUND_V1.findings))) })),
    'reviewed.v1.json': catalog.operations.filter((o) => o.tool.startsWith('posture.')).map((o) => reviewedAs(o, PULL[o.tool]!)),
  };
}

test('the committed schemas, rules, examples, results and review records are exactly what the code produces', async () => {
  const made = await files();
  if (process.env['UPDATE_EXAMPLES'] === '1') for (const [name, value] of Object.entries(made)) writeFileSync(new URL(name, ROOT), `${JSON.stringify(value, null, 1)}\n`);
  assert.deepEqual(readdirSync(ROOT).sort(), Object.keys(made).sort());
  for (const [name, value] of Object.entries(made)) assert.equal(canonicalJson(JSON.parse(readFileSync(new URL(name, ROOT), 'utf8'))), canonicalJson(value), name);
  const [baseline, exceptions] = [made['examples.json']].flatMap((e) => { const x = e as Record<string, unknown>; return [x['baseline'], x['exceptions']]; });
  for (const [s, v] of [[BASELINE_SCHEMA, baseline], [EXCEPTIONS_SCHEMA, exceptions]] as const) assert.deepEqual(validate(s, v).errors, []);
  for (const s of [BASELINE_SCHEMA, EXCEPTIONS_SCHEMA, FINDING, CHANGE]) checkSchema(s);
});
