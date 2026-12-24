/** Blocked, then structural, then numeric, then perceptual. It returns a report and never touches the reference. */
import { canonical, digest, EvaluationRefused, HEX64, isRecord, matches, problem, type Problem } from '../../evaluation/contracts/check.ts';
import type { EvidenceClass } from '../../evaluation/contracts/outcome.ts';
import { classifyDevice, type DeviceClass } from './device.ts';
import { imageProblems, linearDigest, type LinearImage } from './image.ts';
import { supportedClaim, validateManifest, type RenderManifest } from './manifest.ts';
import { compareNumeric } from './numeric.ts';
import { comparePerceptual } from './perceptual.ts';
import { PROFILES, profileDigest } from './profiles.ts';
import { sessionProblems, type ViewportEvent } from './session.ts';
import { compareStructure, type Finding, type Structure } from './structural.ts';

export const RENDER_REPORT_SCHEMA = 'sceno.model.render-comparison/v1';
export interface Render {
  manifest: RenderManifest;
  image: LinearImage;
  /** Required for the viewport workload. */
  session?: readonly ViewportEvent[];
}
export interface ComparisonRequest {
  reference: Render;
  candidate: Render;
  /** Digest of the reference manifest that was approved. The only way to move it is a reviewed change by a person. */
  approvedReference: string;
  profileId: string;
  /** Digest of the thresholds fixed before the run. */
  approvedProfile: string;
}
export type StageResult = 'pass' | 'fail' | 'not-run';
export interface RenderReport {
  schema: typeof RENDER_REPORT_SCHEMA;
  status: 'accepted' | 'rejected' | 'blocked';
  blockers: Problem[];
  stages: { structural: StageResult; numeric: StageResult; perceptual: StageResult };
  findings: Finding[];
  /** Objects too small to judge by shape or colour. */
  notJudged: Structure['notJudged'];
  /** For information. `meanSsim` and the two worst-tile figures also have limits in the profile; a good average never outweighs a failure. */
  overall: { globalMeanAbs: number | null; meanSsim: number | null; minTileSsim: number | null; maxTileDeltaE: number | null };
  reference: { manifest: string; linear: string; deviceClass: DeviceClass };
  candidate: { manifest: string; linear: string; deviceClass: DeviceClass };
  profile: { id: string; digest: string; calibration: string };
  /** `synthetic` when either side is. */
  evidenceClass: EvidenceClass;
  claim: string;
}

/** Settings that must be equal before pixels mean anything. Device, runtime and renderer build may differ and are reported. */
const SAME = ['workload', 'scene', 'frame', 'assets', 'camera', 'lights', 'seed', 'samples', 'width', 'height', 'color', 'exposure', 'toneMap', 'environment', 'backgroundLinear'] as const;

function blockersOf(q: ComparisonRequest): Problem[] {
  const e: Problem[] = [], profile = PROFILES.find((p) => p.id === q.profileId);
  if (!profile) e.push(problem('unknown-profile', q.profileId));
  else if (profileDigest(profile) !== q.approvedProfile) e.push(problem('thresholds-changed', q.profileId, 'the approved profile digest is different'));
  for (const side of ['reference', 'candidate'] as const) {
    const { manifest: m, image, session } = q[side], found = validateManifest(m, side);
    e.push(...found);
    const shape = imageProblems(image, `${side}.image`);
    e.push(...shape);
    if (found.length || shape.length) continue;
    if (image.width !== m.width || image.height !== m.height) e.push(problem('resolution', `${side}.image`, `${image.width}×${image.height}, the manifest says ${m.width}×${m.height}`));
    if (linearDigest(image) !== m.output.linearDigest) e.push(problem('output-changed', `${side}.image`, 'the pixels are not the ones the manifest describes'));
    if (m.workload === 'viewport-webgl') e.push(...(session ? sessionProblems(session, m) : [problem('no-session-log', side, 'context loss and stale textures cannot be ruled out')]));
  }
  if (e.length) return e;
  const r = q.reference.manifest, c = q.candidate.manifest;
  if (!matches(q.approvedReference, HEX64) || digest(r) !== q.approvedReference) e.push(problem('reference-changed', 'reference', 'not the approved reference; a reference is never refreshed by a run'));
  const list = (m: RenderManifest, k: (typeof SAME)[number]): string => canonical(k === 'assets' || k === 'lights' ? [...m[k]].sort((x, y) => (x.id < y.id ? -1 : 1)) : m[k]);
  for (const k of SAME) if (list(r, k) !== list(c, k)) e.push(problem(`${k.toLowerCase()}-differs`, 'candidate'));
  const [rd, cd] = [classifyDevice(r.device).deviceClass, classifyDevice(c.device).deviceClass];
  if (profile && (r.workload !== profile.workload || !profile.devices.some(([x, y]) => x === rd && y === cd))) e.push(problem('profile-does-not-apply', q.profileId, `${r.workload}: ${rd} against ${cd}`));
  if (r.evidenceClass !== c.evidenceClass) e.push(problem('mixed-evidence', 'candidate', 'synthetic and measured images cannot be compared'));
  return e;
}

export function compareRenders(q: ComparisonRequest): RenderReport {
  if (!isRecord(q) || !isRecord(q.reference) || !isRecord(q.candidate)) throw new EvaluationRefused([problem('request', 'comparison', 'needs a reference and a candidate')]);
  const blockers = blockersOf(q), profile = PROFILES.find((p) => p.id === q.profileId);
  const side = ({ manifest, image }: Render) => {
    const ok = !validateManifest(manifest).length;
    return { manifest: ok ? digest(manifest) : '', linear: imageProblems(image, '').length ? '' : linearDigest(image), deviceClass: ok ? classifyDevice(manifest.device).deviceClass : 'unknown' as const };
  };
  const report: RenderReport = {
    schema: RENDER_REPORT_SCHEMA, status: 'blocked', blockers, stages: { structural: 'not-run', numeric: 'not-run', perceptual: 'not-run' }, findings: [], notJudged: [],
    overall: { globalMeanAbs: null, meanSsim: null, minTileSsim: null, maxTileDeltaE: null }, reference: side(q.reference), candidate: side(q.candidate),
    profile: { id: q.profileId, digest: profile ? profileDigest(profile) : '', calibration: profile?.calibration ?? 'not-calibrated' },
    evidenceClass: [q.reference, q.candidate].every((x) => x.manifest?.evidenceClass === 'measured') ? 'measured' : 'synthetic', claim: 'Nothing: the images were not compared.',
  };
  if (blockers.length || !profile) return report;
  const a = q.reference.image, b = q.candidate.image, s = compareStructure(a, b, profile.structural);
  report.findings.push(...s.findings);
  report.notJudged = s.notJudged;
  report.stages.structural = s.findings.length ? 'fail' : 'pass';
  // Overall figures are always reported, so a high similarity beside a rejection is visible.
  const n = compareNumeric(a, b, s, profile.numeric), v = comparePerceptual(a, b, profile.perceptual);
  report.overall = { globalMeanAbs: n.globalMeanAbs, meanSsim: v.meanSsim, minTileSsim: v.minTileSsim, maxTileDeltaE: v.maxTileDeltaE };
  if (!s.findings.length) {
    report.stages.numeric = n.findings.length ? 'fail' : 'pass';
    report.findings.push(...n.findings);
    if (!n.findings.length) {
      report.stages.perceptual = v.findings.length ? 'fail' : 'pass';
      report.findings.push(...v.findings);
    }
  }
  report.status = report.findings.length ? 'rejected' : 'accepted';
  report.claim = report.status === 'accepted' ? supportedClaim(q.candidate.manifest) : 'The candidate does not match the reference under this profile.';
  return report;
}
