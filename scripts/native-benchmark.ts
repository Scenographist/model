/**
 * Topology, volume and solid check on one torus: the TypeScript reference, the
 * native kernel in its own process, and the native program through its frames.
 *
 *   (cd native && cargo build --release --locked --all-targets)
 *   node bin/run.mjs scripts/native-benchmark.ts [largest number of faces] [receipt.json]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { signedVolumeQ, solidDefect, topology, type Mesh } from '../src/spatial/geometry/mesh.ts';
import { callNative, type Call } from '../src/native/program.ts';

const native = fileURLToPath(new URL('../native/', import.meta.url)), here = fileURLToPath(import.meta.url);
export function torus(n: number, m: number): Mesh {
  const vertices: [number, number, number][] = [], triangles: [number, number, number][] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const a = (2 * Math.PI * i) / n, b = (2 * Math.PI * j) / m, r = 3 + Math.cos(b);
    vertices.push([r * Math.cos(a), Math.sin(b), -r * Math.sin(a)]);
    const p = i * m + j, q = ((i + 1) % n) * m + j, s = ((i + 1) % n) * m + ((j + 1) % m), u = i * m + ((j + 1) % m);
    triangles.push([p, q, s], [p, s, u]);
  }
  return { vertices, triangles };
}
const time = (f: () => unknown) => { const t = performance.now(), result = f(); return { ms: performance.now() - t, result }; };
export const at = (xs: readonly number[], share: number) => [...xs].sort((a, b) => a - b)[Math.min(Math.floor(xs.length * share), xs.length - 1)]!;
const middle = (xs: number[]) => at(xs, 0.5);

if (process.argv[1] === here && process.argv[2] === 'one') {
  // One reference measurement in a process of its own.
  const [n, m, what, repeats] = [Number(process.argv[3]), Number(process.argv[4]), process.argv[5]!, Number(process.argv[6])], mesh = torus(n, m), before = process.resourceUsage().maxRSS / 1024;
  const f = { topology: () => topology(mesh), volume: () => ({ volume: signedVolumeQ(mesh).toNumber() }), solid: () => ({ volume: solidDefect(mesh) === null ? signedVolumeQ(mesh).toNumber() : null }) }[what]!;
  const runs = Array.from({ length: repeats }, () => time(f));
  console.log(JSON.stringify({ faces: mesh.triangles.length, what, repeats, p50: middle(runs.map((r) => r.ms)), ...(repeats >= 20 ? { p95: at(runs.map((r) => r.ms), 0.95) } : {}), meshMb: before, peakMb: process.resourceUsage().maxRSS / 1024, ...(runs[0]!.result as object), ...(what === 'topology' ? { faces: mesh.triangles.length } : {}) }));
} else if (process.argv[1] === here) {
  const most = Number(process.argv[2] ?? 100_000), file = process.argv[3], rows: unknown[] = [], calls: unknown[] = [], out = (command: string, args: string[]) => { const r = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${r.stderr}`); return JSON.parse(r.stdout) as Record<string, number>; };
  console.log(`${cpus()[0]!.model}, ${cpus().length} cores, ${(totalmem() / 2 ** 30).toFixed(0)} GB, Node ${process.version}`);
  console.log('| Faces | Question | Reference | Native p50 | p95 | Faces a second | Faster by | Reference peak | Native peak | Same answer |\n|---|---|---|---|---|---|---|---|---|---|');
  // The reference compares every pair of faces for a solid, and refuses more than 632 faces.
  for (const [n, m] of [[20, 15], [25, 20], [100, 50], [250, 200], [1000, 500]] as const) for (const what of ['topology', 'volume', 'solid']) {
    if (2 * n * m > most) continue;
    const runs = 2 * n * m > 200_000 ? 1 : 3, a = what === 'solid' && 2 * n * m > 632 ? null : out(process.execPath, ['--max-old-space-size=12000', here, 'one', String(n), String(m), what, String(runs)]), b = out(`${native}target/release/examples/measure`, [String(n), String(m), what, 2 * n * m > 200_000 ? '9' : '41']);
    rows.push({ reference: a, native: b });
    const same = !a ? 'no reference' : what === 'topology' ? a['watertight'] === b['watertight'] && a['genus'] === b['genus'] : Math.abs(a['volume']! - b['volume']!) <= 4e-16 * Math.abs(a['volume']!);
    if (same === false) process.exitCode = 1;
    console.log(`| ${b['faces']} | ${what} | ${a ? `${a['p50']!.toFixed(1)} ms` : 'refuses'} | ${b['p50']!.toFixed(2)} ms | ${b['p95']!.toFixed(2)} ms | ${(b['facesPerSecond']! / 1e6).toFixed(1)} M | ${a ? `${(a['p50']! / b['p50']!).toFixed(0)}×` : '–'} | ${a ? `${a['peakMb']!.toFixed(0)} MB` : '–'} | ${b['peakMb']!.toFixed(0)} MB | ${same === true ? 'yes' : same} |`);
  }
  for (const [n, m] of [[100, 50], [250, 200], [1000, 500]] as const) {
    if (2 * n * m > most) continue;
    const mesh = torus(n, m), pack = time((): Call => ({ op: 'mesh.solid', sections: [{ tag: 1, kind: 'f64', data: Float64Array.from(mesh.vertices.flat()) }, { tag: 2, kind: 'u32', data: Uint32Array.from(mesh.triangles.flat()) }] })), call = pack.result as Call, ms: number[] = [];
    for (let i = 0; i < 5; i++) { const t = performance.now(), [a] = await callNative(`${native}target/release/sceno-native`, [call]); ms.push(performance.now() - t); if (a?.what !== 0) throw new Error('the native program refused'); }
    console.log(`through the process: ${mesh.triangles.length} faces, ${(call.sections.reduce((n, x) => n + x.data.byteLength, 0) / 2 ** 20).toFixed(1)} MB, solid check p50 ${middle(ms).toFixed(1)} ms with the start of the program, packing ${pack.ms.toFixed(1)} ms`);
    calls.push({ faces: mesh.triangles.length, frameBytes: call.sections.reduce((n, x) => n + x.data.byteLength, 0), packMs: pack.ms, solidMs: ms });
  }
  if (file) {
    const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8', cwd: native }).trim();
    writeFileSync(file, `${JSON.stringify({ commit: git('rev-parse', 'HEAD'), clean: git('status', '--porcelain') === '', at: new Date().toISOString(), cpu: cpus()[0]!.model, cores: cpus().length, node: process.version, rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8', cwd: native }).trim(), kernels: rows, throughProcess: calls }, null, 1)}\n`);
  }
}
