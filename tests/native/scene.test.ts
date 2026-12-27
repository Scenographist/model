// The native scene (#224) against the scene query (#25) and the product's own geometry, through the real program.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frame, readFrames } from '../../scripts/native-client.ts';
import { FIXTURES } from '../../src/scene/fixtures/index.ts';
import type { SourceRecords } from '../../src/scene/graph/index.ts';
import { askedOf, nativeScene, readAnswers, type NativeAnswer, type SceneAsked, type SceneQuestion } from '../../src/scene/query/native.ts';
import { openView, type View } from '../../src/scene/query/view.ts';
import type { ReadAuthority } from '../../src/scene/query/types.ts';
import { box, contract, needsProduct, sceneOf } from '../scene/support.ts';
import { exhibition, project, records } from '../scene/graph/support.ts';
import { assistant, everything, gist, without } from '../scene/query/support.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const native = program ? needsProduct : { skip: 'native/target has no sceno-native; run "cargo build --locked" in native/' };

const viewOf = async (r: SourceRecords, authority: ReadAuthority = everything) => openView(await project(r), 'reader-1', authority);
function call(view: View, questions: readonly SceneQuestion[], asked?: SceneAsked): NativeAnswer[] | string {
  const r = spawnSync(program!, [], { input: frame({ what: 5, id: 1, sections: nativeScene(view, questions, asked) }), maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr.toString());
  const [a] = readFrames(r.stdout);
  return a!.what === 0 ? readAnswers(a!.sections) : a!.sections.get(1)!.bytes.toString('utf8');
}
const ask = (view: View, ...questions: SceneQuestion[]): NativeAnswer[] => { const r = call(view, questions); assert.ok(typeof r !== 'string', String(r)); return r; };
/** The answer as one plain value. */
const plain = ({ fact: f }: NativeAnswer): unknown => (f.is === 'refused' ? `! ${f.code}` : f.is === 'metres' ? Number(f.metres.toFixed(6)) : f.is === 'contact' ? 0 : f.is === 'objects' ? f.ids : f);
const id = (s: string) => ({ id: s });
const cam = (aspect: string, focalLength: number, more: object) => box('cam-1', 0, 6, [0.2, 0.2, 0.3], { kind: 'camera', params: { sensorFormat: 'Full frame 3:2', sensorWidth: 36, sensorHeight: 24, focalLength, focusDistance: 4, aperture: 2.8, aspect }, position: { x: 0, y: 1.6, z: 6 }, ...more });

test('distances, gaps, hierarchy, light and frames are those of the scene query', native, async () => {
  const records_ = records({ live: exhibition(3, (s) => s.objects.push(box('shelf', 3, 4, [2, 0.4, 1.8], { rotation: { x: 0, y: 90, z: 0 }, parentId: 'plinth-b' }), box('tilted', -3, 4, [1, 2, 3], { rotation: { x: 20, y: 35, z: -50 }, position: { x: -3, y: 3, z: 4 } }))) });
  const { query } = await assistant(records_), view = await viewOf(records_), ids = [...view.entities.values()].filter((e) => e.kind === 'object').map((e) => e.nativeKey), pairs = ids.flatMap((a) => ids.filter((b) => b !== a).map((b) => [a, b] as const));
  let gaps = 0, lit = 0;
  const centres = ask(view, ...pairs.map(([of, to]) => ({ ask: 'centre-distance', of, to }) as const)), clear = ask(view, ...pairs.map(([of, to]) => ({ ask: 'clear-gap', of, to }) as const)), relative = ask(view, ...pairs.map(([of, to]) => ({ ask: 'relative', of, to }) as const));
  pairs.forEach(([a, b], i) => {
    assert.deepEqual([plain(centres[i]!)], gist(query({ kind: 'distance', between: [id(a), id(b)], measure: 'centres' })));
    assert.deepEqual(centres[i]!.witnesses, [a, b].sort());
    const gap = gist(query({ kind: 'distance', between: [id(a), id(b)], measure: 'clear-gap' }));
    // The reference refuses turned boxes, which the native side can measure.
    if (Array.isArray(gap)) { gaps++; assert.deepEqual([plain(clear[i]!)], gap, `${a} ${b}`); } else assert.equal(gap, '! unsupported-geometry');
    const [want] = gist(query({ kind: 'in-frame', of: id(a), frame: { relativeTo: id(b), axes: 'own' } })) as [{ x: number; y: number; z: number }], f = relative[i]!.fact;
    assert.ok(f.is === 'transform');
    [want.x, want.y, want.z].forEach((x, k) => assert.ok(Math.abs(x - f.origin[k as 0]) < 1e-6));
  });
  for (const o of ids) {
    const [up, down, light] = ask(view, { ask: 'ancestors', of: o }, { ask: 'children', of: o }, { ask: 'lit-by', of: o }) as [NativeAnswer, NativeAnswer, NativeAnswer], [above, below] = gist(query({ kind: 'hierarchy', of: id(o) })) as [string[], string[]];
    assert.deepEqual([plain(up), plain(down)], [above, below]);
    const said = query({ kind: 'lighting', of: id(o), ask: 'lit-by' });
    assert.ok(said.status === 'answered' && light.fact.is === 'lights');
    const inside = said.claims.filter((c) => c.value === 'yes').map((c) => c.ids[0]);
    assert.deepEqual(light.fact.lights.filter((l) => l.inside === true).map((l) => l.id), inside);
    lit += inside.length;
  }
  assert.ok(gaps >= 20 && lit >= 1, `${gaps} gaps, ${lit} lit`);
});

test('what a camera frames is what the scene query says, for every place and shape of its frame', native, async () => {
  const seen = new Set<unknown>();
  for (const [aspect, focal, turn] of [['16:9', 35, 0], ['4:3', 20, 15], ['1.85:1', 85, -30], ['2.39:1', 14, 170]] as const) {
    const records_ = records({ live: exhibition(3, (s) => {
      // A grid of turned boxes in front of, around and behind the camera.
      for (let i = 0; i < 45; i++) s.objects.push(box(`thing-${i}`, 0, 0, [0.3 + (i % 4) / 3, 0.3 + (i % 3) / 2, 0.4], { position: { x: (i % 5) * 3 - 4.5, y: 2 + (i % 3) * 0.7, z: Math.floor(i / 5) * 2 - 8 }, rotation: { x: i * 7, y: i * 31, z: i * 13 } }));
      s.objects.push(cam(aspect, focal, { rotation: { x: -5, y: turn, z: 3 } }));
    }) });
    const { query } = await assistant(records_), view = await viewOf(records_), camera = [...view.entities.values()].find((e) => e.kind === 'camera')!.nativeKey;
    const ids = [...view.entities.values()].filter((e) => e.kind === 'object' && e.nativeKey !== camera).map((e) => e.nativeKey), all = ask(view, ...ids.map((to) => ({ ask: 'in-frame', of: camera, to }) as const));
    ids.forEach((o, i) => {
      const said = query({ kind: 'camera', of: id(camera), subject: id(o) }), f = all[i]!.fact;
      assert.ok(said.status === 'answered' && f.is === 'frame', `${o} ${JSON.stringify(f)}`);
      assert.equal({ yes: 'whole', no: 'outside', partial: 'partly', unknown: 'undecided' }[said.claims[1]!.value as string], f.box, `${aspect} ${o}`);
      const depth = said.claims[2]?.value as { depthM: number } | undefined;
      if (depth) assert.ok(Math.abs(depth.depthM - f.depth) < 1e-6); else assert.ok(f.depth <= 1e-9);
      seen.add(f.box);
    });
  }
  assert.deepEqual([...seen].sort(), ['outside', 'partly', 'whole']);
});

test('what stands on the line from a camera is listed, and what is hidden from the reader is not', native, async () => {
  const live = (s: ReturnType<typeof exhibition>) => {
    s.objects.push(cam('16:9', 35, { position: { x: 0, y: 1.5, z: 9 } }), box('goal', 0, 0, [1, 1, 1], { position: { x: 0, y: 1.5, z: 0 } }), box('screen', 0, 0, [4, 0.2, 3], { provenance: 'exact', position: { x: 0, y: 1.5, z: 5 } }), box('sketch', 0, 0, [1, 0.2, 1], { provenance: 'visual only', position: { x: 0, y: 1.5, z: 3 } }));
  };
  const r = records({ live: exhibition(3, live) }), view = await viewOf(r), camera = [...view.entities.values()].find((e) => e.kind === 'camera')!.nativeKey, q = { ask: 'on-line', of: camera, to: 'goal' } as const;
  const [a] = ask(view, q), f = a!.fact;
  assert.ok(f.is === 'line' && a!.complete, JSON.stringify(a));
  assert.deepEqual(f.boxes.map((b) => [b.id, b.crosses, Number(b.metres.toFixed(9))]), [['screen', true, 3.9], ['sketch', 'undecided', 5.9]]);
  // For a reader who may not see the screen, the answer does not name it and says that it is not complete.
  const [b] = ask(await viewOf(r, without('object:screen')), q);
  assert.ok(b!.fact.is === 'line' && !b!.complete && !JSON.stringify(b).includes('screen'));
});

test('cues and their ticks are read from the score', native, async () => {
  const view = await viewOf(records());
  const [b, a, box_] = ask(view, { ask: 'cues', of: 'plinth-b' }, { ask: 'cues', of: 'plinth-a' }, { ask: 'bounds', of: 'plinth-b' }) as [NativeAnswer, NativeAnswer, NativeAnswer];
  assert.deepEqual(b.fact, { is: 'cues', cues: [{ id: 'cue-1', tick: 96_000 }] });
  assert.deepEqual(a.fact, { is: 'cues', cues: [] });
  // A box 0.8 by 0.8 by 1 m on the floor at x = 5.
  const f = box_.fact;
  assert.ok(f.is === 'box');
  [...f.min, ...f.max].forEach((x, i) => assert.ok(Math.abs(x - [4.6, 0, -0.4, 5.4, 1, 0.4][i]!) < 1e-12));
});

test('every golden scene goes through, and its boxes contain the corners the product gives', native, async () => {
  const c = await contract();
  let scenes = 0, objects = 0;
  for (const f of FIXTURES) if (f.input.kind === 'scene') {
    const live = f.input.scene as unknown as { id: string; projectId: string }, read = c.readScene(live);
    if (!read.ok) continue;
    const scene = read.value, view = await viewOf({ projectId: scene.projectId, sceneId: scene.id, live, asOf: '2026-12-24T00:00:00Z' });
    const boxes = ask(view, ...scene.objects.map((o) => ({ ask: 'bounds', of: o.id }) as const)), worlds = ask(view, ...scene.objects.map((o) => ({ ask: 'world', of: o.id }) as const));
    scenes++;
    scene.objects.forEach((o, i) => {
      const b = boxes[i]!.fact, w = worlds[i]!.fact, near = 1e-9;
      assert.ok(b.is === 'box' && w.is === 'transform');
      assert.deepEqual(w.origin, [o.position.x, o.position.y, o.position.z]);
      // Corners worked out here, one turn after the other.
      const turn = ([x, y, z]: number[]) => {
        const [a, e, g] = [o.rotation.x, o.rotation.y, o.rotation.z].map((d) => (d * Math.PI) / 180) as [number, number, number];
        [y, z] = [y! * Math.cos(a) - z! * Math.sin(a), y! * Math.sin(a) + z! * Math.cos(a)];
        [x, z] = [x! * Math.cos(e) + z! * Math.sin(e), -x! * Math.sin(e) + z! * Math.cos(e)];
        [x, y] = [x! * Math.cos(g) - y! * Math.sin(g), x! * Math.sin(g) + y! * Math.cos(g)];
        return [x + o.position.x, y + o.position.y, z! + o.position.z];
      };
      const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => turn([(x * o.size.width) / 2, (y * o.size.height) / 2, (z * o.size.depth) / 2]))));
      for (const k of [0, 1, 2] as const) { assert.ok(Math.abs(b.min[k] - Math.min(...corners.map((p) => p[k]!))) < near); assert.ok(Math.abs(b.max[k] - Math.max(...corners.map((p) => p[k]!))) < near); }
      objects++;
    });
  }
  assert.ok(scenes >= 5 && objects >= 20, `${scenes} scenes, ${objects} objects`);
});

test('what a reader may not see is refused or marked, and cannot be told apart from what is not there', native, async () => {
  const hidden = await viewOf(records(), without('object:lamp-1')), [gone, never, lit, own] = ask(hidden, { ask: 'world', of: 'lamp-1' }, { ask: 'world', of: 'no-such-thing' }, { ask: 'lit-by', of: 'plinth-b' }, { ask: 'world', of: 'plinth-b' }) as NativeAnswer[];
  assert.deepEqual(gone, never);
  assert.equal(plain(gone!), '! NOT_FOUND');
  assert.deepEqual([lit!.fact, lit!.complete, own!.complete], [{ is: 'lights', lights: [] }, false, false]);
  // A visible child of a hidden parent.
  const child = await viewOf(records(), without('object:wall-1'));
  assert.deepEqual(ask(child, { ask: 'ancestors', of: 'door-1' }, { ask: 'local', of: 'door-1' }).map(plain), ['! WITHHELD', '! WITHHELD']);
  // The object without its shape.
  const shapeless = await viewOf(records(), without('geometry:plinth-a'));
  assert.deepEqual(ask(shapeless, { ask: 'world', of: 'plinth-a' }, { ask: 'clear-gap', of: 'plinth-b', to: 'plinth-a' }, { ask: 'lit-by', of: 'plinth-a' }).map(plain), ['! WITHHELD', '! WITHHELD', '! WITHHELD']);
  // A cue whose track is hidden still exists; what it changes does not show.
  const track = await viewOf(records(), without('track:track-1')), [cues] = ask(track, { ask: 'cues', of: 'plinth-b' });
  assert.deepEqual([cues!.fact, cues!.complete], [{ is: 'cues', cues: [] }, false]);
});

test('nothing that is sent out names a hidden thing', native, async () => {
  const view = await viewOf(records(), without('object:wall-1', 'object:lamp-1', 'cue:cue-1', 'track:track-1')), sent = Buffer.concat(nativeScene(view, []).map((s) => Buffer.from(s.data.buffer, s.data.byteOffset, s.data.byteLength))).toString('latin1');
  for (const name of ['wall-1', 'lamp-1', 'cue-1', 'track-1']) assert.equal(sent.includes(name), false, name);
  assert.ok(sent.includes('plinth-b'));
  // Moving what is hidden changes no answer.
  const moved = await viewOf(records({ live: exhibition(3, (s) => { (s.objects.find((o) => o.id === 'lamp-1')!.position as { x: number }).x = -4; }) }), without('object:wall-1', 'object:lamp-1', 'cue:cue-1', 'track:track-1'));
  const all: SceneQuestion[] = ['plinth-a', 'plinth-b', 'door-1', 'lamp-1'].flatMap((of) => (['world', 'children', 'ancestors', 'lit-by', 'cues'] as const).map((q) => ({ ask: q, of })));
  assert.deepEqual(ask(view, ...all), ask(moved, ...all));
});

test('an older revision, changed rights and another project get no answer at all', native, async () => {
  const view = await viewOf(records()), now = askedOf(view), q: SceneQuestion[] = [{ ask: 'world', of: 'plinth-a' }];
  const revoked = askedOf(await viewOf(records(), without('geometry:plinth-a')));
  assert.equal(revoked.sceneDigest, now.sceneDigest);
  assert.deepEqual([{ ...now, revision: 2 }, { ...now, sceneDigest: 'a'.repeat(64) }, revoked, { ...now, projectId: 'project-2' }, { ...now, sceneId: 'scene-2' }].map((asked) => call(view, q, asked)), ['STALE', 'STALE', 'STALE', 'NOT_FOUND', 'NOT_FOUND']);
  assert.ok(Array.isArray(call(view, q, now)));
});

test('a loop, a lost parent and damaged columns are refused', native, async () => {
  const view = await viewOf(records({ live: sceneOf([box('a', 0, 0), box('b', 2, 0, [1, 1, 1], { parentId: 'a' })]) })), at = `${view.graph.projectId}/${view.graph.sceneId}#object:`;
  // The product refuses both, so they are put into the graph by hand.
  const loop: View = { ...view, edges: [...view.edges, { ...view.edges.find((e) => e.kind === 'child-of')!, from: `${at}a`, to: `${at}b` }] };
  assert.equal(call(loop, []), 'MALFORMED_INPUT');
  const lost = nativeScene(view, []).map((s) => (s.tag === 14 ? { ...s, data: Uint32Array.from(s.data as Uint32Array).fill(99, 2, 3) } : s));
  const damaged = [lost, ...[11, 12, 13, 14, 15, 20, 23].map((tag) => nativeScene(view, []).map((s) => (s.tag === tag ? { ...s, data: s.kind === 'u32' ? Uint32Array.of(7, 1) : s.kind === 'f64' ? Float64Array.of(1) : BigUint64Array.of(1n) } : s)))];
  const r = spawnSync(program!, [], { input: Buffer.concat(damaged.map((sections, i) => frame({ what: 5, id: i, sections }))) });
  assert.deepEqual(readFrames(r.stdout).map((a) => a.sections.get(1)!.bytes.toString()), damaged.map(() => 'MALFORMED_INPUT'));
});
