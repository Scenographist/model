import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { canonicalJson, checkSchema, type Schema, validate } from '../../../../src/core/json-schema.ts';
import { PolicyRefusal } from '../../../../src/cloudflare/identity/policy/index.ts';
import { SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';

const ROOT = new URL('../../../../contracts/cloudflare/identity/policy/', import.meta.url);
const schema = (name: string): Schema => JSON.parse(readFileSync(new URL(`${name}.v1.schema.json`, ROOT), 'utf8')) as Schema;
const SCHEMAS = { 'approval-request': schema('approval-request'), approval: schema('approval'), decision: schema('decision') };

/** The committed examples are what the code produces, so they cannot drift. Set UPDATE_EXAMPLES=1 to rewrite them. */
async function examples(): Promise<Record<string, unknown>> {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const s = p.session();
  const action = p.planned(s, 'test.write/dns', 'www');
  const before = p.state.get('www')!;
  const waiting = p.engine.authorize(s, action, before);
  const request = p.engine.requestApproval(s, action, before);
  const approval = p.sign(request);
  p.engine.submitApproval(approval);
  const approved = p.engine.authorize(s, action, before);
  await p.engine.dispatch(s, action, p.effect);
  const second = await p.engine.dispatch(s, action, p.effect).then(() => null, (e: unknown) => (e instanceof PolicyRefusal ? { code: e.code, errorClass: e.errorClass, decision: e.decision } : null));
  const d = new SyntheticPolicy('alpha');
  const ds = d.session('operator', { subject: 'agent:destroyer' });
  const drop = d.planned(ds, 'test.delete/database', 'scenes', { action: 'delete', risk: 'X' });
  return {
    'approval.dns-change': approval.body, 'approval-request.dns-change': request, 'approval-request.database-delete': d.engine.requestApproval(ds, drop, d.state.get('scenes')!),
    'decision.needs-approval': waiting, 'decision.approved': approved, 'decision.read': p.engine.authorize(s, { operation: 'test.read/settings', target: p.target(s, 'api') }),
    'decision.refused-state-changed': p.engine.authorize(s, p.planned(s, 'test.write/dns', 'www'), p.state.get('api')!), 'refusal.approval-used': second,
  };
}

test('the committed examples are exactly what the code produces, and fit their schemas', async () => {
  const dir = new URL('examples/', ROOT);
  const made = await examples();
  if (process.env['UPDATE_EXAMPLES'] === '1') for (const [name, value] of Object.entries(made)) writeFileSync(new URL(`${name}.json`, dir), `${JSON.stringify(value, null, 2)}\n`);
  assert.deepEqual(readdirSync(dir).sort(), Object.keys(made).map((n) => `${n}.json`).sort());
  for (const [name, value] of Object.entries(made)) {
    assert.equal(canonicalJson(JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'))), canonicalJson(value), name);
    const [kind] = name.split('.') as [keyof typeof SCHEMAS | 'refusal'];
    if (kind === 'refusal') assert.deepEqual(validate(SCHEMAS.decision, (value as { decision: unknown }).decision).errors, []);
    else assert.deepEqual(validate(SCHEMAS[kind], value).errors, [], name);
  }
});

test('the schemas are closed, and a request without any one of its fields fails', async () => {
  for (const s of Object.values(SCHEMAS)) checkSchema(s);
  const request = (await examples())['approval-request.dns-change'] as Record<string, unknown>;
  for (const k of Object.keys(request)) assert.equal(validate(SCHEMAS['approval-request'], Object.fromEntries(Object.entries(request).filter(([x]) => x !== k))).valid, false, k);
  assert.equal(validate(SCHEMAS['approval-request'], { ...request, approved: true }).valid, false);
});

test('a thousand decisions stay inside a small budget', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' });
  const s = p.session();
  const a = p.planned(s, 'test.write/deploy', 'api');
  p.approve(s, a);
  const from = performance.now();
  for (let i = 0; i < 1_000; i++) p.engine.authorize(s, a, p.state.get('api')!);
  const ms = performance.now() - from;
  console.log(`1000 decisions in ${Math.round(ms)} ms`);
  assert.ok(ms < 10_000);
});
