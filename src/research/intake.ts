// The way of a real research file to the importer of #4, with the policy engine
// and the quarantine of #5 deciding. This keeps the order: an operator's record,
// a decision, a look inside the sandbox, and a second decision about reading.
// It gives `reconcile` its two ports and decides nothing by itself.
import { Refusal } from '../core/refusal.ts';
import type { AssetFacts, PolicyEngine } from '../policy/engine.ts';
import type { Quarantine } from '../policy/quarantine.ts';
import { digestJson, sha256 } from '../core/digest.ts';
import type { Inspection, InspectionPort } from './inspection.ts';
import type { PolicyPort } from './ports.ts';
import type { Report } from './reconcile.ts';

export const INTAKE_RECEIPT = 'sceno.model.research-intake-receipt/v1';
/** Codes and a digest only: no path, name or content. */
export interface IntakeReceipt {
  readonly schema: typeof INTAKE_RECEIPT;
  readonly project: string;
  readonly subject: string;
  /** `blocked`: this host could not look at the file. It says nothing about the file and is never a pass. */
  readonly outcome: 'released' | 'denied' | 'blocked';
  readonly code: string;
}

export type AssetRecord = Omit<AssetFacts, 'inspection'>;
export interface IntakeOptions {
  readonly engine: PolicyEngine;
  readonly quarantine: Quarantine;
  /** Who reads, as the engine knows them. */
  readonly principal: string;
  /** The operator in whose name a clean inspection is recorded. */
  readonly registrar: string;
  /** What an operator recorded about these bytes. The manifest only claims, so it never fills a gap here. */
  readonly record: (project: string, digest: string) => AssetRecord | null;
}
const extension = (path: string): string => path.slice(path.lastIndexOf('.') + 1).toLowerCase();

export class ResearchIntake {
  readonly #o: IntakeOptions;
  readonly #receipts: IntakeReceipt[] = [];
  /** What was registered here, with the ending under which it was inspected and the format that was found. */
  readonly #known = new Map<string, { recorded: string; ending: string | null; format: Inspection['format'] }>();
  /** A withdrawn file is not registered again, whatever its record says later. */
  readonly #withdrawn = new Set<string>();

  constructor(options: IntakeOptions) {
    this.#o = options;
    options.engine.onInvalidate((event) => {
      if (event.kind === 'asset' && event.withdrawn) this.#withdrawn.add(`${event.project}\0${event.digest}`);
      if (event.kind === 'project' && event.withdrawn) for (const key of this.#known.keys()) if (key.startsWith(`${event.project}\0`)) this.#withdrawn.add(key);
    });
  }

  receipts(): readonly IntakeReceipt[] { return [...this.#receipts]; }

  #note(project: string, subject: string, outcome: IntakeReceipt['outcome'], code: string): string {
    this.#receipts.push(Object.freeze({ schema: INTAKE_RECEIPT, project, subject, outcome, code }));
    return code;
  }
  #decide(project: string, digest: string, operation: 'file-parse' | 'source-read') {
    return this.#o.engine.decide({ principal: this.#o.principal, project, purpose: 'inspection', operation, assets: [digest], instructionOrigin: 'operator', destination: operation === 'file-parse' ? 'isolated-process' : 'host-local' });
  }

  /**
   * Reads the operator's record again before every decision, and tells the engine when it changed.
   * Gives the code of a refusal, or null.
   */
  #refresh(project: string, digest: string, classes: readonly string[]): string | null {
    const key = `${project}\0${digest}`, record = this.#o.record(project, digest);
    if (this.#withdrawn.has(key)) return 'withdrawn';
    if (record?.digest !== digest || record.project !== project) return 'not-recorded';
    // A class that only one side names would be dropped without a word: by the engine, or by the report.
    if (classes.some((c) => !record.classification.some((r) => r === c)) || record.classification.some((c) => !classes.includes(c))) return 'classification-mismatch';
    const recorded = digestJson(record), known = this.#known.get(key);
    if (known?.recorded === recorded) return null;
    this.#o.quarantine.register(this.#o.registrar, record);
    if (known) known.recorded = recorded; else this.#known.set(key, { recorded, ending: null, format: null });
    return null;
  }

  /** Before the file is opened. Without a record, a grant, valid rights and a sandbox it stays closed. */
  readonly policy: PolicyPort = { decide: ({ principal, project, subject, operation, purpose, classification }) => {
    const deny = (code: string, outcome: 'denied' | 'blocked' = 'denied') => ({ allow: false, reason: this.#note(project, subject, outcome, code) });
    if (operation !== 'parse' || purpose !== 'reconciliation' || principal !== this.#o.principal) return deny('not-an-intake');
    try {
      const stale = this.#refresh(project, subject, classification);
      if (stale) return deny(stale);
      const look = this.#decide(project, subject, 'file-parse');
      return look.allow ? { allow: true, reason: 'ok' } : deny(look.reason, look.reason === 'isolation-unavailable' ? 'blocked' : 'denied');
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return deny(error.code);
    }
  } };

  /** With the bytes in hand and nothing of them read yet. */
  readonly inspection: InspectionPort = { inspect: ({ sha256: digest, path, member, classification }, bytes, project): Inspection => {
    const refuse = (code: string): Inspection => ({ outcome: 'refused', code: this.#note(project, digest, 'denied', code), format: null });
    const known = this.#known.get(`${project}\0${digest}`), ending = extension(path);
    if (!known) return refuse('not-recorded');
    // One set of bytes under two endings would be inspected as one and read as the other.
    if (known.ending !== null && known.ending !== ending) return refuse('ambiguous-name');
    if (sha256(bytes) !== digest) return refuse('digest-mismatch');
    try {
      const stale = this.#refresh(project, digest, classification);
      if (stale) return refuse(stale);
      let open = this.#decide(project, digest, 'source-read');
      if (known.ending === null || !open.allow) {
        const look = this.#decide(project, digest, 'file-parse');
        if (!look.allow) return refuse(look.reason);
        if (this.#o.quarantine.put(project, `source.${ending}`, bytes) !== digest) return refuse('digest-mismatch');
        const { outcome, code, format } = this.#o.quarantine.inspect(look, digest);
        if (outcome === 'unavailable') return { outcome, code: this.#note(project, digest, 'blocked', code), format: null };
        if (outcome !== 'clean') return refuse(code);
        Object.assign(known, { recorded: '', ending, format });
        // The record may have changed during the look. This also registers the clean verdict.
        const changed = this.#refresh(project, digest, classification);
        if (changed) return refuse(changed);
        // Permission to look is not permission to read, and a stop or a withdrawal may have come meanwhile.
        open = this.#decide(project, digest, 'source-read');
      }
      if (!open.allow) return refuse(open.reason);
      // A file is read only as what was inspected. One format can hide in another.
      if ((known.format === 'zip') !== (member !== null)) return refuse('read-as-another-format');
      return { outcome: 'clean', code: this.#note(project, digest, 'released', 'ok'), format: known.format };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return refuse(error.code);
    }
  } };

  /**
   * The report, if every source in it may still be read. Build an index from what this returns:
   * a report outlives the decision under which it was made, and a withdrawn source stays in it.
   */
  forIndex(report: Report): Report {
    for (const s of report.sources) {
      if (s.state !== 'ingested') continue;
      let stale: string | null;
      try { stale = this.#refresh(report.project, s.sha256, s.classification); } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        stale = error.code;
      }
      const { allow, reason } = this.#decide(report.project, s.sha256, 'source-read');
      if (stale !== null || !allow) {
        this.#note(report.project, s.sha256, 'denied', stale ?? reason);
        throw new Refusal('source-not-allowed', 'a source of this report may no longer be read');
      }
    }
    return report;
  }
}
