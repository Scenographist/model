import { Refusal } from '../core/refusal.ts';
import { closed, deepFreeze, recordDigest, safePath } from '../policy/index.ts';

export const PROFILE_SCHEMA = 'sceno.model.execution-profile/v1';
export const COMMAND_LIMITS = { timeoutMs: 120_000, memoryMb: 1024, commands: 16, files: 200 } as const;

export interface Command {
  /** The one script the command runs, from the public files. */
  readonly script: string;
  readonly timeoutMs: number;
  readonly memoryMb: number;
}

/** What a person fixed before any work began. Work is bound to its digest. */
export interface Profile {
  readonly schema: string;
  /** Exact files a fix may change. */
  readonly source: readonly string[];
  /** Exact files a regression-test patch may change. A fix may not touch them. */
  readonly tests: readonly string[];
  /** Every file the commands may see. Nothing else enters the sandbox. */
  readonly visible: readonly string[];
  readonly commands: Readonly<Record<string, Command>>;
  /** Must fail before the fix and pass after it. */
  readonly regression: string;
  /** Must pass before and after, with the same output. */
  readonly unaffected: readonly string[];
  /** Run by the independent verifier. Only the digest of its correct output is known, and only to the scorer. */
  readonly sealed: string;
}

const NAME = /^[a-z][a-z0-9-]{0,40}$/;
const SCRIPT = /\.(?:mjs|cjs|js)$/;
const paths = (v: unknown, min: number): v is string[] => Array.isArray(v) && v.length >= min && v.length <= COMMAND_LIMITS.files && new Set(v).size === v.length && v.every(safePath);

/** Accepts a closed profile. There is no field for arguments, a shell, an environment or a network. */
export function defineProfile(value: unknown): { readonly profile: Profile; readonly digest: string } {
  const bad: string[] = [];
  if (!closed(value, ['schema', 'source', 'tests', 'visible', 'commands', 'regression', 'unaffected', 'sealed'])) throw new Refusal('invalid-profile', 'fields');
  const p = value as unknown as Profile;
  if (p.schema !== PROFILE_SCHEMA) bad.push('schema');
  if (!paths(p.source, 1)) bad.push('source');
  if (!paths(p.tests, 1)) bad.push('tests');
  if (!paths(p.visible, 1)) bad.push('visible');
  if (bad.length) throw new Refusal('invalid-profile', bad);
  if (p.source.some((f) => p.tests.includes(f))) bad.push('a file is both source and test');
  if (![...p.source, ...p.tests].every((f) => p.visible.includes(f))) bad.push('a changed file would be invisible');
  const commands = p.commands !== null && typeof p.commands === 'object' ? Object.entries(p.commands) : [];
  if (!commands.length || commands.length > COMMAND_LIMITS.commands) bad.push('commands');
  for (const [name, c] of commands) {
    const int = (n: unknown, max: number, min = 1): boolean => Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= max;
    if (!NAME.test(name) || !closed(c, ['script', 'timeoutMs', 'memoryMb']) || !p.visible.includes(c['script'] as string) || !SCRIPT.test(c['script'] as string)
      || !int(c['timeoutMs'], COMMAND_LIMITS.timeoutMs) || !int(c['memoryMb'], COMMAND_LIMITS.memoryMb, 128)) bad.push(`command ${NAME.test(name) ? name : '?'}`);
  }
  const has = (n: unknown): boolean => typeof n === 'string' && commands.some(([name]) => name === n);
  if (!has(p.regression) || !has(p.sealed) || !Array.isArray(p.unaffected) || !p.unaffected.length || !p.unaffected.every(has)) bad.push('a named command is missing');
  // A candidate must not be able to edit what judges it.
  else {
    if (!p.tests.includes(p.commands[p.regression]!.script)) bad.push('the regression script must be the regression test');
    if ([p.sealed, ...p.unaffected].some((n) => [...p.source, ...p.tests].includes(p.commands[n]!.script))) bad.push('a judging script can be changed');
    if (p.unaffected.includes(p.regression) || p.sealed === p.regression) bad.push('the regression command is used twice');
  }
  if (bad.length) throw new Refusal('invalid-profile', bad);
  const profile = deepFreeze(structuredClone(p));
  return { profile, digest: recordDigest(profile) };
}

/** The whole command line. The permission model denies child processes, workers and add-ons inside the sandbox. */
export const argvOf = (c: Command): readonly string[] => [process.execPath, '--permission', '--allow-fs-read=/project', `--max-old-space-size=${Math.floor(c.memoryMb / 2)}`, c.script];
