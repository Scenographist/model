/** Reading a GLB in Rust and in TypeScript: node bin/run.mjs scripts/native-glb-benchmark.ts <sceno-native>. One case per process, so that the peak of memory belongs to it. */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlb } from '../src/production/receivers/read-glb.ts';
import { frame, readFrames } from './native-client.ts';

/** `nodes` places of one closed box whose sides are grids of `side` × `side` squares, each side with vertices of its own. */
function file(side: number, nodes: number): Uint8Array {
  const n = side + 1, points = new Float32Array(6 * n * n * 3), corners = new Uint32Array(6 * side * side * 6);
  let c = 0;
  for (let f = 0; f < 6; f++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = f * n * n + i * n + j, p = [i / side - 0.5, j / side - 0.5, 0.5];
    // Three turns of the axes keep the side outward, and the point reflection with swapped axes gives the other three.
    const q = f < 3 ? p : [p[1]!, p[0]!, -0.5];
    points.set([q[f % 3]!, q[(f + 1) % 3]!, q[(f + 2) % 3]!], 3 * k);
    if (i < side && j < side) { corners.set([k, k + n, k + n + 1, k, k + n + 1, k + 1], c); c += 6; }
  }
  const json = JSON.stringify({ asset: { version: '2.0' }, nodes: Array.from({ length: nodes }, (_, i) => ({ name: `n${i}`, mesh: 0, translation: [i % 100, 0, Math.floor(i / 100)], extras: { id: `o${i}` } })), meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }], accessors: [{ bufferView: 0, componentType: 5126, count: points.length / 3, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }, { bufferView: 1, componentType: 5125, count: corners.length, type: 'SCALAR' }], bufferViews: [{ buffer: 0, byteLength: points.byteLength }, { buffer: 0, byteOffset: points.byteLength, byteLength: corners.byteLength }], buffers: [{ byteLength: points.byteLength + corners.byteLength }] });
  const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4)), word = (...x: number[]) => Buffer.from(Uint32Array.from(x).buffer), data = [Buffer.from(points.buffer), Buffer.from(corners.buffer)], size = points.byteLength + corners.byteLength;
  return Buffer.concat([word(0x46546c67, 2, 28 + text.length + size, text.length, 0x4e4f534a), text, word(size, 0x004e4942), ...data]);
}
const CASES = { '10,000 faces, 1 node': [29, 1], '100,000 faces, 1 node': [91, 1], '1,000,000 faces, 1 node': [288, 1], '12 faces, 10,000 nodes': [1, 10_000], '12 faces, 100,000 nodes': [1, 100_000] } as const;
const at = (ms: number[], q: number) => [...ms].sort((a, b) => a - b)[Math.min(ms.length - 1, Math.floor(q * ms.length))]!.toFixed(1);

const peak = () => Number(/VmHWM:\s+(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))![1]) / 1024;

if (process.argv[3] === '--write') {
  // For `measure_glb`, which reads without the process boundary.
  Object.values(CASES).forEach(([side, nodes], i) => writeFileSync(join(process.argv[4]!, `case-${i}.glb`), file(side, nodes)));
} else if (process.argv[3] === '--reference') {
  const [side, nodes] = CASES[process.argv[4] as keyof typeof CASES], f = file(side, nodes), before = peak(), ms: number[] = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); readGlb(f); ms.push(performance.now() - t); }
  console.log(`p50 ${at(ms, 0.5)} ms, p95 ${at(ms, 0.95)} ms, peak +${(peak() - before).toFixed(0)} MB`);
} else {
  const program = process.argv[2]!;
  console.log(`${cpus()[0]!.model}, Node ${process.version}`);
  for (const [name, [side, nodes]] of Object.entries(CASES)) {
    const f = file(side, nodes);
    console.log(`${name}, ${(f.length / 1e6).toFixed(1)} MB`);
    for (const [look, what] of ['data only', 'with topology', 'with solid and volume'].entries()) {
      const input = frame({ what: 9, id: 1, sections: [{ tag: 1, kind: 'bytes', data: f }, { tag: 2, kind: 'u32', data: Uint32Array.of(look) }] }), ms: number[] = [];
      for (let i = 0; i < 5; i++) { const t = performance.now(), r = spawnSync(program, [], { input, maxBuffer: 2 ** 30 }); ms.push(performance.now() - t); if (i === 0) { const a = readFrames(r.stdout)[0]!; if (a.what) throw new Error(a.sections.get(2)!.bytes.toString()); if (look === 2) { const s = JSON.parse(a.sections.get(1)!.bytes.toString()).meshes[0].surface; if (Math.abs(s.volumeM3?.[0] - 1) > 1e-6) throw new Error(`a unit box has ${JSON.stringify(s)}`); } } }
      console.log(`  native, ${what}: p50 ${at(ms, 0.5)} ms, p95 ${at(ms, 0.95)} ms`);
    }
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/run.mjs', import.meta.url)), fileURLToPath(import.meta.url), program, '--reference', name], { encoding: 'utf8' });
    console.log(`  readGlb: ${r.stdout.trim() || r.stderr.split('\n').find((l) => /Refusal|Error/.test(l))}`);
  }
}
