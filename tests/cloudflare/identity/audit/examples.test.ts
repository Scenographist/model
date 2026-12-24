import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { FIXTURE_EPOCH } from '../../../../src/core/clock.ts';
import { canonicalJson, checkSchema, validate } from '../../../../src/core/json-schema.ts';
import { EXPORT_JSON_SCHEMA, RECORD_JSON_SCHEMA } from '../../../../src/cloudflare/identity/audit/index.ts';
import { SyntheticAudit } from '../../../../src/cloudflare/identity/audit/synthetic.ts';

const ROOT = new URL('../../../../contracts/cloudflare/identity/audit/', import.meta.url);

/** Schemas and examples come from the code, so they cannot drift. Set UPDATE_EXAMPLES=1 to rewrite them. */
async function files(): Promise<Record<string, unknown>> {
  const ok = await SyntheticAudit.open();
  await ok.write().run();
  const no = await SyntheticAudit.open();
  const s = no.p.session();
  await no.audited.run(s, no.p.planned(s, 'test.write/plain', 'www'), no.effect);
  const lost = await SyntheticAudit.open();
  const w = lost.write('api', { session: lost.p.session('operator', { entitlements: ['sensitive-read'] }) });
  lost.answer = 'lost-after';
  await w.run();
  const schema = (name: string, body: object): object => ({ $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `sceno.cloudflare.${name}/v1`, ...body });
  return {
    'audit-record.v1.schema.json': schema('audit-record', RECORD_JSON_SCHEMA), 'audit-export.v1.schema.json': schema('audit-export', EXPORT_JSON_SCHEMA),
    'examples/write-succeeded.json': ok.ledger.records, 'examples/refusal.approval-required.json': no.ledger.records,
    'examples/export.lost-answer-reconciled.json': await lost.audited.export(w.s, { from: FIXTURE_EPOCH, to: lost.p.t.clock.now() + 1 }),
  };
}

test('the committed schemas and examples are exactly what the code produces, and fit each other', async () => {
  const made = await files();
  if (process.env['UPDATE_EXAMPLES'] === '1') for (const [name, value] of Object.entries(made)) writeFileSync(new URL(name, ROOT), `${JSON.stringify(value, null, 2)}\n`);
  const found = [...readdirSync(ROOT).filter((n) => n.endsWith('.json')), ...readdirSync(new URL('examples/', ROOT)).map((n) => `examples/${n}`)];
  assert.deepEqual(found.sort(), Object.keys(made).sort());
  for (const [name, value] of Object.entries(made)) assert.equal(canonicalJson(JSON.parse(readFileSync(new URL(name, ROOT), 'utf8'))), canonicalJson(value), name);
  checkSchema(RECORD_JSON_SCHEMA);
  checkSchema(EXPORT_JSON_SCHEMA);
  for (const name of ['examples/write-succeeded.json', 'examples/refusal.approval-required.json']) for (const r of made[name] as unknown[]) assert.deepEqual(validate(RECORD_JSON_SCHEMA, r).errors, []);
  assert.deepEqual(validate(EXPORT_JSON_SCHEMA, made['examples/export.lost-answer-reconciled.json']).errors, []);
});

test('every field of a record is needed, and no other is taken', async () => {
  const [r] = (await files())['examples/write-succeeded.json'] as Record<string, unknown>[];
  for (const k of Object.keys(r!)) assert.equal(validate(RECORD_JSON_SCHEMA, Object.fromEntries(Object.entries(r!).filter(([x]) => x !== k))).valid, false, k);
  assert.equal(validate(RECORD_JSON_SCHEMA, { ...r, message: 'x' }).valid, false);
});
