/**
 * Four reports on take B, each from its own evidence only, and the packet a
 * reviewer gets. A good result in one part never stands in for a missing one
 * in another: every part has to pass for itself.
 */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { Field, Format, Readback } from '../receivers/contract.ts';
import { PROFILES } from '../receivers/profiles.ts';
import { qualify, type Report } from '../receivers/qualify.ts';
import { checkArtifact, type ArtifactEvidence } from './artifacts.ts';
import { runChecks, type Context } from './checks.ts';
import { INDUSTRIES, NEEDS, type Asset, type Decision, type Industry, type IndustryReport, type Packet, type Reviewer, type Take } from './contract.ts';
import { sameId, sourceFor, type IdOf } from './sources.ts';
import { differences, requireFrozen } from './takes.ts';

/** What came back for one format. `take` is the take the file was written from. */
export interface Delivery { readonly take: string; readonly writer: string; readonly artifact?: ArtifactEvidence; readonly file?: Readback; readonly application?: Readback; readonly returned?: Readback }
export interface Submission {
  readonly a: Take;
  readonly b: Take;
  /** The paths that somebody approved to change between A and B. */
  readonly approved: readonly string[];
  /** The digest of the design as it stands now. */
  readonly current: string;
  readonly purpose: string;
  readonly kind: Packet['kind'];
  readonly assets: readonly (Asset & { readonly path: string | null })[];
  readonly deliveries: Readonly<Partial<Record<string, Delivery>>>;
  /** Expected manifest digests from the caller's frozen export record, independent of the reopened package. */
  readonly artifactPins?: Readonly<Partial<Record<Format, string>>>;
  readonly reviewers: Readonly<Partial<Record<Industry, Reviewer>>>;
  readonly evidenceA: Context;
  readonly evidenceB: Context;
  readonly now: number;
  readonly idOf?: IdOf;
}
const KINDS: Readonly<Record<Industry, readonly string[]>> = { games: ['box', 'wall'], film: ['box', 'wall', 'camera'], stage: ['fixture'], architecture: ['wall', 'opening'] };
const ROLE: Readonly<Record<Industry, string>> = { games: 'level designer', film: 'director of photography', stage: 'lighting designer', architecture: 'BIM coordinator' };
const NOTICE = 'Geometry, files and records only. This is not a venue safety, structural, accessibility or professional approval, and nothing has been published.';
const worst = (d: readonly Decision[]): Decision => (d.includes('reject') ? 'reject' : d.includes('hold') ? 'hold' : 'accept');

function rightsOf(s: Submission, industry: Industry): [Decision, string][] {
  const used = new Set(s.b.scene.things.filter((t) => t.asset !== null && KINDS[industry].includes(t.kind)).map((t) => t.asset!));
  return [...used].sort().flatMap((id): [Decision, string][] => {
    const a = s.assets.find((x) => x.id === id), r = a?.rights;
    if (!a || !r) return [['hold', `rights: nobody recorded any for ${id}`]];
    if (r.revoked) return [['reject', `rights: ${id} was revoked`]];
    if (r.until !== null && r.until <= s.now) return [['reject', `rights: ${id} has expired`]];
    return r.uses.includes(industry) ? [] : [['reject', `rights: ${id} is not cleared for ${industry}`]];
  });
}

export function assessTake(s: Submission): Packet {
  requireFrozen(s.a); requireFrozen(s.b);
  if (s.b.digest !== s.current) throw new Refusal('STALE_TAKE', 'the design has moved on since this take');
  const extra = differences(s.a.scene, s.b.scene).filter((x) => !s.approved.includes(x));
  if (extra.length) throw new Refusal('UNEXPECTED_CHANGE', `nobody approved ${extra.join(', ')}`);
  if (!s.purpose.trim()) throw new Refusal('NO_PURPOSE', 'a review needs a stated purpose');
  if (!Number.isFinite(s.now)) throw new Refusal('NO_TIME', 'rights cannot be checked without a time');
  const checks = runChecks(s.a, s.b, s.evidenceA, s.evidenceB), idOf = s.idOf ?? sameId, next: string[] = [];

  const report = (industry: Industry): IndustryReport => {
    const why: [Decision, string][] = [], own = checks.filter((c) => c.industry === industry).map(({ industry: _, ...c }) => c), reviewer = s.reviewers[industry];
    for (const c of own) if (c.status !== 'pass') { why.push([c.status === 'fail' ? 'reject' : 'hold', `${c.id}: ${c.detail}`]); if (c.status === 'not-run') next.push(`${industry}: ${c.id} on this take`); }
    why.push(...rightsOf(s, industry));
    const losses = { expected: [] as string[], unexpected: [] as string[], mandatory: [] as string[] };
    const receivers = NEEDS[industry].map(({ format, use, target }) => {
      const d = s.deliveries[format], used = new Set(s.b.scene.things.filter((t) => KINDS[industry].includes(t.kind)).map((t) => t.asset)), profile = PROFILES[format];
      const files = profile.fields.files === 'unsupported' ? [] : s.assets.flatMap((a) => (used.has(a.id) && a.path !== null ? [a.path] : [])), fresh = d && d.take === s.b.digest;
      if (d && !fresh) why.push(['hold', `${format}: the file was written from another take`]);
      const pin = s.artifactPins?.[format], artifact = s.kind === 'observed' || d?.artifact || pin !== undefined
        ? checkArtifact(fresh ? d.artifact : undefined, pin, format, s.b.digest, d?.writer ?? '') : undefined;
      if (artifact?.state === 'NOT_RUN') next.push(`${industry}: reopen the ${format} package against its frozen manifest`);
      if (artifact?.reason) why.push([artifact.state === 'FAIL' ? 'reject' : 'hold', `${format} artifact: ${artifact.reason}`]);
      const readbacks: { file?: Readback; application?: Readback; returned?: Readback } = {};
      if (fresh && (!artifact || artifact.state === 'PASS')) for (const stage of ['file', 'application', 'returned'] as const) {
        const read = d[stage];
        if (!read) continue;
        if (artifact && d.artifact?.inputs?.[stage] !== artifact.manifest) {
          why.push(['reject', `${format} ${stage}: readback has a different or missing input manifest`]);
          continue;
        }
        readbacks[stage] = read;
      }
      const r: Report = qualify(profile, {
        source: sourceFor(s.b.scene, format, idOf, files), use, target, writer: d?.writer ?? 'nobody', ...readbacks,
        ...(reviewer?.name && reviewer.decision ? { acceptance: { reviewer: reviewer.name, role: reviewer.role, application: target.name, version: target.version, use, decision: reviewer.decision } } : {}),
      });
      for (const c of [r.comparisons.file, r.comparisons.application, r.comparisons.returned]) if (c) {
        for (const [f, v] of Object.entries(c.fields) as [Field, { findings: readonly string[] }][]) if (!profile.uses[use]!.includes(f)) losses[['lossy', 'unsupported'].includes(profile.fields[f]) ? 'expected' : 'unexpected'].push(...v.findings.map((x) => `${format} ${f}: ${x}`));
        losses.unexpected.push(...c.unmatched.map((x) => `${format}: ${x} arrived and is not in the take`));
      }
      losses.mandatory.push(...r.losses.mandatory.map((x) => `${format} ${x}`));
      for (const [stage, o] of Object.entries(r.stages)) if (stage !== 'accepted' && o.state !== 'PASS') { why.push([o.state === 'FAIL' ? 'reject' : 'hold', `${format} ${stage}: ${o.why}`]); if (o.state === 'NOT_RUN' && stage === 'imported') next.push(`${industry}: a run of ${target.name} ${target.version} on the ${format} file`); }
      return { format, application: `${target.name} ${target.version}`, stages: Object.fromEntries(Object.entries(r.stages).map(([k, o]) => [k, o.state])), ...(artifact && { artifact }) };
    });
    for (const k of ['expected', 'unexpected', 'mandatory'] as const) losses[k] = [...new Set(losses[k])];
    why.push(...losses.mandatory.map((x): [Decision, string] => ['reject', x]), ...losses.unexpected.map((x): [Decision, string] => ['hold', x]));
    if (!reviewer?.name?.trim() || !reviewer.decision) { why.push(['hold', `review: no decision from a ${reviewer?.role ?? ROLE[industry]}`]); next.push(`${industry}: a decision from a named ${reviewer?.role ?? ROLE[industry]}`); }
    else if (reviewer.decision === 'reject') why.push(['reject', `review: rejected by the ${reviewer.role}`]);
    const body = { industry, take: s.b.digest, checks: own, losses, receivers, decision: worst(why.map(([d]) => d)), reasons: [...new Set(why.map(([, r]) => r))] };
    return { ...body, digest: digestJson(body) };
  };
  const reports = Object.fromEntries(INDUSTRIES.map((i) => [i, report(i)])) as Record<Industry, IndustryReport>, all = INDUSTRIES.map((i) => reports[i]), decided = worst(all.map((r) => r.decision));
  const unresolved = all.flatMap((r) => r.reasons.map((x) => `${r.industry}: ${x}`));
  if (s.kind === 'rehearsal') unresolved.push('all: the evidence is synthetic, so the packet cannot be accepted');
  return {
    kind: s.kind, purpose: s.purpose, from: s.a.digest, to: s.b.digest, change: differences(s.a.scene, s.b.scene), reports, unresolved, nextEvidence: [...new Set(next)], notice: NOTICE,
    decision: s.kind === 'rehearsal' && decided === 'accept' ? 'hold' : decided,
    effort: { toReview: checks.filter((c) => c.from === 'run-on-B' || c.status !== 'pass').length, retained: checks.filter((c) => c.from === 'retained-from-A').length, total: checks.length },
  };
}
