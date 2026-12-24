import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManualClock } from '../../src/core/clock.ts';
import { loadTeamApi, Supervisor, SYNTHETIC_MODEL } from '../../src/orchestration/index.ts';
import type { Budget, Challenge, Delivery, Evaluation, EvaluationsDoc, ModelIdentity, QualifyInput, Review, RolesDoc, SupervisorOptions, TeamApi, TeamPlan } from '../../src/orchestration/index.ts';
import type { ProductModules } from '../../src/policy/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { buildSyntheticRepo } from '../../src/testing/synthetic-repo.ts';
import { load } from '../admission/helpers.ts';

export const GEO = 'agent-geometry-1';
export const GEO2 = 'agent-geometry-2';
export const AUDIO = 'agent-audio-1';
export const CAD = 'agent-cad-1';
export const HUMAN = 'owner';
export const GEO_FILE = 'shared/units.ts';
export const AUDIO_FILE = 'shared/sound/portal.ts';
export const MINUTE = 60_000;
const ROSTER = { [GEO]: 'geometry', [GEO2]: 'geometry', [AUDIO]: 'audio', [CAD]: 'cad', 'agent-physics-1': 'physics', 'agent-interop-1': 'interop', 'agent-frontend-1': 'frontend' };

let loaded: Promise<{ api: TeamApi; product: ProductModules; roles: RolesDoc; evaluations: EvaluationsDoc }> | undefined;
/** The product's modules with its own synthetic roles and evaluations. */
export const team = (): NonNullable<typeof loaded> => (loaded ??= (async () => {
  const { product } = await load();
  const read = <T>(name: string): T => JSON.parse(readFileSync(product.file(`scripts/intelligence/fixtures/specialists/${name}.json`), 'utf8')) as T;
  return { api: await loadTeamApi(product), product, roles: read<RolesDoc>('roles'), evaluations: read<EvaluationsDoc>('evaluations') };
})());

export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export async function bench() {
  const { api, product, roles, evaluations } = await team();
  const repo = buildSyntheticRepo([{ message: 'synthetic: base', files: { [GEO_FILE]: 'export const metre = 1;\n', [AUDIO_FILE]: 'export const gain = 1;\n', 'README.md': '# synthetic\n' } }]);
  const root = mkdtempSync(join(tmpdir(), 'sceno-supervisor-'));
  process.once('exit', () => { repo.dispose(); rmSync(root, { recursive: true, force: true }); });
  const clock = new ManualClock();
  const model: ModelIdentity = evaluations.results[0]!.model;
  const budget: Budget = evaluations.results[0]!.budget;
  const s = { stop: false as unknown, deliveries: new Map<string, Delivery>(), approved: new Set<string>(), models: { granted: false, reason: 'unsupported-subject' } };
  const authority = { roles: new Set([api.digest(roles)]), evaluations: new Set([api.digest(evaluations)]), authorizeModel: () => s.models };
  const options: SupervisorOptions = { api, root, clock, authority, roster: ROSTER, stopped: () => s.stop, deliveryOf: (_, id) => s.deliveries.get(id) ?? null, isApproved: (d) => s.approved.has(d) };
  const supervisor = new Supervisor(options);
  supervisor.create();
  const plan: TeamPlan = api.decompose({ schema: api.TASK_SCHEMA, id: 'doorway', baseSha: repo.head, taskClass: 'routine', domains: [], paths: [GEO_FILE, AUDIO_FILE], actions: ['read_repo', 'run_tests', 'propose_patch'] }, roles);
  const input = (over: Partial<QualifyInput> = {}): QualifyInput => ({ plan, functions: { 'doorway-1': 'cue-reasoning', 'doorway-2': 'geometry' }, roles, evaluations, model, budget, mode: 'rehearsal', ...over });
  const scope = { repository: 'example/synthetic', issue: 16, runId: sha256('run-1') };
  const register = (over: Partial<QualifyInput> = {}, runId = scope.runId, issue = 16) => supervisor.register({ ...input(over), scope: { ...scope, runId, issue }, humans: [HUMAN] });
  /** Believes changed synthetic scores, as a control plane would after sealing them. */
  const scored = (change: (e: Mutable<Evaluation>) => void, extra: readonly Evaluation[] = []): EvaluationsDoc => {
    const doc = { ...evaluations, results: [...evaluations.results.map((e) => { const c = structuredClone(e) as Mutable<Evaluation>; change(c); return c; }), ...extra] };
    authority.evaluations.add(api.digest(doc));
    return doc;
  };
  const review = (role: string, who: string, author: string, patch: Buffer, id: string, over: Partial<Review> = {}): Review => ({ schema: api.REVIEW_SCHEMA, taskId: id, reviewerRole: role, reviewerIdentity: who, authorIdentity: author, baseSha: repo.head, patchDigest: sha256(patch), verdict: 'approve', findings: [], ...over });
  const challenge = (role: string, who: string, patch: Buffer, over: Partial<Challenge> = {}): Challenge => ({ schema: api.CHALLENGE_SCHEMA, challengerIdentity: who, challengerRole: role, patchDigest: sha256(patch), reproduced: false, claim: 'boundary values', evidenceDigest: sha256('evidence'), ...over });
  return { api, product, roles, evaluations, repo, root, clock, model, budget, s, authority, options, supervisor, plan, input, scope, register, scored, review, challenge, synthetic: SYNTHETIC_MODEL };
}
