/** `health.inspect` and `logs.query` behind the broker port of #72. */
import { isoTime, type Clock } from '../../../core/clock.ts';
import { CODE, inputSchema, int, list, object, oneOf, outputSchema, REF, STATUS_OF, UTC, type BrokerPort, type ErrorCode, type Operation, type Result, type TrustedSession } from '../../mcp/server/contract.ts';
import { EVENT_CODES, EVENT_KINDS } from './events.ts';
import { COMPONENTS, PAIR_REASONS, type Facts, type Window } from './facts.ts';
import { investigate, MOST } from './investigate.ts';
import { TEMPLATE_IDS, type LogQuery, type TemplateId } from './logs.ts';

const BASIS = oneOf('field', 'text'), REFS = list(REF, MOST.refs);
export const HEALTH_DATA = object({
  componentStates: list(object({ component: oneOf(...COMPONENTS), resourceRef: REF, state: oneOf('healthy', 'degraded', 'unknown'), reason: CODE }), MOST.parts),
  signals: list(object({ ref: REF, level: { const: 'observed' }, code: CODE, resourceRef: REF, from: UTC, to: UTC, count: int(0, 9_007_199_254_740_991), basis: BASIS }), MOST.signals),
  releasePair: object({ state: oneOf('compatible', 'incompatible', 'unknown'), reasons: list(oneOf(...PAIR_REASONS), 20), frontendRef: REF, apiRef: REF }, ['frontendRef', 'apiRef']),
  possibleCauses: list(object({ ref: REF, effectRef: REF, code: oneOf('release', 'release-pair', 'configuration', 'queue-delay', 'database', 'unknown'), rank: int(1, 100), level: oneOf('correlation', 'hypothesis', 'verified'), changeRef: REF, order: oneOf('before', 'uncertain', 'none'), supporting: REFS, contrary: REFS, alongside: REFS, reviewRef: REF }, ['changeRef', 'reviewRef']), MOST.effects * (MOST.causes + 1)),
  missingEvidence: list(CODE, 40),
});
export const LOGS_DATA = object({ items: list(object({ ref: REF, kind: oneOf(...EVENT_KINDS), code: oneOf(...EVENT_CODES), at: UTC, resourceRef: REF, basis: BASIS, versionRef: REF, correlationRef: REF }, ['versionRef', 'correlationRef']), 100) });
export const HEALTH_OPERATION: Operation = { name: 'health.inspect', discriminator: null, variants: [{
  name: 'default', risk: 'R', windowHours: 24, deadlineMs: 20_000, description: 'Show the health of the parts of one release, what changed and what might explain errors. Works without logs and says what is missing.',
  input: inputSchema({ properties: { releaseRef: REF }, windowed: true }), output: outputSchema(HEALTH_DATA),
}] };
export const LOGS_OPERATION: Operation = { name: 'logs.query', discriminator: null, variants: [{
  name: 'default', risk: 'S', windowHours: 24, deadlineMs: 20_000, description: 'List typed error events of one Worker from a reviewed query. Never shows message text.',
  input: inputSchema({ properties: { resourceRef: REF, templateId: oneOf(...TEMPLATE_IDS), correlationRef: REF }, optional: ['correlationRef'], paged: true, windowed: true }), output: outputSchema(LOGS_DATA, true),
}] };
/** A host registers `logs.query` only where a person has granted the telemetry read. */
export const operations = (telemetryGranted: boolean): Operation[] => (telemetryGranted ? [HEALTH_OPERATION, LOGS_OPERATION] : [HEALTH_OPERATION]);

export interface FactsPort {
  /** Everything known about a release of this project, or null for any other. The log events are always left out. */
  facts(session: TrustedSession, releaseRef: string, window: Window, signal: AbortSignal): Promise<Omit<Facts, 'events'> | null>;
}
const iso = (ms: number): string => new Date(ms).toISOString();
const drop = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null)) as T;
/** Notes that mean that part of the answer is missing. Everything in `missingEvidence` does, apart from these two. */
const NORMAL = new Set(['logs-not-permitted', 'no-version-comparison']);

export function incidentBroker(d: { facts: FactsPort; logs: LogQuery; /** The project handle that belongs to each project. */ targets: ReadonlyMap<string, string>; clock: Clock; auditRef: (requestId: string) => string }): BrokerPort {
  return { async call({ tool, input }, session, signal): Promise<Result> {
    const requestId = String(input['requestId']), base = { v: 1, requestId, evidenceRefs: [] as string[], observedAt: isoTime(d.clock), auditId: d.auditRef(requestId) } as const;
    const no = (code: ErrorCode, warnings: string[] = []): Result => ({ ...base, status: STATUS_OF[code], warnings, error: { code, retryable: code === 'THROTTLED' || code === 'TIMEOUT' } });
    const yes = (data: unknown, warnings: readonly string[], partial: boolean, evidenceRefs: readonly string[], next: string | null = null): Result => {
      const out = { ...base, evidenceRefs: [...new Set(evidenceRefs)].slice(0, 50), warnings: warnings.slice(0, 20), data, ...(next === null ? {} : { next }) };
      return partial ? { ...out, status: 'partial', error: { code: 'PARTIAL', retryable: false } } : { ...out, status: 'ok' };
    };
    if (d.targets.get(String(input['target'])) !== session.project) return no('DENIED');
    const w = input['window'] as { from: string; to: string }, window = { from: Date.parse(w.from), to: Date.parse(w.to) };
    if (tool === 'health.inspect') {
      const facts = await d.facts.facts(session, String(input['releaseRef']), window, signal);
      if (!facts) return no('DENIED');
      const r = investigate({ ...facts, events: { state: 'not-permitted' } }, window, d.clock.now()), few = (x: readonly string[]): string[] => x.slice(0, MOST.refs), { state, reasons, frontendRef, apiRef } = r.releasePair;
      return yes({
        componentStates: r.componentStates, signals: r.signals.map((s) => ({ ...s, from: iso(s.from), to: iso(s.to) })),
        releasePair: drop({ state, reasons, frontendRef, apiRef }), possibleCauses: r.possibleCauses.map((c) => drop({ ...c, supporting: few(c.supporting), contrary: few(c.contrary), alongside: few(c.alongside) })), missingEvidence: r.missingEvidence.slice(0, 40),
      }, r.notes, r.missingEvidence.some((m) => !NORMAL.has(m)) || r.componentStates.some((s) => s.state === 'unknown'), r.signals.map((s) => s.ref));
    }
    if (tool === 'logs.query') {
      const page = (input['page'] ?? {}) as { limit?: number; cursor?: string }, correlationRef = input['correlationRef'] as string | undefined;
      const a = await d.logs.query({ project: session.project, environment: session.environment, resourceRef: String(input['resourceRef']), window, templateId: input['templateId'] as TemplateId, limit: page.limit ?? 25, ...(correlationRef === undefined ? {} : { correlationRef }), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) }, signal);
      if (!a.ok) return no(a.code, [a.note]);
      return yes({ items: a.events.map((e) => drop({ ...e, at: iso(e.at) })) }, a.notes, a.partial, a.events.map((e) => e.ref), a.next);
    }
    return no('INVALID');
  } };
}
