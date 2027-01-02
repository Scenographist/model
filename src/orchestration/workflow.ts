import { z } from 'zod';
import type { Answer } from '../assistant/index.ts';
import type { Clock } from '../core/clock.ts';
import { Refusal } from '../core/refusal.ts';
import type { EngineeringReceipt, Submission } from '../execution/engineering.ts';
import type { Recall } from '../memory/reader.ts';
import type { MemoryRecord } from '../memory/records.ts';
import { deepFreeze, HEX40, recordDigest, safePath, sha256 } from '../policy/index.ts';
import type { Checked } from './native-tools.ts';
import { route } from './specialists.ts';
import type { Decline, EvidenceKind, RoutingScope } from './specialists.ts';

export const RUN_SCHEMA = 'sceno.model.workflow-run/v1';

export interface Issue { readonly id: string; readonly text: string; readonly baseSha: string; /** The source files a patch may change. */ readonly paths: readonly string[]; /** The test files it may add or change. Any other file ends the run. */ readonly tests: readonly string[]; readonly component: string }
export interface Evidence { readonly id: string; readonly kind: 'code' | 'memory' | 'research' | 'document' | 'check'; readonly text: string; readonly source: string }
export interface Plan { readonly approach: string; /** Evidence the approach rests on. */ readonly cites: readonly string[]; readonly testPatch: Buffer; readonly expectedFailures: readonly string[] }
/** What a model spent. Null when it cannot say, which is never counted as nothing. */
export interface Spent { readonly inputTokens: number; readonly outputTokens: number }
export interface Told<T> { readonly value: T; readonly spent: Spent | null }
/** An authenticated patch scope, bound to the exact issue and base revision. */
export interface WorkflowRoutingScope extends RoutingScope { readonly issueId: string; readonly baseSha: string }
type Work = Pick<Submission, 'taskId' | 'baseSha' | 'testPatch' | 'fixPatch' | 'expectedFailures' | 'writer'> & { readonly signal: AbortSignal };

/** Everything the workflow can reach. No port writes to a repository, a network or the memory. */
export interface Ports {
  readonly clock: Clock;
  /** The control plane supplies the current issue scope. An absent scope prevents dispatch. */
  readonly routingScope?: WorkflowRoutingScope;
  /** Anything but `false` stops the run. */
  readonly stopped: () => unknown;
  /** Kinds of evidence that the control plane, not the issue, vouches for. */
  readonly vouched: (issueId: string) => readonly EvidenceKind[];
  /** Whether somebody qualified may write for these functions (`qualify`), and as whom. */
  readonly authorize: (specialist: string, functions: readonly string[]) => { readonly granted: boolean; readonly writer: string; readonly reason: string };
  readonly ask: (question: string, signal: AbortSignal) => Promise<Told<Answer>>;
  readonly recall: (component: string) => Recall;
  /** Admitted research only. */
  readonly research: (question: string) => readonly { readonly text: string; readonly source: string }[];
  /** Native tools (#245), asked before the plan is made. `ask` names receipts, and `issued` is `NativeDesk.issued`: what the desk itself holds, or null once it no longer stands. */
  readonly checks?: { ask(input: { readonly issue: Issue; readonly specialist: string }, signal: AbortSignal): Promise<readonly string[]>; issued(digest: string): Checked | null };
  readonly plan: (input: { readonly issue: Issue; readonly evidence: readonly Evidence[] }, signal: AbortSignal) => Promise<Told<Plan | null>>;
  /** `rejected` holds reasons of earlier attempts, never what a sealed check saw. */
  readonly repair: (input: { readonly issue: Issue; readonly evidence: readonly Evidence[]; readonly plan: Plan; readonly rejected: readonly string[] }, signal: AbortSignal) => Promise<Told<Buffer | null>>;
  readonly engineering: { submit(work: Work): Promise<{ readonly receipt: EngineeringReceipt; readonly patch: Buffer | null }>; issued(digest: string): boolean };
  /** Sections of the product's own documents, workflows and settings at the base commit. Optional: without it a run has none. */
  readonly documents?: (question: string) => readonly { readonly text: string; readonly source: string }[];
}

export interface Limits {
  readonly toolCalls: number;
  readonly contextBytes: number;
  /** Patches tried, the first one included. */
  readonly attempts: number;
  readonly tokens: number;
  /** Tokens that a call without a report counts for afterwards. An estimate, not a ceiling. */
  readonly unreported: number;
  readonly wallMs: number;
}
export const LIMITS: Limits = Object.freeze({ toolCalls: 12, contextBytes: 64 * 1024, attempts: 3, tokens: 50_000, unreported: 10_000, wallMs: 10 * 60_000 });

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
  /** Native results the plan was shown: which program, and whether it was only a stand-in. */
  readonly checks: readonly { readonly id: string; readonly tool: string; readonly build: string; readonly kind: 'native' | 'simulated'; readonly receipt: string }[];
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

const text = (max: number) => z.string().trim().min(1).max(max);
const patch = z.instanceof(Buffer).refine((b) => b.length <= 256 * 1024).transform((b) => Buffer.from(b));
const PLAN = z.object({ approach: text(4_000), cites: z.array(text(20)).max(100), testPatch: patch, expectedFailures: z.array(text(200)).max(100) });
const FIX = patch.refine((b) => b.length > 0);
const PAPER = z.object({ text: text(100_000), source: text(1_000) }), PAPERS = z.array(z.unknown());
const MOST_PAGES = 10;
const count = z.number().int().nonnegative().max(1e12), SPENT = z.object({ inputTokens: count, outputTokens: count });
const ANSWER = z.union([
  z.object({ status: z.literal('refused'), reason: text(100) }),
  z.object({ status: z.literal('answered'), productSha: z.string(), claims: z.array(z.object({ text: z.string(), citations: z.array(z.object({ quote: z.string(), span: z.object({ path: z.string(), startLine: z.number(), endLine: z.number(), commit: z.string() }) })) })) }),
]);
const CHECKS = z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(20);
const NOTES = z.array(z.object({ id: z.string(), kind: z.string(), summary: z.string(), establishes: z.string().optional(), statement: z.object({ topic: z.string(), value: z.string() }).nullish() }));
const KNOWN = z.union([z.object({ status: z.literal('insufficient-evidence') }), z.object({ status: z.literal('found'), candidates: NOTES, failedApproaches: NOTES, disputed: NOTES, wrongDocuments: NOTES.optional() })]);

/** Reasons that speak of the fix alone. Any other is about the test or the base, or comes from a sealed check, and another fix would only be a guess. */
const AGAIN = /^(regression-not-repaired|unaffected-changed|unreadable-result:.*)$/;
/** Runs that ended here, with what they rest on. A copy is not one of them. */
const DONE = new WeakMap<Run, { readonly issue: Issue; readonly receipt: EngineeringReceipt; readonly issued: (digest: string) => Checked | null }>();

/**
 * Takes one issue as far as a verified patch, one bounded step after another.
 * The models behind `plan` and `repair` only return data: this file decides
 * what happens next, and `Engineering` decides whether a patch works.
 */
export async function work(ports: Ports, asked: Issue, change: Partial<Limits> = {}): Promise<{ readonly run: Run; readonly receipt: EngineeringReceipt | null; readonly patch: Buffer | null }> {
  const limits: Limits = { ...LIMITS, ...change };
  if (Object.values(limits).some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Refusal('invalid-limits', 'every limit is a positive whole number');
  if (!Array.isArray(asked.tests) || !HEX40.test(asked.baseSha) || !asked.id || !asked.component || !asked.paths.length) throw new Refusal('invalid-issue', 'id, component, base, paths and tests');
  // Ports get this copy, and none of them can change it.
  const issue: Issue = deepFreeze({ id: asked.id, text: asked.text, baseSha: asked.baseSha, paths: [...asked.paths], tests: [...asked.tests], component: asked.component });
  const { clock } = ports, began = clock.now(), controller = new AbortController();
  const cost = { toolCalls: 0, contextBytes: 0, inputTokens: 0, outputTokens: 0, unknown: 0 };
  const steps: { step: Step; ms: number }[] = [], attempts: { outcome: EngineeringReceipt['outcome']; reason: string | null; receipt: string }[] = [], kept: Evidence[] = [], shown = new Map<string, { tool: string; build: string; kind: 'native' | 'simulated'; receipt: string; measures: boolean }>();
  let specialist: string | null = null, leftOut = 0, plan: Plan | null = null, accepted: { receipt: EngineeringReceipt; patch: Buffer } | null = null;
  let outcome: Run['outcome'] = 'failed', reason: string | null = null;

  let late!: (e: End) => void;
  const deadline = new Promise<never>((_, reject) => { late = reject; });
  deadline.catch(() => {});
  const cancel = clock.after(limits.wallMs, () => { controller.abort(); late(new End('over-budget', 'wall-time')); });
  /** A port that blocks keeps the timer from firing, so the clock is read as well. */
  const check = (): void => {
    let stopped = true;
    try { stopped = ports.stopped() !== false; } catch { /* a stop that cannot be read is a stop */ }
    if (stopped) throw new End('stopped', 'emergency-stop');
    if (clock.now() - began >= limits.wallMs) throw new End('over-budget', 'wall-time');
  };
  const hasScope = (): boolean => {
    try {
      const scope = ports.routingScope;
      return !!scope && scope.issueId === issue.id && scope.baseSha === issue.baseSha
        && scope.operation === 'propose-patch' && scope.environment === 'synthetic-worktree'
        && Array.isArray(scope.paths) && [...issue.paths, ...issue.tests].every((p) => safePath(p) && scope.paths.includes(p));
    } catch { return false; }
  };
  const checkScope = (): void => {
    if (!hasScope()) throw new End('declined', 'needs-a-person');
  };
  /** One call to the outside. Its answer counts only if it has the right shape, there is still time and nobody has stopped the run. */
  const call = async <T, U>(step: Step, f: () => T | Promise<T>, read: (value: T) => U): Promise<U> => {
    check();
    if (cost.toolCalls >= limits.toolCalls) throw new End('over-budget', 'tool-calls');
    cost.toolCalls++;
    const from = clock.now();
    try {
      const value = await Promise.race([Promise.resolve().then(() => { checkScope(); return f(); }), deadline]);
      check();
      checkScope();
      return read(value);
    } catch (error) {
      if (error instanceof End) throw error;
      // The words of an error may hold anything, so only a code of ours is repeated.
      throw new End('failed', `${step}:${error instanceof Refusal ? error.code : 'error'}`);
    } finally {
      steps.push({ step, ms: clock.now() - from });
    }
  };
  /** A call to a model. It counts as unknown until it has said what it spent. */
  const model = async <T, U>(step: Step, f: () => Promise<Told<T>>, read: (value: T) => U): Promise<U> => {
    const afford = (): void => { if (cost.inputTokens + cost.outputTokens + cost.unknown * limits.unreported > limits.tokens) throw new End('over-budget', 'tokens'); };
    afford();
    return call(step, () => { cost.unknown++; return f(); }, ({ value, spent }) => {
      // Read once: a report that answers differently each time is no report.
      const report = SPENT.safeParse(spent);
      if (report.success) { cost.unknown--; cost.inputTokens += report.data.inputTokens; cost.outputTokens += report.data.outputTokens; }
      afford();
      return read(value);
    });
  };
  const issued = (digest: string): Checked | null => { try { return ports.checks?.issued(digest) ?? null; } catch { return null; } };
  const choose = (evidence: readonly EvidenceKind[]) => {
    // The workflow validates authenticated scope at each port. The classifier selects a topic.
    const r = route({ text: issue.text, wants: 'patch', paths: issue.paths, evidence });
    if (r.outcome === 'person') throw new End('declined', r.reason satisfies Decline);
    return r;
  };

  try {
    // Who could do this at all, before anything is spent on it.
    const writer = await call('route', () => {
      const r = choose(['code', 'research', 'failing-test', 'receipt', 'official-documentation']);
      specialist = r.specialist;
      return ports.authorize(r.specialist, r.functions);
    }, (may) => { if (may.granted !== true) throw new End('declined', 'nobody-qualified'); return may.writer; });
    const answer = await model('retrieve', () => ports.ask(issue.text, controller.signal), (v) => ANSWER.parse(v));
    if (answer.status !== 'answered') throw new End('declined', `no-code-evidence:${answer.reason}`);
    if (answer.productSha !== issue.baseSha) throw new End('declined', 'evidence-from-another-commit');
    const known = await call('retrieve', () => ports.recall(issue.component), (v) => KNOWN.parse(v));
    const papers = await call('retrieve', () => ports.research(issue.text), (v) => PAPERS.parse(v));

    const named = ports.checks ? await call('retrieve', () => ports.checks!.ask({ issue, specialist: specialist! }, controller.signal), (v) => CHECKS.parse(v)) : [];
    const native = named.map((digest) => {
      const c = issued(digest);
      if (!c || c.receipt.digest !== digest || c.receipt.specialist !== specialist) throw new End('failed', 'retrieve:receipt-not-issued');
      if (c.receipt.baseSha !== issue.baseSha) throw new End('declined', 'evidence-from-another-commit');
      return c;
    });

    const found: (Omit<Evidence, 'id'> & { readonly check?: Checked })[] = answer.claims.flatMap((c) => c.citations.map((x) => ({ kind: 'code' as const, text: `${c.text}\n${x.quote}`, source: `${x.span.path}:${x.span.startLine}-${x.span.endLine}@${x.span.commit}` })));
    if (known.status === 'found') {
      // What was checked comes first. The summary is only the words of its author, and says so.
      const tell = (list: z.infer<typeof NOTES>, label: (kind: string) => string) => { for (const c of list) found.push({ kind: 'memory', text: [`${label(c.kind)}${c.statement ? `: ${c.statement.topic} = ${c.statement.value}` : ''}`, ...(c.establishes ? [`Shown: ${c.establishes}`] : []), `In the author's words: ${c.summary}`].join('\n'), source: c.id }); };
      tell(known.failedApproaches, (kind) => (kind === 'hypothesis' ? 'refuted explanation' : 'tried before, failed'));
      tell(known.candidates, (kind) => (kind === 'repair' ? 'worked before' : `known ${kind}`));
      tell(known.disputed, (kind) => `disputed ${kind}, do not rely on it`);
      tell(known.wrongDocuments ?? [], () => 'a document says this and is wrong');
    }
    for (const c of native) found.push({ kind: 'check', check: c, text: `${c.receipt.kind === 'simulated' ? 'SIMULATED, nothing was measured. ' : ''}Shows ${c.establishes}.\n${JSON.stringify(c.output)}`, source: `${c.receipt.tool}@${c.receipt.build}` });
    // One bad entry is left out. It does not cost the run.
    for (const p of papers.slice(0, 200).map((x) => PAPER.safeParse(x))) if (p.success) found.push({ kind: 'research', ...p.data }); else leftOut++;
    const pages = ports.documents ? await call('retrieve', () => ports.documents!(issue.text), (v) => PAPERS.parse(v)) : [];
    // Last, so that a long document never crowds out code. It says what somebody wrote and not what the code does.
    for (const p of pages.slice(0, MOST_PAGES).map((x) => PAPER.safeParse(x))) if (p.success) found.push({ kind: 'document', text: `a document or settings file says, which may be out of date:\n${p.data.text}`, source: p.data.source }); else leftOut++;
    leftOut += Math.max(0, pages.length - MOST_PAGES);
    leftOut += Math.max(0, papers.length - 200);
    for (const { check: c, ...e } of found) {
      const size = Buffer.byteLength(e.text) + Buffer.byteLength(e.source);
      if (cost.contextBytes + size > limits.contextBytes) { leftOut++; continue; }
      cost.contextBytes += size;
      const id = `E${kept.length + 1}`;
      kept.push({ id, ...e });
      if (c) shown.set(id, { tool: c.receipt.tool, build: c.receipt.build, kind: c.receipt.kind, receipt: c.receipt.digest, measures: c.measures });
    }
    if (!kept.some((e) => e.kind === 'code')) throw new End('over-budget', 'context');
    deepFreeze(kept);

    const written = await model('plan', () => ports.plan({ issue, evidence: kept }, controller.signal), (v) => (v === null ? null : PLAN.parse(v)));
    if (!written) throw new End('declined', 'planner-abstained');
    plan = written;
    const cited = new Map(kept.map((e) => [e.id, e.kind]));
    if (!written.cites.length || !written.cites.every((c) => cited.has(c)) || !written.cites.some((c) => cited.get(c) === 'code')) throw new End('declined', 'plan-without-evidence');
    if (!written.testPatch.length || !written.expectedFailures.length) throw new End('declined', 'plan-without-a-test');
    // The same question again, with what is really there. The test is only named here; `Engineering` shows that it fails.
    const vouched = await call('route', () => ports.vouched(issue.id), (v) => [...v]);
    choose([...vouched, 'code', 'failing-test', ...(kept.some((e) => e.kind === 'research') ? ['research' as const] : []),
      // A stand-in is no measurement, and neither is reading code.
      ...([...shown.values()].some((c) => c.measures && c.kind === 'native') ? ['receipt' as const] : [])]);

    /** A buffer cannot be frozen, so everybody gets a copy. */
    const copy = (): Plan => ({ ...written, cites: [...written.cites], expectedFailures: [...written.expectedFailures], testPatch: Buffer.from(written.testPatch) });
    while (!accepted) {
      if (attempts.length >= limits.attempts) throw new End('not-repaired', attempts.at(-1)!.reason ?? 'rejected');
      const fix = await model('repair', () => ports.repair({ issue, evidence: kept, plan: copy(), rejected: attempts.map((a) => a.reason ?? 'rejected') }, controller.signal), (v) => (v === null ? null : FIX.parse(v)));
      if (!fix) throw new End('not-repaired', 'no-patch-offered');
      const { testPatch, expectedFailures } = copy(), sent = { task: issue.id, base: issue.baseSha, test: sha256(written.testPatch), fix: sha256(fix), writer };
      const judged = await call('evaluate', () => ports.engineering.submit({ taskId: issue.id, baseSha: issue.baseSha, testPatch, fixPatch: Buffer.from(fix), expectedFailures, writer, signal: controller.signal }), ({ receipt, patch: whole }) => {
        const { digest, ...body } = structuredClone(receipt);
        if (recordDigest(body) !== digest || recordDigest(sent) !== recordDigest({ task: body.taskId, base: body.baseSha, test: body.testPatchDigest, fix: body.fixPatchDigest, writer: body.writer })) throw new End('failed', 'evaluate:another-receipt');
        const verified = body.outcome === 'verified';
        if (verified && (!whole || sha256(whole) !== body.patchDigest || ports.engineering.issued(digest) !== true)) throw new End('failed', 'evaluate:receipt-not-issued');
        return { receipt: deepFreeze({ ...body, digest }) as EngineeringReceipt, patch: verified ? Buffer.from(whole!) : null };
      });
      const { receipt } = judged;
      attempts.push({ outcome: receipt.outcome, reason: receipt.reason, receipt: receipt.digest });
      // The writer was authorised for these files and no others.
      if (judged.patch && !receipt.patchFiles.every((p) => issue.paths.includes(p) || issue.tests.includes(p))) throw new End('declined', 'patch-outside-the-issue');
      if (judged.patch) accepted = { receipt, patch: judged.patch };
      else if (receipt.outcome !== 'rejected') throw new End('failed', `evaluate:${receipt.reason}`);
      else if (!AGAIN.test(receipt.reason ?? '')) throw new End('not-repaired', receipt.reason ?? 'rejected');
    }
    // Everything the planner saw has to stand at the end as well, cited or not: it may have shaped the plan.
    if ([...shown.values()].some((c) => !issued(c.receipt))) throw new End('declined', 'evidence-withdrawn');
    checkScope();
    outcome = 'verified';
  } catch (error) {
    if (!(error instanceof End)) throw error;
    ({ outcome, reason } = error);
  } finally {
    cancel();
    controller.abort();
    if (!hasScope()) {
      // The requester no longer has this projection, including the sources already gathered.
      kept.length = 0;
      shown.clear();
      attempts.length = 0;
      cost.contextBytes = 0;
      leftOut = 0;
      specialist = null;
      plan = null;
      if (outcome === 'verified') { outcome = 'declined'; reason = 'needs-a-person'; }
    }
  }
  if (outcome !== 'verified') accepted = null;
  const settled = accepted as { receipt: EngineeringReceipt; patch: Buffer } | null, written = plan as Plan | null;
  const body = {
    schema: RUN_SCHEMA, issueId: issue.id, baseSha: issue.baseSha, outcome, reason, specialist, leftOut, attempts, steps,
    evidence: kept.map(({ id, kind, source, text }) => ({ id, kind, source, digest: recordDigest(text) })),
    checks: [...shown].map(([id, { measures: _, ...c }]) => ({ id, ...c })),
    approach: written?.approach ?? null, cites: written?.cites ?? [], cost: { ...cost, ms: clock.now() - began },
  };
  const run = deepFreeze(structuredClone({ ...body, digest: recordDigest(body) })) as Run;
  if (settled) DONE.set(run, { issue, receipt: settled.receipt, issued });
  return { run, receipt: settled?.receipt ?? null, patch: settled?.patch ?? null };
}

/**
 * Writes down a verified repair once a person has committed it. It takes the
 * run itself, in the process that made it: a copy could say anything. The result
 * is a note. Without a review and an admission the memory never gives it out.
 */
export function memoryDraft(run: Run, commit: { readonly sha: string; readonly parent: string; readonly tree: string; readonly blobs: Readonly<Record<string, string>> }, project: string): MemoryRecord {
  const done = DONE.get(run);
  if (!done) throw new Refusal('not-verified', 'no run that ended here says so');
  // All that was shown, cited or not. A planner need not say what it was led by.
  const { issue, receipt, issued } = done, { checks } = run;
  if (checks.some((c) => c.kind === 'simulated')) throw new Refusal('simulated-evidence', 'a stand-in is nothing to learn from');
  if (!checks.every((c) => issued(c.receipt))) throw new Refusal('evidence-withdrawn', 'the plan was made with a result that no longer stands');
  // The receipt is about a tree. Only a commit of exactly that tree, on the tested base, was tested.
  if (commit.tree !== receipt.resultTree || commit.parent !== receipt.baseSha) throw new Refusal('another-change', 'the commit is not the change that was tested');
  const [first, second] = receipt.replays as [EngineeringReceipt['replays'][number], EngineeringReceipt['replays'][number]];
  return deepFreeze({
    kind: 'repair', project, origin: 'model', producer: receipt.writer, summary: [`${run.specialist}: ${run.approach}`, ...checks.map((c) => `Checked with ${c.tool}, build ${c.build}, receipt ${c.receipt}.`)].join('\n'),
    fingerprint: recordDigest({ component: issue.component, failed: first.baseline.failed }), component: issue.component,
    applies: receipt.patchFiles.map((path) => ({ path, blob: commit.blobs[path] ?? '' })), testedSha: commit.sha,
    patch: { digest: receipt.patchDigest!, author: receipt.writer },
    baseline: { sha: receipt.baseSha, attempts: ['fail', 'fail'], assertions: first.baseline.failed, receipt: recordDigest([first.baseline, second.baseline]) },
    fixed: { sha: commit.sha, attempts: ['pass', 'pass'], assertions: first.repaired.passed, receipt: recordDigest([first.repaired, second.repaired]) },
    reproduction: { by: second.by, startSha: receipt.baseSha, resultSha: commit.sha, isolated: receipt.isolation.qualified, outcome: 'pass', receipt: recordDigest(second) },
    review: null, admissionId: null, sourceTasks: [issue.id], derivedFrom: run.evidence.filter((e) => e.kind === 'memory' && run.cites.includes(e.id)).map((e) => e.source), supersedes: null, rollbackSha: receipt.baseSha,
  } satisfies MemoryRecord);
}
