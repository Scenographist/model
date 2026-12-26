import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digestJson, sha256 } from '../../src/core/digest.ts';
import { checkSchema } from '../../src/core/json-schema.ts';
import { Refusal } from '../../src/core/refusal.ts';
import { DerivedCache, PolicyEngine, type PolicyDecision } from '../../src/policy/index.ts';
import { artifactType, assess, type Conversion, DESCRIBED_ARTIFACTS, type Dossier, DOSSIER_JSON_SCHEMA, DOSSIER_SCHEMA, nextWithdrawals, readWithdrawals, UNSUPPORTED_ARTIFACTS, type Withdrawal, type Withdrawals, WITHDRAWALS_JSON_SCHEMA, WITHDRAWALS_SCHEMA, withdrawnBuilds, withdrawnParts } from '../../src/models/dossier.ts';
import { type Build, buildDigest, loadRegistry, type SealedRegistry, sealRegistry, valueOf } from '../../src/models/registry.ts';
import { route } from '../../src/models/router.ts';
import { checkedFact, fixtureBuild, fixtureCandidate, fixtureHost, fixtureRegistry, fixtureResult, fixtureTask, unknownFact } from '../../src/testing/synthetic-models.ts';

const NOW = Date.parse('2026-02-01T00:00:00.000Z'), GIB = 2 ** 30, AT = '2026-01-10T00:00:00.000Z';
const code = (run: () => unknown): string => { try { run(); return 'OK'; } catch (e) { assert.ok(e instanceof Refusal, String(e)); return e.code; } };
const file = (name: string) => [{ name, bytes: 2 * GIB, sha256: sha256(name) }];
const original = fixtureBuild({ id: 'small-f16', origin: 'original', madeBy: 'maker', repository: 'maker/small', format: 'safetensors', quantization: 'f16', files: checkedFact(file('small.safetensors')) });
const converted = fixtureBuild({ files: checkedFact(file('small.gguf')) });
const candidate = fixtureCandidate({ builds: [original, converted] });
const registry = fixtureRegistry([candidate]);
const none: Withdrawals = { schema: WITHDRAWALS_SCHEMA, epoch: 0, entries: [] };
const withdraw = (thing: Withdrawal['thing'], ref: string): Withdrawals => ({ schema: WITHDRAWALS_SCHEMA, epoch: 1, entries: [{ thing, ref, reason: 'security', by: 'owner', at: AT }] });

const conversion: Conversion = {
  input: { candidate: 'small', build: 'small-f16', buildDigest: buildDigest(candidate, original) }, converter: { name: 'made-up-converter', sourceRevision: 'b'.repeat(40), binarySha256: sha256('converter') }, argumentsSha256: sha256('arguments'), method: 'q4',
  calibrationSha256: null, outputFilesDigest: digestJson(valueOf(converted.files)), convertedBy: 'converter', reproducedBy: 'second-person',
};
function dossier(build: Build = converted, change: Partial<Dossier> = {}): Dossier {
  const digest = buildDigest(candidate, build);
  return {
    schema: DOSSIER_SCHEMA, authorizes: false, candidate: 'small', build: build.id, buildDigest: digest,
    terms: { licenseTextSha256: sha256('text'), restrictions: ['no-redistribution'], obligations: ['notice'], compatibleWith: [{ role: 'code', data: 'public' }], reviewedBy: 'counsel', reviewedAt: AT },
    conversion: build.origin === 'original' ? null : conversion,
    receipts: [{ receiptDigest: sha256('receipt'), role: 'code', buildDigest: digest, suiteDigest: sha256('suite'), runtime: 'fixture-runtime', platform: 'metal', runner: 'runner', scorer: 'scorer', at: AT, expiresAt: '2026-06-01T00:00:00.000Z' }],
    needs: [{ runtime: 'fixture-runtime', platform: 'metal', contextTokens: 8192, memoryBytes: 3 * GIB, diskBytes: 2 * GIB, evidenceDigest: sha256('measurement'), measuredBy: 'runner' }], ...change,
  };
}
const problems = (d: unknown, w = none, from: SealedRegistry = registry, others: unknown[] = []): readonly string[] => assess(from, d, w, NOW, others).problems;

test('the published schemas are the ones the code checks, and they are closed', () => {
  for (const [name, schema] of [['dossier', DOSSIER_JSON_SCHEMA], ['withdrawals', WITHDRAWALS_JSON_SCHEMA]] as const) {
    assert.doesNotThrow(() => checkSchema(schema));
    assert.deepEqual(JSON.parse(readFileSync(new URL(`../../contracts/model-candidate/${name}.v1.schema.json`, import.meta.url), 'utf8')), schema);
  }
});

test('a dossier without a gap is described, and still authorizes nothing', () => {
  const a = assess(registry, dossier(), none, NOW);
  assert.deepEqual([a.authorizes, a.status, a.problems, a.admission], [false, 'described', [], { authority: 'sceno.intelligence.admission/v1', subject: 'checkpoint', state: 'unsupported-subject' }]);
  assert.equal(assess(registry, dossier(original), none, NOW).status, 'described');
  for (const bad of [{ ...dossier(), authorizes: true }, { ...dossier(), admission: 'approved' }, { ...dossier(), signature: 'x' }, { ...dossier(), schema: 'sceno.intelligence.admission/v1' }, null, []]) assert.equal(code(() => assess(registry, bad, none, NOW)), 'INVALID_DOSSIER');
  // It gives the router no approval either.
  const pending = fixtureCandidate({ builds: [original, converted], admission: { status: 'pending', generation: null } });
  const d = route(fixtureRegistry([pending]), fixtureTask(), fixtureHost(), [fixtureResult(pending, {}, converted)]);
  assert.ok(d.rejected.every((r) => r.codes.includes('ADMISSION_PENDING')));
});

test('no real model has a dossier without gaps', () => {
  const real = loadRegistry();
  for (const c of real.registry.candidates) for (const b of c.builds) {
    const a = assess(real, { ...dossier(), candidate: c.id, build: b.id, buildDigest: buildDigest(c, b), terms: null, conversion: null, receipts: [], needs: [] }, none, NOW);
    assert.equal(a.status, 'incomplete', b.id);
    for (const p of ['TERMS_UNREVIEWED', 'NOT_EVALUATED', 'NEEDS_UNMEASURED', 'MEMORY_UNKNOWN', 'REVISION_UNVERIFIED', ...(b.origin === 'conversion' ? ['CONVERSION_UNDOCUMENTED'] : [])]) assert.ok(a.problems.includes(p), `${b.id} ${p}: ${a.problems.join()}`);
  }
});

test('each gap has a name', () => {
  const d = dossier(), t = d.terms!, r = d.receipts[0]!, n = d.needs[0]!, c = conversion;
  const cases: [string, Partial<Dossier>][] = [
    ['TERMS_UNREVIEWED', { terms: null }], ['TERMS_FOR_ANOTHER_TEXT', { terms: { ...t, licenseTextSha256: sha256('other') } }], ['TERMS_SELF_REVIEWED', { terms: { ...t, reviewedBy: 'converter' } }],
    ['TERMS_DATE_INVALID', { terms: { ...t, reviewedAt: '2027-01-01T00:00:00.000Z' } }], ['TERMS_DATE_INVALID', { terms: { ...t, reviewedAt: '2026-02-30T00:00:00.000Z' } }],
    ['CONVERSION_UNDOCUMENTED', { conversion: null }], ['CONVERSION_INPUT_UNKNOWN', { conversion: { ...c, input: { ...c.input, build: 'elsewhere' } } }], ['CONVERSION_INPUT_CHANGED', { conversion: { ...c, input: { ...c.input, buildDigest: sha256('x') } } }],
    ['CONVERSION_OF_ITSELF', { conversion: { ...c, input: { candidate: 'small', build: 'small-q4', buildDigest: d.buildDigest } } }], ['CONVERSION_OUTPUT_MISMATCH', { conversion: { ...c, outputFilesDigest: sha256('x') } }], ['CONVERSION_METHOD_MISMATCH', { conversion: { ...c, method: 'q8' } }],
    ['CONVERSION_NOT_REPRODUCED', { conversion: { ...c, reproducedBy: null } }], ['CONVERSION_SELF_REPRODUCED', { conversion: { ...c, reproducedBy: 'converter' } }],
    ['NOT_EVALUATED', { receipts: [] }], ['RECEIPT_FOR_ANOTHER_BUILD', { receipts: [{ ...r, buildDigest: sha256('x') }] }], ['RECEIPT_SELF_SCORED', { receipts: [{ ...r, scorer: 'runner' }] }], ['RECEIPT_EXPIRED', { receipts: [{ ...r, expiresAt: '2026-01-31T00:00:00.000Z' }] }],
    ['RECEIPT_DATE_INVALID', { receipts: [{ ...r, at: '2026-03-01T00:00:00.000Z' }] }], ['RECEIPT_FOR_ANOTHER_RUNTIME', { receipts: [{ ...r, platform: 'cuda' }] }], ['TERMS_ALLOW_NOTHING', { terms: { ...t, compatibleWith: [] } }], ['NEEDS_UNMEASURED', { needs: [] }], ['NEEDS_IMPLAUSIBLE', { needs: [{ ...n, memoryBytes: 1 }] }], ['NEEDS_FOR_ANOTHER_RUNTIME', { needs: [{ ...n, runtime: 'other' }] }],
  ];
  for (const [want, change] of cases) assert.deepEqual(problems(dossier(converted, change)), [want], want);
  assert.deepEqual(problems(dossier(original, { conversion })), ['CONVERSION_OF_AN_ORIGINAL']);
  const unread = { ...converted, license: checkedFact({ ...valueOf(converted.license)!, reviewedBy: null }) } as Build, second = fixtureCandidate({ builds: [original, unread] });
  assert.deepEqual(problems({ ...dossier(), buildDigest: buildDigest(second, unread), receipts: [{ ...r, buildDigest: buildDigest(second, unread) }], conversion: { ...c, input: { ...c.input, buildDigest: buildDigest(second, original) } } }, none, fixtureRegistry([second])), ['LICENSE_UNREVIEWED']);
  const loose = { ...converted, files: checkedFact(file('small.bin')), tokenizerSha256: unknownFact(), license: { status: 'published', value: valueOf(converted.license)!, source: 'made-up' } } as Build, other = fixtureCandidate({ builds: [original, loose] });
  assert.deepEqual(problems(dossier(converted, { buildDigest: buildDigest(other, loose) }), none, fixtureRegistry([other])).filter((p) => !p.startsWith('CONVERSION') && !p.startsWith('RECEIPT')), ['FILE_TYPE_UNEXPECTED', 'LICENSE_UNVERIFIED', 'TOKENIZER_UNKNOWN']);
});

test('a dossier is for one state of one registry entry', () => {
  for (const change of [{ revision: checkedFact('c'.repeat(40)) }, { tokenizerSha256: checkedFact(sha256('other')) }, { files: checkedFact(file('other.gguf')) }, { license: checkedFact({ name: 'Other', textSha256: sha256('text'), reviewedBy: 'counsel' }) }]) {
    assert.equal(code(() => assess(fixtureRegistry([fixtureCandidate({ builds: [original, { ...converted, ...change }] })]), dossier(), none, NOW)), 'DOSSIER_STALE');
  }
  assert.equal(code(() => assess(registry, { ...dossier(), build: 'nothing' }, none, NOW)), 'UNKNOWN_BUILD');
  assert.equal(code(() => assess({ ...registry }, dossier(), none, NOW)), 'INVALID_REGISTRY');
  assert.equal(code(() => assess(registry, dossier(), none, Number.NaN)), 'INVALID_REQUEST');
});

test('a withdrawal reaches everything made from it', () => {
  const direct: [Withdrawal['thing'], string, string][] = [
    ['candidate', 'small', 'CANDIDATE_WITHDRAWN'], ['build', 'small-q4', 'BUILD_WITHDRAWN'], ['file', sha256('small.gguf'), 'FILE_WITHDRAWN'], ['license-text', sha256('text'), 'LICENSE_WITHDRAWN'], ['converter', sha256('converter'), 'CONVERTER_WITHDRAWN'], ['reviewer', 'counsel', 'REVIEWER_WITHDRAWN'],
    ['reviewer', 'converter', 'MAKER_WITHDRAWN'], ['reviewer', 'converter', 'CONVERSION_PERSON_WITHDRAWN'], ['reviewer', 'second-person', 'CONVERSION_PERSON_WITHDRAWN'], ['reviewer', 'maker', 'PARENT_MAKER_WITHDRAWN'],
    ['reviewer', 'runner', 'EVALUATOR_WITHDRAWN'], ['reviewer', 'scorer', 'EVALUATOR_WITHDRAWN'], ['reviewer', 'runner', 'MEASURER_WITHDRAWN'],
    ['build', 'small-f16', 'PARENT_BUILD_WITHDRAWN'], ['file', sha256('small.safetensors'), 'PARENT_FILE_WITHDRAWN'],
  ];
  for (const [thing, ref, want] of direct) {
    const a = assess(registry, dossier(), withdraw(thing, ref), NOW);
    assert.equal(a.status, 'withdrawn', want);
    assert.ok(a.problems.includes(want), `${want}: ${a.problems.join()}`);
    assert.equal(a.withdrawalEpoch, 1);
  }
  // The original does not depend on what was made from it.
  assert.equal(assess(registry, dossier(original), withdraw('build', 'small-q4'), NOW).status, 'described');
  assert.deepEqual(problems(dossier(), withdraw('receipt', sha256('receipt'))), ['RECEIPT_WITHDRAWN']);

  // A conversion of a conversion, through the dossier of the one between.
  const last = fixtureBuild({ id: 'small-q2', quantization: 'q2', files: checkedFact(file('small-q2.gguf')) }), three = fixtureCandidate({ builds: [original, converted, last] }), all = fixtureRegistry([three]);
  const mine: Dossier = { ...dossier(last), conversion: { ...conversion, method: 'q2', outputFilesDigest: digestJson(valueOf(last.files)), input: { candidate: 'small', build: 'small-q4', buildDigest: buildDigest(three, converted) } } };
  assert.deepEqual(problems(mine, withdraw('build', 'small-f16'), all, [dossier()]), ['PARENT_BUILD_WITHDRAWN']);
  assert.deepEqual(problems(mine, none, all, [dossier(converted, { buildDigest: sha256('x') })]), ['PARENT_DOSSIER_STALE']);
  // Without the dossier of the one between, or with one that says nothing, nobody can know what it came from.
  assert.deepEqual(problems(mine, withdraw('build', 'small-f16'), all), ['PARENT_CONVERSION_UNDOCUMENTED']);
  assert.deepEqual(problems(mine, none, all), ['PARENT_CONVERSION_UNDOCUMENTED']);
  assert.deepEqual(problems(mine, none, all, [dossier(converted, { conversion: null })]), ['PARENT_CONVERSION_UNDOCUMENTED']);
  assert.deepEqual(problems(mine, none, all, [dossier(converted, { conversion: { ...conversion, reproducedBy: null } })]), ['PARENT_CONVERSION_NOT_REPRODUCED']);
  assert.deepEqual(problems(mine, none, all, [dossier()]), []);
  assert.deepEqual(problems(mine, none, all, [dossier(converted, { conversion: { ...conversion, input: { candidate: 'small', build: 'small-q2', buildDigest: mine.buildDigest } } })]), ['PARENT_CONVERSION_CYCLE']);
  // A second one could hide the first.
  assert.equal(code(() => assess(all, mine, none, NOW, [dossier(converted, { conversion: null }), dossier()])), 'INVALID_DOSSIER');
  // Two that name each other end.
  assert.deepEqual(withdrawnParts(all, 'small', 'small-q2', none, [mine, { ...dossier(), conversion: { ...conversion, input: mine.conversion!.input, } }]), []);
});

test('the router leaves out what was withdrawn', () => {
  const run = (w: Withdrawals | null) => route(registry, fixtureTask(), fixtureHost(), [fixtureResult(candidate, {}, converted)], w);
  assert.equal(run(none).outcome, 'routed');
  for (const w of [withdraw('build', 'small-q4'), withdraw('candidate', 'small'), withdraw('file', sha256('small.gguf')), withdraw('license-text', sha256('text')), withdraw('reviewer', 'counsel')]) {
    const d = run(w);
    assert.equal(d.outcome, 'abstain');
    assert.ok(d.rejected.find((r) => r.build === 'small-q4')!.codes[0]!.endsWith('_WITHDRAWN'));
  }
  assert.equal(code(() => run({ ...none, epoch: -1 })), 'INVALID_WITHDRAWALS');
});

test('a withdrawal empties the cache of whatever was made with a build it reaches, and of nothing else', () => {
  const last = fixtureBuild({ id: 'small-q2', quantization: 'q2', files: checkedFact(file('small-q2.gguf')) }), three = fixtureCandidate({ builds: [original, converted, last] });
  const apart = fixtureCandidate({ id: 'other', builds: [fixtureBuild({ id: 'other-f16', origin: 'original', madeBy: 'maker', repository: 'maker/other', format: 'safetensors', quantization: 'f16', files: checkedFact(file('other.safetensors')) })] });
  const all = fixtureRegistry([three, apart]), digest = (c: typeof three, b: Build) => buildDigest(c, b);
  const mine: Dossier = { ...dossier(last), conversion: { ...conversion, method: 'q2', outputFilesDigest: digestJson(valueOf(last.files)), input: { candidate: 'small', build: 'small-q4', buildDigest: digest(three, converted) } } };
  const dossiers = [mine, dossier()], [f16, q4, q2, other] = [digest(three, original), digest(three, converted), digest(three, last), digest(apart, apart.builds[0]!)];

  const engine = new PolicyEngine({ operators: [{ id: 'registrar', kind: 'service' }], clock: () => NOW, isolationAvailable: () => true }), cache = new DerivedCache<string>(engine), project = 'stage-one';
  engine.grant('registrar', { id: 'grant-one', principal: 'agent-one', project, purpose: 'retrieval', operations: ['source-read'], expiresAt: NOW + 3_600_000 });
  for (const d of [f16, q4, q2, other]) engine.registerAsset('registrar', { digest: d, project, origin: 'operator-upload', classification: ['internal'], synthetic: true, inspection: 'clean', rights: null });
  const may = (...assets: string[]): PolicyDecision => engine.decide({ principal: 'agent-one', project, purpose: 'retrieval', operation: 'source-read', destination: 'host-local', assets, instructionOrigin: 'operator' });
  const fill = () => { cache.put(may(q2), 'answer', 'made with q2'); cache.put(may(q2, other), 'summary', 'made of the answer', ['answer']); cache.put(may(other), 'apart', 'made with the other'); };

  fill();
  assert.deepEqual(withdrawnBuilds(all, none, dossiers), []);
  assert.deepEqual([cache.size, cache.get(may(q2), 'answer')], [3, 'made with q2']);
  // The file of the original is two conversions away from the build in use.
  const reached = withdrawnBuilds(all, withdraw('file', sha256('small.safetensors')), dossiers);
  assert.deepEqual(reached, [f16, q4, q2].sort());
  for (const d of reached) engine.withdrawAsset('registrar', project, d);
  assert.deepEqual([cache.size, may(q2).allow, cache.get(may(q2), 'answer'), cache.get(may(q2, other), 'summary'), cache.get(may(other), 'apart')], [1, false, null, null, 'made with the other']);

  // Only the middle one, and what came from it.
  assert.deepEqual(withdrawnBuilds(all, withdraw('build', 'small-q4'), dossiers), [q4, q2].sort());
  // Without dossiers nobody can say what the conversions came from, so any withdrawal reaches them.
  assert.deepEqual(withdrawnBuilds(all, withdraw('build', 'other-f16'), dossiers), [other]);
  assert.deepEqual(withdrawnBuilds(all, withdraw('build', 'other-f16')), [other, q4, q2].sort());
  assert.equal(code(() => withdrawnBuilds({ ...all }, none)), 'INVALID_REGISTRY');
});

test('a withdrawal cannot be taken back or left out', () => {
  const one = withdraw('build', 'small-q4'), more = { ...one, epoch: 2, entries: [...one.entries, { ...one.entries[0]!, ref: 'small-f16' }] };
  assert.equal(nextWithdrawals(one, more).entries.length, 2);
  for (const bad of [none, { ...more, epoch: 1 }, { ...more, epoch: 3 }, { ...more, entries: more.entries.slice(1) }, { ...more, entries: [{ ...more.entries[0]!, reason: 'superseded' }, more.entries[1]!] }]) assert.equal(code(() => nextWithdrawals(one, bad)), 'WITHDRAWALS_ROLLED_BACK');
  for (const bad of [withdraw('file', 'not-a-digest'), { ...one, entries: [{ ...one.entries[0]!, at: '2026-02-31T00:00:00.000Z' }] }, { ...one, extra: 1 }, null]) assert.equal(code(() => readWithdrawals(bad)), 'INVALID_WITHDRAWALS');
});

test('each other type of artifact is refused, by name and with a reason', () => {
  for (const t of DESCRIBED_ARTIFACTS) assert.deepEqual(artifactType(t), { status: 'described-only', authorizes: false });
  for (const [t, reason] of Object.entries(UNSUPPORTED_ARTIFACTS)) assert.deepEqual(artifactType(t), { status: 'refused', authorizes: false, code: 'ARTIFACT_UNSUPPORTED', reason });
  for (const t of ['', 'constructor', 'GGUF', 'something-new', null, 7, { type: 'gguf' }]) { const a = artifactType(t); assert.deepEqual([a.status, 'code' in a && a.code, a.authorizes], ['refused', 'ARTIFACT_UNKNOWN', false]); }
  // The registry takes none of them as a format.
  for (const format of Object.keys(UNSUPPORTED_ARTIFACTS)) assert.equal(code(() => fixtureRegistry([fixtureCandidate({ builds: [fixtureBuild({ format: format as 'gguf' })] })])), 'INVALID_REGISTRY', format);
});

test('the real registry cannot be passed off as made up', () => {
  const real = structuredClone(loadRegistry().registry) as { kind: string };
  real.kind = 'synthetic';
  assert.equal(code(() => sealRegistry(real)), 'INVALID_REGISTRY');
});
