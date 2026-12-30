/** One synthetic scene, asked by both sides (#224). Needs a release build and SCENO_PRODUCT_PATH. `node bin/run.mjs scripts/native-scene-benchmark.ts [objects]` */
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { askedOf, nativeScene, readAnswers, type SceneQuestion } from '../src/scene/query/native.ts';
import { readChanges, sceneChanges } from '../src/scene/query/changes.ts';
import { compareGraphs } from '../src/scene/graph/history.ts';
import { openView } from '../src/scene/query/view.ts';
import { callNative } from '../src/native/program.ts';
import { box, sceneOf } from '../tests/scene/support.ts';
import { project, records } from '../tests/scene/graph/support.ts';
import { assistant, everything } from '../tests/scene/query/support.ts';

const n = Number(process.argv[2] ?? 500), RUNS = 9, side = Math.ceil(Math.sqrt(n)), name = (i: number) => `box-${i}`;
const live = sceneOf(Array.from({ length: n }, (_, i) => box(name(i), i % side, Math.floor(i / side), [0.5, 0.5, 1], { parentId: i % 8 ? name(i - (i % 8)) : null, rotation: { x: 0, y: 90 * (i % 4), z: 0 } })), { bounds: { width: 2 * side + 4, depth: 2 * side + 4, height: 6 } });
const all = records({ live }), graph = await project(all), { query } = await assistant(all), pairs = Array.from({ length: n }, (_, i) => [name(i), name((i * 7919 + 1) % n)] as const).filter(([a, b]) => a !== b);
const questions: SceneQuestion[] = pairs.map(([of, to]) => ({ ask: 'clear-gap', of, to }));
const median = async (f: () => unknown, runs = RUNS) => { const t: number[] = []; for (let i = 0; i < runs; i++) { const s = performance.now(); await f(); t.push(performance.now() - s); } t.sort((a, b) => a - b); return { p50: Number(t[runs >> 1]!.toFixed(1)), p95: Number(t[Math.ceil(runs * 0.95) - 1]!.toFixed(1)), runs }; };
const program = fileURLToPath(new URL('../native/target/release/sceno-native', import.meta.url)), view = openView(graph, 'r', everything);
const ask = async (qs: readonly SceneQuestion[]) => { const [a] = await callNative(program, [{ op: 'scene.ask', sections: nativeScene(view, qs) }]); if (a?.what !== 0) throw new Error(a?.sections.get(1)?.bytes.toString() ?? 'no answer'); return readAnswers(a.sections); };
// The next revision: every tenth thing is 25 cm to the side.
const later = structuredClone(live);
later.revision++;
later.objects.forEach((o, i) => { if (i % 10 === 0) (o.position as { x: number }).x += 0.25; });
const next = openView(await project(records({ live: later })), 'r', everything), asked = [askedOf(view), askedOf(next)] as const, sections = sceneChanges(view, next);
const bytesOf = (xs: readonly { data: ArrayBufferView }[]) => xs.reduce((n, x) => n + x.data.byteLength, 0);
const changes = async () => { const [a] = await callNative(program, [{ op: 'scene.changes', sections: sceneChanges(view, next) }]); if (a?.what !== 0) throw new Error(a?.sections.get(1)?.bytes.toString() ?? 'no answer'); return { found: readChanges(a.sections, asked).changes.length, bytesOut: a.sections.get(1)!.bytes.length }; };
const sample = pairs.slice(0, 50);
console.log(JSON.stringify({
  objects: n, questions: questions.length, node: process.version,
  referencePerQuestionMs: { note: `mean over ${sample.length} questions; every question opens the reader's view again`, ...(await (async () => { const t = await median(() => sample.forEach(([a, b]) => query({ kind: 'distance', between: [{ id: a }, { id: b }], measure: 'clear-gap' })), 5); return { p50: t.p50 / sample.length, p95: t.p95 / sample.length }; })()) },
  openViewMs: await median(() => { openView(graph, 'r', everything); }), columnsMs: await median(() => { nativeScene(view, questions); }),
  nativeWholeBatchMs: await median(() => ask(questions)), nativeOneQuestionMs: await median(() => ask(questions.slice(0, 1))),
  changes: { ...(await changes()), bytesIn: bytesOf(sections), columnsMs: await median(() => sceneChanges(view, next)), nativeMs: await median(changes, 21), graphComparisonMs: await median(() => compareGraphs(graph, next.graph)) },
}, null, 1));
