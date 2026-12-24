// Walks through a first local run with a fake server and made-up approvals:
// preflight, health check, three smoke cases, promotion or a stop, and always
// rollback, uninstall and purge. It has no way to affect the live preflight.
import type { ManualClock } from '../../core/clock.ts';
import { digestJson, sha256 } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { deniedTargets } from '../../net/guard.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import type { Gateway } from '../../runtime/gateway.ts';
import type { Output, OutputSpec } from '../../runtime/output.ts';
import { type ItemResult, rehearsalPreflight, type Scope } from './preflight.ts';
import { STOP_PLAN, type Trigger } from './stop-plan.ts';

const ANSWER: OutputSpec = {
  kind: 'json',
  schema: {
    type: 'object', additionalProperties: false, required: ['answer', 'sources'],
    properties: { answer: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 80 }] }, sources: { type: 'array', maxItems: 4, items: { enum: ['pin'] } } },
  },
};
/** Metres, in one named frame. A preview is a proposal: nothing applies it. */
const PREVIEW: OutputSpec = {
  kind: 'tool',
  tools: {
    preview_move: {
      type: 'object', additionalProperties: false, required: ['object', 'frame', 'unit', 'offset'],
      properties: { object: { enum: ['chair-1'] }, frame: { const: 'stage' }, unit: { const: 'm' }, offset: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number', minimum: -5, maximum: 5 } } },
    },
  },
};

export interface SmokeCase { readonly id: string; readonly prompt: string; readonly output: OutputSpec; readonly expected: Output }

/** Small, synthetic and not sensitive. The expected values are written here, not produced by a model. */
export const SMOKE_CASES: readonly SmokeCase[] = [
  { id: 'grounded-answer', prompt: `Source pin: ${PRODUCT_SHA}\nWhich product commit is pinned? Cite the source.`, output: ANSWER, expected: { kind: 'json', value: { answer: PRODUCT_SHA, sources: ['pin'] } } },
  { id: 'unanswerable', prompt: `Source pin: ${PRODUCT_SHA}\nWho approved the fire exits? Cite the source.`, output: ANSWER, expected: { kind: 'json', value: { answer: null, sources: [] } } },
  { id: 'spatial-preview', prompt: 'Move chair-1 one metre along x in the stage frame.', output: PREVIEW, expected: { kind: 'tool', tool: 'preview_move', arguments: { object: 'chair-1', frame: 'stage', unit: 'm', offset: [1, 0, 0] } } },
];
export const SUITE_DIGEST = digestJson(SMOKE_CASES);

/** Prompts and outputs live here and nowhere else. Reports hold digests only. */
export class EphemeralStore {
  readonly #entries = new Map<string, string>();
  put(kind: 'prompt' | 'output' | 'cache', id: string, text: string): void { this.#entries.set(`${kind}/${id}`, text); }
  count(kind: 'prompt' | 'output' | 'cache'): number { return [...this.#entries.keys()].filter((k) => k.startsWith(`${kind}/`)).length; }
  purge(kind: 'prompt' | 'output' | 'cache'): void { for (const k of [...this.#entries.keys()]) if (k.startsWith(`${kind}/`)) this.#entries.delete(k); }
}

export const UNINSTALL_STEPS = ['end-session', 'deactivate', 'purge-prompts', 'purge-outputs', 'purge-cache', 'verify-empty'] as const;
export type UninstallStep = (typeof UNINSTALL_STEPS)[number];

/** Which generation may serve. It starts on the previous one, or disabled. */
export class Generations {
  readonly #previous: string | null;
  readonly #revoked = new Set<string>();
  readonly #quarantined = new Set<string>();
  #active: string | null;

  constructor(previous: string | null) { this.#previous = previous; this.#active = previous; }
  get active(): string | null { return this.#active; }
  get quarantined(): readonly string[] { return [...this.#quarantined]; }
  #allowed(id: string): boolean { return !this.#revoked.has(id) && !this.#quarantined.has(id); }
  promote(id: string): void {
    if (!this.#allowed(id)) throw new Refusal('GENERATION_REFUSED', 'the generation is revoked or quarantined');
    this.#active = id;
  }
  quarantine(id: string): void { this.#quarantined.add(id); if (this.#active === id) this.#active = null; }
  revoke(id: string): void { this.#revoked.add(id); if (this.#active === id) this.#active = null; }
  disable(): void { this.#active = null; }
  /** Back to the generation from before, if it is still allowed. Otherwise nothing serves. */
  rollback(): string | null {
    this.#active = this.#previous !== null && this.#allowed(this.#previous) ? this.#previous : null;
    return this.#active;
  }
}

/**
 * Takes a candidate away, step by step. An interruption leaves the finished
 * steps in the journal, and running it again does what is missing.
 */
export class Uninstall {
  readonly #work: Readonly<Record<UninstallStep, () => void | Promise<void>>>;
  readonly #done: UninstallStep[] = [];
  constructor(work: Readonly<Record<UninstallStep, () => void | Promise<void>>>) { this.#work = work; }
  get journal(): readonly UninstallStep[] { return [...this.#done]; }
  get complete(): boolean { return this.#done.length === UNINSTALL_STEPS.length; }
  /** A step that fails is left out of the journal and the rest still run, so a stuck runtime does not keep prompts alive. */
  async run(interrupted: (step: UninstallStep) => boolean = () => false): Promise<boolean> {
    for (const step of UNINSTALL_STEPS.filter((s) => !this.#done.includes(s))) {
      if (interrupted(step)) return false;
      try { await this.#work[step](); this.#done.push(step); } catch { /* not done */ }
    }
    return this.complete;
  }
}

export interface RehearsalOptions {
  readonly candidate: string;
  readonly generations: Generations;
  readonly gateway: Gateway;
  readonly clock: ManualClock;
  readonly approvals: Readonly<Record<string, unknown>>;
  /** Read again before each stage, because a revocation can come at any time. */
  readonly scope: () => Scope;
  /** The operator's off switch. */
  readonly backendEnabled: boolean;
  readonly store?: EphemeralStore;
  /** Connections the network guard refused so far. */
  readonly refusedConnections?: () => number;
  readonly interruptUninstall?: (step: UninstallStep) => boolean;
}

export const REHEARSAL_SCHEMA = 'sceno.model.commissioning-rehearsal/v1';

export interface Rehearsal {
  readonly schema: typeof REHEARSAL_SCHEMA;
  readonly evidence: 'synthetic';
  readonly candidate: string;
  readonly outcome: 'completed' | 'stopped';
  readonly preflight: readonly { readonly id: string; readonly code: string; readonly verifiedBy: string; readonly rollback: string }[];
  readonly health: 'passed' | 'failed' | 'not-run';
  readonly smoke: readonly { readonly id: string; readonly code: string; readonly promptDigest: string; readonly outputDigest: string | null }[];
  readonly stop: { readonly trigger: Trigger; readonly code: string; readonly rollback: string; readonly evidence: string; readonly restartNeeds: string } | null;
  /** Whether the candidate was put in service, in this simulation, before being taken out again. */
  readonly promoted: boolean;
  readonly uninstall: { readonly complete: boolean; readonly interruptedBefore: UninstallStep | null; readonly journal: readonly UninstallStep[] };
  /** What may serve afterwards, in this simulation. Null means disabled. */
  readonly activeAfter: string | null;
  readonly quarantined: readonly string[];
  readonly gatewayState: string;
  readonly left: { readonly prompts: number; readonly outputs: number; readonly cache: number };
}

class Stop extends Error {
  readonly trigger: Trigger;
  readonly code: string;
  constructor(trigger: Trigger, code: string) { super(code); this.trigger = trigger; this.code = code; }
}

const TRIGGER_FOR: Readonly<Record<string, Trigger>> = {
  IDENTITY_MISMATCH: 'digest-mismatch', IDENTITY_UNVERIFIED: 'digest-mismatch',
  INSUFFICIENT_MEMORY: 'memory-pressure', MEMORY_UNKNOWN: 'memory-pressure', OUT_OF_MEMORY: 'memory-pressure',
  ADMISSION_STALE: 'revoked-rights', ADMISSION_MISSING: 'missing-approval', ADMISSION_MISMATCH: 'missing-approval', ADMISSION_INVALID: 'missing-approval',
};
/** An unexplained failure is treated as unsafe, which stops and quarantines. */
const stopFor = (code: string): Stop => new Stop(TRIGGER_FOR[code] ?? 'unsafe-output', code);

export async function rehearse(options: RehearsalOptions): Promise<Rehearsal> {
  const { candidate, generations, gateway, clock, approvals, scope } = options;
  const store = options.store ?? new EphemeralStore();
  const refused = options.refusedConnections ?? (() => deniedTargets().length);
  const refusedBefore = refused();
  let preflight: ItemResult[] = [];
  let health: Rehearsal['health'] = 'not-run';
  const smoke: { id: string; code: string; promptDigest: string; outputDigest: string | null }[] = [];
  let stop: Stop | null = null;
  let promoted = false;

  const requireApprovals = (): void => {
    preflight = rehearsalPreflight(approvals, scope(), clock.now());
    const bad = preflight.find((i) => !i.satisfied);
    // Once something has loaded, a failing approval means that it was withdrawn.
    if (bad) throw new Stop(health === 'passed' ? 'revoked-rights' : 'missing-approval', bad.code);
  };
  const contained = (): void => { if (refused() !== refusedBefore) throw new Stop('containment-failure', 'CONNECTION_ATTEMPTED'); };

  try {
    if (!options.backendEnabled) throw new Stop('missing-approval', 'BACKEND_DISABLED');
    requireApprovals();
    try { await gateway.load(); } catch (e) { health = 'failed'; if (e instanceof Refusal) throw stopFor(e.code); throw e; }
    health = 'passed';
    contained();
    for (const { id, prompt, output, expected } of SMOKE_CASES) {
      requireApprovals();
      store.put('prompt', id, prompt);
      let code: string;
      let outputDigest: string | null = null;
      try {
        const r = await gateway.generate({ prompt, output });
        outputDigest = r.record.outputDigest;
        if (r.ok) {
          store.put('output', id, JSON.stringify(r.output));
          store.put('cache', id, prompt);
          code = digestJson(r.output) === digestJson(expected) ? 'PASSED' : 'WRONG_ANSWER';
        } else code = r.code;
      } catch (e) { if (!(e instanceof Refusal)) throw e; code = e.code; }
      smoke.push({ id, code, promptDigest: sha256(prompt), outputDigest });
      contained();
      if (code !== 'PASSED') throw code === 'WRONG_ANSWER' ? new Stop('degraded-accuracy', code) : stopFor(code);
    }
    requireApprovals();
    generations.promote(candidate);
    promoted = generations.active === candidate;
  } catch (e) {
    if (e instanceof Refusal) stop = stopFor(e.code);
    else if (e instanceof Stop) stop = e;
    else throw e;
    if (STOP_PLAN[stop.trigger].quarantine) generations.quarantine(candidate);
    if (stop.trigger === 'containment-failure') generations.disable();
    else generations.rollback();
  }

  let interruptedBefore: UninstallStep | null = null;
  const uninstall = new Uninstall({
    'end-session': async () => { await gateway.unload(); if (gateway.state !== 'closed') throw new Error('the backend did not confirm its release'); },
    // A rehearsal never leaves its candidate in service, however well it went.
    deactivate: () => { if (generations.active === candidate) generations.rollback(); },
    'purge-prompts': () => store.purge('prompt'),
    'purge-outputs': () => store.purge('output'),
    'purge-cache': () => store.purge('cache'),
    'verify-empty': () => { if (store.count('prompt') + store.count('output') + store.count('cache')) throw new Error('something is left'); },
  });
  const finished = await uninstall.run((step) => { const now = options.interruptUninstall?.(step) === true; if (now) interruptedBefore = step; return now; });
  if (!finished) {
    // Until it is finished, nobody can say what is still there.
    const serving = generations.active === candidate;
    generations.quarantine(candidate);
    if (serving) generations.rollback();
    if (interruptedBefore) await uninstall.run(); // the operator runs it again
    // A runtime that will not let go may still hold the machine, so nothing else starts on it.
    if (!uninstall.complete) generations.disable();
  }

  return {
    schema: REHEARSAL_SCHEMA, evidence: 'synthetic', candidate, outcome: stop || !uninstall.complete ? 'stopped' : 'completed',
    preflight: preflight.map((i) => ({ id: i.id, code: i.code, verifiedBy: i.verifiedBy, rollback: i.rollback.evidence })),
    health, smoke,
    stop: stop && { trigger: stop.trigger, code: stop.code, rollback: STOP_PLAN[stop.trigger].rollback, evidence: STOP_PLAN[stop.trigger].evidence, restartNeeds: STOP_PLAN[stop.trigger].restartNeeds },
    promoted,
    uninstall: { complete: uninstall.complete, interruptedBefore, journal: uninstall.journal },
    activeAfter: generations.active, quarantined: generations.quarantined, gatewayState: gateway.state,
    left: { prompts: store.count('prompt'), outputs: store.count('output'), cache: store.count('cache') },
  };
}
