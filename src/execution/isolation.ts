import type { JobRunner, Probe } from './jobs.ts';

export interface IsolationReport {
  /** True only when every check held. Without it nothing may run. */
  readonly qualified: boolean;
  readonly problems: readonly string[];
  readonly observed: Probe | null;
}

const ALLOWED_ENV = ['HOME', 'LANG', 'PATH', 'PWD', 'TMPDIR', 'TZ'];

/** Looks from inside the sandbox for the host's files, network, processes and environment. */
export async function proveIsolation(jobs: JobRunner, signal?: AbortSignal): Promise<IsolationReport> {
  const r = await jobs.run({ kind: 'probe' }, { timeoutMs: 15_000, memoryMb: 512, ...(signal ? { signal } : {}) });
  if (r.refused !== undefined) return { qualified: false, problems: [r.refused], observed: null };
  const p = r.value as Probe;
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
