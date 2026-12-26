/** The frozen fixture set, its lock, and the only way a case may be replaced. */
import { byText, digest, EvaluationRefused, frozen, sha256, HEX64, matches, problem, type Problem } from '../../evaluation/contracts/check.ts';
import { PRODUCT_PIN } from '../../evaluation/contracts/smoke-suite.ts';
import { FIXTURE_SCHEMA, inputDigest, shapeProblems, validateCase, type FixtureCase, type FixtureInput } from './contract.ts';
import { drafts } from './domains.ts';
import { corners2d } from './measure.ts';
import { LOCK } from './lock.ts';

const build = (): FixtureCase[] => drafts().map(({ input, origin, author, method, ...d }): FixtureCase => ({
  input,
  manifest: {
    schema: FIXTURE_SCHEMA, ...d, version: 1, predecessor: null, evidence: 'public-smoke',
    rights: 'Synthetic. Authored for Scenographist; no client, third-party or remote material.', productSha: PRODUCT_PIN,
    // From the lock, not from the input: an edited input then fails validation instead of re-signing itself.
    inputDigest: LOCK[d.caseId]?.input ?? '', sceneRevision: input.kind === 'scene' ? input.scene.revision : input.plan.inputRevision,
    frame: { handedness: 'right', up: 'y', origin, rotation: 'degrees, x then y then z' },
    oracle: { author, method, revision: 1, independentReview: null },
  },
}));

export const FIXTURES: readonly FixtureCase[] = frozen(build());
export const fixture = (caseId: string): FixtureCase => {
  const c = FIXTURES.find((x) => x.manifest.caseId === caseId);
  if (!c) throw new EvaluationRefused([problem('unknown-case', caseId)]);
  return c;
};
/** In an order that says nothing about the answers. */
const HANDOUT = [...FIXTURES].sort((a, b) => byText(sha256(a.manifest.caseId), sha256(b.manifest.caseId)));
/**
 * Inputs only, for whoever is being tested. Case ids and scene titles such as
 * "too-wide" give answers away, so both are replaced by a number. Object ids stay.
 */
export const publicInputs = (): { ref: string; input: FixtureInput }[] => HANDOUT.map((c, i) => {
  const input = structuredClone(c.input), ref = `case-${String(i + 1).padStart(2, '0')}`;
  if (input.kind === 'scene') Object.assign(input.scene, { id: ref, title: ref });
  else Object.assign(input.plan, { id: ref, familyId: ref });
  return { ref, input };
});
/** For the scorer: the case behind a handed-out reference. */
export function caseFor(ref: string): FixtureCase {
  const i = publicInputs().findIndex((x) => x.ref === ref);
  if (i < 0) throw new EvaluationRefused([problem('unknown-case', String(ref))]);
  return HANDOUT[i]!;
}

/** Checks every case and the lock. The lock is compared, never regenerated. */
export function verifyFixtures(cases: readonly FixtureCase[] = FIXTURES, lock: Readonly<Record<string, { input: string; manifest: string }>> = LOCK): Problem[] {
  const e = cases.flatMap(validateCase);
  for (const c of cases) {
    const id = c.manifest.caseId, l = lock[id];
    if (!l) { e.push(problem('not-locked', id)); continue; }
    if (l.input !== inputDigest(c.input)) e.push(problem('input-changed', id));
    if (l.manifest !== digest(c.manifest)) e.push(problem('expectation-changed', id, 'publish a reviewed successor version instead'));
  }
  for (const id of Object.keys(lock)) if (!cases.some((c) => c.manifest.caseId === id)) e.push(problem('case-removed', id));
  return e;
}

export interface SuccessorReview {
  reviewer: string;
  /** Digest of exactly the manifest that was reviewed. */
  manifestDigest: string;
  reason: string;
}
/**
 * Checks a proposed replacement. It accepts only the next version, naming its
 * predecessor, reviewed by someone who did not write the answers. The result
 * is a new lock entry for a person to commit. Nothing is written here, and the
 * old version keeps its digest.
 */
export function acceptSuccessor(previous: FixtureCase, next: FixtureCase, review: SuccessorReview | null): { version: number; lock: { input: string; manifest: string } } {
  const p = previous.manifest, shape = shapeProblems(next);
  if (shape.length) throw new EvaluationRefused(shape);
  const n = next.manifest, e = validateCase(next);
  if (n.caseId !== p.caseId || n.version !== p.version + 1) e.push(problem('version', n.caseId, `expected ${p.caseId} version ${p.version + 1}`));
  if (n.predecessor !== digest(p)) e.push(problem('predecessor', n.caseId));
  if (!review) e.push(problem('review-missing', n.caseId, 'an expectation is never refreshed automatically'));
  else {
    if (!review.reviewer || review.reviewer === n.oracle.author || review.reviewer === p.oracle.author) e.push(problem('self-review', n.caseId));
    if (!matches(review.manifestDigest, HEX64) || review.manifestDigest !== digest(n)) e.push(problem('stale-review', n.caseId, 'the review covers a different manifest'));
    if (!review.reason) e.push(problem('reason', n.caseId));
  }
  if (e.length) throw new EvaluationRefused(e);
  return { version: n.version, lock: { input: inputDigest(next.input), manifest: digest(n) } };
}

/**
 * A signature that survives moving, turning, reordering and renaming: the
 * sorted corner-to-corner distances of every footprint, to the millimetre.
 */
export function shapeSignature(input: FixtureInput): string {
  const footprints = corners2d(input);
  const points = footprints.flat();
  const mm = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.round(Math.hypot(a.x - b.x, a.z - b.z) * 1000);
  const rows = footprints.map((f) => f.flatMap((p) => points.map((q) => mm(p, q))).sort((a, b) => a - b).join(',')).sort(byText);
  return digest(rows);
}
export interface SealedDescriptor {
  inputDigest: string;
  shapeSignature: string;
  familyId: string;
}
/** Run by the custodian of the sealed cases, before they are used. Any overlap spoils the sealed case. */
export function overlapWithPublic(sealed: readonly SealedDescriptor[], cases: readonly FixtureCase[] = FIXTURES): Problem[] {
  return sealed.flatMap((s, i) => cases.flatMap((c) => {
    const how = s.inputDigest === inputDigest(c.input) ? 'same input' : s.familyId === c.manifest.familyId ? 'same family' : s.shapeSignature === shapeSignature(c.input) ? 'same shape after moving or renaming' : null;
    return how ? [problem('sealed-overlaps-public', `sealed[${i}]`, `${c.manifest.caseId}: ${how}`)] : [];
  }));
}
