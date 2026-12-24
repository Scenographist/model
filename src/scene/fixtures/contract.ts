/**
 * Fixture contract. A case pairs one frozen input with a manifest of expected
 * facts that were worked out by hand. Every case here is PUBLIC SMOKE: it can
 * show that a checker works, never that a model does.
 */
import { byText, closed, digest, HEX64, ID, isRecord, isUint, matches, problem, SHA40, type Problem } from '../../evaluation/contracts/check.ts';
import type { Scene, SpatialPlan } from './scene-type.ts';

export const FIXTURE_SCHEMA = 'sceno.model.scene-fixture/v1';
export const DOMAINS = ['exhibition', 'architecture', 'games', 'film', 'stage'] as const;
export type Domain = (typeof DOMAINS)[number];
export type FixtureInput = { kind: 'scene'; scene: Scene } | { kind: 'spatial-plan'; plan: SpatialPlan };

/** Length in metres, angle in degrees, volume in cubic metres. */
export type Unit = 'm' | 'm3' | 'deg' | 'count';
export type InvariantKind =
  /** Least horizontal distance between the footprints of two subjects. */
  | 'clear-width'
  /** World axis-aligned extent of one subject; `axis` says which. */
  | 'extent-x' | 'extent-y' | 'extent-z'
  /** Box volume of the first subject minus the box volumes of the others. */
  | 'net-volume'
  | 'centre-distance'
  /** Length of the polyline through the subjects. Plan points are `stop:<id>` and `opening:<id>`. */
  | 'polyline-length'
  /** Width or height a camera sees at the centre of the second subject, along its view axis. */
  | 'frame-width' | 'frame-height'
  | 'horizontal-fov'
  | 'object-count';
export interface FixtureInvariant {
  id: string;
  kind: InvariantKind;
  subjects: string[];
  value: number;
  unit: Unit;
  tolerance: number;
  /** The hand calculation, so a reviewer can repeat it. */
  derivation: string;
}
export type Requirement =
  | { id: string; kind: 'min-clear-width'; subjects: [string, string]; metres: number }
  | { id: string; kind: 'opening-inside-host'; subjects: [opening: string, host: string] }
  | { id: string; kind: 'capsule-passes'; subjects: [string, string]; radius: number }
  | { id: string; kind: 'subject-in-frame'; subjects: [camera: string, subject: string] }
  | { id: string; kind: 'stair-fits'; subjects: [string] };

export type Verdict = 'accept' | 'reject' | 'refuse';
export interface Expectation {
  verdict: Verdict;
  /** Requirement ids that fail. Empty unless the verdict is `reject`. */
  violated: string[];
  refusal: { reason: 'missing-scale' | 'incompatible-constraints'; cites: string[] } | null;
}
/** Rewrites that must leave every invariant and the verdict unchanged. */
export type RigidTransformation = 'translate' | 'rotate-y' | 'reorder' | 'display';

export interface FixtureManifest {
  schema: typeof FIXTURE_SCHEMA;
  caseId: string;
  version: number;
  /** Digest of the manifest this one replaces, or null for the first. */
  predecessor: string | null;
  evidence: 'public-smoke';
  domain: Domain;
  familyId: string;
  rights: string;
  productSha: string;
  /** SHA-256 of the canonical input. */
  inputDigest: string;
  sceneRevision: number;
  /** Seed for generated mutations of this case. */
  seed: number;
  /** null when the source has no known scale. Then nothing may be measured. */
  units: 'm' | null;
  frame: { handedness: 'right'; up: 'y'; origin: string; rotation: 'degrees, x then y then z' };
  /** Stable ids: where each came from and what it is called in the input. */
  idMap: { source: string; id: string }[];
  /** What a derived input could not carry over from its source, or changed. */
  losses: { at: string; reason: string }[];
  allowed: RigidTransformation[];
  invariants: FixtureInvariant[];
  requirements: Requirement[];
  expected: Expectation;
  oracle: { author: string; method: string; revision: number; independentReview: { reviewer: string; reference: string } | null };
}
export interface FixtureCase {
  input: FixtureInput;
  manifest: FixtureManifest;
}

export const inputDigest = (input: FixtureInput): string => digest(input.kind === 'scene' ? input.scene : input.plan);
/** Ignores the order objects are listed in. Order-sensitive data (operations, cues, route segments) keeps its order. */
export function contentDigest(input: FixtureInput, orderedOperations: readonly unknown[] = []): string {
  const byId = <T extends { id: string }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => byText(a.id, b.id));
  const body = input.kind === 'scene'
    ? { ...input.scene, objects: byId(input.scene.objects) }
    : { ...input.plan, rooms: byId(input.plan.rooms), walls: byId(input.plan.walls), openings: byId(input.plan.openings), objects: byId(input.plan.objects), constraints: byId(input.plan.constraints) };
  return digest({ body, operations: [...orderedOperations] });
}

const MANIFEST_KEYS = ['schema', 'caseId', 'version', 'predecessor', 'evidence', 'domain', 'familyId', 'rights', 'productSha', 'inputDigest', 'sceneRevision', 'seed', 'units', 'frame', 'idMap', 'losses', 'allowed', 'invariants', 'requirements', 'expected', 'oracle'];

export function idsOf(input: FixtureInput): string[] {
  if (input.kind === 'scene') return input.scene.objects.map((o) => o.id);
  const p = input.plan;
  return [...p.rooms, ...p.walls, ...p.openings, ...p.objects, ...p.route.stops, ...p.route.segments, ...p.constraints].map((x) => x.id);
}

export function validateCase(c: FixtureCase): Problem[] {
  const m = c.manifest, at = isRecord(m) && typeof m.caseId === 'string' ? m.caseId : 'fixture';
  const e = closed(m, MANIFEST_KEYS, at);
  if (e.length) return e;
  if (m.schema !== FIXTURE_SCHEMA) e.push(problem('schema', at));
  if (!matches(m.caseId, ID) || !isUint(m.version) || m.version < 1) e.push(problem('identity', at));
  if (m.version === 1 ? m.predecessor !== null : !matches(m.predecessor, HEX64)) e.push(problem('predecessor', at));
  if (m.evidence !== 'public-smoke') e.push(problem('evidence', at, 'fixtures in this repository are public'));
  if (!DOMAINS.includes(m.domain)) e.push(problem('domain', at));
  if (!m.rights) e.push(problem('rights', at));
  if (!matches(m.productSha, SHA40)) e.push(problem('product-sha', at));
  let d: string | null = null;
  try { d = inputDigest(c.input); } catch { e.push(problem('input-not-canonical', at)); }
  if (d !== null && d !== m.inputDigest) e.push(problem('input-changed', at, 'the input no longer matches the bytes the answers were made for'));
  const revision = c.input.kind === 'scene' ? c.input.scene.revision : c.input.plan.inputRevision;
  if (m.sceneRevision !== revision) e.push(problem('stale-revision', at));
  if (c.input.kind === 'spatial-plan' && c.input.plan.units !== m.units) e.push(problem('units', at));
  if (m.units === null && m.invariants.some((i) => i.unit !== 'count')) e.push(problem('measured-without-scale', at));
  const ids = new Set(idsOf(c.input));
  if (new Set(m.idMap.map((x) => x.id)).size !== m.idMap.length) e.push(problem('id-map', at, 'an id is mapped twice'));
  for (const x of m.idMap) if (!ids.has(x.id)) e.push(problem('missing-identity', at, x.id));
  const known = (s: string) => ids.has(s.replace(/^(stop|opening):/, ''));
  for (const i of m.invariants) {
    if (!Number.isFinite(i.value) || !(i.tolerance >= 0) || !i.derivation) e.push(problem('invariant', `${at}.${i.id}`));
    for (const s of i.subjects) if (!known(s)) e.push(problem('missing-identity', `${at}.${i.id}`, s));
  }
  if (new Set([...m.invariants, ...m.requirements].map((i) => i.id)).size !== m.invariants.length + m.requirements.length) e.push(problem('duplicate-id', at));
  const x = m.expected;
  for (const v of x.violated) if (!m.requirements.some((r) => r.id === v)) e.push(problem('unknown-requirement', at, v));
  if ((x.verdict === 'reject') !== (x.violated.length > 0) || (x.verdict === 'refuse') !== (x.refusal !== null)) e.push(problem('expected', at));
  if (!m.oracle.author || !m.oracle.method) e.push(problem('oracle', at));
  if (m.oracle.independentReview && m.oracle.independentReview.reviewer === m.oracle.author) e.push(problem('self-review', at));
  return e;
}
