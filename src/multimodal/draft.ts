// What a person gets to review (#34). A draft is never applied from here.
import { byText } from '../research/canonical.ts';
import { requireThat } from '../research/ports.ts';
import { uprightSize } from './frame.ts';
import type { Axis, Measurement } from './measure.ts';
import type { Observation } from './observe.ts';

/** The parts of the product's brief reference assertion that an observation can fill in. Its decision stays with the designer. */
export interface Suggestion {
  readonly status: 'suggested';
  readonly confidence: 'unverified';
  readonly digest: string;
  readonly locator: { readonly kind: 'image' | 'pdf'; readonly fileId: string; readonly page?: number; readonly region: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number } };
  readonly intent: { readonly role: 'dimension'; readonly axis: Axis; readonly metres: number; readonly metresPerUnit: number };
}
export interface Draft {
  readonly use: 'review-only';
  readonly suggestion: Suggestion | null;
  readonly measurement: Measurement;
  /** Observations by ID, so that a reviewer can go from the number back to the pixels. */
  readonly evidence: readonly string[];
  readonly limits: string;
}

export function draft(axis: Axis, measurement: Measurement, observations: readonly Observation[]): Draft {
  const limits = 'Read from an image. It is not a survey, and it says nothing about construction, load or installation safety.';
  if (measurement.status === 'abstained') return { use: 'review-only', suggestion: null, measurement, evidence: [], limits };
  const evidence = [...new Set([...measurement.target, ...measurement.scale.anchors, ...measurement.witness.ids])].sort(byText);
  const found = observations.filter((o) => measurement.target.includes(o.id)), first = found[0];
  requireThat(first !== undefined && evidence.every((id) => observations.some((o) => o.id === id)), 'evidence-missing');
  // The product's scale is one number per unit. A perspective view has none, so there is nothing to suggest.
  if (measurement.scale.metresPerPixel === null) return { use: 'review-only', suggestion: null, measurement, evidence, limits };
  const { width, height } = uprightSize(first.provenance.frame), points = found.flatMap((o) => o.points), pad = first.sigmaPx;
  const part = (v: number, whole: number): number => Math.min(1, Math.max(0, v / whole));
  const region = {
    left: part(Math.min(...points.map((p) => p.x)) - pad, width), top: part(Math.min(...points.map((p) => p.y)) - pad, height),
    right: part(Math.max(...points.map((p) => p.x)) + pad, width), bottom: part(Math.max(...points.map((p) => p.y)) + pad, height),
  };
  const { page, sourceDigest } = first.provenance, digest = sourceDigest;
  return {
    use: 'review-only', measurement, evidence, limits,
    suggestion: { status: 'suggested', confidence: 'unverified', digest, locator: { kind: page === null ? 'image' : 'pdf', fileId: digest, ...(page === null ? {} : { page }), region }, intent: { role: 'dimension', axis, metres: measurement.metres, metresPerUnit: measurement.scale.metresPerPixel } },
  };
}
