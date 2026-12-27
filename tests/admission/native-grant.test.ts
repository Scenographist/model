import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, test } from 'node:test';
import { type AdmissionOptions, type ArtifactFile, fileFloor, filesDigest, grantMessage, keyIdOf, memoryFloor, NativeAdmission, type NativeGrant, SIGNED_GRANT_SCHEMA } from '../../src/admission/native-grant.ts';
import { FIXTURE_EPOCH, ManualClock } from '../../src/core/clock.ts';
import { PRODUCT_ADMISSION_SCHEMA, type ProductAdmission, productDevice, productEndpoint, productFingerprint, readProductAdmission } from '../../src/admission/product-admission.ts';
import { digestJson, sha256 } from '../../src/core/digest.ts';
import { Refusal } from '../../src/core/refusal.ts';
import { PRODUCT_SHA } from '../../src/product/pin.ts';
import { activationDenials, nativeDenials, REVIEWED_AUTHORITY, type ReviewedAuthority } from '../../src/runtime/activation.ts';
import { type Backend, registerNativeBackend } from '../../src/runtime/backend.ts';
import { Gateway } from '../../src/runtime/gateway.ts';
import { type RuntimeProfile, sealProfile } from '../../src/runtime/profile.ts';
import { fixtureBackend, fixtureGrant, fixtureProfile } from '../../src/testing/fixture-backend.ts';
import { MACHINE, nativeGrant, PRODUCT_MACHINE, productAdmission, SCOPE, syntheticAuthority, type SyntheticAuthority } from '../../src/testing/synthetic-authority.ts';

type Change = Partial<AdmissionOptions>;
function setup({ profile = fixtureProfile(), grant: over = {}, files, authority = syntheticAuthority(), options = {}, clock = new ManualClock(FIXTURE_EPOCH) }: { profile?: RuntimeProfile; grant?: Partial<NativeGrant>; files?: ArtifactFile[]; authority?: SyntheticAuthority; options?: Change; clock?: ManualClock } = {}) {
  const grant = nativeGrant(profile, over, files);
  const admission = new NativeAdmission({ signed: authority.issue(grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock, ...options });
  const backend = fixtureBackend(profile, { clock });
  const gateway = new Gateway({ profile, backend, grant: admission, epoch: () => 1, deviceBytes: 1_000_000, clock });
  return { profile, grant, authority, admission, backend, gateway, clock, codes: () => [...new Set(gateway.info().denials.map((d) => d.code))] };
}
const refusal = (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: unknown) => { if (e instanceof Refusal) return e.code; throw e; });
const text = { kind: 'text' } as const;

test('a signed grant starts exactly the fixture it names', async () => {
  const s = setup();
  assert.deepEqual(s.codes(), []);
  await s.gateway.load();
  const r = await s.gateway.generate({ prompt: 'one two', output: text });
  assert.deepEqual([r.ok, r.record.evidence, s.admission.spent], [true, 'synthetic', 1]);
  await s.gateway.unload();
  assert.equal(s.gateway.state, 'closed');
});

describe('a grant that does not fit is refused before the backend is called', () => {
  const day = 86_400_000, budgets = nativeGrant(fixtureProfile()).budgets, license = nativeGrant(fixtureProfile()).license;
  const model = nativeGrant(fixtureProfile()).model, runtime = nativeGrant(fixtureProfile()).runtime;
  const cases: [string, string, { grant?: Partial<NativeGrant>; options?: Change }][] = [
    ['another profile', 'ADMISSION_MISMATCH', { grant: { profileDigest: sha256('x') } }],
    ['other weights', 'ADMISSION_MISMATCH', { grant: { model: { ...model, weightsDigest: sha256('x') } } }],
    ['another tokenizer', 'ADMISSION_MISMATCH', { grant: { model: { ...model, tokenizerDigest: sha256('x') } } }],
    ['another template', 'ADMISSION_MISMATCH', { grant: { model: { ...model, chatTemplateDigest: sha256('x') } } }],
    ['another build', 'ADMISSION_MISMATCH', { grant: { runtime: { ...runtime, buildDigest: sha256('x') } } }],
    ['another product commit', 'ADMISSION_STALE', { grant: { productSha: 'b'.repeat(40) } }],
    ['another tenant', 'SCOPE_MISMATCH', { options: { scope: { ...SCOPE, tenant: 'other' } } }],
    ['another project', 'SCOPE_MISMATCH', { options: { scope: { ...SCOPE, project: 'other' } } }],
    ['serving with an evaluation grant', 'PURPOSE_MISMATCH', { options: { purpose: 'serving' } }],
    ['training with an evaluation grant', 'PURPOSE_MISMATCH', { options: { purpose: 'training' } }],
    ['training with a training grant', 'PURPOSE_UNSUPPORTED', { grant: { purpose: 'training', license: { ...license, permits: ['training'] } }, options: { purpose: 'training' } }],
    ['a purpose outside the licence review', 'LICENSE_REFUSED', { grant: { license: { ...license, permits: ['serving'] } } }],
    ['another machine', 'MACHINE_MISMATCH', { options: { machine: { ...MACHINE, fingerprint: sha256('x') } } }],
    ['another device', 'MACHINE_MISMATCH', { options: { machine: { ...MACHINE, device: 'metal' } } }],
    ['approval by whoever asked', 'SELF_APPROVAL', { grant: { approvedBy: 'Agent' } }],
    ['a licence review by whoever asked', 'SELF_APPROVAL', { grant: { license: { ...license, reviewedBy: 'AGENT' } } }],
    ['expired', 'ADMISSION_STALE', { grant: { notBefore: FIXTURE_EPOCH - day, expiresAt: FIXTURE_EPOCH } }],
    ['not valid yet', 'ADMISSION_STALE', { grant: { notBefore: FIXTURE_EPOCH + 1 } }],
    ['valid for too long', 'ADMISSION_INVALID', { grant: { expiresAt: FIXTURE_EPOCH + 91 * day } }],
    ['an old epoch', 'ADMISSION_REVOKED', { options: { authority: undefined as never } }],
    ['less memory than the profile takes', 'BUDGET_REFUSED', { grant: { budgets: { ...budgets, memoryBytes: 1 } } }],
    ['less time than the profile takes', 'BUDGET_REFUSED', { grant: { budgets: { ...budgets, wallMs: 1 } } }],
    ['a network', 'ADMISSION_INVALID', { grant: { egress: 'any' as never } }],
    ['another subject', 'ADMISSION_INVALID', { grant: { subject: 'candidate' as never } }],
    ['an extra field', 'ADMISSION_INVALID', { grant: { note: 'x' } as never }],
    ['a fixture with files', 'ADMISSION_INVALID', { grant: { model: { ...model, files: [{ path: 'a.gguf', role: 'weights', bytes: 1, sha256: sha256('x') }] } } }],
  ];
  for (const [name, code, given] of cases) it(name, async () => {
    const authority = syntheticAuthority();
    if (name === 'an old epoch') authority.revoke();
    const s = setup({ ...given, authority, options: { ...given.options, authority } });
    assert.ok(s.codes().includes(code), s.codes().join());
    await assert.rejects(s.gateway.load(), Refusal);
    assert.deepEqual([s.backend.calls, s.gateway.state], [[], 'idle']);
  });
});

test('one changed byte, another key or another kind of document is not a signature', () => {
  const s = setup(), signed = s.authority.issue(s.grant), other = generateKeyPairSync('ed25519');
  const codes = (value: unknown, authority = s.authority): string[] => new NativeAdmission({ signed: value, authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock }).denials(s.profile, s.gateway.profileDigest).map((d) => d.code);
  assert.deepEqual(codes(signed), []);
  const flipped = Buffer.from(signed.signature, 'base64');
  flipped[0]! ^= 1;
  for (const bad of [
    { ...signed, signature: flipped.toString('base64') },
    { ...signed, grant: { ...signed.grant, epoch: 2 } },
    { ...signed, keyId: keyIdOf(other.publicKey) },
    { ...signed, signature: sign(null, grantMessage(s.grant), other.privateKey).toString('base64') },
  ]) assert.deepEqual(codes(bad), ['SIGNATURE_INVALID']);
  // A key filed under a name that is not its own digest.
  assert.deepEqual(codes(signed, { ...s.authority, keys: new Map([[signed.keyId, other.publicKey]]) }), ['SIGNATURE_INVALID']);
  for (const bad of [null, undefined, 'x', {}, signed.grant, { ...signed, schema: 'sceno.intelligence.admission/v1' }, fixtureGrant(s.gateway.profileDigest, FIXTURE_EPOCH), { ...signed, f: () => 1 }]) assert.deepEqual(codes(bad), ['ADMISSION_INVALID']);
  // An older kind of grant is not turned into this one.
  assert.equal(SIGNED_GRANT_SCHEMA in (fixtureGrant(s.gateway.profileDigest, 0) as object), false);
});

describe('authority is read again for every request', () => {
  const changes: [string, string, (s: ReturnType<typeof setup>) => void][] = [
    ['revoked', 'ADMISSION_REVOKED', (s) => s.authority.revoke()],
    ['approval withdrawn', 'ADMISSION_UNAPPROVED', (s) => s.authority.withdraw(s.grant)],
    ['kill switch', 'KILL_SWITCH', (s) => s.authority.stop(true)],
    ['expired', 'ADMISSION_STALE', (s) => s.clock.advance(86_400_000)],
  ];
  for (const [name, code, change] of changes) it(`${name} after a load`, async () => {
    const s = setup();
    await s.gateway.load();
    change(s);
    assert.equal(await refusal(s.gateway.generate({ prompt: 'p', output: text })), code);
    assert.deepEqual([s.backend.calls, s.gateway.state], [['load', 'unload'], 'closed']);
  });

  it('revoked while the tokens are counted: the prompt never reaches generate', async () => {
    const profile = fixtureProfile(), clock = new ManualClock(FIXTURE_EPOCH), authority = syntheticAuthority();
    const backend = fixtureBackend(profile, { clock, count: async () => { authority.revoke(); } });
    const admission = new NativeAdmission({ signed: authority.issue(nativeGrant(profile)), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock });
    const gateway = new Gateway({ profile, backend, grant: admission, epoch: () => 1, deviceBytes: 1_000_000, clock });
    await gateway.load();
    const r = await gateway.generate({ prompt: 'p', output: text });
    assert.deepEqual([r.ok, !r.ok && r.code, backend.calls.includes('generate'), admission.spent], [false, 'ADMISSION_REVOKED', false, 0]);
  });

  it('an authority that cannot answer refuses', () => {
    const fail = (): never => { throw new Error('/secret/path'); };
    for (const [part, code] of [['epoch', 'ADMISSION_REVOKED'], ['approved', 'ADMISSION_UNAPPROVED'], ['stopped', 'KILL_SWITCH']] as const) {
      const s = setup(), authority = { ...s.authority, [part]: fail };
      const found = new NativeAdmission({ signed: s.authority.issue(s.grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock }).denials(s.profile, s.gateway.profileDigest);
      assert.deepEqual(found.map((d) => d.code), [code]);
      assert.ok(!JSON.stringify(found).includes('secret'));
    }
  });
});

test('a model may ask only for the tools that its grant names', async () => {
  const tool = (...names: string[]) => ({ kind: 'tool' as const, tools: Object.fromEntries(names.map((n) => [n, { type: 'object', additionalProperties: false, properties: {} }])) });
  const s = setup({ grant: { tools: ['scene.find'] } }), none = setup();
  await s.gateway.load(); await none.gateway.load();
  assert.equal(await refusal(none.gateway.generate({ prompt: 'p', output: tool('scene.find') })), 'TOOL_NOT_GRANTED');
  assert.equal(await refusal(s.gateway.generate({ prompt: 'p', output: tool('scene.find', 'scene.write') })), 'TOOL_NOT_GRANTED');
  assert.deepEqual([s.admission.spent, none.admission.spent, s.gateway.state], [0, 0, 'ready'], 'no prompt left, and the grant still works');
  assert.notEqual(await refusal(s.gateway.generate({ prompt: 'p', output: tool('scene.find') })), 'TOOL_NOT_GRANTED');
  assert.equal(s.admission.spent, 1);
  assert.throws(() => s.gateway.requireTools(['constructor']), { code: 'TOOL_NOT_GRANTED' });
  // A document without the list is no grant, so nobody can leave it out.
  const { tools: _, ...without } = s.grant;
  assert.deepEqual(setup({ options: { signed: s.authority.issue(without as NativeGrant) } }).codes(), ['ADMISSION_INVALID']);
});

test('the request budget is spent once per prompt and then ends', async () => {
  const s = setup({ grant: { budgets: { ...nativeGrant(fixtureProfile()).budgets, requests: 2 } } });
  await s.gateway.load();
  for (let i = 0; i < 2; i++) assert.equal((await s.gateway.generate({ prompt: 'p', output: text })).ok, true);
  assert.equal(await refusal(s.gateway.generate({ prompt: 'p', output: text })), 'BUDGET_EXHAUSTED');
  assert.throws(() => s.admission.spend(), { code: 'BUDGET_EXHAUSTED' });
  assert.equal(s.admission.spent, 2);
  // The budget belongs to the grant and not to the object that holds it.
  const other = new NativeAdmission({ signed: s.authority.issue(s.grant), authority: s.authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock });
  assert.deepEqual([other.spent, other.denials(s.profile, s.gateway.profileDigest).map((d) => d.code)], [2, ['BUDGET_EXHAUSTED']]);
  assert.throws(() => other.spend(), { code: 'BUDGET_EXHAUSTED' });
  // Each request that was paid for can be used once.
  assert.deepEqual([s.admission.redeem(), s.admission.redeem(), s.admission.redeem(), other.redeem()], [true, true, false, false]);
});

test('after a restart an old copy of the authority cannot bring a revoked grant back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-floor-'));
  try {
    const path = join(dir, 'epoch'), authority = syntheticAuthority({ epoch: 3 });
    const s = setup({ authority, grant: { epoch: 3 }, options: { floor: fileFloor(path) } });
    const codes = (floor = fileFloor(path)): string[] => new NativeAdmission({ signed: authority.issue(s.grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock, floor }).denials(s.profile, s.gateway.profileDigest).map((d) => d.code);
    assert.deepEqual(codes(), []);
    assert.equal(readFileSync(path, 'utf8'), '3\n');
    fileFloor(path).raise(4);
    assert.deepEqual(codes(), ['ADMISSION_STALE']);
    assert.deepEqual(codes(memoryFloor()), []);
    writeFileSync(path, 'nonsense');
    assert.deepEqual(codes(), ['ADMISSION_REVOKED']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the record of decisions holds digests and codes only', () => {
  const s = setup({ options: { scope: { tenant: 'secret-tenant', project: 'p' } } });
  s.gateway.info();
  const written = JSON.stringify(s.admission.audit);
  assert.match(written, /SCOPE_MISMATCH/);
  for (const word of ['secret-tenant', 'synthetic-tenant', 'agent', 'owner', 'fixture-echo']) assert.ok(!written.includes(word), word);
  for (let i = 0; i < 300; i++) s.gateway.info();
  assert.equal(s.admission.audit.length, 256);
});

test('another project, purpose or grant never shares a cache key', () => {
  const s = setup(), signed = s.authority.issue(s.grant);
  const key = (change: Change): string => new NativeAdmission({ signed, authority: s.authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock, ...change }).cacheKey();
  const keys = [key({}), key({ scope: { ...SCOPE, project: 'other' } }), key({ scope: { ...SCOPE, tenant: 'other' } }), key({ purpose: 'serving' }), key({ signed: s.authority.issue({ ...s.grant, requestedBy: 'other' }) })];
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(key({}), keys[0]);
});

describe('real models', () => {
  const file: ArtifactFile = { path: 'm.gguf', role: 'weights', bytes: 24, sha256: sha256('weights') };
  const profile = fixtureProfile({ format: 'gguf', endpoint: 'unix:/owned/real', identity: { ...fixtureProfile().identity, modelDigest: file.sha256 } });
  const { digest } = sealProfile(profile);
  const supervised = (): Backend => registerNativeBackend({ ...fixtureBackend(profile) });
  const input = (admission: NativeAdmission, backend = supervised()) => ({ profile, profileDigest: digest, backend, grant: admission, epoch: 1, now: FIXTURE_EPOCH, deviceBytes: 1_000_000 });
  const codes = (d: readonly { code: string }[]): string[] => d.map((x) => x.code);
  /** A grant that names the product's document, which the owner has approved as well. */
  const papers = (authority: SyntheticAuthority, over: Partial<NativeGrant> = {}, files = [file], change: Partial<ProductAdmission> = {}) => {
    const document = productAdmission(profile, nativeGrant(profile, over, files), change), named = digestJson(document);
    authority.approve(named);
    return setup({ profile, files, authority, grant: { productAdmissionDigest: named, ...over }, options: { productAdmission: document } });
  };

  const here = () => ({ fingerprint: MACHINE.fingerprint, productFingerprint: PRODUCT_MACHINE });

  it('nobody has reviewed an authority for them', () => assert.equal(REVIEWED_AUTHORITY, null));

  it('a perfect grant is still refused, whoever signed it', async () => {
    for (const [registered, code] of [[true, 'REAL_MODEL_DISABLED'], [false, 'AUTHORITY_UNREVIEWED']] as const) {
      const s = papers(syntheticAuthority({ registered }));
      assert.deepEqual(codes(activationDenials(input(s.admission))), [code]);
      assert.equal(await refusal(s.gateway.load()), code);
      assert.deepEqual(s.backend.calls, []);
    }
  });

  it('a review would open that one path and no other', () => {
    const authority = syntheticAuthority({ registered: false }), s = papers(authority);
    const reviewed: ReviewedAuthority = { productSha: PRODUCT_SHA, keyIds: [authority.keyId], purposes: { evaluation: 'qualification' } };
    const ask = (r: ReviewedAuthority | null, admission = s.admission, backend?: Backend): string[] => codes(nativeDenials(input(admission, backend), admission, r, here));
    assert.deepEqual(ask(reviewed), []);
    // The machine is read here; the caller's word for it is not enough.
    assert.deepEqual(codes(nativeDenials(input(s.admission), s.admission, reviewed)), ['MACHINE_MISMATCH', 'MACHINE_MISMATCH']);
    assert.deepEqual(codes(nativeDenials(input(s.admission), s.admission, reviewed, () => ({ ...here(), productFingerprint: sha256('x') }))), ['MACHINE_MISMATCH']);
    assert.deepEqual(ask({ ...reviewed, keyIds: [] }), ['AUTHORITY_UNREVIEWED']);
    assert.deepEqual(ask({ ...reviewed, productSha: 'c'.repeat(40) }), ['ADMISSION_STALE']);
    assert.deepEqual(ask({ ...reviewed, purposes: {} }), ['PURPOSE_UNSUPPORTED']);
    assert.deepEqual(ask(reviewed, s.admission, fixtureBackend(profile)), ['LIVE_BACKEND_DISABLED']);
    assert.deepEqual(ask(reviewed, s.admission, { ...fixtureBackend(profile) }), ['LIVE_BACKEND_DISABLED', 'LIVE_BACKEND_DISABLED']);
    const g = (over: Partial<NativeGrant>, files = [file]): string[] => ask(reviewed, papers(authority, over, files).admission);
    assert.deepEqual(g({ productAdmissionDigest: null }), ['ADMISSION_INVALID']);
    assert.deepEqual(g({}, []), ['ADMISSION_INVALID']);
    assert.deepEqual(g({}, [file, { ...file, path: 'M.GGUF' }]).slice(0, 1), ['ADMISSION_INVALID']);
    assert.deepEqual(g({}, [{ ...file, sha256: sha256('other') }]), ['ADMISSION_INVALID']);
    assert.deepEqual(g({}, [{ ...file, path: 'm.bin' }]), ['ADMISSION_INVALID']);
    const lineage = { kind: 'converted', sourceDigest: sha256('s'), sourceRevision: 'd'.repeat(40), converter: 'convert', converterDigest: sha256('c'), argumentsDigest: sha256('a') } as const;
    assert.deepEqual(g({ lineage: { ...lineage, reviewedBy: 'reviewer' } }), []);
    assert.deepEqual(g({ lineage: { ...lineage, reviewedBy: 'agent' } }), ['SELF_APPROVAL']);
  });

  it('the product document must be there, approved and about the same thing', () => {
    const authority = syntheticAuthority({ registered: false }), grant = nativeGrant(profile, {}, [file]), day = 86_400_000;
    const reviewed: ReviewedAuthority = { productSha: PRODUCT_SHA, keyIds: [authority.keyId], purposes: { evaluation: 'qualification' } };
    const ask = (s: ReturnType<typeof setup>): string[] => codes(nativeDenials(input(s.admission), s.admission, reviewed, here));
    const own = productAdmission(profile, grant), iso = (t: number): string => new Date(t).toISOString();
    assert.deepEqual(ask(papers(authority)), []);
    for (const [what, change, code] of [
      ['repository', { repository: 'Scenographist/other' }, 'ADMISSION_MISMATCH'], ['weights', { model: { ...own.model, sha256: sha256('x') } }, 'ADMISSION_MISMATCH'], ['model', { model: { ...own.model, id: 'other' } }, 'ADMISSION_MISMATCH'],
      ['licence', { license: { ...own.license, spdx: 'MIT' } }, 'ADMISSION_MISMATCH'], ['licence text', { license: { ...own.license, textSha256: sha256('x') } }, 'ADMISSION_MISMATCH'],
      ['version', { runtime: { ...own.runtime, version: '2' } }, 'ADMISSION_MISMATCH'], ['program', { runtime: { ...own.runtime, sha256: sha256('x') } }, 'ADMISSION_MISMATCH'], ['libraries', { runtime: { ...own.runtime, libraries: { 'libllama.so': sha256('x') } } }, 'ADMISSION_MISMATCH'],
      ['a port of the machine', { runtime: { ...own.runtime, endpoint: 'http://127.0.0.1:8080' } }, 'ADMISSION_MISMATCH'], ['device', { machine: { ...own.machine, device: 'gpu:0' } }, 'ADMISSION_MISMATCH'],
      ['less context', { machine: { ...own.machine, context: 1 } }, 'BUDGET_REFUSED'], ['approved by whoever asked here', { requestedBy: 'someone', approver: 'AGENT' }, 'SELF_APPROVAL'], ['licence read by whoever asked there', { requestedBy: 'Reviewer' }, 'SELF_APPROVAL'],
      ['ends before the grant', { expiresAt: iso(FIXTURE_EPOCH + day - 1) }, 'ADMISSION_STALE'], ['begins after the grant', { approvedAt: iso(FIXTURE_EPOCH + 1) }, 'ADMISSION_STALE'],
      ['another purpose', { purpose: 'serving' }, 'ADMISSION_INVALID'], ['another host', { runtime: { ...own.runtime, endpoint: 'http://10.0.0.1:80' } }, 'ADMISSION_INVALID'], ['too long', { expiresAt: iso(FIXTURE_EPOCH + 91 * day) }, 'ADMISSION_INVALID'], ['one more field', { note: 'x' } as never, 'ADMISSION_INVALID'],
    ] as const) assert.ok(ask(papers(authority, {}, [file], change)).includes(code), what);

    const named = digestJson(own), given = (productAdmissionDocument: unknown) => setup({ profile, files: [file], authority, grant: { productAdmissionDigest: named }, options: { productAdmission: productAdmissionDocument } });
    assert.deepEqual(ask(given(undefined)), ['ADMISSION_MISSING']);
    assert.deepEqual(ask(given(() => own)), ['ADMISSION_INVALID']);
    // Any other document than the named one, also when the owner approved it for something else.
    const other = { ...own, expiresAt: iso(FIXTURE_EPOCH + 2 * day) };
    authority.approve(digestJson(other));
    assert.deepEqual(ask(given(other)), ['ADMISSION_MISMATCH']);
    // The approval is asked for again each time.
    const held = given(own);
    assert.deepEqual(ask(held), []);
    authority.withdraw(own);
    assert.deepEqual(ask(held), ['ADMISSION_UNAPPROVED']);
  });

  it('the product cannot speak of serving, of Metal or of a runtime with a folder', () => {
    const authority = syntheticAuthority({ registered: false }), reviewed: ReviewedAuthority = { productSha: PRODUCT_SHA, keyIds: [authority.keyId], purposes: { evaluation: 'qualification', serving: 'serving' } };
    const license = { ...nativeGrant(profile).license, permits: ['serving'] } as const, serving = papers(authority, { purpose: 'serving', license });
    const admission = new NativeAdmission({ signed: authority.issue(serving.grant), authority, scope: SCOPE, purpose: 'serving', machine: MACHINE, clock: serving.clock, productAdmission: serving.admission.productAdmission });
    assert.deepEqual(codes(nativeDenials(input(admission), admission, reviewed, here)), ['PURPOSE_MISMATCH']);
    assert.deepEqual([productDevice('metal'), productDevice('cuda:3'), productDevice('cpu'), productEndpoint('owned:llama'), productEndpoint('http://127.0.0.1:1')], [null, 'gpu:3', 'cpu', 'unix:/owned/llama', null]);
  });

  // Both digests were computed with the product's own code at PRODUCT_ADMISSION_READ_AT.
  it('digests are the ones that the product computes', () => {
    const h = (c: string): string => c.repeat(64);
    const document = { schema: PRODUCT_ADMISSION_SCHEMA, repository: 'Scenographist/scenographist', model: { id: 'example-model', sha256: h('a') }, license: { spdx: 'Apache-2.0', textSha256: h('b'), reviewedBy: 'reviewer' }, runtime: { name: 'llama-server', version: 'b1-7b923e6', sha256: h('c'), libraries: {}, endpoint: 'unix:/owned/llama' }, machine: { fingerprint: h('d'), device: 'gpu:0', context: 4096 }, purpose: 'qualification', requestedBy: 'agent', approver: 'owner', approvedAt: '2026-12-27T00:00:00.000Z', expiresAt: '2027-01-27T00:00:00.000Z' };
    assert.equal(readProductAdmission(document)?.digest, '6e3a25d0cefbf4436680ff582f7d30961e52f3349ca8cdcb6914874639df94da');
    assert.equal(productFingerprint({ platform: 'linux', arch: 'x64', cpu: 'Example CPU', cores: 8, totalBytes: 2 ** 36, gpus: [{ name: 'Example GPU', memoryBytes: 24_576 * 2 ** 20 }] }), '1fc72b21968bcea1d7757427cf6dce6e08afe2f6c72a1e11fe3944751030b51e');
  });

  it('a training grant of #243 opens no runtime, also when the same key signed it', () => {
    const { authority, clock, admission } = papers(syntheticAuthority({ registered: false })), { grant, keyId, signature } = authority.issue(nativeGrant(profile, {}, [file]));
    const denied = (signed: unknown): string[] => codes(new NativeAdmission({ signed, authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock, productAdmission: admission.productAdmission }).denials(profile, sealProfile(profile).digest));
    assert.deepEqual(denied({ schema: 'sceno.model.signed-training-grant/v1', keyId, grant: { schema: 'sceno.model.training-grant/v1', subject: 'training-run', purpose: 'training' }, signature }), ['ADMISSION_INVALID']);
    assert.deepEqual(denied({ schema: 'sceno.model.signed-training-grant/v1', keyId, grant, signature }), ['ADMISSION_INVALID']);
  });

  it('several files are named by one digest that no order changes', () => {
    const a = { ...file, path: 'a.safetensors' }, b = { ...file, path: 'b.safetensors', sha256: sha256('b') };
    assert.equal(filesDigest([a, b]), filesDigest([b, a]));
    assert.notEqual(filesDigest([a, b]), filesDigest([a, { ...b, bytes: 25 }]));
    assert.equal(filesDigest([a]), a.sha256);
  });
});
