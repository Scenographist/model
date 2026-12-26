import { sha256 } from '../../../src/research/canonical.ts';
import type { Mechanism, QueueInput, Signal } from '../../../src/research/gaps/queue.ts';
import { seal } from '../../../src/research/gaps/sealed.ts';
import type { Response } from '../../../src/research/gaps/answer.ts';
import type { Draft } from '../../../src/research/gaps/queue.ts';
import { repair } from '../../memory/fixtures.ts';

export const hex = (label: string): string => sha256(label);
export const PIN = hex('pin').slice(0, 40), OLD = hex('old').slice(0, 40);
const USABLE = { retrieval: 'granted', evaluation: 'granted', 'repair-guidance': 'denied', training: 'denied' } as const;
export const signal = (n: number, over: Partial<Signal> = {}): Signal => ({
  source: 'failed-task', issue: 10, mechanism: 'unit-loss', domain: 'export', deficit: 'no-primary-source', severity: 'medium', productSha: PIN, project: 'synthetic', task: `task-${n}`,
  producer: 'runner', verifiedBy: 'checker', receipt: hex(`receipt ${n}`), rights: USABLE, observedAt: 100 + n, pull: null, standard: null, ...over,
});
export const mechanism = (id: string, over: Partial<Mechanism> = {}): Mechanism => ({ id, expertise: 'exchange formats', primarySource: 'the published format specification', decision: 'Which unit does a receiver assume when the file names none?', counterexample: 'a file without a unit that a receiver reads in another one', acceptance: { metric: 'share of files read back at the right size', direction: 'at-least', value: 0.95, cases: 40 }, ...over });
export const input = (signals: readonly Signal[], over: Partial<QueueInput> = {}): QueueInput => ({
  signals, mechanisms: ['unit-loss', 'axis-swap', 'load-claim'].map((id) => mechanism(id)), assignments: [], corrections: [], productSha: PIN, now: 10_000, pullHeads: new Map(), projects: new Set(['synthetic']),
  sealed: seal(['held-out'], ['The receiver assumes centimetres and scales by one hundred', '42.7 kN']), limit: 10, ...over,
});
/** A complete answer, by people who had no part in raising the gap. */
export const response = (request: Draft, over: Partial<Response> = {}): Response => {
  const record = repair({ testedSha: PIN, fixed: { sha: PIN, attempts: ['pass', 'pass'], assertions: ['a1', 'a2'], receipt: hex('r2') }, reproduction: { by: 'verifier-one', startSha: repair().baseline?.sha ?? '', resultSha: PIN, isolated: true, outcome: 'pass', receipt: hex('r3') } });
  return { request: request.id, by: 'researcher', modelGenerated: false, sources: [{ digest: hex('spec'), primary: true, edition: '2024' }], counterexample: { by: 'verifier-one', outcome: 'survived', receipt: hex('ce') }, review: { by: 'reviewer-one', decision: 'approve', receipt: hex('r4') }, record, ...over };
};
