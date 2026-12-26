/**
 * The review packet for a candidate run: what was asked, of whom, and what
 * came back. The digest covers every input, expected value and tolerance, so a
 * packet written for other cases is recognisably stale.
 *
 *   SCENO_PRODUCT_PATH=<repository> SCENO_PRODUCT_MODULES=<install> node bin/run.mjs src/spatial/geometry/evidence.ts
 */
import { pathToFileURL } from 'node:url';
import { digestJson } from '../../core/digest.ts';
import { CASES, UNANSWERABLE } from './cases.ts';
import { productCandidate } from './product.ts';
import { productFromEnvironment } from './product-modules.ts';
import { exactReference } from './reference.ts';
import { coverage, runCases, runUnanswerable, summarize, type Candidate, type GeometryCase, type Unanswerable } from './suite.ts';

export const EVIDENCE_SCHEMA = 'sceno.model.geometry-evidence/v2';
export function casesDigest(cases: readonly GeometryCase[]): string {
  const rows = cases.map((c) => [c.id, c.operation, c.kind, c.input, c.expected, c.unit, c.tolerance.abs, c.tolerance.rel, c.reference.method]);
  return digestJson(rows);
}
/** NaN and Infinity have no JSON form, and here they are the point of the input. */
export const unanswerableDigest = (inputs: readonly Unanswerable[]) =>
  digestJson(JSON.parse(JSON.stringify(inputs, (_, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v))));

export function packet(candidate: Candidate, cases: readonly GeometryCase[], unanswerable: readonly Unanswerable[]) {
  const rows = runCases(candidate, cases);
  return {
    schema: EVIDENCE_SCHEMA,
    evidence: 'synthetic',
    candidate: candidate.source,
    casesSha256: casesDigest(cases),
    unanswerableSha256: unanswerableDigest(unanswerable),
    summary: summarize(rows),
    coverage: coverage(exactReference, cases, unanswerable),
    rows: rows.map((r) => ({ id: r.id, unit: r.unit, expected: r.expected, observed: r.observed, allowed: r.allowed, error: r.error, status: r.status, reason: r.reason })),
    unanswerable: runUnanswerable(candidate, unanswerable),
    limits: 'Agreement on synthetic shapes. It says nothing about a venue, a fabrication tolerance or a receiving application.',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = productFromEnvironment();
  if ('unavailable' in at) {
    console.error(`not run: ${at.unavailable}. This is not a pass.`);
    process.exitCode = 2;
  } else {
    const own = summarize(runCases(exactReference, CASES)), out = packet(await productCandidate(at), CASES, UNANSWERABLE);
    console.log(JSON.stringify({ ...out, referenceSelfCheck: own }, null, 2));
    process.exitCode = own.pass === CASES.length && out.summary.fail === 0 ? 0 : 1;
  }
}
