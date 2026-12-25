// The plans of one project in one environment, on the append-only store of #84.
// A plan has to outlive the process: after a crash it says what a readback means.
import { digestJson } from '../../../../core/digest.ts';
import { canonicalJson, isPlainObject } from '../../../../core/json-schema.ts';
import { Refusal } from '../../../../core/refusal.ts';
import { type ChangePlan, KINDS, planProblems, type PlanStore, seal } from '../../../changes/planner/index.ts';
import { firstLink, JOURNAL_SCHEMA, type JournalStore } from '../../../identity/audit/index.ts';
import { deepFreeze } from '../../../identity/profile/index.ts';

export interface PlanStoreOptions { readonly store: JournalStore; readonly project: string; readonly environment: string; /** A head known from elsewhere. Without one, a cut-off end cannot be seen. */ readonly expect?: { readonly seq: number; readonly digest: string } }
const damaged = (): Refusal => new Refusal('JOURNAL_DAMAGED', 'the journal of the plans does not verify');

export class JournalPlanStore implements PlanStore {
  readonly #store: JournalStore;
  readonly #environment: string;
  readonly #plans = new Map<string, ChangePlan>();
  readonly #byDigest = new Map<string, ChangePlan>();
  #seq = 0;
  #last: string;
  #halted = false;
  #queue: Promise<unknown> = Promise.resolve();
  private constructor(store: JournalStore, environment: string, first: string) { this.#store = store; this.#environment = environment; this.#last = first; }

  /** Reads and verifies everything. The journal of another project or environment is refused. */
  static async open({ store, project, environment, expect }: PlanStoreOptions): Promise<JournalPlanStore> {
    const first = firstLink(project, environment), found = await store.load(), plans = new JournalPlanStore(store, environment, first);
    if (!found) await store.create({ schema: JOURNAL_SCHEMA, project, environment, start: { seq: 0, previous: first }, retired: 0 });
    else if (found.header.project !== project || found.header.environment !== environment) throw new Refusal('JOURNAL_FOREIGN', 'the journal belongs to another project or environment');
    else if (found.header.start.seq !== 0 || found.header.start.previous !== first || found.header.retired !== 0) throw damaged();
    let seen = !expect || (expect.seq === -1 && expect.digest === first);
    for (const text of found?.lines ?? []) {
      let line: unknown;
      try { line = JSON.parse(text); } catch { throw damaged(); }
      if (!isPlainObject(line) || canonicalJson(line) !== text) throw damaged();
      const { digest, ...body } = line, { seq, previous, plan, ...more } = body;
      if (Object.keys(more).length || seq !== plans.#seq || previous !== plans.#last || digestJson(body) !== digest || !plans.#whole(plan)) throw damaged();
      plans.#add(plan as unknown as ChangePlan, digest as string);
      if (expect && expect.seq === seq && expect.digest === digest) seen = true;
    }
    if (!seen) throw new Refusal('JOURNAL_TRUNCATED', 'the journal of the plans misses a line that is known from elsewhere');
    return plans;
  }

  /** Durable once it resolves. The same plan twice is one line. After a failed write nothing is taken until the journal was read again. */
  put(given: ChangePlan): Promise<void> {
    const work = this.#queue.then(async () => {
      if (this.#halted) throw new Refusal('JOURNAL_UNAVAILABLE', 'the journal of the plans cannot be written');
      let plan: ChangePlan;
      try { plan = structuredClone(given); } catch { throw new Refusal('PLAN_INVALID', 'the plan is not data'); }
      const problem = this.#problem(plan);
      if (problem !== null) throw new Refusal('PLAN_INVALID', problem);
      if (this.#plans.has(plan.ref)) return;
      const body = { seq: this.#seq, previous: this.#last, plan }, digest = digestJson(body);
      try { await this.#store.append(canonicalJson({ ...body, digest }), this.#last); } catch { this.#halted = true; throw new Refusal('JOURNAL_UNAVAILABLE', 'the journal of the plans cannot be written'); }
      this.#add(plan, digest);
    });
    this.#queue = work.catch(() => undefined);
    return work;
  }
  async get(planRef: string): Promise<ChangePlan | null> { return this.read(planRef); }
  /** The same without waiting, for the policy engine. */
  read(planRef: string): ChangePlan | null { return this.#plans.get(planRef) ?? null; }
  /** By the digest of its reference, which is all that the ledger keeps. */
  byRefDigest(planRefDigest: string): ChangePlan | null { return this.#byDigest.get(planRefDigest) ?? null; }
  get durable(): boolean { return this.#store.durable === true; }
  /** The last line. Keep it elsewhere and pass it as `expect`. */
  get head(): { readonly seq: number; readonly digest: string } { return { seq: this.#seq - 1, digest: this.#last }; }

  /**
   * Whether a stored plan is one of this environment, unchanged. Not whether it still follows the rules: these can change
   * after it was carried out, and it still has to say what its write meant. Whoever wants to carry it out asks `planProblems` again.
   */
  #whole(plan: unknown): plan is ChangePlan {
    if (!isPlainObject(plan) || !isPlainObject(plan['target'])) return false;
    const { ref, digest, ...body } = plan as unknown as ChangePlan, { target } = body, same = seal(body);
    return same.ref === ref && same.digest === digest && target.environment === this.#environment && typeof target.ref === 'string' && Object.hasOwn(KINDS, target.kind);
  }
  #problem(plan: unknown): string | null {
    const problems = planProblems(plan);
    return problems[0] ?? ((plan as ChangePlan).target.environment === this.#environment ? null : 'the plan is for another environment');
  }
  #add(plan: ChangePlan, digest: string): void {
    this.#plans.set(plan.ref, deepFreeze(plan));
    this.#byDigest.set(digestJson(plan.ref), plan);
    this.#seq++; this.#last = digest;
  }
}
