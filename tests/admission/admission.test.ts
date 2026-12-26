import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { AdmittedCache, carriesUnsupported, DecisionReader, KnowledgeReader, PROPOSAL_SCHEMA, PROPOSED_KINDS, proposalProblems, SUBJECT_KINDS, UNSUPPORTED_KINDS } from '../../src/admission/index.ts';
import type { AdmissionRecord, Refused, Rights } from '../../src/admission/index.ts';
import { fixtureKey, HOUR, NOW, RETRIEVAL, REVIEWER, scene, SKIP } from './helpers.ts';

const why = (a: { granted: boolean } | { ok: boolean }): string => ((a as { granted?: boolean }).granted ?? (a as { ok?: boolean }).ok ? 'granted' : `${(a as Refused).reason}${(a as Refused).productCode ? `/${(a as Refused).productCode}` : ''}`);

describe('decisions', { skip: SKIP }, () => {
  it('round-trips an allowed synthetic decision for every v1 kind through the product validators', async () => {
    const f = await scene();
    const samples = { 'test-events': 'test-events/golden-worker-local', 'browser-receipt': 'browser-receipt/golden-shard-1', manifest: 'manifest/golden-artifact', 'domain-receipt': 'domain-receipt/golden-cad', repair: 'repair/golden-verified' };
    const reader = new DecisionReader(f.options);
    for (const kind of SUBJECT_KINDS) {
      const record = f.golden(samples[kind]);
      f.admit(kind, record);
      const a = reader.checkRecord(kind, record, f.scope({ testedSha: record.testedSha }));
      assert.ok(a.granted, `${kind}: ${why(a)}`);
      assert.deepEqual([a.kind, a.subjectDigest], [kind, f.digest(record)]);
    }
  });

  it('gives a typed refusal for every unsupported and unknown kind', async () => {
    const f = await scene();
    const readers = [new DecisionReader(f.options), new KnowledgeReader(f.dir, f.options)];
    for (const reader of readers) {
      for (const kind of UNSUPPORTED_KINDS) assert.equal(why(reader.check({ ...f.scope(), kind, subjectDigest: 'a'.repeat(64) })), 'unsupported-subject/no-admission-v1-kind');
      assert.equal(why(reader.check({ ...f.scope(), kind: 'weights', subjectDigest: 'a'.repeat(64) })), 'unsupported-subject/unknown-kind');
    }
    // The product refuses them too, so this is not only a rule of this repository.
    for (const kind of UNSUPPORTED_KINDS) assert.throws(() => f.api.admission.requestReview({ repository: 'a/b', testedSha: 'a'.repeat(40), subject: { kind, digest: 'a'.repeat(64) }, producer: { role: 'collector', principal: 'c' }, at: '2026-12-20T10:00:00Z' }));
  });

  it('refuses weights, tokenizers and documents dressed as evidence, even with a valid approval', async () => {
    const f = await scene();
    const reader = new DecisionReader(f.options);
    for (const path of ['model/weights.safetensors', 'q4.gguf', 'tokenizer.json', 'papers/claim.pdf', 'lib/runtime.so', 'pytorch_model.bin', 'libcuda.so.1', 'model.safetensors.index.json', 'vocab.json', 'weights.safetensors.gz']) {
      const record = f.record(`disguise-${path.length}`, { members: [{ path, size: 1, sha256: 'a'.repeat(64) }] });
      const { entry } = f.admit('manifest', record);
      assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'disguised-subject', path);
      const k = new KnowledgeReader(mkdtempSync(join(f.dir, 'k-')), f.options);
      assert.equal(why(k.install(f.generation([entry]))), 'disguised-subject');
    }
    assert.equal(carriesUnsupported({ title: ['exports plan.pdf'] }), false, 'prose that mentions a file is not a file');
  });

  it('checks purpose, revision, project, age and state', async () => {
    const f = await scene();
    const reader = new DecisionReader(f.options);
    const record = f.record('one');
    const ask = (over = {}): string => why(reader.checkRecord('manifest', record, f.scope(over)));
    assert.equal(ask(), 'not-admitted');
    f.submit('manifest', record);
    assert.equal(ask(), 'not-approved');
    const other = f.record('two');
    const { decision } = f.admit('manifest', other);
    const ask2 = (over = {}): string => why(reader.checkRecord('manifest', other, f.scope(over)));
    assert.equal(ask2(), 'granted');
    assert.equal(ask2({ purpose: 'evaluation' }), 'purpose-denied');
    assert.equal(ask2({ purpose: 'training' }), 'training-denied');
    assert.equal(ask2({ purpose: 'publish' }), 'malformed-request');
    assert.equal(ask2({ testedSha: 'f'.repeat(40) }), 'wrong-revision');
    assert.equal(ask2({ project: 'stage-two' }), 'wrong-repository');
    assert.equal(ask2({ consumer: REVIEWER }), 'consumer-is-reviewer');
    f.revoke(decision);
    assert.equal(ask2(), 'revoked');
    const rejected = f.record('three');
    f.admit('manifest', rejected, RETRIEVAL, 'rejected');
    assert.equal(why(reader.checkRecord('manifest', rejected, f.scope())), 'not-approved');
    const old = f.record('four');
    f.admit('manifest', old);
    f.s.now = NOW + HOUR;
    assert.equal(why(reader.checkRecord('manifest', old, f.scope())), 'approval-expired');
  });

  it('refuses self-review, training rights and a revoked or substituted reviewer key', async () => {
    const f = await scene();
    const record = f.record('one');
    const pending = f.api.admission.requestReview({ repository: f.options.repository, testedSha: record.testedSha, subject: { kind: 'manifest', digest: f.digest(record) }, producer: { role: 'producer', principal: REVIEWER }, at: '2026-12-20T10:00:00Z' });
    const options = { decision: 'approved', reviewer: { role: 'reviewer', principal: REVIEWER }, rights: RETRIEVAL, at: '2026-12-20T11:00:00Z', keyId: REVIEWER, privateKey: f.key, publicKeys: f.s.keys, killSwitchEngaged: false } as const;
    assert.throws(() => f.api.admission.decide(pending, options), { code: 'self-approval' });
    const mine = f.submit('manifest', f.record('two'));
    assert.throws(() => f.api.admission.decide(mine, { ...options, rights: { ...RETRIEVAL, training: 'granted' } as Rights }), { code: 'rights-invalid' });
    assert.throws(() => f.api.admission.decide(mine, { ...options, privateKey: fixtureKey(9) }), { code: 'key-mismatch' });

    // Somebody who skips the writer and signs the same thing by hand: the reader refuses it too.
    const { decision } = f.admit('manifest', record);
    const reader = new DecisionReader(f.options);
    assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'granted');
    const { signature, ...own } = { ...decision, producer: { role: 'producer', principal: REVIEWER } } as AdmissionRecord & { signature: { keyId: string } };
    const forged = { ...own, signature: { ...signature, value: sign(null, Buffer.from(f.digest(own)), f.key).toString('base64url') } } as unknown as AdmissionRecord;
    f.readWith(() => ({ epoch: 0, records: { [forged.id]: forged } }));
    const checked = f.api.admission.verifyAdmission(forged, f.s.keys) as { ok: boolean; detail?: readonly string[] };
    assert.ok(checked.detail?.includes('SELF_APPROVAL /reviewer'), JSON.stringify(checked));
    assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'invalid-decision/invalid-record');
    f.readWith(() => f.snapshot());
    f.s.keys = f.s.keys.map((k) => ({ ...k, status: 'revoked' }));
    assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'invalid-decision/revoked-key');
  });

  it('refuses an edited decision', async () => {
    const f = await scene();
    const record = f.record('one');
    const { decision } = f.admit('manifest', record);
    const reader = new DecisionReader(f.options);
    const edited: AdmissionRecord = { ...decision, rights: { ...decision.rights, evaluation: 'granted' } };
    f.readWith(() => ({ epoch: 0, records: { [decision.id]: edited } }));
    assert.equal(why(reader.checkRecord('manifest', record, f.scope({ purpose: 'evaluation' }))), 'invalid-decision/bad-signature');
  });

  it('refuses an authority that went back in time or epoch, also after a restart', async () => {
    const f = await scene();
    const record = f.record('one');
    const { decision } = f.admit('manifest', record);
    const before = f.snapshot();
    f.revoke(decision);
    const reader = new DecisionReader(f.options);
    assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'revoked');
    f.readWith(() => before);
    assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'epoch-rollback');
    assert.equal(why(new DecisionReader({ ...f.options, floor: reader.floor }).checkRecord('manifest', record, f.scope())), 'epoch-rollback');
    f.readWith(() => f.snapshot());
    f.s.now -= 1;
    assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'clock-regressed');
  });

  it('counts an unknown kill switch as engaged and a broken authority as unavailable', async () => {
    const f = await scene();
    const record = f.record('one');
    f.admit('manifest', record);
    const reader = new DecisionReader(f.options);
    for (const kill of [true, undefined, null, 0, 'false']) {
      f.s.kill = kill;
      assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'kill-switch-engaged');
    }
    f.s.kill = false;
    f.readWith(() => { throw new Error('disk'); });
    assert.equal(why(reader.checkRecord('manifest', record, f.scope())), 'authority-unavailable');
  });
});

describe('generations', { skip: SKIP }, () => {
  it('reads admitted evidence for its purpose and revision only', async () => {
    const f = await scene();
    const one = f.admit('manifest', f.record('one'));
    f.admit('manifest', f.record('two'));
    const k = new KnowledgeReader(f.dir, f.options);
    assert.equal(why(k.read(f.scope())), 'no-generation');
    assert.ok(k.install(f.generation([one.entry])).hasOwnProperty('digest'));
    const a = k.read(f.scope());
    assert.ok(a.granted);
    assert.deepEqual(a.evidence.map((e) => e.record), [one.entry.evidence]);
    assert.throws(() => Object.assign(a.evidence[0]!.record, { testedSha: 'x' }), TypeError);
    assert.equal(why(k.read(f.scope({ purpose: 'evaluation' }))), 'purpose-denied/purpose-denied');
    assert.equal(why(k.read(f.scope({ purpose: 'training' }))), 'training-denied');
    assert.equal(why(k.read(f.scope({ testedSha: 'f'.repeat(40) }))), 'wrong-revision/wrong-revision');
    assert.equal(why(k.read(f.scope({ consumer: REVIEWER }))), 'consumer-is-reviewer');
    const ask = (name: string): string => why(k.check({ ...f.scope(), subjectDigest: f.digest(f.record(name)) }));
    assert.equal(ask('one'), 'granted');
    assert.equal(ask('two'), 'not-admitted', 'an approval outside the active generation is not enough');
  });

  it('refuses records of another revision inside one generation', async () => {
    const f = await scene();
    const one = f.admit('manifest', f.record('one'));
    const other = f.admit('manifest', f.record('two', { testedSha: 'e'.repeat(40) }));
    const k = new KnowledgeReader(f.dir, f.options);
    assert.ok('ok' in k.install(f.generation([one.entry, other.entry])), 'the product accepts the mix');
    assert.equal(why(k.read(f.scope())), 'mixed-revision');
  });

  it('stops reading on expiry, revocation, a revoked key and the kill switch', async () => {
    const cases: [string, (f: Awaited<ReturnType<typeof scene>>, d: AdmissionRecord) => void][] = [
      ['approval-expired/approval-expired', (f) => { f.s.now = Date.parse('2026-12-20T12:45:00Z'); }],
      ['epoch-rollback/stale-epoch', (f, d) => f.revoke(d)],
      ['generation-refused/untrusted-reviewer', (f) => { f.s.keys = f.s.keys.map((x) => ({ ...x, status: 'revoked' })); }],
      ['kill-switch-engaged', (f) => { f.s.kill = undefined; }],
    ];
    for (const [want, act] of cases) {
      const f = await scene();
      const one = f.admit('manifest', f.record('one'));
      const k = new KnowledgeReader(f.dir, f.options);
      k.install(f.generation([one.entry]));
      assert.equal(why(k.read(f.scope())), 'granted');
      act(f, one.decision);
      assert.equal(why(k.read(f.scope())), want);
    }
  });

  it('restores only an ancestor that is still authorized', async () => {
    const f = await scene();
    const one = f.admit('manifest', f.record('one'));
    const two = f.admit('manifest', f.record('two'));
    const k = new KnowledgeReader(f.dir, f.options);
    const first = f.generation([one.entry]);
    const a = k.install(first);
    assert.ok('ok' in a);
    k.install(f.generation([one.entry, two.entry], first.generation));
    assert.equal(why(k.restore(a.digest)), 'granted');
    assert.equal(why(k.restore('0'.repeat(64))), 'generation-refused/not-an-ancestor');

    const g = await scene();
    const x = g.admit('manifest', g.record('one'));
    const kg = new KnowledgeReader(g.dir, g.options);
    const g1 = g.generation([x.entry]);
    const d1 = kg.install(g1);
    assert.ok('ok' in d1);
    kg.install(g.generation([{ ...x.entry, expiresAt: '2026-12-20T12:50:00.000Z' }], g1.generation));
    g.s.now = Date.parse('2026-12-20T12:46:00Z');
    assert.equal(why(kg.read(g.scope())), 'granted');
    assert.equal(why(kg.restore(d1.digest)), 'approval-expired/approval-expired', 'an expired state cannot come back');
    assert.equal(why(kg.read(g.scope())), 'granted', 'a refused restore changes nothing');
    assert.equal(why(kg.restore(null)), 'granted');
    assert.equal(why(kg.read(g.scope())), 'no-generation');
  });
});

describe('cached results', { skip: SKIP }, () => {
  it('checks every source again on each hit, through any number of steps', async () => {
    const f = await scene();
    const one = f.admit('manifest', f.record('one'));
    const two = f.admit('manifest', f.record('two'));
    const k = new KnowledgeReader(f.dir, f.options);
    const first = f.generation([one.entry, two.entry]);
    k.install(first);
    const cache = new AdmittedCache<string>(k);
    const d1 = f.digest(one.entry.evidence);
    const d2 = f.digest(two.entry.evidence);
    assert.deepEqual(cache.put(f.scope(), 'leaf', 'v1', [d1]), { ok: true });
    assert.deepEqual(cache.put(f.scope(), 'index', 'v2', [d2], ['leaf']), { ok: true });
    assert.deepEqual(cache.put(f.scope(), 'answer', 'v3', [], ['index']), { ok: true });
    assert.deepEqual(cache.put(f.scope(), 'other', 'v4', [d2]), { ok: true });
    assert.deepEqual(cache.get(f.scope(), 'answer'), { hit: true, value: 'v3' });
    assert.equal(cache.get(f.scope({ purpose: 'evaluation' }), 'answer').hit, false);
    assert.equal(why(cache.put(f.scope(), 'bad', 'x', ['a'.repeat(64)]) as Refused), 'not-admitted');
    assert.equal(why(cache.put(f.scope(), 'bad', 'x', []) as Refused), 'malformed-request');

    // The next generation leaves the first source out.
    k.install(f.generation([two.entry], first.generation));
    assert.deepEqual(cache.get(f.scope(), 'answer'), { hit: false, reason: 'not-admitted' });
    assert.deepEqual(cache.get(f.scope(), 'answer'), { hit: false, reason: 'miss' });
    assert.deepEqual(cache.get(f.scope(), 'other'), { hit: true, value: 'v4' });
  });

  it('drops what was made from a parent that is replaced or stale', async () => {
    const f = await scene();
    const one = f.admit('manifest', f.record('one'));
    const k = new KnowledgeReader(f.dir, f.options);
    k.install(f.generation([one.entry]));
    const d = f.digest(one.entry.evidence);
    const cache = new AdmittedCache<string>(k);
    cache.put(f.scope(), 'parent', 'p1', [d]);
    cache.put(f.scope(), 'child', 'from-p1', [], ['parent']);
    cache.put(f.scope(), 'grandchild', 'g', [], ['child']);
    cache.put(f.scope(), 'parent', 'p2', [d]);
    for (const key of ['child', 'grandchild']) assert.deepEqual(cache.get(f.scope(), key), { hit: false, reason: 'miss' });
    // A value made from itself, or from something that goes with it, has no sound source.
    assert.equal(why(cache.put(f.scope(), 'parent', 'x', [], ['parent']) as Refused), 'malformed-request');
    cache.put(f.scope(), 'child', 'c', [], ['parent']);
    assert.equal(why(cache.put(f.scope(), 'parent', 'x', [], ['child']) as Refused), 'not-admitted');
    assert.equal(cache.size, 0);

    // The same subject under a new decision: a fake reader, because the product keeps one decision for each request.
    let decision = 'a';
    const reader = { read: () => ({ granted: true, epoch: 1, generation: 1, testedSha: f.scope().testedSha, evidence: [{ answer: { subjectDigest: d, decisionDigest: decision }, record: {} }] }) };
    const again = new AdmittedCache<string>(reader as never);
    again.put(f.scope(), 'parent', 'old', [d]);
    decision = 'b';
    assert.equal(why(again.put(f.scope(), 'child', 'from-old', [], ['parent']) as Refused), 'not-admitted');
    assert.equal(again.size, 0);
  });

  it('keeps its epoch floor when a generation is installed or restored', async () => {
    const f = await scene();
    const bundle = f.generation([f.admit('manifest', f.record('one')).entry]);
    const { digest } = new KnowledgeReader(f.dir, f.options).install(bundle) as { digest: string };
    const k = new KnowledgeReader(f.dir, { ...f.options, floor: { epoch: 5, time: 0 } });
    assert.equal(why(k.install(bundle)), 'epoch-rollback');
    assert.equal(why(k.restore(digest)), 'epoch-rollback');
    assert.equal(why(k.restore(null)), 'granted', 'turning knowledge off always works');
    assert.equal(why(k.read(f.scope({ consumer: `${REVIEWER} ` }))), 'malformed-request');
  });

  it('cannot get past revocation, expiry or the kill switch', async () => {
    for (const act of ['revoke', 'expire', 'kill'] as const) {
      const f = await scene();
      const one = f.admit('manifest', f.record('one'));
      const k = new KnowledgeReader(f.dir, f.options);
      k.install(f.generation([one.entry]));
      const cache = new AdmittedCache<string>(k);
      cache.put(f.scope(), 'v', 'x', [f.digest(one.entry.evidence)]);
      assert.equal(cache.get(f.scope(), 'v').hit, true);
      if (act === 'revoke') f.revoke(one.decision);
      if (act === 'expire') f.s.now += HOUR;
      if (act === 'kill') f.s.kill = true;
      assert.equal(cache.get(f.scope(), 'v').hit, false, act);
      assert.equal(cache.size, 0);
    }
  });
});

describe('extension proposal', () => {
  const proposal = (kind: (typeof UNSUPPORTED_KINDS)[number]) => ({
    schema: PROPOSAL_SCHEMA, status: 'proposed', authorizes: false, kind,
    artifacts: Object.fromEntries(PROPOSED_KINDS[kind].bindings.map((b) => [b, 'a'.repeat(64)])),
    operations: [PROPOSED_KINDS[kind].operations[0]], purposes: ['evaluation'],
    withdrawal: { invalidatesDescendants: true, epoch: 'product-revocation-epoch' },
    compatibility: { extends: 'sceno.intelligence.admission/v1', requires: 'new-schema-version', v1ReaderBehaviour: 'refuse' },
  });

  it('describes each unsupported kind and refuses one that claims authority', () => {
    for (const kind of UNSUPPORTED_KINDS) assert.deepEqual(proposalProblems(proposal(kind)), []);
    const p = proposal('checkpoint');
    assert.deepEqual(proposalProblems({ ...p, authorizes: true }), ['claims-authority']);
    assert.deepEqual(proposalProblems({ ...p, status: 'approved' }), ['claims-authority']);
    assert.deepEqual(proposalProblems({ ...p, purposes: ['training'] }), ['purposes']);
    assert.deepEqual(proposalProblems({ ...p, operations: ['execute'] }), ['operations']);
    assert.deepEqual(proposalProblems({ ...p, artifacts: { weights: 'a'.repeat(64) } }), ['bindings']);
    assert.deepEqual(proposalProblems({ ...p, kind: 'manifest' }), ['kind']);
    assert.deepEqual(proposalProblems({ ...p, signature: 'x' }), ['shape']);
  });

  it('enables no loading and no indexing, even when it is signed', { skip: SKIP }, async () => {
    const f = await scene();
    const p = proposal('checkpoint');
    const signed = { ...p, signature: { keyId: REVIEWER, algorithm: 'Ed25519', value: sign(null, Buffer.from(f.digest(p)), f.key).toString('base64url') } };
    const reader = new DecisionReader(f.options);
    const k = new KnowledgeReader(f.dir, f.options);
    for (const doc of [p, signed]) {
      for (const kind of SUBJECT_KINDS) {
        assert.ok(f.api.schemas.validate(kind, doc).length > 0);
        assert.equal(why(reader.checkRecord(kind, doc, f.scope())), 'malformed-request');
      }
      assert.equal(why(reader.checkRecord('checkpoint', doc, f.scope())), 'unsupported-subject/no-admission-v1-kind');
      assert.equal(f.api.admission.verifyAdmission(doc, f.s.keys).ok, false);
      f.readWith(() => ({ epoch: 0, records: { x: doc as unknown as AdmissionRecord } }));
      assert.equal(why(reader.check({ ...f.scope(), subjectDigest: f.digest(p) })), 'not-admitted');
      assert.equal(why(k.install({ evidence: [doc] })), 'generation-refused/invalid-package');
      f.readWith(() => f.snapshot());
    }
    assert.equal(why(k.read(f.scope())), 'no-generation');
  });
});
