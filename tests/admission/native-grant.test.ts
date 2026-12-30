import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, test } from 'node:test';
import { type AdmissionOptions, type ArtifactFile, fileFloor, fileLedger, filesDigest, grantMessage, keyIdOf, memoryFloor, NativeAdmission, type NativeGrant, processLedger, SIGNED_GRANT_SCHEMA } from '../../src/admission/native-grant.ts';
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

  for (const [name, code, change] of changes) it(`${name} while the answer is made: nobody gets it`, async () => {
    const made: { s?: ReturnType<typeof setup> } = {}, profile = fixtureProfile(), clock = new ManualClock(FIXTURE_EPOCH), authority = syntheticAuthority(), grant = nativeGrant(profile);
    const admission = new NativeAdmission({ signed: authority.issue(grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock });
    // The profile allows a second, and this answer takes none of it: only the permission ends.
    const backend = fixtureBackend(profile, { clock, respond: () => { if (name === 'expired') return 'canary'; change(made.s!); return 'canary'; } });
    const gateway = new Gateway({ profile, backend, grant: admission, epoch: () => 1, deviceBytes: 1_000_000, clock });
    made.s = { profile, grant, authority, admission, backend, gateway, clock, codes: () => [] };
    if (name === 'expired') clock.advance(86_400_000 - 1);
    await gateway.load();
    const r = await gateway.generate({ prompt: 'p', output: text, onFirstText: () => { if (name === 'expired') clock.advance(1); } });
    assert.deepEqual([r.ok, !r.ok && r.code, r.record.outcome, gateway.state, backend.calls.at(-1)], [false, code, code, 'closed', 'unload']);
    assert.ok(!JSON.stringify(r).includes('canary'));
    assert.deepEqual([admission.spent, r.record.usage?.outputTokens], [1, 1], 'it was paid for, and the record says so');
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

describe('a budget in a file', () => {
  const folder = (t: { after(fn: () => void): void }): string => { const dir = mkdtempSync(join(tmpdir(), 'sceno-spent-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
  const three = { budgets: { ...nativeGrant(fixtureProfile()).budgets, requests: 3 } };

  it('a restart does not start it again, and the last answer still comes', async (t) => {
    const dir = folder(t), authority = syntheticAuthority(), run = () => setup({ authority, grant: three, options: { ledger: fileLedger(dir) } });
    for (const left of [2, 1, 0]) {
      const s = run();
      await s.gateway.load();
      assert.equal((await s.gateway.generate({ prompt: 'p', output: text })).ok, true);
      assert.equal(s.admission.spent, 3 - left);
    }
    const s = run();
    assert.equal(await refusal(s.gateway.load()), 'BUDGET_EXHAUSTED');
    assert.throws(() => s.admission.spend(), { code: 'BUDGET_EXHAUSTED' });
    assert.equal(s.admission.redeem(), false);
    // Another grant has its own count, and the names in the folder say nothing.
    const other = setup({ authority, grant: { ...three, requestedBy: 'somebody' }, options: { ledger: fileLedger(dir) } });
    other.admission.spend();
    assert.deepEqual([other.admission.spent, readdirSync(dir).length, readdirSync(dir).every((n) => /^[0-9a-f]{64}$/.test(n))], [1, 2, true]);
  });

  it('processes that spend at once never pass it together', async (t) => {
    const dir = folder(t), code = `import { fileLedger } from ${JSON.stringify(new URL('../../src/admission/native-grant.ts', import.meta.url).href)}; let n = 0; for (let i = 0; i < 40; i++) if (fileLedger(process.argv[1]).take('g', 50)) n++; console.log(n);`;
    const got = await Promise.all([1, 2, 3].map(() => new Promise<number>((resolve, reject) => {
      let out = '';
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code, dir], { stdio: ['ignore', 'pipe', 'inherit'] });
      child.stdout.on('data', (d: Buffer) => { out += d; });
      child.once('error', reject).once('exit', () => resolve(Number(out)));
    })));
    // Two that add at the very end can both get a no. Never can both get a yes.
    const all = got.reduce((a, b) => a + b, 0);
    assert.ok(all <= 50 && all >= 47, `${all} of 50`);
    assert.ok(fileLedger(dir).spent('g') >= 50);
  });

  it('what cannot be read refuses, and is never zero', (t) => {
    const dir = folder(t), s = setup({ grant: three, options: { ledger: fileLedger(dir) } });
    s.admission.spend();
    const [file] = readdirSync(dir), path = join(dir, file!);
    chmodSync(path, 0o644);
    assert.deepEqual(s.codes(), ['BUDGET_UNREADABLE']);
    assert.throws(() => s.admission.spend(), { code: 'BUDGET_UNREADABLE' });
    rmSync(path); symlinkSync('/dev/null', path);
    assert.deepEqual(s.codes(), ['BUDGET_UNREADABLE']);
    rmSync(path); chmodSync(dir, 0o755);
    assert.deepEqual(s.codes(), ['BUDGET_UNREADABLE']);
    assert.deepEqual(setup({ options: { ledger: fileLedger(join(dir, 'gone')) } }).codes(), ['BUDGET_UNREADABLE']);
  });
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

test('the epoch journal keeps the largest value even when an older observation arrived later', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-floor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'epoch');
  assert.equal(fileFloor(path).read(), 0);
  writeFileSync(path, '3\n9\n7\n', { mode: 0o600 });
  assert.equal(fileFloor(path).read(), 9);
  fileFloor(path).raise(8);
  assert.equal(fileFloor(path).read(), 9);
  fileFloor(path).raise(10);
  assert.equal(readFileSync(path, 'utf8'), '3\n9\n7\n10\n');
  for (const damaged of ['3\n10', '3\n\n', '9007199254740992\n']) {
    writeFileSync(path, damaged);
    assert.throws(() => fileFloor(path).read(), { code: 'ADMISSION_STALE' });
  }
  writeFileSync(path, '10\n');
  chmodSync(path, 0o644);
  assert.throws(() => fileFloor(path).read(), { code: 'ADMISSION_STALE' });
});

test('an admission checks the floor again after recording the epoch', () => {
  let observed = 0;
  const floor = { read: () => observed, raise(epoch: number) { observed = epoch + 1; } };
  assert.deepEqual(setup({ options: { floor } }).codes(), ['ADMISSION_STALE']);
});

test('processes can record epochs in the same journal before reopening it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-floor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'epoch');
  fileFloor(path).raise(1);
  const code = `import { fileFloor } from ${JSON.stringify(new URL('../../src/admission/native-grant.ts', import.meta.url).href)};
    const floor = fileFloor(process.argv[1]);
    const start = Number(process.argv[2]);
    for (let epoch = start; epoch <= 100; epoch += 3) floor.raise(epoch);`;
  const run = (start: number): Promise<number | null> => new Promise((resolve, reject) => {
    const worker = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code, path, String(start)], { stdio: 'inherit' });
    worker.once('error', reject).once('exit', resolve);
  });
  assert.deepEqual(await Promise.all([run(1), run(2), run(3)]), [0, 0, 0]);
  assert.equal(fileFloor(path).read(), 100);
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
  /** Counts here and says that it survives a restart, which is what a real one has to say. */
  const ledger = { ...processLedger, durable: true };
  /** Stand-in stores for the activation check. The file stores are exercised separately. */
  const stores = () => ({ ledger, floor: { ...memoryFloor(), durable: true } });
  /** A grant that names the product's document, which the owner has approved as well. */
  const papers = (authority: SyntheticAuthority, over: Partial<NativeGrant> = {}, files = [file], change: Partial<ProductAdmission> = {}) => {
    const document = productAdmission(profile, nativeGrant(profile, over, files), change), named = digestJson(document);
    authority.approve(named);
    return setup({ profile, files, authority, grant: { productAdmissionDigest: named, ...over }, options: { productAdmission: document, ...stores() } });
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
    const forgetful = new NativeAdmission({ signed: authority.issue(s.grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock, productAdmission: s.admission.productAdmission });
    assert.deepEqual(ask(reviewed, forgetful), ['BUDGET_NOT_DURABLE', 'EPOCH_NOT_DURABLE']);
    const budgetOnly = new NativeAdmission({ signed: authority.issue(s.grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock, productAdmission: s.admission.productAdmission, ledger });
    assert.deepEqual(ask(reviewed, budgetOnly), ['EPOCH_NOT_DURABLE']);

    // Weights that we trained name their data, their recipe and the training, and the owner stands behind both.
    const [data, training] = [sha256('data'), sha256('training grant')], ours = { kind: 'trained', baseDigest: null, datasetDigest: data, recipeDigest: sha256('recipe'), trainingGrantDigest: training, checkpointDigest: file.sha256, conversion: null, reviewedBy: 'reviewer' } as const;
    assert.deepEqual(g({ lineage: ours }), ['ADMISSION_UNAPPROVED', 'ADMISSION_UNAPPROVED']);
    authority.approve(data); authority.approve(training);
    assert.deepEqual(g({ lineage: ours }), []);
    const conversion = { converter: 'convert', converterDigest: sha256('c'), argumentsDigest: sha256('a') };
    assert.deepEqual(g({ lineage: { ...ours, checkpointDigest: sha256('before'), conversion } }), []);
    assert.deepEqual(g({ lineage: { ...ours, checkpointDigest: sha256('before') } }), ['ADMISSION_INVALID']);
    assert.deepEqual(g({ lineage: { ...ours, conversion } }), ['ADMISSION_INVALID']);
    assert.deepEqual(g({ lineage: { ...ours, reviewedBy: 'agent' } }), ['SELF_APPROVAL']);
    const { datasetDigest: _, ...nameless } = ours;
    assert.deepEqual(g({ lineage: nameless as never }), ['ADMISSION_INVALID']);
    const trained = papers(authority, { lineage: ours }).admission;
    assert.deepEqual(ask(reviewed, trained), []);
    authority.disown(data);
    assert.deepEqual(ask(reviewed, trained), ['ADMISSION_UNAPPROVED'], 'data that was taken back takes the model with it');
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

    const named = digestJson(own), given = (productAdmissionDocument: unknown) => setup({ profile, files: [file], authority, grant: { productAdmissionDigest: named }, options: { productAdmission: productAdmissionDocument, ...stores() } });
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
    const admission = new NativeAdmission({ signed: authority.issue(serving.grant), authority, scope: SCOPE, purpose: 'serving', machine: MACHINE, clock: serving.clock, ...stores(), productAdmission: serving.admission.productAdmission });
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
