/**
 * Comparison thresholds, fixed before any image is compared. A report carries
 * the profile's digest, and a comparison names the digest it expects, so a
 * threshold cannot move after a run. No threshold here is calibrated against
 * measured hardware variation: that needs repeated runs on real devices.
 */
import { digest, EvaluationRefused, frozen, problem } from '../../evaluation/contracts/check.ts';
import type { DeviceClass } from './device.ts';
import type { Workload } from './manifest.ts';

export interface ComparisonProfile {
  id: string;
  version: number;
  workload: Workload;
  /** Device classes this profile may compare, as [reference, candidate]. */
  devices: [DeviceClass, DeviceClass][];
  structural: {
    /** Pixels an object needs before its shape is judged. An object smaller than this in both images only has to be present. */
    minPixels: number;
    objectIoU: number;
    /** Mask disagreement beyond the edge band, as a share of the object. */
    outsideBand: number;
    bandRadius: number;
    /** Centroid shift in pixels. */
    maxShift: number;
  };
  numeric: {
    /** Mean linear value of each object, per channel: absolute plus relative allowance. */
    patchAbs: number;
    patchRel: number;
    tile: number;
    /** Worst tile, mean absolute linear difference. */
    tileMeanAbs: number;
    /** Worst single interior pixel, linear. */
    maxAbs: number;
  };
  perceptual: { tile: number; minTileSsim: number; meanSsim: number; maxTileDeltaE: number };
  calibration: 'not-calibrated';
}

const strict: Pick<ComparisonProfile, 'structural' | 'numeric' | 'perceptual' | 'calibration' | 'version'> = {
  version: 1,
  structural: { minPixels: 16, objectIoU: 0.98, outsideBand: 0.001, bandRadius: 1, maxShift: 0.25 },
  numeric: { patchAbs: 0.002, patchRel: 0.01, tile: 8, tileMeanAbs: 0.01, maxAbs: 0.05 },
  perceptual: { tile: 8, minTileSsim: 0.9, meanSsim: 0.99, maxTileDeltaE: 2 },
  calibration: 'not-calibrated',
};
export const PROFILES: readonly ComparisonProfile[] = frozen([
  { id: 'offline-still-cpu', workload: 'offline-still', devices: [['cpu', 'cpu'], ['synthetic', 'synthetic']], ...strict },
  {
    id: 'viewport-software', workload: 'viewport-webgl', devices: [['software-gpu', 'software-gpu'], ['synthetic', 'synthetic']], ...strict,
    structural: { ...strict.structural, objectIoU: 0.96, maxShift: 0.5 },
  },
  {
    id: 'viewport-hardware', workload: 'viewport-webgl', devices: [['physical-gpu', 'physical-gpu']], ...strict,
    structural: { ...strict.structural, objectIoU: 0.95, maxShift: 0.5 }, numeric: { ...strict.numeric, patchRel: 0.02, tileMeanAbs: 0.02, maxAbs: 0.1 }, perceptual: { tile: 8, minTileSsim: 0.85, meanSsim: 0.98, maxTileDeltaE: 3 },
  },
] satisfies ComparisonProfile[]);

export const profileDigest = (p: ComparisonProfile): string => digest(p);
export function comparisonProfile(id: string): ComparisonProfile {
  const p = PROFILES.find((x) => x.id === id);
  if (!p) throw new EvaluationRefused([problem('unknown-profile', id)]);
  return p;
}
