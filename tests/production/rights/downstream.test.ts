import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Downstream, ruling, type Paper, type Rests, type Saved } from '../../../src/production/rights/downstream.ts';
import { digestOf } from '../../../src/research/canonical.ts';
import { RightsGraph } from '../../../src/production/rights/graph.ts';
import type { Asset, Use } from '../../../src/production/rights/types.ts';
import { approval, asset, grant, hex, made, policy, use, world } from './helpers.ts';

const none = { files: (): string[] => [], visible: () => true };
type W = ReturnType<typeof world>;
const rests = (a: Pick<Asset, 'id' | 'digest'>, over: Partial<Use> = {}): Rests => ({ asset: a.id, digest: a.digest, use: use(over), take: 'take-1' });
const paper = (id: string, over: Partial<Paper<string>> = {}): Paper<string> => ({ id, kind: 'handoff', project: 'synthetic', rests: [], from: [], value: `text of ${id}`, ...over });
/** Two handoffs that share nothing, a scene package, and a report on each handoff. */
function desk() {
  const w = world(), d = new Downstream<string>(w.graph, none);
  d.add(paper('h-show', { rests: [rests(w.show)] }), 'member');
  d.add(paper('h-other', { rests: [rests(w.other)] }), 'member');
  d.add(paper('scene', { kind: 'scene-package', from: ['h-show'] }), 'member');
  d.add(paper('r-show', { kind: 'report', from: ['scene'] }), 'member');
  d.add(paper('r-other', { kind: 'report', from: ['h-other'], rests: [rests({ id: 'texture', digest: hex('texture') }, { action: 'preview' })] }), 'member');
  return { ...w, d };
}
const ALL = ['h-show', 'scene', 'r-show', 'h-other', 'r-other'];
const standing = (d: Downstream<string>): string[] => ALL.filter((id) => d.read('synthetic', id, 'member') !== null);

test('a right to look, to train or to ask a third party hands nothing on', () => {
  const { graph, show, other } = world(), d = new Downstream<string>(graph, none);
  for (const action of ['preview', 'third-party-inference', 'derive', 'train', 'retrieve', 'redistribute'] as const) for (const kind of ['handoff', 'scene-package'] as const)
    assert.throws(() => d.add(paper('x', { kind, rests: [rests(show, { action })] }), 'member'), { code: 'use-too-weak' });
  assert.throws(() => d.add(paper('x', { kind: 'report', rests: [rests(show, { action: 'train' })] }), 'member'), { code: 'use-too-weak' });
  d.add(paper('seen', { kind: 'report', rests: [rests(show, { action: 'preview' })] }), 'member');
  assert.throws(() => d.add(paper('x', { from: ['seen'] }), 'member'), { code: 'use-too-weak' });
  // Another recipient, venue, purpose or take was never allowed, and neither was a loose file.
  for (const over of [{ recipient: 'client-two' }, { venue: 'v2' }, { intendedUse: 'publication' }, { territory: 'no' }]) assert.throws(() => d.add(paper('x', { rests: [rests(show, over)] }), 'member'), { code: 'paper-not-accepted' });
  assert.throws(() => d.add(paper('x', { rests: [{ ...rests(other), take: 'take-2' }] }), 'member'), { code: 'paper-not-accepted' });
  assert.throws(() => d.add(paper('x', { rests: [rests({ id: 'font', digest: hex('font') })] }), 'member'), { code: 'paper-export-needs-package' });
  assert.throws(() => d.add(paper('x', { rests: [{ ...rests(other), digest: 'a'.repeat(64) }] }), 'member'), { code: 'paper-bytes-changed' });
  for (const over of [{}, { rests: [rests(show)], kind: 'letter' as never }]) assert.throws(() => d.add(paper('x', over), 'member'), { code: 'paper-malformed' });
  for (const bad of [null, 'x', { id: 'x' }, paper('x', { rests: [null as never] }), paper('x', { rests: [{ ...rests(other), use: null as never }] }), paper('x', { from: null as never }), paper('x', { from: ['seen', 'seen'] }), paper('x', { rests: [rests(other)], value: (() => 1) as never })]) assert.throws(() => d.add(bad as never, 'member'), { code: 'paper-malformed' });
  for (const from of [['none'], ['x']]) assert.throws(() => d.add(paper('x', { from }), 'member'), { code: 'source-paper-unknown' });
  assert.deepEqual(d.save().papers.map((p) => p.id), ['seen'], 'a refused paper leaves nothing behind');
});

const events: readonly [string, (w: W) => void][] = [
  ['a grant is revoked', (w) => w.graph.revokeGrant('g-photo')],
  ['a source is withdrawn', (w) => w.graph.withdraw('photo')],
  ['the license text changes', (w) => w.graph.replaceTerms('font', { revision: 't2', digest: hex('t2'), label: null, attribution: null })],
  ['a prohibition is found', (w) => w.graph.addGrant(grant('photo', { id: 'no', effect: 'prohibit' }))],
];
for (const [name, happen] of events) test(`${name}: what rests on it falls, down to the last report, and the rest stands`, () => {
  const w = desk();
  assert.deepEqual(standing(w.d), ALL);
  const saved = JSON.parse(JSON.stringify(w.d.save())) as Saved<string>, backup = structuredClone(w.graph.state());
  happen(w);
  assert.deepEqual(standing(w.d), ['h-other', 'r-other']);
  assert.deepEqual(w.d.standing('synthetic', 'r-show', 'member').reasons, ['source-paper-fell']);
  // A copy from before, read back from disk, knows it at once. So does one under restored rights.
  assert.deepEqual(standing(new Downstream(w.graph, none, saved)), ['h-other', 'r-other']);
  const restored = RightsGraph.load({ policy, now: () => w.clock.now }, backup, w.graph.denials());
  assert.deepEqual(standing(new Downstream(restored, none, saved)), ['h-other', 'r-other']);
  assert.equal(w.ask('other').acceptance, 'accepted');
});

test('time ends a paper too, and nobody learns about sources they may not see', () => {
  const w = desk();
  for (const id of [...ALL, 'nothing']) assert.deepEqual(w.d.standing('synthetic', id, 'stranger'), { stands: false, reasons: ['unknown-paper'] });
  w.clock.now = 950;
  assert.deepEqual([standing(w.d), w.d.standing('synthetic', 'h-other', 'member').reasons], [[], ['acceptance-expired']]);
});

test('a paper for one client is not made from the paper of another', () => {
  const { graph, show, other } = world(), d = new Downstream<string>(graph, none), two = use({ recipient: 'client-two' });
  graph.addGrant(grant('texture', { id: 'g-two', recipients: ['client-two'] }));
  graph.addApproval(approval(other, { id: 'ok-two', use: two }));
  d.add(paper('one', { rests: [rests(show)] }), 'member');
  d.add(paper('two', { rests: [rests(other, two)] }), 'member');
  assert.throws(() => d.add(paper('x', { from: ['one'], rests: [rests(other, two)] }), 'member'), { code: 'other-audience' });
  assert.throws(() => d.add(paper('x', { kind: 'report', from: ['one', 'two'] }), 'member'), { code: 'other-audience' });
});

test('trying to add tells a stranger nothing about what is there', () => {
  const w = desk(), code = (p: Paper<string>): string => { try { w.d.add(p, 'stranger'); return 'added'; } catch (e) { return (e as { code: string }).code; } };
  const r = [rests(w.show)];
  assert.deepEqual(new Set(['h-show', 'free'].map((id) => code(paper(id, { rests: r })))), new Set(['paper-not-visible']));
  assert.deepEqual(new Set(['h-show', 'r-show', 'free'].map((id) => code(paper('x', { from: [id] })))), new Set(['source-paper-unknown']));
  // Another project has names of its own.
  assert.equal(code(paper('h-show', { project: 'elsewhere', rests: r })), 'paper-not-visible');
  assert.equal(w.d.save().papers.length, ALL.length);
});

test('long and branching chains are read once each, and a clock that fails leaves nothing behind', () => {
  const w = desk();
  for (let i = 0; i < 3_000; i++) w.d.add(paper(`c${i}`, { from: i === 0 ? ['h-other'] : i === 1 ? ['c0'] : [`c${i - 1}`, `c${i - 2}`] }), 'member');
  assert.equal(w.d.read('synthetic', 'c2999', 'member'), 'text of c2999');
  w.clock.now = 99;
  assert.throws(() => w.d.add(paper('late', { rests: [rests(w.show)] }), 'member'), { code: 'clock-regressed' });
  w.clock.now = 100;
  assert.equal(w.d.read('synthetic', 'late', 'member'), null);
  w.d.add(paper('late', { rests: [rests(w.show)] }), 'member');
});

test('a saved list that was edited is refused, and even with a new seal it gives no more than the rights do', () => {
  const w = desk(), saved = w.d.save(), edit = (f: (p: Paper<string>) => Paper<string>): Paper<string>[] => saved.papers.map(f);
  w.graph.revokeGrant('g-photo');
  // Pointing a withdrawn paper at a package that is still allowed would bring it back.
  const moved = edit((p) => (p.id === 'h-show' ? { ...p, rests: [rests(w.other)] } : p));
  assert.throws(() => new Downstream(w.graph, none, { ...saved, papers: moved }), { code: 'seal-mismatch' });
  for (const bad of [{ papers: null, seal: '' }, { papers: [null], seal: '' }, saved.papers]) assert.throws(() => new Downstream(w.graph, none, bad as never), { code: 'paper-malformed' });
  const again = (papers: Paper<string>[]) => new Downstream(w.graph, none, { papers, seal: digestOf(papers) });
  assert.throws(() => again(edit((p) => (p.id === 'h-show' ? { ...p, rests: [rests(w.show, { action: 'preview' })] } : p))), { code: 'use-too-weak' });
  assert.throws(() => again(saved.papers.filter((p) => p.id !== 'h-show')), { code: 'source-paper-unknown' });
});

test('a paper may speak only of files it rests on, itself or through its sources', () => {
  const { graph, show } = world(), d = new Downstream<string>(graph, { files: (value) => value.split(' ').map(hex), visible: () => true });
  // The crop is in the package. The photo it was cut from is not, and neither is the package itself.
  for (const value of ['photo', 'crop photo']) assert.throws(() => d.add(paper('x', { rests: [rests(show)], value }), 'member'), { code: 'file-not-listed' });
  d.add(paper('h', { rests: [rests(show)], value: 'crop font crop' }), 'member');
  d.add(paper('r', { kind: 'report', from: ['h'], value: 'crop' }), 'member');
  // A list written by somebody who also had the seal loads, but the paper is not read.
  const papers = d.save().papers.map((p) => (p.id === 'h' ? { ...p, value: 'texture' } : p)), back = new Downstream<string>(graph, { files: (value) => value.split(' ').map(hex), visible: () => true }, { papers, seal: digestOf(papers) });
  assert.deepEqual([back.standing('synthetic', 'h', 'member').reasons, back.standing('synthetic', 'r', 'member').reasons], [['file-not-listed'], ['source-paper-fell']]);
  for (const over of [{ rests: [rests(show)] }, { kind: 'report', from: ['h'] }] as const) assert.throws(() => d.add(paper('x', { ...over, value: 'crop texture' }), 'member'), { code: 'file-not-listed' });
});

test('after a restore from an older backup only the newer paper falls', () => {
  const names = { files: (value: string) => value.split(' ').map(hex), visible: () => true }, { graph, show, clock } = world(), d = new Downstream<string>(graph, names);
  d.add(paper('old', { rests: [rests(show)], value: 'crop' }), 'member');
  const backup = structuredClone(graph.state()), photo = asset('late'), pack = made('late-pack', 'package', [photo]);
  graph.addAsset(photo); graph.addAsset(pack); graph.addGrant(grant('late')); graph.addApproval(approval(pack));
  d.add(paper('new', { rests: [rests(pack)], value: 'late' }), 'member');
  const back = new Downstream(RightsGraph.load({ policy, now: () => clock.now }, backup, graph.denials()), names, d.save());
  assert.deepEqual(['old', 'new'].map((id) => back.read('synthetic', id, 'member')), ['crop', null]);
});

test('a handoff records the ruling with its codes', () => {
  const { ask, graph } = world();
  assert.deepEqual(ruling(use(), ask('show')), { allowed: true, reasons: [], epoch: ask('show').epoch });
  // A right to look at the font, or to pass it on, says nothing about handing it over.
  for (const action of ['preview', 'redistribute'] as const) { const u = use({ action }); assert.deepEqual([ask('font', { action }).allow, ruling(u, ask('font', { action }))], [true, { allowed: false, reasons: ['use-too-weak'], epoch: ask('show').epoch }]); }
  const before = ruling(use(), ask('show')).epoch;
  graph.revokeGrant('g-photo');
  const after = ruling(use(), ask('show'));
  assert.deepEqual([after.allowed, after.reasons], [false, ['acceptance-invalidated', 'grant-revoked']]);
  assert.ok(after.epoch > before, 'an older ruling can be told from a current one');
});

test('who may not see what a paper shows does not see it or anything made from it', () => {
  const { graph, show } = world(); let hidden = '';
  const d = new Downstream<string>(graph, { files: () => [], visible: (value) => value !== hidden });
  d.add(paper('a', { rests: [rests(show)] }), 'member'); d.add(paper('b', { kind: 'report', from: ['a'] }), 'member');
  hidden = 'text of a';
  assert.deepEqual(['a', 'b'].map((id) => d.standing('synthetic', id, 'member').reasons), [['unknown-paper'], ['unknown-paper']]);
  assert.throws(() => d.add(paper('c', { rests: [rests(show)], value: hidden }), 'member'), { code: 'paper-not-visible' });
});
