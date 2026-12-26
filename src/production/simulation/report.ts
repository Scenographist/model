/**
 * A laboratory report: each claim with its assumptions, boundary, solver,
 * seed, tolerance and reference. A claim that leaves one out is refused.
 */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { Convergence } from './convergence.ts';
import type { Unit } from './units.ts';

export interface Claim {
  readonly id: string;
  readonly statement: string;
  readonly unit: Unit;
  readonly assumptions: readonly string[];
  readonly boundary: string;
  readonly convention: string;
  readonly solver: { readonly name: string; readonly version: string; readonly step: number | null; readonly horizon: number | null; readonly seed: number | null };
  readonly expected: number;
  readonly reference: string;
  readonly tolerance: number;
}
export interface Observation { readonly value: number; readonly seed?: number; readonly convergence?: Convergence }
export interface Plan { readonly claims: readonly Claim[]; readonly digest: string }
/** Fixes the claims and their tolerances before anything runs. */
export function plan(claims: readonly Claim[]): Plan {
  const seen = new Set<string>();
  for (const c of claims) {
    const missing = (['id', 'statement', 'boundary', 'convention', 'reference'] as const).filter((k) => !c[k]?.trim());
    if (missing.length || !c.assumptions?.length || !c.solver?.name || !c.solver.version) throw new Refusal('INCOMPLETE_CLAIM', `${c.id || 'a claim'} does not state ${[...missing, ...(c.assumptions?.length ? [] : ['assumptions']), ...(c.solver?.name && c.solver.version ? [] : ['solver'])].join(', ')}`);
    if (c.solver.step !== null && c.solver.horizon === null) throw new Refusal('INCOMPLETE_CLAIM', `${c.id} has a step and no horizon`);
    if (!Number.isFinite(c.expected) || !(c.tolerance >= 0)) throw new Refusal('INCOMPLETE_CLAIM', `${c.id} needs a finite expected value and a tolerance`);
    if (seen.has(c.id)) throw new Refusal('INCOMPLETE_CLAIM', `${c.id} is claimed twice`);
    seen.add(c.id);
  }
  return { claims, digest: digestJson(claims) };
}
export type Status = 'pass' | 'fail' | 'not-run';
export interface Report { readonly plan: string; readonly evidence: 'synthetic'; readonly rows: readonly { readonly id: string; readonly status: Status; readonly error: number | null; readonly why: string }[]; readonly status: Status; readonly doesNotShow: readonly string[] }

export function report(p: Plan, planDigest: string, observed: Readonly<Record<string, Observation>>): Report {
  if (p.digest !== planDigest || digestJson(p.claims) !== planDigest) throw new Refusal('PLAN_CHANGED', 'the claims or tolerances are not the ones fixed before the run');
  const unknown = Object.keys(observed).filter((id) => !p.claims.some((c) => c.id === id));
  if (unknown.length) throw new Refusal('UNKNOWN_CLAIM', unknown.join(', '));
  const rows = p.claims.map((c) => {
    const o = Object.hasOwn(observed, c.id) ? observed[c.id]! : undefined, row = (status: Status, why: string, error: number | null = null) => ({ id: c.id, status, error, why });
    if (!o) return row('not-run', 'no observation');
    if (!Number.isFinite(o.value)) return row('fail', `the value is ${o.value}`);
    if (c.solver.seed !== null && o.seed !== c.solver.seed) return row('fail', `run with seed ${o.seed ?? 'unknown'}, ${c.solver.seed} was stated`);
    const error = Math.abs(o.value - c.expected);
    if (c.solver.step !== null && !o.convergence) return row('fail', 'a stepped result needs a refinement', error);
    if (o.convergence && o.convergence.solver !== c.solver.name) return row('fail', `the refinement is of ${o.convergence.solver}, not of ${c.solver.name}`, error);
    if (o.convergence && !['converged', 'exact'].includes(o.convergence.verdict)) return row('fail', `${o.convergence.verdict}: ${o.convergence.why}`, error);
    return row(error <= c.tolerance ? 'pass' : 'fail', `${error} from the reference, ${c.tolerance} allowed`, error);
  });
  return {
    plan: planDigest, evidence: 'synthetic', rows, status: rows.some((r) => r.status === 'fail') ? 'fail' : !rows.length || rows.some((r) => r.status === 'not-run') ? 'not-run' : 'pass',
    doesNotShow: ['how a real room, loudspeaker or lamp behaves', 'structural, venue or hearing safety', 'calibrated light or sound levels'],
  };
}

/** The payloads that the product's v1 domain-receipt schema takes at the pin. */
export const V1_PAYLOADS = Object.freeze(['scenographist.audio-timing/1', 'scenographist.audio-interop-oracle/1', 'scenographist.mvr-receiver/2', 'scenographist.gpu-visual/2']);
/** Refuses any payload that v1 has no domain for. Simulation has none, so this report stays outside the envelopes. */
export function requireV1(payload: { readonly schema?: unknown; readonly receiver?: unknown }): string {
  const s = payload?.schema;
  if (typeof s !== 'string' || !V1_PAYLOADS.includes(s)) throw new Refusal('UNKNOWN_PAYLOAD', `the v1 domain receipt has no domain for ${String(s)}`);
  if (payload.receiver !== undefined && payload.receiver !== null) throw new Refusal('NOT_A_RECEIVER', 'a numerical check cannot name a receiving application');
  return s;
}
