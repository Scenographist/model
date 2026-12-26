import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalJson, checkSchema } from '../../../../src/core/json-schema.ts';
import { markdown, REPORT, REPORT_SCHEMA } from '../../../../src/cloudflare/posture/pipeline/index.ts';
import { open } from './support.ts';

const ROOT = new URL('../../../../contracts/cloudflare/posture/pipeline/', import.meta.url);

/** These come from a run in the simulator, so they cannot drift. Set UPDATE_EXAMPLES=1 to rewrite them. */
test('the committed schema and example report are exactly what a run gives', async () => {
  checkSchema(REPORT);
  const report = await (await open({ environment: 'preview' })).run();
  const made: Record<string, string> = {
    'report.v1.schema.json': `${JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', $id: REPORT_SCHEMA, title: 'What one run of the posture pipeline found, and what it could not see', ...REPORT }, null, 1)}\n`,
    'example.json': `${JSON.stringify(report, null, 1)}\n`, 'example.md': markdown(report),
  };
  if (process.env['UPDATE_EXAMPLES'] === '1') for (const [name, text] of Object.entries(made)) writeFileSync(new URL(name, ROOT), text);
  assert.deepEqual(readdirSync(ROOT).sort(), Object.keys(made).sort());
  for (const [name, text] of Object.entries(made)) {
    const kept = readFileSync(new URL(name, ROOT), 'utf8');
    if (name.endsWith('.json')) assert.equal(canonicalJson(JSON.parse(kept)), canonicalJson(JSON.parse(text)), name);
    else assert.equal(kept, text, name);
  }
});
