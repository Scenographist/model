import { z } from 'zod';
import type { JobRunner, Probe } from './jobs.ts';

export interface IsolationReport {
  /** True only when every check held. Without it nothing may run. */
  readonly qualified: boolean;
  readonly problems: readonly string[];
  readonly observed: Probe | null;
}

const PROBE_VALUE = z.strictObject({
  environment: z.array(z.string()), interfaces: z.array(z.string()), processes: z.number().int().positive(),
  hostFiles: z.array(z.string()), projectWritable: z.boolean(), networkError: z.string().nullable(),
});
const ALLOWED_ENV = ['HOME', 'LANG', 'PATH', 'PWD', 'TMPDIR', 'TZ'];

/** Looks from inside the sandbox for the host's files, network, processes and environment. */
export async function proveIsolation(jobs: JobRunner, signal?: AbortSignal): Promise<IsolationReport> {
  const r = await jobs.run({ kind: 'probe' }, { timeoutMs: 15_000, memoryMb: 512, ...(signal ? { signal } : {}) });
  if (typeof r?.refused === 'string') return { qualified: false, problems: [r.refused], observed: null };
  const parsed = PROBE_VALUE.safeParse(r?.value);
  if (!parsed.success) return { qualified: false, problems: ['unreadable-isolation-probe'], observed: null };
  const p = parsed.data;
  const problems = [
    ...(p.hostFiles.length ? ['host-files-visible'] : []),
    ...(p.projectWritable ? ['project-writable'] : []),
    ...(p.interfaces.length ? ['network-interface'] : []),
    // Any local "no route" answer will do. A timeout would mean the packet left.
    ...(p.networkError === 'ENETUNREACH' ? [] : ['network-reachable']),
    ...(p.environment.every((k) => ALLOWED_ENV.includes(k)) ? [] : ['environment-leak']),
    // Bubblewrap's own first process and the command.
    ...(p.processes <= 2 ? [] : ['host-processes-visible']),
  ];
  return { qualified: problems.length === 0, problems, observed: p };
}
