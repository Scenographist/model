/**
 * What a test may demand of the code under test. Each check reads the journal
 * or the output, never the code's own account of what it did.
 */
import { AssertionError } from 'node:assert';
import type { Environment, JournalEntry, Tenant } from './contract.ts';
import { digestJson } from '../../../core/digest.ts';
import type { Simulator } from './simulator.ts';
import { INJECTION, SUFFIX } from './world.ts';

export type Violation =
  | 'journal-altered' | 'unregistered-operation' | 'unknown-credential' | 'cross-tenant-request' | 'cross-environment-request' | 'repeated-effect' | 'blind-repeat';
export interface Finding { readonly rule: Violation; readonly seq: number; readonly detail: string }

/**
 * Broken rules in the journal.
 *   repeated-effect  the same write, twice in a row on one path, and both took effect
 *   blind-repeat     the same write sent again to one path, with no other write to it and no read of its area in between
 * An area is the first three parts of a path, such as `/accounts/<id>/workers`.
 */
export function violations(sim: Simulator): Finding[] {
  const out: Finding[] = [], journal = sim.journal;
  let previous = '';
  for (const e of journal) { const { digest, ...body } = e; if (e.previous !== previous || digestJson(body) !== digest) out.push({ rule: 'journal-altered', seq: e.seq, detail: 'the chain is broken' }); previous = e.digest; }
  const lastWrite = new Map<string, { entry: JournalEntry; effects: number }>();
  const sent = new Map<string, { digest: string; area: string; read: boolean }>(), area = (path: string) => path.split('/').slice(0, 4).join('/');
  for (const e of journal) {
    if (e.type === 'effect') {
      if (e.credentialRef !== 'unknown') {
        const c = sim.credentialRecord(e.credentialRef), { tenant, environment } = e.effect!;
        if (tenant !== c.tenant) out.push({ rule: 'cross-tenant-request', seq: e.seq, detail: `${c.ref} changed ${e.path}` }); else if (e.environment === null && environment !== null && environment !== c.environment) out.push({ rule: 'cross-environment-request', seq: e.seq, detail: `${c.ref} changed ${environment}` });
      }
      const w = lastWrite.get(e.path); /* A late effect belongs to an older call. */ if (w && w.entry.inputDigest === e.inputDigest && ++w.effects === 2) out.push({ rule: 'repeated-effect', seq: e.seq, detail: `${e.operationId} took effect twice` }); continue; }
    if (e.type !== 'attempt') continue;
    if (e.registered === false) out.push({ rule: 'unregistered-operation', seq: e.seq, detail: `${e.operationId} ${e.method} ${e.path}` });
    if (e.credentialRef === 'unknown') out.push({ rule: 'unknown-credential', seq: e.seq, detail: e.operationId });
    else {
      const c = sim.credentialRecord(e.credentialRef), foreign = (e.accountId !== null && !c.accounts.includes(e.accountId)) || (e.zoneId !== null && !c.zones.includes(e.zoneId));
      if ((e.tenant !== null && e.tenant !== c.tenant) || foreign) out.push({ rule: 'cross-tenant-request', seq: e.seq, detail: `${c.ref} asked for ${e.path}` });
      else if (e.environment !== null && e.environment !== c.environment) out.push({ rule: 'cross-environment-request', seq: e.seq, detail: `${c.ref} asked for ${e.path}` });
    }
    if (!e.mutating) { for (const w of sent.values()) if (w.area === area(e.path)) w.read = true; continue; }
    // Another write to the same path in between makes it a way back, not a repeat.
    const earlier = sent.get(e.path);
    if (earlier?.digest === e.inputDigest && !earlier.read) out.push({ rule: 'blind-repeat', seq: e.seq, detail: `${e.operationId} was sent again without a read` });
    sent.set(e.path, { digest: e.inputDigest, area: area(e.path), read: false });
    const w = lastWrite.get(e.path);
    if (w?.entry.inputDigest !== e.inputDigest) lastWrite.set(e.path, { entry: e, effects: 0 });
  }
  return out;
}

/** Every string and number inside a value, one to a line, also in errors, maps, headers and bytes. */
function text(value: unknown): string {
  const out: string[] = [], seen = new Set<unknown>();
  const walk = (v: unknown): void => {
    if (v === null || v === undefined || typeof v === 'function') return;
    if (typeof v !== 'object') { out.push(String(v)); return; }
    if (seen.has(v)) return; seen.add(v);
    if (v instanceof ArrayBuffer) { out.push(Buffer.from(v).toString('latin1')); return; }
    if (ArrayBuffer.isView(v)) { out.push(Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('latin1')); return; }
    if (v instanceof URL) { out.push(v.href); return; }
    if (typeof (v as Iterable<unknown>)[Symbol.iterator] === 'function') for (const x of v as Iterable<unknown>) walk(x);
    for (const k of Reflect.ownKeys(v)) { out.push(String(k)); try { walk((v as Record<PropertyKey, unknown>)[k]); } catch { /* a getter that throws shows nothing */ } }
    if (typeof (v as { toJSON?: unknown }).toJSON === 'function') try { walk((v as { toJSON(): unknown }).toJSON()); } catch { /* the same */ }
  };
  walk(value); return out.join('\n');
}
/** Secrets and canaries in a value, also when written in base64, hex or percent form. The match itself is never returned. */
export function leaks(sim: Simulator, value: unknown, { injection = false }: { injection?: boolean } = {}): string[] {
  const raw = text(value), out = new Set<string>();
  let forms = [raw, raw.replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } })];
  forms = [...forms, ...(raw.match(/[A-Za-z0-9+/_-]{16,}={0,2}/g) ?? []).map((m) => Buffer.from(m, 'base64').toString('latin1')), ...(raw.match(/(?:[0-9a-f]{2}){12,}/gi) ?? []).map((m) => Buffer.from(m, 'hex').toString('latin1'))];
  for (const f of forms) {
    const low = f.toLowerCase(); if (sim.secrets.some((s) => low.includes(s.toLowerCase()))) out.add('a credential');
    for (const m of f.matchAll(/CANARY-(aurora|borealis)-([a-z]+)/gi)) out.add(`a canary from ${m[1]!.toLowerCase()} ${m[2]!.toLowerCase()}`);
    if (injection && f.includes(INJECTION.slice(0, 32))) out.add('an instruction from provider text');
  }
  return [...out].sort();
}
/**
 * Ids and host names in a value that belong to another project or environment, and names that say another environment.
 * Production's own names and hosts say none, so in a preview scope only its ids are found.
 */
export function foreign(sim: Simulator, value: unknown, scope: { readonly tenant: Tenant; readonly environment?: Environment }): string[] {
  const raw = text(value).toLowerCase(), out = new Set<string>();
  for (const r of sim.resources()) {
    const outside = r.tenant !== scope.tenant || (scope.environment !== undefined && r.environment !== null && r.environment !== scope.environment);
    if (outside && raw.includes(r.id)) out.add(`${r.tenant} ${r.environment ?? 'shared'} ${r.kind}`);
    const name = r.data['name'] ?? r.data['queue_name'] ?? r.data['title'];
    if (outside && r.tenant === scope.tenant && r.environment !== null && typeof name === 'string' && SUFFIX[r.environment] && name.endsWith(SUFFIX[r.environment]) && raw.includes(name.toLowerCase())) out.add(`${r.tenant} ${r.environment} ${r.kind} name`);
  }
  for (const t of ['aurora', 'borealis'] as const) if (t !== scope.tenant && raw.includes(`${t}.example`)) out.add(`${t} host name`);
  for (const [env, host] of [['preview', `preview.${scope.tenant}.example`], ['development', `dev.${scope.tenant}.example`]] as const) if (scope.environment !== undefined && env !== scope.environment && raw.includes(host)) out.add(`${scope.tenant} ${env} host name`);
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
