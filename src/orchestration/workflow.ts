import type { Answer } from '../assistant/index.ts';
import type { Clock } from '../core/clock.ts';
import { Refusal } from '../core/refusal.ts';
import type { EngineeringReceipt, Submission } from '../execution/engineering.ts';
import type { Recall } from '../memory/reader.ts';
import type { MemoryRecord } from '../memory/records.ts';
import { deepFreeze, HEX40, recordDigest } from '../policy/index.ts';
import { route, SPECIALISTS } from './specialists.ts';
import type { Decline, EvidenceKind } from './specialists.ts';

export const RUN_SCHEMA = 'sceno.model.workflow-run/v1';

export interface Issue { readonly id: string; readonly text: string; readonly baseSha: string; /** The source files a patch may change. */ readonly paths: readonly string[]; readonly component: string }
export interface Evidence { readonly id: string; readonly kind: 'code' | 'memory' | 'research'; readonly text: string; readonly source: string }
export interface Plan { readonly approach: string; /** Evidence the approach rests on. */ readonly cites: readonly string[]; readonly testPatch: Buffer; readonly expectedFailures: readonly string[] }
/** What a model spent. Null when it cannot say, which is never counted as nothing. */
export interface Spent { readonly inputTokens: number; readonly outputTokens: number }
export interface Told<T> { readonly value: T; readonly spent: Spent | null }
type Work = Pick<Submission, 'taskId' | 'baseSha' | 'testPatch' | 'fixPatch' | 'expectedFailures' | 'writer'> & { readonly signal: AbortSignal };

/** Everything the workflow can reach. No port writes to a repository, a network or the memory. */
export interface Ports {
  readonly clock: Clock;
  /** Anything but `false` stops the run. */
  readonly stopped: () => unknown;
  /** Kinds of evidence that the control plane, not the issue, vouches for. */
  readonly vouched: (issueId: string) => readonly EvidenceKind[];
  /** Whether somebody qualified may write for these functions (`qualify`), and as whom. */
  readonly authorize: (specialist: string, functions: readonly string[]) => { readonly granted: boolean; readonly writer: string; readonly reason: string };
  readonly ask: (question: string, signal: AbortSignal) => Promise<Answer>;
  readonly recall: (component: string) => Recall;
  /** Admitted research only. */
  readonly research: (question: string) => readonly { readonly text: string; readonly source: string }[];
  readonly plan: (input: { readonly issue: Issue; readonly evidence: readonly Evidence[] }, signal: AbortSignal) => Promise<Told<Plan | null>>;
  /** `rejected` holds reasons of earlier attempts, never what a sealed check saw. */
  readonly repair: (input: { readonly issue: Issue; readonly evidence: readonly Evidence[]; readonly plan: Plan; readonly rejected: readonly string[] }, signal: AbortSignal) => Promise<Told<Buffer | null>>;
  readonly engineering: { submit(work: Work): Promise<{ readonly receipt: EngineeringReceipt; readonly patch: Buffer | null }> };
}

export interface Limits { readonly toolCalls: number; readonly contextBytes: number; /** Patches tried, the first one included. */ readonly attempts: number; readonly tokens: number; readonly wallMs: number }
export const LIMITS: Limits = Object.freeze({ toolCalls: 12, contextBytes: 64 * 1024, attempts: 3, tokens: 50_000, wallMs: 10 * 60_000 });

export type Step = 'route' | 'retrieve' | 'plan' | 'repair' | 'evaluate';
export interface Run {
  readonly schema: string;
  readonly issueId: string;
  readonly baseSha: string;
  /** `verified`: a patch for a person to review. Nothing was applied, and nothing was remembered. */
  readonly outcome: 'verified' | 'declined' | 'not-repaired' | 'over-budget' | 'stopped' | 'failed';
  readonly reason: string | null;
  readonly specialist: string | null;
  readonly evidence: readonly { readonly id: string; readonly kind: Evidence['kind']; readonly source: string; readonly digest: string }[];
  /** Evidence that did not fit. */
  readonly leftOut: number;
  readonly approach: string | null;
  readonly cites: readonly string[];
  readonly attempts: readonly { readonly outcome: EngineeringReceipt['outcome']; readonly reason: string | null; readonly receipt: string }[];
  readonly steps: readonly { readonly step: Step; readonly ms: number }[];
  readonly cost: { readonly toolCalls: number; readonly contextBytes: number; readonly inputTokens: number; readonly outputTokens: number; /** Calls that did not say what they spent. */ readonly unknown: number; readonly ms: number };
  readonly digest: string;
}

class End extends Error {
  readonly outcome: Run['outcome'];
  readonly reason: string;
  constructor(outcome: Run['outcome'], reason: string) { super(reason); this.outcome = outcome; this.reason = reason; }
}

/**
 * Takes one issue as far as a verified patch, one bounded step after another.
 * The models behind `plan` and `repair` only return data: this file decides
 * what happens next, and `Engineering` decides whether a patch works.
 */
export async function work(ports: Ports, issue: Issue, limits: Limits = LIMITS): Promise<{ readonly run: Run; readonly receipt: EngineeringReceipt | null; readonly patch: Buffer | null }> {
  if (Object.values(limits).some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Refusal('invalid-limits', 'every limit is a positive whole number');
  if (!HEX40.test(issue.baseSha) || !issue.id || !issue.component || !issue.paths.length) throw new Refusal('invalid-issue', 'id, component, base and paths');
  const { clock } = ports, began = clock.now(), controller = new AbortController();
  const cost = { toolCalls: 0, contextBytes: 0, inputTokens: 0, outputTokens: 0, unknown: 0 };
  const steps: { step: Step; ms: number }[] = [], attempts: { outcome: EngineeringReceipt['outcome']; reason: string | null; receipt: string }[] = [], kept: Evidence[] = [];
  let specialist: string | null = null, leftOut = 0, plan: Plan | null = null, accepted: { receipt: EngineeringReceipt; patch: Buffer } | null = null;
  let outcome: Run['outcome'] = 'failed', reason: string | null = null;

  const stopped = (): boolean => { try { return ports.stopped() !== false; } catch { return true; } };
  let late!: (e: End) => void;
  const deadline = new Promise<never>((_, reject) => { late = reject; });
  deadline.catch(() => {});
  const cancel = clock.after(limits.wallMs, () => { controller.abort(); late(new End('over-budget', 'wall-time')); });

  /** One call to the outside. Its answer counts only if there is still time and nobody has stopped the run. */
  const call = async <T>(step: Step, f: () => T | Promise<T>): Promise<T> => {
    if (stopped()) throw new End('stopped', 'emergency-stop');
    if (cost.toolCalls >= limits.toolCalls) throw new End('over-budget', 'tool-calls');
    cost.toolCalls++;
    const from = clock.now();
    try {
      const value = await Promise.race([Promise.resolve().then(f), deadline]);
      if (stopped()) throw new End('stopped', 'emergency-stop');
      return value;
    } catch (error) {
      if (error instanceof End) throw error;
      throw new End('failed', `${step}:${error instanceof Refusal ? error.code : 'error'}`);
    } finally {
      steps.push({ step, ms: clock.now() - from });
    }
  };
  const told = <T>({ value, spent }: Told<T>): T => {
    if (spent && [spent.inputTokens, spent.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)) { cost.inputTokens += spent.inputTokens; cost.outputTokens += spent.outputTokens; } else cost.unknown++;
    if (cost.inputTokens + cost.outputTokens > limits.tokens) throw new End('over-budget', 'tokens');
    return value;
  };
  const choose = (evidence: readonly EvidenceKind[]) => {
    const r = route({ text: issue.text, wants: 'patch', paths: issue.paths, evidence });
    if (r.outcome === 'person') throw new End('declined', r.reason satisfies Decline);
    return r;
  };

  try {
    // Who could do this at all, before anything is spent on it.
    const chosen = await call('route', () => {
      const r = choose(['code', 'research', 'failing-test', 'receipt', 'official-documentation']);
      const may = ports.authorize(r.specialist, r.functions);
      specialist = r.specialist;
      if (may.granted !== true) throw new End('declined', 'nobody-qualified');
      return { ...r, writer: may.writer };
    });
    const answer = await call('retrieve', () => ports.ask(issue.text, controller.signal));
    if (answer.status !== 'answered') throw new End('declined', `no-code-evidence:${answer.reason}`);
    if (answer.productSha !== issue.baseSha) throw new End('declined', 'evidence-from-another-commit');
    const known = await call('retrieve', () => ports.recall(issue.component));
    const papers = await call('retrieve', () => ports.research(issue.text));

    const found: Omit<Evidence, 'id'>[] = answer.claims.flatMap((c) => c.citations.map((x) => ({ kind: 'code' as const, text: `${c.text}\n${x.quote}`, source: `${x.span.path}:${x.span.startLine}-${x.span.endLine}@${x.span.commit}` })));
    if (known.status === 'found') for (const [list, note] of [[known.failedApproaches, 'tried before, failed'], [known.candidates, 'worked before']] as const) for (const c of list) found.push({ kind: 'memory', text: `${note}: ${c.summary}`, source: c.id });
    for (const p of papers) found.push({ kind: 'research', text: p.text, source: p.source });
    for (const e of found) {
      const size = Buffer.byteLength(e.text) + Buffer.byteLength(e.source);
      if (cost.contextBytes + size > limits.contextBytes) { leftOut++; continue; }
      cost.contextBytes += size;
      kept.push({ id: `E${kept.length + 1}`, ...e });
    }
    if (!kept.some((e) => e.kind === 'code')) throw new End('over-budget', 'context');
    deepFreeze(kept);

    const proposal = told(await call('plan', () => ports.plan({ issue, evidence: kept }, controller.signal)));
    if (!proposal) throw new End('declined', 'planner-abstained');
    const cited = new Map(kept.map((e) => [e.id, e.kind]));
    if (!proposal.approach.trim() || !proposal.cites.length || !proposal.cites.every((c) => cited.has(c)) || !proposal.cites.some((c) => cited.get(c) === 'code')) throw new End('declined', 'plan-without-evidence');
    plan = { ...proposal, cites: [...proposal.cites], expectedFailures: [...proposal.expectedFailures], testPatch: Buffer.from(proposal.testPatch) };
    // The same question again, with what is really there. The test is only named here; `Engineering` shows that it fails.
    if (!plan.testPatch.length || !plan.expectedFailures.length) throw new End('declined', 'plan-without-a-test');
    choose([...ports.vouched(issue.id), 'code', 'failing-test', ...(papers.length ? ['research' as const] : [])]);

    while (!accepted) {
      if (attempts.length >= limits.attempts) throw new End('not-repaired', attempts.at(-1)!.reason ?? 'rejected');
      const current = plan;
      const fix = told(await call('repair', () => ports.repair({ issue, evidence: kept, plan: current, rejected: attempts.map((a) => a.reason ?? 'rejected') }, controller.signal)));
      if (!fix) throw new End('not-repaired', 'no-patch-offered');
      const { receipt, patch } = await call('evaluate', () => ports.engineering.submit({ taskId: issue.id, baseSha: issue.baseSha, testPatch: current.testPatch, fixPatch: fix, expectedFailures: current.expectedFailures, writer: chosen.writer, signal: controller.signal }));
      attempts.push({ outcome: receipt.outcome, reason: receipt.reason, receipt: receipt.digest });
      if (receipt.outcome === 'verified' && patch) accepted = { receipt, patch };
      // A refusal is not about the patch. After a sealed check, another try would be a guess at its answer.
      else if (receipt.outcome !== 'rejected') throw new End('failed', `evaluate:${receipt.reason}`);
      else if (receipt.reason?.startsWith('sealed-')) throw new End('not-repaired', receipt.reason);
    }
    outcome = 'verified';
  } catch (error) {
    if (!(error instanceof End)) throw error;
    ({ outcome, reason } = error);
  } finally {
    cancel();
    controller.abort();
  }
  const settled = accepted as { receipt: EngineeringReceipt; patch: Buffer } | null, written = plan as Plan | null;
  const body = {
    schema: RUN_SCHEMA, issueId: issue.id, baseSha: issue.baseSha, outcome, reason, specialist, leftOut, attempts, steps,
    evidence: kept.map(({ id, kind, source, text }) => ({ id, kind, source, digest: recordDigest(text) })),
    approach: written?.approach ?? null, cites: written?.cites ?? [], cost: { ...cost, ms: clock.now() - began },
  };
  return { run: deepFreeze(structuredClone({ ...body, digest: recordDigest(body) })), receipt: settled?.receipt ?? null, patch: settled?.patch ?? null };
}

/**
 * Writes down a verified repair once a person has committed it. The result is
 * a note: without a review and an admission the memory never gives it out.
 */
export function memoryDraft(run: Run, receipt: EngineeringReceipt, issued: (digest: string) => boolean, issue: Issue, commit: { readonly sha: string; readonly parent: string; readonly tree: string; readonly blobs: Readonly<Record<string, string>> }, project: string): MemoryRecord {
  if (run.outcome !== 'verified' || run.issueId !== issue.id || run.attempts.at(-1)?.receipt !== receipt.digest || receipt.outcome !== 'verified' || !issued(receipt.digest)) throw new Refusal('not-verified', 'no receipt of this run says so');
  // The receipt is about a tree. Only a commit of exactly that tree, on the tested base, was tested.
  if (commit.tree !== receipt.resultTree || commit.parent !== receipt.baseSha) throw new Refusal('another-change', 'the commit is not the change that was tested');
  const [first, second] = receipt.replays as [EngineeringReceipt['replays'][number], EngineeringReceipt['replays'][number]];
  const specialist = SPECIALISTS.find((s) => s.id === run.specialist);
  return deepFreeze({
    kind: 'repair', project, origin: 'model', producer: receipt.writer, summary: `${specialist?.id}: ${run.approach}`,
    fingerprint: recordDigest({ component: issue.component, failed: first.baseline.failed }), component: issue.component,
    applies: receipt.patchFiles.map((path) => ({ path, blob: commit.blobs[path] ?? '' })), testedSha: commit.sha,
    patch: { digest: receipt.patchDigest!, author: receipt.writer },
    baseline: { sha: receipt.baseSha, attempts: ['fail', 'fail'], assertions: first.baseline.failed, receipt: recordDigest([first.baseline, second.baseline]) },
    fixed: { sha: commit.sha, attempts: ['pass', 'pass'], assertions: first.repaired.passed, receipt: recordDigest([first.repaired, second.repaired]) },
    reproduction: { by: second.by, startSha: receipt.baseSha, resultSha: commit.sha, isolated: receipt.isolation.qualified, outcome: 'pass', receipt: recordDigest(second) },
    review: null, admissionId: null, sourceTasks: [issue.id], derivedFrom: run.evidence.filter((e) => e.kind === 'memory' && run.cites.includes(e.id)).map((e) => e.source), supersedes: null, rollbackSha: receipt.baseSha,
  } satisfies MemoryRecord);
}
