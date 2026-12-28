/**
 * Three questions about two pictures, answered apart. None of the answers stands in for another: pictures of equal
 * pixels have equal shapes and looks, but pictures that look alike may lack an object, and pictures from two renderers
 * may show the same shapes in other light.
 */
import { EvaluationRefused, problem } from '../../evaluation/contracts/check.ts';
import { imageProblems, type LinearImage } from './image.ts';
import { comparePerceptual, type PerceptualResult } from './perceptual.ts';
import type { ComparisonProfile } from './profiles.ts';
import { compareStructure, type Finding } from './structural.ts';

export interface Kinds {
  /** Whether every value of every pixel is the same number. Only a renderer against itself can be asked for this. */
  pixels: { equal: boolean; different: number; worst: number };
  /** Which object is seen where. Colour plays no part, so two renderers can be held against each other. */
  geometry: {
    /** False too when an object too small to judge its shape may have moved. */
    equal: boolean; findings: Finding[]; elsewhere: number; notJudged: string[];
  };
  /** How it would look on an sRGB display. */
  look: { alike: boolean } & PerceptualResult;
}

export function compareKinds(a: LinearImage, b: LinearImage, limits: Pick<ComparisonProfile, 'structural' | 'perceptual'>): Kinds {
  const wrong = [...imageProblems(a, 'first'), ...imageProblems(b, 'second')];
  if (!wrong.length && (a.width !== b.width || a.height !== b.height)) wrong.push(problem('resolution', 'second', 'both need the same size'));
  if (wrong.length) throw new EvaluationRefused(wrong);
  let different = 0, worst = 0, elsewhere = 0;
  for (let i = 0; i < a.ids.length; i++) {
    const d = Math.max(...[0, 1, 2].map((ch) => Math.abs(a.linear[i * 3 + ch]! - b.linear[i * 3 + ch]!)));
    if (d > 0) different++;
    if (d > worst) worst = d;
    if (a.objects[a.ids[i]!] !== b.objects[b.ids[i]!]) elsewhere++;
  }
  const { findings, notJudged } = compareStructure(a, b, limits.structural), look = comparePerceptual(a, b, limits.perceptual), small = notJudged.filter((x) => x.what === 'shape').map((x) => x.object);
  return { pixels: { equal: different === 0, different, worst }, geometry: { equal: findings.length === 0 && (elsewhere === 0 || small.length === 0), findings, elsewhere, notJudged: small }, look: { alike: look.findings.length === 0, ...look } };
}
