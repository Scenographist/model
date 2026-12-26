import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { checkSchema } from '../../src/core/json-schema.ts';
import { digestJson, sha256 } from '../../src/core/digest.ts';
import { Refusal } from '../../src/core/refusal.ts';
import { deniedTargets } from '../../src/net/guard.ts';
import { type Candidate, type Fact, GENERATOR_KINDS, loadRegistry, REGISTRY_JSON_SCHEMA, ROLES, sealRegistry, valueOf, weightBytes } from '../../src/models/registry.ts';
import { probeTask, type RoleResult, route, wilsonLower } from '../../src/models/router.ts';
import { checkedFact, fixtureBuild, fixtureCandidate, fixtureHost, fixtureRegistry, fixtureResult, fixtureTask, unknownFact } from '../../src/testing/synthetic-models.ts';

const GIB = 2 ** 30;
const published = <T>(value: T): Fact<T> => ({ status: 'published', value, source: 'made-up' });
const code = (run: () => unknown): string => { try { run(); return 'OK'; } catch (e) { assert.ok(e instanceof Refusal, String(e)); return e.code; } };
/** The codes that keep one candidate out, with everything else in order. */
function codes(candidate: Candidate, { task = {}, host = {}, results }: { task?: object; host?: object; results?: RoleResult[] } = {}): readonly string[] {
  const d = route(fixtureRegistry([candidate]), fixtureTask(task), fixtureHost(host), results ?? [fixtureResult(candidate)]);
  assert.equal(d.outcome, d.rejected.length ? 'abstain' : 'routed');
  return d.rejected[0]?.codes ?? [];
}

test('the published schema is the one the code checks, and it is closed', () => {
  assert.doesNotThrow(() => checkSchema(REGISTRY_JSON_SCHEMA));
  assert.deepEqual(JSON.parse(readFileSync(new URL('../../contracts/model-candidate/registry.v1.schema.json', import.meta.url), 'utf8')), REGISTRY_JSON_SCHEMA);
});

test('the real registry names every requested candidate and routes nothing', () => {
  const sealed = loadRegistry();
  const { registry } = sealed;
  assert.equal(registry.kind, 'real');
  assert.deepEqual(registry.candidates.map((c) => c.id).sort(), [
    'DeepSeek-V4-Flash', 'Qwen3-Coder-30B-A3B-Instruct', 'Qwen3-Coder-Next', 'Qwen3-Embedding-0.6B', 'Qwen3-Reranker-0.6B', 'Qwen3-VL-8B-Instruct', 'Qwen3.5-9B', 'Qwen3.6-35B-A3B', 'Qwen3.8-27B',
  ]);
  for (const c of registry.candidates) {
    assert.deepEqual([c.admission, c.permittedUses], [{ status: 'pending', generation: null }, []], c.id);
    assert.ok(!JSON.stringify(c).includes('"verified"'), 'nobody has downloaded or checked a file');
    assert.ok(c.builds.some((b) => b.origin === 'original' && b.repository === `${c.publisher}/${c.id}` && b.revision.status === 'published'), c.id);
    assert.equal(valueOf(c.architecture) === 'moe', valueOf(c.activeParameters)! < valueOf(c.totalParameters)!, c.id);
    for (const b of c.builds) assert.equal(valueOf(b.license)?.reviewedBy, null, b.id);
  }
  for (const role of ROLES) {
    const d = route(sealed, probeTask(role), { platform: 'cuda', runtime: 'llama-server', memoryBytes: 1024 * GIB });
    assert.equal(d.outcome, 'abstain', role);
    assert.ok(registry.roles[role].length, `${role} has a shortlist`);
    assert.ok(d.rejected.length >= registry.roles[role].length && d.rejected.every((r) => r.codes.includes('REAL_ROUTING_DISABLED') && r.codes.includes('ADMISSION_PENDING')), role);
  }
  const forged = structuredClone(registry) as unknown as { candidates: { admission: unknown }[] };
  forged.candidates[0]!.admission = { status: 'approved', generation: 'gen-1' };
  assert.equal(code(() => sealRegistry(forged)), 'INVALID_REGISTRY');
});

test('a sealed registry cannot be changed, and an unsealed one is not used', () => {
  const sealed = loadRegistry();
  assert.throws(() => { (sealed.registry as { kind: string }).kind = 'synthetic'; }, TypeError);
  assert.throws(() => { (sealed.registry.candidates[0]!.admission as { status: string }).status = 'approved'; }, TypeError);
  assert.equal(code(() => route({ ...sealed, registry: { ...sealed.registry, kind: 'synthetic' } }, fixtureTask(), fixtureHost())), 'INVALID_REGISTRY');
  const given = structuredClone(fixtureRegistry().registry) as unknown as { candidates: { id: string }[] };
  const own = sealRegistry(given);
  given.candidates[0]!.id = 'changed';
  assert.equal(own.registry.candidates[0]!.id, 'small', 'the caller keeps no handle on it');
  assert.equal(own.digest, digestJson(own.registry));
});

test('one sound candidate is routed, and each missing thing alone stops it', () => {
  const c = fixtureCandidate();
  assert.deepEqual(codes(c), []);
  const build = (o: object) => fixtureCandidate({ builds: [fixtureBuild(o)] });
  const cases: [string, readonly string[]][] = [
    ['ADMISSION_PENDING', codes(fixtureCandidate({ admission: { status: 'pending', generation: null } }))],
    ['SUPERSEDED', codes(fixtureCandidate({ status: 'historical' }))],
    ['USE_NOT_PERMITTED', codes(c, { task: { data: 'private' } })],
    ['CONTEXT_EXCEEDED', codes(c, { task: { contextTokens: 8193 } })],
    ['CONTEXT_UNKNOWN', codes(fixtureCandidate({ contextTokens: unknownFact() }))],
    ['TOOL_PARSER_UNKNOWN', codes(fixtureCandidate({ toolCallParser: unknownFact() }))],
    ['WRONG_KIND', codes(fixtureCandidate({ kind: 'embedding' }))],
    ['REVISION_UNKNOWN', codes(build({ revision: unknownFact() }))],
    ['FILES_UNVERIFIED', codes(build({ files: { status: 'published', value: valueOf(fixtureBuild().files)!, source: 'made-up' } }))],
    ['TOKENIZER_UNVERIFIED', codes(build({ tokenizerSha256: unknownFact() }))],
    ['CHAT_TEMPLATE_UNVERIFIED', codes(build({ chatTemplateSha256: unknownFact() }))],
    ['LICENSE_MISSING', codes(build({ license: unknownFact('the converter states none') }))],
    ['LICENSE_UNREVIEWED', codes(build({ license: checkedFact({ name: 'Apache-2.0', textSha256: sha256('text'), reviewedBy: null }) }))],
    ['LICENSE_UNREVIEWED', codes(build({ license: checkedFact({ name: 'Apache-2.0', textSha256: null, reviewedBy: 'counsel' }) }))],
    ['RUNTIME_UNKNOWN', codes(build({ runtimes: unknownFact() }))],
    ['RUNTIME_UNSUPPORTED', codes(c, { host: { platform: 'cuda' }, results: [fixtureResult(c, { platform: 'cuda' })] })],
    ['LICENSE_UNREVIEWED', codes(build({ license: published({ name: 'Fixture-1.0', textSha256: sha256('text'), reviewedBy: 'counsel' }) }))],
    ['RUNTIME_UNVERIFIED', codes(build({ runtimes: published(valueOf(fixtureBuild().runtimes)!) }))],
    ['RUNTIME_UNSUPPORTED', codes(c, { host: { runtime: 'another' }, results: [fixtureResult(c, { runtime: 'another' })] })],
    ['MEMORY_UNVERIFIED', codes(build({ memoryBytes: published(3 * GIB) }))],
    ['MEMORY_IMPLAUSIBLE', codes(build({ files: checkedFact([{ name: 'a', bytes: 3 * GIB + 1, sha256: sha256('a') }]) }))],
    ['TOKENIZER_UNVERIFIED', codes(build({ tokenizerSha256: published(sha256('tokenizer')) }))],
    ['CHAT_TEMPLATE_UNVERIFIED', codes(build({ chatTemplateSha256: published(sha256('template')) }))],
    ['SIZE_UNKNOWN', codes(build({ bitsPerWeight: unknownFact() }))],
    ['SIZE_UNKNOWN', codes(fixtureCandidate({ totalParameters: unknownFact() }))],
    ['MODALITY_UNKNOWN', codes(fixtureCandidate({ modalities: unknownFact() }))],
    ['USE_NOT_PERMITTED', codes(fixtureCandidate({ permittedUses: [{ role: 'long-context', data: 'public', decidedBy: 'owner' }] }))],
    ['MEMORY_UNKNOWN', codes(build({ memoryBytes: unknownFact() }))],
    ['HOST_MEMORY_UNKNOWN', codes(c, { host: { memoryBytes: null } })],
    ['INSUFFICIENT_MEMORY', codes(c, { host: { memoryBytes: 3.5 * GIB } })], // 80% of it is under 3 GiB
    ['NO_BUILD', codes(fixtureCandidate({ builds: [] }), { results: [] })],
  ];
  for (const [want, got] of cases) assert.deepEqual(got, [want]);
  assert.deepEqual(codes(fixtureCandidate({ toolCallParser: unknownFact() }), { task: { needsTools: false } }), []);
  assert.deepEqual(codes(c, { host: { memoryBytes: Math.ceil((3 * GIB) / 0.8) } }), [], 'the reserve is a fifth');
  assert.deepEqual(codes(c, { host: { memoryBytes: Math.floor((3 * GIB) / 0.8) - 1 } }), ['INSUFFICIENT_MEMORY']);
  for (const [role, kind] of [['embedding', 'embedding'], ['reranking', 'reranker']] as const) {
    const other = fixtureCandidate({ kind, permittedUses: [{ role, data: 'public', decidedBy: 'owner' }] });
    assert.deepEqual(codes(other, { task: { role }, results: [fixtureResult(other, { role })] }), []);
    const chat = fixtureCandidate({ permittedUses: [{ role, data: 'public', decidedBy: 'owner' }] });
    assert.deepEqual(codes(chat, { task: { role }, results: [fixtureResult(chat, { role })] }), ['WRONG_KIND']);
  }
});

test('a model that makes images, video, 3D, sound or speech can be recorded, and never routed', () => {
  assert.deepEqual([...GENERATOR_KINDS], ['image', 'video', '3d', 'upscaler', 'audio', 'speech']);
  for (const kind of GENERATOR_KINDS) {
    const c = fixtureCandidate({ kind, admission: { status: 'pending', generation: null }, builds: [fixtureBuild({ license: unknownFact('the licence source is to be read by a person') })] });
    // Even with a perfect result under a role that somebody allowed it for.
    for (const role of ROLES) {
      const allowed = { ...c, permittedUses: [{ role, data: 'public' as const, decidedBy: 'owner' }] };
      const decision = route(fixtureRegistry([allowed]), fixtureTask({ role }), fixtureHost(), [fixtureResult(allowed, { role })]);
      assert.equal(decision.outcome, 'abstain');
      assert.ok(decision.rejected.every((r) => r.codes.includes('GENERATOR_NOT_ADMITTED') && r.codes.includes('ADMISSION_PENDING')), `${kind} ${role}`);
    }
    assert.equal(code(() => fixtureRegistry([{ ...c, admission: { status: 'approved', generation: 'gen-1' } }])), 'INVALID_REGISTRY', 'nothing can approve one, not even a fixture');
  }
  assert.equal(code(() => fixtureRegistry([fixtureCandidate({ kind: 'music' as never })])), 'INVALID_REGISTRY');
});

test('a sparse model is sized by all its parameters, not the active ones', () => {
  const sparse = (memoryBytes: number) => fixtureCandidate({
    architecture: checkedFact('moe'), totalParameters: checkedFact(30e9), activeParameters: checkedFact(3e9),
    builds: [fixtureBuild({ files: checkedFact([{ name: 'a', bytes: 15e9, sha256: sha256('a') }]), memoryBytes: checkedFact(memoryBytes) })],
  });
  assert.equal(weightBytes(30e9, 4), 15e9);
  assert.deepEqual(codes(sparse(weightBytes(3e9, 4))), ['MEMORY_IMPLAUSIBLE']);
  assert.deepEqual(codes(sparse(17e9)), ['INSUFFICIENT_MEMORY']);
  assert.deepEqual(codes(sparse(17e9), { host: { memoryBytes: 32e9 } }), []);
  assert.equal(code(() => fixtureRegistry([fixtureCandidate({ activeParameters: checkedFact(5e9) })])), 'INVALID_REGISTRY');
  assert.equal(code(() => fixtureRegistry([fixtureCandidate({ activeParameters: checkedFact(3e9) })])), 'INVALID_REGISTRY', 'a dense model uses all of them');
});

test('a vision task needs image input from the model and from the runtime, and an unchanged processor', () => {
  const processor = checkedFact(sha256('processor'));
  const vision = (runtime: readonly ('text' | 'image')[], own: Fact<string> = processor, model: readonly ('text' | 'image')[] = ['text', 'image']) => fixtureCandidate({
    modalities: checkedFact(model), processorSha256: processor, permittedUses: [{ role: 'visual-reasoning', data: 'public', decidedBy: 'owner' }],
    builds: [fixtureBuild({ processorSha256: own, runtimes: checkedFact([{ name: 'fixture-runtime', platform: 'metal', modalities: runtime }]) })],
  });
  const run = (c: Candidate) => codes(c, { task: { role: 'visual-reasoning', input: ['text', 'image'] }, results: [fixtureResult(c, { role: 'visual-reasoning' })] });
  assert.deepEqual(run(vision(['text', 'image'])), []);
  assert.deepEqual(run(vision(['text'])), ['RUNTIME_MODALITY_UNSUPPORTED']);
  assert.deepEqual(run(vision(['text', 'image'], checkedFact(sha256('another')))), ['PROCESSOR_CHANGED']);
  assert.deepEqual(run(vision(['text', 'image'], unknownFact())), ['PROCESSOR_UNKNOWN']);
  assert.deepEqual(run(vision(['text', 'image'], published(sha256('processor')))), ['PROCESSOR_UNVERIFIED']);
  assert.deepEqual(run({ ...vision(['text', 'image']), processorSha256: unknownFact() }), ['PROCESSOR_UNKNOWN']);
  assert.deepEqual(run(vision(['text', 'image'], processor, ['text'])), ['MODALITY_UNSUPPORTED']);
  assert.equal(code(() => fixtureRegistry([fixtureCandidate({ modalities: checkedFact(['text', 'image']) })])), 'INVALID_REGISTRY', 'image input without a processor');
});

test('only an independent, sealed, sufficient result on this exact build counts', () => {
  const c = fixtureCandidate();
  const r = (o: Partial<RoleResult>) => codes(c, { results: [fixtureResult(c, o)] });
  assert.deepEqual(codes(c, { results: [] }), ['NOT_EVALUATED']);
  assert.deepEqual(r({ origin: 'published-benchmark', result: { passes: 1000, trials: 1000 }, baseline: { name: 'b', passes: 0, trials: 1000 } }), ['PUBLISHED_SCORE_ONLY']);
  assert.deepEqual(r({ role: 'long-context' }), ['NOT_EVALUATED']);
  assert.deepEqual(r({ buildDigest: 'a'.repeat(64) }), ['NOT_EVALUATED']);
  assert.deepEqual(r({ scorer: 'runner' }), ['SELF_SCORED']);
  for (const elsewhere of [{ platform: 'cpu' }, { runtime: 'another' }, { taskClass: 'routine' }] as const) assert.deepEqual(r(elsewhere), ['NOT_EVALUATED_HERE']);
  assert.deepEqual(r({ secondsPerTask: 61 }), ['OVER_BUDGET']);
  for (const [taskClass, passes, want] of [['routine', 45, []], ['routine', 44, ['BELOW_BAR']], ['cross-file', 42, []], ['ci', 42, ['BELOW_BAR']], ['security', 49, ['BELOW_BAR']], ['security', 50, []]] as const) {
    assert.deepEqual(codes(c, { task: { taskClass }, results: [fixtureResult(c, { taskClass, result: { passes, trials: 50 } })] }), want, `${taskClass} ${passes}`);
  }
  // 0.8 of 20 trials meets the class bar, and its lower bound of 0.58 is still too low.
  assert.deepEqual(r({ result: { passes: 16, trials: 20 }, baseline: { name: 'b', passes: 1, trials: 20 } }), ['BELOW_BAR']);
  assert.deepEqual(r({ result: { passes: 20, trials: 20 }, baseline: { name: 'b', passes: 1, trials: 20 } }), []);
  const given = fixtureResult(c, { stronger: { name: 's', passes: 50, trials: 50 } });
  const d = route(fixtureRegistry([c]), fixtureTask(), fixtureHost(), [given]);
  assert.ok(d.outcome === 'routed');
  const { suiteDigest, result, baseline, stronger, runner, scorer } = given;
  assert.deepEqual(d.evidence, { resultDigest: digestJson(given), suiteDigest, result, baseline, stronger, runner, scorer }, 'both comparisons are on record');
  assert.equal(d.hostDigest, digestJson(fixtureHost()));
  assert.deepEqual(r({ result: { passes: 19, trials: 19 }, baseline: { name: 'b', passes: 1, trials: 19 } }), ['TOO_FEW_TRIALS']);
  assert.deepEqual(r({ result: { passes: 40, trials: 50 } }), ['BELOW_BAR']);
  assert.deepEqual(r({ baseline: { name: 'b', passes: 48, trials: 50 } }), ['NO_BETTER_THAN_BASELINE']);
  assert.deepEqual(r({ baseline: { name: 'b', passes: 1, trials: 10 } }), ['COMPARISON_UNMATCHED']);
  assert.deepEqual(r({ stronger: { name: 's', passes: 10, trials: 10 } }), ['COMPARISON_UNMATCHED']);
  assert.deepEqual(r({ stronger: { name: 's', passes: 50, trials: 50 } }), [], 'a stronger model is recorded, not required to lose');
  assert.deepEqual(codes(c, { results: [fixtureResult(c), fixtureResult(c, { result: { passes: 50, trials: 50 } })] }), ['CONFLICTING_RESULTS']);
  const changed = fixtureCandidate({ builds: [fixtureBuild({ tokenizerSha256: checkedFact(sha256('new tokenizer')) })] });
  assert.deepEqual(codes(changed, { results: [fixtureResult(c)] }), ['NOT_EVALUATED'], 'any change to a build needs a new result');
  assert.equal(code(() => r({ result: { passes: 51, trials: 50 } })), 'INVALID_REQUEST');
  assert.equal(wilsonLower({ passes: 0, trials: 0 }), 0);
  assert.ok(Math.abs(wilsonLower({ passes: 20, trials: 20 }) - 0.8389) < 1e-4);
});

test('the smallest qualifying model wins, and a tie is not broken by guessing', () => {
  const sized = (id: string, bytes: number) => fixtureCandidate({ id, builds: [fixtureBuild({ id: `${id}-q4`, memoryBytes: checkedFact(bytes) })] });
  const pick = (a: Candidate, b: Candidate, ra: Partial<RoleResult> = {}, rb: Partial<RoleResult> = {}) => {
    const d = route(fixtureRegistry([a, b]), fixtureTask(), fixtureHost(), [fixtureResult(a, ra), fixtureResult(b, rb)]);
    return d.outcome === 'routed' ? d.candidate : d.reason;
  };
  const best = { result: { passes: 50, trials: 50 } };
  const worse = { result: { passes: 45, trials: 50 } };
  assert.equal(pick(sized('big', 5 * GIB), sized('tiny', 3 * GIB), best, worse), 'tiny');
  assert.equal(pick(sized('one', 3 * GIB), sized('two', 3 * GIB)), 'UNRESOLVED_TIE');
  assert.equal(pick(sized('one', 3 * GIB), sized('two', 3 * GIB), worse, best), 'two');
  const of = (passes: number, trials: number) => ({ result: { passes, trials }, baseline: { name: 'b', passes: 1, trials } });
  const gap = (a: number, b: number) => wilsonLower({ passes: a, trials: 1000 }) - wilsonLower({ passes: b, trials: 1000 });
  assert.ok(gap(900, 883) < 0.02 && gap(900, 875) > 0.02);
  assert.equal(pick(sized('one', 3 * GIB), sized('two', 3 * GIB), of(900, 1000), of(883, 1000)), 'UNRESOLVED_TIE');
  assert.equal(pick(sized('one', 3 * GIB), sized('two', 3 * GIB), of(900, 1000), of(875, 1000)), 'one');
  assert.equal(pick(sized('one', 3 * GIB), sized('two', 4 * GIB), {}, { suiteDigest: sha256('other suite') }), 'DIFFERENT_SUITES');
});

test('hosted inference is never an answer, whatever has been approved', () => {
  const c = fixtureCandidate({ permittedUses: [{ role: 'hosted-comparison', data: 'public', decidedBy: 'owner' }] });
  assert.deepEqual(codes(c, { task: { role: 'hosted-comparison' }, results: [fixtureResult(c, { role: 'hosted-comparison' })] }), ['HOSTED_DISABLED']);
});

test('malformed or contradictory documents are refused', () => {
  const c = fixtureCandidate();
  const bad: Candidate[][] = [
    [c, c], [fixtureCandidate({ totalParameters: { status: 'published', value: 4e9, source: 'unlisted' } })], [fixtureCandidate({ admission: { status: 'approved', generation: null } })],
    [fixtureCandidate({ builds: [fixtureBuild(), fixtureBuild()] })], [fixtureCandidate({ builds: [fixtureBuild({ origin: 'original' })] })], [{ ...c, benchmark: 99 } as Candidate],
    [fixtureCandidate({ builds: [fixtureBuild({ processorSha256: checkedFact(sha256('p')) })] })], [fixtureCandidate({ builds: [fixtureBuild({ license: unknownFact('') })] })],
    [fixtureCandidate({ builds: [fixtureBuild({ files: checkedFact([{ name: 'a', bytes: 3, sha256: sha256('a') }]) })] })],
    [fixtureCandidate({ builds: [fixtureBuild({ files: checkedFact([1, 2].map(() => ({ name: 'a', bytes: 2 * GIB, sha256: sha256('a') }))) })] })],
    [fixtureCandidate({ builds: [fixtureBuild({ runtimes: checkedFact([['text', 'image'], ['text']].map((modalities) => ({ name: 'fixture-runtime', platform: 'metal', modalities: modalities as ['text'] }))) })] })],
    [fixtureCandidate({ builds: [fixtureBuild({ revision: { status: 'published', value: 'a'.repeat(40), source: 'unlisted' } })] })],
    [fixtureCandidate({ architecture: checkedFact('moe'), activeParameters: checkedFact(5e9) })],
  ];
  for (const [i, candidates] of bad.entries()) assert.equal(code(() => fixtureRegistry(candidates)), 'INVALID_REGISTRY', `case ${i}`);
  const page = { id: 'made-up', url: 'https://example.invalid/', readOn: '2026-01-01', sha256: sha256('page') };
  assert.equal(code(() => fixtureRegistry([c], { sources: [page, page] })), 'INVALID_REGISTRY');
  assert.equal(code(() => fixtureRegistry([c], { roles: { ...fixtureRegistry().registry.roles, code: ['missing'] } })), 'INVALID_REGISTRY');
  const sealed = fixtureRegistry([]);
  assert.equal(route(sealed, fixtureTask(), fixtureHost()).outcome, 'abstain');
  for (const [task, host] of [[{ ...fixtureTask(), allowHosted: true }, fixtureHost()], [fixtureTask(), { ...fixtureHost(), url: 'https://example.invalid' }], [null, null]]) assert.equal(code(() => route(sealed, task, host)), 'INVALID_REQUEST');
});

test('the CLI resolves every role and opens no connection', async () => {
  const run = async (argv: string[]) => { let text = ''; const exit = await main(argv, { print: (t) => { text = t; }, env: {} }); return { exit, result: JSON.parse(text) }; };
  const real = await run(['models', '--offline']);
  assert.deepEqual([real.exit, real.result.fixture, real.result.data.roles.map((r: { outcome: string }) => r.outcome)], [0, false, ROLES.map(() => 'abstain')]);
  const fixture = await run(['models', '--offline', '--fixture']);
  assert.deepEqual([fixture.exit, fixture.result.data.routed.outcome, fixture.result.data.abstained.outcome], [0, 'routed', 'abstain']);
  assert.equal((await run(['models'])).result.code, 'OFFLINE_REQUIRED');
  assert.deepEqual(deniedTargets(), []);
});
