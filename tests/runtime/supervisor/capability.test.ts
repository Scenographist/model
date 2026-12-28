import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { CpuInfo } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deviceBytes, discoverHost, parseGpus, type Tool } from '../../../src/runtime/supervisor/capability.ts';
import { NEEDS_SANDBOX } from './helpers.ts';

const machine = (platform: NodeJS.Platform, arch: NodeJS.Architecture) => ({ platform: () => platform, arch: () => arch, cpus: () => [{ model: ' Test CPU ' } as CpuInfo], totalmem: () => 64 * 2 ** 30 });
const freeBytes = (): number => 10 * 2 ** 30;
const ROW = '0, NVIDIA Test 1, GPU-12345678-aaaa-bbbb, 580.65.06, 24576, 20000, 8.9';

test('what was not read is unavailable, not assumed', () => {
  const calls: string[] = [], none: Tool = (file) => { calls.push(file); return null; };
  const linux = discoverHost({ tool: none, system: machine('linux', 'x64'), freeBytes });
  assert.deepEqual([linux.gpus.state, linux.apple.state, linux.cpu], ['unavailable', 'unavailable', 'Test CPU']);
  assert.deepEqual([deviceBytes(linux, 'cpu'), deviceBytes(linux, 'metal'), deviceBytes(linux, 'cuda:0'), deviceBytes(linux, 'tpu')], [freeBytes(), null, null, null]);
  assert.deepEqual(calls, ['/usr/bin/nvidia-smi']);
  assert.equal(discoverHost({ tool: none, system: machine('darwin', 'x64'), freeBytes }).apple.state, 'unavailable');
  assert.equal(discoverHost({ tool: none, system: machine('darwin', 'arm64'), freeBytes }).apple.state, 'unavailable');
});

test('a GPU is read whole or not at all', () => {
  const host = discoverHost({ tool: () => `${ROW}\n`, system: machine('linux', 'x64'), freeBytes });
  assert.deepEqual([deviceBytes(host, 'cuda:0'), deviceBytes(host, 'cuda:1')], [20_000 * 1024 ** 2, null]);
  for (const bad of ['', 'No devices were found', ROW.replace('24576', '[N/A]'), ROW.replace('580.65.06', ''), `${ROW}, more`, `${ROW}\n0, x`]) assert.equal(parseGpus(bad).state, 'unavailable', bad);
  const other = discoverHost({ tool: () => ROW.replace('580.65.06', '595.10'), system: machine('linux', 'x64'), freeBytes });
  assert.notEqual(host.fingerprint, other.fingerprint, 'another driver is another machine for a grant');
  // Free memory changes all the time and is no part of the machine.
  assert.equal(discoverHost({ tool: () => ROW.replace('20000', '1'), system: machine('linux', 'x64'), freeBytes: () => 1 }).fingerprint, host.fingerprint);
});

test('an Apple chip is read from the system', () => {
  const tool: Tool = (file, args) => (file.endsWith('sw_vers') ? '26.1\n' : ({ 'machdep.cpu.brand_string': 'Apple M4 Max\n', 'hw.memsize': '68719476736\n' } as Record<string, string>)[args[1]!] ?? null);
  const host = discoverHost({ tool, system: machine('darwin', 'arm64'), freeBytes });
  assert.deepEqual(host.apple, { state: 'available', value: { name: 'Apple M4 Max', macos: '26.1', memoryBytes: 68_719_476_736 } });
  assert.equal(deviceBytes(host, 'metal'), freeBytes());
});

test('the command shows the machine and runs the worker', { skip: NEEDS_SANDBOX }, () => {
  const cli = (...args: string[]) => { const r = spawnSync(process.execPath, [fileURLToPath(new URL('../../../bin/sceno-model.mjs', import.meta.url)), 'native', ...args], { encoding: 'utf8' }); return { exit: r.status, ...(JSON.parse(r.stdout) as { code: string; data: { models: unknown; worker?: { state: string } } }) }; };
  assert.deepEqual([cli().exit, cli().code], [2, 'OFFLINE_REQUIRED']);
  const plain = cli('--offline'), run = cli('--offline', '--fixture');
  assert.deepEqual([plain.code, plain.data.worker, plain.data.models], ['OK', undefined, { reviewedAuthority: null, realModels: 'refused' }]);
  assert.deepEqual([run.code, run.data.worker!.state], ['OK', 'closed']);
});
