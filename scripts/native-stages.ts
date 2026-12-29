/**
 * Where the time of one question about a mesh goes, and the reference on the same triangles (#221).
 * Every count is compared with the one from paper: a torus of n × m squares has nm vertices, 3nm edges and 2nm faces.
 *
 *   (cd native && cargo build --release --locked --all-targets)
 *   node bin/run.mjs scripts/native-stages.ts [largest number of faces] [receipt.json]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../src/core/digest.ts';
import { at, torus } from './native-benchmark.ts';
import { describe, encodeFrame, KEY_BYTES } from '../src/native/frame.ts';
import { callAsk, callNative, type Call } from '../src/native/program.ts';
import { PROTOCOL, type Request } from '../src/native/protocol.ts';

const native = fileURLToPath(new URL('../native/', import.meta.url)), reference = fileURLToPath(new URL('./native-benchmark.ts', import.meta.url)), SAMPLES = 20;
const most = Number(process.argv[2] ?? 100_000), file = process.argv[3], folder = mkdtempSync(join(tmpdir(), 'stages-')), rows: object[] = [];
const run = (command: string, args: readonly string[]) => { const r = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.status !== 0) throw new Error(`${command}: ${r.stderr}`); return JSON.parse(r.stdout) as Record<string, unknown>; };
const samples = async (f: () => unknown) => { const ms: number[] = []; for (let i = -3; i < SAMPLES; i++) { const t = performance.now(); await f(); if (i >= 0) ms.push(performance.now() - t); } return [at(ms, 0.5), at(ms, 0.95)]; };
/** One request with a fixed key and id, so that the bytes are the same each time. */
const KEY = Buffer.alloc(KEY_BYTES, 7), ID = '00000000-0000-4000-8000-000000000001', packed = (c: Call): Buffer => { const { tensors = [], ...rest } = callAsk(c), request: Request = { ...rest, protocol: PROTOCOL, kind: 'request', requestId: ID, cancellationId: ID, buffers: describe(tensors) }; return Buffer.concat(encodeFrame(request, tensors, KEY, 1).parts); };
try {
  for (const [n, m] of [[25, 20], [100, 50], [250, 200], [1000, 500]] as const) {
    const faces = 2 * n * m;
    if (faces > most) continue;
    const mesh = torus(n, m), paper: Record<string, unknown> = { vertices: n * m, edges: 3 * n * m, faces, components: 1, boundaryEdges: 0, nonManifoldEdges: 0, nonManifoldVertices: 0, inconsistentEdges: 0, degenerateFaces: 0, duplicateFaces: 0, watertight: true, genus: 1 };
    const wrong = (counts: Record<string, unknown>) => Object.keys(paper).filter((k) => counts[k] !== paper[k]);
    const flat = () => [Float64Array.from(mesh.vertices.flat()), Uint32Array.from(mesh.triangles.flat())] as const, [points, corners] = flat();
    const call: Call = { op: 'mesh.topology', sections: [{ tag: 1, kind: 'f64', data: points }, { tag: 2, kind: 'u32', data: corners }] }, pack = () => packed(call), bytes = pack(), path = join(folder, `${faces}`);
    writeFileSync(path, bytes);
    const ask = async (calls: readonly Call[]) => { if ((await callNative(`${native}target/release/sceno-native`, calls)).some((a) => a.what !== 0)) throw new Error('the native program refused'); };
    const inside = run(`${native}target/release/examples/stages`, [path, String(SAMPLES)]) as { p50p95: Record<string, [number, number]>; peakMb: number; counts: Record<string, unknown> };
    // The reference keeps exact examples of each defect in maps. Above 100,000 faces 20 samples of it take minutes.
    const ts = faces > 200_000 ? null : run(process.execPath, ['--disable-warning=ExperimentalWarning', '--max-old-space-size=12000', reference, 'one', String(n), String(m), 'topology', String(SAMPLES)]);
    const row = {
      faces, frameBytes: bytes.length, inputSha256: sha256(bytes), samples: SAMPLES, reference: ts && { p50: ts['p50'], p95: ts['p95'], peakMb: ts['peakMb'], wrong: wrong(ts) }, native: { ...inside.p50p95, peakMb: inside.peakMb, wrong: wrong(inside.counts) },
      caller: { flatten: await samples(flat), packAndHash: await samples(pack), startOfTheProgram: await samples(() => ask([])), wholeWithStart: await samples(() => ask([call])) },
    };
    rows.push(row);
    if (row.native.wrong.length || row.reference?.wrong.length) process.exitCode = 1;
    const ms = (x: unknown) => (x as number[]).map((v) => v.toFixed(2)).join(' / ');
    console.log(`${faces} faces, ${(bytes.length / 2 ** 20).toFixed(1)} MB`);
    for (const [k, v] of Object.entries({ ...inside.p50p95, ...row.caller })) console.log(`  ${k.padEnd(18)} ${ms(v)}`);
    console.log(`  reference          ${ts ? ms([ts['p50'], ts['p95']]) : 'not run'}\n  peak MB            native ${inside.peakMb}, reference ${ts ? (ts['peakMb'] as number).toFixed(0) : '-'}\n  wrong counts       native ${row.native.wrong.length}, reference ${row.reference ? row.reference.wrong.length : '-'}`);
  }
} finally { rmSync(folder, { recursive: true }); }
if (file) {
  const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8', cwd: native }).trim();
  writeFileSync(file, `${JSON.stringify({ commit: git('rev-parse', 'HEAD'), clean: git('status', '--porcelain') === '', at: new Date().toISOString(), cpu: cpus()[0]!.model, cores: cpus().length, node: process.version, rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8', cwd: native }).trim(), unit: 'ms, [p50, p95]', rows }, null, 1)}\n`);
}
