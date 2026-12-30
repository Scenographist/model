// Asset rights (#32). Three questions, asked apart and never answered for each other:
//   access      may this principal see the project at all? (the policy port, #5)
//   permission  do the recorded terms of this asset and of everything it was made from allow this use?
//   acceptance  did a reviewer accept this exact package for this exact use?
import { byText, digestOf } from '../../research/canonical.ts';
import { allowed, requireThat, type Operation, type PolicyPort } from '../../research/ports.ts';
import { checkApproval, checkAsset, checkGrant, packageDigest, validUse, type Action, type Approval, type Asset, type Grant, type Terms, type Use } from './types.ts';

export type Reason =
  | 'not-visible' | 'malformed-use' | 'training-denied' | 'withdrawn' | 'prohibited' | 'no-grant' | 'grant-revoked' | 'grant-expired' | 'grant-not-started'
  | 'terms-not-reviewed' | 'consent-not-verified' | 'outside-grant' | 'export-needs-package' | 'not-accepted' | 'acceptance-refused' | 'acceptance-expired' | 'acceptance-invalidated';

/** Reasons are codes. They never name the asset or the owner that stopped a use: `source` means "something it was made from". */
export interface Finding { readonly reason: Reason; readonly where: 'self' | 'source' }
export interface Decision {
  readonly allow: boolean;
  readonly epoch: number;
  readonly permission: 'permitted' | 'denied' | 'not-evaluated';
  readonly acceptance: 'accepted' | 'missing' | 'not-required' | 'not-evaluated';
  readonly findings: readonly Finding[];
}
export interface Invalidated { readonly approval: string; readonly epoch: number; readonly reasons: readonly Finding[] }

export const STATE_SCHEMA = 'sceno.model.rights-state/v1', DENIALS_SCHEMA = 'sceno.model.rights-denials/v1';
/**
 * Everything that ever narrowed a right. Keep it apart from backups: an old state is
 * only safe to load together with the newest denials.
 */
export interface Denials {
  readonly schema: typeof DENIALS_SCHEMA;
  readonly epoch: number;
  readonly revokedGrants: readonly string[];
  /** `project` and `digest`, so that restoring the same bytes under a new name stays denied. */
  readonly withdrawn: readonly { readonly project: string; readonly digest: string }[];
  readonly prohibitions: readonly Grant[];
  readonly refusals: readonly Approval[];
  readonly invalidated: readonly Invalidated[];
  /** Terms that were replaced. Reading the old text again gives no rights. */
  readonly superseded: readonly { readonly asset: string; readonly revision: string }[];
  /** What each record ever was. After a restore, the same bytes cannot come back under another name or without their sources. */
  readonly identities: readonly Identity[];
  readonly digest: string;
}
export interface Identity { readonly id: string; readonly project: string; readonly digest: string; readonly parents: readonly string[] }
export interface State {
  readonly schema: typeof STATE_SCHEMA;
  readonly epoch: number;
  readonly assets: readonly Asset[];
  readonly grants: readonly Grant[];
  readonly approvals: readonly Approval[];
  readonly digest: string;
}

const OPERATION: Readonly<Record<Action, Operation>> = {
  store: 'read', parse: 'parse', index: 'index', retrieve: 'retrieve', evaluate: 'read', preview: 'decode', derive: 'decode', train: 'read', 'commercial-use': 'read',
  redistribute: 'export', export: 'export', 'third-party-inference': 'export',
};
const key = (project: string, digest: string): string => `${project}\0${digest}`;
const identity = (a: Identity): Identity => ({ id: a.id, project: a.project, digest: a.digest, parents: [...a.parents] });
const sealed = <T extends object>(body: T): T & { digest: string } => ({ ...body, digest: digestOf(body) });
const unsealed = (doc: { digest: string }): boolean => {
  const { digest, ...body } = doc;
  return digest === digestOf(body);
};

export interface GraphOptions { readonly policy: PolicyPort; readonly now: () => number }
interface Request { readonly principal: string; readonly project: string; readonly asset: string; readonly use: Use; readonly take?: string }

export class RightsGraph {
  readonly #o: GraphOptions;
  readonly #assets = new Map<string, Asset>();
  readonly #grants = new Map<string, Grant>();
  readonly #approvals = new Map<string, Approval>();
  readonly #revoked = new Set<string>();
  readonly #withdrawn = new Map<string, { project: string; digest: string }>();
  readonly #invalidated = new Map<string, Invalidated>();
  readonly #superseded = new Map<string, { asset: string; revision: string }>();
  readonly #identities = new Map<string, Identity>();
  #epoch = 0;
  #time = 0;

  constructor(options: GraphOptions) {
    this.#o = options;
  }

  get epoch(): number { return this.#epoch; }

  #now(): number {
    const now = this.#o.now();
    // A clock that is set back would bring expired grants to life.
    requireThat(Number.isSafeInteger(now) && now >= this.#time, 'clock-regressed');
    return (this.#time = now);
  }

  // ---------------------------------------------------------------- records

  addAsset(asset: Asset): void {
    checkAsset(asset);
    requireThat(!this.#assets.has(asset.id), 'asset-exists');
    requireThat(!this.#withdrawn.has(key(asset.project, asset.digest)), 'asset-withdrawn');
    // The same bytes again, with other parents or terms, would wash off what the first record inherits.
    const known = [...this.#identities.values()].filter((x) => x.id === asset.id || (x.project === asset.project && x.digest === asset.digest));
    requireThat(known.every((x) => digestOf(x) === digestOf(identity(asset))), 'digest-already-recorded');
    // One answer for "elsewhere" and "nowhere": a project cannot probe another one.
    const parents = asset.parents.map((p) => this.#assets.get(p));
    requireThat(parents.every((p) => p !== undefined && p.project === asset.project), 'parent-unknown');
    requireThat(asset.kind !== 'package' || asset.digest === packageDigest(parents as Asset[]), 'package-digest-mismatch');
    this.#assets.set(asset.id, structuredClone(asset));
    this.#identities.set(asset.id, identity(asset));
    this.#epoch++;
  }

  addGrant(grant: Grant): readonly Invalidated[] {
    checkGrant(grant);
    requireThat(!this.#grants.has(grant.id) && !this.#revoked.has(grant.id), 'grant-exists');
    const asset = this.#assets.get(grant.asset);
    requireThat(asset !== undefined, 'asset-unknown');
    requireThat(asset.terms !== null && asset.terms.revision === grant.termsRevision, 'grant-terms-mismatch');
    requireThat(grant.effect === 'prohibit' || !this.#superseded.has(key(grant.asset, grant.termsRevision)), 'terms-superseded');
    return this.#narrow(() => { this.#grants.set(grant.id, structuredClone(grant)); }, [grant.asset]);
  }

  revokeGrant(grantId: string): readonly Invalidated[] {
    const grant = this.#grants.get(grantId);
    requireThat(grant !== undefined, 'grant-unknown');
    // Lifting a prohibition is a new permission. It needs a new record, not a revocation.
    requireThat(grant.effect === 'permit', 'prohibition-permanent');
    return this.#narrow(() => { this.#revoked.add(grantId); }, [grant.asset]);
  }

  /** The terms changed. Nobody has read the new text yet, so nothing is permitted until new grants are recorded. */
  replaceTerms(assetId: string, terms: Terms): readonly Invalidated[] {
    const asset = this.#assets.get(assetId);
    requireThat(asset !== undefined && asset.terms !== null, 'asset-unknown');
    requireThat(terms.revision !== asset.terms.revision && terms.digest !== asset.terms.digest, 'terms-unchanged');
    requireThat(!this.#superseded.has(key(assetId, terms.revision)), 'terms-superseded');
    const old = asset.terms.revision;
    const next = { ...asset, terms: structuredClone(terms) };
    checkAsset(next);
    return this.#narrow(() => {
      this.#assets.set(assetId, next);
      this.#superseded.set(key(assetId, old), { asset: assetId, revision: old });
      for (const g of this.#grants.values()) if (g.asset === assetId && g.effect === 'permit') this.#revoked.add(g.id);
    }, [assetId]);
  }

  /** The source was withdrawn or deleted. Its digest stays denied in this project for good. */
  withdraw(assetId: string): readonly Invalidated[] {
    const asset = this.#assets.get(assetId);
    requireThat(asset !== undefined, 'asset-unknown');
    return this.#narrow(() => { this.#withdrawn.set(key(asset.project, asset.digest), { project: asset.project, digest: asset.digest }); }, [assetId]);
  }

  addApproval(approval: Approval): void {
    checkApproval(approval);
    requireThat(!this.#approvals.has(approval.id), 'approval-exists');
    const pkg = this.#assets.get(approval.package);
    requireThat(pkg?.kind === 'package' && pkg.digest === approval.packageDigest && pkg.revision === approval.revision, 'approval-package-mismatch');
    this.#approvals.set(approval.id, structuredClone(approval));
    this.#epoch++;
  }

  /** Applies a change, then ends the approvals whose own use it took away. Every other approval is left alone. */
  #narrow(change: () => void, from: readonly string[]): readonly Invalidated[] {
    const now = this.#now();
    change();
    this.#epoch++;
    const affected = this.#descendants(from), out: Invalidated[] = [];
    for (const a of [...this.#approvals.values()].sort((x, y) => byText(x.id, y.id))) {
      if (a.outcome !== 'approved' || this.#invalidated.has(a.id) || !affected.has(a.package)) continue;
      const reasons = this.#permission(this.#assets.get(a.package) as Asset, a.use, now);
      if (!reasons.length) continue;
      const entry: Invalidated = { approval: a.id, epoch: this.#epoch, reasons };
      this.#invalidated.set(a.id, entry);
      out.push(entry);
    }
    return structuredClone(out);
  }

  #descendants(from: readonly string[]): ReadonlySet<string> {
    const found = new Set(from);
    // Parents are always recorded first, so one pass in insertion order reaches everything.
    for (const a of this.#assets.values()) if (a.parents.some((p) => found.has(p))) found.add(a.id);
    return found;
  }

  // ---------------------------------------------------------------- decisions

  /** Everything the asset was made from, with whether it was changed on the way or only packed. */
  #lineage(asset: Asset): ReadonlyMap<string, { asset: Asset; changed: boolean }> {
    const seen = new Map<string, { asset: Asset; changed: boolean }>();
    const visit = (a: Asset, changed: boolean): void => {
      const before = seen.get(a.id);
      if (before && (before.changed || !changed)) return;
      seen.set(a.id, { asset: a, changed });
      for (const p of a.parents) visit(this.#assets.get(p) as Asset, changed || a.kind !== 'package');
    };
    visit(asset, false);
    return seen;
  }

  #permission(asset: Asset, use: Use, now: number, coverage?: string[]): readonly Finding[] {
    const found = new Map<string, Finding>();
    const report = (reason: Reason, a: Asset): void => { const where = a.id === asset.id ? 'self' : 'source'; found.set(`${where} ${reason}`, { reason, where }); };
    if (use.action === 'train') report('training-denied', asset);
    for (const { asset: a, changed } of this.#lineage(asset).values()) {
      if (this.#withdrawn.has(key(a.project, a.digest))) { report('withdrawn', a); continue; }
      coverage?.push(digestOf(['asset', a.id, a.digest, a.revision, a.terms?.digest ?? null]));
      if (a.terms === null) continue;
      const needed = new Set<Action>([use.action]);
      if (use.commercial) needed.add('commercial-use');
      if (use.action === 'export' && use.recipient !== a.custodian) needed.add('redistribute');
      if (changed) needed.add('derive');
      const grants = [...this.#grants.values()].filter((g) => g.asset === a.id);
      for (const action of needed) {
        // A prohibition holds from the day it is recorded, whether or not anyone has reviewed it.
        if (grants.some((g) => g.effect === 'prohibit' && now < g.expiresAt && covers(g, action, use))) { report('prohibited', a); continue; }
        const permits = grants.filter((g) => g.effect === 'permit' && covers(g, action, use));
        const checked = permits.map((grant) => ({ grant, reason: this.#miss(grant, a, now) }));
        const valid = checked.find(({ reason }) => reason === null);
        if (valid) {
          coverage?.push(digestOf(['grant', a.id, action, valid.grant.id]));
          continue;
        }
        for (const { reason } of checked) if (reason) report(reason, a);
        if (!checked.length) report(grants.some((g) => g.effect === 'permit') ? 'outside-grant' : 'no-grant', a);
      }
    }
    return [...found.entries()].sort(([x], [y]) => byText(x, y)).map(([, f]) => f);
  }

  /** Why a grant that covers this use does not count, or `null` when it does. */
  #miss(g: Grant, a: Asset, now: number): Reason | null {
    if (this.#revoked.has(g.id) || a.terms?.revision !== g.termsRevision || this.#superseded.has(key(a.id, g.termsRevision))) return 'grant-revoked';
    if (now >= g.expiresAt) return 'grant-expired';
    if (now < g.notBefore) return 'grant-not-started';
    if (g.review === null) return 'terms-not-reviewed';
    return g.consent === 'unverified' ? 'consent-not-verified' : null;
  }

  #acceptance(pkg: Asset, use: Use, take: string, now: number, coverage?: string[]): Reason | null {
    const same = [...this.#approvals.values()].filter((a) => a.package === pkg.id && a.packageDigest === pkg.digest && a.revision === pkg.revision && a.take === take && digestOf(a.use) === digestOf(use));
    if (!same.length) return 'not-accepted';
    // As in the product's media policy: an explicit negative is not skipped for another approval.
    if (same.some((a) => a.outcome !== 'approved')) return 'acceptance-refused';
    const standing = same.filter((a) => !this.#invalidated.has(a.id));
    if (!standing.length) return 'acceptance-invalidated';
    const active = standing.find((a) => now < a.expiresAt);
    if (!active) return 'acceptance-expired';
    coverage?.push(digestOf(['approval', pkg.id, take, active.id]));
    return null;
  }

  decide(ask: Request): Decision { return this.#decide(ask); }

  /** A private cache binds its result to the evidence used by this decision. */
  cacheDecision(ask: Request): { readonly decision: Decision; readonly coverage: string | null } {
    const evidence: string[] = [], decision = this.#decide(ask, evidence);
    return { decision, coverage: decision.allow ? digestOf(evidence.sort(byText)) : null };
  }

  #decide(ask: Request, coverage?: string[]): Decision {
    const no = (reason: Reason): Decision => ({ allow: false, epoch: this.#epoch, permission: 'not-evaluated', acceptance: 'not-evaluated', findings: [{ reason, where: 'self' }] });
    if (!validUse(ask.use)) return no('malformed-use');
    const now = this.#now();
    const asset = this.#assets.get(ask.asset);
    // An asset that does not exist, one in another project and one the policy hides all read the same.
    if (!asset || asset.project !== ask.project) return no('not-visible');
    const purpose = ask.use.action === 'train' ? 'training' : ask.use.action === 'evaluate' ? 'evaluation' : 'retrieval';
    const visible = ask.use.action === 'train' ? 'retrieval' : purpose;
    if (!allowed(this.#o.policy, { principal: ask.principal, project: asset.project, classification: asset.classification, purpose: visible, operation: OPERATION[ask.use.action], origin: asset.origin, subject: asset.digest, now })) return no('not-visible');

    const findings: Finding[] = [...this.#permission(asset, ask.use, now, coverage)];
    const permission = findings.length ? 'denied' : 'permitted';
    let acceptance: Decision['acceptance'] = 'not-required';
    if (ask.use.action === 'export') {
      const problem = asset.kind === 'package' ? this.#acceptance(asset, ask.use, ask.take ?? '', now, coverage) : 'export-needs-package';
      acceptance = problem ? 'missing' : 'accepted';
      if (problem) findings.push({ reason: problem, where: 'self' });
    }
    return { allow: findings.length === 0, epoch: this.#epoch, permission, acceptance, findings };
  }

  /** Whether a package holds this file, or whether this is the file itself. What a file was made from is not in the package. Ask `decide` first: it knows who may see the asset. */
  holds(assetId: string, digest: string): boolean {
    const seen = new Set([assetId]);
    for (const id of seen) {
      const asset = this.#assets.get(id);
      if (asset?.kind === 'package') asset.parents.forEach((parent) => seen.add(parent)); else if (asset?.digest === digest) return true;
    }
    return false;
  }
  /** Whether this record is about these bytes. Only for callers that already hold an allowing decision. */
  isDigest(assetId: string, digest: string): boolean { return this.#assets.get(assetId)?.digest === digest; }

  /** The notices that must go along with this asset. */
  attributions(assetId: string): readonly string[] {
    const asset = this.#assets.get(assetId);
    requireThat(asset !== undefined, 'asset-unknown');
    return [...new Set([...this.#lineage(asset).values()].flatMap(({ asset: a }) => a.terms?.attribution ?? []))].sort(byText);
  }

  // ---------------------------------------------------------------- saving and restoring

  state(): State {
    return sealed({ schema: STATE_SCHEMA, epoch: this.#epoch, assets: structuredClone([...this.#assets.values()]), grants: structuredClone([...this.#grants.values()]), approvals: structuredClone([...this.#approvals.values()]) } as const);
  }

  denials(): Denials {
    return sealed({
      schema: DENIALS_SCHEMA, epoch: this.#epoch, revokedGrants: [...this.#revoked].sort(byText), withdrawn: structuredClone([...this.#withdrawn.values()]),
      prohibitions: structuredClone([...this.#grants.values()].filter((g) => g.effect === 'prohibit')),
      refusals: structuredClone([...this.#approvals.values()].filter((a) => a.outcome !== 'approved')), invalidated: structuredClone([...this.#invalidated.values()]),
      superseded: structuredClone([...this.#superseded.values()]), identities: structuredClone([...this.#identities.values()]),
    } as const);
  }

  /**
   * Loads a state, which may be an old backup, under the newest denials. Anything
   * granted since the backup is missing and so denied. Anything withdrawn since stays withdrawn.
   */
  static load(options: GraphOptions, state: State, denials: Denials): RightsGraph {
    requireThat(state?.schema === STATE_SCHEMA && unsealed(state) && denials?.schema === DENIALS_SCHEMA && unsealed(denials), 'rights-state-damaged');
    requireThat(denials.epoch >= state.epoch, 'denials-stale');
    const g = new RightsGraph(options);
    for (const a of state.assets) {
      checkAsset(a);
      requireThat(a.parents.every((p) => g.#assets.get(p)?.project === a.project), 'rights-state-damaged');
      g.#assets.set(a.id, structuredClone(a));
    }
    for (const x of [...state.grants, ...denials.prohibitions]) { checkGrant(x); g.#grants.set(x.id, structuredClone(x)); }
    for (const x of [...state.approvals, ...denials.refusals]) { checkApproval(x); g.#approvals.set(x.id, structuredClone(x)); }
    for (const x of denials.revokedGrants) g.#revoked.add(x);
    for (const x of denials.withdrawn) g.#withdrawn.set(key(x.project, x.digest), { ...x });
    for (const x of denials.invalidated) g.#invalidated.set(x.approval, structuredClone(x));
    for (const x of denials.superseded) g.#superseded.set(key(x.asset, x.revision), { ...x });
    for (const x of denials.identities) g.#identities.set(x.id, identity(x));
    g.#epoch = denials.epoch;
    return g;
  }
}

const covers = (g: Grant, action: Action, use: Use): boolean =>
  g.actions.includes(action) && g.recipients.includes(use.recipient) && g.intendedUses.includes(use.intendedUse) && g.venues.includes(use.venue) && g.territories.includes(use.territory);
