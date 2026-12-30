import assert from 'node:assert/strict';
import { grid } from '../src/bench/native/buffer-grid.ts';
import { fastBoxes, flat, latticeBoxes, tensorsSha256 } from '../src/bench/native/exercises.ts';
import { frameAnswer, frameMesh } from '../src/bench/native/workloads.ts';
import type { Scope } from '../src/native/buffer-session.ts';
import { tensor, type Tensor } from '../src/native/frame.ts';
import { sectionsOf, sectionTensor } from '../src/native/program.ts';
import { askedOf, nativeScene, readAnswers, sceneQuestions, type SceneQuestion } from '../src/scene/query/native.ts';
import { openView } from '../src/scene/query/view.ts';
import type { Aabb } from '../src/spatial/geometry/bounds.ts';
import type { P3 } from '../src/spatial/geometry/exact.ts';
import { boxColumns, readFound } from '../src/spatial/geometry/native-boxes.ts';
import { exhibition, project, records } from '../tests/scene/graph/support.ts';
import { everything } from '../tests/scene/query/support.ts';

export type Workload =
  | { id: string; kind: 'mesh'; size: number; outer: number; inner: number }
  | { id: string; kind: 'boxes'; size: number; side: number; shape: 'even' | 'clustered' | 'rails' }
  | { id: string; kind: 'scene'; size: number };

export interface SequenceFixture {
  readonly scope: Scope;
  readonly capability: 'mesh.topology' | 'boxes.ask' | 'scene.ask';
  readonly geometry: readonly Tensor[];
  readonly questions: (from: number, count: number) => readonly Tensor[];
  readonly direct?: (from: number, count: number) => readonly Tensor[];
  readonly decode: (tensors: readonly Tensor[]) => readonly unknown[];
  readonly expected: readonly unknown[] | null;
  readonly indexed?: () => (count: number) => readonly unknown[];
}

export const random = (seed: number) => (n: number): number => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) % n;
};

const scope = (revision: number): Scope => ({
  accountId: 'sequence-fixture', projectId: 'sequence-fixture', purpose: 'sequence-benchmark',
  scene: { sceneId: 'sequence-fixture', baseRevision: revision, snapshotSha256: String(revision % 10).repeat(64) },
});

function meshes(w: Extract<Workload, { kind: 'mesh' }>, seed: number, count: number, revision: number): SequenceFixture {
  const { positions, triangles } = frameMesh(w.outer, w.inner);
  assert.equal(triangles.length / 3, w.size);
  const pick = random(seed);
  const trianglesInOrder = new Uint32Array(triangles.length);
  const offset = pick(w.size);
  for (let i = 0; i < w.size; i++) {
    const source = 3 * ((offset + i) % w.size), turn = pick(3);
    for (let j = 0; j < 3; j++) trianglesInOrder[i * 3 + j] = triangles[source + (j + turn) % 3]!;
  }
  const { volume: _volume, ...want } = frameAnswer(w.outer, w.inner);
  const expected = {
    ...want, boundaryEdges: 0, nonManifoldEdges: 0, nonManifoldVertices: 0, inconsistentEdges: 0,
    degenerateFaces: 0, duplicateFaces: 0, unusedVertices: 0, coincidentVertices: 0, eulerCharacteristic: 0,
  };
  return {
    scope: scope(revision), capability: 'mesh.topology',
    geometry: [tensor('data_1', 'f64', [positions.length], positions), tensor('data_2', 'u32', [triangles.length], trianglesInOrder)],
    questions: () => [],
    expected: Array.from({ length: count }, () => expected),
    decode: (tensors) => {
      const sections = sectionsOf(tensors), b = sections.get(1)!.bytes;
      assert.equal(sections.size, 1);
      assert.equal(b.length, 128);
      const n = (i: number) => Number(b.readBigUInt64LE(8 * i));
      return [{
        vertices: n(0), edges: n(1), faces: n(2), components: n(3), boundaryEdges: n(4), nonManifoldEdges: n(5),
        nonManifoldVertices: n(6), inconsistentEdges: n(7), degenerateFaces: n(8), duplicateFaces: n(9),
        unusedVertices: n(10), coincidentVertices: n(11), eulerCharacteristic: Number(b.readBigInt64LE(96)),
        watertight: n(13) === 1, genus: n(14) ? Number(b.readBigInt64LE(120)) : null,
      }];
    },
  };
}

function boxes(w: Extract<Workload, { kind: 'boxes' }>, seed: number, count: number, revision: number): SequenceFixture {
  const original = latticeBoxes({ side: w.side, corners: [] }).boxes;
  assert.equal(original.length, w.size);
  const geometry = new Float64Array(6 * original.length);
  for (const [i, b] of original.entries()) {
    const gap = w.shape === 'clustered' ? Math.floor(b.min[0] / 12) * 9 : 0;
    geometry.set([b.min[0] + gap, b.min[1], b.min[2], b.max[0] + gap, b.max[1], b.max[2] + (w.shape === 'rails' ? 8 : 0)], i * 6);
  }
  const pick = random(seed);
  const asked: Aabb[] = Array.from({ length: count }, () => {
    const at = pick(w.size) * 6;
    const min: P3 = [geometry[at]! + pick(2), geometry[at + 1]!, geometry[at + 2]!];
    return { min, max: [min[0] + 3, min[1] + 3, min[2] + 3] };
  });
  const put = (t: Float64Array) => tensor('data_1', 'f64', [t.length], t);
  const layers = new Uint32Array(w.size).fill(1);
  const askedFlat = flat(asked);
  // A separate flat scan finds the candidates. Closed-interval contact is then counted directly.
  const witnesses = (rows: number[][], questions: Float64Array) => rows.map((row, i) => row.map((item) => {
    const touching = [0, 1, 2].some((d) =>
      geometry[item * 6 + d] === questions[i * 6 + d + 3] || geometry[item * 6 + d + 3] === questions[i * 6 + d]);
    return { item, value: 0, touching };
  }));
  return {
    scope: scope(revision), capability: 'boxes.ask',
    geometry: [put(geometry), tensor('data_2', 'u32', [layers.length], layers)],
    questions: (from, length) => boxColumns([], asked.slice(from, from + length).map((box) => ({ ask: 'overlap', box }))).slice(2).map(sectionTensor),
    expected: witnesses(fastBoxes(geometry, askedFlat), askedFlat),
    decode: (tensors) => readFound(sectionsOf(tensors)),
    indexed: () => {
      const index = grid(geometry);
      return (length) => {
        const part = askedFlat.subarray(0, length * 6);
        return witnesses(index(part), part);
      };
    },
  };
}

async function scene(seed: number, count: number, revision: number): Promise<SequenceFixture> {
  const view = await openView(await project(records({ live: exhibition(revision) })), 'reader-1', everything);
  const asked = askedOf(view), pick = random(seed);
  const objects = [...view.entities.values()].filter((e) => e.kind === 'object').map((e) => e.nativeKey);
  const variants = objects.flatMap((of): SceneQuestion[] => [
    { ask: 'world', of }, { ask: 'lit-by', of }, { ask: 'rules', of },
    ...objects.map((to) => ({ ask: 'clear-gap' as const, of, to })),
  ]);
  assert.ok(variants.length);
  const questions = Array.from({ length: count }, () => variants[pick(variants.length)]!);
  return {
    scope: {
      ...scope(revision), projectId: asked.projectId,
      scene: { sceneId: asked.sceneId, baseRevision: asked.revision, snapshotSha256: asked.sceneDigest },
    },
    capability: 'scene.ask',
    geometry: nativeScene(view, []).filter((c) => c.tag !== 23).map(sectionTensor),
    questions: (from, length) => sceneQuestions(questions.slice(from, from + length)).map(sectionTensor),
    direct: (from, length) => nativeScene(view, questions.slice(from, from + length)).map(sectionTensor),
    expected: null,
    decode: (tensors) => readAnswers(sectionsOf(tensors)),
  };
}

export async function makeFixture(w: Workload, seed: number, count: number, revision: number): Promise<SequenceFixture> {
  return w.kind === 'mesh' ? meshes(w, seed, count, revision) : w.kind === 'boxes' ? boxes(w, seed, count, revision) : scene(seed, count, revision);
}

export const fixtureDigest = (f: SequenceFixture, length: number): string =>
  tensorsSha256([...f.geometry, ...f.questions(0, length)]);
