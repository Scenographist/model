// What this machine is and has, read from the system itself. A value that was
// not read is `unavailable`, never a guess. Nothing is installed or started but
// the system's own reporting tools.
import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import os from 'node:os';
import { available, type Observed, unavailable } from '../../bench/hardware/observation.ts';
import { productFingerprint } from '../../admission/product-admission.ts';
import { digestJson } from '../../core/digest.ts';
import { platformHere } from './platform.ts';

export interface Gpu { readonly index: number; readonly name: string; readonly uuid: string; readonly driver: string; readonly totalBytes: number; readonly freeBytes: number; readonly computeCapability: string }
export interface AppleChip { readonly name: string; readonly macos: string; readonly memoryBytes: number }
export interface HostCapability {
  readonly system: string;
  readonly arch: string;
  readonly cpu: string;
  readonly cores: number;
  readonly memoryBytes: number;
  /** What a new process could take now, with any limit of a container. */
  readonly freeBytes: number;
  readonly gpus: Observed<readonly Gpu[]>;
  readonly apple: Observed<AppleChip>;
  readonly sandbox: { readonly name: string | null; readonly missing: readonly string[] };
  /** Names this hardware. A changed part gives another one. */
  readonly fingerprint: string;
  /** The same machine by the product's rule, which uses other facts. */
  readonly productFingerprint: string;
}

/** Runs one system tool by its full path, with no shell and an empty environment. Null when it is not there or fails. */
export type Tool = (file: string, args: readonly string[]) => string | null;
const systemTool: Tool = (file, args) => {
  try { accessSync(file, constants.X_OK); } catch { return null; }
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 ** 2, env: { LANG: 'C', PATH: '/usr/bin:/bin' }, cwd: '/' });
  return r.status === 0 ? r.stdout : null;
};

const SMI = '/usr/bin/nvidia-smi', SYSCTL = '/usr/sbin/sysctl', SW_VERS = '/usr/bin/sw_vers', MIB = 1024 ** 2;

export function parseGpus(text: string): Observed<readonly Gpu[]> {
  const gpus: Gpu[] = [];
  for (const line of text.trim().split('\n').filter(Boolean)) {
    const [index, name, uuid, driver, total, free, computeCapability, ...rest] = line.split(',').map((s) => s.trim());
    const whole = (v: string | undefined): number => (/^\d{1,9}$/.test(v ?? '') ? Number(v) : NaN);
    if (rest.length || !name || !/^GPU-[0-9a-f-]{8,64}$/.test(uuid ?? '') || !/^\d+(?:\.\d+){1,3}$/.test(driver ?? '') || !/^\d+\.\d+$/.test(computeCapability ?? '') || ![index, total, free].every((v) => whole(v) >= 0)) return unavailable('nvidia-smi gave an answer that is not understood');
    gpus.push({ index: whole(index), name, uuid: uuid!, driver: driver!, totalBytes: whole(total) * MIB, freeBytes: whole(free) * MIB, computeCapability: computeCapability! });
  }
  return gpus.length ? available(gpus) : unavailable('nvidia-smi lists no GPU');
}

export interface DiscoverOptions { readonly tool?: Tool; readonly system?: Pick<typeof os, 'platform' | 'arch' | 'cpus' | 'totalmem'>; readonly freeBytes?: () => number }

export function discoverHost({ tool = systemTool, system = os, freeBytes = () => process.availableMemory() }: DiscoverOptions = {}): HostCapability {
  const platform = system.platform(), arch = system.arch(), cpus = system.cpus();
  let gpus: Observed<readonly Gpu[]> = unavailable('there is no nvidia-smi');
  let apple: Observed<AppleChip> = unavailable(`this is ${platform} on ${arch}, not macOS on Apple silicon`);
  if (platform === 'linux') {
    const text = tool(SMI, ['--query-gpu=index,name,uuid,driver_version,memory.total,memory.free,compute_cap', '--format=csv,noheader,nounits']);
    if (text !== null) gpus = parseGpus(text);
  } else if (platform === 'darwin' && arch === 'arm64') {
    const read = (name: string): string => tool(SYSCTL, ['-n', name])?.trim() ?? '';
    const name = read('machdep.cpu.brand_string'), memoryBytes = Number(read('hw.memsize')), macos = tool(SW_VERS, ['-productVersion'])?.trim() ?? '';
    // A program under Rosetta reports another processor.
    apple = /^Apple M/.test(name) && Number.isSafeInteger(memoryBytes) && memoryBytes > 0 && /^\d+(\.\d+){1,2}$/.test(macos) ? available({ name, macos, memoryBytes }) : unavailable('the system did not describe an Apple chip');
  }
  const facts = { system: platform, arch, cpu: cpus[0]?.model.trim() ?? 'unknown', cores: cpus.length, memoryBytes: system.totalmem() };
  const sandbox = platform === process.platform ? platformHere() : null;
  const parts = { ...facts, gpus: gpus.state === 'available' ? gpus.value.map((g) => ({ uuid: g.uuid, driver: g.driver, totalBytes: g.totalBytes })) : null, apple: apple.state === 'available' ? apple.value.name : null };
  const theirs = productFingerprint({ platform, arch, cpu: cpus[0]?.model ?? 'unknown', cores: cpus.length, totalBytes: facts.memoryBytes, gpus: gpus.state === 'available' ? gpus.value.map((g) => ({ name: g.name, memoryBytes: g.totalBytes })) : [] });
  return { ...facts, productFingerprint: theirs, freeBytes: freeBytes(), gpus, apple, sandbox: { name: sandbox?.name ?? null, missing: sandbox?.missing() ?? [] }, fingerprint: digestJson(parts) };
}

export type MachineNames = Pick<HostCapability, 'fingerprint' | 'productFingerprint'>;
let here: MachineNames | null = null;
/** Both names of the machine that this runs on, read once. */
export const ownMachine = (): MachineNames => (here ??= discoverHost());

/** Bytes that a model could use on one device now, or null when nobody measured it. */
export function deviceBytes(host: HostCapability, device: string): number | null {
  if (device === 'cpu') return host.freeBytes;
  // Unified memory: the same bytes as everything else uses.
  if (device === 'metal') return host.apple.state === 'available' ? Math.min(host.freeBytes, host.apple.value.memoryBytes) : null;
  const index = /^cuda:(\d{1,2})$/.exec(device)?.[1];
  if (index === undefined || host.gpus.state !== 'available') return null;
  return host.gpus.value.find((g) => g.index === Number(index))?.freeBytes ?? null;
}
