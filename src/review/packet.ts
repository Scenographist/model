import type { EvidenceBundle } from '../ci/index.ts';
import type { EngineeringReceipt } from '../execution/index.ts';
import { RECEIPT_SCHEMA } from '../execution/index.ts';
import { closed, deepFreeze, HEX40, HEX64, recordDigest, sha256 } from '../policy/index.ts';
import { plain, privateShapes, requireInert, title } from './text.ts';

export const PACKET_SCHEMA = 'sceno.model.review-packet/v1';

/** The issue as a person copied it. Its body is not carried, only its digest. */
export interface IssueSnapshot { readonly repository: string; readonly number: number; readonly title: string; readonly bodyDigest: string }

/** One specialist's record of replaying the exact change. */
export interface SpecialistReview {
  readonly reviewer: string;
  readonly role: string;
  readonly baseSha: string;
  readonly patchDigest: string;
  /** The engineering receipt the specialist read. */
  readonly receiptDigest: string;
  readonly sawOriginalFailure: boolean;
  /** Test files the specialist read. */
  readonly inspectedTests: readonly string[];
  readonly verdict: 'approve' | 'reject';
  readonly objections: readonly string[];
  readonly minutes: number;
}
export interface Finding { readonly severity: 'high' | 'medium' | 'low'; readonly open: boolean; readonly summary: string }

export interface PacketInput {
  readonly issue: IssueSnapshot;
  readonly title: string;
  /** Exact paths the task allows. */
  readonly scope: readonly string[];
  /** Component for a path, from the roles document. */
  readonly componentOf: (path: string) => string | null;
  /** Roles that must approve, from the routing decision. */
  readonly requiredRoles: readonly string[];
  readonly receipt: EngineeringReceipt;
  readonly patch: Buffer;
  /** CI evidence for the base commit. The patch has had no CI run: it was never pushed. */
  readonly baseCi: EvidenceBundle | null;
  readonly reviews: readonly SpecialistReview[];
  readonly findings: readonly Finding[];
  readonly risks: readonly string[];
}

export interface FileChange { readonly path: string; readonly kind: 'added' | 'modified' | 'deleted'; readonly area: 'test' | 'migration' | 'dependency' | 'ci' | 'source'; readonly binary: boolean; readonly added: number; readonly removed: number }
export interface ReviewPacket {
  readonly schema: string;
  readonly state: 'ready-for-owner' | 'blocked';
  readonly blockers: readonly string[];
  readonly evidence: 'synthetic';
  /** This record is a proposal. It allows nothing. */
  readonly authorizesAction: false;
  readonly issue: IssueSnapshot;
  readonly title: string;
  readonly baseSha: string;
  readonly patchDigest: string;
  readonly resultTree: string | null;
  readonly receiptDigest: string;
  readonly ciDigest: string | null;
  readonly ciConclusion: EvidenceBundle['conclusion'] | 'missing';
  readonly writer: string;
  readonly verifier: string | null;
  readonly files: readonly FileChange[];
  readonly components: readonly string[];
  readonly exports: { readonly added: readonly string[]; readonly removed: readonly string[] };
  readonly dependencyChanges: readonly string[];
  readonly migrations: readonly string[];
  readonly tests: { readonly files: readonly string[]; readonly failedBefore: readonly string[]; readonly passAfter: readonly string[]; readonly unaffected: readonly string[] };
  readonly findings: readonly Finding[];
  readonly reviews: readonly SpecialistReview[];
  readonly reviewMinutes: number;
  readonly risks: readonly string[];
  readonly rollback: string;
  readonly digest: string;
}

const DEPENDENCY = /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|requirements[\w.-]*\.txt|pyproject\.toml|Cargo\.(?:toml|lock)|go\.(?:mod|sum))$/;
const areaOf = (path: string): FileChange['area'] => (DEPENDENCY.test(path) ? 'dependency' : path.startsWith('.github/') ? 'ci' : /(?:^|\/)migrations\//.test(path) ? 'migration' : /(?:\.test\.|\.spec\.|(?:^|\/)tests?\/)/.test(path) ? 'test' : 'source');
const EXPORT = /^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;

/** Reads what a patch does from its own bytes. Null when a part of it is not understood. */
export function readPatch(patch: Buffer): { readonly files: readonly FileChange[]; readonly added: readonly string[]; readonly removed: readonly string[] } | null {
  const files: FileChange[] = [];
  const names = { added: new Set<string>(), removed: new Set<string>() };
  let current: { -readonly [K in keyof FileChange]: FileChange[K] } | null = null;
  // Lines still owed by the open hunk. Until they are used up, a line is content whatever it looks like.
  let [oldLeft, newLeft] = [0, 0];
  for (const line of patch.toString('utf8').split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const c = line[0];
      if (!current || (c !== '+' && c !== '-' && c !== ' ' && c !== '\\')) return null;
      if (c === '\\') continue;
      if (c !== '+') oldLeft--;
      if (c !== '-') newLeft--;
      if (c === '+') current.added++;
      if (c === '-') current.removed++;
      const name = c === ' ' ? null : EXPORT.exec(line.slice(1))?.[1];
      if (name) names[c === '+' ? 'added' : 'removed'].add(name);
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/([A-Za-z0-9._@+/-]+) b\/\1$/.exec(line);
      if (!m) return null;
      current = { path: m[1]!, kind: 'modified', area: areaOf(m[1]!), binary: false, added: 0, removed: 0 };
      files.push(current);
    } else if (!current) return null;
    else if (line.startsWith('new file mode 1006') || line.startsWith('new file mode 1007')) current.kind = 'added';
    else if (line.startsWith('deleted file mode 100')) current.kind = 'deleted';
    else if (line.startsWith('GIT binary patch')) current.binary = true;
    else if (/^(?:new file|deleted file|old|new) mode |^(?:rename|copy) /.test(line)) return null;
    else if (line.startsWith('@@ ')) {
      const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!m) return null;
      [oldLeft, newLeft] = [Number(m[1] ?? 1), Number(m[2] ?? 1)];
    }
  }
  if (!files.length || oldLeft || newLeft || new Set(files.map((f) => f.path)).size !== files.length) return null;
  const both = new Set([...names.added].filter((n) => names.removed.has(n)));
  const only = (s: Set<string>): string[] => [...s].filter((n) => !both.has(n)).sort();
  return { files: files.sort((a, b) => (a.path < b.path ? -1 : 1)), added: only(names.added), removed: only(names.removed) };
}

const intact = (record: { readonly digest: string }): boolean => {
  const { digest, ...body } = record;
  return recordDigest(body) === digest;
};
const REVIEW_KEYS = ['reviewer', 'role', 'baseSha', 'patchDigest', 'receiptDigest', 'sawOriginalFailure', 'inspectedTests', 'verdict', 'objections', 'minutes'];

/**
 * Puts everything a person needs to decide on one patch into one record, and
 * lists what stands in the way. It is ready only when nothing does.
 */
export function buildPacket(input: PacketInput): ReviewPacket {
  const { receipt: r, patch, baseCi: ci, reviews, findings, scope } = input;
  const blockers = new Set<string>();
  const need = (ok: boolean, code: string): void => { if (!ok) blockers.add(code); };
  const patchDigest = sha256(patch);

  need(r.schema === RECEIPT_SCHEMA && intact(r), 'receipt-altered');
  need(r.outcome === 'verified' && r.sealed?.outcome === 'pass' && r.isolation.qualified, 'not-verified');
  need(r.patchDigest === patchDigest, 'patch-changed');
  const verifier = r.sealed?.verifiedBy ?? null;
  need(verifier !== null && verifier !== r.writer, 'verifier-not-separate');

  const read = readPatch(patch);
  need(read !== null, 'patch-not-understood');
  const files = read?.files ?? [];
  need(files.every((f) => scope.includes(f.path)) && recordDigest(files.map((f) => f.path)) === recordDigest([...r.patchFiles].sort()), 'out-of-scope');
  const components = files.map((f) => input.componentOf(f.path));
  need(!components.includes(null), 'unowned-path');
  const of = (area: FileChange['area']): FileChange[] => files.filter((f) => f.area === area);
  need(!of('dependency').length, 'dependency-change');
  need(!of('ci').length, 'ci-change');
  need(!of('migration').length, 'migration-needs-a-person');
  need(!of('test').some((f) => f.kind === 'deleted'), 'test-removed');
  need(of('test').some((f) => f.added > 0), 'no-regression-test');

  if (!ci) blockers.add('ci-missing');
  else {
    need(intact(ci), 'ci-altered');
    need(ci.identity.testedSha === r.baseSha, 'ci-for-another-commit');
    need(!ci.superseded, 'ci-stale');
    need(ci.conclusion === 'independently-verified' || ci.conclusion === 'synthetic', `ci-${ci.conclusion}`);
  }

  const apart = new Set([r.writer, ...r.replays.map((x) => x.by), ...(verifier ? [verifier] : [])]);
  const tests = of('test').map((f) => f.path);
  const approved = new Set<string>();
  const people = new Set<string>();
  for (const v of reviews) {
    const shaped = closed(v, REVIEW_KEYS) && Number.isFinite(v.minutes) && v.minutes > 0 && Array.isArray(v.objections) && Array.isArray(v.inspectedTests);
    if (!shaped) { blockers.add('invalid-review'); continue; }
    if (apart.has(v.reviewer) || people.has(v.reviewer)) { blockers.add('reviewer-not-separate'); continue; }
    people.add(v.reviewer);
    if (v.baseSha !== r.baseSha || v.patchDigest !== patchDigest || v.receiptDigest !== r.digest) { blockers.add('stale-review'); continue; }
    if (v.verdict !== 'approve') { blockers.add('reviewer-objects'); continue; }
    if (v.sawOriginalFailure !== true || !tests.every((t) => v.inspectedTests.includes(t))) { blockers.add('review-incomplete'); continue; }
    approved.add(v.role);
  }
  need(input.requiredRoles.length > 0 && input.requiredRoles.every((role) => approved.has(role)), 'review-missing');
  need(!findings.some((f) => f.open && f.severity !== 'low'), 'open-security-finding');
  need(input.risks.length > 0, 'risks-not-stated');
  need(/^[\w.-]+\/[\w.-]+$/.test(input.issue.repository) && Number.isSafeInteger(input.issue.number) && input.issue.number > 0 && HEX64.test(input.issue.bodyDigest) && HEX40.test(r.baseSha), 'invalid-issue');

  // Free text is kept only in its inert form, and nothing of it is kept when it looks private.
  const texts = [input.title, input.issue.title, ...input.risks, ...findings.map((f) => f.summary), ...reviews.flatMap((v) => (Array.isArray(v.objections) ? v.objections.map(String) : []))];
  const leaks = privateShapes([...texts, patch.toString('utf8')].join('\n'));
  need(!leaks.length, 'private-text');
  const say = (text: string, max?: number): string => (leaks.length ? '[withheld]' : plain(text, max));
  const heading = leaks.length ? '[withheld]' : title(input.title);
  need(heading.length > 0, 'invalid-title');

  const last = r.replays.at(-1);
  const { digest: _, ...body } = {
    digest: '', schema: PACKET_SCHEMA, state: blockers.size ? 'blocked' as const : 'ready-for-owner' as const, blockers: [...blockers].sort(), evidence: 'synthetic' as const, authorizesAction: false as const,
    issue: { ...input.issue, title: say(input.issue.title, 200) }, title: heading, baseSha: r.baseSha, patchDigest, resultTree: r.resultTree, receiptDigest: r.digest,
    ciDigest: ci?.digest ?? null, ciConclusion: ci?.conclusion ?? 'missing' as const, writer: r.writer, verifier, files, components: [...new Set(components.filter((c) => c !== null))].sort(),
    exports: { added: read?.added ?? [], removed: read?.removed ?? [] }, dependencyChanges: of('dependency').map((f) => f.path), migrations: of('migration').map((f) => f.path),
    tests: { files: tests, failedBefore: last?.baseline.failed ?? [], passAfter: last?.repaired.passed ?? [], unaffected: last?.after.map((x) => x.command) ?? [] },
    findings: findings.map((f) => ({ severity: f.severity, open: f.open, summary: say(f.summary) })),
    reviews: reviews.filter((v) => closed(v, REVIEW_KEYS) && Array.isArray(v.objections)).map((v) => ({ ...v, objections: v.objections.map((o) => say(String(o))) })),
    reviewMinutes: reviews.reduce((n, v) => n + (Number.isFinite(v.minutes) ? v.minutes : 0), 0), risks: input.risks.map((x) => say(x)),
    rollback: `Revert the single commit that carries patch ${patchDigest}. The base is ${r.baseSha}. No data migration or dependency change is part of it.`,
  };
  return deepFreeze(structuredClone({ ...body, digest: recordDigest(body) }));
}

const list = (items: readonly string[], none: string): string => (items.length ? items.map((i) => `- ${i}`).join('\n') : none);
const code = (s: string): string => `\`${s.replace(/`/g, '')}\``;

/** The draft body. A blocked packet renders too, with its blockers first, so that it cannot be mistaken for a ready one. */
export function render(p: ReviewPacket): string {
  const body = [
    `# ${p.title}`, '',
    p.state === 'ready-for-owner' ? '**Ready for an owner to decide.** This draft allows nothing by itself.' : `**Blocked.** Not ready to submit:\n\n${list(p.blockers, '')}`, '',
    '**Synthetic evidence.** The change was made and tested in a synthetic repository. It says nothing about the product.', '',
    '## Change', '',
    `Issue: number ${p.issue.number} in ${code(p.issue.repository)}, "${p.issue.title}". This draft does not close it.`, '',
    '| | |', '|---|---|', `| Base commit | ${code(p.baseSha)} |`, `| Patch SHA-256 | ${code(p.patchDigest)} |`, `| Result tree | ${code(p.resultTree ?? 'none')} |`, `| Components | ${p.components.map(code).join(', ') || 'none'} |`, '',
    '| File | Change | Area | Lines |', '|---|---|---|---|', ...p.files.map((f) => `| ${code(f.path)} | ${f.kind} | ${f.area} | ${f.binary ? 'binary' : `+${f.added} −${f.removed}`} |`), '',
    `Exported names added: ${p.exports.added.map(code).join(', ') || 'none'}. Removed: ${p.exports.removed.map(code).join(', ') || 'none'}.`,
    `Dependency changes: ${p.dependencyChanges.map(code).join(', ') || 'none'}. Migrations: ${p.migrations.map(code).join(', ') || 'none'}.`, '',
    '## Tests', '',
    `Failed before the change: ${p.tests.failedBefore.map(code).join(', ') || 'none'}.`, `Pass after it: ${p.tests.passAfter.map(code).join(', ') || 'none'}.`, `Unchanged: ${p.tests.unaffected.map(code).join(', ') || 'none'}.`, '',
    `CI for the base commit: ${p.ciConclusion}${p.ciDigest ? ` (${code(p.ciDigest)})` : ''}. CI has not run on this change.`, '',
    '## Security findings', '', list(p.findings.map((f) => `${f.severity}, ${f.open ? 'open' : 'closed'}: ${f.summary}`), 'None reported.'), '',
    '## Review', '', `Written by ${code(p.writer)}. Verified by ${code(p.verifier ?? 'nobody')}.`, '',
    list(p.reviews.map((v) => `${code(v.reviewer)} (${code(v.role)}): ${v.verdict}, ${v.minutes} minutes.${v.objections.length ? ` Objections: ${v.objections.join('; ')}` : ''}`), 'No review.'), '',
    '## Remaining risks', '', list(p.risks, 'None stated.'), '',
    '## Rollback', '', p.rollback, '',
  ].join('\n');
  requireInert(body);
  return body;
}
