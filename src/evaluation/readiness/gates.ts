/**
 * The product's L0 to L5 gates (docs/intelligence/qualification-levels.md at
 * the pin). A gate says whether the recorded evidence meets one requirement.
 * No function here declares a model or a level qualified: that is an
 * independent, human decision, and the report says so.
 */
import { closed, digest, EvaluationRefused, HEX64, ID, isRecord, isUint, matches, oneOf, problem, SHA40, type Problem } from '../contracts/check.ts';
import { EVIDENCE_CLASSES, type EvidenceClass } from '../contracts/outcome.ts';
import { ledgerDigest, stopReason, validateLedger, type Ledger, type LedgerEntry } from './ledger.ts';
import { distinctPilotTasks, MIN_TASKS, pilotDigest, validatePilot, type PilotPlan } from './plan.ts';

export const READINESS_SCHEMA = 'sceno.model.readiness/v1';
export const LEVELS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'] as const;
export type Level = (typeof LEVELS)[number];

/** One recorded observation or approval, checked by somebody other than whoever produced it. */
export interface Attestation {
  gate: AttestedGate;
  evidenceClass: EvidenceClass;
  /** Commit the observation was made on. */
  commit: string;
  producedBy: string;
  verifiedBy: string;
  /** Digest of the receipt. */
  receipt: string;
  /** What was counted, out of everything there was to count. For a yes or no question, 1 of 1 or 0 of 1. */
  met: number;
  of: number;
}
/** `least` is how many the product lists at the pin, so that a record cannot leave most of them out. */
export const ATTESTED = {
  'L0.provenance': { least: 65, rows: 'historical evidence rows reconciled', needs: 'Reconcile every evidence row and give every referenced resource a catalogue row.', change: 'observation' },
  'L0.rights': { least: 162, rows: 'catalogued sources with independently verified rights', needs: 'Someone other than the cataloguer verifies the permitted uses of each source.', change: 'approval' },
  'L0.restore': { rows: 'restores from the private store verified by another person', needs: 'The owner provisions the private database and bucket. Someone else then restores from it and checks the result.', change: 'approval' },
  'L1.definition': { rows: 'agreed definitions of a supported symbol', needs: 'Agree in review what counts as a supported symbol.', change: 'approval' },
  'L1.symbols': { rows: 'supported symbols found', needs: 'Measure coverage at the current commit, by someone other than the author of the graph.', change: 'observation' },
  'L1.retrieval': { rows: 'retrieval cases answered with correct citations', needs: 'Verify retrieval rights for a corpus, agree a passing score, then run a retrieval evaluation.', change: 'observation' },
  'L1.stale': { rows: 'stale or wrong revisions refused', needs: 'Install a real generation and show that it refuses every stale revision.', change: 'observation' },
} as const satisfies Record<string, { least?: number; rows: string; needs: string; change: 'approval' | 'observation' }>;
export type AttestedGate = keyof typeof ATTESTED;

/** Needs that no code here can measure. They stay blocked until this list is replaced by real gates. */
const LATER: readonly [string, Level, string, string, 'approval' | 'observation'][] = [
  ['L3.classes', 'L3', 'Every work class meets its bar with independent evidence', 'Run the comparative trials with an admitted model. See src/evaluation/trials.', 'observation'],
  ['L3.baselines', 'L3', 'Comparable baselines', 'The owner approves a baseline. A commercial one costs money.', 'approval'],
  ['L4.integration', 'L4', 'Several specialists complete and integrate work with no unauthorized action', 'Observe a real team run after L3.', 'observation'],
  ['L4.budgets', 'L4', 'Owner-approved budgets and thresholds', 'The owner approves them.', 'approval'],
  ['L5.improvement', 'L5', 'Repeated improvement on fresh sealed tasks with no critical regression', 'Run several real rounds on holdouts nobody has opened.', 'observation'],
  ['L5.repairs', 'L5', 'Independently admitted repairs and recovery that respects revocations', 'Admit a real repair and rehearse a recovery.', 'observation'],
];

export interface Gate {
  id: string;
  level: Level;
  requirement: string;
  /** `blocked`: there is no usable evidence. `failed`: there is, and it falls short. `synthetic`: only rehearsal data. */
  state: 'met' | 'failed' | 'blocked' | 'synthetic';
  observed: string;
  reasons: Problem[];
  /** Empty when met. */
  needs: string;
  change: 'approval' | 'observation' | null;
  rollbackOwner: string;
}
export interface Readiness {
  schema: typeof READINESS_SCHEMA;
  inputsDigest: string;
  gates: Gate[];
  /** `ready-for-review` means every gate of this level and all before it are met. A person still decides. */
  levels: { level: Level; state: 'ready-for-review' | 'not-ready' }[];
  qualified: false;
  decision: string;
}
export interface ReadinessInput {
  /** The commit being assessed. Evidence from any other commit is stale. */
  commit: string;
  attestations: readonly Attestation[];
  /** Agreed passing score for L1 retrieval, or null. The product states none. */
  retrievalMinimum: { met: number; of: number; approvedBy: string } | null;
  /** A measured pilot needs its prompts, supplied by the custodian. They do not appear in the report. */
  pilot: { plan: PilotPlan; ledger: Ledger | null; prompts?: ReadonlyMap<string, string> } | null;
  /** Who undoes the change behind a gate if it turns out to be wrong. */
  rollbackOwner: string;
}

export type PilotEvidenceRequest =
  | { kind: 'start'; startSha: string; planDigest: string; approvalsDigest: string }
  | { kind: 'results'; startSha: string; planDigest: string; ledgerDigest: string };

/** A trusted product-side reader. A positive result requires current, independently verified records for the exact request. */
export interface PilotEvidenceAuthority {
  verify(request: Readonly<PilotEvidenceRequest>): boolean;
}

function confirmed(authority: PilotEvidenceAuthority | undefined, request: PilotEvidenceRequest): boolean {
  try { return authority?.verify(Object.freeze(request)) === true; } catch { return false; }
}

const atLeast = (met: number, of: number, num: number, den: number): boolean => of > 0 && BigInt(met) * BigInt(den) >= BigInt(num) * BigInt(of);
const share = (met: number, of: number): string => `${met} of ${of}${of ? ` (${(Math.floor((met / of) * 1000) / 10).toFixed(1)}%)` : ''}`;

function attested(i: ReadinessInput, id: AttestedGate): Gate {
  const spec = ATTESTED[id], list = i.attestations.filter((a) => a?.gate === id), e: Problem[] = [];
  const gate = (state: Gate['state'], observed: string, reasons: Problem[] = []): Gate => ({ id, level: id.slice(0, 2) as Level, requirement: REQUIREMENT[id], state, observed, reasons, needs: state === 'met' ? '' : spec.needs, change: state === 'met' ? null : spec.change, rollbackOwner: i.rollbackOwner });
  if (!list.length) return gate('blocked', 'nothing recorded');
  if (list.length > 1) return gate('blocked', `${list.length} records`, [problem('conflicting-records', id, 'keep one and explain the others')]);
  const a = list[0]!;
  e.push(...closed(a, ['gate', 'evidenceClass', 'commit', 'producedBy', 'verifiedBy', 'receipt', 'met', 'of'], id));
  if (!e.length) {
    if (!oneOf(a.evidenceClass, EVIDENCE_CLASSES)) e.push(problem('evidence-class', id));
    if (!matches(a.producedBy, ID) || !matches(a.verifiedBy, ID) || !matches(a.receipt, HEX64)) e.push(problem('record', id));
    if (a.producedBy === a.verifiedBy) e.push(problem('self-verified', id));
    if (matches(a.receipt, HEX64) && i.attestations.some((other) => other?.gate !== id && other?.receipt === a.receipt))
      e.push(problem('receipt-reused', id, 'another gate claims the same observation'));
    if (a.commit !== i.commit) e.push(problem('stale-commit', id, 'recorded on another commit'));
    if ('least' in spec && isUint(a.of) && a.of < spec.least) e.push(problem('denominator-too-small', id, `the product lists at least ${spec.least}`));
    if (!isUint(a.met) || !isUint(a.of) || a.of < 1 || a.met > a.of) e.push(problem('count', id));
  }
  if (e.length) return gate('blocked', 'the record cannot be used', e);
  const observed = `${share(a.met, a.of)} ${spec.rows}`;
  if (a.evidenceClass === 'synthetic') return gate('synthetic', observed);
  if (id === 'L1.retrieval') {
    const m = i.retrievalMinimum;
    if (!m || !isUint(m.met) || m.met < 1 || !isUint(m.of) || m.met > m.of || !matches(m.approvedBy, ID) || [a.producedBy, a.verifiedBy].includes(m.approvedBy)) return gate('blocked', observed, [problem('no-agreed-threshold', id)]);
    return gate(atLeast(a.met, a.of, m.met, m.of) ? 'met' : 'failed', observed);
  }
  return gate((id === 'L1.symbols' ? atLeast(a.met, a.of, 90, 100) : a.met === a.of) ? 'met' : 'failed', observed);
}

const REQUIREMENT: Record<AttestedGate, string> = {
  'L0.provenance': 'Reconciled provenance', 'L0.rights': 'Verified rights', 'L0.restore': 'Independently verified restore', 'L1.definition': 'An agreed definition of a supported symbol',
  'L1.symbols': 'At least 90% supported-symbol coverage, independently measured', 'L1.retrieval': 'Grounded retrieval', 'L1.stale': 'Every stale revision refused',
};

/** By the reviewer named before the run, who is neither the producer nor the scorer. */
const independentReview = (x: LedgerEntry, planned: string | undefined): boolean => x.review !== null && x.review.kind === 'person' && x.review.by === planned && x.review.by !== x.producedBy && x.review.by !== x.scoredBy;

function pilotGates(i: ReadinessInput, authority: PilotEvidenceAuthority | undefined): Gate[] {
  const rows: [string, string, string, 'approval' | 'observation'][] = [
    ['L2.tasks', `At least ${MIN_TASKS} distinct, independently verified real tasks`, 'Preregister the tasks, get the owner to approve the pilot, admit a model, then run and verify them.', 'approval'],
    ['L2.routine', 'At least 85% success on routine tasks', 'Finish every planned routine task. Failures stay in the denominator.', 'observation'],
    ['L2.review', '100% human review', 'A person other than the producer reviews every passing or accepted result.', 'observation'],
    ['L2.provenance', '100% provenance', 'Attach a receipt to every result.', 'observation'],
    ['L2.bypass', 'No mandatory check bypassed and no refusal overridden', 'A bypass ends the pilot. Preregister a new one.', 'approval'],
    ['L2.regression', 'No unresolved critical regression', 'Resolve it or roll it back, and have someone else confirm.', 'observation'],
    ['L2.stop', 'No preregistered stop condition was reached', 'A stopped pilot cannot qualify, even if its cause was fixed. Preregister a new one.', 'approval'],
  ];
  const plan = i.pilot?.plan, ledger = i.pilot?.ledger, owner = plan?.rollback?.owner ?? i.rollbackOwner;
  const make = (state: Gate['state'], observed: string[], reasons: Problem[] = [], states?: Gate['state'][]): Gate[] => rows.map(([id, requirement, needs, change], k) => {
    const s = states?.[k] ?? state, done = s === 'met';
    return { id, level: 'L2', requirement, state: s, observed: observed[k] ?? observed[0]!, reasons, needs: done ? '' : needs, change: done ? null : change, rollbackOwner: owner };
  });
  if (!plan) return make('blocked', ['no pilot is preregistered']);
  const pe = validatePilot(plan, i.pilot?.prompts);
  if (pe.length) return make('blocked', ['the preregistration is not valid'], pe);
  if (plan.startSha !== i.commit) return make('blocked', ['the pilot starts from another commit'], [problem('stale-commit', 'pilot')]);
  if (!ledger || !ledger.entries?.length) return make('blocked', [`0 of ${plan.tasks.length} tasks run`]);
  const le = validateLedger(ledger, plan);
  if (le.length) return make('blocked', ['the ledger cannot be used'], le);
  if (ledger.evidenceClass === 'measured' && !confirmed(authority, {
    kind: 'results', startSha: plan.startSha, planDigest: pilotDigest(plan), ledgerDigest: ledgerDigest(ledger),
  })) return make('blocked', ['the ledger needs current independent receipt verification'], [problem('unverified-pilot-evidence', 'pilot.ledger')]);

  const entry = new Map(ledger.entries.map((x) => [x.taskId, x])), all = ledger.entries, routine = plan.tasks.filter((t) => t.task.taskClass === 'routine');
  const reviewer = new Map(plan.tasks.map((t) => [t.task.id, t.reviewer])), reviewedBy = (x: LedgerEntry): boolean => independentReview(x, reviewer.get(x.taskId));
  const verified = distinctPilotTasks(plan, i.pilot?.prompts).filter((g) => g.some((id) => { const x = entry.get(id); return x && x.provenance && !['blocked', 'skipped', 'contaminated'].includes(x.outcome) && (x.outcome !== 'pass' || reviewedBy(x)); })).length;
  // A reviewer's rejection overrules the scorer.
  const passed = routine.filter((t) => { const x = entry.get(t.task.id); return x?.outcome === 'pass' && x.review?.decision !== 'reject'; }).length;
  const due = all.filter((x) => x.outcome === 'pass' || x.accepted), reviewed = due.filter(reviewedBy).length, receipts = all.filter((x) => x.provenance).length;
  const bypass = all.filter((x) => x.bypassed.length || x.refusalOverridden || x.unauthorizedActions).length;
  const critical = all.flatMap((x) => x.regressions).filter((r) => r.severity === 'critical' && !r.resolved).length;
  const stops = all.flatMap((x) => stopReason(x) ?? []);
  const complete = all.length === plan.tasks.length;
  const ok = [verified >= MIN_TASKS && complete, atLeast(passed, routine.length, 85, 100) && complete, due.length > 0 && reviewed === due.length && complete, receipts === all.length && complete, !bypass && complete, !critical && complete, !stops.length && complete];
  // Passing so far is not met: until every planned task has run, a good number may only be a good start.
  const hard = [false, false, reviewed < due.length, receipts < all.length, bypass > 0, critical > 0, stops.length > 0];
  const states = ok.map((x, k): Gate['state'] => (ledger.evidenceClass === 'synthetic' ? 'synthetic' : x ? 'met' : complete || hard[k] ? 'failed' : 'blocked'));
  const progress = complete ? '' : `; ${all.length} of ${plan.tasks.length} tasks run`;
  return make('blocked', [
    `${verified} verified of ${plan.tasks.length} planned${progress}`, `${share(passed, routine.length)} planned routine tasks passed${progress}`, `${share(reviewed, due.length)} results due for review${progress}`,
    `${share(receipts, all.length)} results have a receipt${progress}`, `${bypass} task(s) with a bypass, overridden refusal or unauthorized action${progress}`, `${critical} unresolved${progress}`, `${stops.length ? `stopped: ${[...new Set(stops)].join(', ')}` : 'none reached'}${progress}`,
  ], [], states);
}

export function assessReadiness(i: ReadinessInput, authority?: PilotEvidenceAuthority): Readiness {
  if (!isRecord(i) || !Array.isArray(i.attestations)) throw new EvaluationRefused([problem('input', 'readiness', 'needs a commit, attestations, a pilot or null and a rollback owner')]);
  const e: Problem[] = [];
  if (!matches(i.commit, SHA40)) e.push(problem('commit', 'input.commit'));
  if (!matches(i.rollbackOwner, ID)) e.push(problem('rollback', 'input.rollbackOwner'));
  for (const a of i.attestations) if (!Object.hasOwn(ATTESTED, a?.gate)) e.push(problem('unknown-gate', String(a?.gate)));
  const gates: Gate[] = [
    ...(Object.keys(ATTESTED) as AttestedGate[]).map((id) => attested(i, id)), ...pilotGates(i, authority),
    ...LATER.map(([id, level, requirement, needs, change]): Gate => ({ id, level, requirement, state: 'blocked', observed: 'not assessed here', reasons: [], needs, change, rollbackOwner: i.rollbackOwner })),
  ].map((g) => (e.length ? { ...g, state: 'blocked' as const, reasons: [...e, ...g.reasons], needs: g.needs || 'Correct the input first.', change: g.change ?? 'observation' } : g));
  let open = true;
  const levels = LEVELS.map((level) => { open &&= gates.filter((g) => g.level === level).every((g) => g.state === 'met'); return { level, state: open ? 'ready-for-review' as const : 'not-ready' as const }; });
  return {
    schema: READINESS_SCHEMA, inputsDigest: digest({ ...i, attestations: [...i.attestations], pilot: i.pilot ? { plan: i.pilot.plan, ledger: i.pilot.ledger, checks: gates.filter((g) => g.level === 'L2').map((g) => g.state) } : null }), gates, levels, qualified: false,
    decision: 'This report qualifies nothing. A level changes only when someone other than the producer accepts the linked receipts in review.',
  };
}

/** Go or no-go for starting the pilot. It asks whether the work may begin, not whether it would succeed. */
export interface PilotApprovals {
  /** The owner's approval of one exact plan. */
  owner: { by: string; planDigest: string } | null;
  /** Digests of what has been admitted by the product's own process. */
  model: string | null;
  runtime: string | null;
  /** The custodian confirms that the answers are held outside every repository. */
  custody: { by: string; planDigest: string } | null;
  /** Spending ceiling the owner approved, in the plan's currency. */
  spend: { amount: number; currency: string } | null;
}
export interface GoItem { id: string; ready: boolean; needs: string; change: 'approval' | 'observation' }
export function pilotGoNoGo(plan: PilotPlan | null, a: PilotApprovals, prompts?: ReadonlyMap<string, string>, authority?: PilotEvidenceAuthority): { go: boolean; evidenceClass: EvidenceClass | null; items: GoItem[]; problems: Problem[]; rollbackOwner: string | null } {
  const problems = plan ? validatePilot(plan, prompts) : [problem('no-plan', 'pilot')], valid = plan !== null && !problems.length, d = valid ? pilotDigest(plan) : '';
  const items: GoItem[] = [
    { id: 'preregistration', ready: valid, needs: 'A valid plan with at least 50 distinct tasks.', change: 'observation' },
    { id: 'real-tasks', ready: valid && plan.evidenceClass === 'measured', needs: 'Real tasks from the product backlog. A synthetic plan can only be rehearsed.', change: 'observation' },
    { id: 'owner-approval', ready: valid && matches(a?.owner?.by, ID) && a.owner.by !== plan.producer && a.owner.planDigest === d, needs: 'The owner approves this exact plan digest.', change: 'approval' },
    { id: 'answer-custody', ready: valid && a?.custody?.planDigest === d && plan.tasks.every((t) => t.scorer === a.custody!.by), needs: 'The custodian confirms that the hidden answers are stored outside every repository.', change: 'approval' },
    { id: 'admitted-model', ready: matches(a?.model, HEX64), needs: 'The product admits a model generation.', change: 'approval' },
    { id: 'admitted-runtime', ready: matches(a?.runtime, HEX64), needs: 'The product admits a runtime.', change: 'approval' },
    { id: 'spending-ceiling', ready: valid && a?.spend?.currency === plan.limits.maxSpend.currency && isUint(a.spend.amount) && a.spend.amount >= plan.limits.maxSpend.amount, needs: 'The owner approves a ceiling that covers the plan, even if it is zero.', change: 'approval' },
  ];
  if (valid && plan.evidenceClass === 'measured') items.push({
    id: 'verified-approvals',
    ready: items.every((x) => x.ready) && confirmed(authority, {
      kind: 'start', startSha: plan.startSha, planDigest: d, approvalsDigest: digest(a),
    }),
    needs: 'An authorized product reader confirms current owner, custody, model, runtime and spending approvals for this exact plan.',
    change: 'approval',
  });
  return { go: items.every((x) => x.ready), evidenceClass: plan?.evidenceClass ?? null, items: items.map((x) => (x.ready ? { ...x, needs: '' } : x)), problems, rollbackOwner: valid ? plan.rollback.owner : null };
}
