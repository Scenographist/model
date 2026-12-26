import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Downstream, ruling, type Paper, type Rests } from '../../../src/production/rights/downstream.ts';
import { RightsGraph } from '../../../src/production/rights/graph.ts';
import type { Asset, Use } from '../../../src/production/rights/types.ts';
import { grant, hex, policy, use, world } from './helpers.ts';

type W = ReturnType<typeof world>;
const rests = (a: Pick<Asset, 'id' | 'digest'>, over: Partial<Use> = {}): Rests => ({ asset: a.id, digest: a.digest, use: use(over), take: 'take-1' });
const paper = (id: string, over: Partial<Paper<string>> = {}): Paper<string> => ({ id, kind: 'handoff', project: 'synthetic', rests: [], from: [], value: `text of ${id}`, ...over });
/** Two handoffs that share nothing, a scene package, and a report on each handoff. */
function desk() {
  const w = world(), d = new Downstream<string>(w.graph);
  d.add(paper('h-show', { rests: [rests(w.show)] }), 'member');
  d.add(paper('h-other', { rests: [rests(w.other)] }), 'member');
  d.add(paper('scene', { kind: 'scene-package', from: ['h-show'] }), 'member');
  d.add(paper('r-show', { kind: 'report', from: ['scene'] }), 'member');
  d.add(paper('r-other', { kind: 'report', from: ['h-other'], rests: [rests({ id: 'texture', digest: hex('texture') }, { action: 'preview' })] }), 'member');
  return { ...w, d };
}
const ALL = ['h-show', 'scene', 'r-show', 'h-other', 'r-other'];
const standing = (d: Downstream<string>): string[] => ALL.filter((id) => d.read(id, 'member') !== null);

test('a right to look, to train or to ask a third party hands nothing on', () => {
  const { graph, show, other } = world(), d = new Downstream<string>(graph);
  for (const action of ['preview', 'third-party-inference', 'derive', 'train', 'retrieve'] as const) for (const kind of ['handoff', 'scene-package'] as const)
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
  for (const from of [['none'], ['x']]) assert.throws(() => d.add(paper('x', { from }), 'member'), { code: 'source-paper-unknown' });
  assert.deepEqual(d.save().map((p) => p.id), ['seen'], 'a refused paper leaves nothing behind');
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
  const saved = JSON.parse(JSON.stringify(w.d.save())) as Paper<string>[], backup = structuredClone(w.graph.state());
  happen(w);
  assert.deepEqual(standing(w.d), ['h-other', 'r-other']);
  assert.deepEqual(w.d.standing('r-show', 'member').reasons, ['source-paper-fell']);
  // A copy from before, read back from disk, knows it at once. So does one under restored rights.
  assert.deepEqual(standing(new Downstream(w.graph, saved)), ['h-other', 'r-other']);
  const restored = RightsGraph.load({ policy, now: () => w.clock.now }, backup, w.graph.denials());
  assert.deepEqual(standing(new Downstream(restored, saved)), ['h-other', 'r-other']);
  assert.equal(w.ask('other').acceptance, 'accepted');
});

test('time ends a paper too, and nobody learns about sources they may not see', () => {
  const w = desk();
  for (const id of [...ALL, 'nothing']) assert.deepEqual(w.d.standing(id, 'stranger'), { stands: false, reasons: ['unknown-paper'] });
  w.clock.now = 950;
  assert.deepEqual([standing(w.d), w.d.standing('h-other', 'member').reasons], [[], ['acceptance-expired']]);
});

test('a saved list that was edited gives no more than the rights do', () => {
  const w = desk(), saved = w.d.save();
  assert.throws(() => new Downstream(w.graph, saved.map((p) => (p.id === 'h-show' ? { ...p, rests: [rests(w.show, { action: 'preview' })] } : p))), { code: 'use-too-weak' });
  assert.throws(() => new Downstream(w.graph, saved.filter((p) => p.id !== 'h-show')), { code: 'source-paper-unknown' });
  assert.equal(new Downstream(w.graph, saved.map((p) => (p.id === 'h-show' ? { ...p, rests: [rests(w.show, { recipient: 'client-two' })] } : p))).read('r-show', 'member'), null);
});

test('a handoff records the ruling with its codes', () => {
  const { ask, graph } = world();
  assert.deepEqual(ruling(ask('show')), { allowed: true, reasons: [] });
  graph.revokeGrant('g-photo');
  assert.deepEqual(ruling(ask('show')), { allowed: false, reasons: ['acceptance-invalidated', 'grant-revoked'] });
});
