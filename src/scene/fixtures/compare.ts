/** Compares an input or a set of claims with a case's expected facts. It returns a difference and never edits an expectation. */
import { byText, canonical, isRecord, problem, type Problem } from '../../evaluation/contracts/check.ts';
import { idsOf, inputDigest, readableExpectation, type Expectation, type FixtureCase, type FixtureInput } from './contract.ts';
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
  /** null when the claims or the input could not be read. */
  verdict: { expected: Expectation; observed: Expectation | null; agrees: boolean };
  /** Why this expectation is contested, or null. A mismatch on a contested case says nothing against the checker. */
  disputed: string | null;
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

/** Open findings about frozen expectations. The answers stay frozen until someone else reviews a successor. */
export const DISPUTED: Readonly<Record<string, string>> = Object.freeze({
  'exhibition-scene-main-route': 'The verdict covers opening widths only. The plinth stands on the leg from s2 to op-bc, so the walked route is obstructed; the product reports op-bc as obstructed.',
  'architecture-door-past-wall-end': 'wall-net-volume (1.98) subtracts the whole door box. Only 0.7 m of the door lies in the wall, so a true cut leaves 2.4 - 0.7 x 2.1 x 0.2 = 2.106 m3.',
  'exhibition-plan-no-scale': 'objects (3) counts plan.objects only. Scene cases count walls too, which would give 11 here.',
});

const sameVerdict = (a: Expectation, b: Expectation): boolean => {
  const norm = (x: Expectation) => canonical({ v: x.verdict, violated: [...x.violated].sort(byText), r: x.refusal && { reason: x.refusal.reason, cites: [...x.refusal.cites].sort(byText) } });
  return norm(a) === norm(b);
};

const disputed = (id: string): string | null => (Object.hasOwn(DISPUTED, id) ? DISPUTED[id]! : null);
const unreadable = (c: FixtureCase, code: string): CaseReport => ({ caseId: c.manifest.caseId, version: c.manifest.version, status: 'blocked', sameInput: false, problems: [problem(code, c.manifest.caseId)], differences: [], verdict: { expected: structuredClone(c.manifest.expected), observed: null, agrees: false }, disputed: disputed(c.manifest.caseId), evidence: 'public-smoke' });

function report(c: FixtureCase, observed: Pick<Claims, 'invariants' | 'verdict'>, problems: Problem[], sameInput: boolean, blocked: boolean): CaseReport {
  const m = c.manifest;
  const differences = m.invariants.flatMap((i): Difference[] => {
    const v = Object.hasOwn(observed.invariants, i.id) ? observed.invariants[i.id]! : null;
    return typeof v === 'number' && Math.abs(v - i.value) <= i.tolerance ? [] : [{ invariant: i.id, expected: i.value, observed: typeof v === 'number' && Number.isFinite(v) ? v : null, tolerance: i.tolerance, unit: i.unit }];
  });
  const agrees = sameVerdict(m.expected, observed.verdict);
  return {
    caseId: m.caseId, version: m.version, status: blocked ? 'blocked' : problems.length || differences.length || !agrees ? 'mismatch' : 'match', sameInput, problems, differences,
    verdict: { expected: structuredClone(m.expected), observed: structuredClone(observed.verdict), agrees }, disputed: disputed(m.caseId), evidence: 'public-smoke',
  };
}

/** Measures `input` (the case's own by default) with the reference checker. */
export function checkInput(c: FixtureCase, input: FixtureInput = c.input): CaseReport {
  const m = c.manifest;
  let o: ReturnType<typeof observe>, ids: Set<string>;
  // A broken scene is measured as far as it goes. One that lacks whole parts cannot be.
  try { o = observe(input, m.invariants, m.requirements); ids = new Set(idsOf(input)); } catch (err) { if (err instanceof TypeError) return unreadable(c, 'input-unreadable'); throw err; }
  const problems = [...o.problems];
  for (const x of m.idMap) if (!ids.has(x.id)) problems.push(problem('missing-identity', x.id));
  for (const id of ids) if (!m.idMap.some((x) => x.id === id)) problems.push(problem('unexpected-identity', id));
  if ((input.kind === 'scene' ? input.scene.revision : input.plan.inputRevision) !== m.sceneRevision) problems.push(problem('stale-revision', m.caseId));
  let same = false;
  try { same = inputDigest(input) === m.inputDigest; } catch { problems.push(problem('input-not-canonical', m.caseId)); }
  return report(c, o, problems, same, false);
}

/** Checks someone else's claims. Claims about another revision or unit are blocked before any number is compared. */
export function checkClaims(c: FixtureCase, claims: Claims): CaseReport {
  if (!isRecord(claims) || !isRecord(claims.invariants) || !readableExpectation(claims.verdict)) return unreadable(c, 'claims-unreadable');
  const m = c.manifest, blockers: Problem[] = [];
  if (claims.sceneRevision !== m.sceneRevision) blockers.push(problem('stale-revision', m.caseId, `claims are for revision ${claims.sceneRevision}, the case is ${m.sceneRevision}`));
  if (claims.units !== m.units) blockers.push(problem('units', m.caseId, `claims are in ${claims.units ?? 'no unit'}`));
  const extra = Object.keys(claims.invariants).filter((k) => !m.invariants.some((i) => i.id === k)).map((k) => problem('unknown-invariant', m.caseId, k));
  return report(c, claims, [...blockers, ...extra], true, blockers.length > 0);
}
