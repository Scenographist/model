import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { canonicalJson, checkSchema, validate } from '../../../../src/core/json-schema.ts';
import { IdentityRefusal, inspectIdentity, SCHEMAS } from '../../../../src/cloudflare/identity/profile/index.ts';
import { CANARY, SyntheticTenant, syntheticId } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const DIR = new URL('../../../../contracts/cloudflare/identity/profile/examples/', import.meta.url);
const refusal = (fn: () => unknown): object => {
  try { fn(); } catch (e) { if (e instanceof IdentityRefusal) return { code: e.code, errorClass: e.errorClass, problems: e.problems }; throw e; }
  throw new Error('expected a refusal');
};

/** The committed examples are what the code produces, so they cannot drift. Set UPDATE_EXAMPLES=1 to rewrite them. */
async function examples(): Promise<Record<string, unknown>> {
  const [alpha, beta] = [await new SyntheticTenant('alpha').healthy(), await new SyntheticTenant('beta').healthy()];
  const a = alpha.session({ entitlements: ['sensitive-read'] });
  const b = beta.session();
  const query = { kind: 'worker', alias: 'api' } as const;
  const handle = alpha.authority.resolve(a, query);
  return {
    'alpha.project-profile': alpha.profile, 'beta.project-profile': beta.profile, 'alpha.grant-manifest': alpha.manifest,
    'alpha.session-assertion': alpha.assertion(), 'alpha.trusted-session': a, 'alpha.resource-handle': handle, 'beta.resource-handle': beta.authority.resolve(b, query),
    'alpha.identity-inspect.profile': inspectIdentity(alpha.authority, a, { view: 'profile' }),
    'alpha.identity-inspect.token-health': inspectIdentity(alpha.authority, a, { view: 'tokenHealth' }, () => true),
    'refusal.other-tenant-handle': refusal(() => beta.authority.open(b, handle.ref)),
    'refusal.unassigned-alias': refusal(() => alpha.authority.resolve(a, { kind: 'worker', alias: 'billing' })),
  };
}

test('the committed examples are exactly what the code produces', async () => {
  const made = await examples();
  if (process.env['UPDATE_EXAMPLES'] === '1') for (const [name, value] of Object.entries(made)) writeFileSync(new URL(`${name}.json`, DIR), `${JSON.stringify(value, null, 2)}\n`);
  assert.deepEqual(readdirSync(DIR).sort(), Object.keys(made).map((n) => `${n}.json`).sort());
  for (const [name, value] of Object.entries(made)) assert.equal(canonicalJson(JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8'))), canonicalJson(value), name);
});

test('every schema is closed, and the examples satisfy theirs', async () => {
  for (const schema of Object.values(SCHEMAS)) checkSchema(schema);
  const made = await examples();
  for (const [name, value] of Object.entries(made)) {
    const schema = name.includes('project-profile') ? SCHEMAS.profile : name.includes('grant-manifest') ? SCHEMAS.grants : name.includes('assertion') ? SCHEMAS.session
      : name.includes('resource-handle') ? SCHEMAS.handle : name.includes('identity-inspect') ? SCHEMAS.inspect : null;
    if (schema) assert.deepEqual(validate(schema, value).errors, [], name);
  }
});

test('every text a schema accepts has a length limit', () => {
  const visit = (v: unknown, at: string): void => {
    if (v === null || typeof v !== 'object') return;
    if (!Array.isArray(v) && Reflect.get(v, 'type') === 'string') assert.ok(Object.hasOwn(v, 'maxLength'), at);
    for (const [k, x] of Object.entries(v)) visit(x, `${at}/${k}`);
  };
  for (const [name, schema] of Object.entries(SCHEMAS)) visit(schema, name);
});

test('two runs give the same bytes', async () => assert.equal(canonicalJson(await examples()), canonicalJson(await examples())));

test('nothing a caller can see holds a credential, a token id, a provider id or a broker reference', async () => {
  const t = await new SyntheticTenant('alpha', { authority: { gate: { permits: () => true } } }).healthy();
  const s = t.session({ entitlements: ['sensitive-read'] });
  const seen: unknown[] = [s, t.authority.challenge(), t.authority.grants(s)];
  for (const r of t.profile.resources) seen.push(t.authority.resolve(s, { kind: r.kind, alias: r.alias }));
  for (const view of ['profile', 'tokenHealth', 'permissions'] as const) seen.push(inspectIdentity(t.authority, s, { view }, () => true));
  const api = t.authority.resolve(s, { kind: 'worker', alias: 'api' }).ref;
  const lease = await t.authority.lease(s, { slot: 'production', permissionGroup: 'Workers Scripts Write', ref: api });
  seen.push(lease, t.authority.scope(s, api), t.authority);
  const hostile = [`${CANARY}-pasted`, 'vault/path/x', syntheticId('acct-ref:alpha-development-main')];
  const errors: unknown[] = [];
  const attempt = (fn: () => unknown): void => { try { fn(); } catch (e) { errors.push(e); } };
  for (const text of hostile) {
    attempt(() => t.authority.resolve(s, { kind: 'worker', alias: text }));
    attempt(() => t.authority.open(s, text));
    attempt(() => t.authority.redeem(s, 'cursor', text, text));
    attempt(() => t.authority.openSession({ keyId: text, body: { [text]: text }, signature: text }));
    attempt(() => t.session({ subject: text }));
    attempt(() => t.authority.openSession(t.sign('session', { ...t.assertion(), [text]: text })));
    attempt(() => t.authority.allowedOperation(s, text, text, 'R'));
  }
  assert.equal(errors.length, hostile.length * 7);
  for (const e of errors) { assert.ok(e instanceof IdentityRefusal); seen.push(e.message, e.stack, JSON.stringify(e)); }
  t.vault.offline = true;
  attempt(() => t.authority.challenge());
  seen.push(errors.at(-1));

  const providerIds = [...t.directory.values()].flatMap((o) => [o.id, o.accountId, o.zoneId ?? o.id]);
  const forbidden = [CANARY, 'vault/path', '-ref:', syntheticId('token of alpha'), ...providerIds];
  // The authority itself holds broker references in private fields, which neither form shows.
  for (const value of seen) {
    const text = `${JSON.stringify(value)}\n${inspect(value, { depth: 12, showHidden: true, getters: false })}`;
    for (const f of forbidden) assert.ok(!text.includes(f), `${f} appears in ${text.slice(0, 200)}`);
  }
});

test('a thousand resolutions and a thousand refusals stay inside a small budget and call nobody', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  const calls = t.calls.length;
  const from = performance.now();
  for (let i = 0; i < 1000; i++) {
    t.authority.resolve(s, { kind: 'worker', alias: 'api' });
    assert.throws(() => t.authority.resolve(s, { kind: 'worker', alias: `none-${i}` }));
  }
  assert.ok(performance.now() - from < 10_000);
  assert.equal(t.calls.length, calls);
});
