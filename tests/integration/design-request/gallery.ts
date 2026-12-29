// The gallery of contracts/testing/design-request.v1.json, as both sides of the replay read it. All of it is made up.
import { readFileSync } from 'node:fs';
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { PERMISSIONS, recordsFrom, type FilePermission, type Permissions } from '../../../src/research/permissions.ts';
import { claimCandidates, project, ProjectionGate } from '../../../src/research/projection.ts';
import { reconcile } from '../../../src/research/reconcile.ts';
import { sceneContext, type SceneContext } from '../../../src/scene/context/index.ts';
import type { MoveOp } from '../../../src/service/edit-planner.ts';
import type { Problem } from '../../../src/spatial/alternatives/contract.ts';
import { COLUMNS, manifest, reader, syntheticRow, tsv } from '../../research/fixtures.ts';
import { exhibition, records } from '../../scene/graph/support.ts';
import { assistant } from '../../scene/query/support.ts';
import { box } from '../../scene/support.ts';

export interface Refused { readonly id: string; readonly what: string; readonly at: string; readonly code: string }
export interface Interruption { readonly place: string; readonly what: string; readonly asked: number; readonly then: string }
export interface Fixture {
  readonly schema: string; readonly product: { readonly pinned: string; readonly adapter: { readonly pullRequest: number; readonly file: string } }; readonly outcome: string; readonly locks: readonly string[];
  readonly scene: { readonly id: string; readonly project: string; readonly revision: number; readonly pillar: { x: number; z: number }; readonly case: { x: number; y: number; z: number } };
  readonly request: { readonly text: string; readonly metres: number }; readonly expected: { readonly object: string; readonly gapM: number; readonly slideM: number; readonly toleranceM: number };
  readonly cases: readonly Refused[]; readonly rail: { readonly cases: readonly { readonly id: string; readonly what: string; readonly status: number; /** What the service said, or the kind of row. */ readonly code: string | null }[] }; readonly again: { readonly asked: number; readonly sameBytes: boolean }; readonly interruptions: readonly Interruption[]; readonly measured: { readonly cold: number; readonly warm: number };
}
export const FIXTURE_FILE = 'contracts/testing/design-request.v1.json';
export const fixture = JSON.parse(readFileSync(new URL(`../../../${FIXTURE_FILE}`, import.meta.url), 'utf8')) as Fixture;
const { scene: at } = fixture;

export const NOW = Date.parse('2026-12-27T12:00:00Z'), ACCOUNT = 'user-1', GRANT = 'grant-1', EPOCH = 4;
export const gallery = (revision = at.revision) => exhibition(revision, (s) => { s.objects.push(box('pillar', at.pillar.x, at.pillar.z, [1, 1, 3], { kind: 'column', locked: true }), box('case', at.case.x, at.case.z)); });
export type GalleryScene = ReturnType<typeof gallery>;

/** What the product knows now. The service reads it again whenever it matters, and can't change it. */
export interface Authority { readonly revision: number; readonly documentSha256: string; readonly epoch: number; readonly permission: string | null; readonly withdrawn: boolean }
/** What the person asked, typed. It travels as the instruction of the signed request. */
export interface Asked {
  readonly text: string; readonly project: string; readonly metres: number | null; readonly wish: number | null; readonly cue: { readonly id: string; readonly start: number; readonly want: number } | null;
  readonly documentSha256: string; readonly epoch: number; readonly permission: string;
}
/** What has to be the same at every stage. Each side works it out for itself. */
export interface Link { readonly project: string; readonly scene: string; readonly revision: number; readonly documentSha256: string; readonly opsSha256: string | null; readonly witnesses: string | null }
export interface Answer { readonly candidateId: string; readonly ops: readonly MoveOp[]; readonly link: Link; readonly plan: string }
export const opsDigest = (ops: unknown): string => digestJson(ops);

/** One reference that somebody wrote down, with the permission to use it. */
export async function contextFor(scene: GalleryScene, authority: () => Authority): Promise<{ context: SceneContext; cleared: () => boolean }> {
  // The project and the scene are those of the document, so a scene that the product made itself works too.
  const projectId = scene.projectId as string, id = scene.id as string;
  const file = tsv(COLUMNS, [syntheticRow('SYN-RES-001', { Claim: 'A plinth needs a walkway around it.' })]), policy = { decide: () => ({ allow: true, reason: 'ok' }) };
  const admission = { epoch: () => authority().epoch, check: () => ({ granted: true, epoch: authority().epoch, reason: 'ok' }) };
  const report = reconcile({ ...manifest([{ id: 's0', bytes: file, over: { path: 'one.tsv' } }]), project: projectId }, { policy, principal: 'p', now: NOW, read: reader({ 'one.tsv': file }) });
  const candidates = claimCandidates(report, { domain: 'research', classification: ['public'] }), answers = Object.fromEntries(PERMISSIONS.map((k) => [k, 'granted'])) as FilePermission['answers'];
  const permissions = (): Permissions => ({ schema: 'sceno.model.research-permissions/v1', project: projectId, files: [{ sha256: sha256(file), answers, basis: 'CC0-1.0', decidedBy: 'person:someone', decidedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-03-01T00:00:00Z', withdrawnAt: authority().withdrawn ? '2026-12-27T11:00:00Z' : null }] });
  const { projection } = project(candidates, { project: projectId, principal: 'p', use: 'cite', fixture: true, policy, admission, records: recordsFrom(permissions, candidates, () => NOW), clock: () => NOW });
  const gate = new ProjectionGate({ admission, clock: () => NOW, drop: () => undefined });
  gate.send(projection, () => null);
  const built = await sceneContext({ scene: (await assistant(records({ live: scene, projectId, sceneId: id }))).engine, epoch: () => authority().epoch, now: () => NOW, research: { projection, partly: new Set(), live: (d) => gate.live(d) } },
    { principal: 'reader-1', projectId, sceneId: id, revision: { of: 'live', number: null }, purpose: 'plan', text: 'Does a plinth need a walkway?', locale: 'en' });
  if (built.status !== 'ready') throw new Refusal('CONTEXT_REFUSED', built.reason);
  return { context: built.context, cleared: () => gate.live(projection.digest) };
}

export const placeOf = (s: GalleryScene, id: string): MoveOp['position'] => s.objects.find((o) => o.id === id)!['position'] as MoveOp['position'];
const rect = (x: number, z: number, half = 0.5): [number, number][] => [[x - half, z - half], [x + half, z - half], [x + half, z + half], [x - half, z + half]];
/** The limit for the second check, written here and not taken from the planner. */
export const problemOf = (s: GalleryScene, metres: number): Problem => {
  const solid = (id: string, top: number, locked: boolean) => { const { x, z } = placeOf(s, id); return { id, role: 'object', outline: rect(x, z), base: 0, top, opaque: true, locked }; };
  return { scene: { schema: 'sceno.model.route-scene/v1', id: s.id, revision: s.revision, units: 'm', scaleSource: 'authored', rooms: [{ id: 'room', outline: rect(0, 0, 10) }], portals: [], routes: [], solids: [solid('pillar', 3, true), solid('case', 1, false)] },
    revision: s.revision, freedoms: [{ object: 'case', zone: rect(0, 0, 10), maxMoveM: 3 }], limits: [{ id: 'gap', kind: 'separation', objects: ['pillar', 'case'], minM: metres }], goals: [{ id: 'still', kind: 'movement', weight: 1, scale: 1 }], outputs: {}, seed: 1, budget: 200 } as unknown as Problem;
};
