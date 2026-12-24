import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalJson } from '../../../../src/core/json-schema.ts';
import { reviewedAs } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { CONTROLS, CONTROLS_FRAGMENT, VIEWS } from '../../../../src/cloudflare/posture/controls/index.ts';
import { provider, setup } from './support.ts';

const ROOT = new URL('../../../../contracts/cloudflare/posture/controls/', import.meta.url);
const PULL = 'https://github.com/Scenographist/model/pull/0';

/** These come from the code, so they cannot drift. Set UPDATE_EXAMPLES=1 to rewrite them. */
async function files(): Promise<Record<string, unknown>> {
  const s = setup();
  const success: Record<string, unknown> = {};
  for (const view of VIEWS) success[view] = await s.ask(view);
  const hidden = setup(provider({ 'controls.read-api-operations/default': 'NOT_FOUND' }));
  const ungranted = setup();
  ungranted.w.decision = (_o, risk) => (risk === 'R' ? 'read' : 'needsGrant');
  return {
    'control.v1.schema.json': {
      $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'sceno.cloudflare.control/v1', title: 'One control of a ControlSnapshot, by view',
      type: 'object', additionalProperties: false, properties: Object.fromEntries(VIEWS.map((v) => [v, { oneOf: CONTROLS[v] }])),
    },
    'examples.json': { success, 'unknown: API Shield is not there': await hidden.ask('apiShield'), 'refusal: no sensitive grant': await ungranted.ask('access'), 'refusal: a target of somebody else': await setup().ask('dns', `ref_${'0'.repeat(40)}`) },
    'reviewed.v1.json': CONTROLS_FRAGMENT.operations.map((o) => reviewedAs(o, PULL)).sort((a, b) => (a.operation < b.operation ? -1 : 1)),
  };
}

test('the committed schema, examples and review records are exactly what the code produces', async () => {
  const made = await files();
  if (process.env['UPDATE_EXAMPLES'] === '1') for (const [name, value] of Object.entries(made)) writeFileSync(new URL(name, ROOT), `${JSON.stringify(value, null, 1)}\n`);
  assert.deepEqual(readdirSync(ROOT).sort(), Object.keys(made).sort());
  for (const [name, value] of Object.entries(made)) assert.equal(canonicalJson(JSON.parse(readFileSync(new URL(name, ROOT), 'utf8'))), canonicalJson(value), name);
});
