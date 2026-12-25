import os from 'node:os';
import { digestJson } from '../../core/digest.ts';
import { available, measured, type Observed, unavailable } from './observation.ts';

export interface Accelerator { readonly name: string; readonly driver: string | null; readonly memoryBytes: Observed; readonly unifiedMemory: boolean }

export interface HostRecord {
  readonly cpu: Observed<{ readonly model: string; readonly logicalCores: number }>;
  readonly os: { readonly platform: string; readonly release: string; readonly arch: string };
  readonly memoryBytes: Observed;
  readonly storage: Observed<string>;
  /** Never inferred from the platform or from a runtime's name. */
  readonly accelerator: Observed<Accelerator>;
  readonly fingerprint: string;
}

type Probe = Pick<typeof os, 'cpus' | 'platform' | 'release' | 'arch' | 'totalmem'>;

/** Reads only what the operating system reports. It runs no command and touches no device. */
export function describeHost({ probe = os, accelerator, storage }: { probe?: Probe; accelerator?: Accelerator; storage?: string } = {}): HostRecord {
  const cpus = probe.cpus();
  const fields = {
    cpu: cpus[0] ? available({ model: cpus[0].model.trim(), logicalCores: cpus.length }) : unavailable('the operating system listed no CPU'),
    os: { platform: probe.platform(), release: probe.release(), arch: probe.arch() },
    memoryBytes: measured(probe.totalmem(), 'total memory was not reported', 1),
    storage: storage === undefined ? unavailable('not recorded by an operator') : available(storage),
    accelerator: accelerator ? available(accelerator) : unavailable('no accelerator was probed'),
  };
  return { ...fields, fingerprint: digestJson(fields) };
}
