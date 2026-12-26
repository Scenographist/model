/**
 * Runs of the real applications (#29). docs/evidence/receiver-runs.json holds what each
 * one said about the file it opened. Here everything after that is worked out again, so a
 * change of a fixture, a profile or the comparison cannot leave an old result standing.
 * With SCENO_RECEIVERS, the applications themselves run again. No test writes the record.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FORMATS } from '../../../src/production/receivers/contract.ts';
import { PROFILES } from '../../../src/production/receivers/profiles.ts';
import { qualificationTable, usesTable } from '../../../src/production/receivers/qualification.ts';
import { RUNS, inputBytes, judge, summary, type Run } from './apps/runs.ts';

const at = (path: string) => new URL(`../../../${path}`, import.meta.url);
const record = JSON.parse(readFileSync(at('docs/evidence/receiver-runs.json'), 'utf8')), runs: any[] = record.runs;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const runOf = (id: string): Run => RUNS.find((r) => r.id === id)!, recorded = (id: string) => runs.find((r) => r.id === id);
const returned = (r: any) => (r.returned ? Buffer.from(r.returned.base64, 'base64') : undefined);
const judged = (id: string, change: (account: any) => void = () => {}) => { const r = recorded(id), a = structuredClone(r.account); change(a); return summary(judge(runOf(id), a, returned(r), r.returned?.beside)); };

/** semantics, roundTrip, and a loss that has to be named. */
const EXPECTED: Record<string, [string, string, RegExp?]> = {
  'glb-blender-5': ['PASS', 'PASS'], 'glb-blender-5-no-texture': ['FAIL', 'NOT_RUN', /texture oak\.png is missing/],
  'glb-blender-4': ['PASS', 'NOT_RUN'], 'glb-blender-4-no-texture': ['FAIL', 'NOT_RUN', /texture oak\.png is missing/],
  'glb-godot': ['PASS', 'NOT_RUN'], 'glb-godot-no-texture': ['FAIL', 'NOT_RUN', /texture oak\.png is missing/],
  'usd-blender': ['FAIL', 'FAIL', /identity: cam was found by a stated mapping/], 'usd-blender-no-movement': ['FAIL', 'NOT_RUN', /cam: the movement is missing/], 'usd-blender-25-fps': ['FAIL', 'NOT_RUN', /24 frames a second, 25 in the source/],
  'step-freecad': ['PASS', 'PASS'], 'step-freecad-wrong-unit': ['FAIL', 'NOT_RUN', /millimetres were read as metres/],
  // Blender 4.0.2 takes the numbers and not the unit: a wrong unit does no harm there and a right one in millimetres does.
  'dxf-blender-4': ['PASS', 'NOT_RUN'], 'dxf-blender-4-wrong-unit': ['PASS', 'NOT_RUN'], 'dxf-blender-4-millimetres': ['FAIL', 'NOT_RUN', /millimetres were read as metres/],
  'mvr-dmx-flat': ['PASS', 'NOT_RUN'], 'mvr-dmx-nested': ['FAIL', 'NOT_RUN', /F1: 6\.708 m out of place/], 'mvr-dmx-no-gdtf': ['FAIL', 'NOT_RUN', /"Basic" arrived as 1\.1 "RGBW"/],
  'gdtf-dmx': ['PASS', 'NOT_RUN'], 'gdtf-dmx-lost-geometry': ['FAIL', 'NOT_RUN', /not the same file/],
};
test('every recorded run gives its recorded result again, from the fixtures as they are now', () => {
  assert.deepEqual(runs.map((r) => r.id), RUNS.map((r) => r.id));
  assert.deepEqual(Object.keys(EXPECTED).sort(), RUNS.map((r) => r.id).sort());
  for (const r of runs) {
    const run = runOf(r.id), now = judged(r.id), [semantics, roundTrip, loss] = EXPECTED[r.id]!;
    assert.deepEqual([r.app, r.format, r.use, r.input.file], [run.app, run.format, run.use, run.input]);
    assert.equal(r.input.sha256, sha(inputBytes(run)), `${r.id}: the fixture changed after the run`);
    if (r.returned) assert.equal(r.returned.sha256, sha(returned(r)!));
    assert.deepEqual(now, r.result, r.id);
    assert.deepEqual([now.stages['imported'], now.stages['semantics'], now.stages['roundTrip']], ['PASS', semantics, roundTrip], r.id);
    if (loss) assert.match(now.mandatory.filter((x) => x.startsWith('after import')).join('\n'), loss, r.id);
    // Nobody has accepted anything, so nothing is qualified.
    assert.deepEqual([now.stages['accepted'], now.qualified], ['NOT_RUN', false]);
  }
});

test('every pinned application ran, with one file that is right and one that lost something', () => {
  for (const f of FORMATS) for (const p of PROFILES[f].receivers) {
    const mine = runs.filter((r) => r.format === f && r.account.tool === p.name && r.account.version === p.version);
    assert.ok(mine.some((r) => r.input.file.startsWith('good/')) && mine.some((r) => r.input.file.startsWith('bad/')), `${f} ${p.name} ${p.version}`);
  }
});

test('another version, another build or a changed scene does not keep the result', () => {
  assert.equal(judged('glb-blender-5', (a) => { a.version = '5.3.0'; }).stages['imported'], 'NOT_RUN');
  assert.equal(judged('glb-blender-5', (a) => { a.build = 'ffffffffffff'; }).stages['imported'], 'NOT_RUN');
  assert.equal(judged('mvr-dmx-flat', (a) => { a.build = 'deadbeef'; }).stages['imported'], 'NOT_RUN');
  assert.equal(judged('mvr-dmx-flat', (a) => { a.fixtures[0].breaks.push(a.fixtures[1].breaks[0]); }).stages['imported'], 'FAIL', 'a second break is not compared');
  assert.deepEqual(judged('mvr-dmx-flat', (a) => { a.fixtures.push({ ...a.fixtures[0], id: 'one too many' }); }).unexpected, ['one too many']);
  assert.equal(judged('mvr-dmx-flat', (a) => { a.plugins.Blender = '5.3.0+x'; }).stages['imported'], 'NOT_RUN');
  assert.equal(judged('glb-godot', (a) => { a.loaded = false; a.objects = []; }).stages['imported'], 'FAIL');
  assert.equal(judged('step-freecad', (a) => { delete a.complete; }).stages['imported'], 'FAIL');
  const lost: [string, (a: any) => void, RegExp][] = [
    ['glb-blender-5', (a) => { a.objects.find((o: any) => o.name === 'Deck').points[0][0] += 0.01; }, /dimensions: deck/],
    ['glb-godot', (a) => { delete a.objects[0].custom.id; }, /identity: deck is missing/],
    ['step-freecad', (a) => { a.objects[0].volumeM3 *= 1.001; }, /dimensions: deck-1/],
    ['mvr-dmx-flat', (a) => { a.fixtures[1].target.id = 'made up'; }, /F2: focus is missing/],
    ['mvr-dmx-flat', (a) => { a.definitions['spot.gdtf'] = null; }, /files: spot\.gdtf/],
    ['gdtf-dmx', (a) => { a.definitions['spot.gdtf'].digest = '0'; }, /not the same file/],
    // The definition alone is not the scene: its mode and channels have to be in the fixtures too.
    ['gdtf-dmx', (a) => { for (const f of a.fixtures) f.mode = 'zzz'; }, /mode "Basic" has gone/],
    ['gdtf-dmx', (a) => { a.fixtures[1].channels = 99; }, /mode "Basic" has 99 channels, 3 in the source/],
    ['gdtf-dmx', (a) => { a.fixtures = []; }, /mode "Basic" has gone/],
    ['usd-blender', (a) => { a.objects.find((o: any) => o.name === 'cam').motion.positions[12][1] += 0.1; }, /cam: the path differs/],
    ['usd-blender', (a) => { a.objects.find((o: any) => o.name === 'key').turn = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; }, /key: turned by 90°/],
  ];
  for (const [id, change, loss] of lost) { const r = judged(id, change); assert.equal(r.stages['semantics'], 'FAIL', id); assert.match(r.mandatory.join('\n'), loss); }
});

test('two parsers from elsewhere agree with ours on the IFC and USD fixtures', () => {
  const row = (tool: string, input: string) => record.parsers.find((p: any) => p.tool === tool && p.input === input);
  // 4 × 0.2 × 3 m, less an opening of 1 × 0.2 × 2 m where the wall is cut.
  assert.deepEqual([row('IfcOpenShell', 'good/wall.ifc').volumesM3, row('IfcOpenShell', 'good/wall.ifc').voids.length], [{ IfcWall: 2, IfcOpeningElement: 0.4 }, 1]);
  assert.deepEqual([row('IfcOpenShell', 'bad/wall.ifc').volumesM3, row('IfcOpenShell', 'bad/wall.ifc').voids.length], [{ IfcWall: 2.4, IfcOpeningElement: 0.4 }, 0]);
  assert.deepEqual([row('OpenUSD', 'good/root.usda').ids, row('OpenUSD', 'good/root.usda').cameraKeys, row('OpenUSD', 'bad/root.usda').cameraKeys], [{ '/Scene/Group/wall': 'wall', '/Scene/cam': 'cam', '/Scene/key': 'key' }, [0, 24], []]);
});

test('the tables in the documentation are the ones that the record gives', () => {
  const text = readFileSync(at('docs/receiver-qualification.md'), 'utf8');
  for (const table of [qualificationTable(runs), usesTable()]) assert.ok(text.includes(table), 'print them again: node src/production/receivers/qualification.ts');
  // A pin without a run stays visible.
  assert.match(qualificationTable([]), /\| glb \| Godot 4\.7\.2 \| not pinned \| – \| – \| NOT_RUN \| NOT_RUN \| NOT_RUN \| NOT_RUN \|/);
  assert.match(qualificationTable(runs), /\| ifc \| none approved .* NOT_RUN \| NOT_RUN \| NOT_RUN \| NOT_RUN \|/);
});

const settings = process.env['SCENO_RECEIVERS'];
test('the applications give the recorded results again', { skip: settings ? false : 'SCENO_RECEIVERS is not set' }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'receivers-'));
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('apps/run.ts', import.meta.url)), settings!, join(folder, 'work'), join(folder, 'runs.json')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const now = JSON.parse(readFileSync(join(folder, 'runs.json'), 'utf8'));
    assert.deepEqual(now.runs.map((x: any) => [x.id, x.input, x.result]), runs.map((x) => [x.id, x.input, x.result]));
    assert.deepEqual(now.parsers, record.parsers);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
