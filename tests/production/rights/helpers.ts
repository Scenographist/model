import { sha256 } from '../../../src/research/canonical.ts';
import type { PolicyPort } from '../../../src/research/ports.ts';
import { RightsGraph } from '../../../src/production/rights/graph.ts';
import { ACTIONS, packageDigest, type Approval, type Asset, type Grant, type Use } from '../../../src/production/rights/types.ts';

export const hex = (label: string): string => sha256(label);
export const NOT_TRAINING = ACTIONS.filter((a) => a !== 'train');

export const use = (over: Partial<Use> = {}): Use => ({ action: 'export', intendedUse: 'stage-show', commercial: false, recipient: 'client-one', venue: 'venue-one', territory: 'se', ...over });
export const asset = (id: string, over: Partial<Asset> = {}): Asset => ({
  id, project: 'synthetic', kind: 'image', digest: hex(id), revision: 'r1', origin: 'synthetic-fixture', custodian: 'studio', classification: ['internal'], parents: [],
  terms: { revision: 't1', digest: hex(`${id} terms`), label: null, attribution: null }, ...over,
});
export const made = (id: string, kind: Asset['kind'], parents: readonly Asset[], over: Partial<Asset> = {}): Asset =>
  asset(id, { kind, parents: parents.map((p) => p.id), terms: null, ...(kind === 'package' ? { digest: packageDigest(parents) } : {}), ...over });
export const grant = (assetId: string, over: Partial<Grant> = {}): Grant => ({
  id: `g-${assetId}`, asset: assetId, effect: 'permit', termsRevision: 't1', actions: NOT_TRAINING, recipients: ['client-one'], intendedUses: ['stage-show'], venues: ['venue-one'], territories: ['se'],
  notBefore: 0, expiresAt: 1_000, consent: 'not-needed', recordedBy: 'clerk', review: { by: 'rights-reviewer', receipt: hex('review') }, ...over,
});
export const approval = (pkg: Asset, over: Partial<Approval> = {}): Approval => ({
  id: `ok-${pkg.id}`, package: pkg.id, packageDigest: pkg.digest, revision: pkg.revision, take: 'take-1', use: use(), reviewer: 'director', receipt: hex('seen'), outcome: 'approved', expiresAt: 900, ...over,
});

/** Members of the synthetic project see it. Nobody sees `private`. */
export const policy: PolicyPort = { decide: (r) => ({ allow: r.principal === 'member' && r.project === 'synthetic', reason: 'test' }) };

/** Two packages: `show` from a photo crop and a font, and `other` from a texture that shares nothing with it. */
export function world(): { graph: RightsGraph; clock: { now: number }; show: Asset; other: Asset; ask: (assetId: string, over?: Partial<Use>, take?: string) => ReturnType<RightsGraph['decide']> } {
  const clock = { now: 100 }, graph = new RightsGraph({ policy, now: () => clock.now });
  const photo = asset('photo'), font = asset('font', { kind: 'font' }), texture = asset('texture', { kind: 'texture' });
  const crop = made('crop', 'crop', [photo]), show = made('show', 'package', [crop, font]), other = made('other', 'package', [texture]);
  for (const a of [photo, font, texture, crop, show, other]) graph.addAsset(a);
  for (const a of [photo, font, texture]) graph.addGrant(grant(a.id));
  for (const p of [show, other]) graph.addApproval(approval(p));
  return { graph, clock, show, other, ask: (id, over = {}, take = 'take-1') => graph.decide({ principal: 'member', project: 'synthetic', asset: id, use: use(over), take }) };
}
export const codes = (d: { findings: readonly { reason: string; where: string }[] }): string[] => d.findings.map((f) => `${f.where}:${f.reason}`);
