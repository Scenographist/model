/** Compares an input or a set of claims with a case's expected facts. It returns a difference and never edits an expectation. */
import { byText, canonical, problem, type Problem } from '../../evaluation/contracts/check.ts';
import { idsOf, inputDigest, type Expectation, type FixtureCase, type FixtureInput } from './contract.ts';
import { observe } from './measure.ts';

export interface Difference {
  invariant: string;
  expected: number;
  observed: number | null;
  tolerance: number;
  unit: string;
}
export interface CaseReport {
  caseId: string;
  version: number;
  status: 'match' | 'mismatch' | 'blocked';
  /** False for a mutated input or one that has drifted. */
  sameInput: boolean;
  problems: Problem[];
  differences: Difference[];
  verdict: { expected: Expectation; observed: Expectation; agrees: boolean };
  /** These cases are public. The label travels with every result. */
  evidence: 'public-smoke';
}
/** What a checker or a model says about a case, in the units the manifest names. */
export interface Claims {
  sceneRevision: number;
  units: string | null;
  invariants: Record<string, number | null>;
  verdict: Expectation;
}

const sameVerdict = (a: Expectation, b: Expectation): boolean => {
  const norm = (x: Expectation) => canonical({ v: x.verdict, violated: [...x.violated].sort(byText), r: x.refusal && { reason: x.refusal.reason, cites: [...x.refusal.cites].sort(byText) } });
  return norm(a) === norm(b);
};

function report(c: FixtureCase, observed: Pick<Claims, 'invariants' | 'verdict'>, problems: Problem[], sameInput: boolean, blocked: boolean): CaseReport {
  const m = c.manifest;
  const differences = m.invariants.flatMap((i): Difference[] => {
    const v = Object.hasOwn(observed.invariants, i.id) ? observed.invariants[i.id]! : null;
    return typeof v === 'number' && Math.abs(v - i.value) <= i.tolerance ? [] : [{ invariant: i.id, expected: i.value, observed: typeof v === 'number' && Number.isFinite(v) ? v : null, tolerance: i.tolerance, unit: i.unit }];
  });
  const agrees = sameVerdict(m.expected, observed.verdict);
  return {
    caseId: m.caseId, version: m.version, status: blocked ? 'blocked' : problems.length || differences.length || !agrees ? 'mismatch' : 'match', sameInput, problems, differences,
    verdict: { expected: structuredClone(m.expected), observed: structuredClone(observed.verdict), agrees }, evidence: 'public-smoke',
  };
}

/** Measures `input` (the case's own by default) with the reference checker. */
export function checkInput(c: FixtureCase, input: FixtureInput = c.input): CaseReport {
  const m = c.manifest, o = observe(input, m.invariants, m.requirements), problems = [...o.problems];
  const ids = new Set(idsOf(input));
  for (const x of m.idMap) if (!ids.has(x.id)) problems.push(problem('missing-identity', x.id));
  for (const id of ids) if (!m.idMap.some((x) => x.id === id)) problems.push(problem('unexpected-identity', id));
  if ((input.kind === 'scene' ? input.scene.revision : input.plan.inputRevision) !== m.sceneRevision) problems.push(problem('stale-revision', m.caseId));
  let same = false;
  try { same = inputDigest(input) === m.inputDigest; } catch { problems.push(problem('input-not-canonical', m.caseId)); }
  return report(c, o, problems, same, false);
}

/** Checks someone else's claims. Claims about another revision or unit are blocked before any number is compared. */
export function checkClaims(c: FixtureCase, claims: Claims): CaseReport {
  const m = c.manifest, blockers: Problem[] = [];
  if (claims.sceneRevision !== m.sceneRevision) blockers.push(problem('stale-revision', m.caseId, `claims are for revision ${claims.sceneRevision}, the case is ${m.sceneRevision}`));
  if (claims.units !== m.units) blockers.push(problem('units', m.caseId, `claims are in ${claims.units ?? 'no unit'}`));
  const extra = Object.keys(claims.invariants).filter((k) => !m.invariants.some((i) => i.id === k)).map((k) => problem('unknown-invariant', m.caseId, k));
  return report(c, claims, [...blockers, ...extra], true, blockers.length > 0);
}
