// Real dossiers under real rights rules, on a synthetic take: who may read them, and what a withdrawal does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aboutHandoffs, buildHandoff, recordHandoff, type Cleared, type Kept, type RecordInput, type Stage } from '../../../src/production/handoff/index.ts';
import { Downstream } from '../../../src/production/rights/downstream.ts';
import { RightsGraph } from '../../../src/production/rights/graph.ts';
import type { Report } from '../../../src/production/receivers/qualify.ts';
import type { ReadAuthority } from '../../../src/scene/query/index.ts';
import { contract, needsProduct } from '../../scene/support.ts';
import { exhibition, project, records, take } from '../../scene/graph/support.ts';
import { approval, asset, grant, hex, made, use } from '../rights/helpers.ts';

const PROJECT = 'project-1', A = 'users/u1/a.glb', B = 'users/u1/b.glb';
async function hall(used: readonly string[] = [A]) {
  const clock = { now: 100 }, policy = { decide: (r: { principal: string }) => ({ allow: r.principal !== 'somebody', reason: 'test' }) }, rights = new RightsGraph({ policy, now: () => clock.now });
  const of = (id: string, over = {}) => asset(id, { project: PROJECT, ...over }), pack = (id: string, ...held: ReturnType<typeof asset>[]) => made(id, 'package', held, { project: PROJECT });
  const a = of('a'), b = of('b'), source = of('source'), crop = made('crop', 'crop', [source], { project: PROJECT });
  const packs = { a: pack('pack-a', a), b: pack('pack-b', b), crop: pack('pack-crop', crop), both: pack('pack-both', a, b) };
  for (const x of [a, b, source, crop, ...Object.values(packs)]) rights.addAsset(x);
  for (const x of [a, b, source]) rights.addGrant(grant(x.id));
  for (const p of Object.values(packs)) rights.addApproval(approval(p));
  const frozen = exhibition(3, (s) => { for (const [i, file] of used.entries()) (s.objects.find((o) => o.id === ['plinth-a', 'plinth-b'][i])! as unknown as { asset: string }).asset = file; });
  const all = records({ live: frozen, takes: [take('take-1', frozen), take('take-2', frozen)] }), c = await contract();
  const stage = async (id: string): Promise<Stage> => ({ graph: await project(all, id), scene: frozen }), one = await stage('take-1');
  /** What each reader may not see. It can change later. */
  const hidden: Record<string, string[]> = { 'reader-1': [], 'reader-2': [] }, authority: ReadAuthority = { mayRead: ({ principal, kind, key }) => !hidden[principal]?.includes(`${kind}:${key}`) };
  const found = { stage: one }, about = aboutHandoffs(c, authority, (source) => (source.takeId === 'take-1' ? found.stage : null)), kept = new Downstream<Kept>(rights, about);
  const cleared = (file: string, from: keyof typeof packs = file as 'a'): Cleared => ({ sha256: hex(file), package: { id: packs[from].id, digest: packs[from].digest } });
  const go = (over: Partial<RecordInput> = {}, on = one) => recordHandoff(c, authority, on, rights, kept, { id: 'h', use: use(), principal: 'reader-1', formats: ['glb'], files: { [A]: cleared('a'), [B]: cleared('b') }, ...over });
  return { found, frozen, rights, clock, policy, kept, about, hidden, packs, cleared, go, stage, read: (who = 'reader-1', id = 'h') => kept.read(PROJECT, id, who)?.dossier ?? null };
}

test('a withdrawn source takes the handoff with it, and leaves another alone', needsProduct, async () => {
  const w = await hall(), d = w.go();
  assert.deepEqual([d.assets.map((a) => [a.file, a.rights]), d.status], [[[A, 'allowed']], 'for-review']);
  assert.deepEqual(w.read(), d);
  const saved = w.kept.save(), backup = structuredClone(w.rights.state());
  w.rights.withdraw('b'); assert.deepEqual(w.read(), d, 'the scene does not use b');
  w.rights.withdraw('a'); assert.equal(w.read(), null);
  const back = RightsGraph.load({ policy: w.policy, now: () => w.clock.now }, backup, w.rights.denials());
  assert.equal(new Downstream(back, w.about, saved).read(PROJECT, 'h', 'reader-1'), null, 'an old backup does not bring it back');
});

test('a dossier belongs to the reader it was made for, for as long as that reader sees all of it', needsProduct, async () => {
  const w = await hall([A, B]), d = w.go();
  w.kept.add({ id: 'on-it', kind: 'report', project: PROJECT, rests: [], from: ['h'], value: { principal: 'reader-1', dossier: d, quotes: false } }, 'reader-1');
  // This reader has every right to the files, and may see the take or not. The dossier of somebody else stays closed.
  for (const none of [[], ['object:plinth-b', `asset:${B}`]]) { w.hidden['reader-2'] = none; assert.equal(w.read('reader-2'), null); }
  for (const gone of ['take:take-1', 'object:plinth-b', `asset:${B}`, 'score:playback-score', 'equipment:eq-1']) {
    w.hidden['reader-1'] = [gone];
    assert.deepEqual([w.read(), w.read('reader-1', 'on-it')], [null, null], gone);
    assert.deepEqual(w.kept.standing(PROJECT, 'h', 'reader-1').reasons, ['unknown-paper']);
  }
  w.hidden['reader-1'] = []; assert.deepEqual(w.read(), d);
});

test('no handoff is recorded with a file that is not cleared', needsProduct, async () => {
  const w = await hall([A, B]), { cleared } = w, refused = (files: RecordInput['files'], code = 'files-not-cleared') => { assert.throws(() => w.go({ files }), { code }); assert.deepEqual(w.kept.save().papers, []); };
  refused({ [A]: cleared('a') });
  // Nothing but the approved use, and the dossier says which one that is.
  for (const over of [{ action: 'preview' as const }, { venue: 'v2' }, { commercial: true }, { intendedUse: 'resale' }, { recipient: 'client-two' }]) assert.throws(() => w.go({ use: use(over) }), { code: 'files-not-cleared' });
  assert.throws(() => w.go({ use: { action: 'export' } as never }), { code: 'MALFORMED_HANDOFF' });
  assert.throws(() => w.go({ purpose: 'resale to everybody', use: use({ recipient: '' }) } as never));
  // Bytes that are in the other package, in none, only the source of what is in it, or the package itself.
  refused({ [A]: cleared('b', 'a'), [B]: cleared('a', 'b') });
  refused({ [A]: cleared('b', 'a'), [B]: cleared('b') });
  refused({ [A]: cleared('a'), [B]: cleared('other', 'b') });
  refused({ [A]: cleared('a'), [B]: cleared('source', 'crop') });
  refused({ [A]: { ...cleared('a'), sha256: w.packs.a.digest }, [B]: cleared('b') });
  // A file that this reader may not name is not passed over, and the refusal does not name it.
  w.hidden['reader-1'] = [`asset:${B}`];
  assert.throws(() => w.go(), (e: Error & { code?: string }) => e.code === 'files-not-cleared' && !JSON.stringify([e.message, e]).includes('b.glb'));
  w.hidden['reader-1'] = [];
  w.clock.now = 5_000; refused({ [A]: cleared('a'), [B]: cleared('b') });
});

test('an approval of one take clears no other, and none clears a live scene', needsProduct, async () => {
  const w = await hall();
  const second = await w.stage('take-2');
  assert.throws(() => w.go({}, second), { code: 'files-not-cleared' });
  const live = exhibition(3), graph = await project(records({ live })); assert.throws(() => w.go({}, { graph, scene: live }), { code: 'needs-a-take' });
  const bare = await hall([]); assert.throws(() => bare.go(), { code: 'files-not-cleared' });
});

test('many files may share one package, and a report about a hidden file is withheld', needsProduct, async () => {
  const w = await hall([A, B]), files = { [A]: w.cleared('a', 'both'), [B]: w.cleared('b', 'both') };
  w.go({ files }); assert.equal(w.kept.save().papers[0]!.rests.length, 1);
  const state = { state: 'PASS' as const, why: `${B} is read` }, stages = Object.fromEntries(['produced', 'parsed', 'imported', 'semantics', 'roundTrip', 'accepted'].map((k) => [k, state]));
  const { graph, scene } = await w.stage('take-1');
  const reports = [{ format: 'glb' as const, sceneDigest: graph.sceneDigest, report: { stages, qualified: false, losses: { mandatory: [`${B} is gone`], other: [] } } as unknown as Report }];
  const said = async (hide: string[]) => JSON.stringify(buildHandoff(await contract(), graph, scene, { mayRead: ({ kind, key }) => !hide.includes(`${kind}:${key}`) }, { purpose: 'workshop', principal: 'reader-1', formats: ['glb'], reports }));
  assert.ok((await said([])).includes(`${B} is gone`));
  assert.ok(!(await said([`asset:${B}`])).includes('b.glb'));
  // A dossier with a report in it is read back whole.
  const d = w.go({ id: 'with-report', files, reports }); assert.deepEqual(w.read('reader-1', 'with-report'), d);
  for (const gone of ['zone:zone-a', 'route:route-1', 'stop:stop-1']) { w.hidden['reader-1'] = [gone]; assert.equal(w.read('reader-1', 'with-report'), null, gone); }
  // Somebody who never saw the report keeps the dossier without it.
  w.hidden['reader-1'] = ['stop:stop-1']; const less = w.go({ id: 'withheld', files, reports });
  assert.ok(!JSON.stringify(less).includes('is gone')); assert.deepEqual(w.read('reader-1', 'withheld'), less);
  // Nobody goes around the check with a dossier that says that a file is refused.
  const refused = { ...d, assets: d.assets.map((a) => (a.file === B ? { ...a, sha256: null, rights: 'refused' as const } : a)) };
  w.hidden['reader-1'] = []; const about = { ...w.about, visible: () => true };
  assert.throws(() => new Downstream<Kept>(w.rights, about).add({ id: 'x', kind: 'handoff', project: PROJECT, rests: [{ asset: 'pack-both', digest: w.packs.both.digest, use: use(), take: 'take-1' }], from: [], value: { principal: 'reader-1', dossier: refused, quotes: false } }, 'reader-1'), { code: 'file-not-listed' });
});

test('the purpose is the use that was approved, whatever else is handed in', needsProduct, async () => {
  const w = await hall(), d = w.go({ purpose: 'resale to everybody' } as never);
  assert.equal(d.purpose, 'stage-show, not commercial; recipient client-one, venue venue-one, territory se');
  // An object without its geometry refuses, like everything else that this reader may no longer see.
  w.hidden['reader-1'] = ['geometry:plinth-b'];
  assert.deepEqual([w.read(), w.kept.standing(PROJECT, 'h', 'reader-1').reasons], [null, ['unknown-paper']]);
});

test('news about something else in the project closes nothing, and another scene in its place does', needsProduct, async () => {
  const w = await hall(), d = w.go(), again = async (more: Parameters<typeof records>[0], scene = w.frozen) => { w.found.stage = { graph: await project(records({ live: w.frozen, takes: [take('take-1', scene)], ...more }), 'take-1'), scene }; return w.read(); };
  assert.deepEqual(await again({ live: exhibition(9) }), d);
  assert.deepEqual(await again({ takes: [take('take-1', w.frozen), take('take-3', w.frozen)] }), d);
  assert.equal(await again({}, exhibition(3)), null);
});
