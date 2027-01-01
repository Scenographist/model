import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalJson, digestOf, sha256 } from '../../src/research/canonical.ts';
import { claimCandidates, encodeProjection, project, ProjectionGate, projectionSummary, USES, type Candidate, type ProjectOptions, type UseRecord } from '../../src/research/projection.ts';
import { policyFrom } from '../../src/research/authority.ts';
import { PolicyEngine } from '../../src/policy/index.ts';
import { reconcile } from '../../src/research/reconcile.ts';
import { chunk, subjectOf } from '../../src/retrieval/corpus.ts';
import { COLUMNS, manifest, reader, syntheticRow, table, tsv, wave07, zip } from './fixtures.ts';

const allowAll = { decide: () => ({ allow: true, reason: 'ok' }) }, NOW = 1_000, LATER = 9_000;
const code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;
const crosswalk = (specs: Parameters<typeof manifest>[0], unions: unknown[] = []) => reconcile(manifest(specs, unions), { policy: allowAll, principal: 'p', now: NOW, read: reader(Object.fromEntries(specs.map((s) => [(s.over?.path as string | undefined) ?? `${s.id}.tsv`, s.bytes]))) });
const spec = (id: string, bytes: Buffer, over: Record<string, unknown> = {}) => ({ id, bytes, over: { path: `${id}.tsv`, ...over } });

/** Everything is granted, until a test takes something away. */
function options(over: Partial<ProjectOptions> = {}): ProjectOptions & { epoch: number } {
  const o = { epoch: 4, project: 'synthetic', principal: 'p', use: 'embed', fixture: true, policy: allowAll, clock: () => NOW,
    records: (): UseRecord | null => ({ uses: ['cite', 'index', 'embed', 'evaluate', 'train', 'export'], expiresAt: LATER }), ...over } as ProjectOptions & { epoch: number; admission: unknown };
  o.admission ??= { epoch: () => o.epoch, check: () => ({ granted: true, epoch: o.epoch, reason: 'ok' }) };
  return o;
}
const claims = (report = crosswalk([spec('a', table(['SYN-RES-001', 'SYN-RES-002', 'SYN-RES-003']))])) => claimCandidates(report, { domain: 'research', classification: ['public'] });

test('the Wave 07 shape gives one outcome for each of its 162 entries, and the same bytes twice', () => {
  const { files, manifest: m } = wave07(), report = reconcile(m, { policy: allowAll, principal: 'p', now: NOW, read: reader(files) });
  const a = project(claims(report), options()), b = project([...claims(report)].reverse(), options());
  assert.deepEqual([a.outcomes.length, a.projection.items.length, projectionSummary(a.outcomes)], [162, 162, [{ projected: 162 }]]);
  assert.deepEqual(encodeProjection(a.projection), encodeProjection(b.projection));
  assert.ok(a.projection.items.every((i) => i.verification === 'unverified' && i.sources.length === 1 && i.locator.startLine !== null));
});

test('two populations keep two counts', () => {
  const report = crosswalk([spec('a', table(['SYN-RES-001', 'SYN-RES-002'])), spec('b', table(['SYN-RES-001']), { population: 'register' })]);
  assert.deepEqual(projectionSummary(project(claims(report), options()).outcomes), [{ projected: 1 }, { projected: 2 }]);
});

test('each missing right has its own outcome and leaves nothing in the bytes', () => {
  const one = claims()[0]!, text = one.chunk.text;
  const cases: [string, Partial<ProjectOptions>, Candidate?][] = [
    ['source-not-allowed', { policy: { decide: () => ({ allow: false, reason: 'no' }) } }], ['source-not-allowed', { policy: { decide: () => { throw new Error(); } } }], ['source-not-allowed', {}, { ...one, sources: [] }],
    ['not-admitted', { admission: { epoch: () => 4, check: () => ({ granted: false, epoch: 4, reason: 'no' }) } }], ['not-admitted', { admission: { epoch: () => 4, check: () => ({ granted: true, epoch: 3, reason: 'old' }) } }],
    ['rights-unknown', { records: () => null }], ['use-not-granted', { records: () => ({ uses: ['cite', 'index'], expiresAt: LATER }) }],
    ['rights-expired', { records: () => ({ uses: ['embed'], expiresAt: NOW }) }], ['rights-expired', { records: () => ({ uses: ['embed'], expiresAt: NaN }) }],
    ['other-project', { project: 'another' }], ['altered', {}, { ...one, chunk: { ...one.chunk, text: 'Something else' } }],
  ];
  for (const [outcome, over, candidate = one] of cases) {
    const r = project([candidate], options(over));
    assert.deepEqual([r.outcomes[0]!.outcome, r.projection.items.length, encodeProjection(r.projection).includes(text)], [outcome, 0, false]);
  }
  const { id: _, textDigest: __, ...fields } = one.chunk, unlicensed = { ...one, chunk: chunk({ ...fields, license: null }) };
  assert.deepEqual([project([unlicensed], options()).outcomes[0]!.outcome, project([unlicensed], options({ use: 'cite' })).outcomes[0]!.outcome], ['license-unknown', 'projected']);
});

test('training, export and an invented use have no way out, whatever was recorded', () => {
  for (const use of ['train', 'export', 'constructor', '']) {
    let asked = 0;
    const count = { decide: () => { asked++; return { allow: true, reason: 'ok' }; } };
    assert.throws(() => project(claims(), options({ use: use as 'train', policy: count })), code('use-not-served'));
    assert.equal(asked, 0);
  }
  assert.equal(USES.length, 6);
});

test('a refused, hostile or broken file reaches no worker', () => {
  const good = table(['SYN-RES-001']), bomb = zip({ 'a.tsv': [Buffer.alloc(1024 * 1024), { claimedSize: 100 }] }), cases: [string, Buffer, Record<string, unknown>][] = [
    ['bomb', bomb, { path: 'x.zip', member: 'a.tsv' }], ['traversal', zip({ '../a.tsv': good }), { path: 'x.zip', member: 'a.tsv' }], ['link', zip({ 'a.tsv': [good, { mode: 0o120777 }] }), { path: 'x.zip', member: 'a.tsv' }],
    ['ragged', Buffer.from('Entry ID\tClaim\nA\tb\tc\td\n'), {}], ['binary', Buffer.from([0, 159, 146, 150]), {}],
  ];
  for (const [name, bytes, over] of cases) {
    const report = crosswalk([spec('a', bytes, over)]);
    assert.notEqual(report.complete && report.catalogue.length > 0, true, name);
    let sent = 0;
    const o = options(), gate = new ProjectionGate({ admission: o.admission, clock: () => NOW, drop() {} });
    assert.equal(gate.send(project(claims(report), o).projection, () => { sent++; }), null, name);
    assert.equal(sent, 0, name);
  }
});

test('a withdrawal during the work makes all of it void', () => {
  const o = options();
  let left = 2;
  assert.throws(() => project(claims(), { ...o, records: () => { if (--left === 0) o.epoch++; return { uses: ['embed'], expiresAt: LATER }; } }), code('access-withdrawn'));
  left = 1;
  assert.throws(() => project(claims(), { ...options(), records: () => { left = 0; return { uses: ['embed'], expiresAt: LATER }; }, policy: { decide: () => ({ allow: left === 1, reason: '' }) } }), code('access-withdrawn'));
});

test('a same-epoch admission change stops dispatch and invalidates results already in use', () => {
  const [a, b] = claims();
  const denied = new Set<string>(), admission = {
    epoch: () => 4,
    check: ({ subjectDigest }: { subjectDigest: string }) => ({ granted: !denied.has(subjectDigest), epoch: 4, reason: 'checked' }),
  };
  const o = options({ admission }), drops: string[] = [];
  const gate = new ProjectionGate({ admission, clock: () => NOW, drop: (p) => drops.push(p.digest) });
  const both = project([a!, b!], o).projection, independent = project([b!], o).projection, pending = project([a!], o).projection;
  assert.equal(gate.send(both, () => 'sent'), 'sent');
  assert.equal(gate.send(independent, () => 'sent'), 'sent');
  denied.add(subjectOf(a!.chunk));
  assert.throws(() => gate.send(pending, () => assert.fail('dispatched after admission ended')), code('access-withdrawn'));
  assert.deepEqual([gate.live(both.digest), gate.live(independent.digest), drops], [false, true, [both.digest]]);
  assert.throws(() => gate.send(both, () => assert.fail('dispatched a withdrawn projection')), code('access-withdrawn'));
  denied.clear();
  assert.throws(() => gate.send(both, () => assert.fail('dispatched an invalidated projection')), code('access-withdrawn'));
});

test('a projection retains any input source even when the caller edits its candidate', () => {
  const [claim] = claims(), sources = [...claim!.sources], original = sources[0]!, blocked = new Set<string>();
  const policy = { decide: ({ subject }: { subject: string }) => ({ allow: !blocked.has(subject), reason: 'checked' }) };
  const o = options({ policy }), gate = new ProjectionGate({ admission: o.admission, clock: () => NOW, drop() {} });
  const { projection } = project([{ ...claim!, sources }], o);
  gate.send(projection, () => {});
  sources[0] = sha256('unrelated source');
  blocked.add(original);
  assert.deepEqual(projection.items[0]?.sources, [original]);
  assert.equal(gate.live(projection.digest), false);
});

test('a projection dies with its epoch, its time, its project or any file that had a part in it', () => {
  const correction = tsv(['Entry ID', 'Field', 'From', 'To'], [['SYN-RES-001', 'claim', 'Claim of SYN-RES-001', 'Corrected claim']]);
  const report = crosswalk([spec('a', table(['SYN-RES-001', 'SYN-RES-002'])), spec('c', correction, { role: 'correction', population: 'corrections', columns: { id: 'Entry ID', field: 'Field', from: 'From', to: 'To' } })]);
  const list = claims(report), first = list.find((c) => c.chunk.keys[0] === 'SYN-RES-001')!, second = list.find((c) => c.chunk.keys[0] === 'SYN-RES-002')!;
  assert.deepEqual([first.sources.length, second.sources.length], [2, 1], 'the correction is a source of what it corrects');
  const project_ = 'synthetic', fix = sha256(correction);
  const events: [string, (o: { epoch: number; now: number }, gate: ProjectionGate) => void, boolean][] = [
    ['nothing', () => {}, true], ['epoch', (o) => { o.epoch++; }, false], ['time', (o) => { o.now = LATER; }, false], ['stop', (_, g) => { g.invalidate({ kind: 'all' }); }, false],
    ['project', (_, g) => { g.invalidate({ kind: 'project', project: project_, withdrawn: true }); }, false], ['another project', (_, g) => { g.invalidate({ kind: 'project', project: 'else', withdrawn: true }); }, true],
    ['the correction', (_, g) => { g.invalidate({ kind: 'asset', project: project_, digest: fix, withdrawn: true }); }, false], ['an unrelated file', (_, g) => { g.invalidate({ kind: 'asset', project: project_, digest: 'a'.repeat(64), withdrawn: true }); }, true],
  ];
  for (const [name, happen, still] of events) {
    const o = Object.assign(options(), { now: NOW }), dropped: string[] = [], gate = new ProjectionGate({ admission: o.admission, clock: () => o.now, drop: (p) => dropped.push(p.digest) });
    const { projection } = project([first], o);
    assert.equal(gate.live(projection.digest), false);
    assert.equal(gate.send(projection, (b) => b.length), encodeProjection(projection).length);
    happen(o, gate);
    assert.deepEqual([gate.live(projection.digest), dropped], [still, still ? [] : [projection.digest]], name);
    if (name === 'epoch' || name === 'time') assert.throws(() => gate.send(projection, () => 0), code('access-withdrawn'), name);
    assert.throws(() => gate.send({ ...projection, project: 'else' }, () => 0), code('projection-altered'));
  }
});

test('a right that ended before the sending, or without an event, ends the projection', () => {
  const list = claims().slice(0, 1), file = list[0]!.sources[0]!;
  const setup = () => {
    const time = { now: NOW }, engine = new PolicyEngine({ operators: [{ id: 'registrar', kind: 'service' }], clock: () => time.now });
    engine.registerAsset('registrar', { project: 'synthetic', digest: file, origin: 'synthetic-fixture', synthetic: true, inspection: 'clean', rights: null, classification: ['internal'] });
    engine.grant('registrar', { id: 'grant-one', principal: 'agent-one', project: 'synthetic', purpose: 'retrieval', operations: ['model-input'], expiresAt: NOW + 500 });
    const o = options({ principal: 'agent-one', policy: policyFrom(engine, 'operator') }), dropped: string[] = [], gate = new ProjectionGate({ admission: o.admission, clock: () => time.now, drop: (p) => dropped.push(p.digest) });
    return { time, engine, gate, dropped, o, projection: project(list, o).projection };
  };
  // Nothing tells the gate about it: it was not sent yet.
  const a = setup();
  assert.equal(a.projection.items.length, 1);
  a.engine.withdrawAsset('registrar', 'synthetic', file);
  let sent = 0;
  assert.throws(() => a.gate.send(a.projection, () => { sent++; }), code('access-withdrawn'));
  assert.deepEqual([sent, a.gate.live(a.projection.digest)], [0, false]);
  // A grant that ends before the record of its use does.
  const b = setup();
  b.gate.send(b.projection, () => 0);
  assert.equal(b.gate.live(b.projection.digest), true);
  b.time.now += 500;
  assert.deepEqual([b.gate.live(b.projection.digest), b.dropped], [false, [b.projection.digest]]);
  // A copy has the right digest and no right.
  const c = setup();
  assert.throws(() => c.gate.send({ ...c.projection }, () => 0), code('access-withdrawn'));
  let record: UseRecord | null = { uses: ['embed'], expiresAt: LATER };
  const o = options({ records: () => record }), { projection } = project(list, o), gate = new ProjectionGate({ admission: o.admission, clock: () => NOW, drop() {} });
  gate.send(projection, () => 0);
  record = null;
  assert.equal(gate.live(projection.digest), false);
});

test('an approval for one use is asked for once, and answers belong to class and place too', () => {
  let left = 1, live = true;
  const once = { decide: () => ({ allow: left-- > 0, reason: '', still: () => live }) }, o = options({ policy: once }), { projection } = project(claims().slice(0, 1), o);
  const gate = new ProjectionGate({ admission: o.admission, clock: () => NOW, drop() {} });
  assert.deepEqual([projection.items.length, gate.send(projection, () => 'sent'), gate.live(projection.digest)], [1, 'sent', true]);
  live = false;
  assert.equal(gate.live(projection.digest), false);
  const [one, two] = claims() as [Candidate, Candidate], { id: _, textDigest: __, ...fields } = two.chunk, secret = { ...two, chunk: chunk({ ...fields, classification: ['confidential'] }) };
  const byClass = { decide: (r: { classification: readonly string[] }) => ({ allow: !r.classification.includes('confidential'), reason: '' }) };
  for (const order of [[one, secret], [secret, one]]) assert.deepEqual(project(order, options({ policy: byClass })).projection.items.map((i) => i.id), [one.chunk.id]);
});

test('a record outside the bounds of the reader stays behind alone', () => {
  const [one, two] = claims() as [Candidate, Candidate], { id: _, textDigest: __, ...fields } = one.chunk;
  for (const bad of [{ ...one, chunk: chunk({ ...fields, license: 'x'.repeat(616) }) }, { ...one, corrections: [''] }, { ...one, sources: ['not a digest'] }]) {
    const r = project([bad, two], options());
    assert.deepEqual([r.outcomes.map((x) => x.outcome), r.projection.items.length], [['out-of-bounds', 'projected'], 1]);
  }
});

test('every worker is told, also when one of them cannot be', () => {
  const told: string[] = [], o = options(), gate = new ProjectionGate({ admission: o.admission, clock: () => NOW, drop: (p) => { told.push(p.digest); throw new Error('gone'); } });
  for (const c of claims()) gate.send(project([c], o).projection, () => 0);
  assert.throws(() => gate.invalidate({ kind: 'all' }), /gone/);
  assert.deepEqual([told.length, gate.invalidate({ kind: 'all' })], [3, 0]);
});

// The Python reader is tested with the same file: ml/tests/ingest/test_projection.py.
test('the shared examples are what this code writes', () => {
  const report = crosswalk([spec('a', tsv(COLUMNS, [syntheticRow('SYN-RES-001', { Claim: 'Ein Prüfstück mit 3 µm Toleranz 🎭' }), syntheticRow('SYN-RES-002')]))]);
  const symbol = { chunk: chunk({ kind: 'symbol', project: 'synthetic', domain: 'gpu', keys: ['main'], text: 'def main():\n    pass', locator: { source: 'gpu/a.py', startLine: 1, endLine: 2, revision: 'b'.repeat(40) }, version: 'c'.repeat(40), commit: 'c'.repeat(40), license: 'own-code', classification: ['internal'], conflictGroup: null }), population: 'code', sources: [sha256('gpu/a.py')], corrections: [] };
  const { projection } = project([...claims(report), symbol], options()), { digest: _, ...body } = projection, [item, ...rest] = body.items;
  const signed = (over: Record<string, unknown>): string => { const b = { ...body, ...over }; return canonicalJson({ ...b, digest: digestOf(b) }); }, changed = (over: Record<string, unknown>): string => signed({ items: [{ ...item, ...over }, ...rest] });
  const good = encodeProjection(projection).toString();
  const cases: { name: string; text: string; use?: string; project?: string; now?: number; refused: string | null }[] = [
    { name: 'as written', text: good, refused: null }, { name: 'for citing', text: signed({ use: 'cite' }), use: 'cite', refused: null }, { name: 'no items', text: signed({ items: [], expiresAt: Number.MAX_SAFE_INTEGER }), refused: null },
    { name: 'asked for another use', text: good, use: 'index', refused: 'PROJECTION_SCOPE' }, { name: 'asked for another project', text: good, project: 'else', refused: 'PROJECTION_SCOPE' },
    { name: 'training', text: signed({ use: 'train' }), use: 'train', refused: 'USE_NOT_SERVED' }, { name: 'export', text: signed({ use: 'export' }), use: 'export', refused: 'USE_NOT_SERVED' },
    { name: 'run out', text: good, now: LATER, refused: 'RIGHTS_EXPIRED' }, { name: 'from the future', text: good, now: NOW - 1, refused: 'RIGHTS_EXPIRED' }, { name: 'a later end than its items', text: signed({ expiresAt: LATER + 1 }), refused: 'PROJECTION_SHAPE' },
    { name: 'a letter changed', text: good.replace('Claim of', 'Claim Of'), refused: 'PROJECTION_DIGEST' }, { name: 'a text changed under a new digest', text: changed({ text: 'else' }), refused: 'PROJECTION_DIGEST' },
    { name: 'white space', text: good.replace('{', '{ '), refused: 'PROJECTION_NOT_CANONICAL' }, { name: 'a key twice', text: good.replace('{', '{"use":"embed",'), refused: 'JSON_REFUSED' }, { name: 'cut off', text: good.slice(0, -1), refused: 'JSON_REFUSED' },
    { name: 'a further field', text: signed({ path: '/etc/passwd' }), refused: 'PROJECTION_SHAPE' }, { name: 'a further field in an item', text: changed({ token: 'x' }), refused: 'PROJECTION_SHAPE' }, { name: 'another contract', text: signed({ schema: 'sceno.model.research-projection/v2' }), refused: 'PROJECTION_SHAPE' },
    { name: 'a claim that says it is verified', text: signed({ items: body.items.map((i) => (i.kind === 'claim' ? { ...i, verification: 'verified' } : i)) }), refused: 'PROJECTION_SHAPE' },
    { name: 'no source', text: changed({ sources: [] }), refused: 'PROJECTION_SHAPE' }, { name: 'no class', text: changed({ classification: [] }), refused: 'PROJECTION_SHAPE' }, { name: 'an unknown class', text: changed({ classification: ['secret'] }), refused: 'PROJECTION_SHAPE' },
    { name: 'one item twice', text: signed({ items: [item, item, ...rest] }), refused: 'PROJECTION_SHAPE' }, { name: 'a negative epoch', text: signed({ epoch: -1 }), refused: 'PROJECTION_SHAPE' }, { name: 'a true epoch', text: signed({ epoch: true }), refused: 'PROJECTION_SHAPE' },
  ];
  const written = `${JSON.stringify({ note: 'Written by tests/research/projection.test.ts; made-up data. now, project and use hold unless a case names its own.', now: NOW, project: 'synthetic', use: 'embed', subjects: projection.items.map((i) => i.subject), cases }, null, 1)}\n`;
  const file = new URL('../../contracts/research/projection-cases.v1.json', import.meta.url);
  assert.equal(readFileSync(file, 'utf8'), written);
  assert.equal(subjectOf(symbol.chunk), projection.items.find((i) => i.kind === 'symbol')!.subject);
});
