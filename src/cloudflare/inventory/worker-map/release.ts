// Whether the live frontend and the live API versions belong together.
//
// The rule is the product's own, from shared/release.ts at the pin: both sides
// need an artifact, a revision, a build time and both contracts, and the
// contracts must agree. What counts as knowing those values is stricter here:
// they must come from trusted evidence about the exact deployment and version.
// A successful build with the right commit is not that.

export type PairState = 'compatible' | 'incompatible' | 'unknown';

/** What a runtime probe or a deployment receipt attests about one deployed thing. */
export interface ReleaseEvidence {
  readonly component: 'frontend' | 'api';
  /** The Pages deployment or Worker version that it is about. */
  readonly deployedId: string;
  readonly artifactId: string | null;
  readonly revision: string | null;
  readonly builtAt: string | null;
  readonly apiContract: string | null;
  readonly capabilityContract: string | null;
}

export interface ReleaseInput {
  /** The live frontend, or null when none was seen. `newer` means that a later one succeeded and is not live. */
  readonly frontend: { readonly id: string; readonly commit: string | null; readonly newer: boolean } | null;
  /** Where the frontend sends API requests, compared with this Worker. */
  readonly service: 'this-worker' | 'other-worker' | 'absent' | 'unknown';
  /** Every version in the active deployment, or null when it was not seen. */
  readonly versions: readonly { readonly id: string; readonly percentage: number; /** The commit of the build that made it, by the provider. */ readonly builtFrom?: string | null }[] | null;
  readonly evidence: readonly ReleaseEvidence[];
  /** Commits of successful API builds, or null when the build history was not seen. */
  readonly builtCommits: ReadonlySet<string> | null;
}
export interface Pair { readonly versionId: string; readonly percentage: number; readonly state: PairState; readonly reason: string; readonly commit: string | null }
export interface ReleaseResult { readonly state: PairState; readonly reasons: readonly string[]; readonly pairs: readonly Pair[]; readonly frontendCommit: string | null }

/** The one record about a component, or null. Two that differ prove nothing. */
function evidenceFor(all: readonly ReleaseEvidence[], component: ReleaseEvidence['component'], id: string): ReleaseEvidence | null {
  const found = all.filter((e) => e.component === component && e.deployedId === id);
  const [first] = found;
  return first && found.every((e) => JSON.stringify(e) === JSON.stringify(first)) ? first : null;
}
const complete = (e: ReleaseEvidence): boolean => !!(e.artifactId && e.revision && e.builtAt && e.apiContract && e.capabilityContract);

function pair(front: ReleaseEvidence | null, api: ReleaseEvidence | null): readonly [PairState, string] {
  if (front?.apiContract && api?.apiContract && front.apiContract !== api.apiContract) return ['incompatible', 'api-contract-mismatch'];
  if (front?.capabilityContract && api?.capabilityContract && front.capabilityContract !== api.capabilityContract) return ['incompatible', 'capability-contract-mismatch'];
  return front && api && complete(front) && complete(api) ? ['compatible', 'contracts-match'] : ['unknown', 'attribution-unknown'];
}

export function pairRelease({ frontend, service, versions, evidence, builtCommits }: ReleaseInput): ReleaseResult {
  const claimed = frontend && evidenceFor(evidence, 'frontend', frontend.id);
  const reasons = new Set<string>();
  // Evidence about another commit than the provider names is about something else.
  const contradicted = !!(claimed?.revision && frontend?.commit && claimed.revision !== frontend.commit);
  if (contradicted) reasons.add('frontend-evidence-contradicted');
  const front = contradicted ? null : claimed;
  const commit = frontend?.commit ?? front?.revision ?? null;
  const pairs = (versions ?? []).map(({ id, percentage, builtFrom = null }): Pair => {
    const said = evidenceFor(evidence, 'api', id), other = !!(said?.revision && builtFrom && said.revision !== builtFrom);
    if (other) reasons.add('api-evidence-contradicted');
    const api = other ? null : said;
    const [state, reason] = pair(front, api);
    // Not a mismatch: the contracts decide. It is worth knowing all the same.
    if (commit && api?.revision && commit !== api.revision) reasons.add('revisions-differ');
    return { versionId: id, percentage, state, reason, commit: api?.revision ?? null };
  });
  // A version without traffic stays in the list, and does not decide.
  const live = pairs.filter((p) => p.percentage > 0);
  if (live.length > 1) reasons.add('mixed-traffic');
  if (frontend?.newer) reasons.add('stale-frontend');
  if (!frontend) reasons.add('frontend-not-observed');
  if (!live.length) reasons.add('api-not-observed');
  for (const p of live) if (p.state !== 'compatible') reasons.add(p.reason);
  if (service === 'absent') reasons.add('service-binding-absent');
  if (service === 'other-worker') reasons.add('service-binding-other-worker');
  if (service === 'unknown') reasons.add('service-binding-unknown');
  if (builtCommits === null) reasons.add('build-history-unknown');
  // The tempting conclusion, named so that nobody draws it.
  else if (commit && builtCommits.has(commit) && live.some((p) => p.state === 'unknown')) reasons.add('build-does-not-prove-deployment');

  const broken = service === 'absent' || service === 'other-worker' || live.some((p) => p.state === 'incompatible');
  const proven = frontend !== null && service === 'this-worker' && live.length > 0 && live.every((p) => p.state === 'compatible');
  return { state: broken ? 'incompatible' : proven ? 'compatible' : 'unknown', reasons: [...reasons].sort(), pairs, frontendCommit: commit };
}
