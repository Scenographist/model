// Node trees with turned, stretched and mirrored parents: our GLB reader against three.js (#29).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readGlb } from '../../../src/production/receivers/read-glb.ts';
import { random, three, threeSkip } from '../../scene/three.ts';

function glb(json: unknown, bin: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json)), room = (text.length + 3) & ~3, out = new Uint8Array(28 + room + bin.length).fill(32), v = new DataView(out.buffer);
  [0x46546c67, 2, out.length, room, 0x4e4f534a].forEach((x, i) => v.setUint32(4 * i, x, true));
  out.set(text, 20); v.setUint32(20 + room, bin.length, true); v.setUint32(24 + room, 0x004e4942, true); out.set(bin, 28 + room);
  return out;
}

test('800 random node trees: every node and vertex is where three.js puts it', { skip: threeSkip }, async () => {
  const T = await three(), r = random(29), seen = { nodes: 0, deep: 0, mirrored: 0 };
  for (let k = 0; k < 800; k++) {
    const points = new Float32Array(Array.from({ length: 12 }, () => r.between(-2, 2))), nodes: Record<string, any>[] = [], objects: any[] = [], roots: number[] = [];
    for (let i = 0, count = 1 + r.int(7); i < count; i++) {
      const o = new T.Object3D(), stretch = () => r.pick([1, 1, 1, 1, -1]) * r.between(0.1, 3);
      o.quaternion.set(r.between(-1, 1), r.between(-1, 1), r.between(-1, 1), r.between(0.1, 1)).normalize(); o.position.set(r.between(-9, 9), r.between(-9, 9), r.between(-9, 9)); o.scale.set(stretch(), stretch(), stretch());
      nodes.push({ extras: { id: `n${i}` }, translation: o.position.toArray(), rotation: o.quaternion.toArray(), scale: o.scale.toArray(), mesh: 0 }); objects.push(o);
      if (i && r.next() < 0.85) { const up = r.int(i); (nodes[up]!['children'] ??= []).push(i); objects[up].add(o); if (objects[up].parent) seen.deep++; } else roots.push(i);
    }
    const read = readGlb(glb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: roots }], nodes, meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteLength: 48 }], buffers: [{ byteLength: 48 }] }, new Uint8Array(points.buffer)));
    assert.deepEqual([read.problems, read.items.length], [[], nodes.length]);
    objects.forEach((o, i) => {
      o.updateWorldMatrix(true, false);
      const it = read.items.find((x) => x.id === `n${i}`)!, near = (a: readonly number[], b: { toArray(): number[] }) => Math.hypot(...b.toArray().map((x, n) => x - a[n]!)) < 1e-9;
      assert.ok(near(it.position!, new T.Vector3().setFromMatrixPosition(o.matrixWorld)), `tree ${k}, node ${i}: position`);
      for (let j = 0; j < 4; j++) { const v = new T.Vector3().fromArray(points, 3 * j).applyMatrix4(o.matrixWorld); assert.ok(it.corners!.some((c) => near(c, v)), `tree ${k}, node ${i}: vertex ${j}`); }
      seen.nodes++; if (o.matrixWorld.determinant() < 0) seen.mirrored++;
    });
  }
  assert.ok(seen.nodes > 2000 && seen.deep > 500 && seen.mirrored > 500, JSON.stringify(seen));
});
