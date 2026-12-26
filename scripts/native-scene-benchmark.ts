/** One synthetic scene, asked by both sides (#224). Needs a release build and SCENO_PRODUCT_PATH. `node bin/run.mjs scripts/native-scene-benchmark.ts [objects]` */
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { nativeScene, readAnswers, type SceneQuestion } from '../src/scene/query/native.ts';
import { openView } from '../src/scene/query/view.ts';
import { frame, readFrames } from './native-client.ts';
import { box, sceneOf } from '../tests/scene/support.ts';
import { project, records } from '../tests/scene/graph/support.ts';
import { assistant, everything } from '../tests/scene/query/support.ts';

const n = Number(process.argv[2] ?? 500), RUNS = 9, side = Math.ceil(Math.sqrt(n)), name = (i: number) => `box-${i}`;
const live = sceneOf(Array.from({ length: n }, (_, i) => box(name(i), i % side, Math.floor(i / side), [0.5, 0.5, 1], { parentId: i % 8 ? name(i - (i % 8)) : null, rotation: { x: 0, y: 90 * (i % 4), z: 0 } })), { bounds: { width: 2 * side + 4, depth: 2 * side + 4, height: 6 } });
const all = records({ live }), graph = await project(all), { query } = await assistant(all), pairs = Array.from({ length: n }, (_, i) => [name(i), name((i * 7919 + 1) % n)] as const).filter(([a, b]) => a !== b);
const questions: SceneQuestion[] = pairs.map(([of, to]) => ({ ask: 'clear-gap', of, to }));
const median = (f: () => void, runs = RUNS) => { const t = Array.from({ length: runs }, () => { const s = performance.now(); f(); return performance.now() - s; }).sort((a, b) => a - b); return { p50: Number(t[runs >> 1]!.toFixed(1)), p95: Number(t[Math.ceil(runs * 0.95) - 1]!.toFixed(1)), runs }; };
const program = fileURLToPath(new URL('../native/target/release/sceno-native', import.meta.url)), view = openView(graph, 'r', everything);
const ask = (qs: readonly SceneQuestion[]) => { const r = spawnSync(program, [], { input: frame({ what: 5, id: 1, sections: nativeScene(view, qs) }), maxBuffer: 1 << 28 }), [a] = readFrames(r.stdout); if (a?.what !== 0) throw new Error(a?.sections.get(1)?.bytes.toString() ?? r.stderr.toString()); return readAnswers(a.sections); };
const sample = pairs.slice(0, 50);
console.log(JSON.stringify({
  objects: n, questions: questions.length, node: process.version,
  referencePerQuestionMs: { note: `mean over ${sample.length} questions; every question opens the reader's view again`, ...(() => { const t = median(() => sample.forEach(([a, b]) => query({ kind: 'distance', between: [{ id: a }, { id: b }], measure: 'clear-gap' })), 5); return { p50: t.p50 / sample.length, p95: t.p95 / sample.length }; })() },
  openViewMs: median(() => { openView(graph, 'r', everything); }), columnsMs: median(() => { nativeScene(view, questions); }),
  nativeWholeBatchMs: median(() => { ask(questions); }), nativeOneQuestionMs: median(() => { ask(questions.slice(0, 1)); }),
}, null, 1));
