// What the internal protocol costs: JSON against frames, and a round trip
// through a Python process. Prints one JSON document. It measures this machine
// only, and says nothing about a kernel.
//   node bin/run.mjs scripts/native-protocol-cost.ts
import { arch, cpus, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, encodeFrame, FrameReader, tensor, type Tensor } from '../src/native/frame.ts';
import { digestBytes, type Request } from '../src/native/protocol.ts';
import { type Ask, NativeWorker } from '../src/native/worker.ts';
import { request } from './native-vectors.ts';

const RUNS = 20, key = Buffer.alloc(32, 1), sha = 'a'.repeat(64);
const quantile = (xs: readonly number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.ceil(q * xs.length) - 1] as number;
async function time(run: () => unknown): Promise<{ p50: number; p95: number }> {
  const ms: number[] = [];
  for (let i = -3; i < RUNS; i++) { const from = performance.now(); await run(); if (i >= 0) ms.push(performance.now() - from); }
  return { p50: Number(quantile(ms, 0.5).toFixed(3)), p95: Number(quantile(ms, 0.95).toFixed(3)) };
}
const join = (control: Request, tensors: readonly Tensor[]): Buffer => Buffer.concat(encodeFrame(control, tensors, key, 1).parts);

const root = fileURLToPath(new URL('../', import.meta.url));
const worker = await NativeWorker.start({
  command: '/usr/bin/python3', args: ['-s', '-B', 'tests/native/fixtures/worker.py'], cwd: root, env: { PYTHONPATH: `${root}ml/src` },
  runtime: { name: 'fixture', version: '1' }, capabilities: [{ name: 'test.echo', version: 1 }], evidence: ['fixture'],
});
const rows = [];
for (const vertices of [0, 1_000, 100_000, 1_000_000]) {
  const numbers = new Float32Array(vertices * 3).map((_, i) => Math.fround(Math.sin(i) * 20)), t = [tensor('positions', 'f32', [vertices, 3], numbers)];
  const control = request(t), frame = join(control, t), text = JSON.stringify([...numbers]);
  const ask: Ask = { caller: control.caller, scene: null, capability: { name: 'test.echo', version: 1 }, profile: { id: 'fixture', revision: '1', sha256: sha }, budget: { maxWallMs: 60_000, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 30 }, input: control.input, output: control.output, tensors: t };
  rows.push({
    vertices, payloadBytes: numbers.byteLength, frameBytes: frame.length, jsonBytes: text.length,
    ms: {
      jsonWrite: await time(() => JSON.stringify([...numbers])), jsonRead: await time(() => new Float32Array(JSON.parse(text) as number[])),
      frameWrite: await time(() => join({ ...control, buffers: describe(t) }, t)), frameRead: await time(() => new FrameReader(key).push(frame)),
      sha256Once: await time(() => digestBytes(t[0]?.data as Uint8Array)), copyOnce: await time(() => Buffer.from(t[0]?.data as Uint8Array)),
      roundTripThroughPython: await time(() => worker.ask(ask)),
    },
  });
}
await worker.close();
console.log(JSON.stringify({ about: `${RUNS} runs each after 3 that are not counted`, machine: { cpu: cpus()[0]?.model, cores: cpus().length, platform: platform(), arch: arch(), node: process.version }, rows }, null, 1));
