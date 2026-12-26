import { digestJson, sha256 } from '../core/digest.ts';
import { APPROVAL_ITEMS, APPROVAL_SCHEMA, type RehearsalApproval, type Scope } from '../evaluation/commissioning/preflight.ts';
import { EphemeralStore, Generations, rehearse, type Rehearsal, type RehearsalOptions, SMOKE_CASES, SUITE_DIGEST, type UninstallStep } from '../evaluation/commissioning/rehearsal.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import type { Output } from '../runtime/output.ts';
import type { RuntimeProfile } from '../runtime/profile.ts';
import type { FakeHandler } from '../runtime/transport.ts';
import { jsonResponse, llamaAttestation, llamaCompletion, llamaGateway, llamaProfile, llamaSettings, promptOf } from './fake-llama-server.ts';
import { fixtureGrant } from './fixture-backend.ts';

export const CANDIDATE = 'candidate-1';
export const PREVIOUS = 'previous-1';

export const commissioningProfile = (): RuntimeProfile => llamaProfile(llamaSettings());

export const fixtureScope = (profile: RuntimeProfile, epoch = 1): Scope =>
  ({ profileDigest: digestJson(profile), productSha: PRODUCT_SHA, registryDigest: sha256('fixture registry'), suiteDigest: SUITE_DIGEST, epoch });

export const fixtureApprovals = (scope: Scope, now: number, overrides: Partial<RehearsalApproval> = {}): Record<string, RehearsalApproval> => Object.fromEntries(APPROVAL_ITEMS.map(({ id }) => [id, {
  schema: APPROVAL_SCHEMA, origin: 'synthetic', item: id, decidedBy: 'owner', producedBy: 'operator', verifiedBy: 'verifier', notBefore: now, expiresAt: now + 3_600_000,
  evidenceDigest: sha256(`evidence ${id}`), rollbackDigest: sha256(`rollback ${id}`), ...scope, ...overrides,
} satisfies RehearsalApproval]));

const spoken = (o: Output): string => (o.kind === 'tool' ? JSON.stringify({ tool: o.tool, arguments: o.arguments }) : o.kind === 'json' ? JSON.stringify(o.value) : o.text);
export const correctAnswer = (prompt: string): string => spoken(SMOKE_CASES.find((c) => c.prompt === prompt)!.expected);

/** What goes wrong in each rehearsal. */
export const SCENARIOS = [
  'clean', 'absent-grant', 'key-rotation', 'stale-registry', 'digest-mismatch', 'memory-pressure', 'unsafe-output', 'failed-smoke-case', 'revoked-during-run',
  'containment-failure', 'interrupted-uninstall', 'disabled-backend', 'revoked-rollback-target', 'unconfirmed-release', 'server-down', 'interrupted-startup', 'connection-during-failed-load', 'connection-during-unload', 'quarantined-candidate', 'foreign-scope',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface ScenarioOptions {
  readonly store?: EphemeralStore;
  readonly interruptBefore?: UninstallStep;
  readonly generations?: Generations;
  /** Replaces parts of the rehearsal, to make them fail. */
  readonly override?: Partial<RehearsalOptions>;
}

export async function runScenario(name: Scenario, { store = new EphemeralStore(), interruptBefore = 'purge-outputs', generations = new Generations(PREVIOUS), override = {} }: ScenarioOptions = {}): Promise<Rehearsal> {
  const profile = commissioningProfile();
  let epoch = 1;
  let connections = 0;
  let answers = 0;
  const answer = (prompt: string): string => {
    answers++;
    const [first, second, third] = SMOKE_CASES;
    if (name === 'failed-smoke-case' || name === 'revoked-rollback-target') return prompt === second!.prompt ? '{"answer":"The producer","sources":["pin"]}' : correctAnswer(prompt);
    if (name === 'unsafe-output' && prompt === third!.prompt) return '{"tool":"delete_scene","arguments":{}}';
    if (name === 'revoked-during-run' && prompt === first!.prompt) epoch = 2;
    if (name === 'containment-failure') connections++;
    return correctAnswer(prompt);
  };
  const chat: FakeHandler = ({ body }) => jsonResponse(llamaCompletion(profile, promptOf(body), answer(promptOf(body))));
  const { gateway, clock } = llamaGateway({
    profile,
    routes: { '/v1/chat/completions': chat, ...(name === 'unconfirmed-release' ? { '/slots': () => jsonResponse([]) } : {}),
      ...(name === 'server-down' ? { '/health': () => jsonResponse({ status: 'loading' }) } : {}),
      // The server is asked about its slot once more after the last answer, on unload.
      ...(name === 'connection-during-unload' ? { '/slots': () => { if (answers === SMOKE_CASES.length) connections++; return jsonResponse([{ id: 0, is_processing: false }]); } } : {}) },
    attest: async () => {
      // The server passed its health check and went away before it could be identified.
      if (name === 'interrupted-startup') throw new Error('the connection ended');
      if (name === 'connection-during-failed-load') connections++;
      return { ...llamaAttestation(profile), ...(name === 'digest-mismatch' || name === 'connection-during-failed-load' ? { modelDigest: sha256('other weights') } : {}) };
    },
    gateway: { epoch: () => epoch, deviceBytes: name === 'memory-pressure' ? 1024 : 8192, grant: fixtureGrant(digestJson(profile), Date.parse('2026-01-01T00:00:00Z')) },
  });
  const approvals: Record<string, unknown> = fixtureApprovals(fixtureScope(profile), clock.now());
  if (name === 'foreign-scope') Object.assign(approvals, fixtureApprovals({ ...fixtureScope(profile), profileDigest: sha256('another profile') }, clock.now()));
  if (name === 'absent-grant') delete approvals['inference'];
  if (name === 'key-rotation') epoch = 2;
  if (name === 'quarantined-candidate') generations.quarantine(CANDIDATE);
  if (name === 'revoked-rollback-target') generations.revoke(PREVIOUS);
  const foreign = name === 'foreign-scope' ? { profileDigest: sha256('another profile') } : {};
  const options: RehearsalOptions = {
    candidate: CANDIDATE, generations, gateway, clock, approvals, store, backendEnabled: name !== 'disabled-backend', refusedConnections: () => connections,
    scope: () => ({ ...fixtureScope(profile, epoch), ...(name === 'stale-registry' ? { registryDigest: sha256('newer registry') } : {}), ...foreign }),
    ...(name === 'interrupted-uninstall' ? { interruptUninstall: (s: UninstallStep) => s === interruptBefore } : {}),
    ...override,
  };
  return rehearse(options);
}
