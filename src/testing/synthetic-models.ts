import { sha256 } from '../core/digest.ts';
import { type Build, buildDigest, type Candidate, type Fact, REGISTRY_SCHEMA, type Registry, type Role, ROLES, type SealedRegistry, sealRegistry } from '../models/registry.ts';
import { type Host, RESULT_SCHEMA, type RoleResult, type Task } from '../models/router.ts';

const GIB = 2 ** 30;
export const checkedFact = <T>(value: T): Fact<T> => ({ status: 'verified', value, source: 'made-up', verifiedBy: 'nobody' });
export const unknownFact = (reason = 'not known'): Fact<never> => ({ status: 'unknown', reason });

/** A made-up 4-bit build. It has no license, file or runtime in the real world. */
export const fixtureBuild = (overrides: Partial<Build> = {}): Build => ({
  id: 'small-q4', origin: 'conversion', madeBy: 'converter', repository: 'converter/small', revision: checkedFact('a'.repeat(40)), format: 'gguf', quantization: 'q4', bitsPerWeight: checkedFact(4),
  files: checkedFact([{ name: 'small.weights', bytes: 2 * GIB, sha256: sha256('weights') }]), license: checkedFact({ name: 'Fixture-1.0', textSha256: sha256('text'), reviewedBy: 'counsel' }),
  tokenizerSha256: checkedFact(sha256('tokenizer')), chatTemplateSha256: checkedFact(sha256('template')), processorSha256: null, memoryBytes: checkedFact(3 * GIB),
  runtimes: checkedFact([{ name: 'fixture-runtime', platform: 'metal', modalities: ['text'] }]), ...overrides,
});

export const fixtureCandidate = (overrides: Partial<Candidate> = {}): Candidate => ({
  id: 'small', publisher: 'maker', status: 'current', kind: 'chat', architecture: checkedFact('dense'), totalParameters: checkedFact(4e9), activeParameters: checkedFact(4e9), contextTokens: checkedFact(8192),
  modalities: checkedFact(['text']), toolCallParser: checkedFact('fixture-parser'), processorSha256: null, permittedUses: [{ role: 'code', data: 'public', decidedBy: 'owner' }],
  admission: { status: 'approved', generation: 'gen-1' }, builds: [fixtureBuild()], ...overrides,
});

export function fixtureRegistry(candidates: readonly Candidate[] = [fixtureCandidate()], overrides: Partial<Registry> = {}): SealedRegistry {
  const ids = candidates.map((c) => c.id);
  return sealRegistry({
    schema: REGISTRY_SCHEMA, kind: 'synthetic', sources: [{ id: 'made-up', url: 'https://example.invalid/', readOn: '2026-01-01', sha256: sha256('page') }],
    roles: Object.fromEntries(ROLES.map((r) => [r, ids])) as Record<Role, string[]>, candidates, ...overrides,
  });
}

export const fixtureTask = (overrides: Partial<Task> = {}): Task => ({ role: 'code', data: 'public', contextTokens: 4096, input: ['text'], needsTools: true, taskClass: 'cross-file', maxSeconds: 60, ...overrides });
export const fixtureHost = (overrides: Partial<Host> = {}): Host => ({ platform: 'metal', runtime: 'fixture-runtime', memoryBytes: 16 * GIB, ...overrides });

export const fixtureResult = (candidate: Candidate, overrides: Partial<RoleResult> = {}, build = candidate.builds[0]!): RoleResult => ({
  schema: RESULT_SCHEMA, role: 'code', buildDigest: buildDigest(candidate, build), origin: 'sealed-evaluation', suiteDigest: sha256('suite'),
  taskClass: 'cross-file', runtime: 'fixture-runtime', platform: 'metal', secondsPerTask: 60, runner: 'runner', scorer: 'scorer',
  result: { passes: 48, trials: 50 }, baseline: { name: 'text-search', passes: 10, trials: 50 }, stronger: { unavailable: 'no approved stronger model' }, ...overrides,
});
