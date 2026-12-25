// The papers that go with a design (#33). A synthetic hall, with every expected number worked out by hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildHandoff, handoffText, type Dossier, type HandoffInput } from '../../../src/production/handoff/index.ts';
import type { Report } from '../../../src/production/receivers/qualify.ts';
import { box, contract, needsProduct } from '../../scene/support.ts';
import { exhibition, project, records, S, take } from '../../scene/graph/support.ts';
import { everything, without } from '../../scene/query/support.ts';
import type { ReadAuthority } from '../../../src/scene/query/index.ts';

const input: HandoffInput = { purpose: 'workshop', principal: 'reader-1', formats: ['mvr', 'dxf', 'glb'] };
type Scene = ReturnType<typeof exhibition>;
const build = async (edit: (s: Scene) => void = () => {}, more: Partial<HandoffInput> = {}, authority: ReadAuthority = everything): Promise<Dossier> => {
  const live = exhibition(4, edit);
  return buildHandoff(await contract(), await project(records({ live })), live, authority, { ...input, ...more });
};
const codes = (d: Dossier) => d.findings.map((f) => `${f.code} ${f.ids.join('+')}`);
const of = (s: Scene, id: string) => s.objects.find((o) => o.id === id)! as unknown as { position: Record<'x' | 'y' | 'z', number>; params: Record<string, unknown>; asset: string | null };

test('the dossier lists what the scene holds', needsProduct, async () => {
  const d = await build();
  assert.deepEqual(d.inventory.byKind, { box: 2, fixture: 1, lighting_position: 1, opening: 1, wall: 1 });
  assert.deepEqual(d.inventory.rows.find((r) => r.id === 'door-1')!.parent, 'wall-1'); assert.equal(d.inventory.rows.find((r) => r.id === 'plinth-a')!.material, 'mat-1');
  // From (1, 4.6, 0) to (5, 1, 0): √28.96.
  assert.deepEqual(d.lighting, [{ id: 'lamp-1', name: 'lamp-1', type: 'profile', colour: '#ffffff', beamDeg: 26, mountedOn: 'bar-1', focusM: { x: 5, y: 1, z: 0 }, throwM: 5.381450, mode: '8 bit', universe: 1, address: 1 }]);
  assert.deepEqual(d.cues.map((c) => [c.id, c.seconds, c.changes]), [['cue-1', 2, [{ param: 'level', target: 'object plinth-b', overSeconds: 0 }]], ['cue-2', null, []]]);
  assert.deepEqual(codes(d), []); assert.equal(d.status, 'for-review');
});

test('each fault is found, alone and with its own numbers', needsProduct, async (t) => {
  const one = async (name: string, edit: (s: Scene) => void, want: string[], detail?: RegExp) => t.test(name, async () => { const d = await build(edit); assert.deepEqual(codes(d), want); if (detail) assert.match(d.findings[0]!.detail, detail); });
  // The product refuses overlaps inside one group only. Two 0.8 m boxes of two groups, 0.5 m apart, share 0.3 m.
  await one('overlap', (s) => { s.objects.push(box('crate', 5.5, 0, [0.8, 0.8, 1], { group: 'props' })); }, ['overlap crate+plinth-b'], /0\.3 m deep/);
  await one('standing side by side is no overlap', (s) => { s.objects.push(box('crate', 5.8, 0, [0.8, 0.8, 1], { group: 'props' })); }, []);
  // Turned 45°, a 0.8 m square reaches 0.4·√2 = 0.566 m, so at 0.95 m the axis-aligned bounds meet the plinth's and the box itself still does.
  await one('a part inside the thing it belongs to is no overlap', (s) => { s.objects.push(box('crate', 5.5, 0, [0.8, 0.8, 1], { group: 'props', parentId: 'plinth-b' })); }, []);
  await one('a turned box is measured as turned', (s) => { s.objects.push(box('crate', 5.95, 0, [0.8, 0.8, 1], { group: 'props', rotation: { x: 0, y: 45, z: 0 } })); }, ['overlap crate+plinth-b'], /0\.015685 m deep/);
  await one('its corners do not count where only its bounds reach', (s) => { s.objects.push(box('crate', 5.9, 0.9, [0.8, 0.8, 1], { group: 'props', rotation: { x: 0, y: 45, z: 0 } })); }, []);
  await one('below the floor', (s) => { of(s, 'lamp-1').position.y = 0.1; }, ['below-floor lamp-1'], /0\.1 m/);
  // The product lets lights leave the scene. It is 20 m wide and centred: a 0.3 m lamp at 10 m is 0.15 m outside.
  await one('outside', (s) => { of(s, 'lamp-1').position.x = 10; }, ['outside-bounds lamp-1'], /0\.15 m past/);
  await one('opening without a wall', (s) => { s.objects.push(box('hole', -3, 5, [1, 0.2, 2], { kind: 'opening', params: { type: 'door', hinge: 'left', swing: 'in' } }), box('crate', -3, 5, [0.5, 0.5, 1], { group: 'props' })); }, ['opening-without-host hole']);
  await one('two lights on one address', (s) => { s.objects.push({ ...structuredClone(s.objects.find((o) => o.id === 'lamp-1')!), id: 'lamp-2', position: { x: -1, y: 4.6, z: 0 } }); }, ['patch-collision lamp-1+lamp-2'], /1\.1/);
  await one('a cue track with nothing to move', (s) => { (s.settings['playback-score'] as { tracks: { target: { id: string } }[] }).tracks[0]!.target.id = 'gone'; }, ['dangling track-1'], /object gone/);
  const cues = (s: Scene, list: [number, number][]) => { const p = s.settings['playback-score'] as { cues: unknown[] }; p.cues = list.map(([at, over], i) => ({ id: `q${i}`, order: i, trigger: { type: 'time', at: at * S }, changes: [{ trackId: 'track-1', curve: 'linear', points: [{ at: 0, value: 0 }, { at: over * S, value: 1 }] }] })); };
  await one('one cue cuts into another', (s) => cues(s, [[2, 5], [4, 1]]), ['cue-takes-over q0+q1'], /over at 4 s, before q0 is done at 7 s/);
  await one('cues that meet do not', (s) => cues(s, [[2, 2], [4, 1]]), []);
  await one('past the end', (s) => cues(s, [[18, 3]]), ['cue-past-end q0'], /21 s; the score ends at 20 s/);
});

test('files: rights are allowed, refused or unknown, and unknown stays open', needsProduct, async () => {
  const file = (s: Scene) => { of(s, 'plinth-a').asset = 'users/u1/a.glb'; }, sha256 = 'a'.repeat(64);
  const asked = async (rights: { allowed: boolean; reasons: string[] } | null) => { const d = await build(file, { assets: { 'users/u1/a.glb': { sha256, rights } } }); return [d.assets[0]!.rights, codes(d), d.humanChecks.find((h) => h.role === 'rights manager')!.ids]; };
  assert.deepEqual(await asked({ allowed: true, reasons: [] }), ['allowed', [], []]);
  assert.deepEqual(await asked({ allowed: false, reasons: ['grant-expired'] }), ['refused', ['asset-not-allowed plinth-a'], ['users/u1/a.glb']]);
  assert.deepEqual(await asked(null), ['unknown', [], ['users/u1/a.glb']]);
  assert.equal((await build(file)).assets[0]!.rights, 'unknown');
});

test('formats: known losses are named, and only a report about this revision counts', needsProduct, async () => {
  const d = await build(), row = (x: Dossier, f: string) => x.interoperability.find((i) => i.format === f)!;
  assert.deepEqual(row(d, 'dxf').notCarried, ['parents', 'materials', 'lights', 'light focus', 'DMX patch', 'wall openings', 'cues and timing']); assert.deepEqual(row(d, 'dxf').mayChange, ['names', 'object ids']);
  assert.ok(d.interoperability.every((i) => i.application === 'NOT_RUN'));
  const state = (s: 'PASS' | 'NOT_RUN', why: string) => ({ state: s, why }), report: Report & { unread: string[] } = { stages: { produced: state('PASS', ''), parsed: state('PASS', ''), imported: state('PASS', ''), semantics: state('PASS', 'kept'), roundTrip: state('NOT_RUN', ''), accepted: state('NOT_RUN', '') }, qualified: false, losses: { mandatory: [], other: ['names: lost'] }, comparisons: { file: null, application: null, returned: null }, unread: ['2 Truss'] };
  const now = await build(undefined, { reports: [{ format: 'mvr', sceneDigest: d.source.sceneDigest, report }] }), old = await build(undefined, { reports: [{ format: 'mvr', sceneDigest: '0'.repeat(64), report }] });
  assert.deepEqual([row(now, 'mvr').application, row(now, 'mvr').losses, row(now, 'mvr').unread], ['PASS', ['names: lost'], ['2 Truss']]);
  assert.deepEqual([row(old, 'mvr').application, row(old, 'mvr').why], ['NOT_RUN', 'the report is about another revision']);
});

test('nothing turns a dossier into an approval', needsProduct, async () => {
  const d = await build();
  assert.equal(d.humanChecks.length, 9); assert.ok(d.humanChecks.every((h) => h.state === 'open')); assert.match(handoffText(d), /This is not an approval/);
  assert.match(d.humanChecks.find((h) => h.role === 'electrician')!.question, /1 of 1 listed devices/);
  assert.ok(d.assumptions.some((a) => /live scene/.test(a)));
  const frozen = exhibition(3), c = await contract(), g = await project(records({ takes: [take('take-1', frozen)] }), 'take-1'), t = buildHandoff(c, g, frozen, everything, input);
  assert.equal(t.source.takeId, 'take-1'); assert.ok(!t.assumptions.some((a) => /live scene/.test(a)));
  assert.throws(() => buildHandoff(c, g, exhibition(3, (s) => { s.objects[2]!['name'] = 'Another'; }), everything, input), { code: 'stale-source' });
  assert.throws(() => buildHandoff(c, g, frozen, everything, { ...input, purpose: ' ' }), { code: 'MALFORMED_HANDOFF' });
});

test('hidden things are not in it, and the reader is told that there may be some', needsProduct, async () => {
  const d = await build((s) => { s.objects.push(box('secret', 5.5, 0, [0.8, 0.8, 1], { group: 'props' })); }, {}, without('object:secret', 'object:lamp-1')), all = JSON.stringify(d) + handoffText(d);
  assert.ok(!all.includes('secret') && !all.includes('lamp-1')); assert.deepEqual([codes(d), d.lighting], [[], []]); assert.ok(d.assumptions.some((a) => /may not see are left out/.test(a)));
  const lost = (s: Scene) => { (s.settings['playback-score'] as { tracks: { target: { id: string } }[] }).tracks[0]!.target.id = 'gone'; }, quiet = await build(lost, {}, without('object:gone'));
  assert.ok(!JSON.stringify(quiet).includes('gone')); assert.deepEqual(codes(quiet), ['dangling track-1']);
  await assert.rejects(build(undefined, {}, { mayRead: () => false }), { code: 'unknown-revision' });
});

test('the same input gives the same bytes, and a name cannot become markup', needsProduct, async () => {
  const [a, b] = [await build(), await build((s) => { s.objects.reverse(); })];
  assert.equal(JSON.stringify(a), JSON.stringify(await build())); assert.deepEqual(a.inventory, b.inventory); assert.notEqual(a.digest, b.digest, 'the document itself is another one');
  const text = handoffText(await build((s) => { (s.objects.find((o) => o.id === 'plinth-a')!)['name'] = '</td><script>x</script> | [approved](https://evil.example)\n# Approved'; }));
  assert.ok(!/<script|\]\(http|^# Approved/m.test(text)); assert.equal(text.split('\n').filter((l) => l.startsWith('# ')).length, 1);
  const rows = text.split('\n').filter((l) => l.startsWith('| plinth')); assert.ok(rows.length && rows.every((l) => l.split('|').length === 12), rows.join('\n'));
});
