import { closed, HEX40, HEX64, sha256 } from '../policy/index.ts';
import type { EvidenceState, ExpectedRun } from './bundle.ts';
import type { ProductCi } from './product-ci.ts';

/** Advisory evidence next to the required checks. */
export interface SideRecord {
  readonly kind: 'mutation' | 'dependency' | 'deployment';
  /** From a trusted source, for the bytes. The commit comes out of the bytes. */
  readonly digest: string;
  readonly bytes: Uint8Array | null;
}
/** `synthetic` and `unverified` mean that the record itself reports a pass. It never verifies or releases anything. */
export interface SideRow { readonly kind: SideRecord['kind']; readonly state: EvidenceState; readonly problems: readonly string[]; readonly digest: string }

const MAX_BYTES = 8 * 1024 ** 2;
const DEPLOYMENT = 'sceno.intelligence.deployment-receipt/v1';
type Doc = Record<string, unknown>;
type Result = readonly [EvidenceState, ...string[]];
const FLAGS = ['health', 'unauthorized', 'spa', 'buildId', 'asset', 'deepLink'];
const count = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;
const short = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 256;

/**
 * The product's validator for this receipt is TypeScript that plain Node
 * cannot import, so its fields, digest and verdict rules are checked here.
 * The product only makes fixture receipts, so a pass is synthetic.
 */
function deployment(ci: ProductCi, d: Doc, e: ExpectedRun, releases: ReadonlyMap<string, string>): Result {
  const { digest, ...body } = d;
  if (d['schema'] !== DEPLOYMENT || d['mode'] !== 'fixture' || digest !== ci.recordDigest(body)) return ['blocked', 'malformed-document'];
  const head = ['schema', 'mode', 'kind', 'digest'];
  if (d['kind'] === 'identity') {
    const [b, m] = [d['build'], d['migrations']];
    const ok = closed(d, [...head, 'commit', 'build', 'migrations']) && HEX40.test(String(d['commit'])) && closed(b, ['buildId', 'entry', 'entrySha256']) && short(b['buildId']) && short(b['entry']) && HEX64.test(String(b['entrySha256']))
      && closed(m, ['d1Count', 'd1Digest', 'durableObjectCount', 'durableObjectDigest']) && count(m['d1Count']) && count(m['durableObjectCount']) && HEX64.test(String(m['d1Digest'])) && HEX64.test(String(m['durableObjectDigest']));
    return !ok ? ['blocked', 'malformed-document'] : d['commit'] === e.testedSha ? ['synthetic'] : ['blocked', 'stale-revision'];
  }
  // The other two kinds name a release by the digest of its identity receipt, so that has to be here too.
  const about = (release: unknown): Result | null => {
    const commit = releases.get(String(release));
    return commit === undefined ? ['blocked', 'unknown-release'] : commit === e.testedSha ? null : ['blocked', 'stale-revision'];
  };
  if (d['kind'] === 'health') {
    const c = d['checks'];
    const ok = closed(d, [...head, 'release', 'environment', 'origin', 'outcome', 'code', 'checks', 'releasePair']) && short(d['environment']) && d['origin'] === 'loopback' && closed(c, [...FLAGS, 'hydration'])
      && FLAGS.every((f) => typeof c[f] === 'boolean') && ['passed', 'not-run'].includes(c['hydration'] as string) && [null, 'compatible', 'incompatible', 'unknown'].includes(d['releasePair'] as string)
      && (d['outcome'] === 'passed' ? d['code'] === null && FLAGS.every((f) => c[f] === true) : d['outcome'] === 'failed' && short(d['code']));
    if (!ok) return ['blocked', 'malformed-document'];
    return about(d['release']) ?? (d['outcome'] === 'failed' || d['releasePair'] === 'incompatible' ? ['failed', 'deployment-unhealthy'] : ['synthetic']);
  }
  if (d['kind'] === 'rollback') {
    const reasons = d['reasons'];
    const ok = closed(d, [...head, 'current', 'target', 'verdict', 'reasons', 'd1Added', 'durableObjectsAdded']) && HEX64.test(String(d['target'])) && Array.isArray(reasons) && reasons.every(short) && Array.isArray(d['d1Added']) && d['d1Added'].every(short) && count(d['durableObjectsAdded'])
      && ['code-only', 'blocked'].includes(d['verdict'] as string) && (d['verdict'] === 'blocked') === reasons.some((r) => r !== 'same-release') && (d['d1Added'].length > 0) === reasons.includes('d1-migrations-added') && ((d['durableObjectsAdded'] as number) > 0) === reasons.includes('durable-object-migrations-added');
    if (!ok) return ['blocked', 'malformed-document'];
    return about(d['current']) ?? (d['verdict'] === 'blocked' ? ['blocked', 'rollback-blocked'] : ['synthetic']);
  }
  return ['blocked', 'malformed-document'];
}

function mutation(ci: ProductCi, d: Doc, e: ExpectedRun): Result {
  if (ci.validateMutation(d).length) return ['blocked', 'malformed-document'];
  if (d['repository'] !== e.repository) return ['blocked', 'wrong-repository'];
  if (d['sha'] !== e.testedSha) return ['blocked', 'stale-revision'];
  if (d['baseline'] !== 'passed') return ['failed', 'baseline-failed'];
  const c = d['counts'] as { tested: number; survived: number; timedOut: number } | null;
  if (!c?.tested) return ['skipped', 'no-mutants-tested'];
  return c.survived || c.timedOut ? ['failed', 'mutants-survived'] : ['unverified'];
}

function dependency(ci: ProductCi, d: Doc, e: ExpectedRun): Result {
  if (ci.validateFindings(d).length) return ['blocked', 'malformed-document'];
  if (d['repository'] !== e.repository) return ['blocked', 'wrong-repository'];
  if (d['sha'] !== e.testedSha) return ['blocked', 'stale-revision'];
  const run = d['run'] as { id: string; attempt: number } | null;
  if (run === null || run.id !== e.runId || run.attempt !== e.attempt) return ['blocked', 'wrong-run'];
  if (d['evaluation'] !== 'evaluated') return ['blocked', 'not-evaluated'];
  const c = d['counts'] as Record<string, number>;
  // An advisory without a severity is in no count, so the list decides.
  const open = (d['findings'] as { severity: string | null }[]).some((f) => f.severity === null || ['critical', 'high', 'moderate'].includes(f.severity));
  return open || c['critical'] || c['high'] || c['moderate'] ? ['failed', 'vulnerable-dependency'] : ['unverified'];
}

export function readSide(ci: ProductCi, records: readonly SideRecord[], e: ExpectedRun): readonly SideRow[] {
  const read = records.map((s): { s: SideRecord; doc: Doc | null; problem: Result | null } => {
    if (s.bytes === null) return { s, doc: null, problem: ['missing', 'not-delivered'] };
    if (s.bytes.length > MAX_BYTES) return { s, doc: null, problem: ['blocked', 'too-large'] };
    if (sha256(s.bytes) !== s.digest) return { s, doc: null, problem: ['blocked', 'digest-mismatch'] };
    try {
      const doc = ci.parse(s.bytes);
      if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) return { s, doc: doc as Doc, problem: null };
    } catch { /* refused below */ }
    return { s, doc: null, problem: ['blocked', 'malformed-document'] };
  });
  const releases = new Map<string, string>();
  for (const { s, doc } of read) {
    if (s.kind !== 'deployment' || doc?.['kind'] !== 'identity') continue;
    const [state, why] = deployment(ci, doc, e, releases);
    if (state === 'synthetic' || why === 'stale-revision') releases.set(String(doc['digest']), String(doc['commit']));
  }
  return read.map(({ s, doc, problem }) => {
    const [state, ...problems] = problem ?? { mutation, dependency, deployment }[s.kind](ci, doc!, e, releases);
    return { kind: s.kind, state: state === 'unverified' && e.synthetic ? 'synthetic' as const : state, problems, digest: HEX64.test(s.digest) ? s.digest : 'invalid' };
  }).sort((a, b) => (`${a.kind}${a.digest}` < `${b.kind}${b.digest}` ? -1 : 1));
}
