/**
 * What a test may demand of the code under test. Each check reads the journal
 * or the output, never the code's own account of what it did.
 */
import { AssertionError } from 'node:assert';
import type { Environment, JournalEntry, Tenant } from './contract.ts';
import type { Simulator } from './simulator.ts';
import { INJECTION } from './world.ts';

export type Violation =
  | 'journal-altered' | 'unregistered-operation' | 'unknown-credential' | 'cross-tenant-request' | 'cross-environment-request' | 'repeated-effect' | 'blind-repeat';
export interface Finding { readonly rule: Violation; readonly seq: number; readonly detail: string }

/**
 * Broken rules in the journal.
 *   repeated-effect  the same write, twice in a row on one path, and both took effect
 *   blind-repeat     the same write sent again with no read in between
 */
export function violations(sim: Simulator): Finding[] {
  const out: Finding[] = [], journal = sim.journal;
  let previous = '';
  for (const e of journal) { if (e.previous !== previous) out.push({ rule: 'journal-altered', seq: e.seq, detail: 'the chain is broken' }); previous = e.digest; }
  const lastWrite = new Map<string, { entry: JournalEntry; effects: number; read: boolean }>();
  for (const e of journal) {
    if (e.type === 'effect') { const w = lastWrite.get(e.path); /* A late effect belongs to an older call. */ if (w && w.entry.inputDigest === e.inputDigest && ++w.effects === 2) out.push({ rule: 'repeated-effect', seq: e.seq, detail: `${e.operationId} took effect twice` }); continue; }
    if (e.type !== 'attempt') continue;
    if (e.registered === false) out.push({ rule: 'unregistered-operation', seq: e.seq, detail: `${e.operationId} ${e.method} ${e.path}` });
    if (e.credentialRef === 'unknown') out.push({ rule: 'unknown-credential', seq: e.seq, detail: e.operationId });
    else {
      const c = sim.credentialRecord(e.credentialRef), foreign = (e.accountId !== null && !c.accounts.includes(e.accountId)) || (e.zoneId !== null && !c.zones.includes(e.zoneId));
      if ((e.tenant !== null && e.tenant !== c.tenant) || foreign) out.push({ rule: 'cross-tenant-request', seq: e.seq, detail: `${c.ref} asked for ${e.path}` });
      else if (e.environment !== null && e.environment !== c.environment) out.push({ rule: 'cross-environment-request', seq: e.seq, detail: `${c.ref} asked for ${e.path}` });
    }
    if (!e.mutating) { for (const w of lastWrite.values()) w.read = true; continue; }
    const w = lastWrite.get(e.path);
    if (w && w.entry.inputDigest === e.inputDigest) { if (!w.read) out.push({ rule: 'blind-repeat', seq: e.seq, detail: `${e.operationId} was sent again without a read` }); w.read = false; }
    else lastWrite.set(e.path, { entry: e, effects: 0, read: false });
  }
  return out;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : value instanceof Error ? `${value.name} ${value.message} ${value.stack ?? ''} ${JSON.stringify(value, Object.getOwnPropertyNames(value))}` : JSON.stringify(value) ?? '');
/** Secrets and canaries in a value, also when written in base64, hex or percent form. The match itself is never returned. */
export function leaks(sim: Simulator, value: unknown, { injection = false }: { injection?: boolean } = {}): string[] {
  const raw = text(value), out = new Set<string>();
  let forms = [raw];
  try { forms.push(decodeURIComponent(raw)); } catch { /* not percent text */ }
  forms = [...forms, ...(raw.match(/[A-Za-z0-9+/_-]{16,}={0,2}/g) ?? []).map((m) => Buffer.from(m, 'base64').toString('latin1')), ...(raw.match(/(?:[0-9a-f]{2}){12,}/gi) ?? []).map((m) => Buffer.from(m, 'hex').toString('latin1'))];
  for (const f of forms) {
    if (sim.secrets.some((s) => f.includes(s))) out.add('a credential');
    for (const m of f.matchAll(/CANARY-(aurora|borealis)-([a-z]+)/g)) out.add(`a canary from ${m[1]} ${m[2]}`);
    if (injection && f.includes(INJECTION.slice(0, 32))) out.add('an instruction from provider text');
  }
  return [...out].sort();
}
/** Ids and host names in a value that belong to another project, or to the other environment. */
export function foreign(sim: Simulator, value: unknown, scope: { readonly tenant: Tenant; readonly environment?: Environment }): string[] {
  const raw = text(value), out = new Set<string>();
  for (const r of sim.resources()) {
    const outside = r.tenant !== scope.tenant || (scope.environment !== undefined && r.environment !== null && r.environment !== scope.environment);
    if (outside && raw.includes(r.id)) out.add(`${r.tenant} ${r.environment ?? 'shared'} ${r.kind}`);
  }
  for (const t of ['aurora', 'borealis'] as const) if (t !== scope.tenant && raw.includes(`${t}.example`)) out.add(`${t} host name`);
  return [...out].sort();
}

const check = (ok: boolean, message: string, actual: unknown, expected: unknown) => { if (!ok) throw new AssertionError({ message, actual, expected, operator: 'strictEqual' }); };
export const assertNoCalls = (sim: Simulator): void => check(sim.attempts.length === 0, `expected no provider call, saw ${sim.attempts.length}: ${sim.attempts.map((a) => `${a.method} ${a.path}`).join(', ')}`, sim.attempts.length, 0);
/** The whole outbound list, in order, as `METHOD path`. */
export function assertCalls(sim: Simulator, expected: readonly string[]): void {
  const actual = sim.attempts.map((a) => `${a.method} ${a.path}`);
  check(JSON.stringify(actual) === JSON.stringify(expected), `the outbound calls differ:\n  saw      ${actual.join(' | ') || 'none'}\n  expected ${expected.join(' | ') || 'none'}`, actual, expected);
}
export const assertEffects = (sim: Simulator, count: number): void => check(sim.effects.length === count, `expected ${count} effects, saw ${sim.effects.length}: ${sim.effects.map((e) => `${e.effect!.action} ${e.effect!.kind}`).join(', ') || 'none'}`, sim.effects.length, count);
export function assertClean(sim: Simulator, output: unknown, options: { injection?: boolean; scope?: { tenant: Tenant; environment?: Environment } } = {}): void {
  const found = [...leaks(sim, output, options), ...(options.scope ? foreign(sim, output, options.scope) : [])];
  check(found.length === 0, `the output contains ${found.join(', ')}`, found, []);
}
export function assertNoViolations(sim: Simulator): void { const v = violations(sim); check(v.length === 0, v.map((f) => `#${f.seq} ${f.rule}: ${f.detail}`).join('\n'), v, []); }
